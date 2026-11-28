// MVC Controller — Clients & Auth Lambda (Authentication, Sessions & Admin Bootstrap)

import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import {
  clearSessionCookie,
  createSessionRecord,
  getClientIp,
  revokeSessionByToken,
  SESSION_COOKIE_NAME,
  setSessionCookie,
} from '../../../shared/middleware/auth.middleware.js';
import { writeAuditEvent } from '../../../shared/utils/audit.js';
import { AppError } from '../../../shared/middleware/error.middleware.js';
import { assertCurrency, assertEmail, assertNonEmptyString } from '../../../shared/utils/validation.js';
import {
  countRecentFailedAttempts,
  createBootstrapAdminTx,
  createFreelancerUser,
  findUserByEmail,
  hasAnyAdminUser,
  recordLoginAttempt,
} from '../models/auth.model.js';

import { getEnvString } from '../../../shared/config/env.js';

const BCRYPT_COST = 12;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MINUTES = 15;
const DUMMY_BCRYPT_HASH = '$2b$12$CwTycUXWue0Thq9StjUM0uJ8u1S5v1kO.X8K2y5.1xQ1dG7w9J0yK';

function isConfiguredEnv(name) {
  return Boolean(getEnvString(name, ''));
}

function assertStrongPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new AppError(400, 'INVALID_PASSWORD', 'Password must be between 8 and 128 characters long.');
  }
  return password;
}

