// MVC Model — Reminders & Dashboard Lambda (Dashboard Aggregation Queries)

import { query } from '../../../shared/config/db.js';

export async function fetchDashboardSnapshot(ownerId) {
  const [dealsRes, remindersRes, clientsRes] = await Promise.all([
    query(
      `SELECT
         d.id, d.client_id, d.title, d.amount, d.currency, d.stage,
         d.last_activity_at, d.expected_close_date, d.created_at,
         c.name AS client_name
       FROM deals d
       INNER JOIN clients c ON c.id = d.client_id AND c.owner_id = d.owner_id
       WHERE d.owner_id = $1`,
      [ownerId]
    ),
    query(
      `SELECT
         r.id, r.client_id, r.deal_id, r.title, r.due_at, r.status,
         c.name AS client_name, d.title AS deal_title
       FROM reminders r
       LEFT JOIN clients c ON c.id = r.client_id AND c.owner_id = r.owner_id
       LEFT JOIN deals d ON d.id = r.deal_id AND d.owner_id = r.owner_id
       WHERE r.owner_id = $1 AND r.status = 'pending'
       ORDER BY r.due_at ASC`,
      [ownerId]
    ),
    query(
      `SELECT
         COUNT(*) FILTER (WHERE type = 'lead')::int AS leads_count,
         COUNT(*) FILTER (WHERE type = 'client')::int AS clients_count
       FROM clients
       WHERE owner_id = $1`,
      [ownerId]
    ),
  ]);

  return {
    deals: dealsRes.rows,
    pendingReminders: remindersRes.rows,
    clientCounts: clientsRes.rows[0] || { leads_count: 0, clients_count: 0 },
  };
}
