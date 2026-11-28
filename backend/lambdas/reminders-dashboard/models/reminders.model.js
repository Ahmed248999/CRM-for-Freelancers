// MVC Model — Reminders & Dashboard Lambda (Reminders Data Access)

import { query, withTransaction } from '../../../shared/config/db.js';
import { AppError } from '../../../shared/middleware/error.middleware.js';

export const REMINDER_SORT_ALLOWLIST = {
  due_asc: 'r.due_at ASC',
  due_desc: 'r.due_at DESC',
  created_desc: 'r.created_at DESC',
  created_asc: 'r.created_at ASC',
};

export async function findAllReminders({ ownerId, status, clientId, dealId, orderBy }) {
  const conditions = ['r.owner_id = $1'];
  const params = [ownerId];

  if (status) {
    params.push(status);
    conditions.push(`r.status = $${params.length}`);
  }
  if (clientId) {
    params.push(clientId);
    conditions.push(`r.client_id = $${params.length}`);
  }
  if (dealId) {
    params.push(dealId);
    conditions.push(`r.deal_id = $${params.length}`);
  }

  const { rows } = await query(
    `SELECT
       r.id, r.client_id, r.deal_id, r.title, r.notes, r.due_at,
       r.status, r.completed_at, r.created_at, r.updated_at,
       c.name AS client_name,
       d.title AS deal_title, d.stage AS deal_stage
     FROM reminders r
     LEFT JOIN clients c ON c.id = r.client_id AND c.owner_id = r.owner_id
     LEFT JOIN deals d ON d.id = r.deal_id AND d.owner_id = r.owner_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY ${orderBy}`,
    params
  );

  return rows;
}

export async function createReminderRecord({ ownerId, clientId, dealId, title, notes, dueAt }) {
  let resolvedClientId = clientId;

  if (dealId) {
    const dealRes = await query(
      `SELECT id, client_id FROM deals WHERE id = $1 AND owner_id = $2`,
      [dealId, ownerId]
    );
    if (dealRes.rows.length === 0) {
      throw new AppError(404, 'DEAL_NOT_FOUND', 'Linked deal not found.');
    }
    if (!resolvedClientId) {
      resolvedClientId = dealRes.rows[0].client_id;
    }
  }

  if (resolvedClientId) {
    const clientRes = await query(
      `SELECT id FROM clients WHERE id = $1 AND owner_id = $2`,
      [resolvedClientId, ownerId]
    );
    if (clientRes.rows.length === 0) {
      throw new AppError(404, 'CLIENT_NOT_FOUND', 'Linked client not found.');
    }
  }

  const { rows } = await query(
    `INSERT INTO reminders (owner_id, client_id, deal_id, title, notes, due_at, status)
     VALUES ($1, $2, $3, $4, $5, $6, 'pending')
     RETURNING *`,
    [ownerId, resolvedClientId, dealId, title, notes, dueAt]
  );

  return rows[0];
}

export async function updateReminderStatusTx({ reminderId, ownerId, status }) {
  return withTransaction(async (client) => {
    const existingRes = await client.query(
      `SELECT r.*, d.client_id AS deal_client_id
       FROM reminders r
       LEFT JOIN deals d ON d.id = r.deal_id AND d.owner_id = r.owner_id
       WHERE r.id = $1 AND r.owner_id = $2
       FOR UPDATE OF r`,
      [reminderId, ownerId]
    );

    if (existingRes.rows.length === 0) {
      throw new AppError(404, 'REMINDER_NOT_FOUND', 'Reminder not found.');
    }

    const existing = existingRes.rows[0];
    const completedAt = status === 'completed' ? new Date().toISOString() : null;

    const updatedRes = await client.query(
      `UPDATE reminders
       SET status = $1, completed_at = $2, updated_at = NOW()
       WHERE id = $3 AND owner_id = $4
       RETURNING *`,
      [status, completedAt, reminderId, ownerId]
    );

    let loggedInteraction = null;
    if (status === 'completed' && existing.status !== 'completed') {
      const targetClientId = existing.client_id || existing.deal_client_id;
      if (targetClientId) {
        const interRes = await client.query(
          `INSERT INTO interactions (owner_id, client_id, deal_id, type, summary)
           VALUES ($1, $2, $3, 'follow_up', $4)
           RETURNING id, type, summary, occurred_at`,
          [ownerId, targetClientId, existing.deal_id, `Completed reminder: ${existing.title}`]
        );
        loggedInteraction = interRes.rows[0];
      }

      if (existing.deal_id) {
        await client.query(
          `UPDATE deals SET last_activity_at = NOW(), updated_at = NOW()
           WHERE id = $1 AND owner_id = $2`,
          [existing.deal_id, ownerId]
        );
      }
    }

    return {
      reminder: updatedRes.rows[0],
      loggedInteraction,
    };
  });
}

export async function deleteReminderById({ reminderId, ownerId }) {
  const result = await query(
    `DELETE FROM reminders WHERE id = $1 AND owner_id = $2 RETURNING id`,
    [reminderId, ownerId]
  );
  return result.rowCount > 0;
}
