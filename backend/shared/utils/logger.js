// Structured, sanitized JSON logger for AWS CloudWatch Logs.
// Redacts secrets, credentials, cookies, tokens, and PII / CRM notes,
// writes JSON to stdout/stderr, and persists events to CloudWatch Logs.

import {
  flushCloudWatchLogs,
  recordLogEvent,
  retrieveCloudWatchLogs,
} from './cloudwatch.js';

const REDACTED_KEYS = new Set([
  'password',
  'password_hash',
  'passwordhash',
  'new_password',
  'current_password',
  'cookie',
  'cookies',
  'set-cookie',
  'authorization',
  'token',
  'token_hash',
  'session',
  'secret',
  'apikey',
  'api_key',
  'bootstrap_secret',
  'notes',
  'summary',
  'phone',
  'email',
]);

export function sanitizeForLog(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 5) return '[TRUNCATED]';

  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeForLog(item, depth + 1));
  }

  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      const normalized = key.toLowerCase();
      if (REDACTED_KEYS.has(normalized) || normalized.includes('password') || normalized.includes('secret') || normalized.includes('token') || normalized.includes('cookie')) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeForLog(val, depth + 1);
      }
    }
    return out;
  }

  if (typeof value === 'string' && value.length > 300) {
    return `${value.slice(0, 300)}...[TRUNCATED]`;
  }

  return value;
}

export function createLogger(serviceName) {
  function emit(level, event, meta = {}) {
    const payload = {
      timestamp: new Date().toISOString(),
      level,
      service: serviceName,
      event,
      ...sanitizeForLog(meta),
    };
    const line = JSON.stringify(payload);
    if (level === 'error') {
      console.error(line);
    } else if (level === 'warn') {
      console.warn(line);
    } else {
      console.log(line);
    }
    recordLogEvent(serviceName, payload);
  }

  return {
    info: (event, meta) => emit('info', event, meta),
    warn: (event, meta) => emit('warn', event, meta),
    error: (event, meta) => emit('error', event, meta),
  };
}

export { flushCloudWatchLogs, retrieveCloudWatchLogs };
