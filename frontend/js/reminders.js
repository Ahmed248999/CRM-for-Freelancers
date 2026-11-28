// Reminders Checklist & Analytics Dashboard Frontend Module (Zero innerHTML)

import {
  apiRequest,
  buildEmptyState,
  clearElement,
  createEl,
  formatDateTime,
  formatMoney,
  showToast,
} from './api.js';
import { ensureClientsLoaded } from './clients.js';

let reminderStatusFilter = '';
let reminderSort = 'due_asc';
let modalHelpers = null;

const BUCKET_LABELS = {
  overdue: { text: 'Overdue', cls: 'state-danger' },
  due_today: { text: 'Due Today', cls: 'state-warning' },
  upcoming: { text: 'Upcoming', cls: 'state-neutral' },
  completed: { text: 'Completed', cls: 'state-success' },
};

export function initRemindersModule({ openModal, closeModal, setModalError }) {
  modalHelpers = { openModal, closeModal, setModalError };

  document.querySelectorAll('[data-reminder-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-reminder-filter]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      reminderStatusFilter = btn.getAttribute('data-reminder-filter') || '';
      loadRemindersView();
    });
  });

  document.getElementById('reminders-sort')?.addEventListener('change', (e) => {
    reminderSort = e.target.value;
    loadRemindersView();
  });
}

export async function openCreateReminderModal() {
  let clients = [];
  try {
    clients = await ensureClientsLoaded();
  } catch {
    clients = [];
  }

  const form = createEl('form', { className: 'form-stack' });
  const titleInput = createEl('input', {
    type: 'text',
    required: true,
    placeholder: 'Send revised contract terms',
  });

  // Default due date = tomorrow at 10:00 local time
  const defaultDue = new Date(Date.now() + 24 * 60 * 60 * 1000);
  defaultDue.setMinutes(0, 0, 0);
  const pad = (n) => String(n).padStart(2, '0');
  const localIso = `${defaultDue.getFullYear()}-${pad(defaultDue.getMonth() + 1)}-${pad(defaultDue.getDate())}T${pad(defaultDue.getHours())}:00`;

  const dueInput = createEl('input', {
    type: 'datetime-local',
    required: true,
    value: localIso,
  });

  const clientSelect = createEl('select', {}, [
    createEl('option', { value: '', text: 'None (general task)' }),
    ...clients.map((c) => createEl('option', { value: c.id, text: c.name })),
  ]);

  const notesInput = createEl('textarea', { placeholder: 'Additional follow-up details...' });

  form.appendChild(createEl('div', { className: 'field' }, [createEl('label', { text: 'Reminder title' }), titleInput]));
  form.appendChild(
    createEl('div', { className: 'form-row-2' }, [
      createEl('div', { className: 'field' }, [createEl('label', { text: 'Due date & time' }), dueInput]),
      createEl('div', { className: 'field' }, [createEl('label', { text: 'Linked contact' }), clientSelect]),
    ])
  );
  form.appendChild(createEl('div', { className: 'field' }, [createEl('label', { text: 'Notes' }), notesInput]));

  const submitBtn = createEl('button', { type: 'submit', className: 'btn btn-primary', text: 'Create Reminder' });
  form.appendChild(
    createEl('div', { className: 'modal-footer' }, [
      createEl('button', { type: 'button', className: 'btn btn-ghost', text: 'Cancel', onClick: modalHelpers.closeModal }),
      submitBtn,
    ])
  );

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    modalHelpers.setModalError('');
    submitBtn.disabled = true;

    try {
      const dueIso = new Date(dueInput.value).toISOString();
      await apiRequest('/api/reminders', {
        method: 'POST',
        body: {
          title: titleInput.value.trim(),
          due_at: dueIso,
          client_id: clientSelect.value || undefined,
          notes: notesInput.value.trim(),
        },
      });
      showToast('Reminder scheduled.');
      modalHelpers.closeModal();
      await loadRemindersView();
    } catch (err) {
      modalHelpers.setModalError(err.message);
    } finally {
      submitBtn.disabled = false;
    }
  });

  modalHelpers.openModal('New Reminder', form);
}

