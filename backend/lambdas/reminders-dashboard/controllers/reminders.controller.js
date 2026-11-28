// MVC Controller — Reminders & Dashboard Lambda (Reminders)

import { AppError } from '../../../shared/middleware/error.middleware.js';
import {
  assertIsoTimestamp,
  assertNonEmptyString,
  assertUuid,
  optionalString,
  resolveSort,
} from '../../../shared/utils/validation.js';
import {
  REMINDER_SORT_ALLOWLIST,
  createReminderRecord,
  deleteReminderById,
  findAllReminders,
  updateReminderStatusTx,
} from '../models/reminders.model.js';

function classifyReminderBucket(reminder, nowMs) {
  if (reminder.status === 'completed') return 'completed';
  const dueMs = new Date(reminder.due_at).getTime();
  if (dueMs < nowMs) return 'overdue';

  const endOfToday = new Date(nowMs);
  endOfToday.setUTCHours(23, 59, 59, 999);
  if (dueMs <= endOfToday.getTime()) return 'due_today';
  return 'upcoming';
}

export function createRemindersController() {
  return {
    async listReminders(req, res, next) {
      try {
        const ownerId = req.user.id;
        const orderBy = resolveSort(req.query.sort, REMINDER_SORT_ALLOWLIST, 'due_asc');

        let status = null;
        if (req.query.status) {
          status = String(req.query.status).trim();
          if (status !== 'pending' && status !== 'completed') {
            throw new AppError(400, 'INVALID_STATUS', 'Status filter must be pending or completed.');
          }
        }

        const clientId = req.query.client_id ? assertUuid(req.query.client_id, 'client_id') : null;
        const dealId = req.query.deal_id ? assertUuid(req.query.deal_id, 'deal_id') : null;

        const rows = await findAllReminders({ ownerId, status, clientId, dealId, orderBy });
        const nowMs = Date.now();

        return res.json({
          reminders: rows.map((row) => ({ ...row, bucket: classifyReminderBucket(row, nowMs) })),
        });
      } catch (err) {
        return next(err);
      }
    },

    async createReminder(req, res, next) {
      try {
        const ownerId = req.user.id;
        const title = assertNonEmptyString(req.body?.title, 'title', 200);
        const notes = optionalString(req.body?.notes, 'notes', 2000);
        const dueAt = assertIsoTimestamp(req.body?.due_at, 'due_at');
        const clientId = req.body?.client_id ? assertUuid(req.body.client_id, 'client_id') : null;
        const dealId = req.body?.deal_id ? assertUuid(req.body.deal_id, 'deal_id') : null;

        const reminder = await createReminderRecord({ ownerId, clientId, dealId, title, notes, dueAt });
        return res.status(201).json({
          reminder: { ...reminder, bucket: classifyReminderBucket(reminder, Date.now()) },
        });
      } catch (err) {
        return next(err);
      }
    },

    async updateStatus(req, res, next) {
      try {
        const ownerId = req.user.id;
        const reminderId = assertUuid(req.params.id, 'id');
        const status = String(req.body?.status || '').trim();

        if (status !== 'pending' && status !== 'completed') {
          throw new AppError(400, 'INVALID_STATUS', 'Status must be pending or completed.');
        }

        const result = await updateReminderStatusTx({ reminderId, ownerId, status });
        return res.json({
          reminder: { ...result.reminder, bucket: classifyReminderBucket(result.reminder, Date.now()) },
          logged_interaction: result.loggedInteraction,
        });
      } catch (err) {
        return next(err);
      }
    },

    async deleteReminder(req, res, next) {
      try {
        const ownerId = req.user.id;
        const reminderId = assertUuid(req.params.id, 'id');
        const deleted = await deleteReminderById({ reminderId, ownerId });

        if (!deleted) {
          throw new AppError(404, 'REMINDER_NOT_FOUND', 'Reminder not found.');
        }

        return res.json({ deleted: true, id: reminderId });
      } catch (err) {
        return next(err);
      }
    },
  };
}
