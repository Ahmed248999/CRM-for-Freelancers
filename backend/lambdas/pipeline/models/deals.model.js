// MVC Model — Pipeline Lambda (Deals & Stage Transitions Data Access)
// Strictly parameterized SQL ($1, $2) with owner_id isolation and ACID transactions.

import { query, withTransaction } from '../../../shared/config/db.js';
import { AppError } from '../../../shared/middleware/error.middleware.js';

export const DEAL_SORT_ALLOWLIST = {
  created_desc: 'd.created_at DESC',
  created_asc: 'd.created_at ASC',
  amount_desc: 'd.amount DESC',
  amount_asc: 'd.amount ASC',
  title_asc: 'd.title ASC',
  activity_desc: 'd.last_activity_at DESC',
};

export async function findAllDeals({ ownerId, stage, clientId, search, orderBy }) {
  const conditions = ['d.owner_id = $1'];
  const params = [ownerId];

  if (stage) {
    params.push(stage);
    conditions.push(`d.stage = $${params.length}`);
  }
  if (clientId) {
    params.push(clientId);
    conditions.push(`d.client_id = $${params.length}`);
  }
  if (search) {
    params.push(`%${search}%`);
    conditions.push(`(d.title ILIKE $${params.length} OR c.name ILIKE $${params.length})`);
  }

  const { rows } = await query(
    `SELECT
       d.id, d.client_id, d.title, d.amount, d.currency, d.stage,
       d.expected_close_date, d.notes, d.last_activity_at, d.created_at, d.updated_at,
       c.name AS client_name, c.company AS client_company, c.type AS client_type
     FROM deals d
     INNER JOIN clients c ON c.id = d.client_id AND c.owner_id = d.owner_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY ${orderBy}`,
    params
  );

  return rows;
}

