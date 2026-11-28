// Role-Based Access Control (RBAC) middleware.
// Enforces separation of duties: Admins cannot access freelancer CRM tables (403);
// Freelancers cannot access Admin endpoints (403).

import { AppError } from './error.middleware.js';
import { writeAuditEvent } from '../utils/audit.js';
import { getClientIp } from './auth.middleware.js';

export function requireRole(...allowedRoles) {
  return async function roleGuard(req, res, next) {
    if (!req.user) {
      return next(new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.'));
    }

    if (!allowedRoles.includes(req.user.role)) {
      await writeAuditEvent({
        actorUserId: req.user.id,
        action: 'rbac.access_denied',
        targetType: 'route',
        targetId: `${req.method} ${req.baseUrl}${req.path}`,
        outcome: 'denied',
        ipAddress: getClientIp(req),
        metadata: {
          requiredRoles: allowedRoles.join(','),
          actualRole: req.user.role,
          method: req.method,
        },
      });

      return next(
        new AppError(
          403,
          'FORBIDDEN_ROLE',
          'Your account role is not authorized to access this resource.'
        )
      );
    }

    return next();
  };
}
