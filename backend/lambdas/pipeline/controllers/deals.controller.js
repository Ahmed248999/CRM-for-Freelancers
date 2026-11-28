// MVC Controller — Pipeline Lambda (Deals & Stage Transitions)

import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { AppError } from '../../../shared/middleware/error.middleware.js';
import {
  DEAL_STAGES,
  assertAmount,
  assertCurrency,
  assertNonEmptyString,
  assertOptionalDate,
  assertUuid,
  optionalString,
  resolveSort,
  validateSearchQuery,
} from '../../../shared/utils/validation.js';
import { convertToBaseCurrency, getExchangeRates } from '../../../shared/utils/currency.js';
import {
  DEAL_SORT_ALLOWLIST,
  createDealRecord,
  deleteDealById,
  findAllDeals,
  findDealByIdWithHistory,
  transitionDealStageTx,
  updateDealFields,
} from '../models/deals.model.js';

import { getEnvString, getValidHttpUrl } from '../../../shared/config/env.js';

let snsClient = null;

function getSnsClient() {
  if (!snsClient) {
    const config = { region: getEnvString('AWS_REGION', 'us-east-1') };
    const endpoint = getValidHttpUrl('AWS_ENDPOINT_URL', '');
    if (endpoint) {
      config.endpoint = endpoint;
      config.credentials = {
        accessKeyId: getEnvString('AWS_ACCESS_KEY_ID', 'test'),
        secretAccessKey: getEnvString('AWS_SECRET_ACCESS_KEY', 'test'),
      };
    }
    snsClient = new SNSClient(config);
  }
  return snsClient;
}

async function publishNegotiatingReminderEvent(payload, logger) {
  const topicArn = getEnvString('SNS_REMINDER_TOPIC_ARN', '');
  const hasAwsTarget = Boolean(getValidHttpUrl('AWS_ENDPOINT_URL', '') || process.env.AWS_LAMBDA_FUNCTION_NAME);
  if (!topicArn.startsWith('arn:aws:sns:') || !hasAwsTarget) {
    logger.info('sns.reminder_event_local', {
      eventType: payload.eventType,
      dealId: payload.dealId,
      reminderId: payload.reminderId,
    });
    return { published: false, mode: 'local_log' };
  }

  try {
    const res = await getSnsClient().send(
      new PublishCommand({
        TopicArn: topicArn,
        Subject: 'FreelancerCRM: Negotiating Deal Follow-Up Scheduled',
        Message: JSON.stringify(payload),
      })
    );
    logger.info('sns.reminder_published', {
      messageId: res.MessageId || null,
      dealId: payload.dealId,
      reminderId: payload.reminderId,
    });
    return { published: true, messageId: res.MessageId || null };
  } catch (err) {
    logger.warn('sns.publish_failed', {
      dealId: payload.dealId,
      errorName: err?.name || 'Error',
    });
    return { published: false, mode: 'fallback_logged' };
  }
}

