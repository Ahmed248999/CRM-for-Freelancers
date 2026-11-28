// MVC Controller — Clients & Auth Lambda (Clients, Interactions Timeline & Proposals)

import { AppError } from '../../../shared/middleware/error.middleware.js';
import {
  INTERACTION_TYPES,
  PROPOSAL_STATUSES,
  assertAmount,
  assertCurrency,
  assertEmail,
  assertHttpsUrl,
  assertNonEmptyString,
  assertUuid,
  optionalString,
  resolveSort,
  validateSearchQuery,
} from '../../../shared/utils/validation.js';
import {
  CLIENT_SORT_ALLOWLIST,
  INTERACTION_SORT_ALLOWLIST,
  PROPOSAL_SORT_ALLOWLIST,
  convertLeadToClientTx,
  createClientRecord,
  createInteractionTx,
  createProposalTx,
  deleteClientById,
  deleteInteractionById,
  findAllClients,
  findAllInteractions,
  findAllProposals,
  findClientDetail,
  updateClientFields,
} from '../models/clients.model.js';

export function createClientsController() {
  return {
    async listClients(req, res, next) {
      try {
        const ownerId = req.user.id;
        const orderBy = resolveSort(req.query.sort, CLIENT_SORT_ALLOWLIST, 'created_desc');
        const search = validateSearchQuery(req.query.search);

        let type = null;
        if (req.query.type) {
          type = String(req.query.type).trim();
          if (type !== 'lead' && type !== 'client') {
            throw new AppError(400, 'INVALID_CLIENT_TYPE', 'Type filter must be lead or client.');
          }
        }

        const clients = await findAllClients({ ownerId, type, search, orderBy });
        return res.json({ clients });
      } catch (err) {
        return next(err);
      }
    },

    async createClient(req, res, next) {
      try {
        const ownerId = req.user.id;
        const name = assertNonEmptyString(req.body?.name, 'name', 150);
        const company = optionalString(req.body?.company, 'company', 150);
        const email = req.body?.email ? assertEmail(req.body.email) : null;
        const phone = optionalString(req.body?.phone, 'phone', 40);
        const notes = optionalString(req.body?.notes, 'notes', 3000);
        const type = req.body?.type ? String(req.body.type).trim() : 'lead';

        if (type !== 'lead' && type !== 'client') {
          throw new AppError(400, 'INVALID_CLIENT_TYPE', 'Client type must be lead or client.');
        }

        const client = await createClientRecord({ ownerId, name, company, email, phone, type, notes });
        return res.status(201).json({ client });
      } catch (err) {
        return next(err);
      }
    },

    async getClient(req, res, next) {
      try {
        const ownerId = req.user.id;
        const clientId = assertUuid(req.params.id, 'id');
        const detail = await findClientDetail({ clientId, ownerId });

        if (!detail) {
          throw new AppError(404, 'CLIENT_NOT_FOUND', 'Client not found.');
        }

        return res.json(detail);
      } catch (err) {
        return next(err);
      }
    },

    async updateClient(req, res, next) {
      try {
        const ownerId = req.user.id;
        const clientId = assertUuid(req.params.id, 'id');
        const fields = {};

        if (req.body?.name !== undefined) fields.name = assertNonEmptyString(req.body.name, 'name', 150);
        if (req.body?.company !== undefined) fields.company = optionalString(req.body.company, 'company', 150);
        if (req.body?.email !== undefined) fields.email = req.body.email ? assertEmail(req.body.email) : null;
        if (req.body?.phone !== undefined) fields.phone = optionalString(req.body.phone, 'phone', 40);
        if (req.body?.notes !== undefined) fields.notes = optionalString(req.body.notes, 'notes', 3000);

        if (Object.keys(fields).length === 0) {
          throw new AppError(400, 'NO_UPDATES_PROVIDED', 'Provide at least one field to update.');
        }

        const updated = await updateClientFields({ clientId, ownerId, fields });
        if (!updated) {
          throw new AppError(404, 'CLIENT_NOT_FOUND', 'Client not found.');
        }

        return res.json({ client: updated });
      } catch (err) {
        return next(err);
      }
    },

    async convertClient(req, res, next) {
      try {
        const ownerId = req.user.id;
        const clientId = assertUuid(req.params.id, 'id');
        const client = await convertLeadToClientTx({ clientId, ownerId });
        return res.json({ client });
      } catch (err) {
        return next(err);
      }
    },

    async deleteClient(req, res, next) {
      try {
        const ownerId = req.user.id;
        const clientId = assertUuid(req.params.id, 'id');
        const deleted = await deleteClientById({ clientId, ownerId });

        if (!deleted) {
          throw new AppError(404, 'CLIENT_NOT_FOUND', 'Client not found.');
        }

        return res.json({ deleted: true, id: clientId });
      } catch (err) {
        return next(err);
      }
    },

    async listInteractions(req, res, next) {
      try {
        const ownerId = req.user.id;
        const orderBy = resolveSort(req.query.sort, INTERACTION_SORT_ALLOWLIST, 'occurred_desc');
        const clientId = req.query.client_id ? assertUuid(req.query.client_id, 'client_id') : null;
        const dealId = req.query.deal_id ? assertUuid(req.query.deal_id, 'deal_id') : null;

        const interactions = await findAllInteractions({ ownerId, clientId, dealId, orderBy });
        return res.json({ interactions });
      } catch (err) {
        return next(err);
      }
    },

    async createInteraction(req, res, next) {
      try {
        const ownerId = req.user.id;
        const clientId = assertUuid(req.body?.client_id, 'client_id');
        const dealId = req.body?.deal_id ? assertUuid(req.body.deal_id, 'deal_id') : null;
        const type = String(req.body?.type || '').trim();
        if (!INTERACTION_TYPES.has(type)) {
          throw new AppError(
            400,
            'INVALID_INTERACTION_TYPE',
            'Interaction type must be call, email, meeting, note, stage_change, follow_up, or proposal.'
          );
        }
        const summary = assertNonEmptyString(req.body?.summary, 'summary', 2000);
        const occurredAt = req.body?.occurred_at ? new Date(req.body.occurred_at) : new Date();
        if (Number.isNaN(occurredAt.getTime())) {
          throw new AppError(400, 'INVALID_TIMESTAMP', 'occurred_at must be a valid timestamp.');
        }

        const interaction = await createInteractionTx({
          ownerId,
          clientId,
          dealId,
          type,
          summary,
          occurredAtIso: occurredAt.toISOString(),
        });

        return res.status(201).json({ interaction });
      } catch (err) {
        return next(err);
      }
    },

    async deleteInteraction(req, res, next) {
      try {
        const ownerId = req.user.id;
        const interactionId = assertUuid(req.params.id, 'id');
        const deleted = await deleteInteractionById({ interactionId, ownerId });

        if (!deleted) {
          throw new AppError(404, 'INTERACTION_NOT_FOUND', 'Interaction not found.');
        }

        return res.json({ deleted: true, id: interactionId });
      } catch (err) {
        return next(err);
      }
    },

    async listProposals(req, res, next) {
      try {
        const ownerId = req.user.id;
        const orderBy = resolveSort(req.query.sort, PROPOSAL_SORT_ALLOWLIST, 'created_desc');
        const clientId = req.query.client_id ? assertUuid(req.query.client_id, 'client_id') : null;
        const dealId = req.query.deal_id ? assertUuid(req.query.deal_id, 'deal_id') : null;

        const proposals = await findAllProposals({ ownerId, clientId, dealId, orderBy });
        return res.json({ proposals });
      } catch (err) {
        return next(err);
      }
    },

    async createProposal(req, res, next) {
      try {
        const ownerId = req.user.id;
        const clientId = assertUuid(req.body?.client_id, 'client_id');
        const dealId = req.body?.deal_id ? assertUuid(req.body.deal_id, 'deal_id') : null;
        const title = assertNonEmptyString(req.body?.title, 'title', 200);
        const documentUrl = assertHttpsUrl(req.body?.document_url, 'document_url');
        const amount = assertAmount(req.body?.amount ?? 0, 'amount');
        const currency = assertCurrency(req.body?.currency, req.user.baseCurrency || 'USD');
        const status = req.body?.status ? String(req.body.status).trim() : 'sent';

        if (!PROPOSAL_STATUSES.has(status)) {
          throw new AppError(400, 'INVALID_PROPOSAL_STATUS', 'Status must be draft, sent, accepted, or declined.');
        }

        const proposal = await createProposalTx({
          ownerId,
          clientId,
          dealId,
          title,
          documentUrl,
          amount,
          currency,
          status,
        });

        return res.status(201).json({ proposal });
      } catch (err) {
        return next(err);
      }
    },
  };
}
