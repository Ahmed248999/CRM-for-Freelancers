// MVC Model — Clients & Auth Lambda (Clients, Interactions & Proposals Data Access)
// Strictly parameterized SQL ($1, $2) with owner_id isolation (IDOR defense).

import { query, withTransaction } from '../../../shared/config/db.js';
import { AppError } from '../../../shared/middleware/error.middleware.js';

export const CLIENT_SORT_ALLOWLIST = {
  created_desc: 'c.created_at DESC',
  created_asc: 'c.created_at ASC',
  name_asc: 'c.name ASC',
  name_desc: 'c.name DESC',
  company_asc: 'c.company ASC NULLS LAST',
};

export const INTERACTION_SORT_ALLOWLIST = {
  occurred_desc: 'i.occurred_at DESC',
  occurred_asc: 'i.occurred_at ASC',
  created_desc: 'i.created_at DESC',
};

export const PROPOSAL_SORT_ALLOWLIST = {
  created_desc: 'p.created_at DESC',
  created_asc: 'p.created_at ASC',
  amount_desc: 'p.amount DESC',
  amount_asc: 'p.amount ASC',
};

export async function findAllClients({ ownerId, type, search, orderBy }) {
  const conditions = ['c.owner_id = $1'];
  const params = [ownerId];

  if (type) {
    params.push(type);
    conditions.push(`c.type = $${params.length}`);
  }
  if (search) {
    params.push(`%${search}%`);
    conditions.push(
      `(c.name ILIKE $${params.length} OR COALESCE(c.company, '') ILIKE $${params.length} OR COALESCE(c.email, '') ILIKE $${params.length})`
    );
  }

  const { rows } = await query(
    `SELECT
       c.id, c.name, c.company, c.email, c.phone, c.type, c.notes,
       c.created_at, c.updated_at,
       (SELECT COUNT(*)::int FROM deals d WHERE d.client_id = c.id AND d.owner_id = c.owner_id) AS deals_count,
       (SELECT COUNT(*)::int FROM interactions i WHERE i.client_id = c.id AND i.owner_id = c.owner_id) AS interactions_count
     FROM clients c
     WHERE ${conditions.join(' AND ')}
     ORDER BY ${orderBy}`,
    params
  );

  return rows;
}

export async function createClientRecord({ ownerId, name, company, email, phone, type, notes }) {
  const { rows } = await query(
    `INSERT INTO clients (owner_id, name, company, email, phone, type, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, name, company, email, phone, type, notes, created_at, updated_at`,
    [ownerId, name, company, email, phone, type, notes]
  );
  return rows[0];
}

export async function findClientDetail({ clientId, ownerId }) {
  const clientRes = await query(
    `SELECT id, name, company, email, phone, type, notes, created_at, updated_at
     FROM clients
     WHERE id = $1 AND owner_id = $2`,
    [clientId, ownerId]
  );

  if (clientRes.rows.length === 0) {
    return null;
  }

  const [dealsRes, interactionsRes, proposalsRes] = await Promise.all([
    query(
      `SELECT id, title, amount, currency, stage, expected_close_date, last_activity_at, created_at
       FROM deals
       WHERE client_id = $1 AND owner_id = $2
       ORDER BY created_at DESC`,
      [clientId, ownerId]
    ),
    query(
      `SELECT id, deal_id, type, summary, occurred_at, created_at
       FROM interactions
       WHERE client_id = $1 AND owner_id = $2
       ORDER BY occurred_at DESC
       LIMIT 50`,
      [clientId, ownerId]
    ),
    query(
      `SELECT id, deal_id, title, document_url, amount, currency, status, created_at
       FROM proposals
       WHERE client_id = $1 AND owner_id = $2
       ORDER BY created_at DESC`,
      [clientId, ownerId]
    ),
  ]);

  return {
    client: clientRes.rows[0],
    deals: dealsRes.rows.map((d) => ({ ...d, amount: Number(d.amount) })),
    interactions: interactionsRes.rows,
    proposals: proposalsRes.rows.map((p) => ({ ...p, amount: Number(p.amount) })),
  };
}

export async function updateClientFields({ clientId, ownerId, fields }) {
  const updates = [];
  const params = [];

  for (const [col, val] of Object.entries(fields)) {
    params.push(val);
    updates.push(`${col} = $${params.length}`);
  }

  updates.push('updated_at = NOW()');
  params.push(clientId, ownerId);

  const { rows } = await query(
    `UPDATE clients
     SET ${updates.join(', ')}
     WHERE id = $${params.length - 1} AND owner_id = $${params.length}
     RETURNING id, name, company, email, phone, type, notes, created_at, updated_at`,
    params
  );

  return rows[0] || null;
}