export function createDealsController(logger) {
  return {
    async listDeals(req, res, next) {
      try {
        const ownerId = req.user.id;
        const baseCurrency = req.user.baseCurrency || 'USD';
        const orderBy = resolveSort(req.query.sort, DEAL_SORT_ALLOWLIST, 'created_desc');
        const search = validateSearchQuery(req.query.search);

        let stage = null;
        if (req.query.stage) {
          stage = String(req.query.stage).trim();
          if (!DEAL_STAGES.has(stage)) {
            throw new AppError(400, 'INVALID_STAGE', `Invalid deal stage filter: ${stage}.`);
          }
        }

        const clientId = req.query.client_id ? assertUuid(req.query.client_id, 'client_id') : null;
        const rows = await findAllDeals({ ownerId, stage, clientId, search, orderBy });
        const rateData = await getExchangeRates(baseCurrency, logger);

        const deals = rows.map((row) => ({
          ...row,
          amount: Number(row.amount),
          converted_amount: convertToBaseCurrency(row.amount, row.currency, baseCurrency, rateData.rates),
          base_currency: baseCurrency,
        }));

        return res.json({
          deals,
          currency_meta: {
            base_currency: baseCurrency,
            source: rateData.source,
            fetched_at: rateData.fetchedAt,
          },
        });
      } catch (err) {
        return next(err);
      }
    },

    async createDeal(req, res, next) {
      try {
        const ownerId = req.user.id;
        const clientId = assertUuid(req.body?.client_id, 'client_id');
        const title = assertNonEmptyString(req.body?.title, 'title', 200);
        const amount = assertAmount(req.body?.amount ?? 0, 'amount');
        const currency = assertCurrency(req.body?.currency, req.user.baseCurrency || 'USD');
        const stage = req.body?.stage ? String(req.body.stage).trim() : 'New';
        if (!DEAL_STAGES.has(stage)) {
          throw new AppError(400, 'INVALID_STAGE', 'Stage must be one of: New, Contacted, Negotiating, Won, Lost.');
        }
        const expectedCloseDate = assertOptionalDate(req.body?.expected_close_date);
        const notes = optionalString(req.body?.notes, 'notes', 2000);

        const deal = await createDealRecord({
          ownerId,
          clientId,
          title,
          amount,
          currency,
          stage,
          expectedCloseDate,
          notes,
        });

        return res.status(201).json({ deal });
      } catch (err) {
        return next(err);
      }
    },

    async getDeal(req, res, next) {
      try {
        const ownerId = req.user.id;
        const dealId = assertUuid(req.params.id, 'id');
        const found = await findDealByIdWithHistory({ dealId, ownerId });

        if (!found) {
          throw new AppError(404, 'DEAL_NOT_FOUND', 'Deal not found.');
        }

        const baseCurrency = req.user.baseCurrency || 'USD';
        const rateData = await getExchangeRates(baseCurrency, logger);

        return res.json({
          deal: {
            ...found.deal,
            amount: Number(found.deal.amount),
            converted_amount: convertToBaseCurrency(found.deal.amount, found.deal.currency, baseCurrency, rateData.rates),
            base_currency: baseCurrency,
          },
          stage_history: found.stageHistory,
        });
      } catch (err) {
        return next(err);
      }
    },

    async updateDeal(req, res, next) {
      try {
        const ownerId = req.user.id;
        const dealId = assertUuid(req.params.id, 'id');

        if (req.body?.stage !== undefined) {
          throw new AppError(
            400,
            'USE_STAGE_ENDPOINT',
            'Stage transitions must use PATCH /api/deals/:id/stage with expected_from_stage.'
          );
        }

        const fields = {};
        if (req.body?.title !== undefined) fields.title = assertNonEmptyString(req.body.title, 'title', 200);
        if (req.body?.amount !== undefined) fields.amount = assertAmount(req.body.amount, 'amount');
        if (req.body?.currency !== undefined) fields.currency = assertCurrency(req.body.currency);
        if (req.body?.expected_close_date !== undefined) fields.expected_close_date = assertOptionalDate(req.body.expected_close_date);
        if (req.body?.notes !== undefined) fields.notes = optionalString(req.body.notes, 'notes', 2000);

        if (Object.keys(fields).length === 0) {
          throw new AppError(400, 'NO_UPDATES_PROVIDED', 'Provide at least one field to update.');
        }

        const updated = await updateDealFields({ dealId, ownerId, fields });
        if (!updated) {
          throw new AppError(404, 'DEAL_NOT_FOUND', 'Deal not found.');
        }

        return res.json({ deal: { ...updated, amount: Number(updated.amount) } });
      } catch (err) {
        return next(err);
      }
    },

    async transitionStage(req, res, next) {
      try {
        const ownerId = req.user.id;
        const dealId = assertUuid(req.params.id, 'id');
        const expectedFromStage = String(req.body?.expected_from_stage || '').trim();
        const toStage = String(req.body?.to_stage || req.body?.stage || '').trim();

        if (!DEAL_STAGES.has(expectedFromStage)) {
          throw new AppError(400, 'INVALID_EXPECTED_STAGE', 'expected_from_stage is required and must be a valid deal stage.');
        }
        if (!DEAL_STAGES.has(toStage)) {
          throw new AppError(400, 'INVALID_STAGE', 'to_stage must be one of: New, Contacted, Negotiating, Won, Lost.');
        }
        if (expectedFromStage === toStage) {
          throw new AppError(400, 'STAGE_UNCHANGED', 'Deal is already in the requested stage.');
        }

        const txResult = await transitionDealStageTx({ dealId, ownerId, expectedFromStage, toStage });

        let snsStatus = null;
        if (txResult.autoReminder) {
          snsStatus = await publishNegotiatingReminderEvent(
            {
              eventType: 'DEAL_NEGOTIATING_REMINDER_CREATED',
              ownerId,
              dealId: txResult.deal.id,
              clientId: txResult.deal.client_id,
              reminderId: txResult.autoReminder.id,
              dueAt: txResult.autoReminder.due_at,
              timestamp: new Date().toISOString(),
            },
            logger
          );
        }

        return res.json({
          deal: txResult.deal,
          triggers: {
            client_promoted_to_client: txResult.clientPromoted,
            auto_reminder: txResult.autoReminder,
            sns_notification: snsStatus,
          },
        });
      } catch (err) {
        return next(err);
      }
    },

    async deleteDeal(req, res, next) {
      try {
        const ownerId = req.user.id;
        const dealId = assertUuid(req.params.id, 'id');
        const deleted = await deleteDealById({ dealId, ownerId });

        if (!deleted) {
          throw new AppError(404, 'DEAL_NOT_FOUND', 'Deal not found.');
        }

        return res.json({ deleted: true, id: dealId });
      } catch (err) {
        return next(err);
      }
    },
  };
}
