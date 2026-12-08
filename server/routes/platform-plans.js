import { createHash, randomUUID } from 'node:crypto'
import { Router } from 'express'
import { requireCsrf } from '../auth/csrf.js'
import { requireSuperadmin } from '../auth/session.js'
import { pool } from '../db/pool.js'
import { createLevelPlans } from '../plans/create-level-plans.js'
import { planTiers } from '../plans/plan-tiers.js'

const router = Router()
const meterDefinitions = {
  active_seats: { label: 'Active seats', unit: 'seats', period: 'calendar_month' },
  active_projects: { label: 'Active projects', unit: 'projects', period: 'calendar_month' },
  accepted_submissions: {
    label: 'Accepted submissions',
    unit: 'submissions',
    period: 'calendar_month',
  },
  persistent_storage_bytes: {
    label: 'Persistent storage',
    unit: 'bytes',
    period: 'snapshot',
  },
  ai_jobs: { label: 'AI jobs', unit: 'jobs', period: 'calendar_month' },
}
const meterPolicies = new Set(['observe', 'warn', 'restrict_new_usage', 'allow_overage'])
const entitlementKeys = new Set([
  'custom_form_builder',
  'offline_field_app',
  'indicator_dashboards',
  'ai_assisted_draft_briefs',
  'organization_custom_roles',
  'advanced_exports',
])
const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const datePattern = /^\d{4}-\d{2}-\d{2}$/
const idempotencyPattern = /^[\w:.-]{8,128}$/
const statusFilterValues = new Set([
  'pending_setup',
  'active',
  'suspended',
  'closure_scheduled',
  'closed',
])

class PlanInputError extends Error {}

