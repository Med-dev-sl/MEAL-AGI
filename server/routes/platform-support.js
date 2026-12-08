import { createHash, randomUUID } from 'node:crypto'
import { Router } from 'express'
import { requireCsrf } from '../auth/csrf.js'
import {
  requireAnyPlatformPermission,
  requirePlatformPermission,
} from '../auth/session.js'
import { pool } from '../db/pool.js'

const router = Router()
const requestPermission = requirePlatformPermission('platform.support_access.request')
const requestOrAuditPermission = requireAnyPlatformPermission([
  'platform.support_access.request',
  'platform.audit.read',
])
const auditPermission = requirePlatformPermission('platform.audit.read')
const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const idempotencyPattern = /^[\w:.-]{8,128}$/
const categories = new Set([
  'account_access',
  'billing_or_plan',
  'integration',
  'data_import',
  'system_issue',
  'other',
])
const metadataScope = {
  resourceType: 'organization_metadata',
  actions: ['read'],
  fields: [
    'displayName',
    'legalName',
    'slug',
    'country',
    'status',
    'createdAt',
    'updatedAt',
    'currentPlan',
    'usageAggregates',
  ],
}

function actorIdentity(user) {
  if (user.platformUserId) {
    return { userId: null, platformUserId: user.platformUserId }
  }
  return { userId: user.id, platformUserId: null }
}

