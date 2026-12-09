import { randomUUID } from 'node:crypto'
import { pool } from '../db/pool.js'

const environments = new Set(['development', 'staging', 'production'])
const clients = new Set(['web', 'api', 'android', 'ios', 'worker'])
const audiences = new Set(['internal', 'customer', 'mobile'])
const riskLevels = new Set(['low', 'medium', 'high', 'critical'])
const featureKeyPattern = /^[a-z][a-z0-9_.-]{2,79}$/
const permissionPattern = /^[a-z][a-z0-9_.:-]{2,120}$/
const entitlementPattern = /^[a-z][a-z0-9_.-]{2,120}$/
const versionPattern = /^\d{1,4}(?:\.\d{1,4}){1,2}(?:[-+][0-9A-Za-z.-]{1,40})?$/
const mobileVersionPattern = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/
const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const environmentsList = ['development', 'staging', 'production']

export class ReleaseError extends Error {
  constructor(message, status = 400, code = null) {
    super(message)
    this.name = 'ReleaseError'
    this.status = status
    this.code = code
  }
}

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ReleaseError(`${label} must be an object.`)
  }
  return value
}

function text(value, label, maxLength, { required = true } = {}) {
  const normalized = typeof value === 'string' ? value.trim() : ''
  if (required && !normalized) throw new ReleaseError(`${label} is required.`)
  if (normalized.length > maxLength) {
    throw new ReleaseError(`${label} must be ${maxLength} characters or fewer.`)
  }
  return normalized
}

function requireReason(value) {
  const reason = text(value, 'Reason', 1000)
  if (reason.length < 10) {
    throw new ReleaseError('Reason must be at least 10 characters.')
  }
  return reason
}

function validateClients(value, label = 'Supported clients') {
  if (!Array.isArray(value) || !value.length || value.length > clients.size) {
    throw new ReleaseError(`${label} must include at least one supported client.`)
  }
  const normalized = [...new Set(value)]
  if (normalized.some((client) => !clients.has(client))) {
    throw new ReleaseError(`${label} contains an unsupported client.`)
  }
  return normalized
}

function validateDefaultStates(value) {
  const states = value === undefined
    ? Object.fromEntries(environmentsList.map((environment) => [environment, false]))
    : object(value, 'Default states')
  if (Object.keys(states).some((key) => !environments.has(key))) {
    throw new ReleaseError('Default states contain an unsupported environment.')
  }
  const result = Object.fromEntries(
    environmentsList.map((environment) => [environment, states[environment] ?? false]),
  )
  if (Object.values(result).some((state) => typeof state !== 'boolean')) {
    throw new ReleaseError('Each default state must be true or false.')
  }
  return result
}

function validateDependencies(value) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 20) {
    throw new ReleaseError('Dependencies must be a list of up to 20 entries.')
  }
  const dependencies = value.map((rawDependency) => {
    const dependency = object(rawDependency, 'Dependency')
    const keys = ['dependencyKey', 'requiredEntitlement', 'requiredPermission']
      .filter((key) => dependency[key] !== undefined && dependency[key] !== null && dependency[key] !== '')
    if (keys.length !== 1) {
      throw new ReleaseError('Each dependency must define exactly one requirement.')
    }
    const key = keys[0]
    const normalized = text(dependency[key], 'Dependency', 120)
    if (
      (key === 'dependencyKey' && !featureKeyPattern.test(normalized)) ||
      (key === 'requiredEntitlement' && !entitlementPattern.test(normalized)) ||
      (key === 'requiredPermission' && !permissionPattern.test(normalized))
    ) {
      throw new ReleaseError('A feature dependency has an invalid identifier.')
    }
    return {
      dependencyKey: key === 'dependencyKey' ? normalized : null,
      requiredEntitlement: key === 'requiredEntitlement' ? normalized : null,
      requiredPermission: key === 'requiredPermission' ? normalized : null,
    }
  })
  const serialized = dependencies.map((dependency) => JSON.stringify(dependency))
  if (new Set(serialized).size !== serialized.length) {
    throw new ReleaseError('Feature dependencies must not contain duplicates.')
  }
  return dependencies
}

