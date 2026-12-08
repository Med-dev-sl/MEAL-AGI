import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { requireCsrf } from '../auth/csrf.js'
import {
  requireAnyPlatformPermission,
  requirePlatformPermission,
} from '../auth/session.js'
import { pool } from '../db/pool.js'
import {
  loadComponentDetail,
  loadHealthSnapshot,
} from '../health/service.js'
import { requestMetricsSnapshot } from '../health/request-metrics.js'

const router = Router()
const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const severities = new Set(['low', 'medium', 'high', 'critical'])
const incidentStatuses = new Set([
  'investigating',
  'identified',
  'monitoring',
  'resolved',
])
const maintenanceStatuses = new Set([
  'scheduled',
  'active',
  'completed',
  'cancelled',
])
const notificationAudiences = new Set([
  'none',
  'platform_staff',
  'affected_organizations',
  'all_organizations',
])
const enabledActionTypes = new Set()

const reader = requireAnyPlatformPermission([
  'platform.health.read',
  'platform.audit.read',
])
const diagnosticsReader = requirePlatformPermission(
  'platform.health.diagnostics.read',
)
const alertManager = requirePlatformPermission('platform.alerts.manage')
const incidentManager = requirePlatformPermission('platform.incidents.manage')
const maintenanceManager = requirePlatformPermission(
  'platform.maintenance.manage',
)
const actionExecutor = requirePlatformPermission(
  'platform.health.actions.execute',
)

class HealthInputError extends Error {}

function route(handler) {
  return async (request, response, next) => {
    try {
      await handler(request, response)
    } catch (error) {
      if (error instanceof HealthInputError) {
        sendJson(response, 400, { error: error.message })
        return
      }
      next(error)
    }
  }
}

function noStore(response) {
  response.setHeader('Cache-Control', 'no-store')
}

function sendJson(response, status, body) {
  noStore(response)
  response.status(status).json(body)
}

function text(value, maxLength, label, { required = false } = {}) {
  const normalized = typeof value === 'string' ? value.trim() : ''
  if (required && !normalized) {
    throw new HealthInputError(`${label} is required.`)
  }
  if (normalized.length > maxLength) {
    throw new HealthInputError(`${label} must be ${maxLength} characters or fewer.`)
  }
  return normalized
}

function optionalDate(value, label) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') {
    throw new HealthInputError(`${label} must be an ISO-8601 date and time.`)
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new HealthInputError(`${label} must be an ISO-8601 date and time.`)
  }
  return date
}

function paginationFrom(query) {
  const rawPage = Number(query.page ?? 1)
  const rawSize = Number(query.pageSize ?? 25)
  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1
  const pageSize =
    Number.isInteger(rawSize) && rawSize > 0 ? Math.min(rawSize, 100) : 25
  return { page, pageSize, offset: (page - 1) * pageSize }
}

function actorColumns(user) {
  return user.platformUserId
    ? { userId: null, platformUserId: user.platformUserId }
    : { userId: user.id, platformUserId: null }
}

