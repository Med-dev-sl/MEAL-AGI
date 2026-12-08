import { Router } from 'express'
import { requireAnyPlatformPermission } from '../auth/session.js'
import { pool } from '../db/pool.js'

const router = Router()
const auditReader = requireAnyPlatformPermission([
  'platform.audit.read',
  'platform.security.read',
])

function noStore(response) {
  response.setHeader('Cache-Control', 'no-store')
}

function dateOnly(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function safeJson(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value
}

async function loadUnifiedEvents({ includeSupport = true } = {}) {
  const { rows: securityRows } = await pool.query(
    `SELECT se.id::TEXT AS id, se.occurred_at AS "occurredAt",
        se.event_type AS "eventType", se.severity, se.outcome,
        COALESCE(u.email, pu.work_email) AS "actorEmail",
        se.actor_user_id AS "actorUserId",
        se.actor_platform_user_id::TEXT AS "actorPlatformUserId",
        se.target_type AS "targetType", se.target_id AS "targetId",
        se.organization_id::TEXT AS "organizationId",
        se.reason_code AS "reasonCode", se.request_id::TEXT AS "requestId",
        se.source_ip AS "sourceIp", se.client,
        se.changes, se.related_event_ids AS "relatedEventIds",
        'security' AS category
     FROM platform_security_events se
     LEFT JOIN users u ON u.id = se.actor_user_id
     LEFT JOIN platform_users pu ON pu.id = se.actor_platform_user_id
     ORDER BY se.occurred_at DESC LIMIT 1000`,
  )

  const { rows: platformUserRows } = await pool.query(
    `SELECT ('platform_user:' || e.id::TEXT) AS id,
        e.occurred_at AS "occurredAt", e.action AS "eventType",
        CASE WHEN e.action LIKE '%suspended%' OR e.action LIKE '%deactivated%' THEN 'high'
             WHEN e.action LIKE '%role%' THEN 'medium' ELSE 'low' END AS severity,
        'success' AS outcome,
        COALESCE(actor.email, platform_actor.work_email) AS "actorEmail",
        e.actor_id AS "actorUserId",
        e.actor_platform_user_id::TEXT AS "actorPlatformUserId",
        'platform_user' AS "targetType", e.target_user_id::TEXT AS "targetId",
        NULL::TEXT AS "organizationId", e.reason AS "reasonCode",
        e.request_id::TEXT AS "requestId", NULL::TEXT AS "sourceIp",
        'web' AS client, jsonb_strip_nulls(
          jsonb_build_object(
            'before', e.before_json,
            'after', e.after_json
          )
        ) AS changes,
        ARRAY[]::UUID[] AS "relatedEventIds",
        'platform_operator' AS category
     FROM platform_user_audit_events e
     LEFT JOIN users actor ON actor.id = e.actor_id
     LEFT JOIN platform_users platform_actor
       ON platform_actor.id = e.actor_platform_user_id
     ORDER BY e.occurred_at DESC LIMIT 1000`,
  )

  const { rows: organizationRows } = await pool.query(
    `SELECT ('organization:' || e.id::TEXT) AS id,
        e.occurred_at AS "occurredAt", e.action AS "eventType",
        'medium' AS severity, 'success' AS outcome,
        u.email AS "actorEmail", e.actor_id AS "actorUserId",
        NULL::TEXT AS "actorPlatformUserId",
        'organization' AS "targetType", e.resource_id::TEXT AS "targetId",
        CASE WHEN e.resource_type = 'organization' THEN e.resource_id::TEXT ELSE NULL END AS "organizationId",
        e.reason AS "reasonCode", e.request_id::TEXT AS "requestId",
        NULL::TEXT AS "sourceIp", 'web' AS client,
        jsonb_strip_nulls(jsonb_build_object(
          'before', e.before_metadata,
          'after', e.after_metadata
        )) AS changes,
        ARRAY[]::UUID[] AS "relatedEventIds",
        'platform_operator' AS category
     FROM platform_audit_events e
     LEFT JOIN users u ON u.id = e.actor_id
     ORDER BY e.occurred_at DESC LIMIT 1000`,
  )

  let supportRows = []
  if (includeSupport) {
    const result = await pool.query(
      `SELECT ('support:' || e.id::TEXT) AS id,
          e.occurred_at AS "occurredAt",
          ('support.' || e.event_type) AS "eventType",
          CASE WHEN e.event_type = 'access.denied' THEN 'high' ELSE 'medium' END AS severity,
          CASE WHEN e.event_type = 'access.denied' THEN 'denied' ELSE 'success' END AS outcome,
          COALESCE(u.email, pu.work_email) AS "actorEmail",
          e.operator_user_id AS "actorUserId",
          e.operator_platform_user_id::TEXT AS "actorPlatformUserId",
          e.resource_type AS "targetType", e.resource_id::TEXT AS "targetId",
          e.organization_id::TEXT AS "organizationId",
          e.action AS "reasonCode", e.request_id::TEXT AS "requestId",
          NULL::TEXT AS "sourceIp", 'web' AS client,
          e.metadata_json AS changes,
          ARRAY[]::UUID[] AS "relatedEventIds",
          'support' AS category
       FROM platform_support_access_events e
       LEFT JOIN users u ON u.id = e.operator_user_id
       LEFT JOIN platform_users pu ON pu.id = e.operator_platform_user_id
       ORDER BY e.occurred_at DESC LIMIT 1000`,
    )
    supportRows = result.rows
  }

  return [
    ...securityRows,
    ...platformUserRows,
    ...organizationRows,
    ...supportRows,
  ].sort((left, right) => {
    const delta = new Date(right.occurredAt).getTime() - new Date(left.occurredAt).getTime()
    return delta || left.id.localeCompare(right.id)
  })
}

router.get('/security/overview', auditReader, async (request, response) => {
  const events = await loadUnifiedEvents()
  const now = Date.now()
  const in24Hours = events.filter(
    (event) => now - new Date(event.occurredAt).getTime() <= 24 * 60 * 60 * 1000,
  )
  const failedSignIns = in24Hours.filter(
    (event) => /authentication.*(failed|denied)/i.test(event.eventType) ||
      (event.category === 'security' && /authentication|sign.in/i.test(event.eventType) &&
        event.outcome !== 'success'),
  ).length
  const privilegedRoleChanges = in24Hours.filter(
    (event) => event.category === 'platform_operator' &&
      /(role|invitation|suspend|deactivate)/i.test(event.eventType),
  ).length
  const deniedActivity = in24Hours.filter(
    (event) => event.outcome === 'denied' || event.outcome === 'failed',
  ).length
  const supportActivity = in24Hours.filter((event) => event.category === 'support').length
  noStore(response)
  response.json({
    summary: {
      window: '24h',
      failedSignIns,
      privilegedRoleChanges,
      deniedActivity,
      supportActivity,
      totalEvents: in24Hours.length,
    },
  })
})

router.get('/audit/events', auditReader, async (request, response) => {
  const q = typeof request.query.q === 'string' ? request.query.q.trim() : ''
  if (q.length > 200) {
    response.status(400).json({ error: 'Search text must be 200 characters or fewer.' })
    return
  }
  const category =
    typeof request.query.category === 'string' ? request.query.category : ''
  const outcome =
    typeof request.query.outcome === 'string' ? request.query.outcome : ''
  const severity =
    typeof request.query.severity === 'string' ? request.query.severity : ''
  const from = dateOnly(request.query.from)
  const to = dateOnly(request.query.to)
  const page = Number.parseInt(request.query.page, 10) || 1
  const pageSize = Number.parseInt(request.query.pageSize, 10) || 25
  if (
    page < 1 ||
    pageSize < 1 ||
    pageSize > 100 ||
    (request.query.category && !['security', 'platform_operator', 'support'].includes(category)) ||
    (request.query.outcome && !['success', 'denied', 'failed', 'pending'].includes(outcome)) ||
    (request.query.severity && !['low', 'medium', 'high', 'critical'].includes(severity)) ||
    (request.query.from && !from) ||
    (request.query.to && !to)
  ) {
    response.status(400).json({ error: 'Audit event filters are invalid.' })
    return
  }

  let events = await loadUnifiedEvents()
  if (category) events = events.filter((event) => event.category === category)
  if (outcome) events = events.filter((event) => event.outcome === outcome)
  if (severity) events = events.filter((event) => event.severity === severity)
  if (from) events = events.filter((event) => new Date(event.occurredAt) >= new Date(from))
  if (to) events = events.filter((event) => new Date(event.occurredAt) <= new Date(to))
  if (q) {
    const needle = q.toLowerCase()
    events = events.filter((event) =>
      [event.eventType, event.actorEmail, event.targetId, event.organizationId,
        event.requestId, event.reasonCode]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(needle)),
    )
  }

  const total = events.length
  const pageCount = Math.ceil(total / pageSize)
  const start = (page - 1) * pageSize
  noStore(response)
  response.json({
    events: events.slice(start, start + pageSize).map((event) => ({
      ...event,
      changes: safeJson(event.changes),
    })),
    pagination: { page, pageSize, total, pageCount },
  })
})

router.get('/audit/events/:id', auditReader, async (request, response) => {
  const id = typeof request.params.id === 'string' ? request.params.id : ''
  if (!id || id.length > 180) {
    response.status(400).json({ error: 'Audit event ID is invalid.' })
    return
  }
  const events = await loadUnifiedEvents()
  const event = events.find((item) => item.id === id)
  if (!event) {
    response.status(404).json({ error: 'Audit event was not found.' })
    return
  }
  noStore(response)
  response.json({
    event: {
      ...event,
      changes: safeJson(event.changes),
    },
  })
})

export default router