async function writeAudit(client, {
  actor,
  action,
  targetType,
  targetId,
  before = null,
  after = null,
  reason = null,
  requestId,
}) {
  await client.query(
    `INSERT INTO release_audit_events
      (actor_platform_user_id, action, target_type, target_id,
       before_json, after_json, reason, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      actor?.platformUserId ?? null,
      action,
      targetType,
      targetId,
      before ? JSON.stringify(before) : null,
      after ? JSON.stringify(after) : null,
      reason,
      requestId,
    ],
  )
}

async function inTransaction(handler) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await handler(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export async function createFeatureDefinition({ actor, input, requestId }) {
  const body = object(input, 'Feature definition')
  const key = text(body.key, 'Feature key', 80)
  if (!featureKeyPattern.test(key)) {
    throw new ReleaseError('Feature key must use lowercase letters, numbers, dots, dashes, or underscores.')
  }
  const name = text(body.name, 'Feature name', 120)
  const description = text(body.description, 'Description', 1000)
  const ownerModule = text(body.ownerModule, 'Owner', 100)
  const linkedReference = text(body.linkedReference, 'Linked reference', 200, { required: false })
  const riskLevel = body.riskLevel ?? 'medium'
  if (!riskLevels.has(riskLevel)) throw new ReleaseError('Risk level is invalid.')
  const supportedClients = validateClients(body.supportedClients)
  const defaultStates = validateDefaultStates(body.defaultStates)
  const requiredEntitlement = text(
    body.requiredEntitlement,
    'Required plan entitlement',
    120,
    { required: false },
  ) || null
  const requiredPermission = text(
    body.requiredPermission,
    'Required permission',
    120,
    { required: false },
  ) || null
  if (requiredEntitlement && !entitlementPattern.test(requiredEntitlement)) {
    throw new ReleaseError('Required plan entitlement has an invalid identifier.')
  }
  if (requiredPermission && !permissionPattern.test(requiredPermission)) {
    throw new ReleaseError('Required permission has an invalid identifier.')
  }
  const dependencies = validateDependencies(body.dependencies)
  for (const dependency of dependencies) {
    if (dependency.dependencyKey === key) {
      throw new ReleaseError('A feature cannot depend on itself.')
    }
  }
  const reason = requireReason(body.reason)

  return inTransaction(async (client) => {
    if (dependencies.some((dependency) => dependency.dependencyKey)) {
      const dependencyKeys = dependencies
        .map((dependency) => dependency.dependencyKey)
        .filter(Boolean)
      const { rows } = await client.query(
        'SELECT key FROM feature_flags WHERE key = ANY($1::TEXT[])',
        [dependencyKeys],
      )
      if (rows.length !== dependencyKeys.length) {
        throw new ReleaseError('A feature dependency does not exist.', 404)
      }
    }
    await client.query(
      `INSERT INTO feature_flags
        (key, name, description, owner_module, owner_platform_user_id, status, protected,
         linked_reference, risk_level, supported_clients,
         required_entitlement, required_permission, default_states)
       VALUES ($1, $2, $3, $4, $5, 'active', FALSE, $6, $7, $8, $9, $10, $11)`,
      [
        key,
        name,
        description,
        ownerModule,
        actor.platformUserId,
        linkedReference || null,
        riskLevel,
        supportedClients,
        requiredEntitlement,
        requiredPermission,
        JSON.stringify(defaultStates),
      ],
    )
    for (const dependency of dependencies) {
      await client.query(
        `INSERT INTO feature_dependencies
          (feature_key, dependency_key, required_entitlement, required_permission)
         VALUES ($1, $2, $3, $4)`,
        [
          key,
          dependency.dependencyKey,
          dependency.requiredEntitlement,
          dependency.requiredPermission,
        ],
      )
    }
    await writeAudit(client, {
      actor,
      action: 'feature_definition_created',
      targetType: 'feature',
      targetId: key,
      after: {
        name,
        ownerModule,
        riskLevel,
        supportedClients,
        requiredEntitlement,
        requiredPermission,
        defaultStates,
        dependencies,
        linkedReference: linkedReference || null,
      },
      reason,
      requestId,
    })
    return { key, name, status: 'active', defaultStates }
  })
}

export async function loadFeatureCohorts() {
  const { rows } = await pool.query(
    `SELECT c.cohort_key AS "cohortKey",
        COUNT(m.organization_id)::INT AS "organizationCount",
        c.created_at AS "createdAt", c.updated_at AS "updatedAt"
     FROM feature_cohorts c
     LEFT JOIN feature_cohort_memberships m ON m.cohort_key = c.cohort_key
     GROUP BY c.cohort_key
     ORDER BY c.cohort_key`,
  )
  return { cohorts: rows }
}

export async function loadFeatureCohort(cohortKey) {
  const key = text(cohortKey, 'Cohort name', 120)
  const { rows } = await pool.query(
    `SELECT organization_id::TEXT AS id
     FROM feature_cohort_memberships
     WHERE cohort_key = $1
     ORDER BY organization_id`,
    [key],
  )
  const cohortResult = await pool.query(
    'SELECT 1 FROM feature_cohorts WHERE cohort_key = $1',
    [key],
  )
  if (!cohortResult.rows.length) throw new ReleaseError('Feature cohort was not found.', 404)
  return { cohortKey: key, organizationIds: rows.map((row) => row.id) }
}

export async function updateFeatureCohort({
  actor,
  cohortKey,
  input,
  requestId,
}) {
  const key = text(cohortKey, 'Cohort name', 120)
  const body = object(input, 'Feature cohort')
  if (!Array.isArray(body.organizationIds) || body.organizationIds.length > 500) {
    throw new ReleaseError('Organization IDs must be a list of up to 500 entries.')
  }
  const organizationIds = body.organizationIds.map((id) => {
    if (typeof id !== 'string' || !uuidPattern.test(id)) {
      throw new ReleaseError('Organization IDs contain an invalid identifier.')
    }
    return id
  })
  if (new Set(organizationIds).size !== organizationIds.length) {
    throw new ReleaseError('Organization IDs must not contain duplicates.')
  }
  const reason = requireReason(body.reason)

  return inTransaction(async (client) => {
    await client.query(
      `INSERT INTO feature_cohorts (cohort_key, created_by_platform_user_id)
       VALUES ($1, $2)
       ON CONFLICT (cohort_key) DO UPDATE SET
         updated_at = NOW()`,
      [key, actor.platformUserId],
    )
    await client.query(
      'SELECT cohort_key FROM feature_cohorts WHERE cohort_key = $1 FOR UPDATE',
      [key],
    )
    if (organizationIds.length) {
      const { rows } = await client.query(
        'SELECT COUNT(*)::INT AS count FROM organizations WHERE id = ANY($1::UUID[])',
        [organizationIds],
      )
      if (rows[0].count !== organizationIds.length) {
        throw new ReleaseError('One or more organizations were not found.')
      }
    }
    const productionRollout = await client.query(
      `SELECT 1 FROM feature_rollouts
       WHERE cohort = $1 AND environment = 'production'
         AND status IN ('active', 'scheduled')
         AND (expires_at IS NULL OR expires_at > NOW())
       LIMIT 1`,
      [key],
    )
    if (productionRollout.rows.length) {
      throw new ReleaseError(
        'Pause production rollouts using this cohort before changing its membership.',
        409,
        'production_rollout_uses_cohort',
      )
    }
    const beforeResult = await client.query(
      'SELECT COUNT(*)::INT AS count FROM feature_cohort_memberships WHERE cohort_key = $1',
      [key],
    )
    await client.query(
      'DELETE FROM feature_cohort_memberships WHERE cohort_key = $1',
      [key],
    )
    if (organizationIds.length) {
      await client.query(
        `INSERT INTO feature_cohort_memberships
          (cohort_key, organization_id, created_by_platform_user_id)
          SELECT $1, org.organization_id, $3
          FROM unnest($2::UUID[]) AS org(organization_id)`,
        [key, organizationIds, actor.platformUserId],
      )
    }
    await client.query(
      'UPDATE feature_cohorts SET updated_at = NOW() WHERE cohort_key = $1',
      [key],
    )
    await writeAudit(client, {
      actor,
      action: 'feature_cohort_membership_updated',
      targetType: 'cohort',
      targetId: key,
      before: { organizationCount: beforeResult.rows[0].count },
      after: { organizationCount: organizationIds.length },
      reason,
      requestId,
    })
    return { cohortKey: key, organizationCount: organizationIds.length }
  })
}

export async function loadReleases() {
  const { rows } = await pool.query(
    `SELECT r.id::TEXT AS id, r.version, r.build_ref AS "buildRef",
        r.client_types AS "clientTypes", r.environment,
        r.deployment_status AS "deploymentStatus", r.deployed_at AS "deployedAt",
        r.rollback_reference AS "rollbackReference",
        r.created_at AS "createdAt", r.updated_at AS "updatedAt",
        pu.display_name AS "ownerName", pu.work_email AS "ownerEmail"
     FROM platform_releases r
     JOIN platform_users pu ON pu.id = r.owner_platform_user_id
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT 100`,
  )
  const noteRows = await pool.query(
    `SELECT DISTINCT ON (n.release_id, n.audience, n.locale)
        n.id::TEXT AS id, n.release_id::TEXT AS "releaseId",
        n.audience, n.locale, n.version, n.content, n.status,
        n.published_at AS "publishedAt"
     FROM release_notes n
     WHERE n.release_id IN (
       SELECT id FROM platform_releases
       ORDER BY created_at DESC, id DESC
       LIMIT 100
     )
     ORDER BY n.release_id, n.audience, n.locale, n.version DESC`,
  )
  return {
    releases: rows.map((release) => ({
      ...release,
      notes: noteRows.rows.filter((note) => note.releaseId === release.id),
    })),
  }
}

export async function createRelease({ actor, input, requestId }) {
  const body = object(input, 'Release')
  const version = text(body.version, 'Release version', 80)
  if (!versionPattern.test(version)) {
    throw new ReleaseError('Release version must use a valid numeric version format.')
  }
  const buildRef = text(body.buildRef, 'Build reference', 200, { required: false }) || null
  const environment = body.environment
  if (!environments.has(environment)) throw new ReleaseError('Environment is invalid.')
  const clientTypes = validateClients(body.clientTypes, 'Target clients')
  const reason = requireReason(body.reason)
  const id = randomUUID()

  return inTransaction(async (client) => {
    await client.query(
      `INSERT INTO platform_releases
        (id, version, build_ref, client_types, environment, owner_platform_user_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, version, buildRef, clientTypes, environment, actor.platformUserId],
    )
    await writeAudit(client, {
      actor,
      action: 'release_metadata_created',
      targetType: 'release',
      targetId: id,
      after: {
        version,
        buildRef,
        clientTypes,
        environment,
        deploymentStatus: 'unknown',
      },
      reason,
      requestId,
    })
    return { id, version, buildRef, clientTypes, environment, deploymentStatus: 'unknown' }
  })
}