async function recordHealthEvent(
  client,
  request,
  {
    eventType,
    severity = 'medium',
    outcome = 'success',
    targetType,
    targetId,
    reasonCode = null,
    changes = {},
  },
) {
  const actor = actorColumns(request.user)
  await client.query(
    `INSERT INTO platform_security_events
      (id, event_type, severity, outcome, actor_user_id,
       actor_platform_user_id, target_type, target_id, reason_code,
       request_id, source_ip, client, changes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      randomUUID(),
      eventType,
      severity,
      outcome,
      actor.userId,
      actor.platformUserId,
      targetType,
      targetId,
      reasonCode,
      request.id,
      request.ip,
      'web',
      changes,
    ],
  )
}

async function withTransaction(callback) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await callback(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

async function verifyComponentKeys(value, { required }) {
  if (value === undefined && !required) return undefined
  if (!Array.isArray(value) || value.length === 0) {
    throw new HealthInputError('At least one component key is required.')
  }
  const keys = [...new Set(value.map((entry) => String(entry)))]
  if (keys.length > 20) {
    throw new HealthInputError('Too many components were selected.')
  }
  const { rows } = await pool.query(
    `SELECT key FROM health_components WHERE key = ANY($1::TEXT[])`,
    [keys],
  )
  const known = new Set(rows.map((row) => row.key))
  const unknown = keys.filter((key) => !known.has(key))
  if (unknown.length > 0) {
    throw new HealthInputError(`Unknown component key: ${unknown.join(', ')}`)
  }
  return keys
}

async function loadIncident(client, id) {
  const { rows } = await client.query(
    `SELECT i.id::TEXT AS id, i.title, i.severity, i.status,
        i.affected_components AS "affectedComponents",
        i.impact_summary AS "impactSummary",
        i.internal_notes AS "internalNotes",
        i.owner_user_id AS "ownerUserId",
        i.owner_platform_user_id::TEXT AS "ownerPlatformUserId",
        i.started_at AS "startedAt", i.resolved_at AS "resolvedAt",
        i.created_at AS "createdAt", i.updated_at AS "updatedAt",
        COALESCE(u.email, pu.work_email) AS "ownerEmail"
     FROM incidents i
     LEFT JOIN users u ON u.id = i.owner_user_id
     LEFT JOIN platform_users pu ON pu.id = i.owner_platform_user_id
     WHERE i.id = $1`,
    [id],
  )
  return rows[0] ?? null
}

router.get(
  '/health/overview',
  reader,
  route(async (_request, response) => {
    const snapshot = await loadHealthSnapshot()
    sendJson(response, 200, snapshot)
  }),
)

router.get(
  '/health/components',
  reader,
  route(async (_request, response) => {
    const snapshot = await loadHealthSnapshot()
    sendJson(response, 200, {
      generatedAt: snapshot.generatedAt,
      overallState: snapshot.overallState,
      components: snapshot.components,
    })
  }),
)

router.get(
  '/health/components/:key',
  reader,
  route(async (request, response) => {
    const detail = await loadComponentDetail(request.params.key)
    if (!detail) {
      sendJson(response, 404, { error: 'Health component was not found.' })
      return
    }
    sendJson(response, 200, detail)
  }),
)

router.get(
  '/health/alerts',
  reader,
  route(async (request, response) => {
    const { page, pageSize, offset } = paginationFrom(request.query)
    const values = []
    const where = []

    const state = typeof request.query.state === 'string' ? request.query.state : ''
    if (state === 'active') {
      where.push(`a.state IN ('open', 'acknowledged')`)
    } else if (['open', 'acknowledged', 'resolved'].includes(state)) {
      values.push(state)
      where.push(`a.state = $${values.length}`)
    }

    const severity =
      typeof request.query.severity === 'string' ? request.query.severity : ''
    if (severities.has(severity)) {
      values.push(severity)
      where.push(`a.severity = $${values.length}`)
    }

    const componentKey =
      typeof request.query.componentKey === 'string'
        ? request.query.componentKey
        : ''
    if (componentKey) {
      values.push(componentKey)
      where.push(`a.component_key = $${values.length}`)
    }

    const query = typeof request.query.q === 'string' ? request.query.q.trim() : ''
    if (query) {
      values.push(`%${query.slice(0, 200)}%`)
      where.push(
        `(a.summary ILIKE $${values.length} OR c.name ILIKE $${values.length}
          OR i.title ILIKE $${values.length})`,
      )
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const countValues = [...values]
    values.push(pageSize, offset)

    const [{ rows }, countResult] = await Promise.all([
      pool.query(
        `SELECT a.id::TEXT AS id, a.state, a.severity, a.summary,
            a.component_key AS "componentKey", c.name AS "componentName",
            a.tenant_impact_category AS "tenantImpactCategory",
            a.started_at AS "startedAt",
            a.acknowledged_at AS "acknowledgedAt",
            a.resolved_at AS "resolvedAt",
            a.incident_id::TEXT AS "incidentId",
            i.title AS "incidentTitle",
            a.rule_id::TEXT AS "ruleId",
            COALESCE(u.email, pu.work_email) AS "assigneeEmail"
         FROM alerts a
         JOIN health_components c ON c.key = a.component_key
         LEFT JOIN incidents i ON i.id = a.incident_id
         LEFT JOIN users u ON u.id = a.assignee_user_id
         LEFT JOIN platform_users pu ON pu.id = a.assignee_platform_user_id
         ${whereSql}
         ORDER BY
           CASE a.state WHEN 'open' THEN 1 WHEN 'acknowledged' THEN 2 ELSE 3 END,
           CASE a.severity
             WHEN 'critical' THEN 4 WHEN 'high' THEN 3
             WHEN 'medium' THEN 2 ELSE 1 END DESC,
           a.started_at DESC
         LIMIT $${values.length - 1} OFFSET $${values.length}`,
        values,
      ),
      pool.query(
        `SELECT COUNT(*)::INTEGER AS total
         FROM alerts a
         JOIN health_components c ON c.key = a.component_key
         LEFT JOIN incidents i ON i.id = a.incident_id
         ${whereSql}`,
        countValues,
      ),
    ])

    const total = countResult.rows[0].total
    sendJson(response, 200, {
      alerts: rows,
      pagination: {
        page,
        pageSize,
        total,
        pageCount: total === 0 ? 0 : Math.ceil(total / pageSize),
      },
    })
  }),
)

router.post(
  '/health/alerts/:id/acknowledge',
  requireCsrf,
  alertManager,
  route(async (request, response) => {
    if (!uuidPattern.test(request.params.id)) {
      sendJson(response, 400, { error: 'Alert ID is invalid.' })
      return
    }
    const state = request.body?.state ?? 'acknowledged'
    if (!['acknowledged', 'resolved'].includes(state)) {
      throw new HealthInputError('Alert state must be acknowledged or resolved.')
    }
    const assignToMe = request.body?.assignToMe !== false
    const incidentId = request.body?.incidentId ?? null
    if (incidentId !== null && !uuidPattern.test(String(incidentId))) {
      throw new HealthInputError('Incident ID is invalid.')
    }

    const result = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `SELECT id::TEXT AS id, state, severity, summary,
            component_key AS "componentKey", incident_id::TEXT AS "incidentId"
         FROM alerts WHERE id = $1 FOR UPDATE`,
        [request.params.id],
      )
      const alert = rows[0]
      if (!alert) return { notFound: true }

      if (incidentId) {
        const { rows: incidentRows } = await client.query(
          `SELECT id::TEXT AS id, status FROM incidents WHERE id = $1`,
          [incidentId],
        )
        if (!incidentRows[0]) {
          throw new HealthInputError('Linked incident was not found.')
        }
        if (incidentRows[0].status === 'resolved') {
          throw new HealthInputError('Resolved incidents cannot receive new alerts.')
        }
      }

      const actor = actorColumns(request.user)
      const { rows: updated } = await client.query(
        `UPDATE alerts
         SET state = $2,
             acknowledged_at = CASE WHEN $2 = 'acknowledged'
               THEN COALESCE(acknowledged_at, NOW()) ELSE acknowledged_at END,
             resolved_at = CASE WHEN $2 = 'resolved' THEN NOW() ELSE NULL END,
             assignee_user_id = CASE WHEN $3 THEN $4 ELSE assignee_user_id END,
             assignee_platform_user_id = CASE WHEN $3 THEN $5
               ELSE assignee_platform_user_id END,
             incident_id = COALESCE($6, incident_id)
         WHERE id = $1
         RETURNING id::TEXT AS id, state, severity, summary,
           component_key AS "componentKey", acknowledged_at AS "acknowledgedAt",
           resolved_at AS "resolvedAt", incident_id::TEXT AS "incidentId"`,
        [
          alert.id,
          state,
          assignToMe,
          actor.userId,
          actor.platformUserId,
          incidentId,
        ],
      )

      await recordHealthEvent(client, request, {
        eventType:
          state === 'resolved'
            ? 'platform_health.alert_resolved'
            : 'platform_health.alert_acknowledged',
        severity: alert.severity,
        targetType: 'alert',
        targetId: alert.id,
        reasonCode: state,
        changes: {
          before: { state: alert.state, incidentId: alert.incidentId },
          after: {
            state,
            assignedToMe: assignToMe,
            incidentId: incidentId ?? alert.incidentId,
          },
        },
      })

      return { alert: updated[0] }
    })

    if (result.notFound) {
      sendJson(response, 404, { error: 'Alert was not found.' })
      return
    }
    sendJson(response, 200, result)
  }),
)

router.get(
  '/health/incidents',
  reader,
  route(async (request, response) => {
    const { page, pageSize, offset } = paginationFrom(request.query)
    const values = []
    const where = []

    const status =
      typeof request.query.status === 'string' ? request.query.status : ''
    if (status === 'active') {
      where.push(`i.status <> 'resolved'`)
    } else if (incidentStatuses.has(status)) {
      values.push(status)
      where.push(`i.status = $${values.length}`)
    }

    const severity =
      typeof request.query.severity === 'string' ? request.query.severity : ''
    if (severities.has(severity)) {
      values.push(severity)
      where.push(`i.severity = $${values.length}`)
    }

    const query = typeof request.query.q === 'string' ? request.query.q.trim() : ''
    if (query) {
      values.push(`%${query.slice(0, 200)}%`)
      where.push(`(i.title ILIKE $${values.length} OR i.impact_summary ILIKE $${values.length})`)
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const countValues = [...values]
    values.push(pageSize, offset)

    const [{ rows }, countResult] = await Promise.all([
      pool.query(
        `SELECT i.id::TEXT AS id, i.title, i.severity, i.status,
            i.affected_components AS "affectedComponents",
            i.impact_summary AS "impactSummary",
            i.started_at AS "startedAt", i.resolved_at AS "resolvedAt",
            i.updated_at AS "updatedAt",
            COALESCE(u.email, pu.work_email) AS "ownerEmail",
            (SELECT COUNT(*)::INTEGER FROM alerts a WHERE a.incident_id = i.id)
              AS "alertCount"
         FROM incidents i
         LEFT JOIN users u ON u.id = i.owner_user_id
         LEFT JOIN platform_users pu ON pu.id = i.owner_platform_user_id
         ${whereSql}
         ORDER BY
           CASE i.status WHEN 'resolved' THEN 2 ELSE 1 END,
           CASE i.severity
             WHEN 'critical' THEN 4 WHEN 'high' THEN 3
             WHEN 'medium' THEN 2 ELSE 1 END DESC,
           i.started_at DESC
         LIMIT $${values.length - 1} OFFSET $${values.length}`,
        values,
      ),
      pool.query(
        `SELECT COUNT(*)::INTEGER AS total FROM incidents i ${whereSql}`,
        countValues,
      ),
    ])

    const total = countResult.rows[0].total
    sendJson(response, 200, {
      incidents: rows,
      pagination: {
        page,
        pageSize,
        total,
        pageCount: total === 0 ? 0 : Math.ceil(total / pageSize),
      },
    })
  }),
)

router.get(
  '/health/incidents/:id',
  reader,
  route(async (request, response) => {
    if (!uuidPattern.test(request.params.id)) {
      sendJson(response, 400, { error: 'Incident ID is invalid.' })
      return
    }
    const incident = await loadIncident(pool, request.params.id)
    if (!incident) {
      sendJson(response, 404, { error: 'Incident was not found.' })
      return
    }
    const [events, alerts] = await Promise.all([
      pool.query(
        `SELECT e.id::BIGINT AS id, e.event_type AS "eventType",
            e.summary, e.occurred_at AS "occurredAt",
            COALESCE(u.email, pu.work_email) AS "actorEmail"
         FROM incident_events e
         LEFT JOIN users u ON u.id = e.actor_user_id
         LEFT JOIN platform_users pu ON pu.id = e.actor_platform_user_id
         WHERE e.incident_id = $1
         ORDER BY e.occurred_at DESC, e.id DESC
         LIMIT 100`,
        [request.params.id],
      ),
      pool.query(
        `SELECT id::TEXT AS id, state, severity, summary,
            component_key AS "componentKey", started_at AS "startedAt",
            acknowledged_at AS "acknowledgedAt", resolved_at AS "resolvedAt"
         FROM alerts WHERE incident_id = $1
         ORDER BY started_at DESC`,
        [request.params.id],
      ),
    ])
    sendJson(response, 200, {
      incident,
      events: events.rows,
      alerts: alerts.rows,
    })
  }),
)

router.post(
  '/health/incidents',
  requireCsrf,
  incidentManager,
  route(async (request, response) => {
    const title = text(request.body?.title, 200, 'Incident title', {
      required: true,
    })
    const severity = request.body?.severity
    if (!severities.has(severity)) {
      throw new HealthInputError('Incident severity is invalid.')
    }
    const status = request.body?.status ?? 'investigating'
    if (!incidentStatuses.has(status)) {
      throw new HealthInputError('Incident status is invalid.')
    }
    const affectedComponents = await verifyComponentKeys(
      request.body?.affectedComponents,
      { required: true },
    )
    const impactSummary = text(
      request.body?.impactSummary,
      2000,
      'Impact summary',
    )
    const internalNotes = text(
      request.body?.internalNotes,
      4000,
      'Internal notes',
    )
    const startedAt =
      optionalDate(request.body?.startedAt, 'Incident start time') ?? new Date()

    const actor = actorColumns(request.user)
    const result = await withTransaction(async (client) => {
      const id = randomUUID()
      await client.query(
        `INSERT INTO incidents
          (id, title, severity, status, affected_components, impact_summary,
           internal_notes, owner_user_id, owner_platform_user_id, started_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          id,
          title,
          severity,
          status,
          affectedComponents,
          impactSummary,
          internalNotes,
          actor.userId,
          actor.platformUserId,
          startedAt,
        ],
      )
      await client.query(
        `INSERT INTO incident_events
          (incident_id, event_type, actor_user_id, actor_platform_user_id, summary)
         VALUES ($1, 'incident.created', $2, $3, $4)`,
        [id, actor.userId, actor.platformUserId, `Incident opened: ${title}`],
      )
      await recordHealthEvent(client, request, {
        eventType: 'platform_health.incident_created',
        severity,
        targetType: 'incident',
        targetId: id,
        changes: {
          title,
          severity,
          status,
          affectedComponents,
          impactSummary,
        },
      })
      return loadIncident(client, id)
    })

    sendJson(response, 201, { incident: result })
  }),
)

