// Vanilla ES6+ API Client & XSS-Safe DOM Helpers.
// Security invariants:
//   - Zero tokens in localStorage/sessionStorage (HttpOnly cookies via credentials: 'include')
//   - Sends Content-Type: application/json and X-Requested-With: Fetch on state changes
//   - NEVER uses innerHTML for user data (strictly createElement + textContent)

import { API_BASE as CONFIG_API_BASE } from './config.js';

const API_BASE = String(window.CRM_API_BASE || CONFIG_API_BASE || '').replace(/\/+$/, '');

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export async function apiRequest(path, { method = 'GET', body = undefined } = {}) {
  const headers = {
    Accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
  };

  const upperMethod = method.toUpperCase();
  if (upperMethod !== 'GET' && upperMethod !== 'HEAD') {
    headers['Content-Type'] = 'application/json';
    headers['X-Requested-With'] = 'Fetch';
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const response = await fetch(`${API_BASE}${normalizedPath}`, {
    method: upperMethod,
    credentials: 'include',
    mode: API_BASE ? 'cors' : 'same-origin',
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (response.status === 204) {
    return null;
  }

  let payload = null;
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/json')) {
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
  } else {
    try {
      const rawText = await response.text();
      payload = rawText ? JSON.parse(rawText) : null;
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const code = payload?.error?.code || 'REQUEST_FAILED';
    const message = payload?.error?.message || `Request failed (${response.status}).`;
    throw new ApiError(response.status, code, message);
  }

  return payload;
}

// ============================================================================
// XSS-Safe DOM Construction Utilities (Zero innerHTML anywhere)
// ============================================================================

export function clearElement(el) {
  while (el && el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

export function createEl(tag, options = {}, children = []) {
  const el = document.createElement(tag);
  if (options.className) el.className = options.className;
  if (options.text !== undefined && options.text !== null) {
    el.textContent = String(options.text);
  }
  if (options.id) el.id = options.id;
  if (options.type) el.type = options.type;
  if (options.name) el.name = options.name;
  if (options.value !== undefined) el.value = String(options.value);
  if (options.placeholder) el.placeholder = options.placeholder;
  if (options.required) el.required = true;
  if (options.disabled) el.disabled = true;
  if (options.checked) el.checked = true;
  if (options.attrs) {
    for (const [k, v] of Object.entries(options.attrs)) {
      el.setAttribute(k, String(v));
    }
  }
  if (options.onClick) {
    el.addEventListener('click', options.onClick);
  }
  if (options.onChange) {
    el.addEventListener('change', options.onChange);
  }

  for (const child of children) {
    if (child === null || child === undefined) continue;
    if (typeof child === 'string') {
      el.appendChild(document.createTextNode(child));
    } else {
      el.appendChild(child);
    }
  }
  return el;
}

/**
 * Safely creates an external anchor link ONLY if the URL strictly starts with https://
 * Defense-in-depth against javascript: / data: XSS links.
 */
export function createSafeHttpsLink(url, label) {
  const raw = String(url || '').trim();
  if (!raw.startsWith('https://')) {
    return createEl('span', { className: 'state-text state-danger', text: '[Blocked non-HTTPS link]' });
  }
  const a = document.createElement('a');
  a.className = 'proposal-link';
  a.href = raw;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = label || raw;
  return a;
}

export function formatMoney(amount, currency = 'USD') {
  const num = Number(amount || 0);
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: String(currency || 'USD').toUpperCase(),
      maximumFractionDigits: 2,
    }).format(num);
  } catch {
    return `${currency} ${num.toFixed(2)}`;
  }
}

export function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateOnly(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function showToast(message, variant = 'success') {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const toast = createEl('div', {
    className: `toast ${variant}`,
    text: message,
    attrs: { role: 'status' },
  });
  region.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 4200);
}

export function buildEmptyState(title, description, actionLabel, onAction) {
  const children = [
    createEl('h3', { text: title }),
    createEl('p', { text: description }),
  ];
  if (actionLabel && onAction) {
    children.push(createEl('button', {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      text: actionLabel,
      onClick: onAction,
    }));
  }
  return createEl('div', { className: 'empty-state' }, children);
}