function timingSafeEquals(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function serializeUser(row) {
  return {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    role: row.role,
    status: row.status,
    base_currency: row.base_currency,
    created_at: row.created_at,
  };
}

export function createAuthController() {
  return {
    async getBootstrapStatus(req, res, next) {
      try {
        const hasAdmin = await hasAnyAdminUser();
        const requiresSecret = isConfiguredEnv('ADMIN_BOOTSTRAP_SECRET');
        return res.json({
          needs_admin_bootstrap: !hasAdmin,
          requires_secret: requiresSecret,
        });
      } catch (err) {
        return next(err);
      }
    },

    async bootstrapAdmin(req, res, next) {
      try {
        const configuredSecret = getEnvString('ADMIN_BOOTSTRAP_SECRET', '');

        if (configuredSecret) {
          const providedSecret = String(req.body?.bootstrap_secret || '');
          if (!timingSafeEquals(providedSecret, configuredSecret)) {
            await writeAuditEvent({
              action: 'auth.admin_bootstrap_denied',
              outcome: 'denied',
              ipAddress: getClientIp(req),
              metadata: { reason: 'invalid_secret' },
            });
            throw new AppError(403, 'INVALID_BOOTSTRAP_SECRET', 'Invalid administrator bootstrap secret.');
          }
        }

        const email = assertEmail(req.body?.email);
        const password = assertStrongPassword(req.body?.password);
        const fullName = assertNonEmptyString(req.body?.full_name, 'full_name', 120);
        const passwordHash = await bcrypt.hash(password, BCRYPT_COST);

        const user = await createBootstrapAdminTx({ email, passwordHash, fullName });

        const ipAddress = getClientIp(req);
        const session = await createSessionRecord({
          userId: user.id,
          ipAddress,
          userAgent: req.headers['user-agent'],
        });
        setSessionCookie(res, session.rawToken);

        await writeAuditEvent({
          actorUserId: user.id,
          action: 'auth.admin_bootstrapped',
          targetType: 'user',
          targetId: user.id,
          outcome: 'success',
          ipAddress,
          metadata: { role: 'admin' },
        });

        return res.status(201).json({ user: serializeUser(user) });
      } catch (err) {
        return next(err);
      }
    },

    async register(req, res, next) {
      try {
        const email = assertEmail(req.body?.email);
        const password = assertStrongPassword(req.body?.password);
        const fullName = assertNonEmptyString(req.body?.full_name, 'full_name', 120);
        const baseCurrency = assertCurrency(req.body?.base_currency, 'USD');

        const existing = await findUserByEmail(email);
        if (existing) {
          throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'An account with this email already exists.');
        }

        const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
        const user = await createFreelancerUser({ email, passwordHash, fullName, baseCurrency });

        const ipAddress = getClientIp(req);
        const session = await createSessionRecord({
          userId: user.id,
          ipAddress,
          userAgent: req.headers['user-agent'],
        });
        setSessionCookie(res, session.rawToken);

        await writeAuditEvent({
          actorUserId: user.id,
          action: 'auth.register',
          targetType: 'user',
          targetId: user.id,
          outcome: 'success',
          ipAddress,
          metadata: { role: 'freelancer', currency: baseCurrency },
        });

        return res.status(201).json({ user: serializeUser(user) });
      } catch (err) {
        return next(err);
      }
    },

    async login(req, res, next) {
      try {
        const email = assertEmail(req.body?.email);
        const password = typeof req.body?.password === 'string' ? req.body.password : '';
        if (!password) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Password is required.');
        }

        const ipAddress = getClientIp(req);
        const failedCount = await countRecentFailedAttempts({
          email,
          windowMinutes: LOCKOUT_WINDOW_MINUTES,
        });

        if (failedCount >= MAX_FAILED_ATTEMPTS) {
          await writeAuditEvent({
            action: 'auth.login_throttled',
            targetType: 'auth',
            outcome: 'denied',
            ipAddress,
            metadata: { attemptCount: failedCount },
          });
          throw new AppError(
            429,
            'TOO_MANY_REQUESTS',
            'Too many failed login attempts. Please wait 15 minutes before trying again.'
          );
        }

        const user = await findUserByEmail(email);
        const hashToCompare = user ? user.password_hash : DUMMY_BCRYPT_HASH;
        const passwordValid = await bcrypt.compare(password, hashToCompare);

        if (!user || !passwordValid) {
          await recordLoginAttempt({ email, ipAddress, succeeded: false });
          await writeAuditEvent({
            actorUserId: user?.id || null,
            action: 'auth.login_failed',
            targetType: 'user',
            targetId: user?.id || null,
            outcome: 'failure',
            ipAddress,
          });
          throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
        }

        if (user.status !== 'active') {
          await writeAuditEvent({
            actorUserId: user.id,
            action: 'auth.login_suspended',
            targetType: 'user',
            targetId: user.id,
            outcome: 'denied',
            ipAddress,
            metadata: { status: user.status },
          });
          throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended by an administrator.');
        }

        await recordLoginAttempt({ email, ipAddress, succeeded: true });
        const session = await createSessionRecord({
          userId: user.id,
          ipAddress,
          userAgent: req.headers['user-agent'],
        });
        setSessionCookie(res, session.rawToken);

        await writeAuditEvent({
          actorUserId: user.id,
          action: 'auth.login',
          targetType: 'user',
          targetId: user.id,
          outcome: 'success',
          ipAddress,
          metadata: { role: user.role },
        });

        return res.json({ user: serializeUser(user) });
      } catch (err) {
        return next(err);
      }
    },

    async logout(req, res, next) {
      try {
        const rawToken = req.cookies?.[SESSION_COOKIE_NAME];
        const ipAddress = getClientIp(req);

        if (rawToken) {
          const { revoked, userId } = await revokeSessionByToken(rawToken);
          if (revoked) {
            await writeAuditEvent({
              actorUserId: userId,
              action: 'auth.logout',
              targetType: 'session',
              outcome: 'success',
              ipAddress,
            });
          }
        }

        clearSessionCookie(res);
        return res.json({ logged_out: true });
      } catch (err) {
        return next(err);
      }
    },

    async getMe(req, res) {
      return res.json({
        user: {
          id: req.user.id,
          email: req.user.email,
          full_name: req.user.fullName,
          role: req.user.role,
          status: req.user.status,
          base_currency: req.user.baseCurrency,
        },
      });
    },
  };
}