router.patch(
  '/health/incidents/:id',
  requireCsrf,
  incidentManager,
  route(async (request, response) => {
    if (!uuidPattern.test(request.params.id)) {
      sendJson(response, 400, { error: 'Incident ID is invalid.' })
      return
    }
    const body = request.body ?? {}
    const result = await withTransaction(async (client) => {
      const before = await loadIncident(client, request.params.id)
      if (!before) return { notFound: true }

      const next = {
        title:
          body.title === undefined
            ? before.title
            : text(body.title, 200, 'Incident title', { required: true }),
        severity:
          body.severity === undefined ? before.severity : body.severity,
        status: body.status === undefined ? before.status : body.status,
        affectedComponents:
          body.affectedComponents === undefined
            ? before.affectedComponents
            : await verifyComponentKeys(body.affectedComponents, {
                required: true,
              }),
        impactSummary:
          body.impactSummary === undefined
            ? before.impactSummary
            : text(body.impactSummary, 2000, 'Impact summary'),
        internalNotes:
          body.internalNotes === undefined
            ? before.internalNotes
            : text(body.internalNotes, 4000, 'Internal notes'),
      }

      if (!severities.has(next.severity)) {
        throw new HealthInputError('Incident severity is invalid.')
      }
      if (!incidentStatuses.has(next.status)) {
        throw new HealthInputError('Incident status is invalid.')
      }

      const resolvedAt =
        next.status === 'resolved'
          ? before.resolvedAt ?? new Date()
          : null

      await client.query(
        `UPDATE incidents
         SET title = $2, severity = $3, status = $4,
             affected_components = $5, impact_summary = $6,
             internal_notes = $7, resolved_at = $8, updated_at = NOW()
         WHERE id = $1`,
        [
          before.id,
          next.title,
          next.severity,
          next.status,
          next.affectedComponents,
          next.impactSummary,
          next.internalNotes,
          resolvedAt,
        ],
      )

      const statusChanged = before.status !== next.status
      const actor = actorColumns(request.user)
      const summary = statusChanged
        ? `Status changed from ${before.status} to ${next.status}.`
        : 'Incident details updated.'
      await client.query(
        `INSERT INTO incident_events
          (incident_id, event_type, actor_user_id, actor_platform_user_id, summary)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          before.id,
          statusChanged ? 'incident.status_changed' : 'incident.updated',
          actor.userId,
          actor.platformUserId,
          summary.slice(0, 1000),
        ],
      )
      await recordHealthEvent(client, request, {
        eventType: 'platform_health.incident_updated',
        severity: next.severity,
        targetType: 'incident',
        targetId: before.id,
        reasonCode: statusChanged ? 'status_changed' : 'details_updated',
        changes: {
          before: {
            title: before.title,
            severity: before.severity,
            status: before.status,
            affectedComponents: before.affectedComponents,
            impactSummary: before.impactSummary,
          },
          after: {
            title: next.title,
            severity: next.severity,
            status: next.status,
            affectedComponents: next.affectedComponents,
            impactSummary: next.impactSummary,
          },
        },
      })

      return { incident: await loadIncident(client, before.id) }
    })

    if (result.notFound) {
      sendJson(response, 404, { error: 'Incident was not found.' })
      return
    }
    sendJson(response, 200, result)
  }),
)

router.get(
  '/health/maintenance',
  reader,
  route(async (request, response) => {
    const values = []
    const where = []
    const status =
      typeof request.query.status === 'string' ? request.query.status : ''
    if (maintenanceStatuses.has(status)) {
      values.push(status)
      where.push(`m.status = $${values.length}`)
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const { rows } = await pool.query(
      `SELECT m.id::TEXT AS id, m.component_keys AS "componentKeys",
          m.starts_at AS "startsAt", m.ends_at AS "endsAt",
          m.public_message AS "publicMessage",
          m.internal_notes AS "internalNotes",
          m.notification_audience AS "notificationAudience",
          m.status, m.created_at AS "createdAt", m.updated_at AS "updatedAt",
          (m.status IN ('scheduled', 'active')
            AND m.starts_at <= NOW() AND m.ends_at > NOW()) AS "isActive",
          COALESCE(u.email, pu.work_email) AS "createdByEmail"
       FROM maintenance_windows m
       LEFT JOIN users u ON u.id = m.created_by_user_id
       LEFT JOIN platform_users pu ON pu.id = m.created_by_platform_user_id
       ${whereSql}
       ORDER BY m.starts_at DESC
       LIMIT 100`,
      values,
    )
    sendJson(response, 200, { windows: rows })
  }),
)

router.post(
  '/health/maintenance',
  requireCsrf,
  maintenanceManager,
  route(async (request, response) => {
    const componentKeys = await verifyComponentKeys(
      request.body?.componentKeys,
      { required: true },
    )
    const startsAt = optionalDate(request.body?.startsAt, 'Maintenance start time')
    const endsAt = optionalDate(request.body?.endsAt, 'Maintenance end time')
    if (!startsAt || !endsAt) {
      throw new HealthInputError('Maintenance start and end times are required.')
    }
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw new HealthInputError('Maintenance end time must be after the start time.')
    }
    if (endsAt.getTime() - startsAt.getTime() > 90 * 24 * 60 * 60 * 1000) {
      throw new HealthInputError('Maintenance windows cannot span more than 90 days.')
    }
    const publicMessage = text(
      request.body?.publicMessage,
      1000,
      'Customer-facing message',
      { required: true },
    )
    const internalNotes = text(
      request.body?.internalNotes,
      2000,
      'Internal notes',
    )
    const notificationAudience =
      request.body?.notificationAudience ?? 'none'
    if (!notificationAudiences.has(notificationAudience)) {
      throw new HealthInputError('Notification audience is invalid.')
    }

    const actor = actorColumns(request.user)
    const result = await withTransaction(async (client) => {
      const id = randomUUID()
      await client.query(
        `INSERT INTO maintenance_windows
          (id, component_keys, starts_at, ends_at, public_message,
           internal_notes, notification_audience, created_by_user_id,
           created_by_platform_user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          id,
          componentKeys,
          startsAt,
          endsAt,
          publicMessage,
          internalNotes,
          notificationAudience,
          actor.userId,
          actor.platformUserId,
        ],
      )
      await recordHealthEvent(client, request, {
        eventType: 'platform_health.maintenance_scheduled',
        targetType: 'maintenance_window',
        targetId: id,
        changes: {
          componentKeys,
          startsAt: startsAt.toISOString(),
          endsAt: endsAt.toISOString(),
          notificationAudience,
        },
      })
      const { rows } = await client.query(
        `SELECT id::TEXT AS id, component_keys AS "componentKeys",
            starts_at AS "startsAt", ends_at AS "endsAt",
            public_message AS "publicMessage",
            internal_notes AS "internalNotes",
            notification_audience AS "notificationAudience",
            status, created_at AS "createdAt"
         FROM maintenance_windows WHERE id = $1`,
        [id],
      )
      return rows[0]
    })

    sendJson(response, 201, { window: result })
  }),
)