function isValidDate(value) {
  if (typeof value !== 'string' || !datePattern.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function parsePlanPayload(body, { versionOnly = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new PlanInputError('Plan details are required.')
  }
  const allowedFields = versionOnly
    ? new Set([
        'description',
        'internalNotes',
        'effectiveFrom',
        'entitlements',
        'limits',
        'expectedVersion',
      ])
    : new Set([
        'name',
        'description',
        'internalNotes',
        'effectiveFrom',
        'entitlements',
        'limits',
      ])
  if (Object.keys(body).some((key) => !allowedFields.has(key))) {
    throw new PlanInputError('Plan details contain an unsupported field.')
  }
  if (
    versionOnly &&
    (!Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1)
  ) {
    throw new PlanInputError('The current plan version is required to create a new version.')
  }

  const name = versionOnly
    ? undefined
    : typeof body.name === 'string'
      ? body.name.trim()
      : ''
  const description =
    body.description === undefined
      ? ''
      : typeof body.description === 'string'
        ? body.description.trim()
        : null
  const internalNotes =
    body.internalNotes === undefined
      ? ''
      : typeof body.internalNotes === 'string'
        ? body.internalNotes.trim()
        : null
  const effectiveFrom = body.effectiveFrom
  if (
    (!versionOnly &&
      (typeof name !== 'string' || name.length < 1 || name.length > 100)) ||
    typeof description !== 'string' ||
    description.length > 1000 ||
    typeof internalNotes !== 'string' ||
    internalNotes.length > 2000 ||
    !isValidDate(effectiveFrom)
  ) {
    throw new PlanInputError('Plan name, description, notes, or effective date is invalid.')
  }

  const entitlements = body.entitlements
  if (
    !entitlements ||
    typeof entitlements !== 'object' ||
    Array.isArray(entitlements) ||
    Object.keys(entitlements).some((key) => !entitlementKeys.has(key)) ||
    Object.values(entitlements).some((value) => typeof value !== 'boolean')
  ) {
    throw new PlanInputError('Plan feature entitlements must be boolean values.')
  }

  const limits = body.limits
  if (
    !limits ||
    typeof limits !== 'object' ||
    Array.isArray(limits) ||
    Object.keys(limits).some((key) => !Object.hasOwn(meterDefinitions, key))
  ) {
    throw new PlanInputError('Plan meter limits are invalid.')
  }

  const normalizedLimits = {}
  for (const [meterKey, definition] of Object.entries(meterDefinitions)) {
    const meter = limits[meterKey] ?? {}
    if (!meter || typeof meter !== 'object' || Array.isArray(meter)) {
      throw new PlanInputError(`${definition.label} configuration is invalid.`)
    }
    const allowedMeterFields = new Set(['limit', 'policy', 'warningThresholds'])
    if (Object.keys(meter).some((key) => !allowedMeterFields.has(key))) {
      throw new PlanInputError(`${definition.label} configuration contains an unsupported field.`)
    }
    if (
      meter.limit !== null &&
      meter.limit !== undefined &&
      (typeof meter.limit !== 'number' || !Number.isFinite(meter.limit) || meter.limit < 0)
    ) {
      throw new PlanInputError(`${definition.label} limit must be zero or a positive number.`)
    }
    const policy = meter.policy ?? 'observe'
    if (!meterPolicies.has(policy)) {
      throw new PlanInputError(`${definition.label} handling policy is invalid.`)
    }
    if (meterKey === 'ai_jobs' && policy !== 'observe') {
      throw new PlanInputError('AI job usage must remain report-only until its cost policy is approved.')
    }
    if (
      meter.warningThresholds !== undefined &&
      (!Array.isArray(meter.warningThresholds) ||
        meter.warningThresholds.length > 4 ||
        meter.warningThresholds.some(
          (threshold) =>
            !Number.isInteger(threshold) || threshold < 1 || threshold > 1000,
        ))
    ) {
      throw new PlanInputError(`${definition.label} warning thresholds are invalid.`)
    }
    normalizedLimits[meterKey] = {
      unit: definition.unit,
      period: definition.period,
      limit: meter.limit ?? null,
      policy,
      warningThresholds: meter.warningThresholds ?? [],
    }
  }

  return {
    ...(versionOnly ? {} : { name }),
    description,
    internalNotes,
    effectiveFrom,
    entitlements: Object.fromEntries(
      [...entitlementKeys].map((key) => [key, entitlements[key] ?? false]),
    ),
    limits: normalizedLimits,
  }
}

function parseError(error, response) {
  if (!(error instanceof PlanInputError)) return false
  response.status(400).json({ error: error.message })
  return true
}

async function beginIdempotent(client, request, action) {
  const key = request.get('idempotency-key')
  if (typeof key !== 'string' || !idempotencyPattern.test(key)) {
    throw new PlanInputError('A valid Idempotency-Key header is required.')
  }
  const requestHash = createHash('sha256')
    .update(JSON.stringify(request.body ?? {}))
    .digest('hex')
  await client.query(
    `INSERT INTO platform_idempotency_keys
      (actor_id, action, idempotency_key, request_hash)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (actor_id, action, idempotency_key) DO NOTHING`,
    [request.user.id, action, key, requestHash],
  )
  const { rows } = await client.query(
    `SELECT request_hash, response_json, response_status
     FROM platform_idempotency_keys
     WHERE actor_id = $1 AND action = $2 AND idempotency_key = $3
     FOR UPDATE`,
    [request.user.id, action, key],
  )
  const existing = rows[0]
  if (existing.request_hash !== requestHash) {
    throw new PlanInputError('This Idempotency-Key was already used for a different request.')
  }
  return existing.response_json
    ? { replay: true, body: existing.response_json, status: existing.response_status }
    : { replay: false, key }
}

async function completeIdempotent(client, request, action, key, status, body) {
  await client.query(
    `UPDATE platform_idempotency_keys
     SET response_json = $4, response_status = $5
     WHERE actor_id = $1 AND action = $2 AND idempotency_key = $3`,
    [request.user.id, action, key, body, status],
  )
}

function sendResult(response, status, body) {
  response.setHeader('Cache-Control', 'no-store')
  response.status(status).json(body)
}

async function audit(client, request, action, resourceId, before, after) {
  await client.query(
    `INSERT INTO platform_audit_events
      (actor_id, action, resource_type, resource_id, request_id, before_metadata, after_metadata)
     VALUES ($1, $2, 'plan', $3, $4, $5, $6)`,
    [request.user.id, action, resourceId, request.id, before, after],
  )
}

router.get('/plans', requireSuperadmin, async (_request, response) => {
  const { rows } = await pool.query(
    `SELECT p.id, p.name, p.status, p.created_at AS "createdAt",
        p.current_version_id AS "currentVersionId",
        v.id AS "versionId", v.version, v.description,
        v.effective_from AS "effectiveFrom", v.effective_to AS "effectiveTo",
        v.entitlements_json AS entitlements, v.limits_json AS limits,
        v.status AS "versionStatus",
        (SELECT COUNT(*)::INTEGER
         FROM organization_plan_assignments a
         JOIN plan_versions assigned_version ON assigned_version.id = a.plan_version_id
         WHERE assigned_version.plan_id = p.id AND a.status IN ('active', 'scheduled'))
          AS "assignedOrganizations",
        (SELECT COUNT(*)::INTEGER FROM plan_versions all_versions
         WHERE all_versions.plan_id = p.id) AS "versionCount"
     FROM plans p
     LEFT JOIN LATERAL (
       SELECT candidate.* FROM plan_versions candidate
       WHERE candidate.plan_id = p.id
       ORDER BY (candidate.id = p.current_version_id) DESC, candidate.version DESC
       LIMIT 1
     ) v ON TRUE
     ORDER BY p.created_at DESC, p.name`,
  )
  response.setHeader('Cache-Control', 'no-store')
  response.json({ plans: rows, meters: meterDefinitions, entitlements: [...entitlementKeys] })
})

router.get('/plans/:planId/versions', requireSuperadmin, async (request, response) => {
  const { planId } = request.params
  if (!uuidPattern.test(planId)) {
    response.status(404).json({ error: 'Plan was not found.' })
    return
  }
  const { rows } = await pool.query(
    `SELECT v.id, v.version, v.description, v.internal_notes AS "internalNotes",
        v.effective_from AS "effectiveFrom", v.effective_to AS "effectiveTo",
        v.status, v.entitlements_json AS entitlements, v.limits_json AS limits,
        v.created_at AS "createdAt", v.activated_at AS "activatedAt",
        u.email AS "createdBy"
     FROM plan_versions v JOIN users u ON u.id = v.created_by
     WHERE v.plan_id = $1 ORDER BY v.version DESC`,
    [planId],
  )
  response.setHeader('Cache-Control', 'no-store')
  response.json({ versions: rows })
})

router.post('/plans', requireSuperadmin, requireCsrf, async (request, response, next) => {
  let input
  try {
    input = parsePlanPayload(request.body)
  } catch (error) {
    if (parseError(error, response)) return
    next(error)
    return
  }
  const planId = randomUUID()
  const versionId = randomUUID()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const idempotency = await beginIdempotent(client, request, 'plan.create')
    if (idempotency.replay) {
      await client.query('COMMIT')
      sendResult(response, idempotency.status, idempotency.body)
      return
    }
    await client.query(
      `INSERT INTO plans (id, name, created_by) VALUES ($1, $2, $3)`,
      [planId, input.name, request.user.id],
    )
    await client.query(
      `INSERT INTO plan_versions
        (id, plan_id, version, description, internal_notes, effective_from,
         entitlements_json, limits_json, created_by)
       VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8)`,
      [
        versionId,
        planId,
        input.description,
        input.internalNotes,
        input.effectiveFrom,
        input.entitlements,
        input.limits,
        request.user.id,
      ],
    )
    const body = { plan: { id: planId, name: input.name, status: 'draft', currentVersionId: null, version: 1, ...input, versionId } }
    await audit(client, request, 'plan.created', planId, null, body.plan)
    await completeIdempotent(client, request, 'plan.create', idempotency.key, 201, body)
    await client.query('COMMIT')
    sendResult(response, 201, body)
  } catch (error) {
    await client.query('ROLLBACK')
    if (parseError(error, response)) return
    if (error.code === '23505') {
      response.status(409).json({ error: 'A plan with that name already exists.' })
      return
    }
    next(error)
  } finally {
    client.release()
  }
})

router.post(
  '/plans/create-levels',
  requireSuperadmin,
  requireCsrf,
  async (request, response, next) => {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const idempotency = await beginIdempotent(client, request, 'plan.create_levels')
      if (idempotency.replay) {
        await client.query('COMMIT')
        sendResult(response, idempotency.status, idempotency.body)
        return
      }
      const { created, skipped } = await createLevelPlans(client, request.user.id)
      const body = {
        created,
        skipped,
        tiers: planTiers.map(({ level, name, description }) => ({ level, name, description })),
      }
      const status = created.length > 0 ? 201 : 200
      await completeIdempotent(
        client,
        request,
        'plan.create_levels',
        idempotency.key,
        status,
        body,
      )
      await client.query('COMMIT')
      sendResult(response, status, body)
    } catch (error) {
      await client.query('ROLLBACK')
      if (parseError(error, response)) return
      next(error)
    } finally {
      client.release()
    }
  },
)