export async function saveReleaseNote({ actor, releaseId, input, requestId }) {
  const body = object(input, 'Release notes')
  const audience = body.audience
  if (!audiences.has(audience)) throw new ReleaseError('Release-note audience is invalid.')
  const locale = text(body.locale, 'Locale', 32)
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale)) {
    throw new ReleaseError('Locale must be a valid language tag.')
  }
  const content = text(body.content, 'Release notes', 20000)
  const status = body.status ?? 'draft'
  if (!['draft', 'published'].includes(status)) {
    throw new ReleaseError('Release-note status is invalid.')
  }
  const reason = requireReason(body.reason)
  const id = randomUUID()

  return inTransaction(async (client) => {
    const releaseResult = await client.query(
      'SELECT id FROM platform_releases WHERE id = $1 FOR UPDATE',
      [releaseId],
    )
    if (!releaseResult.rows[0]) throw new ReleaseError('Release was not found.', 404)
    const versionResult = await client.query(
      `SELECT COALESCE(MAX(version), 0)::INT + 1 AS version
       FROM release_notes WHERE release_id = $1 AND audience = $2 AND locale = $3`,
      [releaseId, audience, locale],
    )
    const version = versionResult.rows[0].version
    await client.query(
      `INSERT INTO release_notes
        (id, release_id, audience, locale, version, content, status,
         created_by_platform_user_id, published_by_platform_user_id, published_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
         CASE WHEN $7 = 'published' THEN NOW() ELSE NULL END)`,
      [
        id,
        releaseId,
        audience,
        locale,
        version,
        content,
        status,
        actor.platformUserId,
        status === 'published' ? actor.platformUserId : null,
      ],
    )
    await writeAudit(client, {
      actor,
      action: status === 'published' ? 'release_notes_published' : 'release_notes_drafted',
      targetType: 'release_note',
      targetId: id,
      after: { releaseId, audience, locale, version, status },
      reason,
      requestId,
    })
    return { id, releaseId, audience, locale, version, status }
  })
}

