// Auth & Admin Governance Frontend Module (Vanilla ES6+, Zero innerHTML, Zero localStorage tokens)

import {
  apiRequest,
  buildEmptyState,
  clearElement,
  createEl,
  formatDateTime,
  showToast,
} from './api.js';

let adminStatusFilter = '';
let auditOutcomeFilter = '';
let logServiceFilter = 'all';
let logLevelFilter = '';
let currentAdminUser = null;

function setAuthError(msg) {
  const el = document.getElementById('auth-error');
  if (!el) return;
  if (!msg) {
    el.textContent = '';
    el.classList.add('hidden');
  } else {
    el.textContent = msg;
    el.classList.remove('hidden');
  }
}

function switchAuthTab(mode) {
  setAuthError('');
  const tabs = {
    login: { btn: 'tab-login', form: 'login-form' },
    register: { btn: 'tab-register', form: 'register-form' },
    bootstrap: { btn: 'tab-bootstrap', form: 'bootstrap-form' },
  };

  for (const [key, ids] of Object.entries(tabs)) {
    const btn = document.getElementById(ids.btn);
    const form = document.getElementById(ids.form);
    const active = key === mode;
    if (btn) {
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    }
    if (form) {
      form.classList.toggle('hidden', !active);
    }
  }
}

export async function refreshBootstrapTab() {
  try {
    const data = await apiRequest('/api/auth/bootstrap-status');
    const tabBtn = document.getElementById('tab-bootstrap');
    const secretWrap = document.getElementById('boot-secret-wrap');
    if (tabBtn) {
      tabBtn.classList.toggle('hidden', !data.needs_admin_bootstrap);
    }
    if (secretWrap) {
      secretWrap.classList.toggle('hidden', !data.requires_secret);
    }
  } catch {
    // Ignore status check failures on initial load
  }
}

export async function fetchCurrentUser() {
  try {
    const data = await apiRequest('/api/auth/me');
    return data.user || null;
  } catch {
    return null;
  }
}

export function initAuthModule({ onAuthenticated, onLoggedOut }) {
  document.getElementById('tab-login')?.addEventListener('click', () => switchAuthTab('login'));
  document.getElementById('tab-register')?.addEventListener('click', () => switchAuthTab('register'));
  document.getElementById('tab-bootstrap')?.addEventListener('click', () => switchAuthTab('bootstrap'));

  document.getElementById('login-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError('');
    const form = e.currentTarget;
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;

    try {
      const payload = {
        email: form.email.value.trim(),
        password: form.password.value,
      };
      const data = await apiRequest('/api/auth/login', { method: 'POST', body: payload });
      form.reset();
      showToast('Signed in successfully.');
      onAuthenticated(data.user);
    } catch (err) {
      setAuthError(err.message);
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.getElementById('register-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError('');
    const form = e.currentTarget;
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;

    try {
      const payload = {
        full_name: form.full_name.value.trim(),
        email: form.email.value.trim(),
        password: form.password.value,
        base_currency: form.base_currency.value,
      };
      const data = await apiRequest('/api/auth/register', { method: 'POST', body: payload });
      form.reset();
      showToast('Freelancer workspace created.');
      onAuthenticated(data.user);
    } catch (err) {
      setAuthError(err.message);
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.getElementById('bootstrap-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    setAuthError('');
    const form = e.currentTarget;
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;

    try {
      const payload = {
        full_name: form.full_name.value.trim(),
        email: form.email.value.trim(),
        password: form.password.value,
        bootstrap_secret: form.bootstrap_secret ? form.bootstrap_secret.value : undefined,
      };
      const data = await apiRequest('/api/auth/bootstrap-admin', { method: 'POST', body: payload });
      form.reset();
      showToast('Administrator account initialized.');
      onAuthenticated(data.user);
    } catch (err) {
      setAuthError(err.message);
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.getElementById('btn-logout')?.addEventListener('click', async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST', body: {} });
    } catch {
      // Clear local UI state regardless
    }
    showToast('Session revoked. Signed out.');
    onLoggedOut();
  });

  // Admin filters
  document.querySelectorAll('[data-admin-status]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-admin-status]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      adminStatusFilter = btn.getAttribute('data-admin-status') || '';
      loadAdminUsers(currentAdminUser);
    });
  });

  document.querySelectorAll('[data-audit-outcome]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-audit-outcome]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      auditOutcomeFilter = btn.getAttribute('data-audit-outcome') || '';
      loadAdminAudit();
    });
  });

  document.getElementById('admin-logs-service')?.addEventListener('change', (e) => {
    logServiceFilter = e.currentTarget.value || 'all';
    loadAdminLogs();
  });

  document.querySelectorAll('[data-log-level]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-log-level]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      logLevelFilter = btn.getAttribute('data-log-level') || '';
      loadAdminLogs();
    });
  });

  document.getElementById('btn-refresh-logs')?.addEventListener('click', () => {
    loadAdminLogs();
  });
}

