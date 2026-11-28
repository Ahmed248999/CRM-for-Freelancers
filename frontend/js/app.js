// Main SPA Orchestrator — Wires Auth, Navigation, Modals, and Views (Zero Inline Scripts)

import { clearElement } from './api.js';
import {
  fetchCurrentUser,
  initAuthModule,
  loadAdminAudit,
  loadAdminLogs,
  loadAdminUsers,
  refreshBootstrapTab,
} from './auth.js';
import {
  closeClientDrawer,
  initClientsModule,
  loadClientsView,
  openCreateClientModal,
} from './clients.js';
import {
  initPipelineModule,
  loadPipelineView,
  openDealModal,
} from './pipeline.js';
import {
  initRemindersModule,
  loadDashboardView,
  loadRemindersView,
  openCreateReminderModal,
} from './reminders.js';

let currentUser = null;
let activeView = 'dashboard';

const VIEW_META = {
  dashboard: { title: 'Analytics Dashboard', ctaLabel: 'New Deal', ctaAction: () => openDealModal() },
  pipeline: { title: 'Deal Pipeline', ctaLabel: 'New Deal', ctaAction: () => openDealModal() },
  clients: { title: 'Clients & Leads', ctaLabel: 'Add Contact', ctaAction: () => openCreateClientModal() },
  reminders: { title: 'Reminders', ctaLabel: 'New Reminder', ctaAction: () => openCreateReminderModal() },
  'admin-users': { title: 'User Governance', ctaLabel: null, ctaAction: null },
  'admin-audit': { title: 'Audit Trail', ctaLabel: null, ctaAction: null },
  'admin-logs': { title: 'CloudWatch Logs', ctaLabel: null, ctaAction: null },
};

// ============================================================================
// Reusable Modal Controls
// ============================================================================

function openModal(title, contentNode) {
  const backdrop = document.getElementById('modal-backdrop');
  const titleEl = document.getElementById('modal-title');
  const bodyEl = document.getElementById('modal-body');
  setModalError('');
  if (titleEl) titleEl.textContent = title;
  if (bodyEl) {
    clearElement(bodyEl);
    bodyEl.appendChild(contentNode);
  }
  backdrop?.classList.remove('hidden');
}

function closeModal() {
  document.getElementById('modal-backdrop')?.classList.add('hidden');
  setModalError('');
}

function setModalError(message) {
  const el = document.getElementById('modal-error');
  if (!el) return;
  if (!message) {
    el.textContent = '';
    el.classList.add('hidden');
  } else {
    el.textContent = message;
    el.classList.remove('hidden');
  }
}

// ============================================================================
// Workspace Routing & Session State
// ============================================================================

async function activateView(viewName) {
  activeView = viewName;
  closeClientDrawer();

  document.querySelectorAll('.view-section').forEach((sec) => sec.classList.add('hidden'));
  document.getElementById(`view-${viewName}`)?.classList.remove('hidden');

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-view') === viewName);
  });

  const meta = VIEW_META[viewName] || VIEW_META.dashboard;
  const titleEl = document.getElementById('topbar-title');
  if (titleEl) titleEl.textContent = meta.title;

  const ctaBtn = document.getElementById('topbar-primary-action');
  if (ctaBtn) {
    if (meta.ctaLabel && meta.ctaAction) {
      ctaBtn.textContent = meta.ctaLabel;
      ctaBtn.classList.remove('hidden');
      ctaBtn.onclick = meta.ctaAction;
    } else {
      ctaBtn.classList.add('hidden');
      ctaBtn.onclick = null;
    }
  }

  if (viewName === 'dashboard') await loadDashboardView();
  if (viewName === 'pipeline') await loadPipelineView();
  if (viewName === 'clients') await loadClientsView();
  if (viewName === 'reminders') await loadRemindersView();
  if (viewName === 'admin-users') await loadAdminUsers(currentUser);
  if (viewName === 'admin-audit') await loadAdminAudit();
  if (viewName === 'admin-logs') await loadAdminLogs();
}

function showAuthenticatedWorkspace(user) {
  currentUser = user;
  document.getElementById('auth-view')?.classList.add('hidden');
  document.getElementById('app-shell')?.classList.remove('hidden');

  const nameEl = document.getElementById('sidebar-user-name');
  const subEl = document.getElementById('sidebar-user-sub');
  if (nameEl) nameEl.textContent = user.full_name;
  if (subEl) {
    subEl.textContent =
      user.role === 'admin'
        ? `Administrator · ${user.email}`
        : `Freelancer · ${user.base_currency}`;
  }

  const freelancerNav = document.getElementById('freelancer-nav');
  const adminNav = document.getElementById('admin-nav');

  if (user.role === 'admin') {
    freelancerNav?.classList.add('hidden');
    adminNav?.classList.remove('hidden');
    activateView('admin-users');
  } else {
    adminNav?.classList.add('hidden');
    freelancerNav?.classList.remove('hidden');
    activateView('dashboard');
  }
}

async function showAuthGate() {
  currentUser = null;
  closeModal();
  closeClientDrawer();
  document.getElementById('app-shell')?.classList.add('hidden');
  document.getElementById('auth-view')?.classList.remove('hidden');
  await refreshBootstrapTab();
}

async function bootstrap() {
  const modalHelpers = { openModal, closeModal, setModalError };

  document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);
  document.getElementById('modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal();
      closeClientDrawer();
    }
  });

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const view = btn.getAttribute('data-view');
      if (view) activateView(view);
    });
  });

  initAuthModule({
    onAuthenticated: showAuthenticatedWorkspace,
    onLoggedOut: showAuthGate,
  });
  initClientsModule(modalHelpers);
  initPipelineModule(modalHelpers);
  initRemindersModule(modalHelpers);

  const user = await fetchCurrentUser();
  if (user) {
    showAuthenticatedWorkspace(user);
  } else {
    await showAuthGate();
  }
}

document.addEventListener('DOMContentLoaded', bootstrap);