export async function createDealRecord({
  ownerId,
  clientId,
  title,
  amount,
  currency,
  stage,
  expectedCloseDate,
  notes,
}) {
  return withTransaction(async (client) => {
    const ownerCheck = await client.query(
      `SELECT id, name, type FROM clients WHERE id = $1 AND owner_id = $2`,
      [clientId, ownerId]
    );
    if (ownerCheck.rows.length === 0) {
      throw new AppError(404, 'CLIENT_NOT_FOUND', 'The specified client was not found.');
    }

    const inserted = await client.query(
      `INSERT INTO deals (owner_id, client_id, title, amount, currency, stage, expected_close_date, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [ownerId, clientId, title, amount, currency, stage, expectedCloseDate, notes]
    );
    const createdDeal = inserted.rows[0];

    await client.query(
      `INSERT INTO deal_stage_changes (deal_id, owner_id, from_stage, to_stage)
       VALUES ($1, $2, NULL, $3)`,
      [createdDeal.id, ownerId, stage]
    );

    return {
      ...createdDeal,
      amount: Number(createdDeal.amount),
      client_name: ownerCheck.rows[0].name,
      client_type: ownerCheck.rows[0].type,
    };
  });
}

export async function findDealByIdWithHistory({ dealId, ownerId }) {
  const { rows } = await query(
    `SELECT
       d.id, d.client_id, d.title, d.amount, d.currency, d.stage,
       d.expected_close_date, d.notes, d.last_activity_at, d.created_at, d.updated_at,
       c.name AS client_name, c.company AS client_company, c.type AS client_type
     FROM deals d
     INNER JOIN clients c ON c.id = d.client_id AND c.owner_id = d.owner_id
     WHERE d.id = $1 AND d.owner_id = $2`,
    [dealId, ownerId]
  );

  if (rows.length === 0) {
    return null;
  }

  const historyRes = await query(
    `SELECT id, from_stage, to_stage, changed_at
     FROM deal_stage_changes
     WHERE deal_id = $1 AND owner_id = $2
     ORDER BY changed_at DESC
     LIMIT 25`,
    [dealId, ownerId]
  );

  return {
    deal: rows[0],
    stageHistory: historyRes.rows,
  };
}

export async function updateDealFields({ dealId, ownerId, fields }) {
  const updates = [];
  const params = [];

  for (const [col, val] of Object.entries(fields)) {
    params.push(val);
    updates.push(`${col} = $${params.length}`);
  }

  updates.push('last_activity_at = NOW()', 'updated_at = NOW()');
  params.push(dealId, ownerId);

  const { rows } = await query(
    `UPDATE deals
     SET ${updates.join(', ')}
     WHERE id = $${params.length - 1} AND owner_id = $${params.length}
     RETURNING *`,
    params
  );

  return rows[0] || null;
}

/**
 * ACID PostgreSQL transaction for deal stage transition:
 * - Verifies owner_id and expected_from_stage (optimistic concurrency -> 409 Conflict)
 * - Logs deal_stage_changes entry
 * - Trigger 1 (Won): promotes linked lead -> client & logs stage_change interaction
 * - Trigger 2 (Negotiating): creates 3-day follow-up reminder
 */
export async function transitionDealStageTx({ dealId, ownerId, expectedFromStage, toStage }) {
  return withTransaction(async (client) => {
    const existingRes = await client.query(
      `SELECT id, client_id, title, stage, amount, currency
       FROM deals
       WHERE id = $1 AND owner_id = $2
       FOR UPDATE`,
      [dealId, ownerId]
    );

    if (existingRes.rows.length === 0) {
      throw new AppError(404, 'DEAL_NOT_FOUND', 'Deal not found.');
    }

    const currentDeal = existingRes.rows[0];
    if (currentDeal.stage !== expectedFromStage) {
      throw new AppError(
        409,
        'STAGE_CONFLICT',
        `Optimistic concurrency conflict: expected stage '${expectedFromStage}', but current stage is '${currentDeal.stage}'.`
      );
    }

    const updatedDealRes = await client.query(
      `UPDATE deals
       SET stage = $1, last_activity_at = NOW(), updated_at = NOW()
       WHERE id = $2 AND owner_id = $3
       RETURNING *`,
      [toStage, dealId, ownerId]
    );

    await client.query(
      `INSERT INTO deal_stage_changes (deal_id, owner_id, from_stage, to_stage)
       VALUES ($1, $2, $3, $4)`,
      [dealId, ownerId, expectedFromStage, toStage]
    );

    let clientPromoted = false;
    let autoReminder = null;

    if (toStage === 'Won') {
      const promoteRes = await client.query(
        `UPDATE clients
         SET type = 'client', updated_at = NOW()
         WHERE id = $1 AND owner_id = $2 AND type = 'lead'
         RETURNING id`,
        [currentDeal.client_id, ownerId]
      );
      clientPromoted = promoteRes.rowCount > 0;

      const summary = clientPromoted
        ? `Deal "${currentDeal.title}" moved from ${expectedFromStage} to Won. Lead automatically promoted to Client.`
        : `Deal "${currentDeal.title}" moved from ${expectedFromStage} to Won.`;

      await client.query(
        `INSERT INTO interactions (owner_id, client_id, deal_id, type, summary)
         VALUES ($1, $2, $3, 'stage_change', $4)`,
        [ownerId, currentDeal.client_id, dealId, summary]
      );
    }

    if (toStage === 'Negotiating') {
      const reminderRes = await client.query(
        `INSERT INTO reminders (owner_id, client_id, deal_id, title, notes, due_at, status)
         VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '3 days', 'pending')
         RETURNING id, title, due_at, status`,
        [
          ownerId,
          currentDeal.client_id,
          dealId,
          `Follow up on negotiating deal: ${currentDeal.title}`,
          'Automatically scheduled 3-day follow-up when deal entered Negotiating stage.',
        ]
      );
      autoReminder = reminderRes.rows[0];
    }

    return {
      deal: {
        ...updatedDealRes.rows[0],
        amount: Number(updatedDealRes.rows[0].amount),
      },
      clientPromoted,
      autoReminder,
    };
  });
}

export async function deleteDealById({ dealId, ownerId }) {
  const result = await query(
    `DELETE FROM deals WHERE id = $1 AND owner_id = $2 RETURNING id`,
    [dealId, ownerId]
  );
  return result.rowCount > 0;
}
