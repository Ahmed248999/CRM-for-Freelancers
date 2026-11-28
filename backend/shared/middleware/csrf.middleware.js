// Strict CORS allowlist + CSRF Defense-in-Depth middleware.
// Enforces on POST, PUT, PATCH, DELETE:
//   1. Content-Type: application/json
//   2. Origin header verified against CORS_ORIGINS (or exact same-host origin)
//   3. Custom header X-Requested-With: Fetch

import { AppError } from './error.middleware.js';
import { getEnvString, getValidHttpUrl } from '../config/env.js';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function parseAllowedOrigins() {
  const configured = getEnvString('CORS_ORIGINS', '')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter((o) => o.startsWith('http://') || o.startsWith('https://'));

  const appUrl = getValidHttpUrl('APP_URL', '');
  if (appUrl) {
    configured.push(appUrl);
  }

  if (configured.length === 0) {
    configured.push('http://localhost:3000', 'http://localhost:4566');
  }

  return new Set(configured);
}

function getRequestHostOrigins(req) {
  const origins = new Set();
  const forwardedHost = req.headers['x-forwarded-host'];
  const host = (typeof forwardedHost === 'string' && forwardedHost.split(',')[0].trim()) || req.headers.host;
  if (host) {
    origins.add(`https://${host}`);
    origins.add(`http://${host}`);
  }
  return origins;
}

export function isOriginAllowed(origin, req) {
  if (!origin || typeof origin !== 'string') {
    return false;
  }
  const normalized = origin.trim().replace(/\/$/, '');
  const allowlist = parseAllowedOrigins();
  if (allowlist.has(normalized)) {
    return true;
  }
  const hostOrigins = getRequestHostOrigins(req);
  return hostOrigins.has(normalized);
}

export function corsMiddleware(req, res, next) {
  const origin = req.headers.origin;
  res.setHeader('Vary', 'Origin');

  if (origin) {
    if (isOriginAllowed(origin, req)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Requested-With, Accept');
      res.setHeader('Access-Control-Max-Age', '600');
    } else if (req.method === 'OPTIONS') {
      return next(new AppError(403, 'CORS_ORIGIN_FORBIDDEN', 'Origin is not permitted by CORS policy.'));
    }
  }

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  return next();
}

export function csrfProtection(req, res, next) {
  if (!STATE_CHANGING_METHODS.has(req.method)) {
    return next();
  }

  // 1. Verify Origin against allowlist
  const origin = req.headers.origin;
  if (!origin || !isOriginAllowed(origin, req)) {
    return next(
      new AppError(403, 'CSRF_ORIGIN_FORBIDDEN', 'Missing or unauthorized Origin header for state-changing request.')
    );
  }

  // 2. Verify custom X-Requested-With: Fetch header (blocks simple cross-site HTML forms)
  const requestedWith = req.headers['x-requested-with'];
  if (requestedWith !== 'Fetch') {
    return next(
      new AppError(403, 'CSRF_HEADER_REQUIRED', 'Missing or invalid X-Requested-With header.')
    );
  }

  // 3. Verify Content-Type: application/json
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    return next(
      new AppError(403, 'CSRF_CONTENT_TYPE_INVALID', 'State-changing requests must send Content-Type: application/json.')
    );
  }

  return next();
}
