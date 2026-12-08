import { randomUUID } from 'node:crypto'
import { pool } from '../db/pool.js'

export async function writeSecurityEvent({
  client = pool,
  eventType,
  severity = 'medium',
  outcome = 'success',
  actorUserId = null,
  actorPlatformUserId = null,
  targetType = null,
  targetId = null,
  organizationId = null,
  reasonCode = null,
  requestId,
  sourceIp = null,
  clientName = null,
  changes = {},
  relatedEventIds = [],
}) {
  if (!eventType || !requestId) {
    throw new Error('Security event type and request ID are required.')
  }
  const id = randomUUID()
  await client.query(
    `INSERT INTO platform_security_events
      (id, event_type, severity, outcome, actor_user_id,
       actor_platform_user_id, target_type, target_id, organization_id,
       reason_code, request_id, source_ip, client, changes, related_event_ids)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [
      id,
      eventType,
      severity,
      outcome,
      actorUserId,
      actorPlatformUserId,
      targetType,
      targetId,
      organizationId,
      reasonCode,
      requestId,
      sourceIp,
      clientName,
      changes,
      relatedEventIds,
    ],
  )
  return id
}
