// Shared environment variable parser.
// Safely ignores unconfigured placeholder strings (e.g., "YOUR_*", "MY_*", "value").

export function isPlaceholderValue(raw) {
  if (raw === undefined || raw === null) return true;
  const trimmed = String(raw).trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  return (
    lower === 'value' ||
    trimmed.startsWith('YOUR_') ||
    trimmed.startsWith('MY_') ||
    trimmed.includes('YOUR_NEON_') ||
    trimmed.includes('YOUR_EXCHANGE_RATE_')
  );
}

export function getEnvString(name, fallback = '') {
  const raw = process.env[name];
  if (isPlaceholderValue(raw)) return fallback;
  return String(raw).trim();
}

export function getEnvNumber(name, fallback) {
  const raw = getEnvString(name, '');
  if (!raw) return fallback;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

export function getEnvBool(name, fallback) {
  const raw = getEnvString(name, '').toLowerCase();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return fallback;
}

export function getValidHttpUrl(name, fallback = '') {
  const raw = getEnvString(name, '');
  if (!raw) return fallback;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString().replace(/\/$/, '');
    }
  } catch {
    // Invalid URL
  }
  return fallback;
}

export function isValidPostgresUrl(raw) {
  if (isPlaceholderValue(raw)) return false;
  try {
    const parsed = new URL(String(raw).trim());
    return (parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}
