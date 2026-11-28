// Deal Pipeline Kanban Board Frontend Module (Optimistic Concurrency + Drag & Drop, Zero innerHTML)

import {
  apiRequest,
  buildEmptyState,
  clearElement,
  createEl,
  formatDateOnly,
  formatMoney,
  showToast,
} from './api.js';
import { ensureClientsLoaded, openCreateClientModal } from './clients.js';

const STAGES = ['New', 'Contacted', 'Negotiating', 'Won', 'Lost'];
const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'EGP', 'AED', 'SAR', 'CHF', 'JPY'];

let pipelineSearch = '';
let pipelineSort = 'created_desc';
let modalHelpers = null;
let currentDeals = [];

export function initPipelineModule({ openModal, closeModal, setModalError }) {
  modalHelpers = { openModal, closeModal, setModalError };

  let searchTimer = null;
  document.getElementById('pipeline-search')?.addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      pipelineSearch = e.target.value.trim();
      loadPipelineView();
    }, 220);
  });

  document.getElementById('pipeline-sort')?.addEventListener('change', (e) => {
    pipelineSort = e.target.value;
    loadPipelineView();
  });
}

async function moveDealStage(deal, toStage) {
  if (deal.stage === toStage) return;

  try {
    const res = await apiRequest(`/api/deals/${encodeURIComponent(deal.id)}/stage`, {
      method: 'PATCH',
      body: {
        expected_from_stage: deal.stage,
        to_stage: toStage,
      },
    });

    if (res.triggers?.client_promoted_to_client) {
      showToast(`Deal moved to Won — linked lead promoted to Client.`);
    } else if (res.triggers?.auto_reminder) {
      showToast(`Deal moved to Negotiating — 3-day follow-up reminder scheduled.`);
    } else {
      showToast(`Deal moved to ${toStage}.`);
    }

    await loadPipelineView();
  } catch (err) {
    showToast(err.message, 'error');
    // Refresh board on 409 optimistic concurrency conflict
    if (err.status === 409) {
      await loadPipelineView();
    }
  }
}