router.patch(
  '/health/maintenance/:id',
  requireCsrf,
  maintenanceManager,
  route(async (request, response) => {
    if (!uuidPattern.test(request.params.id)) {
      sendJson(response, 400, { error: 'Maintenance window ID is invalid.' })
      return
    }
    const body = request.body ?? {}
    const result = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `SELECT id::TEXT AS id, component_keys AS "componentKeys",
            starts_at AS "startsAt", ends_at AS "endsAt",
            public_message AS "publicMessage",
            internal_notes AS "internalNotes",
            notification_audience AS "notificationAudience", status
         FROM maintenance_windows WHERE id = $1 FOR UPDATE`,
        [request.params.id],
      )
      const before = rows[0]
      if (!before) return { notFound: true }

      const next = {
        startsAt:
          body.startsAt === undefined
            ? new Date(before.startsAt)
            : optionalDate(body.startsAt, 'Maintenance start time'),
        endsAt:
          body.endsAt === undefined
            ? new Date(before.endsAt)
            : optionalDate(body.endsAt, 'Maintenance end time'),
        publicMessage:
          body.publicMessage === undefined
            ? before.publicMessage
            : text(body.publicMessage, 1000, 'Customer-facing message', {
                required: true,
              }),
        internalNotes:
          body.internalNotes === undefined
            ? before.internalNotes
            : text(body.internalNotes, 2000, 'Internal notes'),
        notificationAudience:
          body.notificationAudience === undefined
            ? before.notificationAudience
            : body.notificationAudience,
        status: body.status === undefined ? before.status : body.status,
      }

      if (!next.startsAt || !next.endsAt) {
        throw new HealthInputError('Maintenance start and end times are required.')
      }
      if (next.endsAt.getTime() <= next.startsAt.getTime()) {
        throw new HealthInputError('Maintenance end time must be after the start time.')
      }
      if (!maintenanceStatuses.has(next.status)) {
        throw new HealthInputError('Maintenance status is invalid.')
      }
      if (!notificationAudiences.has(next.notificationAudience)) {
        throw new HealthInputError('Notification audience is invalid.')
      }

      await client.query(
        `UPDATE maintenance_windows
         SET starts_at = $2, ends_at = $3, public_message = $4,
             internal_notes = $5, notification_audience = $6, status = $7,
             updated_at = NOW()
         WHERE id = $1`,
        [
          before.id,
          next.startsAt,
          next.endsAt,
          next.publicMessage,
          next.internalNotes,
          next.notificationAudience,
          next.status,
        ],
      )
      await recordHealthEvent(client, request, {
        eventType: 'platform_health.maintenance_updated',
        targetType: 'maintenance_window',
        targetId: before.id,
        reasonCode: 'status_changed',
        changes: {
          before: { status: before.status },
          after: {
            status: next.status,
            startsAt: next.startsAt.toISOString(),
            endsAt: next.endsAt.toISOString(),
            notificationAudience: next.notificationAudience,
          },
        },
      })
      const updated = await client.query(
        `SELECT id::TEXT AS id, component_keys AS "componentKeys",
            starts_at AS "startsAt", ends_at AS "endsAt",
            public_message AS "publicMessage",
            internal_notes AS "internalNotes",
            notification_audience AS "notificationAudience",
            status, updated_at AS "updatedAt"
         FROM maintenance_windows WHERE id = $1`,
        [before.id],
      )
      return { window: updated.rows[0] }
    })

    if (result.notFound) {
      sendJson(response, 404, { error: 'Maintenance window was not found.' })
      return
    }
    sendJson(response, 200, result)
  }),
)

