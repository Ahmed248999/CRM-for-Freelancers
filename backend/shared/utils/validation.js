// Strict input validation & SQL sort allowlisting helpers.

import { AppError } from '../middleware/error.middleware.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

// Rejects classic SQL injection payloads on search parameters in addition to $1 parameterization
const SQLI_PATTERN = /(--|\/\*|\*\/|;|\b(union\s+select|drop\s+table|insert\s+into|delete\s+from|exec\s*\(|or\s+1\s*=\s*1|'\s*or\s*')\b)/i;

export const SUPPORTED_CURRENCIES = new Set([
  'USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY', 'CHF',
  'EGP', 'AED', 'SAR', 'INR', 'BRL', 'SGD', 'NZD',
  'SEK', 'NOK', 'DKK', 'PLN', 'MXN', 'ZAR',
]);

export const DEAL_STAGES = new Set(['New', 'Contacted', 'Negotiating', 'Won', 'Lost']);
export const INTERACTION_TYPES = new Set(['call', 'email', 'meeting', 'note', 'stage_change', 'follow_up', 'proposal']);
export const PROPOSAL_STATUSES = new Set(['draft', 'sent', 'accepted', 'declined']);

export function assertUuid(value, fieldName = 'id') {
  if (typeof value !== 'string' || !UUID_REGEX.test(value.trim())) {
    throw new AppError(400, 'INVALID_IDENTIFIER', `Invalid UUID format for ${fieldName}.`);
  }
  return value.trim();
}

export function assertNonEmptyString(value, fieldName, maxLength = 255) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} is required and cannot be empty.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} exceeds maximum length of ${maxLength} characters.`);
  }
  return trimmed;
}

export function optionalString(value, fieldName, maxLength = 2000) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} exceeds maximum length of ${maxLength} characters.`);
  }
  return trimmed || null;
}

export function assertEmail(value) {
  const email = assertNonEmptyString(value, 'email', 254).toLowerCase();
  if (!EMAIL_REGEX.test(email)) {
    throw new AppError(400, 'INVALID_EMAIL', 'Please provide a valid email address.');
  }
  return email;
}

export function assertCurrency(value, fallback = 'USD') {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const code = String(value).trim().toUpperCase();
  if (!SUPPORTED_CURRENCIES.has(code)) {
    throw new AppError(400, 'INVALID_CURRENCY', `Unsupported currency code: ${code}.`);
  }
  return code;
}

export function assertAmount(value, fieldName = 'amount') {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 999999999.99) {
    throw new AppError(400, 'INVALID_AMOUNT', `${fieldName} must be a valid non-negative number.`);
  }
  return Math.round(num * 100) / 100;
}

export function assertOptionalDate(value, fieldName = 'expected_close_date') {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const str = String(value).trim();
  if (!DATE_REGEX.test(str) || Number.isNaN(Date.parse(str))) {
    throw new AppError(400, 'INVALID_DATE', `${fieldName} must be a valid YYYY-MM-DD date.`);
  }
  return str;
}

export function assertIsoTimestamp(value, fieldName = 'due_at') {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError(400, 'INVALID_TIMESTAMP', `${fieldName} is required.`);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError(400, 'INVALID_TIMESTAMP', `${fieldName} must be a valid ISO-8601 timestamp.`);
  }
  return parsed.toISOString();
}

/**
 * Strictly enforces https:// URLs for proposal links.
 * Rejects http://, javascript:, data:, vbscript:, file:, etc. with 400.
 */
export function assertHttpsUrl(value, fieldName = 'document_url') {
  const raw = assertNonEmptyString(value, fieldName, 2048);
  if (!raw.startsWith('https://')) {
    throw new AppError(
      400,
      'INVALID_PROPOSAL_URL',
      `${fieldName} must strictly start with https:// (http:// and javascript: URLs are prohibited).`
    );
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new AppError(400, 'INVALID_PROPOSAL_URL', `${fieldName} is not a valid HTTPS URL.`);
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname) {
    throw new AppError(400, 'INVALID_PROPOSAL_URL', `${fieldName} must be a valid https:// URL with a hostname.`);
  }
  return parsed.toString();
}

/**
 * Validates ?sort= query parameter against an explicit SQL column allowlist.
 * Never interpolates user input into ORDER BY.
 */
export function resolveSort(rawSort, allowlist, defaultKey) {
  if (rawSort === undefined || rawSort === null || rawSort === '') {
    return allowlist[defaultKey];
  }
  const key = String(rawSort).trim();
  if (!Object.prototype.hasOwnProperty.call(allowlist, key)) {
    throw new AppError(
      400,
      'INVALID_SORT_PARAMETER',
      `Invalid sort parameter. Allowed values: ${Object.keys(allowlist).join(', ')}.`
    );
  }
  return allowlist[key];
}

/**
 * Validates ?search= query parameter against SQLi control syntax and length limits.
 * Always combined with $1 parameterized ILIKE queries.
 */
export function validateSearchQuery(rawSearch) {
  if (rawSearch === undefined || rawSearch === null || rawSearch === '') {
    return null;
  }
  if (typeof rawSearch !== 'string') {
    throw new AppError(400, 'INVALID_SEARCH_QUERY', 'Search query must be a string.');
  }
  const trimmed = rawSearch.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > 100 || trimmed.includes('\0') || SQLI_PATTERN.test(trimmed)) {
    throw new AppError(400, 'INVALID_SEARCH_QUERY', 'Search query contains disallowed characters or syntax.');
  }
  return trimmed;
}