export async function convertLeadToClientTx({ clientId, ownerId }) {
  return withTransaction(async (client) => {
    const existingRes = await client.query(
      `SELECT id, name, type FROM clients WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
      [clientId, ownerId]
    );
    if (existingRes.rows.length === 0) {
      throw new AppError(404, 'CLIENT_NOT_FOUND', 'Client not found.');
    }

    const current = existingRes.rows[0];
    if (current.type === 'client') {
      throw new AppError(409, 'ALREADY_CLIENT', 'This record is already a client.');
    }

    const updatedRes = await client.query(
      `UPDATE clients
       SET type = 'client', updated_at = NOW()
       WHERE id = $1 AND owner_id = $2
       RETURNING id, name, company, email, phone, type, notes, created_at, updated_at`,
      [clientId, ownerId]
    );

    await client.query(
      `INSERT INTO interactions (owner_id, client_id, type, summary)
       VALUES ($1, $2, 'stage_change', $3)`,
      [ownerId, clientId, `Converted lead "${current.name}" to an active client.`]
    );

    return updatedRes.rows[0];
  });
}

export async function deleteClientById({ clientId, ownerId }) {
  const result = await query(
    `DELETE FROM clients WHERE id = $1 AND owner_id = $2 RETURNING id`,
    [clientId, ownerId]
  );
  return result.rowCount > 0;
}

export async function findAllInteractions({ ownerId, clientId, dealId, orderBy }) {
  const conditions = ['i.owner_id = $1'];
  const params = [ownerId];

  if (clientId) {
    params.push(clientId);
    conditions.push(`i.client_id = $${params.length}`);
  }
  if (dealId) {
    params.push(dealId);
    conditions.push(`i.deal_id = $${params.length}`);
  }

  const { rows } = await query(
    `SELECT
       i.id, i.client_id, i.deal_id, i.type, i.summary, i.occurred_at, i.created_at,
       c.name AS client_name,
       d.title AS deal_title
     FROM interactions i
     INNER JOIN clients c ON c.id = i.client_id AND c.owner_id = i.owner_id
     LEFT JOIN deals d ON d.id = i.deal_id AND d.owner_id = i.owner_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY ${orderBy}
     LIMIT 100`,
    params
  );

  return rows;
}

export async function createInteractionTx({ ownerId, clientId, dealId, type, summary, occurredAtIso }) {
  return withTransaction(async (client) => {
    const clientCheck = await client.query(
      `SELECT id FROM clients WHERE id = $1 AND owner_id = $2`,
      [clientId, ownerId]
    );
    if (clientCheck.rows.length === 0) {
      throw new AppError(404, 'CLIENT_NOT_FOUND', 'Client not found.');
    }

    if (dealId) {
      const dealCheck = await client.query(
        `SELECT id FROM deals WHERE id = $1 AND owner_id = $2`,
        [dealId, ownerId]
      );
      if (dealCheck.rows.length === 0) {
        throw new AppError(404, 'DEAL_NOT_FOUND', 'Deal not found.');
      }
      await client.query(
        `UPDATE deals SET last_activity_at = NOW(), updated_at = NOW() WHERE id = $1 AND owner_id = $2`,
        [dealId, ownerId]
      );
    }

    const inserted = await client.query(
      `INSERT INTO interactions (owner_id, client_id, deal_id, type, summary, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, client_id, deal_id, type, summary, occurred_at, created_at`,
      [ownerId, clientId, dealId, type, summary, occurredAtIso]
    );
    return inserted.rows[0];
  });
}

export async function deleteInteractionById({ interactionId, ownerId }) {
  const result = await query(
    `DELETE FROM interactions WHERE id = $1 AND owner_id = $2 RETURNING id`,
    [interactionId, ownerId]
  );
  return result.rowCount > 0;
}

export async function findAllProposals({ ownerId, clientId, dealId, orderBy }) {
  const conditions = ['p.owner_id = $1'];
  const params = [ownerId];

  if (clientId) {
    params.push(clientId);
    conditions.push(`p.client_id = $${params.length}`);
  }
  if (dealId) {
    params.push(dealId);
    conditions.push(`p.deal_id = $${params.length}`);
  }

  const { rows } = await query(
    `SELECT
       p.id, p.client_id, p.deal_id, p.title, p.document_url, p.amount, p.currency,
       p.status, p.created_at, p.updated_at,
       c.name AS client_name,
       d.title AS deal_title
     FROM proposals p
     INNER JOIN clients c ON c.id = p.client_id AND c.owner_id = p.owner_id
     LEFT JOIN deals d ON d.id = p.deal_id AND d.owner_id = p.owner_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY ${orderBy}`,
    params
  );

  return rows.map((p) => ({ ...p, amount: Number(p.amount) }));
}

export async function createProposalTx({ ownerId, clientId, dealId, title, documentUrl, amount, currency, status }) {
  return withTransaction(async (client) => {
    const clientCheck = await client.query(
      `SELECT id FROM clients WHERE id = $1 AND owner_id = $2`,
      [clientId, ownerId]
    );
    if (clientCheck.rows.length === 0) {
      throw new AppError(404, 'CLIENT_NOT_FOUND', 'Client not found.');
    }

    if (dealId) {
      const dealCheck = await client.query(
        `SELECT id FROM deals WHERE id = $1 AND owner_id = $2`,
        [dealId, ownerId]
      );
      if (dealCheck.rows.length === 0) {
        throw new AppError(404, 'DEAL_NOT_FOUND', 'Deal not found.');
      }
      await client.query(
        `UPDATE deals SET last_activity_at = NOW(), updated_at = NOW() WHERE id = $1 AND owner_id = $2`,
        [dealId, ownerId]
      );
    }

    const inserted = await client.query(
      `INSERT INTO proposals (owner_id, client_id, deal_id, title, document_url, amount, currency, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, client_id, deal_id, title, document_url, amount, currency, status, created_at, updated_at`,
      [ownerId, clientId, dealId, title, documentUrl, amount, currency, status]
    );

    await client.query(
      `INSERT INTO interactions (owner_id, client_id, deal_id, type, summary)
       VALUES ($1, $2, $3, 'proposal', $4)`,
      [ownerId, clientId, dealId, `Added proposal "${title}" (${currency} ${amount.toFixed(2)}).`]
    );

    return {
      ...inserted.rows[0],
      amount: Number(inserted.rows[0].amount),
    };
  });
}
