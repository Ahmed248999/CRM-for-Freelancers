// Security & administrative audit trail writer (audit_events table).
// Strictly prohibits storing PII (emails, phones) or CRM notes.

import { query } from '../config/db.js';
import { createLogger } from './logger.js';

const auditLogger = createLogger('clients-auth-lambda');

const ALLOWED_METADATA_KEYS = new Set([
  'role',
  'status',
  'previousStatus',
  'newStatus',
  'reason',
  'path',
  'method',
  'requiredRoles',
  'actualRole',
  'attemptCount',
  'currency',
]);

function filterMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return {};
  }
  const clean = {};
  for (const [k, v] of Object.entries(metadata)) {
    if (ALLOWED_METADATA_KEYS.has(k)) {
      clean[k] = v;
    }
  }
  return clean;
}

export async function writeAuditEvent({
  actorUserId = null,
  action,
  targetType = null,
  targetId = null,
  outcome = 'success',
  ipAddress = null,
  metadata = {},
}) {
  const cleanMetadata = filterMetadata(metadata);

  // Mirror sanitized security audit event to AWS CloudWatch Logs
  const logMethod = outcome === 'denied' || outcome === 'failure' ? 'warn' : 'info';
  auditLogger[logMethod]('audit.event', {
    action: String(action),
    outcome,
    actorUserId: actorUserId || null,
    targetType: targetType ? String(targetType) : null,
    targetId: targetId ? String(targetId) : null,
    metadata: cleanMetadata,
  });

  try {
    await query(
      `INSERT INTO audit_events (actor_user_id, action, target_type, target_id, outcome, ip_address, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        actorUserId,
        String(action),
        targetType ? String(targetType) : null,
        targetId ? String(targetId) : null,
        outcome,
        ipAddress ? String(ipAddress).slice(0, 64) : null,
        JSON.stringify(cleanMetadata),
      ]
    );
  } catch {
    // Audit write failure must not crash the response path; CloudWatch logs remain active.
  }
}