export async function loadMobileCompatibility() {
  const { rows } = await pool.query(
    `SELECT platform, latest_version AS "latestVersion",
        minimum_version AS "minimumVersion", enforcement_mode AS "enforcementMode",
        effective_at AS "effectiveAt", reason,
        updated_by_platform_user_id::TEXT AS "updatedByPlatformUserId",
        approved_by_platform_user_id::TEXT AS "approvedByPlatformUserId",
        updated_at AS "updatedAt"
     FROM mobile_compatibility ORDER BY platform`,
  )
  return { policies: rows, forcedUpdateAvailable: false }
}

function parsedVersion(value) {
  const match = mobileVersionPattern.exec(value)
  return match ? value.split('.').map(Number) : null
}

function compareVersions(left, right) {
  const leftParts = parsedVersion(left)
  const rightParts = parsedVersion(right)
  if (!leftParts || !rightParts) return null
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) {
      return leftParts[index] < rightParts[index] ? -1 : 1
    }
  }
  return 0
}

export async function saveMobileCompatibility({ actor, input, requestId }) {
  const body = object(input, 'Mobile compatibility policy')
  const platform = body.platform
  if (!['android', 'ios'].includes(platform)) {
    throw new ReleaseError('Mobile platform must be Android or iOS.')
  }
  const latestVersion = text(body.latestVersion, 'Latest version', 40)
  const minimumVersion = text(body.minimumVersion, 'Minimum version', 40)
  if (
    !mobileVersionPattern.test(latestVersion) ||
    !mobileVersionPattern.test(minimumVersion)
  ) {
    throw new ReleaseError('Mobile versions must use a valid numeric version format.')
  }
  if (compareVersions(minimumVersion, latestVersion) > 0) {
    throw new ReleaseError('Minimum supported version cannot exceed the latest version.')
  }
  const enforcementMode = body.enforcementMode
  if (!['optional', 'notice'].includes(enforcementMode)) {
    throw new ReleaseError(
      'Forced updates are unavailable until mobile clients can preserve and sync offline submissions.',
      409,
      'forced_update_not_supported',
    )
  }
  const effectiveAt = body.effectiveAt ? new Date(body.effectiveAt) : new Date()
  if (Number.isNaN(effectiveAt.getTime())) {
    throw new ReleaseError('Effective date must be a valid ISO-8601 timestamp.')
  }
  const reason = requireReason(body.reason)

  return inTransaction(async (client) => {
    const beforeResult = await client.query(
      `SELECT latest_version AS "latestVersion",
          minimum_version AS "minimumVersion", enforcement_mode AS "enforcementMode",
          effective_at AS "effectiveAt"
       FROM mobile_compatibility WHERE platform = $1 FOR UPDATE`,
      [platform],
    )
    const before = beforeResult.rows[0] ?? null
    await client.query(
      `INSERT INTO mobile_compatibility
        (platform, latest_version, minimum_version, enforcement_mode,
         effective_at, reason, updated_by_platform_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (platform) DO UPDATE SET
         latest_version = EXCLUDED.latest_version,
         minimum_version = EXCLUDED.minimum_version,
         enforcement_mode = EXCLUDED.enforcement_mode,
         effective_at = EXCLUDED.effective_at,
         reason = EXCLUDED.reason,
         updated_by_platform_user_id = EXCLUDED.updated_by_platform_user_id,
         approved_by_platform_user_id = NULL,
         updated_at = NOW()`,
      [
        platform,
        latestVersion,
        minimumVersion,
        enforcementMode,
        effectiveAt.toISOString(),
        reason,
        actor.platformUserId,
      ],
    )
    await writeAudit(client, {
      actor,
      action: 'mobile_compatibility_updated',
      targetType: 'mobile_compatibility',
      targetId: platform,
      before,
      after: { latestVersion, minimumVersion, enforcementMode, effectiveAt },
      reason,
      requestId,
    })
    return { platform, latestVersion, minimumVersion, enforcementMode, effectiveAt }
  })
}