export async function loadRemindersView() {
  const container = document.getElementById('reminders-list-container');
  const countMeta = document.getElementById('reminders-count-meta');
  if (!container) return;
  clearElement(container);

  try {
    const params = new URLSearchParams();
    if (reminderStatusFilter) params.set('status', reminderStatusFilter);
    if (reminderSort) params.set('sort', reminderSort);

    const data = await apiRequest(`/api/reminders?${params.toString()}`);
    const reminders = data.reminders || [];

    if (countMeta) {
      countMeta.textContent = `${reminders.length} ${reminders.length === 1 ? 'task' : 'tasks'}`;
    }

    if (reminders.length === 0) {
      container.appendChild(
        buildEmptyState(
          'No reminders scheduled',
          'Add a follow-up task or move a deal to Negotiating to trigger an automatic 3-day reminder.',
          'New Reminder',
          () => openCreateReminderModal()
        )
      );
      return;
    }

    for (const rem of reminders) {
      const isCompleted = rem.status === 'completed';
      const bucketMeta = BUCKET_LABELS[rem.bucket] || BUCKET_LABELS.upcoming;

      const checkbox = createEl('input', {
        type: 'checkbox',
        className: 'reminder-checkbox',
        checked: isCompleted,
        attrs: { 'aria-label': `Mark "${rem.title}" complete` },
        onChange: async (e) => {
          const nextStatus = e.target.checked ? 'completed' : 'pending';
          try {
            const res = await apiRequest(`/api/reminders/${encodeURIComponent(rem.id)}/status`, {
              method: 'PATCH',
              body: { status: nextStatus },
            });
            if (res.logged_interaction) {
              showToast('Reminder completed — follow-up logged to client timeline.');
            } else {
              showToast(`Reminder marked ${nextStatus}.`);
            }
            loadRemindersView();
          } catch (err) {
            showToast(err.message, 'error');
            loadRemindersView();
          }
        },
      });

      const metaParts = [
        `Due ${formatDateTime(rem.due_at)}`,
        rem.client_name ? `Contact: ${rem.client_name}` : null,
        rem.deal_title ? `Deal: ${rem.deal_title}` : null,
      ].filter(Boolean);

      const row = createEl('div', { className: 'reminder-row' }, [
        createEl('div', { className: 'reminder-left' }, [
          checkbox,
          createEl('div', {}, [
            createEl('div', {
              className: `reminder-title${isCompleted ? ' completed' : ''}`,
              text: rem.title,
            }),
            createEl('div', { className: 'reminder-meta', text: metaParts.join(' · ') }),
            rem.notes ? createEl('div', { className: 'row-sub', text: rem.notes }) : null,
          ]),
        ]),
        createEl('div', { className: 'row-actions' }, [
          createEl('span', { className: `state-text ${bucketMeta.cls}`, text: bucketMeta.text }),
          createEl('button', {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            text: 'Delete',
            onClick: async () => {
              try {
                await apiRequest(`/api/reminders/${encodeURIComponent(rem.id)}`, {
                  method: 'DELETE',
                  body: {},
                });
                showToast('Reminder deleted.');
                loadRemindersView();
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          }),
        ]),
      ]);

      container.appendChild(row);
    }
  } catch (err) {
    container.appendChild(createEl('div', { className: 'inline-alert error', text: err.message }));
  }
}

// ============================================================================
// Analytics Dashboard View (GET /api/dashboard)
// ============================================================================

export async function loadDashboardView() {
  const kpiWrap = document.getElementById('dashboard-kpis');
  const stageWrap = document.getElementById('dashboard-stage-table');
  const urgentWrap = document.getElementById('dashboard-urgent-list');
  const dormantWrap = document.getElementById('dashboard-dormant-table');
  const currencyNote = document.getElementById('dashboard-currency-note');
  const urgentMeta = document.getElementById('dashboard-urgent-meta');
  const dormantMeta = document.getElementById('dashboard-dormant-meta');

  if (!kpiWrap) return;
  clearElement(kpiWrap);
  clearElement(stageWrap);
  clearElement(urgentWrap);
  clearElement(dormantWrap);

  try {
    const data = await apiRequest('/api/dashboard');
    const dash = data.dashboard;
    const m = dash.metrics;
    const baseCurrency = dash.base_currency || 'USD';

    if (currencyNote) {
      currencyNote.textContent = `Base: ${baseCurrency} · Source: ${dash.currency_source}`;
    }

    // 1. 4-Column KPI Strip
    const kpis = [
      {
        label: 'Active Pipeline Value',
        value: formatMoney(m.active_pipeline_value, baseCurrency),
        sub: `${m.active_deals_count} active deals`,
      },
      {
        label: 'Won Revenue',
        value: formatMoney(m.won_revenue_value, baseCurrency),
        sub: `${m.won_deals_count} won · ${m.lost_deals_count} lost`,
      },
      {
        label: 'Win / Loss Conversion',
        value: `${m.win_loss_conversion_rate}%`,
        sub: `${m.clients_count} clients · ${m.leads_count} leads`,
      },
      {
        label: 'Urgent Reminders',
        value: String(m.overdue_reminders_count + m.due_today_reminders_count),
        sub: `${m.overdue_reminders_count} overdue · ${m.due_today_reminders_count} due today`,
      },
    ];

    for (const kpi of kpis) {
      kpiWrap.appendChild(
        createEl('div', { className: 'kpi-cell' }, [
          createEl('div', { className: 'kpi-label', text: kpi.label }),
          createEl('div', { className: 'kpi-value', text: kpi.value }),
          createEl('div', { className: 'kpi-sub', text: kpi.sub }),
        ])
      );
    }

    // 2. Pipeline by Stage Breakdown
    const stages = ['New', 'Contacted', 'Negotiating', 'Won', 'Lost'];
    const maxVal = Math.max(
      1,
      ...stages.map((s) => Number(dash.stage_breakdown?.[s]?.converted_value || 0))
    );

    const stageTable = createEl('table', { className: 'data-table' });
    stageTable.appendChild(
      createEl('thead', {}, [
        createEl('tr', {}, [
          createEl('th', { text: 'Stage' }),
          createEl('th', { className: 'num', text: 'Deals' }),
          createEl('th', { className: 'num', text: `Value (${baseCurrency})` }),
        ]),
      ])
    );

    const stageBody = createEl('tbody');
    for (const s of stages) {
      const entry = dash.stage_breakdown?.[s] || { count: 0, converted_value: 0 };
      const pct = Math.min(100, Math.round((Number(entry.converted_value) / maxVal) * 100));
      const barFill = createEl('div', { className: 'bar-fill' });
      barFill.style.width = `${pct}%`;

      stageBody.appendChild(
        createEl('tr', {}, [
          createEl('td', {}, [
            createEl('div', { className: 'row-title', text: s }),
            createEl('div', { className: 'bar-track' }, [barFill]),
          ]),
          createEl('td', { className: 'num', text: String(entry.count) }),
          createEl('td', { className: 'num', text: formatMoney(entry.converted_value, baseCurrency) }),
        ])
      );
    }
    stageTable.appendChild(stageBody);
    stageWrap.appendChild(stageTable);

    // 3. Urgent Follow-Ups (Overdue + Due Today)
    const urgent = [...(dash.overdue_reminders || []), ...(dash.due_today_reminders || [])];
    if (urgentMeta) {
      urgentMeta.textContent = `${urgent.length} pending`;
    }

    if (urgent.length === 0) {
      urgentWrap.appendChild(
        buildEmptyState('All caught up', 'No overdue or due-today follow-up reminders right now.')
      );
    } else {
      for (const rem of urgent.slice(0, 6)) {
        const isOverdue = rem.bucket === 'overdue';
        urgentWrap.appendChild(
          createEl('div', { className: 'timeline-item' }, [
            createEl('div', {}, [
              createEl('div', { className: 'row-title', text: rem.title }),
              createEl('div', {
                className: 'row-sub',
                text: `${formatDateTime(rem.due_at)}${rem.client_name ? ` · ${rem.client_name}` : ''}`,
              }),
            ]),
            createEl('span', {
              className: `state-text ${isOverdue ? 'state-danger' : 'state-warning'}`,
              text: isOverdue ? 'Overdue' : 'Due Today',
            }),
          ])
        );
      }
    }

    // 4. Dormant Deals (>7 Days Inactive)
    const dormant = dash.dormant_deals || [];
    if (dormantMeta) {
      dormantMeta.textContent = `${dormant.length} flagged`;
    }

    if (dormant.length === 0) {
      dormantWrap.appendChild(
        buildEmptyState('No dormant deals', 'All active pipeline deals have had activity within the past 7 days.')
      );
    } else {
      const dTable = createEl('table', { className: 'data-table' });
      dTable.appendChild(
        createEl('thead', {}, [
          createEl('tr', {}, [
            createEl('th', { text: 'Deal' }),
            createEl('th', { text: 'Client' }),
            createEl('th', { text: 'Stage' }),
            createEl('th', { className: 'num', text: 'Inactive' }),
            createEl('th', { className: 'num', text: `Value (${baseCurrency})` }),
          ]),
        ])
      );
      const dBody = createEl('tbody');
      for (const deal of dormant) {
        dBody.appendChild(
          createEl('tr', {}, [
            createEl('td', { className: 'row-title', text: deal.title }),
            createEl('td', { text: deal.client_name }),
            createEl('td', { text: deal.stage }),
            createEl('td', { className: 'num state-text state-warning', text: `${deal.inactive_days}d` }),
            createEl('td', { className: 'num', text: formatMoney(deal.converted_amount, baseCurrency) }),
          ])
        );
      }
      dTable.appendChild(dBody);
      dormantWrap.appendChild(dTable);
    }
  } catch (err) {
    kpiWrap.appendChild(createEl('div', { className: 'inline-alert error', text: err.message }));
  }
}