async function writeAccessEvent(
  client,
  request,
  {
    supportRequestId = null,
    organizationId = null,
    eventType,
    resourceType,
    resourceId = null,
    action,
    metadata = {},
  },
) {
  const actor = actorIdentity(request.user)
  await client.query(
    `INSERT INTO platform_support_access_events
      (support_request_id, organization_id, operator_user_id,
       operator_platform_user_id, event_type, resource_type, resource_id,
       action, request_id, metadata_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      supportRequestId,
      organizationId,
      actor.userId,
      actor.platformUserId,
      eventType,
      resourceType,
      resourceId,
      action,
      request.id,
      metadata,
    ],
  )
}

function ownsRequest(user, supportRequest) {
  if (user.role === 'superadmin') return true
  if (user.platformUserId) {
    return supportRequest.requesterPlatformUserId === user.platformUserId
  }
  return String(supportRequest.requesterUserId) === String(user.id)
}

function parseSupportRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Support request details are required.' }
  }
  const allowedFields = new Set([
    'organizationId',
    'ticketRef',
    'category',
    'purpose',
  ])
  if (Object.keys(body).some((field) => !allowedFields.has(field))) {
    return { error: 'Support request contains an unsupported field.' }
  }

  const organizationId =
    typeof body.organizationId === 'string' ? body.organizationId : ''
  const ticketRef =
    typeof body.ticketRef === 'string' ? body.ticketRef.trim() : ''
  const category = typeof body.category === 'string' ? body.category : ''
  const purpose = typeof body.purpose === 'string' ? body.purpose.trim() : ''
  if (!uuidPattern.test(organizationId)) {
    return { error: 'Select a valid organization.' }
  }
  if (!ticketRef || ticketRef.length > 160) {
    return { error: 'Enter a support ticket reference up to 160 characters.' }
  }
  if (Array.from(ticketRef).some((character) => character.charCodeAt(0) < 32)) {
    return { error: 'Ticket reference contains unsupported characters.' }
  }
  if (!categories.has(category)) {
    return { error: 'Select a valid support issue category.' }
  }
  if (!purpose || purpose.length > 1000) {
    return { error: 'Purpose is required and must be 1,000 characters or fewer.' }
  }
  return { value: { organizationId, ticketRef, category, purpose } }
}

function publicRequest(row) {
  return {
    id: row.id,
    organizationId: row.organizationId,
    organizationName: row.organizationName,
    ticketRef: row.ticketRef,
    category: row.category,
    purpose: row.purpose,
    scope: row.scope,
    status: row.status === 'closed'
      ? 'closed'
      : new Date(row.expiresAt) <= new Date()
        ? 'expired'
        : 'open',
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    closedAt: row.closedAt,
  }
}

router.get('/organizations', requestPermission, async (request, response) => {
  const query = typeof request.query.q === 'string' ? request.query.q.trim() : ''
  if (query.length > 120) {
    response.status(400).json({ error: 'Organization search must be 120 characters or fewer.' })
    return
  }

  const { rows } = await pool.query(
    `SELECT o.id, o.display_name AS "displayName",
        o.country, o.status
     FROM organizations o
     WHERE ($1 = '' OR o.display_name ILIKE '%' || $1 || '%'
       OR o.slug ILIKE '%' || $1 || '%')
     ORDER BY o.display_name, o.id
     LIMIT 25`,
    [query],
  )
  await writeAccessEvent(pool, request, {
    eventType: 'organization.search',
    resourceType: 'organization_directory',
    action: 'search',
    metadata: { queryLength: query.length, resultsCount: rows.length },
  })
  response.setHeader('Cache-Control', 'no-store')
  response.json({ organizations: rows })
})

router.post('/requests', requestPermission, requireCsrf, async (request, response) => {
  const parsed = parseSupportRequest(request.body)
  if (parsed.error) {
    response.status(400).json({ error: parsed.error })
    return
  }
  const idempotencyKey = request.get('idempotency-key')
  if (typeof idempotencyKey !== 'string' || !idempotencyPattern.test(idempotencyKey)) {
    response.status(400).json({ error: 'A valid Idempotency-Key header is required.' })
    return
  }

  const input = parsed.value
  const requestHash = createHash('sha256')
    .update(JSON.stringify(input))
    .digest('hex')
  const id = randomUUID()
  const actor = actorIdentity(request.user)
  const client = await pool.connect()
  let created = true
  let existing
  try {
    await client.query('BEGIN')
    const { rows: previousRows } = await client.query(
      `SELECT id, organization_id AS "organizationId", external_ticket_ref AS "ticketRef",
          category, purpose, scope_json AS scope, status,
          expires_at AS "expiresAt", created_at AS "createdAt", closed_at AS "closedAt",
          requester_user_id AS "requesterUserId",
          requester_platform_user_id AS "requesterPlatformUserId"
       FROM platform_support_requests
       WHERE idempotency_key = $1 FOR UPDATE`,
      [idempotencyKey],
    )
    existing = previousRows[0]
    if (existing) {
      const sameActor = request.user.platformUserId
        ? existing.requesterPlatformUserId === request.user.platformUserId
        : String(existing.requesterUserId) === String(request.user.id)
      const { rows: hashRows } = await client.query(
        'SELECT request_hash AS hash FROM platform_support_requests WHERE id = $1',
        [existing.id],
      )
      if (!sameActor || hashRows[0].hash !== requestHash) {
        await client.query('ROLLBACK')
        response.status(409).json({
          error: 'This Idempotency-Key was already used for a different support request.',
        })
        return
      }
      created = false
    } else {
      const { rowCount } = await client.query(
        'SELECT 1 FROM organizations WHERE id = $1',
        [input.organizationId],
      )
      if (!rowCount) {
        await client.query('ROLLBACK')
        response.status(404).json({ error: 'Organization was not found.' })
        return
      }

      await client.query(
        `INSERT INTO platform_support_requests
          (id, organization_id, external_ticket_ref, category, purpose,
           scope_json, requester_user_id, requester_platform_user_id,
           idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          id,
          input.organizationId,
          input.ticketRef,
          input.category,
          input.purpose,
          metadataScope,
          actor.userId,
          actor.platformUserId,
          idempotencyKey,
          requestHash,
        ],
      )
      await writeAccessEvent(client, request, {
        supportRequestId: id,
        organizationId: input.organizationId,
        eventType: 'request.created',
        resourceType: 'support_request',
        resourceId: id,
        action: 'create',
        metadata: { category: input.category },
      })
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }

  const supportRequest = existing ?? {
    id,
    organizationId: input.organizationId,
    ticketRef: input.ticketRef,
    category: input.category,
    purpose: input.purpose,
    scope: metadataScope,
    status: 'open',
    expiresAt: new Date(Date.now() + 30 * 60 * 1000),
    createdAt: new Date(),
    closedAt: null,
  }
  const { rows: organizationRows } = await pool.query(
    'SELECT display_name AS "organizationName" FROM organizations WHERE id = $1',
    [supportRequest.organizationId],
  )
  response.setHeader('Cache-Control', 'no-store')
  response.status(created ? 201 : 200).json({
    request: {
      ...publicRequest({
        ...supportRequest,
        organizationName: organizationRows[0].organizationName,
      }),
    },
  })
})