router.post(
  '/plans/:planId/versions',
  requireSuperadmin,
  requireCsrf,
  async (request, response, next) => {
    const { planId } = request.params
    if (!uuidPattern.test(planId)) {
      response.status(404).json({ error: 'Plan was not found.' })
      return
    }
    let input
    try {
      input = parsePlanPayload(request.body, { versionOnly: true })
    } catch (error) {
      if (parseError(error, response)) return
      next(error)
      return
    }

    const versionId = randomUUID()
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const idempotency = await beginIdempotent(client, request, `plan.version:${planId}`)
      if (idempotency.replay) {
        await client.query('COMMIT')
        sendResult(response, idempotency.status, idempotency.body)
        return
      }
      const planResult = await client.query(
        'SELECT id, name, status FROM plans WHERE id = $1 FOR UPDATE',
        [planId],
      )
      if (planResult.rowCount === 0) {
        await client.query('ROLLBACK')
        response.status(404).json({ error: 'Plan was not found.' })
        return
      }
      const { rows: latestRows } = await client.query(
        `SELECT COALESCE(MAX(version), 0)::INTEGER AS version
         FROM plan_versions WHERE plan_id = $1`,
        [planId],
      )
      if (latestRows[0].version !== request.body.expectedVersion) {
        await client.query('ROLLBACK')
        response.status(409).json({ error: 'The plan changed. Reload and retry with the latest version.' })
        return
      }
      const version = latestRows[0].version + 1
      await client.query(
        `INSERT INTO plan_versions
          (id, plan_id, version, description, internal_notes, effective_from,
           entitlements_json, limits_json, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          versionId,
          planId,
          version,
          input.description,
          input.internalNotes,
          input.effectiveFrom,
          input.entitlements,
          input.limits,
          request.user.id,
        ],
      )
      const body = { version: { id: versionId, planId, version, status: 'draft', ...input } }
      await audit(client, request, 'plan.version_created', planId, null, body.version)
      await completeIdempotent(
        client,
        request,
        `plan.version:${planId}`,
        idempotency.key,
        201,
        body,
      )
      await client.query('COMMIT')
      sendResult(response, 201, body)
    } catch (error) {
      await client.query('ROLLBACK')
      if (parseError(error, response)) return
      next(error)
    } finally {
      client.release()
    }
  },
)

router.post(
  '/plans/:planId/activate',
  requireSuperadmin,
  requireCsrf,
  async (request, response, next) => {
    const { planId } = request.params
    const { versionId, expectedCurrentVersionId } = request.body ?? {}
    if (
      !uuidPattern.test(planId) ||
      typeof versionId !== 'string' ||
      !uuidPattern.test(versionId) ||
      (expectedCurrentVersionId !== null &&
        expectedCurrentVersionId !== undefined &&
        (typeof expectedCurrentVersionId !== 'string' ||
          !uuidPattern.test(expectedCurrentVersionId)))
    ) {
      response.status(400).json({ error: 'Plan activation details are invalid.' })
      return
    }
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const idempotency = await beginIdempotent(client, request, `plan.activate:${planId}`)
      if (idempotency.replay) {
        await client.query('COMMIT')
        sendResult(response, idempotency.status, idempotency.body)
        return
      }
      const planResult = await client.query(
        `SELECT id, name, status, current_version_id AS "currentVersionId"
         FROM plans WHERE id = $1 FOR UPDATE`,
        [planId],
      )
      const plan = planResult.rows[0]
      if (!plan) {
        await client.query('ROLLBACK')
        response.status(404).json({ error: 'Plan was not found.' })
        return
      }
      if ((plan.currentVersionId ?? null) !== (expectedCurrentVersionId ?? null)) {
        await client.query('ROLLBACK')
        response.status(409).json({ error: 'The active plan version changed. Reload and try again.' })
        return
      }
      const targetResult = await client.query(
        `SELECT id, version, status, effective_from::TEXT AS "effectiveFrom"
         FROM plan_versions WHERE id = $1 AND plan_id = $2 FOR UPDATE`,
        [versionId, planId],
      )
      const target = targetResult.rows[0]
      if (!target || target.status !== 'draft') {
        await client.query('ROLLBACK')
        response.status(409).json({ error: 'Choose a draft version belonging to this plan.' })
        return
      }
      if (plan.currentVersionId) {
        const { rows: currentVersionRows } = await client.query(
          'SELECT effective_from::TEXT AS "effectiveFrom" FROM plan_versions WHERE id = $1',
          [plan.currentVersionId],
        )
        if (
          target.effectiveFrom <= currentVersionRows[0].effectiveFrom
        ) {
          await client.query('ROLLBACK')
          response.status(400).json({ error: 'A new plan version must take effect after the current version.' })
          return
        }
        await client.query(
          `UPDATE plan_versions SET status = 'retired',
             effective_to = GREATEST(effective_from, $2::DATE - INTERVAL '1 day')::DATE
           WHERE id = $1`,
          [plan.currentVersionId, target.effectiveFrom],
        )
      }
      await client.query(
        `UPDATE plan_versions SET status = 'active', activated_at = NOW(), effective_to = NULL
         WHERE id = $1`,
        [versionId],
      )
      await client.query(
        `UPDATE plans SET status = 'active', current_version_id = $2, updated_at = NOW()
         WHERE id = $1`,
        [planId, versionId],
      )
      const body = { planId, versionId, version: target.version, status: 'active' }
      await audit(client, request, 'plan.activated', planId, { currentVersionId: plan.currentVersionId }, body)
      await completeIdempotent(
        client,
        request,
        `plan.activate:${planId}`,
        idempotency.key,
        200,
        body,
      )
      await client.query('COMMIT')
      sendResult(response, 200, body)
    } catch (error) {
      await client.query('ROLLBACK')
      if (parseError(error, response)) return
      next(error)
    } finally {
      client.release()
    }
  },
)

router.post(
  '/plans/:planId/retire',
  requireSuperadmin,
  requireCsrf,
  async (request, response, next) => {
    const { planId } = request.params
    const { expectedCurrentVersionId } = request.body ?? {}
    if (!uuidPattern.test(planId)) {
      response.status(404).json({ error: 'Plan was not found.' })
      return
    }
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const idempotency = await beginIdempotent(client, request, `plan.retire:${planId}`)
      if (idempotency.replay) {
        await client.query('COMMIT')
        sendResult(response, idempotency.status, idempotency.body)
        return
      }
      const planResult = await client.query(
        `SELECT id, name, status, current_version_id AS "currentVersionId"
         FROM plans WHERE id = $1 FOR UPDATE`,
        [planId],
      )
      const plan = planResult.rows[0]
      if (!plan) {
        await client.query('ROLLBACK')
        response.status(404).json({ error: 'Plan was not found.' })
        return
      }
      if ((plan.currentVersionId ?? null) !== (expectedCurrentVersionId ?? null)) {
        await client.query('ROLLBACK')
        response.status(409).json({ error: 'The plan changed. Reload and retry.' })
        return
      }
      await client.query(
        `UPDATE plans SET status = 'retired', updated_at = NOW() WHERE id = $1`,
        [planId],
      )
      const body = { planId, status: 'retired' }
      await audit(client, request, 'plan.retired', planId, { status: plan.status }, body)
      await completeIdempotent(
        client,
        request,
        `plan.retire:${planId}`,
        idempotency.key,
        200,
        body,
      )
      await client.query('COMMIT')
      sendResult(response, 200, body)
    } catch (error) {
      await client.query('ROLLBACK')
      if (parseError(error, response)) return
      next(error)
    } finally {
      client.release()
    }
  },
)

router.get('/usage', requireSuperadmin, async (request, response) => {
  const meterKey =
    typeof request.query.meter === 'string' ? request.query.meter : ''
  const status =
    typeof request.query.status === 'string' ? request.query.status : ''
  const search =
    typeof request.query.q === 'string' ? request.query.q.trim() : ''
  if (
    (meterKey && !Object.hasOwn(meterDefinitions, meterKey)) ||
    (status && !statusFilterValues.has(status)) ||
    search.length > 120
  ) {
    response.status(400).json({ error: 'Usage filters are invalid.' })
    return
  }
  const { rows } = await pool.query(
    `SELECT a.organization_id AS "organizationId",
        o.display_name AS "organizationName", o.country, o.status AS "organizationStatus",
        p.name AS "planName", a.meter_key AS "meterKey",
        a.period_start AS "periodStart", a.period_end AS "periodEnd",
        a.quantity, a.measured_at AS "measuredAt",
        v.limits_json -> a.meter_key AS "meterLimit"
     FROM usage_aggregates a
     JOIN organizations o ON o.id = a.organization_id
     LEFT JOIN LATERAL (
       SELECT plan_name, plan_version_id FROM organization_plan_assignments
       WHERE organization_id = o.id AND status = 'active'
       ORDER BY effective_from DESC, id DESC LIMIT 1
     ) current_assignment ON TRUE
     LEFT JOIN plan_versions v ON v.id = current_assignment.plan_version_id
     LEFT JOIN plans p ON p.id = v.plan_id
     WHERE ($1 = '' OR a.meter_key = $1)
       AND ($2 = '' OR o.status = $2)
       AND ($3 = '' OR o.display_name ILIKE '%' || $3 || '%'
         OR o.country ILIKE '%' || $3 || '%')
     ORDER BY a.measured_at DESC, o.display_name, a.meter_key
     LIMIT 500`,
    [meterKey, status, search],
  )
  response.setHeader('Cache-Control', 'no-store')
  response.json({
    usage: rows,
    meters: meterDefinitions,
    measuredCount: rows.length,
    aggregationAvailable: rows.length > 0,
  })
})

router.get('/organizations/:organizationId/usage', requireSuperadmin, async (request, response) => {
  const { organizationId } = request.params
  if (!uuidPattern.test(organizationId)) {
    response.status(404).json({ error: 'Organization was not found.' })
    return
  }
  const result = await pool.query(
    `SELECT o.id, o.display_name AS "displayName", o.status,
        p.name AS "planName", v.version AS "planVersion",
        v.id AS "planVersionId", v.description,
        v.effective_from AS "planEffectiveFrom",
        v.entitlements_json AS entitlements, v.limits_json AS limits
     FROM organizations o
     LEFT JOIN LATERAL (
       SELECT * FROM organization_plan_assignments
       WHERE organization_id = o.id AND status = 'active'
       ORDER BY effective_from DESC, id DESC LIMIT 1
     ) a ON TRUE
     LEFT JOIN plan_versions v ON v.id = a.plan_version_id
     LEFT JOIN plans p ON p.id = v.plan_id
     WHERE o.id = $1`,
    [organizationId],
  )
  if (result.rowCount === 0) {
    response.status(404).json({ error: 'Organization was not found.' })
    return
  }
  const { rows: usage } = await pool.query(
    `SELECT meter_key AS "meterKey", period_start AS "periodStart",
        period_end AS "periodEnd", quantity, measured_at AS "measuredAt"
     FROM usage_aggregates WHERE organization_id = $1
     ORDER BY measured_at DESC`,
    [organizationId],
  )
  const { rows: changes } = await pool.query(
    `SELECT e.id, e.effective_at AS "effectiveAt", e.reason,
        e.notification_status AS "notificationStatus",
        old_plan.name AS "oldPlanName", old_version.version AS "oldVersion",
        new_plan.name AS "newPlanName", new_version.version AS "newVersion"
     FROM plan_change_events e
     LEFT JOIN plan_versions old_version ON old_version.id = e.old_plan_version_id
     LEFT JOIN plans old_plan ON old_plan.id = old_version.plan_id
     JOIN plan_versions new_version ON new_version.id = e.new_plan_version_id
     JOIN plans new_plan ON new_plan.id = new_version.plan_id
     WHERE e.organization_id = $1 ORDER BY e.effective_at DESC`,
    [organizationId],
  )
  response.setHeader('Cache-Control', 'no-store')
  response.json({
    organization: result.rows[0],
    usage,
    planChanges: changes,
    aggregationAvailable: usage.length > 0,
  })
})

router.put(
  '/organizations/:organizationId/plan',
  requireSuperadmin,
  requireCsrf,
  async (request, response, next) => {
    const { organizationId } = request.params
    const { planVersionId, effectiveFrom, effectiveTo, reason, expectedCurrentPlanVersionId } =
      request.body ?? {}
    if (
      !uuidPattern.test(organizationId) ||
      typeof planVersionId !== 'string' ||
      !uuidPattern.test(planVersionId) ||
      !isValidDate(effectiveFrom) ||
      (effectiveTo !== undefined && effectiveTo !== null && !isValidDate(effectiveTo)) ||
      (effectiveTo && effectiveTo < effectiveFrom) ||
      typeof reason !== 'string' ||
      reason.trim().length < 1 ||
      reason.trim().length > 1000 ||
      (expectedCurrentPlanVersionId !== null &&
        expectedCurrentPlanVersionId !== undefined &&
        (typeof expectedCurrentPlanVersionId !== 'string' ||
          !uuidPattern.test(expectedCurrentPlanVersionId)))
    ) {
      response.status(400).json({ error: 'Plan assignment details are invalid.' })
      return
    }
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const action = `organization.plan.assign:${organizationId}`
      const idempotency = await beginIdempotent(client, request, action)
      if (idempotency.replay) {
        await client.query('COMMIT')
        sendResult(response, idempotency.status, idempotency.body)
        return
      }
      const organizationResult = await client.query(
        `SELECT id, status FROM organizations WHERE id = $1 FOR UPDATE`,
        [organizationId],
      )
      if (organizationResult.rowCount === 0) {
        await client.query('ROLLBACK')
        response.status(404).json({ error: 'Organization was not found.' })
        return
      }
      const activeResult = await client.query(
        `SELECT plan_version_id AS "planVersionId", plan_name AS "planName"
         FROM organization_plan_assignments
         WHERE organization_id = $1 AND status = 'active'
         FOR UPDATE`,
        [organizationId],
      )
      const currentVersionId = activeResult.rows[0]?.planVersionId ?? null
      if (currentVersionId !== (expectedCurrentPlanVersionId ?? null)) {
        await client.query('ROLLBACK')
        response.status(409).json({ error: 'The organization plan changed. Reload and retry.' })
        return
      }
      const targetResult = await client.query(
        `SELECT v.id, v.version, v.limits_json AS limits,
            v.entitlements_json AS entitlements, v.effective_from::TEXT AS "versionEffectiveFrom",
            p.id AS "planId", p.name AS "planName", p.status AS "planStatus",
            v.status AS "versionStatus"
         FROM plan_versions v JOIN plans p ON p.id = v.plan_id
         WHERE v.id = $1 FOR UPDATE OF v, p`,
        [planVersionId],
      )
      const target = targetResult.rows[0]
      if (!target || target.planStatus !== 'active' || target.versionStatus !== 'active') {
        await client.query('ROLLBACK')
        response.status(409).json({ error: 'Only an active plan version can be assigned.' })
        return
      }
      if (effectiveFrom < target.versionEffectiveFrom) {
        await client.query('ROLLBACK')
        response.status(400).json({ error: 'The assignment cannot start before the selected plan version is effective.' })
        return
      }
      if (effectiveTo && effectiveTo < new Date().toISOString().slice(0, 10)) {
        await client.query('ROLLBACK')
        response.status(400).json({ error: 'The assignment end date must not be in the past.' })
        return
      }
      const scheduled = effectiveFrom > new Date().toISOString().slice(0, 10)
      if (scheduled) {
        const scheduledResult = await client.query(
          `SELECT 1 FROM organization_plan_assignments
           WHERE organization_id = $1 AND status = 'scheduled'`,
          [organizationId],
        )
        if (scheduledResult.rowCount) {
          await client.query('ROLLBACK')
          response.status(409).json({ error: 'This organization already has a scheduled plan change.' })
          return
        }
      } else {
        await client.query(
          `UPDATE organization_plan_assignments
           SET status = 'ended',
             effective_to = GREATEST(effective_from, $2::DATE - INTERVAL '1 day')::DATE
           WHERE organization_id = $1 AND status = 'active'`,
          [organizationId, effectiveFrom],
        )
      }
      const assignmentResult = await client.query(
        `INSERT INTO organization_plan_assignments
          (organization_id, plan_name, plan_version_id, status, effective_from,
           effective_to, limits_json, assigned_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, status, effective_from AS "effectiveFrom",
           effective_to AS "effectiveTo"`,
        [
          organizationId,
          target.planName,
          target.id,
          scheduled ? 'scheduled' : 'active',
          effectiveFrom,
          effectiveTo ?? null,
          target.limits,
          request.user.id,
        ],
      )
      await client.query(
        `INSERT INTO plan_change_events
          (id, organization_id, old_plan_version_id, new_plan_version_id,
           effective_at, actor_id, reason, request_id, notification_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'not_configured')`,
        [
          randomUUID(),
          organizationId,
          currentVersionId,
          target.id,
          new Date(`${effectiveFrom}T00:00:00.000Z`),
          request.user.id,
          reason.trim(),
          request.id,
        ],
      )
      await client.query(
        `INSERT INTO platform_audit_events
          (actor_id, action, resource_type, resource_id, reason, request_id,
           before_metadata, after_metadata)
         VALUES ($1, 'organization.plan_assigned', 'organization', $2, $3, $4, $5, $6)`,
        [
          request.user.id,
          organizationId,
          reason.trim(),
          request.id,
          activeResult.rows[0] ?? null,
          {
            planName: target.planName,
            planVersion: target.version,
            status: scheduled ? 'scheduled' : 'active',
            effectiveFrom,
            effectiveTo: effectiveTo ?? null,
          },
        ],
      )
      const body = {
        assignment: {
          ...assignmentResult.rows[0],
          planName: target.planName,
          planVersion: target.version,
          planVersionId: target.id,
        },
        notificationStatus: 'not_configured',
      }
      await completeIdempotent(client, request, action, idempotency.key, 200, body)
      await client.query('COMMIT')
      sendResult(response, 200, body)
    } catch (error) {
      await client.query('ROLLBACK')
      if (parseError(error, response)) return
      if (error.code === '23505') {
        response.status(409).json({ error: 'A conflicting active or scheduled plan assignment exists.' })
        return
      }
      next(error)
    } finally {
      client.release()
    }
  },
)

export default router