export async function openDealModal(existingDeal = null) {
  const isEdit = Boolean(existingDeal);
  let clients = [];
  try {
    clients = await ensureClientsLoaded();
  } catch (err) {
    showToast(err.message, 'error');
    return;
  }

  if (!isEdit && clients.length === 0) {
    modalHelpers.openModal(
      'Create a Contact First',
      buildEmptyState(
        'No leads or clients available',
        'Deals must be linked to one of your contacts. Add a lead or client first.',
        'Add Contact',
        () => {
          modalHelpers.closeModal();
          openCreateClientModal();
        }
      )
    );
    return;
  }

  const form = createEl('form', { className: 'form-stack' });
  const titleInput = createEl('input', {
    type: 'text',
    required: true,
    value: existingDeal?.title || '',
    placeholder: 'Cloud Architecture Audit',
  });

  const clientSelect = createEl(
    'select',
    { required: true, disabled: isEdit },
    clients.map((c) => createEl('option', { value: c.id, text: `${c.name}${c.company ? ` (${c.company})` : ''}` }))
  );
  if (existingDeal?.client_id) {
    clientSelect.value = existingDeal.client_id;
  }

  const amountInput = createEl('input', {
    type: 'number',
    required: true,
    value: existingDeal ? String(existingDeal.amount) : '4500',
    attrs: { min: '0', step: '0.01' },
  });

  const currencySelect = createEl(
    'select',
    {},
    CURRENCIES.map((c) => createEl('option', { value: c, text: c }))
  );
  currencySelect.value = existingDeal?.currency || 'USD';

  const stageSelect = createEl(
    'select',
    {},
    STAGES.map((s) => createEl('option', { value: s, text: s }))
  );
  stageSelect.value = existingDeal?.stage || 'New';

  const closeDateInput = createEl('input', {
    type: 'date',
    value: existingDeal?.expected_close_date ? String(existingDeal.expected_close_date).slice(0, 10) : '',
  });

  const notesInput = createEl('textarea', { placeholder: 'Deliverables, timeline milestones, pricing structure...' });
  notesInput.value = existingDeal?.notes || '';

  form.appendChild(createEl('div', { className: 'field' }, [createEl('label', { text: 'Deal title' }), titleInput]));
  if (!isEdit) {
    form.appendChild(createEl('div', { className: 'field' }, [createEl('label', { text: 'Client or lead' }), clientSelect]));
  }

  form.appendChild(
    createEl('div', { className: 'form-row-2' }, [
      createEl('div', { className: 'field' }, [createEl('label', { text: 'Deal value' }), amountInput]),
      createEl('div', { className: 'field' }, [createEl('label', { text: 'Currency' }), currencySelect]),
    ])
  );

  const row2Children = [
    createEl('div', { className: 'field' }, [createEl('label', { text: 'Expected close date' }), closeDateInput]),
  ];
  if (!isEdit) {
    row2Children.unshift(createEl('div', { className: 'field' }, [createEl('label', { text: 'Initial stage' }), stageSelect]));
  }
  form.appendChild(createEl('div', { className: 'form-row-2' }, row2Children));
  form.appendChild(createEl('div', { className: 'field' }, [createEl('label', { text: 'Notes' }), notesInput]));

  const submitBtn = createEl('button', {
    type: 'submit',
    className: 'btn btn-primary',
    text: isEdit ? 'Save Deal' : 'Create Deal',
  });

  const footerBtns = [
    createEl('button', {
      type: 'button',
      className: 'btn btn-ghost',
      text: 'Cancel',
      onClick: modalHelpers.closeModal,
    }),
    submitBtn,
  ];

  if (isEdit) {
    footerBtns.unshift(
      createEl('button', {
        type: 'button',
        className: 'btn btn-danger',
        text: 'Delete Deal',
        onClick: async () => {
          try {
            await apiRequest(`/api/deals/${encodeURIComponent(existingDeal.id)}`, {
              method: 'DELETE',
              body: {},
            });
            showToast('Deal deleted.');
            modalHelpers.closeModal();
            await loadPipelineView();
          } catch (err) {
            modalHelpers.setModalError(err.message);
          }
        },
      })
    );
  }

  form.appendChild(createEl('div', { className: 'modal-footer' }, footerBtns));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    modalHelpers.setModalError('');
    submitBtn.disabled = true;

    try {
      const payload = {
        title: titleInput.value.trim(),
        amount: Number(amountInput.value || 0),
        currency: currencySelect.value,
        expected_close_date: closeDateInput.value || null,
        notes: notesInput.value.trim(),
      };
      if (!isEdit) {
        payload.client_id = clientSelect.value;
        payload.stage = stageSelect.value;
        await apiRequest('/api/deals', { method: 'POST', body: payload });
        showToast('Deal added to pipeline.');
      } else {
        await apiRequest(`/api/deals/${encodeURIComponent(existingDeal.id)}`, {
          method: 'PATCH',
          body: payload,
        });
        showToast('Deal updated.');
      }
      modalHelpers.closeModal();
      await loadPipelineView();
    } catch (err) {
      modalHelpers.setModalError(err.message);
    } finally {
      submitBtn.disabled = false;
    }
  });

  modalHelpers.openModal(isEdit ? 'Edit Deal' : 'New Deal', form);
}