router.get('/requests', requestOrAuditPermission, async (request, response) => {
  const canReviewAll =
    request.user.role === 'superadmin' ||
    request.user.permissions?.includes('platform.audit.read')
  const actor = actorIdentity(request.user)
  const { rows } = await pool.query(
    `SELECT r.id, r.organization_id AS "organizationId",
        o.display_name AS "organizationName",
        r.external_ticket_ref AS "ticketRef", r.category, r.purpose,
        r.scope_json AS scope, r.status, r.expires_at AS "expiresAt",
        r.created_at AS "createdAt", r.closed_at AS "closedAt"
     FROM platform_support_requests r
     JOIN organizations o ON o.id = r.organization_id
     WHERE $1::BOOLEAN
       OR r.requester_user_id = $2
       OR r.requester_platform_user_id = $3
     ORDER BY r.created_at DESC
     LIMIT 100`,
    [canReviewAll, actor.userId, actor.platformUserId],
  )
  await writeAccessEvent(pool, request, {
    eventType: 'request.listed',
    resourceType: 'support_requests',
    action: 'list',
    metadata: { resultsCount: rows.length },
  })
  response.setHeader('Cache-Control', 'no-store')
  response.json({ requests: rows.map(publicRequest) })
})

router.get(
  '/requests/:requestId/metadata',
  requestPermission,
  async (request, response) => {
    const { requestId } = request.params
    if (!uuidPattern.test(requestId)) {
      response.status(404).json({ error: 'Support request was not found.' })
      return
    }

    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const { rows: requestRows } = await client.query(
        `SELECT id, organization_id AS "organizationId", status,
            expires_at AS "expiresAt",
            requester_user_id AS "requesterUserId",
            requester_platform_user_id AS "requesterPlatformUserId"
         FROM platform_support_requests WHERE id = $1 FOR SHARE`,
        [requestId],
      )
      const supportRequest = requestRows[0]
      if (!supportRequest) {
        await client.query('ROLLBACK')
        response.status(404).json({ error: 'Support request was not found.' })
        return
      }
      if (!ownsRequest(request.user, supportRequest)) {
        await writeAccessEvent(client, request, {
          supportRequestId: requestId,
          organizationId: supportRequest.organizationId,
          eventType: 'access.denied',
          resourceType: 'organization_metadata',
          resourceId: supportRequest.organizationId,
          action: 'read_denied',
        })
        await client.query('COMMIT')
        response.status(404).json({ error: 'Support request was not found.' })
        return
      }
      if (
        supportRequest.status !== 'open' ||
        new Date(supportRequest.expiresAt) <= new Date()
      ) {
        await writeAccessEvent(client, request, {
          supportRequestId: requestId,
          organizationId: supportRequest.organizationId,
          eventType: 'access.denied',
          resourceType: 'organization_metadata',
          resourceId: supportRequest.organizationId,
          action: 'read_denied',
          metadata: { reason: 'request_closed_or_expired' },
        })
        await client.query('COMMIT')
        response.status(410).json({ error: 'This support request is closed or expired.' })
        return
      }

      const { rows: organizationRows } = await client.query(
        `SELECT id, slug, display_name AS "displayName",
            legal_name AS "legalName", country, status,
            created_at AS "createdAt", updated_at AS "updatedAt"
         FROM organizations WHERE id = $1`,
        [supportRequest.organizationId],
      )
      const { rows: planRows } = await client.query(
        `SELECT plan_name AS name, effective_from AS "effectiveFrom",
            effective_to AS "effectiveTo"
         FROM organization_plan_assignments
         WHERE organization_id = $1 AND status = 'active'
         ORDER BY effective_from DESC LIMIT 1`,
        [supportRequest.organizationId],
      )
      const { rows: usageRows } = await client.query(
        `SELECT meter_key AS "meterKey", quantity::TEXT AS quantity,
            period_start AS "periodStart", period_end AS "periodEnd",
            measured_at AS "measuredAt"
         FROM usage_aggregates
         WHERE organization_id = $1
         ORDER BY period_end DESC, meter_key
         LIMIT 20`,
        [supportRequest.organizationId],
      )
      await writeAccessEvent(client, request, {
        supportRequestId: requestId,
        organizationId: supportRequest.organizationId,
        eventType: 'organization.metadata_viewed',
        resourceType: 'organization_metadata',
        resourceId: supportRequest.organizationId,
        action: 'read',
        metadata: { fieldGroups: ['account', 'plan', 'usage_aggregates'] },
      })
      const { rows: eventRows } = await client.query(
        `SELECT id, event_type AS "eventType", resource_type AS "resourceType",
            resource_id AS "resourceId", action, metadata_json AS metadata,
            request_id AS "requestId", occurred_at AS "occurredAt"
         FROM platform_support_access_events
         WHERE support_request_id = $1
         ORDER BY occurred_at DESC, id DESC
         LIMIT 100`,
        [requestId],
      )
      await client.query('COMMIT')
      response.setHeader('Cache-Control', 'no-store')
      response.json({
        organization: {
          ...organizationRows[0],
          currentPlan: planRows[0] ?? null,
          usageAggregates: usageRows,
        },
        events: eventRows,
      })
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  },
)