router.post(
  '/health/diagnostic-exports',
  requireCsrf,
  diagnosticsReader,
  route(async (request, response) => {
    const componentKey =
      typeof request.body?.componentKey === 'string' && request.body.componentKey
        ? request.body.componentKey
        : null
    if (componentKey) {
      const { rows } = await pool.query(
        'SELECT 1 FROM health_components WHERE key = $1',
        [componentKey],
      )
      if (!rows[0]) {
        throw new HealthInputError('Health component was not found.')
      }
    }
    const to = optionalDate(request.body?.to, 'Export end time') ?? new Date()
    const from =
      optionalDate(request.body?.from, 'Export start time') ??
      new Date(to.getTime() - 24 * 60 * 60 * 1000)
    if (from.getTime() >= to.getTime()) {
      throw new HealthInputError('Export start time must be before the end time.')
    }
    if (to.getTime() - from.getTime() > 7 * 24 * 60 * 60 * 1000) {
      throw new HealthInputError('Diagnostic exports are limited to seven days.')
    }

    const componentFilter = componentKey ?? null
    const [components, checks, metrics, alerts, incidents] = await Promise.all([
      pool.query(
        `SELECT key, name, criticality, owner_team AS "ownerTeam", enabled
         FROM health_components
         WHERE enabled = TRUE AND ($1::TEXT IS NULL OR key = $1::TEXT)
         ORDER BY display_order`,
        [componentFilter],
      ),
      pool.query(
        `SELECT component_key AS "componentKey", state,
            checked_at AS "checkedAt", latency_ms AS "latencyMs",
            safe_detail_code AS "safeDetailCode"
         FROM health_checks
         WHERE checked_at BETWEEN $1 AND $2
           AND ($3::TEXT IS NULL OR component_key = $3::TEXT)
         ORDER BY checked_at DESC
         LIMIT 1000`,
        [from, to, componentFilter],
      ),
      pool.query(
        `SELECT component_key AS "componentKey", metric_key AS "metricKey",
            period, period_start AS "periodStart",
            aggregate_value AS "aggregateValue", unit
         FROM metric_series
         WHERE period_start BETWEEN $1 AND $2
           AND ($3::TEXT IS NULL OR component_key = $3::TEXT)
         ORDER BY period_start DESC
         LIMIT 2000`,
        [from, to, componentFilter],
      ),
      pool.query(
        `SELECT id::TEXT AS id, component_key AS "componentKey", state,
            severity, summary, started_at AS "startedAt",
            acknowledged_at AS "acknowledgedAt", resolved_at AS "resolvedAt",
            incident_id::TEXT AS "incidentId"
         FROM alerts
         WHERE started_at BETWEEN $1 AND $2
           AND ($3::TEXT IS NULL OR component_key = $3::TEXT)
         ORDER BY started_at DESC
         LIMIT 500`,
        [from, to, componentFilter],
      ),
      pool.query(
        `SELECT id::TEXT AS id, title, severity, status,
            affected_components AS "affectedComponents",
            impact_summary AS "impactSummary",
            started_at AS "startedAt", resolved_at AS "resolvedAt"
         FROM incidents
         WHERE (started_at <= $2 AND COALESCE(resolved_at, NOW()) >= $1)
           AND ($3::TEXT IS NULL OR $3::TEXT = ANY(affected_components))
         ORDER BY started_at DESC
         LIMIT 100`,
        [from, to, componentFilter],
      ),
    ])

    const payload = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      redaction:
        'Contains aggregate metrics and sanitized operational metadata only. Request/response bodies, tokens, cookies, form answers, uploaded content, and incident internal notes are excluded.',
      window: { from: from.toISOString(), to: to.toISOString() },
      componentKey: componentFilter,
      deployment: {
        revision: process.env.RENDER_GIT_COMMIT?.slice(0, 12) ?? null,
        environment: process.env.NODE_ENV ?? 'development',
        nodeVersion: process.version,
      },
      requestMetrics: requestMetricsSnapshot(),
      components: components.rows,
      checks: checks.rows,
      metricSeries: metrics.rows,
      alerts: alerts.rows,
      incidents: incidents.rows,
    }
    const recordCount =
      components.rows.length +
      checks.rows.length +
      metrics.rows.length +
      alerts.rows.length +
      incidents.rows.length

    const actor = actorColumns(request.user)
    const result = await withTransaction(async (client) => {
      const id = randomUUID()
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000)
      await client.query(
        `INSERT INTO diagnostic_exports
          (id, component_key, requested_by_user_id,
           requested_by_platform_user_id, scope, record_count, payload, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          id,
          componentFilter,
          actor.userId,
          actor.platformUserId,
          {
            componentKey: componentFilter,
            from: from.toISOString(),
            to: to.toISOString(),
          },
          recordCount,
          payload,
          expiresAt,
        ],
      )
      await recordHealthEvent(client, request, {
        eventType: 'platform_health.diagnostic_export_created',
        targetType: 'diagnostic_export',
        targetId: id,
        changes: {
          componentKey: componentFilter,
          from: from.toISOString(),
          to: to.toISOString(),
          recordCount,
        },
      })
      return { id, expiresAt }
    })

    sendJson(response, 201, {
      export: {
        id: result.id,
        createdAt: payload.generatedAt,
        expiresAt: result.expiresAt,
        recordCount,
        payload,
      },
    })
  }),
)

router.get(
  '/health/diagnostics/requests/:requestId',
  diagnosticsReader,
  route(async (request, response) => {
    if (!uuidPattern.test(request.params.requestId)) {
      sendJson(response, 400, { error: 'Request ID is invalid.' })
      return
    }
    const requestId = request.params.requestId
    const { rows } = await pool.query(
      `SELECT event_type AS "eventType", occurred_at AS "occurredAt",
          severity, outcome, COALESCE(u.email, pu.work_email) AS "actorEmail",
          target_type AS "targetType", target_id AS "targetId",
          reason_code AS "reasonCode", source_ip AS "sourceIp",
          'security' AS source
       FROM platform_security_events e
       LEFT JOIN users u ON u.id = e.actor_user_id
       LEFT JOIN platform_users pu ON pu.id = e.actor_platform_user_id
       WHERE e.request_id = $1::UUID
       UNION ALL
       SELECT e.action AS "eventType", e.occurred_at AS "occurredAt",
          'medium' AS severity, 'success' AS outcome,
          COALESCE(u.email, pu.work_email) AS "actorEmail",
          'platform_user' AS "targetType", e.target_user_id::TEXT AS "targetId",
          e.reason AS "reasonCode", NULL::TEXT AS "sourceIp",
          'platform_operator' AS source
       FROM platform_user_audit_events e
       LEFT JOIN users u ON u.id = e.actor_id
       LEFT JOIN platform_users pu ON pu.id = e.actor_platform_user_id
       WHERE e.request_id = $1::UUID
       UNION ALL
       SELECT e.action AS "eventType", e.occurred_at AS "occurredAt",
          'medium' AS severity, 'success' AS outcome,
          u.email AS "actorEmail", e.resource_type AS "targetType",
          e.resource_id::TEXT AS "targetId", e.reason AS "reasonCode",
          NULL::TEXT AS "sourceIp", 'organization' AS source
       FROM platform_audit_events e
       LEFT JOIN users u ON u.id = e.actor_id
       WHERE e.request_id = $1::UUID
       UNION ALL
       SELECT ('support.' || e.event_type) AS "eventType",
          e.occurred_at AS "occurredAt",
          CASE WHEN e.event_type = 'access.denied' THEN 'high' ELSE 'medium' END
            AS severity,
          CASE WHEN e.event_type = 'access.denied' THEN 'denied' ELSE 'success' END
            AS outcome,
          COALESCE(u.email, pu.work_email) AS "actorEmail",
          e.resource_type AS "targetType", e.resource_id::TEXT AS "targetId",
          e.action AS "reasonCode", NULL::TEXT AS "sourceIp",
          'support' AS source
       FROM platform_support_access_events e
       LEFT JOIN users u ON u.id = e.operator_user_id
       LEFT JOIN platform_users pu ON pu.id = e.operator_platform_user_id
       WHERE e.request_id = $1::UUID
       ORDER BY "occurredAt" DESC
       LIMIT 100`,
      [requestId],
    )
    sendJson(response, 200, {
      requestId,
      sanitized: true,
      note: 'Only audit metadata is returned. Request and response bodies are never stored for diagnostics.',
      events: rows,
    })
  }),
)

router.post(
  '/health/actions/:id/execute',
  requireCsrf,
  actionExecutor,
  route(async (request, response) => {
    if (!uuidPattern.test(request.params.id)) {
      sendJson(response, 400, { error: 'Action ID is invalid.' })
      return
    }
    const { rows } = await pool.query(
      `SELECT id::TEXT AS id, action_type AS "actionType",
          target_type AS "targetType", target_id AS "targetId", status
       FROM health_actions WHERE id = $1`,
      [request.params.id],
    )
    const action = rows[0]
    if (!action) {
      sendJson(response, 404, { error: 'Health action was not found.' })
      return
    }
    if (action.status !== 'requested') {
      sendJson(response, 409, {
        error: 'Only requested actions can be executed.',
      })
      return
    }
    if (!enabledActionTypes.has(action.actionType)) {
      await withTransaction(async (client) => {
        await client.query(
          `UPDATE health_actions SET status = 'rejected' WHERE id = $1`,
          [action.id],
        )
        await recordHealthEvent(client, request, {
          eventType: 'platform_health.action_rejected',
          severity: 'high',
          outcome: 'denied',
          targetType: action.targetType,
          targetId: action.targetId,
          reasonCode: 'action_not_enabled',
          changes: { actionId: action.id, actionType: action.actionType },
        })
      })
      sendJson(response, 409, {
        error:
          'No remediation action types are enabled in this release. Use the audited alert, incident, and maintenance workflows instead.',
      })
      return
    }
    sendJson(response, 409, { error: 'The requested action could not be executed.' })
  }),
)

export default router
