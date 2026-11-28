// Clients, Leads, Interaction Timeline & Proposals Frontend Module (Zero innerHTML)

import {
  apiRequest,
  buildEmptyState,
  clearElement,
  createEl,
  createSafeHttpsLink,
  formatDateTime,
  formatMoney,
  showToast,
} from './api.js';

let currentFilterType = '';
let currentSearch = '';
let currentSort = 'created_desc';
let modalHelpers = null;
let cachedClients = [];

export function getCachedClients() {
  return cachedClients;
}

export async function ensureClientsLoaded() {
  const data = await apiRequest('/api/clients?sort=name_asc');
  cachedClients = data.clients || [];
  return cachedClients;
}

export function initClientsModule({ openModal, closeModal, setModalError }) {
  modalHelpers = { openModal, closeModal, setModalError };

  document.querySelectorAll('[data-client-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-client-filter]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      currentFilterType = btn.getAttribute('data-client-filter') || '';
      loadClientsView();
    });
  });

  let searchTimer = null;
  document.getElementById('clients-search')?.addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      currentSearch = e.target.value.trim();
      loadClientsView();
    }, 220);
  });

  document.getElementById('clients-sort')?.addEventListener('change', (e) => {
    currentSort = e.target.value;
    loadClientsView();
  });

  document.getElementById('btn-close-drawer')?.addEventListener('click', closeClientDrawer);
  document.getElementById('drawer-backdrop')?.addEventListener('click', closeClientDrawer);
}

export function openCreateClientModal(existingClient = null) {
  const isEdit = Boolean(existingClient);
  const form = createEl('form', { className: 'form-stack' });

  const nameInput = createEl('input', {
    type: 'text',
    name: 'name',
    required: true,
    value: existingClient?.name || '',
    placeholder: 'Jordan Patel',
  });
  const companyInput = createEl('input', {
    type: 'text',
    name: 'company',
    value: existingClient?.company || '',
    placeholder: 'Northwind Labs',
  });
  const emailInput = createEl('input', {
    type: 'email',
    name: 'email',
    value: existingClient?.email || '',
    placeholder: 'jordan@northwind.example',
  });
  const phoneInput = createEl('input', {
    type: 'tel',
    name: 'phone',
    value: existingClient?.phone || '',
    placeholder: '+1 555 014 8892',
  });
  const typeSelect = createEl('select', { name: 'type' }, [
    createEl('option', { value: 'lead', text: 'Lead' }),
    createEl('option', { value: 'client', text: 'Client' }),
  ]);
  typeSelect.value = existingClient?.type || 'lead';

  const notesInput = createEl('textarea', {
    name: 'notes',
    placeholder: 'Project context, scope expectations, billing notes...',
  });
  notesInput.value = existingClient?.notes || '';

  form.appendChild(createEl('div', { className: 'field' }, [createEl('label', { text: 'Contact name' }), nameInput]));

  const row1 = createEl('div', { className: 'form-row-2' }, [
    createEl('div', { className: 'field' }, [createEl('label', { text: 'Company' }), companyInput]),
    createEl('div', { className: 'field' }, [createEl('label', { text: 'Email' }), emailInput]),
  ]);
  form.appendChild(row1);

  const row2Children = [
    createEl('div', { className: 'field' }, [createEl('label', { text: 'Phone' }), phoneInput]),
  ];
  if (!isEdit) {
    row2Children.push(createEl('div', { className: 'field' }, [createEl('label', { text: 'Record type' }), typeSelect]));
  }
  form.appendChild(createEl('div', { className: 'form-row-2' }, row2Children));
  form.appendChild(createEl('div', { className: 'field' }, [createEl('label', { text: 'Notes' }), notesInput]));

  const submitBtn = createEl('button', {
    type: 'submit',
    className: 'btn btn-primary',
    text: isEdit ? 'Save Changes' : 'Add Contact',
  });
  form.appendChild(
    createEl('div', { className: 'modal-footer' }, [
      createEl('button', {
        type: 'button',
        className: 'btn btn-ghost',
        text: 'Cancel',
        onClick: modalHelpers.closeModal,
      }),
      submitBtn,
    ])
  );

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    modalHelpers.setModalError('');
    submitBtn.disabled = true;

    try {
      const payload = {
        name: nameInput.value.trim(),
        company: companyInput.value.trim(),
        email: emailInput.value.trim(),
        phone: phoneInput.value.trim(),
        notes: notesInput.value.trim(),
      };
      if (!isEdit) {
        payload.type = typeSelect.value;
        await apiRequest('/api/clients', { method: 'POST', body: payload });
        showToast('Contact created.');
      } else {
        await apiRequest(`/api/clients/${encodeURIComponent(existingClient.id)}`, {
          method: 'PATCH',
          body: payload,
        });
        showToast('Contact updated.');
      }
      modalHelpers.closeModal();
      await loadClientsView();
    } catch (err) {
      modalHelpers.setModalError(err.message);
    } finally {
      submitBtn.disabled = false;
    }
  });

  modalHelpers.openModal(isEdit ? 'Edit Contact' : 'New Contact', form);
}

