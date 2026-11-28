// MVC Controller — Reminders & Dashboard Lambda (Analytics Dashboard & Health Check)

import { checkDatabaseHealth } from '../../../shared/config/db.js';
import { AppError } from '../../../shared/middleware/error.middleware.js';
import { convertToBaseCurrency, getExchangeRates } from '../../../shared/utils/currency.js';
import { fetchDashboardSnapshot } from '../models/dashboard.model.js';

const ACTIVE_STAGES = new Set(['New', 'Contacted', 'Negotiating']);
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export function createDashboardController(logger) {
  return {
    async getDashboard(req, res, next) {
      try {
        const ownerId = req.user.id;
        const baseCurrency = req.user.baseCurrency || 'USD';

        const [snapshot, rateData] = await Promise.all([
          fetchDashboardSnapshot(ownerId),
          getExchangeRates(baseCurrency, logger),
        ]);

        const nowMs = Date.now();
        const endOfToday = new Date(nowMs);
        endOfToday.setUTCHours(23, 59, 59, 999);
        const endOfTodayMs = endOfToday.getTime();

        let activePipelineValue = 0;
        let wonRevenueValue = 0;
        let activeDealCount = 0;
        let wonCount = 0;
        let lostCount = 0;

        const stageBreakdown = {
          New: { count: 0, converted_value: 0 },
          Contacted: { count: 0, converted_value: 0 },
          Negotiating: { count: 0, converted_value: 0 },
          Won: { count: 0, converted_value: 0 },
          Lost: { count: 0, converted_value: 0 },
        };

        const dormantDeals = [];

        for (const deal of snapshot.deals) {
          const converted = convertToBaseCurrency(deal.amount, deal.currency, baseCurrency, rateData.rates);
          if (stageBreakdown[deal.stage]) {
            stageBreakdown[deal.stage].count += 1;
            stageBreakdown[deal.stage].converted_value =
              Math.round((stageBreakdown[deal.stage].converted_value + converted) * 100) / 100;
          }

          if (ACTIVE_STAGES.has(deal.stage)) {
            activeDealCount += 1;
            activePipelineValue += converted;

            const lastActMs = new Date(deal.last_activity_at).getTime();
            const inactiveDays = Math.floor((nowMs - lastActMs) / (24 * 60 * 60 * 1000));
            if (nowMs - lastActMs > SEVEN_DAYS_MS) {
              dormantDeals.push({
                id: deal.id,
                title: deal.title,
                client_id: deal.client_id,
                client_name: deal.client_name,
                stage: deal.stage,
                amount: Number(deal.amount),
                currency: deal.currency,
                converted_amount: converted,
                last_activity_at: deal.last_activity_at,
                inactive_days: inactiveDays,
              });
            }
          } else if (deal.stage === 'Won') {
            wonCount += 1;
            wonRevenueValue += converted;
          } else if (deal.stage === 'Lost') {
            lostCount += 1;
          }
        }

        const closedDeals = wonCount + lostCount;
        const conversionRate = closedDeals > 0 ? Math.round((wonCount / closedDeals) * 1000) / 10 : 0;

        const overdueReminders = [];
        const dueTodayReminders = [];

        for (const rem of snapshot.pendingReminders) {
          const dueMs = new Date(rem.due_at).getTime();
          if (dueMs < nowMs) {
            overdueReminders.push({ ...rem, bucket: 'overdue' });
          } else if (dueMs <= endOfTodayMs) {
            dueTodayReminders.push({ ...rem, bucket: 'due_today' });
          }
        }

        return res.json({
          dashboard: {
            base_currency: baseCurrency,
            currency_source: rateData.source,
            currency_fetched_at: rateData.fetchedAt,
            metrics: {
              active_pipeline_value: Math.round(activePipelineValue * 100) / 100,
              won_revenue_value: Math.round(wonRevenueValue * 100) / 100,
              active_deals_count: activeDealCount,
              won_deals_count: wonCount,
              lost_deals_count: lostCount,
              win_loss_conversion_rate: conversionRate,
              leads_count: snapshot.clientCounts.leads_count || 0,
              clients_count: snapshot.clientCounts.clients_count || 0,
              overdue_reminders_count: overdueReminders.length,
              due_today_reminders_count: dueTodayReminders.length,
              dormant_deals_count: dormantDeals.length,
            },
            stage_breakdown: stageBreakdown,
            dormant_deals: dormantDeals.sort((a, b) => b.inactive_days - a.inactive_days),
            overdue_reminders: overdueReminders,
            due_today_reminders: dueTodayReminders,
          },
        });
      } catch (err) {
        return next(err);
      }
    },

    async getHealth(req, res, next) {
      try {
        const db = await checkDatabaseHealth();
        return res.status(200).json({
          status: 'ok',
          service: 'reminders-dashboard-lambda',
          database: 'connected',
          latency_ms: db.latencyMs,
          timestamp: new Date().toISOString(),
        });
      } catch (err) {
        logger.error('health.db_unavailable', { errorName: err?.name || 'Error' });
        return next(new AppError(503, 'DATABASE_UNAVAILABLE', 'PostgreSQL connectivity check failed.'));
      }
    },
  };
}