// ============================================================================
// Admin Governance Views (Users & Audit Events)
// ============================================================================

export async function loadAdminUsers(me) {
  currentAdminUser = me;
  const container = document.getElementById('admin-users-table');
  if (!container) return;
  clearElement(container);

  try {
    const qs = adminStatusFilter ? `?status=${encodeURIComponent(adminStatusFilter)}` : '';
    const data = await apiRequest(`/api/admin/users${qs}`);
    const users = data.users || [];

    if (users.length === 0) {
      container.appendChild(
        buildEmptyState('No accounts found', 'Accounts matching the selected status filter will appear here.')
      );
      return;
    }

    const table = createEl('table', { className: 'data-table' });
    const thead = createEl('thead', {}, [
      createEl('tr', {}, [
        createEl('th', { text: 'Account' }),
        createEl('th', { text: 'Role' }),
        createEl('th', { text: 'Status' }),
        createEl('th', { text: 'Currency' }),
        createEl('th', { text: 'Created' }),
        createEl('th', { className: 'num', text: 'Actions' }),
      ]),
    ]);
    const tbody = createEl('tbody');

    for (const user of users) {
      const isProtected = user.id === me?.id || user.role === 'admin';
      const nextStatus = user.status === 'active' ? 'suspended' : 'active';

      const statusText = createEl('span', {
        className: `state-text ${user.status === 'active' ? 'state-success' : 'state-danger'}`,
        text: user.status === 'active' ? 'Active' : 'Suspended',
      });

      const actionsCell = createEl('td', { className: 'num' });
      const actionWrap = createEl('div', { className: 'row-actions' });

      if (isProtected) {
        actionWrap.appendChild(createEl('span', { className: 'muted-meta', text: 'Protected admin' }));
      } else {
        actionWrap.appendChild(
          createEl('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            text: user.status === 'active' ? 'Suspend' : 'Reactivate',
            onClick: async () => {
              try {
                await apiRequest(`/api/admin/users/${encodeURIComponent(user.id)}/status`, {
                  method: 'PATCH',
                  body: { status: nextStatus },
                });
                showToast(`Account set to ${nextStatus}.`);
                loadAdminUsers(me);
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          })
        );

        actionWrap.appendChild(
          createEl('button', {
            type: 'button',
            className: 'btn btn-danger btn-sm',
            text: 'Delete',
            onClick: async () => {
              try {
                await apiRequest(`/api/admin/users/${encodeURIComponent(user.id)}`, {
                  method: 'DELETE',
                  body: {},
                });
                showToast('User account deleted.');
                loadAdminUsers(me);
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          })
        );
      }

      actionsCell.appendChild(actionWrap);

      tbody.appendChild(
        createEl('tr', {}, [
          createEl('td', {}, [
            createEl('div', { className: 'row-title', text: user.full_name }),
            createEl('div', { className: 'row-sub', text: user.email }),
          ]),
          createEl('td', { text: user.role === 'admin' ? 'Administrator' : 'Freelancer' }),
          createEl('td', {}, [statusText]),
          createEl('td', { className: 'mono', text: user.base_currency }),
          createEl('td', { className: 'mono', text: formatDateTime(user.created_at) }),
          actionsCell,
        ])
      );
    }

    table.appendChild(thead);
    table.appendChild(tbody);
    container.appendChild(table);
  } catch (err) {
    container.appendChild(createEl('div', { className: 'inline-alert error', text: err.message }));
  }
}

export async function loadAdminAudit() {
  const container = document.getElementById('admin-audit-table');
  if (!container) return;
  clearElement(container);

  try {
    const qs = auditOutcomeFilter ? `?outcome=${encodeURIComponent(auditOutcomeFilter)}` : '';
    const data = await apiRequest(`/api/admin/audit-events${qs}`);
    const events = data.audit_events || [];

    if (events.length === 0) {
      container.appendChild(
        buildEmptyState('No audit events recorded', 'Authentication and governance events will appear here automatically.')
      );
      return;
    }

    const table = createEl('table', { className: 'data-table' });
    const thead = createEl('thead', {}, [
      createEl('tr', {}, [
        createEl('th', { text: 'Timestamp' }),
        createEl('th', { text: 'Action' }),
        createEl('th', { text: 'Outcome' }),
        createEl('th', { text: 'Target' }),
        createEl('th', { text: 'IP Address' }),
        createEl('th', { text: 'Metadata' }),
      ]),
    ]);
    const tbody = createEl('tbody');

    for (const ev of events) {
      const outcomeClass =
        ev.outcome === 'success'
          ? 'state-success'
          : ev.outcome === 'denied'
          ? 'state-warning'
          : 'state-danger';

      const targetDesc = ev.target_type
        ? `${ev.target_type}${ev.target_id ? ` · ${String(ev.target_id).slice(0, 12)}` : ''}`
        : '—';

      const metaSummary =
        ev.metadata && Object.keys(ev.metadata).length > 0
          ? Object.entries(ev.metadata)
              .map(([k, v]) => `${k}: ${v}`)
              .join(' · ')
          : '—';

      tbody.appendChild(
        createEl('tr', {}, [
          createEl('td', { className: 'mono', text: formatDateTime(ev.created_at) }),
          createEl('td', { className: 'mono', text: ev.action }),
          createEl('td', {}, [createEl('span', { className: `state-text ${outcomeClass}`, text: ev.outcome })]),
          createEl('td', { className: 'mono', text: targetDesc }),
          createEl('td', { className: 'mono', text: ev.ip_address || '—' }),
          createEl('td', { className: 'row-sub', text: metaSummary }),
        ])
      );
    }

    table.appendChild(thead);
    table.appendChild(tbody);
    container.appendChild(table);
  } catch (err) {
    container.appendChild(createEl('div', { className: 'inline-alert error', text: err.message }));
  }
}

export async function loadAdminLogs() {
  const container = document.getElementById('admin-logs-table');
  const metaEl = document.getElementById('admin-logs-meta');
  if (!container) return;
  clearElement(container);

  try {
    const params = new URLSearchParams();
    if (logServiceFilter && logServiceFilter !== 'all') {
      params.set('service', logServiceFilter);
    }
    if (logLevelFilter) {
      params.set('level', logLevelFilter);
    }
    params.set('limit', '100');

    const data = await apiRequest(`/api/admin/logs?${params.toString()}`);
    const logs = data.logs || [];

    if (metaEl) {
      const sourceLabel = data.source === 'cloudwatch' ? 'AWS CloudWatch Logs' : 'Local Log Buffer';
      metaEl.textContent = `${sourceLabel} · ${logs.length} sanitized entries`;
    }

    if (logs.length === 0) {
      container.appendChild(
        buildEmptyState('No CloudWatch logs found', 'Matching sanitized events from Lambda log groups will appear here.')
      );
      return;
    }

    const table = createEl('table', { className: 'data-table' });
    const thead = createEl('thead', {}, [
      createEl('tr', {}, [
        createEl('th', { text: 'Timestamp' }),
        createEl('th', { text: 'Service / Log Group' }),
        createEl('th', { text: 'Level' }),
        createEl('th', { text: 'Event' }),
        createEl('th', { text: 'Details' }),
      ]),
    ]);
    const tbody = createEl('tbody');

    const SKIP_KEYS = new Set(['timestamp', 'level', 'service', 'event', 'logGroupName', 'logStreamName']);

    for (const entry of logs) {
      const levelClass =
        entry.level === 'error'
          ? 'state-danger'
          : entry.level === 'warn'
          ? 'state-warning'
          : 'state-success';

      const detailPairs = Object.entries(entry)
        .filter(([k, v]) => !SKIP_KEYS.has(k) && v !== null && v !== undefined && v !== '')
        .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);

      tbody.appendChild(
        createEl('tr', {}, [
          createEl('td', { className: 'mono', text: formatDateTime(entry.timestamp) }),
          createEl('td', {}, [
            createEl('div', { className: 'mono', text: entry.service || 'unknown' }),
            createEl('div', { className: 'row-sub', text: entry.logGroupName || '' }),
          ]),
          createEl('td', {}, [createEl('span', { className: `state-text ${levelClass}`, text: entry.level || 'info' })]),
          createEl('td', { className: 'mono', text: entry.event || 'log.entry' }),
          createEl('td', { className: 'row-sub', text: detailPairs.length > 0 ? detailPairs.join(' · ') : '—' }),
        ])
      );
    }

    table.appendChild(thead);
    table.appendChild(tbody);
    container.appendChild(table);
  } catch (err) {
    container.appendChild(createEl('div', { className: 'inline-alert error', text: err.message }));
  }
}