export async function loadReleaseAudit({ page = 1, pageSize = 25 } = {}) {
  const safePage = Number.isInteger(page) && page > 0 ? page : 1
  const safePageSize = Number.isInteger(pageSize) && pageSize > 0
    ? Math.min(pageSize, 100)
    : 25
  const offset = (safePage - 1) * safePageSize
  const [eventsResult, countResult] = await Promise.all([
    pool.query(
      `SELECT e.id, e.action, e.target_type AS "targetType",
          e.target_id AS "targetId", e.before_json AS "before",
          e.after_json AS "after", e.reason, e.request_id AS "requestId",
          e.occurred_at AS "occurredAt", pu.display_name AS "actorName",
          pu.work_email AS "actorEmail"
       FROM release_audit_events e
       LEFT JOIN platform_users pu ON pu.id = e.actor_platform_user_id
       ORDER BY e.occurred_at DESC, e.id DESC
       LIMIT $1 OFFSET $2`,
      [safePageSize, offset],
    ),
    pool.query('SELECT COUNT(*)::INT AS total FROM release_audit_events'),
  ])
  return {
    events: eventsResult.rows,
    pagination: {
      page: safePage,
      pageSize: safePageSize,
      total: countResult.rows[0].total,
      pageCount: Math.ceil(countResult.rows[0].total / safePageSize),
    },
  }
}
