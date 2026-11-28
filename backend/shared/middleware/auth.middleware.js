// Server-side session authentication middleware & HttpOnly cookie helpers.
// Raw session tokens are never stored in the DB — only 64-char hex HMAC-SHA256
// (keyed by SESSION_SECRET from AWS Secrets Manager) or SHA-256 hashes.

import crypto from 'node:crypto';
import { query } from '../config/db.js';
import { getEnvBool, getEnvNumber, getEnvString } from '../config/env.js';
import { getSessionSecret } from '../config/secrets.js';
import { AppError } from './error.middleware.js';

const VALID_SAMESITE = new Set(['Lax', 'Strict', 'None']);

export const SESSION_COOKIE_NAME = getEnvString('SESSION_COOKIE_NAME', 'crm_session');
export const SESSION_TTL_HOURS = Math.max(1, getEnvNumber('SESSION_TTL_HOURS', 24));

export function generateSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

export function hashSessionToken(rawToken, secret = '') {
  if (secret) {
    return crypto.createHmac('sha256', secret).update(String(rawToken)).digest('hex');
  }
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

export async function computeSessionTokenHash(rawToken, logger) {
  const secret = await getSessionSecret(logger);
  return hashSessionToken(rawToken, secret);
}

export function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || req.ip || 'unknown';
}

function buildCookieDirectives(value, maxAgeSeconds) {
  const rawSameSite = getEnvString('COOKIE_SAMESITE', 'Lax');
  const sameSite = VALID_SAMESITE.has(rawSameSite) ? rawSameSite : 'Lax';
  const secure = getEnvBool('COOKIE_SECURE', true) || sameSite === 'None';
  const partitioned = getEnvBool('COOKIE_PARTITIONED', false) && secure && sameSite === 'None';

  const parts = [
    `${SESSION_COOKIE_NAME}=${value}`,
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    'HttpOnly',
    `SameSite=${sameSite}`,
  ];

  if (secure) {
    parts.push('Secure');
  }
  if (partitioned) {
    parts.push('Partitioned');
  }
  return parts.join('; ');
}

export function setSessionCookie(res, rawToken, maxAgeSeconds = SESSION_TTL_HOURS * 3600) {
  res.setHeader('Set-Cookie', buildCookieDirectives(rawToken, maxAgeSeconds));
}

export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', buildCookieDirectives('', 0));
}

export async function createSessionRecord({ userId, ipAddress, userAgent, logger }) {
  const rawToken = generateSessionToken();
  const tokenHash = await computeSessionTokenHash(rawToken, logger);
  const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 3600 * 1000);

  const { rows } = await query(
    `INSERT INTO sessions (user_id, token_hash, ip_address, user_agent, expires_at)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, expires_at`,
    [userId, tokenHash, ipAddress, String(userAgent || '').slice(0, 255), expiresAt.toISOString()]
  );

  return {
    sessionId: rows[0].id,
    rawToken,
    expiresAt: rows[0].expires_at,
  };
}

export async function revokeSessionByToken(rawToken, logger) {
  if (!rawToken) return { revoked: false, userId: null };
  const tokenHash = await computeSessionTokenHash(rawToken, logger);
  const { rows, rowCount } = await query(
    `UPDATE sessions
     SET revoked_at = NOW()
     WHERE token_hash = $1 AND revoked_at IS NULL
     RETURNING user_id`,
    [tokenHash]
  );
  return {
    revoked: rowCount > 0,
    userId: rows[0]?.user_id || null,
  };
}

export async function requireAuth(req, res, next) {
  try {
    const rawToken = req.cookies?.[SESSION_COOKIE_NAME];
    if (!rawToken || typeof rawToken !== 'string' || rawToken.length < 32) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required to access this resource.');
    }

    const tokenHash = await computeSessionTokenHash(rawToken);
    const { rows } = await query(
      `SELECT
         s.id AS session_id,
         s.expires_at,
         u.id AS user_id,
         u.email,
         u.full_name,
         u.role,
         u.status,
         u.base_currency
       FROM sessions s
       INNER JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.revoked_at IS NULL
         AND s.expires_at > NOW()
       LIMIT 1`,
      [tokenHash]
    );

    if (rows.length === 0) {
      throw new AppError(401, 'SESSION_INVALID', 'Your session is invalid, expired, or has been revoked.');
    }

    const row = rows[0];
    if (row.status !== 'active') {
      throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended by an administrator.');
    }

    req.sessionId = row.session_id;
    req.rawSessionToken = rawToken;
    req.user = {
      id: row.user_id,
      email: row.email,
      fullName: row.full_name,
      role: row.role,
      status: row.status,
      baseCurrency: row.base_currency,
    };

    return next();
  } catch (err) {
    return next(err);
  }
}