router.post(
  '/requests/:requestId/close',
  requestPermission,
  requireCsrf,
  async (request, response) => {
    const { requestId } = request.params
    if (!uuidPattern.test(requestId)) {
      response.status(404).json({ error: 'Support request was not found.' })
      return
    }
    const idempotencyKey = request.get('idempotency-key')
    if (typeof idempotencyKey !== 'string' || !idempotencyPattern.test(idempotencyKey)) {
      response.status(400).json({ error: 'A valid Idempotency-Key header is required.' })
      return
    }

    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const { rows } = await client.query(
        `SELECT id, organization_id AS "organizationId", status,
            requester_user_id AS "requesterUserId",
            requester_platform_user_id AS "requesterPlatformUserId"
         FROM platform_support_requests WHERE id = $1 FOR UPDATE`,
        [requestId],
      )
      const supportRequest = rows[0]
      if (!supportRequest || !ownsRequest(request.user, supportRequest)) {
        await client.query('ROLLBACK')
        response.status(404).json({ error: 'Support request was not found.' })
        return
      }
      if (supportRequest.status === 'closed') {
        await client.query('COMMIT')
        response.json({ status: 'closed' })
        return
      }

      await client.query(
        `UPDATE platform_support_requests
         SET status = 'closed', closed_at = NOW()
         WHERE id = $1`,
        [requestId],
      )
      await writeAccessEvent(client, request, {
        supportRequestId: requestId,
        organizationId: supportRequest.organizationId,
        eventType: 'request.closed',
        resourceType: 'support_request',
        resourceId: requestId,
        action: 'close',
        metadata: { idempotencyKey },
      })
      await client.query('COMMIT')
      response.json({ status: 'closed' })
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  },
)

router.get('/history', auditPermission, async (request, response) => {
  const requestId =
    typeof request.query.requestId === 'string' ? request.query.requestId : ''
  if (requestId && !uuidPattern.test(requestId)) {
    response.status(400).json({ error: 'Support request ID is invalid.' })
    return
  }
  const { rows } = await pool.query(
    `SELECT e.id, e.support_request_id AS "supportRequestId",
        e.organization_id AS "organizationId",
        COALESCE(u.email, pu.work_email) AS "operatorEmail",
        e.event_type AS "eventType", e.resource_type AS "resourceType",
        e.resource_id AS "resourceId", e.action, e.metadata_json AS metadata,
        e.request_id AS "requestId", e.occurred_at AS "occurredAt"
     FROM platform_support_access_events e
     LEFT JOIN users u ON u.id = e.operator_user_id
     LEFT JOIN platform_users pu ON pu.id = e.operator_platform_user_id
     WHERE ($1 = '' OR e.support_request_id = $1::UUID)
     ORDER BY e.occurred_at DESC, e.id DESC
     LIMIT 100`,
    [requestId],
  )
  response.setHeader('Cache-Control', 'no-store')
  response.json({ events: rows })
})

export default router