export async function loadPipelineView() {
  const board = document.getElementById('kanban-board');
  const rateMeta = document.getElementById('pipeline-rate-meta');
  if (!board) return;
  clearElement(board);

  try {
    const params = new URLSearchParams();
    if (pipelineSearch) params.set('search', pipelineSearch);
    if (pipelineSort) params.set('sort', pipelineSort);

    const data = await apiRequest(`/api/deals?${params.toString()}`);
    currentDeals = data.deals || [];
    const baseCurrency = data.currency_meta?.base_currency || 'USD';

    if (rateMeta) {
      rateMeta.textContent = `Converted to ${baseCurrency} · Rate source: ${data.currency_meta?.source || 'cache'}`;
    }

    for (const stage of STAGES) {
      const stageDeals = currentDeals.filter((d) => d.stage === stage);
      const stageTotal = stageDeals.reduce((acc, d) => acc + Number(d.converted_amount || 0), 0);

      const column = createEl('section', {
        className: 'kanban-column',
        attrs: { 'data-stage': stage, 'aria-label': `${stage} stage` },
      });

      column.addEventListener('dragover', (e) => {
        e.preventDefault();
        column.classList.add('drag-over');
      });
      column.addEventListener('dragleave', () => {
        column.classList.remove('drag-over');
      });
      column.addEventListener('drop', (e) => {
        e.preventDefault();
        column.classList.remove('drag-over');
        const draggedId = e.dataTransfer?.getData('text/plain');
        const deal = currentDeals.find((d) => d.id === draggedId);
        if (deal && deal.stage !== stage) {
          moveDealStage(deal, stage);
        }
      });

      const header = createEl('div', { className: 'kanban-col-header' }, [
        createEl('div', { className: 'kanban-col-top' }, [
          createEl('span', { className: 'kanban-col-title', text: stage }),
          createEl('span', { className: 'kanban-col-count', text: String(stageDeals.length) }),
        ]),
        createEl('div', { className: 'kanban-col-total', text: formatMoney(stageTotal, baseCurrency) }),
      ]);

      const cardsWrap = createEl('div', { className: 'kanban-cards' });

      if (stageDeals.length === 0) {
        cardsWrap.appendChild(createEl('p', { className: 'muted-meta', text: 'No deals in this stage.' }));
      } else {
        for (const deal of stageDeals) {
          const card = createEl('article', {
            className: 'deal-card',
            attrs: { draggable: 'true', 'data-deal-id': deal.id },
          });

          card.addEventListener('dragstart', (e) => {
            card.classList.add('dragging');
            e.dataTransfer?.setData('text/plain', deal.id);
          });
          card.addEventListener('dragend', () => {
            card.classList.remove('dragging');
          });

          const stageSelect = createEl(
            'select',
            {
              className: 'deal-stage-select',
              attrs: { 'aria-label': `Move ${deal.title} stage` },
              onChange: (e) => moveDealStage(deal, e.target.value),
            },
            STAGES.map((s) => createEl('option', { value: s, text: `Stage: ${s}` }))
          );
          stageSelect.value = deal.stage;

          const cardChildren = [
            createEl('div', { className: 'deal-title', text: deal.title }),
            createEl('div', {
              className: 'deal-meta-line',
              text: `${deal.client_name}${deal.client_type ? ` · ${deal.client_type === 'client' ? 'Client' : 'Lead'}` : ''}`,
            }),
            createEl('div', { className: 'deal-amount', text: formatMoney(deal.amount, deal.currency) }),
          ];

          if (deal.currency !== baseCurrency) {
            cardChildren.push(
              createEl('div', {
                className: 'deal-converted',
                text: `≈ ${formatMoney(deal.converted_amount, baseCurrency)}`,
              })
            );
          }

          if (deal.expected_close_date) {
            cardChildren.push(
              createEl('div', {
                className: 'deal-meta-line',
                text: `Close: ${formatDateOnly(deal.expected_close_date)}`,
              })
            );
          }

          cardChildren.push(
            createEl('div', { className: 'deal-card-footer' }, [
              stageSelect,
              createEl('button', {
                type: 'button',
                className: 'btn btn-ghost btn-sm',
                text: 'Edit',
                onClick: () => openDealModal(deal),
              }),
            ])
          );

          for (const child of cardChildren) {
            card.appendChild(child);
          }
          cardsWrap.appendChild(card);
        }
      }

      column.appendChild(header);
      column.appendChild(cardsWrap);
      board.appendChild(column);
    }
  } catch (err) {
    board.appendChild(createEl('div', { className: 'inline-alert error', text: err.message }));
  }
}