export async function loadClientsView() {
  const container = document.getElementById('clients-table-container');
  const countMeta = document.getElementById('clients-count-meta');
  if (!container) return;
  clearElement(container);

  try {
    const params = new URLSearchParams();
    if (currentFilterType) params.set('type', currentFilterType);
    if (currentSearch) params.set('search', currentSearch);
    if (currentSort) params.set('sort', currentSort);

    const data = await apiRequest(`/api/clients?${params.toString()}`);
    const clients = data.clients || [];
    cachedClients = clients;

    if (countMeta) {
      countMeta.textContent = `${clients.length} ${clients.length === 1 ? 'record' : 'records'}`;
    }

    if (clients.length === 0) {
      container.appendChild(
        buildEmptyState(
          'No contacts found',
          'Add your first lead or client to track deals, interactions, and HTTPS proposals.',
          'Add Contact',
          () => openCreateClientModal()
        )
      );
      return;
    }

    const table = createEl('table', { className: 'data-table' });
    const thead = createEl('thead', {}, [
      createEl('tr', {}, [
        createEl('th', { text: 'Contact' }),
        createEl('th', { text: 'Type' }),
        createEl('th', { text: 'Contact Info' }),
        createEl('th', { className: 'num', text: 'Deals' }),
        createEl('th', { className: 'num', text: 'Timeline' }),
        createEl('th', { className: 'num', text: 'Actions' }),
      ]),
    ]);
    const tbody = createEl('tbody');

    for (const client of clients) {
      const typeLabel = createEl('span', {
        className: `state-text ${client.type === 'client' ? 'state-success' : 'state-neutral'}`,
        text: client.type === 'client' ? 'Client' : 'Lead',
      });

      const infoParts = [client.email, client.phone].filter(Boolean).join(' · ') || '—';

      const actions = createEl('div', { className: 'row-actions' }, [
        createEl('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          text: 'Timeline',
          onClick: () => openClientDrawer(client.id),
        }),
      ]);

      if (client.type === 'lead') {
        actions.appendChild(
          createEl('button', {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            text: 'Convert',
            onClick: async () => {
              try {
                await apiRequest(`/api/clients/${encodeURIComponent(client.id)}/convert`, {
                  method: 'PATCH',
                  body: {},
                });
                showToast(`${client.name} converted to active Client.`);
                loadClientsView();
              } catch (err) {
                showToast(err.message, 'error');
              }
            },
          })
        );
      }

      actions.appendChild(
        createEl('button', {
          type: 'button',
          className: 'btn btn-ghost btn-sm',
          text: 'Edit',
          onClick: () => openCreateClientModal(client),
        })
      );

      actions.appendChild(
        createEl('button', {
          type: 'button',
          className: 'btn btn-danger btn-sm',
          text: 'Delete',
          onClick: async () => {
            try {
              await apiRequest(`/api/clients/${encodeURIComponent(client.id)}`, {
                method: 'DELETE',
                body: {},
              });
              showToast('Contact deleted.');
              loadClientsView();
            } catch (err) {
              showToast(err.message, 'error');
            }
          },
        })
      );

      tbody.appendChild(
        createEl('tr', {}, [
          createEl('td', {}, [
            createEl('div', { className: 'row-title', text: client.name }),
            createEl('div', { className: 'row-sub', text: client.company || 'Independent' }),
          ]),
          createEl('td', {}, [typeLabel]),
          createEl('td', { className: 'row-sub', text: infoParts }),
          createEl('td', { className: 'num', text: String(client.deals_count || 0) }),
          createEl('td', { className: 'num', text: String(client.interactions_count || 0) }),
          createEl('td', { className: 'num' }, [actions]),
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

// ============================================================================
// Client Detail Drawer: Interaction Timeline & Proposals
// ============================================================================

export function closeClientDrawer() {
  document.getElementById('drawer-backdrop')?.classList.add('hidden');
  document.getElementById('client-drawer')?.classList.add('hidden');
}

export async function openClientDrawer(clientId) {
  const backdrop = document.getElementById('drawer-backdrop');
  const drawer = document.getElementById('client-drawer');
  const titleEl = document.getElementById('drawer-client-name');
  const metaEl = document.getElementById('drawer-client-meta');
  const bodyEl = document.getElementById('drawer-body');
  if (!drawer || !bodyEl) return;

  backdrop?.classList.remove('hidden');
  drawer.classList.remove('hidden');
  clearElement(bodyEl);
  bodyEl.appendChild(createEl('p', { className: 'muted-meta', text: 'Loading client timeline and proposals...' }));

  try {
    const data = await apiRequest(`/api/clients/${encodeURIComponent(clientId)}`);
    const { client, deals, interactions, proposals } = data;

    titleEl.textContent = client.name;
    metaEl.textContent = [
      client.type === 'client' ? 'Client' : 'Lead',
      client.company || 'Independent',
      client.email,
      client.phone,
    ]
      .filter(Boolean)
      .join(' · ');

    clearElement(bodyEl);

    // 1. Notes & Overview
    if (client.notes) {
      bodyEl.appendChild(
        createEl('section', { className: 'drawer-section' }, [
          createEl('h3', { text: 'Notes' }),
          createEl('p', { className: 'form-note', text: client.notes }),
        ])
      );
    }

    // 2. Proposals Section (with strict https:// form)
    const proposalSection = createEl('section', { className: 'drawer-section' }, [
      createEl('h3', { text: `Proposals (${proposals.length})` }),
    ]);

    const propError = createEl('div', { className: 'inline-alert error hidden' });
    const propForm = createEl('form', { className: 'form-stack' });
    const propTitle = createEl('input', { type: 'text', required: true, placeholder: 'Q4 Retainer Proposal' });
    const propUrl = createEl('input', {
      type: 'url',
      required: true,
      placeholder: 'https://docs.example.com/proposal.pdf',
    });
    const propAmount = createEl('input', { type: 'number', value: '2500', attrs: { min: '0', step: '0.01' } });
    const propCurrency = createEl('select', {}, [
      'USD', 'EUR', 'GBP', 'CAD', 'AUD', 'EGP', 'AED', 'SAR',
    ].map((c) => createEl('option', { value: c, text: c })));

    propForm.appendChild(createEl('div', { className: 'field' }, [createEl('label', { text: 'Proposal title' }), propTitle]));
    propForm.appendChild(
      createEl('div', { className: 'field' }, [createEl('label', { text: 'Document URL (must start with https://)' }), propUrl])
    );
    propForm.appendChild(
      createEl('div', { className: 'form-row-2' }, [
        createEl('div', { className: 'field' }, [createEl('label', { text: 'Amount' }), propAmount]),
        createEl('div', { className: 'field' }, [createEl('label', { text: 'Currency' }), propCurrency]),
      ])
    );
    const propSubmit = createEl('button', { type: 'submit', className: 'btn btn-secondary btn-sm', text: 'Save Proposal' });
    propForm.appendChild(propError);
    propForm.appendChild(propSubmit);

    propForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      propError.textContent = '';
      propError.classList.add('hidden');
      propSubmit.disabled = true;

      try {
        await apiRequest('/api/proposals', {
          method: 'POST',
          body: {
            client_id: client.id,
            deal_id: deals[0]?.id || undefined,
            title: propTitle.value.trim(),
            document_url: propUrl.value.trim(),
            amount: Number(propAmount.value || 0),
            currency: propCurrency.value,
            status: 'sent',
          },
        });
        showToast('Proposal attached.');
        openClientDrawer(client.id);
      } catch (err) {
        propError.textContent = err.message;
        propError.classList.remove('hidden');
      } finally {
        propSubmit.disabled = false;
      }
    });

    proposalSection.appendChild(propForm);

    if (proposals.length > 0) {
      const propList = createEl('div', { className: 'timeline-list' });
      for (const prop of proposals) {
        propList.appendChild(
          createEl('div', { className: 'timeline-item' }, [
            createEl('div', {}, [
              createEl('div', { className: 'row-title', text: prop.title }),
              createEl('div', {
                className: 'row-sub mono',
                text: `${formatMoney(prop.amount, prop.currency)} · ${prop.status} · ${formatDateTime(prop.created_at)}`,
              }),
              createSafeHttpsLink(prop.document_url, prop.document_url),
            ]),
          ])
        );
      }
      proposalSection.appendChild(propList);
    }
    bodyEl.appendChild(proposalSection);

    // 3. Interaction Timeline Section
    const timelineSection = createEl('section', { className: 'drawer-section' }, [
      createEl('h3', { text: `Interaction Timeline (${interactions.length})` }),
    ]);

    const interForm = createEl('form', { className: 'form-stack' });
    const interType = createEl('select', {}, [
      createEl('option', { value: 'note', text: 'Note' }),
      createEl('option', { value: 'call', text: 'Call' }),
      createEl('option', { value: 'email', text: 'Email' }),
      createEl('option', { value: 'meeting', text: 'Meeting' }),
      createEl('option', { value: 'follow_up', text: 'Follow-up' }),
    ]);
    const interSummary = createEl('textarea', {
      required: true,
      placeholder: 'Summarize the call, email, or client feedback...',
    });
    const interSubmit = createEl('button', { type: 'submit', className: 'btn btn-primary btn-sm', text: 'Log Interaction' });

    interForm.appendChild(createEl('div', { className: 'field' }, [createEl('label', { text: 'Interaction type' }), interType]));
    interForm.appendChild(createEl('div', { className: 'field' }, [createEl('label', { text: 'Summary' }), interSummary]));
    interForm.appendChild(interSubmit);

    interForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      interSubmit.disabled = true;
      try {
        await apiRequest('/api/interactions', {
          method: 'POST',
          body: {
            client_id: client.id,
            deal_id: deals[0]?.id || undefined,
            type: interType.value,
            summary: interSummary.value.trim(),
          },
        });
        showToast('Interaction logged.');
        openClientDrawer(client.id);
        loadClientsView();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        interSubmit.disabled = false;
      }
    });

    timelineSection.appendChild(interForm);

    if (interactions.length === 0) {
      timelineSection.appendChild(createEl('p', { className: 'muted-meta', text: 'No interactions logged yet.' }));
    } else {
      const list = createEl('div', { className: 'timeline-list' });
      for (const item of interactions) {
        list.appendChild(
          createEl('div', { className: 'timeline-item' }, [
            createEl('div', {}, [
              createEl('div', {
                className: 'row-sub',
                text: `${item.type.replace('_', ' ')} · ${formatDateTime(item.occurred_at)}`,
              }),
              createEl('div', { text: item.summary }),
            ]),
            createEl('button', {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              text: 'Remove',
              onClick: async () => {
                try {
                  await apiRequest(`/api/interactions/${encodeURIComponent(item.id)}`, {
                    method: 'DELETE',
                    body: {},
                  });
                  showToast('Interaction removed.');
                  openClientDrawer(client.id);
                  loadClientsView();
                } catch (err) {
                  showToast(err.message, 'error');
                }
              },
            }),
          ])
        );
      }
      timelineSection.appendChild(list);
    }

    bodyEl.appendChild(timelineSection);
  } catch (err) {
    clearElement(bodyEl);
    bodyEl.appendChild(createEl('div', { className: 'inline-alert error', text: err.message }));
  }
}
