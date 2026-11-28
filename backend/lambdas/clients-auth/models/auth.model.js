// MVC Model — Clients & Auth Lambda (Users, Sessions & Brute-Force Throttling Data Access)

import { query, withTransaction } from '../../../shared/config/db.js';
import { AppError } from '../../../shared/middleware/error.middleware.js';

export async function hasAnyAdminUser() {
  const { rows } = await query(`SELECT EXISTS(SELECT 1 FROM users WHERE role = 'admin') AS has_admin`);
  return Boolean(rows[0]?.has_admin);
}

export async function createBootstrapAdminTx({ email, passwordHash, fullName }) {
  return withTransaction(async (client) => {
    const adminCheck = await client.query(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`);
    if (adminCheck.rows.length > 0) {
      throw new AppError(409, 'ADMIN_ALREADY_EXISTS', 'An administrator account has already been initialized.');
    }

    const emailCheck = await client.query(`SELECT id FROM users WHERE email = $1`, [email]);
    if (emailCheck.rows.length > 0) {
      throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'An account with this email already exists.');
    }

    const inserted = await client.query(
      `INSERT INTO users (email, password_hash, full_name, role, status, base_currency)
       VALUES ($1, $2, $3, 'admin', 'active', 'USD')
       RETURNING id, email, full_name, role, status, base_currency, created_at`,
      [email, passwordHash, fullName]
    );
    return inserted.rows[0];
  });
}

export async function findUserByEmail(email) {
  const { rows } = await query(
    `SELECT id, email, password_hash, full_name, role, status, base_currency, created_at
     FROM users
     WHERE email = $1
     LIMIT 1`,
    [email]
  );
  return rows[0] || null;
}

export async function createFreelancerUser({ email, passwordHash, fullName, baseCurrency }) {
  const { rows } = await query(
    `INSERT INTO users (email, password_hash, full_name, role, status, base_currency)
     VALUES ($1, $2, $3, 'freelancer', 'active', $4)
     RETURNING id, email, full_name, role, status, base_currency, created_at`,
    [email, passwordHash, fullName, baseCurrency]
  );
  return rows[0];
}

export async function countRecentFailedAttempts({ email, windowMinutes }) {
  const { rows } = await query(
    `SELECT COUNT(*)::int AS failed_count
     FROM login_attempts
     WHERE email = $1
       AND succeeded = FALSE
       AND attempted_at > NOW() - ($2 * INTERVAL '1 minute')`,
    [email, windowMinutes]
  );
  return rows[0]?.failed_count || 0;
}

export async function recordLoginAttempt({ email, ipAddress, succeeded }) {
  await query(
    `INSERT INTO login_attempts (email, ip_address, succeeded)
     VALUES ($1, $2, $3)`,
    [email, ipAddress, Boolean(succeeded)]
  );
}
