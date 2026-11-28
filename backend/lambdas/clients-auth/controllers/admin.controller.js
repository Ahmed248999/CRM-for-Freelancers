// MVC Controller — Clients & Auth Lambda (Admin Governance & Audit Events)

import { getClientIp } from '../../../shared/middleware/auth.middleware.js';
import { writeAuditEvent } from '../../../shared/utils/audit.js';
import { AppError } from '../../../shared/middleware/error.middleware.js';
import { assertUuid, resolveSort } from '../../../shared/utils/validation.js';
import { ALLOWED_LOG_SERVICES, retrieveCloudWatchLogs } from '../../../shared/utils/cloudwatch.js';
import { sanitizeForLog } from '../../../shared/utils/logger.js';
import {
  AUDIT_SORT_ALLOWLIST,
  USER_SORT_ALLOWLIST,
  deleteNonAdminUserTx,
  findAllUsers,
  findAuditEvents,
  updateUserStatusTx,
} from '../models/admin.model.js';

const VALID_LOG_LEVELS = new Set(['info', 'warn', 'error']);
const VALID_LOG_SERVICES = new Set(['all', ...ALLOWED_LOG_SERVICES]);

export function createAdminController() {
  return {
    async listUsers(req, res, next) {
      try {
        const orderBy = resolveSort(req.query.sort, USER_SORT_ALLOWLIST, 'created_desc');
        let role = null;
        let status = null;

        if (req.query.role) {
          role = String(req.query.role).trim();
          if (role !== 'freelancer' && role !== 'admin') {
            throw new AppError(400, 'INVALID_ROLE', 'Role filter must be freelancer or admin.');
          }
        }
        if (req.query.status) {
          status = String(req.query.status).trim();
          if (status !== 'active' && status !== 'suspended') {
            throw new AppError(400, 'INVALID_STATUS', 'Status filter must be active or suspended.');
          }
        }

        const users = await findAllUsers({ role, status, orderBy });
        return res.json({ users });
      } catch (err) {
        return next(err);
      }
    },

    async updateUserStatus(req, res, next) {
      try {
        const targetUserId = assertUuid(req.params.id, 'id');
        const newStatus = String(req.body?.status || '').trim();
        const ipAddress = getClientIp(req);

        if (newStatus !== 'active' && newStatus !== 'suspended') {
          throw new AppError(400, 'INVALID_STATUS', 'Status must be active or suspended.');
        }

        if (targetUserId === req.user.id) {
          await writeAuditEvent({
            actorUserId: req.user.id,
            action: 'admin.user_status_denied',
            targetType: 'user',
            targetId: targetUserId,
            outcome: 'denied',
            ipAddress,
            metadata: { reason: 'self_action_forbidden' },
          });
          throw new AppError(409, 'ADMIN_SELF_ACTION_FORBIDDEN', 'Administrators cannot modify their own account status.');
        }

        const updated = await updateUserStatusTx({ targetUserId, newStatus });

        await writeAuditEvent({
          actorUserId: req.user.id,
          action: 'admin.user_status_updated',
          targetType: 'user',
          targetId: targetUserId,
          outcome: 'success',
          ipAddress,
          metadata: {
            previousStatus: updated.previousStatus,
            newStatus,
          },
        });

        return res.json({ user: updated.user });
      } catch (err) {
        return next(err);
      }
    },

    async deleteUser(req, res, next) {
      try {
        const targetUserId = assertUuid(req.params.id, 'id');
        const ipAddress = getClientIp(req);

        if (targetUserId === req.user.id) {
          await writeAuditEvent({
            actorUserId: req.user.id,
            action: 'admin.user_delete_denied',
            targetType: 'user',
            targetId: targetUserId,
            outcome: 'denied',
            ipAddress,
            metadata: { reason: 'self_delete_forbidden' },
          });
          throw new AppError(409, 'ADMIN_SELF_ACTION_FORBIDDEN', 'Administrators cannot delete their own account.');
        }

        await deleteNonAdminUserTx({ targetUserId });

        await writeAuditEvent({
          actorUserId: req.user.id,
          action: 'admin.user_deleted',
          targetType: 'user',
          targetId: targetUserId,
          outcome: 'success',
          ipAddress,
        });

        return res.json({ deleted: true, id: targetUserId });
      } catch (err) {
        return next(err);
      }
    },

    async listAuditEvents(req, res, next) {
      try {
        const orderBy = resolveSort(req.query.sort, AUDIT_SORT_ALLOWLIST, 'created_desc');
        const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100)));

        let outcome = null;
        if (req.query.outcome) {
          outcome = String(req.query.outcome).trim();
          if (!['success', 'failure', 'denied'].includes(outcome)) {
            throw new AppError(400, 'INVALID_OUTCOME', 'Outcome must be success, failure, or denied.');
          }
        }

        let action = null;
        if (req.query.action) {
          action = String(req.query.action).trim();
          if (action.length > 80 || !/^[a-z0-9._-]+$/i.test(action)) {
            throw new AppError(400, 'INVALID_ACTION_FILTER', 'Invalid action filter format.');
          }
        }

        const auditEvents = await findAuditEvents({ outcome, action, orderBy, limit });
        return res.json({ audit_events: auditEvents });
      } catch (err) {
        return next(err);
      }
    },

    async listLogs(req, res, next) {
      try {
        const service = req.query.service ? String(req.query.service).trim() : 'all';
        if (!VALID_LOG_SERVICES.has(service)) {
          throw new AppError(
            400,
            'INVALID_LOG_SERVICE',
            `Service must be one of: ${Array.from(VALID_LOG_SERVICES).join(', ')}.`
          );
        }

        let level = null;
        if (req.query.level) {
          level = String(req.query.level).trim().toLowerCase();
          if (!VALID_LOG_LEVELS.has(level)) {
            throw new AppError(400, 'INVALID_LOG_LEVEL', 'Level must be info, warn, or error.');
          }
        }

        let event = null;
        if (req.query.event) {
          event = String(req.query.event).trim();
          if (event.length > 80 || !/^[a-z0-9._-]+$/i.test(event)) {
            throw new AppError(400, 'INVALID_EVENT_FILTER', 'Invalid event filter format.');
          }
        }

        let startTime = null;
        if (req.query.since_minutes) {
          const mins = Number(req.query.since_minutes);
          if (!Number.isFinite(mins) || mins < 1 || mins > 10080) {
            throw new AppError(400, 'INVALID_TIME_RANGE', 'since_minutes must be between 1 and 10080.');
          }
          startTime = Date.now() - Math.floor(mins * 60 * 1000);
        }

        const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50)));
        const result = await retrieveCloudWatchLogs({
          service,
          level,
          event,
          limit,
          startTime,
          sanitizeFn: sanitizeForLog,
        });

        return res.json({
          source: result.source,
          log_groups: result.log_groups,
          count: result.logs.length,
          logs: result.logs,
        });
      } catch (err) {
        return next(err);
      }
    },
  };
}
