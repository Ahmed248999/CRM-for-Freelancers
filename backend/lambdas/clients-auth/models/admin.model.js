// MVC Model — Clients & Auth Lambda (Admin User Governance & Audit Events Data Access)

import { query, withTransaction } from '../../../shared/config/db.js';
import { AppError } from '../../../shared/middleware/error.middleware.js';

export const USER_SORT_ALLOWLIST = {
  created_desc: 'created_at DESC',
  created_asc: 'created_at ASC',
  name_asc: 'full_name ASC',
  email_asc: 'email ASC',
  status_asc: 'status ASC',
};

export const AUDIT_SORT_ALLOWLIST = {
  created_desc: 'created_at DESC',
  created_asc: 'created_at ASC',
};

export async function findAllUsers({ role, status, orderBy }) {
  const conditions = [];
  const params = [];

  if (role) {
    params.push(role);
    conditions.push(`role = $${params.length}`);
  }
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await query(
    `SELECT id, email, full_name, role, status, base_currency, created_at, updated_at
     FROM users
     ${whereClause}
     ORDER BY ${orderBy}`,
    params
  );

  return rows;
}

export async function updateUserStatusTx({ targetUserId, newStatus }) {
  return withTransaction(async (client) => {
    const targetRes = await client.query(
      `SELECT id, role, status FROM users WHERE id = $1 FOR UPDATE`,
      [targetUserId]
    );
    if (targetRes.rows.length === 0) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    const target = targetRes.rows[0];
    if (target.role === 'admin') {
      throw new AppError(
        409,
        'ADMIN_PROTECTED_TARGET',
        'Administrators cannot modify the status of another administrator.'
      );
    }

    const updatedRes = await client.query(
      `UPDATE users
       SET status = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING id, email, full_name, role, status, base_currency, created_at, updated_at`,
      [newStatus, targetUserId]
    );

    if (newStatus === 'suspended') {
      await client.query(
        `UPDATE sessions
         SET revoked_at = NOW()
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [targetUserId]
      );
    }

    return {
      user: updatedRes.rows[0],
      previousStatus: target.status,
    };
  });
}

export async function deleteNonAdminUserTx({ targetUserId }) {
  return withTransaction(async (client) => {
    const targetRes = await client.query(
      `SELECT id, role FROM users WHERE id = $1 FOR UPDATE`,
      [targetUserId]
    );
    if (targetRes.rows.length === 0) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
    }

    if (targetRes.rows[0].role === 'admin') {
      throw new AppError(
        409,
        'ADMIN_PROTECTED_TARGET',
        'Administrators cannot delete another administrator account.'
      );
    }

    await client.query(`DELETE FROM users WHERE id = $1`, [targetUserId]);
  });
}

export async function findAuditEvents({ outcome, action, orderBy, limit }) {
  const conditions = [];
  const params = [];

  if (outcome) {
    params.push(outcome);
    conditions.push(`outcome = $${params.length}`);
  }
  if (action) {
    params.push(action);
    conditions.push(`action = $${params.length}`);
  }

  params.push(limit);
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const { rows } = await query(
    `SELECT id, actor_user_id, action, target_type, target_id, outcome, ip_address, metadata, created_at
     FROM audit_events
     ${whereClause}
     ORDER BY ${orderBy}
     LIMIT $${params.length}`,
    params
  );

  return rows;
}
