import { pool } from '../db/pool.js'

const meterKeys = new Set([
  'active_seats',
  'active_projects',
  'accepted_submissions',
  'persistent_storage_bytes',
  'ai_jobs',
])

export async function recordUsageEvent({
  organizationId,
  meterKey,
  quantity,
  sourceId,
  idempotencyKey,
  occurredAt = new Date(),
}) {
  if (
    typeof organizationId !== 'string' ||
    !meterKeys.has(meterKey) ||
    typeof quantity !== 'number' ||
    !Number.isFinite(quantity) ||
    quantity < 0 ||
    typeof sourceId !== 'string' ||
    sourceId.length < 1 ||
    sourceId.length > 200 ||
    typeof idempotencyKey !== 'string' ||
    idempotencyKey.length < 8 ||
    idempotencyKey.length > 200 ||
    !(occurredAt instanceof Date) ||
    Number.isNaN(occurredAt.getTime())
  ) {
    throw new TypeError('Usage event contains invalid operational metadata.')
  }

  const { rows } = await pool.query(
    `INSERT INTO usage_events
      (organization_id, meter_key, quantity, source_id, idempotency_key, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (organization_id, meter_key, idempotency_key) DO NOTHING
     RETURNING id`,
    [organizationId, meterKey, quantity, sourceId, idempotencyKey, occurredAt],
  )

  return { recorded: rows.length === 1 }
}
