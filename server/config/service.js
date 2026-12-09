import { randomUUID } from 'node:crypto'
import { pool } from '../db/pool.js'
import { writeSecurityEvent } from '../security/events.js'

export const CONFIG_ENVIRONMENTS = ['development', 'staging', 'production']
export const CONFIG_GROUP_LABELS = {
  product_defaults: 'Product and experience defaults',
  technical_caps: 'Platform-wide technical caps',
  delegated: 'Delegated ownership',
  secrets: 'Secret references',
}
export const CONFIG_PRECEDENCE = [
  'Mandatory security and privacy safeguards',
  'Global hard platform limits and emergency kill switches',
  'Organization plan entitlements and resource limits',
  'Organization-level preferences where an override is allowed',
  'User role and project permissions',
]
export const CONFIG_PROPAGATION_TARGET_SECONDS = 60
export const CONFIG_STEP_UP_MINUTES = 10

const SECRET_PROVIDERS = new Set([
  'environment',
  'vault',
  'aws_secrets_manager',
  'azure_key_vault',
  'gcp_secret_manager',
])
const HARD_LIMITS = {
  'limits.max_upload_mb': 500,
  'limits.max_import_rows': 1000000,
  'limits.max_request_timeout_seconds': 300,
}
const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const secretIdPattern = /^[\w:./-]{3,200}$/
const environmentSet = new Set(CONFIG_ENVIRONMENTS)

export class ConfigError extends Error {
  constructor(message, status = 400, code = null) {
    super(message)
    this.name = 'ConfigError'
    this.status = status
    this.code = code
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  }
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function jsonParam(value) {
  return value === undefined || value === null ? null : JSON.stringify(value)
}

function deepEqual(left, right) {
  return canonicalJson(left) === canonicalJson(right)
}

function parseDate(value, label) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string') throw new ConfigError(`${label} must be an ISO date string.`)
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new ConfigError(`${label} is invalid.`)
  return date
}

function requireObject(value, message) {
  if (!isPlainObject(value)) throw new ConfigError(message)
  return value
}

function rejectUnknownFields(value, allowed, label) {
  const unknown = Object.keys(value).filter((key) => !allowed.has(key))
  if (unknown.length) {
    throw new ConfigError(`${label} contains an unsupported field: ${unknown[0]}.`)
  }
}

function validateJsonSchema(schema, value, path = 'value') {
  if (!isPlainObject(schema)) throw new ConfigError('Configuration schema is invalid.')
  if (Array.isArray(schema.enum)) {
    if (!schema.enum.some((item) => deepEqual(item, value))) {
      throw new ConfigError(`${path} is not an allowed value.`)
    }
  }
  const type = schema.type
  if (type === 'array') {
    if (!Array.isArray(value)) throw new ConfigError(`${path} must be an array.`)
    if (Number.isInteger(schema.minItems) && value.length < schema.minItems) {
      throw new ConfigError(`${path} must contain at least ${schema.minItems} item(s).`)
    }
    if (Number.isInteger(schema.maxItems) && value.length > schema.maxItems) {
      throw new ConfigError(`${path} must contain at most ${schema.maxItems} item(s).`)
    }
    if (schema.uniqueItems && new Set(value.map((item) => canonicalJson(item))).size !== value.length) {
      throw new ConfigError(`${path} must not contain duplicate values.`)
    }
    if (schema.items) {
      value.forEach((item, index) => validateJsonSchema(schema.items, item, `${path}[${index}]`))
    }
    return
  }
  if (type === 'object') {
    if (!isPlainObject(value)) throw new ConfigError(`${path} must be an object.`)
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!(key in value)) throw new ConfigError(`${path}.${key} is required.`)
      }
    }
    if (schema.properties) {
      for (const [key, childSchema] of Object.entries(schema.properties)) {
        if (key in value) validateJsonSchema(childSchema, value[key], `${path}.${key}`)
      }
    }
    if (schema.additionalProperties === false) {
      const allowed = new Set(Object.keys(schema.properties ?? {}))
      const extra = Object.keys(value).find((key) => !allowed.has(key))
      if (extra) throw new ConfigError(`${path}.${extra} is not allowed.`)
    }
    return
  }
  if (type === 'boolean') {
    if (typeof value !== 'boolean') throw new ConfigError(`${path} must be true or false.`)
    return
  }
  if (type === 'integer') {
    if (!Number.isInteger(value)) throw new ConfigError(`${path} must be a whole number.`)
  } else if (type === 'number' || type === 'decimal') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new ConfigError(`${path} must be a number.`)
    }
  } else if (type === 'string') {
    if (typeof value !== 'string') throw new ConfigError(`${path} must be text.`)
  } else if (type) {
    throw new ConfigError('Configuration schema uses an unsupported type.')
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      throw new ConfigError(`${path} must be at least ${schema.minimum}.`)
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      throw new ConfigError(`${path} must be at most ${schema.maximum}.`)
    }
  }
  if (typeof value === 'string') {
    if (Number.isInteger(schema.minLength) && value.length < schema.minLength) {
      throw new ConfigError(`${path} must be at least ${schema.minLength} characters.`)
    }
    if (Number.isInteger(schema.maxLength) && value.length > schema.maxLength) {
      throw new ConfigError(`${path} must be at most ${schema.maxLength} characters.`)
    }
    if (typeof schema.pattern === 'string') {
      let expression
      try {
        expression = new RegExp(schema.pattern)
      } catch {
        throw new ConfigError('Configuration validation pattern is invalid.')
      }
      if (!expression.test(value)) throw new ConfigError(`${path} has an invalid format.`)
    }
  }
}

export function validateConfigValue(definition, rawValue) {
  if (!definition) throw new ConfigError('Configuration setting was not found.', 404)
  const schema = isPlainObject(definition.validationSchema)
    ? definition.validationSchema
    : {}
  let value = rawValue

  if (definition.type === 'string') {
    if (typeof value !== 'string') throw new ConfigError('Value must be text.')
    value = value.trim()
    validateJsonSchema({ ...schema, type: 'string' }, value)
  } else if (definition.type === 'integer') {
    if (!Number.isInteger(value)) throw new ConfigError('Value must be a whole number.')
    validateJsonSchema({ ...schema, type: 'integer' }, value)
  } else if (definition.type === 'decimal') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new ConfigError('Value must be a number.')
    }
    validateJsonSchema({ ...schema, type: 'number' }, value)
  } else if (definition.type === 'boolean') {
    if (typeof value !== 'boolean') throw new ConfigError('Value must be true or false.')
  } else if (definition.type === 'enum') {
    if (typeof value !== 'string' || !Array.isArray(schema.enum) || !schema.enum.includes(value)) {
      throw new ConfigError('Value is not an allowed option.')
    }
  } else if (definition.type === 'json') {
    validateJsonSchema(schema, value)
  } else if (definition.type === 'secret_reference') {
    const reference = requireObject(value, 'Secret value must be a managed reference.')
    rejectUnknownFields(reference, new Set(['secretId', 'provider']), 'Secret reference')
    if (typeof reference.secretId !== 'string' || !secretIdPattern.test(reference.secretId)) {
      throw new ConfigError('Secret identifier is invalid.')
    }
    if (typeof reference.provider !== 'string' || !SECRET_PROVIDERS.has(reference.provider)) {
      throw new ConfigError('Secret provider is not supported.')
    }
    value = { secretId: reference.secretId, provider: reference.provider }
  } else {
    throw new ConfigError('Configuration type is not supported.')
  }

  return value
}

function redactValue(definition, value) {
  if (definition.type !== 'secret_reference') return value
  if (!isPlainObject(value)) return { redacted: true }
  return {
    secretId: typeof value.secretId === 'string' ? value.secretId : null,
    provider: typeof value.provider === 'string' ? value.provider : null,
    redacted: true,
  }
}

function mapDefinition(row) {
  const effectiveValue = row.effectiveJson ?? row.defaultJson
  return {
    key: row.key,
    name: row.name,
    description: row.description,
    ownerModule: row.ownerModule,
    groupKey: row.groupKey,
    groupLabel: CONFIG_GROUP_LABELS[row.groupKey] ?? row.groupKey,
    type: row.type,
    scope: row.scope,
    defaultValue: redactValue(row, row.defaultJson),
    validationSchema: row.validationSchema,
    sensitivity: row.sensitivity,
    riskLevel: row.riskLevel,
    editable: row.editable,
    editableInProduction: row.editableInProduction,
    delegateRoute: row.delegateRoute,
    precedence: row.precedence,
    displayOrder: row.displayOrder,
    effectiveValue: redactValue(row, effectiveValue),
    effectiveVersion: row.effectiveVersion ?? 0,
    effectiveVersionId: row.effectiveVersionId ?? null,
    effectiveFrom: row.effectiveFrom ?? null,
    source: row.effectiveVersionId ? 'version' : 'default',
    openChangeCount: row.openChangeCount ?? 0,
  }
}

async function loadEffectiveMap(client = pool, environment = 'production') {
  const { rows } = await client.query(
    `SELECT d.key, d.type, d.default_json AS "defaultJson",
        d.validation_schema AS "validationSchema",
        v.value_json AS "activeValue"
     FROM config_definitions d
     LEFT JOIN config_versions v
       ON v.definition_key = d.key
      AND v.environment = $1
      AND v.status = 'active'`,
    [environment],
  )
  const map = new Map()
  for (const row of rows) {
    map.set(row.key, {
      definition: row,
      value: row.activeValue ?? row.defaultJson,
      source: row.activeValue === null ? 'default' : 'version',
    })
  }
  return map
}

function dependencyWarnings(key, value, effective) {
  const warnings = []
  const valueFor = (settingKey) => {
    if (settingKey === key) return value
    return effective.get(settingKey)?.value
  }
  const defaultLanguage = valueFor('product.default_language')
  const enabledLanguages = valueFor('product.enabled_languages')
  if (
    key === 'product.default_language' &&
    Array.isArray(enabledLanguages) &&
    !enabledLanguages.includes(value)
  ) {
    warnings.push('The default language is not in the enabled language list and will not be offered.')
  }
  if (
    key === 'product.enabled_languages' &&
    typeof defaultLanguage === 'string' &&
    !value.includes(defaultLanguage)
  ) {
    warnings.push('The current default language is being removed from the enabled language list.')
  }
  if (key === 'product.default_timezone') {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: value })
    } catch {
      throw new ConfigError('Default time zone must be a valid IANA time zone.')
    }
  }
  if (key in HARD_LIMITS && value > HARD_LIMITS[key]) {
    throw new ConfigError(`Value cannot exceed the platform hard limit of ${HARD_LIMITS[key]}.`)
  }
  if (key === 'limits.allowed_import_file_types' && value.length === 0) {
    throw new ConfigError('At least one import file type must remain enabled.')
  }
  return warnings
}

async function auditConfig(client, {
  actor,
  action,
  definitionKey = null,
  featureKey = null,
  environment = null,
  before = null,
  after = null,
  reason = null,
  requestId,
  changeRequestId = null,
  severity = 'medium',
}) {
  await client.query(
    `INSERT INTO config_audit_events
      (actor_platform_user_id, action, definition_key, feature_key, environment,
       before_json, after_json, reason, request_id, change_request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      actor?.platformUserId ?? null,
      action,
      definitionKey,
      featureKey,
      environment,
      jsonParam(before),
      jsonParam(after),
      reason,
      requestId,
      changeRequestId,
    ],
  )
  await writeSecurityEvent({
    client,
    eventType: `platform_config.${action}`,
    severity,
    outcome: 'success',
    actorPlatformUserId: actor?.platformUserId ?? null,
    targetType: definitionKey ? 'config_setting' : 'feature_flag',
    targetId: definitionKey ?? featureKey,
    reasonCode: 'configuration_change',
    requestId,
    changes: {
      before,
      after,
      environment,
      changeRequestId,
    },
  })
}

function mapChangeRequest(row) {
  const definition = row.definitionType
    ? { type: row.definitionType }
    : null
  const proposedValue = definition?.type === 'secret_reference'
    ? redactValue(definition, row.proposedValue)
    : row.proposedValue
  const activatedAt = row.activatedAt ?? null
  let propagation = { state: 'not_applicable', targetSeconds: CONFIG_PROPAGATION_TARGET_SECONDS }
  if (row.status === 'scheduled') {
    propagation = { state: 'scheduled', targetSeconds: CONFIG_PROPAGATION_TARGET_SECONDS }
  } else if (row.status === 'active' && activatedAt) {
    const elapsed = Date.now() - new Date(activatedAt).getTime()
    propagation = {
      state: elapsed < CONFIG_PROPAGATION_TARGET_SECONDS * 1000
        ? 'propagating'
        : 'propagated',
      targetSeconds: CONFIG_PROPAGATION_TARGET_SECONDS,
      activatedAt,
    }
  }
  return {
    id: row.id,
    kind: row.kind,
    definitionKey: row.definitionKey,
    featureKey: row.featureKey,
    definitionName: row.definitionName ?? null,
    featureName: row.featureName ?? null,
    environment: row.environment,
    proposedValue,
    reason: row.reason,
    impactSummary: row.impactSummary ?? {},
    status: row.status,
    riskLevel: row.riskLevel,
    requiresApproval: row.requiresApproval,
    requesterPlatformUserId: row.requesterPlatformUserId,
    requesterEmail: row.requesterEmail,
    requesterName: row.requesterName,
    scheduledAt: row.scheduledAt,
    rollbackVersionId: row.rollbackVersionId,
    resultingVersionId: row.resultingVersionId,
    rejectionReason: row.rejectionReason,
    validatedAt: row.validatedAt,
    approvedAt: row.approvedAt,
    activatedAt,
    rejectedAt: row.rejectedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    approvals: row.approvals ?? [],
    propagation,
  }
}

async function loadChangeRequestRows(client, where, values, extra = '') {
  const { rows } = await client.query(
    `SELECT c.id::TEXT AS id, c.kind,
        c.definition_key AS "definitionKey", c.feature_key AS "featureKey",
        c.environment, c.proposed_value AS "proposedValue", c.reason,
        c.impact_summary AS "impactSummary", c.status, c.risk_level AS "riskLevel",
        c.requires_approval AS "requiresApproval",
        c.requester_platform_user_id::TEXT AS "requesterPlatformUserId",
        pu.work_email AS "requesterEmail", pu.display_name AS "requesterName",
        c.scheduled_at AS "scheduledAt",
        c.rollback_version_id::TEXT AS "rollbackVersionId",
        c.resulting_version_id::TEXT AS "resultingVersionId",
        c.rejection_reason AS "rejectionReason",
        c.validated_at AS "validatedAt", c.approved_at AS "approvedAt",
        c.activated_at AS "activatedAt", c.rejected_at AS "rejectedAt",
        c.created_at AS "createdAt", c.updated_at AS "updatedAt",
        d.name AS "definitionName", d.type AS "definitionType",
        f.name AS "featureName",
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', a.id::TEXT,
            'approverPlatformUserId', a.approver_platform_user_id::TEXT,
            'approverEmail', apu.work_email,
            'decision', a.decision,
            'reason', a.reason,
            'decidedAt', a.decided_at
          ) ORDER BY a.decided_at)
          FROM config_approvals a
          JOIN platform_users apu ON apu.id = a.approver_platform_user_id
          WHERE a.change_request_id = c.id
        ), '[]'::JSONB) AS approvals
     FROM config_change_requests c
     JOIN platform_users pu ON pu.id = c.requester_platform_user_id
     LEFT JOIN config_definitions d ON d.key = c.definition_key
     LEFT JOIN feature_flags f ON f.key = c.feature_key
     WHERE ${where}
     ${extra}`,
    values,
  )
  return rows.map(mapChangeRequest)
}

export async function loadChangeRequest(id) {
  const rows = await loadChangeRequestRows(pool, 'c.id = $1', [id], 'LIMIT 1')
  if (!rows[0]) throw new ConfigError('Configuration change request was not found.', 404)
  return rows[0]
}

export async function loadChangeRequests(filters = {}) {
  const page = Number.isInteger(filters.page) && filters.page > 0 ? filters.page : 1
  const pageSize =
    Number.isInteger(filters.pageSize) && filters.pageSize > 0
      ? Math.min(filters.pageSize, 100)
      : 25
  const conditions = []
  const values = []
  const add = (value) => {
    values.push(value)
    return `$${values.length}`
  }
  if (filters.status) conditions.push(`c.status = ${add(filters.status)}`)
  if (filters.environment) conditions.push(`c.environment = ${add(filters.environment)}`)
  if (filters.featureOnly) {
    conditions.push(`c.kind IN ('feature_rollout', 'kill_switch')`)
  }
  if (filters.featureOwnerPlatformUserId) {
    conditions.push(
      `c.feature_key IN (
        SELECT key FROM feature_flags WHERE owner_platform_user_id = ${add(filters.featureOwnerPlatformUserId)}
      )`,
    )
  }
  if (filters.kind) conditions.push(`c.kind = ${add(filters.kind)}`)
  if (filters.definitionKey) {
    conditions.push(`c.definition_key = ${add(filters.definitionKey)}`)
  }
  if (filters.featureKey) conditions.push(`c.feature_key = ${add(filters.featureKey)}`)
  if (filters.q) {
    const term = `%${filters.q}%`
    conditions.push(`(c.reason ILIKE ${add(term)}
      OR c.definition_key ILIKE ${add(term)}
      OR c.feature_key ILIKE ${add(term)}
      OR pu.work_email ILIKE ${add(term)})`)
  }
  const where = conditions.length ? conditions.join(' AND ') : 'TRUE'
  const countResult = await pool.query(
    `SELECT COUNT(*)::INT AS total
     FROM config_change_requests c
     JOIN platform_users pu ON pu.id = c.requester_platform_user_id
     WHERE ${where}`,
    values,
  )
  const total = countResult.rows[0].total
  const rows = await loadChangeRequestRows(
    pool,
    where,
    [...values, pageSize, (page - 1) * pageSize],
    `ORDER BY c.created_at DESC
     LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
  )
  return {
    requests: rows,
    pagination: { page, pageSize, total, pageCount: Math.ceil(total / pageSize) },
  }
}

export async function loadCatalogue(environment = 'production') {
  if (!environmentSet.has(environment)) throw new ConfigError('Environment is invalid.')
  try {
    await applyDueConfigChanges()
  } catch (error) {
    console.error('Configuration propagation failed during catalogue read:', error)
  }
  const { rows } = await pool.query(
    `SELECT d.key, d.name, d.description, d.owner_module AS "ownerModule",
        d.group_key AS "groupKey", d.type, d.scope,
        d.default_json AS "defaultJson",
        d.validation_schema AS "validationSchema",
        d.sensitivity, d.risk_level AS "riskLevel", d.editable,
        d.editable_in_production AS "editableInProduction",
        d.delegate_route AS "delegateRoute", d.precedence,
        d.display_order AS "displayOrder",
        v.value_json AS "effectiveJson", v.version AS "effectiveVersion",
        v.id::TEXT AS "effectiveVersionId", v.effective_from AS "effectiveFrom",
        (SELECT COUNT(*)::INT FROM config_change_requests c
          WHERE c.definition_key = d.key
            AND c.status IN ('draft', 'validated', 'pending_approval', 'scheduled')
        ) AS "openChangeCount"
     FROM config_definitions d
     LEFT JOIN config_versions v
       ON v.definition_key = d.key
      AND v.environment = $1
      AND v.status = 'active'
     ORDER BY d.group_key, d.display_order, d.key`,
    [environment],
  )
  const definitions = rows.map(mapDefinition)
  const groups = Object.entries(CONFIG_GROUP_LABELS).map(([key, label]) => ({
    key,
    label,
    count: definitions.filter((definition) => definition.groupKey === key).length,
  }))
  const [requestCounts, flagCounts] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'pending_approval')::INT AS "pendingApproval",
         COUNT(*) FILTER (WHERE status = 'scheduled')::INT AS scheduled,
         COUNT(*) FILTER (WHERE status = 'validated')::INT AS validated,
         COUNT(*) FILTER (WHERE status = 'active')::INT AS active
       FROM config_change_requests`,
    ),
    pool.query(
      `SELECT COUNT(*)::INT AS total,
         COUNT(*) FILTER (WHERE protected)::INT AS protected,
         COUNT(*) FILTER (WHERE kill_switch_active)::INT AS "killSwitchActive"
       FROM feature_flags WHERE status <> 'archived'`,
    ),
  ])
  return {
    environment,
    environments: CONFIG_ENVIRONMENTS,
    groups,
    definitions,
    precedence: CONFIG_PRECEDENCE,
    summary: {
      definitions: definitions.length,
      editable: definitions.filter((definition) => definition.editable).length,
      delegated: definitions.filter((definition) => !definition.editable).length,
      secretReferences: definitions.filter(
        (definition) => definition.type === 'secret_reference',
      ).length,
      pendingApproval: requestCounts.rows[0].pendingApproval,
      scheduled: requestCounts.rows[0].scheduled,
      validated: requestCounts.rows[0].validated,
      activeChanges: requestCounts.rows[0].active,
      featureFlags: flagCounts.rows[0].total,
      protectedFlags: flagCounts.rows[0].protected,
      killSwitches: flagCounts.rows[0].killSwitchActive,
    },
    propagationTargetSeconds: CONFIG_PROPAGATION_TARGET_SECONDS,
  }
}

export async function loadDefinition(key) {
  await applyDueConfigChanges()
  const { rows } = await pool.query(
    `SELECT d.key, d.name, d.description, d.owner_module AS "ownerModule",
        d.group_key AS "groupKey", d.type, d.scope,
        d.default_json AS "defaultJson",
        d.validation_schema AS "validationSchema",
        d.sensitivity, d.risk_level AS "riskLevel", d.editable,
        d.editable_in_production AS "editableInProduction",
        d.delegate_route AS "delegateRoute", d.precedence,
        d.display_order AS "displayOrder"
     FROM config_definitions d WHERE d.key = $1`,
    [key],
  )
  const row = rows[0]
  if (!row) throw new ConfigError('Configuration setting was not found.', 404)
  const definition = mapDefinition(row)
  const [effectiveResult, versionResult, changeResult, auditResult] = await Promise.all([
    pool.query(
      `SELECT environment, value_json AS value, version, id::TEXT AS "versionId",
          effective_from AS "effectiveFrom"
       FROM config_versions
       WHERE definition_key = $1 AND status = 'active'`,
      [key],
    ),
    pool.query(
      `SELECT id::TEXT AS id, environment, value_json AS value, version, status,
          effective_from AS "effectiveFrom", effective_to AS "effectiveTo",
          change_request_id::TEXT AS "changeRequestId",
          created_by_platform_user_id::TEXT AS "createdByPlatformUserId",
          created_at AS "createdAt"
       FROM config_versions
       WHERE definition_key = $1
       ORDER BY created_at DESC, version DESC
       LIMIT 100`,
      [key],
    ),
    loadChangeRequestRows(pool, 'c.definition_key = $1', [key], 'ORDER BY c.created_at DESC LIMIT 50'),
    pool.query(
      `SELECT e.id::TEXT AS id, e.action, e.environment, e.before_json AS before,
          e.after_json AS after, e.reason, e.change_request_id::TEXT AS "changeRequestId",
          e.occurred_at AS "occurredAt", pu.work_email AS "actorEmail"
       FROM config_audit_events e
       LEFT JOIN platform_users pu ON pu.id = e.actor_platform_user_id
       WHERE e.definition_key = $1
       ORDER BY e.occurred_at DESC
       LIMIT 100`,
      [key],
    ),
  ])
  const effectiveMap = new Map(
    effectiveResult.rows.map((entry) => [entry.environment, entry]),
  )
  const environments = CONFIG_ENVIRONMENTS.map((environment) => {
    const active = effectiveMap.get(environment)
    return {
      environment,
      value: redactValue(
        definition,
        active?.value ?? definition.defaultValue,
      ),
      version: active?.version ?? 0,
      versionId: active?.versionId ?? null,
      effectiveFrom: active?.effectiveFrom ?? null,
      source: active ? 'version' : 'default',
    }
  })
  return {
    definition: {
      ...definition,
      effectiveValue: environments.find(
        (entry) => entry.environment === 'production',
      )?.value,
    },
    environments,
    versions: versionResult.rows.map((version) => ({
      ...version,
      value: redactValue(definition, version.value),
    })),
    changeRequests: changeResult,
    audit: auditResult.rows,
    precedence: CONFIG_PRECEDENCE,
  }
}

async function computeImpact({ definitionKey, featureKey, environment, proposedValue }) {
  const [orgCountResult, activeVersionResult] = await Promise.all([
    pool.query(`SELECT COUNT(*)::INT AS count FROM organizations WHERE status = 'active'`),
    definitionKey
      ? pool.query(
        `SELECT id::TEXT AS id, value_json AS value, version
         FROM config_versions
         WHERE definition_key = $1 AND environment = $2 AND status = 'active'
         LIMIT 1`,
        [definitionKey, environment],
      )
      : Promise.resolve({ rows: [] }),
  ])
  const orgCount = orgCountResult.rows[0].count
  let affectedOrganizationCount = orgCount
  let affectedOrganizations = []
  let percentage = null
  if (featureKey && isPlainObject(proposedValue)) {
    percentage = proposedValue.percentage ?? 0
    const allowlist = Array.isArray(proposedValue.organizationAllowlist)
      ? proposedValue.organizationAllowlist
      : []
    if (allowlist.length) {
      const { rows } = await pool.query(
        `SELECT id::TEXT AS id, display_name AS "displayName"
         FROM organizations WHERE id = ANY($1::UUID[])
         ORDER BY display_name LIMIT 50`,
        [allowlist],
      )
      affectedOrganizations = rows
      affectedOrganizationCount = allowlist.length
    } else if (percentage !== null) {
      affectedOrganizationCount = Math.ceil((orgCount * percentage) / 100)
    }
  }
  const prior = activeVersionResult.rows[0]
  const rollbackAvailable = Boolean(
    prior && !deepEqual(prior.value, proposedValue),
  )
  const warnings = []
  if (definitionKey && definitionKey.startsWith('delegated.')) {
    warnings.push('This setting is owned by another module and cannot be edited here.')
  }
  if (featureKey && environment === 'production' && percentage === 100) {
    warnings.push('A full production rollout is a high-risk change and needs a separate approver.')
  }
  if (featureKey && environment === 'production' && percentage > 0 && !proposedValue.expiresAt) {
    warnings.push('Production rollouts must expire automatically.')
  }
  if (definitionKey === 'notifications.email_provider_secret') {
    warnings.push('Only the managed secret reference is stored; the secret value is never returned.')
  }
  return {
    environments: [environment],
    affectedOrganizationCount,
    affectedOrganizations,
    percentage,
    mayAffectActiveUsers: definitionKey !== null || percentage > 0,
    rollbackAvailable,
    warnings,
    generatedAt: new Date().toISOString(),
    summary: featureKey
      ? `${percentage ?? 0}% of active organizations would receive this rollout in ${environment}.`
      : `The change applies to ${environment} and may affect ${affectedOrganizationCount} active organization(s).`,
  }
}

function riskFor({ kind, definition, feature, environment, proposedValue }) {
  if (kind === 'kill_switch') return 'high'
  if (kind === 'feature_rollout') {
    if (feature?.riskLevel === 'critical') return 'critical'
    if (feature?.riskLevel === 'high') return 'high'
    if (
      feature?.key === 'ai_assistant' &&
      (proposedValue?.percentage > 0 ||
        proposedValue?.cohort ||
        proposedValue?.organizationAllowlist?.length > 0)
    ) {
      return 'high'
    }
    if (environment === 'production') {
      return proposedValue?.percentage === 100 ? 'high' : 'medium'
    }
    return 'low'
  }
  return definition?.riskLevel ?? 'low'
}

function validateReason(value) {
  const reason = typeof value === 'string' ? value.trim() : ''
  if (reason.length < 10) {
    throw new ConfigError('Provide a change reason of at least 10 characters.')
  }
  if (reason.length > 1000) {
    throw new ConfigError('Change reason must be 1,000 characters or fewer.')
  }
  return reason
}

async function validateRolloutProposal(flag, environment, rawValue, { enforceExpiry = true } = {}) {
  if (!flag) throw new ConfigError('Feature flag was not found.', 404)
  if (flag.protected) {
    throw new ConfigError('Protected security safeguards cannot be changed through a feature rollout.', 409)
  }
  if (flag.status === 'archived') {
    throw new ConfigError('Archived feature flags cannot be changed.', 409)
  }
  const value = requireObject(rawValue, 'Rollout details are required.')
  rejectUnknownFields(
    value,
    new Set(['cohort', 'organizationAllowlist', 'percentage', 'startsAt', 'expiresAt']),
    'Rollout',
  )
  const cohort = value.cohort === null || value.cohort === undefined
    ? null
    : String(value.cohort).trim()
  if (cohort !== null && (cohort.length < 1 || cohort.length > 120)) {
    throw new ConfigError('Cohort name must be between 1 and 120 characters.')
  }
  if (cohort) {
    const { rows } = await pool.query(
      'SELECT 1 FROM feature_cohorts WHERE cohort_key = $1',
      [cohort],
    )
    if (!rows.length) {
      throw new ConfigError('Feature cohort does not exist.', 404, 'cohort_not_found')
    }
  }
  const allowlist = value.organizationAllowlist ?? []
  if (!Array.isArray(allowlist) || allowlist.length > 500) {
    throw new ConfigError('Organization allowlist must be a list of up to 500 organizations.')
  }
  const normalizedAllowlist = allowlist.map((id) => {
    if (typeof id !== 'string' || !uuidPattern.test(id)) {
      throw new ConfigError('Organization allowlist contains an invalid identifier.')
    }
    return id
  })
  if (new Set(normalizedAllowlist).size !== normalizedAllowlist.length) {
    throw new ConfigError('Organization allowlist must not contain duplicates.')
  }
  if (normalizedAllowlist.length) {
    const { rows } = await pool.query(
      `SELECT COUNT(*)::INT AS count FROM organizations WHERE id = ANY($1::UUID[])`,
      [normalizedAllowlist],
    )
    if (rows[0].count !== normalizedAllowlist.length) {
      throw new ConfigError('Organization allowlist contains an unknown organization.')
    }
  }
  const percentage = value.percentage ?? 0
  if (!Number.isInteger(percentage) || percentage < 0 || percentage > 100) {
    throw new ConfigError('Rollout percentage must be a whole number between 0 and 100.')
  }
  const startsAt = parseDate(value.startsAt, 'Start time') ?? new Date()
  const expiresAt = parseDate(value.expiresAt, 'Expiry time')
  if (expiresAt && expiresAt <= startsAt) {
    throw new ConfigError('Rollout expiry must be after the start time.')
  }
  if (expiresAt && expiresAt.getTime() > Date.now() + 365 * 24 * 60 * 60 * 1000) {
    throw new ConfigError('Rollout expiry cannot be more than one year away.')
  }
  if (
    enforceExpiry &&
    environment === 'production' &&
    percentage > 0 &&
    !expiresAt
  ) {
    throw new ConfigError('Production rollouts must have an automatic expiry time.')
  }
  const targetingModes = [
    Boolean(cohort),
    normalizedAllowlist.length > 0,
    percentage > 0,
  ].filter(Boolean).length
  if (targetingModes > 1) {
    throw new ConfigError('Target a cohort or an allowlist or a percentage, not all three.')
  }
  return {
    cohort,
    organizationAllowlist: normalizedAllowlist,
    percentage,
    startsAt: startsAt.toISOString(),
    expiresAt: expiresAt ? expiresAt.toISOString() : null,
  }
}

function validateKillSwitchProposal(flag, rawValue) {
  if (!flag) throw new ConfigError('Feature flag was not found.', 404)
  if (flag.protected) {
    throw new ConfigError(
      'This safeguard cannot be disabled through a feature flag or kill switch.',
      409,
    )
  }
  if (flag.status === 'archived') {
    throw new ConfigError('Archived feature flags cannot be changed.', 409)
  }
  const value = requireObject(rawValue, 'Kill switch state is required.')
  rejectUnknownFields(value, new Set(['active']), 'Kill switch')
  if (typeof value.active !== 'boolean') {
    throw new ConfigError('Kill switch state must be true or false.')
  }
  return { active: value.active }
}

export async function createChangeRequest({ actor, input }) {
  const body = requireObject(input, 'Change request details are required.')
  rejectUnknownFields(
    body,
    new Set(['kind', 'key', 'featureKey', 'environment', 'proposedValue', 'reason', 'scheduledAt']),
    'Change request',
  )
  const kind = body.kind === 'kill_switch'
    ? 'kill_switch'
    : body.kind === 'feature_rollout' || body.featureKey
      ? 'feature_rollout'
      : 'setting'
  const environment = typeof body.environment === 'string' ? body.environment : ''
  if (!environmentSet.has(environment)) throw new ConfigError('Environment is invalid.')
  const reason = validateReason(body.reason)
  const scheduledAt = parseDate(body.scheduledAt, 'Scheduled activation time')
  if (scheduledAt && scheduledAt.getTime() > Date.now() + 365 * 24 * 60 * 60 * 1000) {
    throw new ConfigError('Scheduled activation cannot be more than one year away.')
  }

  let definition = null
  let flag = null
  let proposedValue
  if (kind === 'setting') {
    const key = typeof body.key === 'string' ? body.key : ''
    if (!key) throw new ConfigError('Configuration setting key is required.')
    const result = await pool.query(
      `SELECT key, type, scope, risk_level AS "riskLevel", editable,
          editable_in_production AS "editableInProduction",
          validation_schema AS "validationSchema"
       FROM config_definitions WHERE key = $1`,
      [key],
    )
    definition = result.rows[0]
    if (!definition) throw new ConfigError('Configuration setting was not found.', 404)
    if (!definition.editable) {
      throw new ConfigError('This setting is owned by another module and cannot be edited here.', 409)
    }
    if (environment === 'production' && !definition.editableInProduction) {
      throw new ConfigError('This setting cannot be edited in production.', 409)
    }
    proposedValue = validateConfigValue(definition, body.proposedValue)
    const effective = await loadEffectiveMap(pool, environment)
    dependencyWarnings(key, proposedValue, effective)
  } else {
    const key = typeof body.featureKey === 'string' ? body.featureKey : ''
    if (!key) throw new ConfigError('Feature flag key is required.')
    const result = await pool.query(
      `SELECT key, status, protected, owner_platform_user_id::TEXT AS "ownerPlatformUserId",
          risk_level AS "riskLevel"
       FROM feature_flags WHERE key = $1`,
      [key],
    )
    flag = result.rows[0]
    if (
      kind !== 'setting' &&
      actor.permissions?.includes('platform.features.draft') &&
      !actor.permissions.includes('platform.features.manage') &&
      flag?.ownerPlatformUserId !== actor.platformUserId
    ) {
      throw new ConfigError('Feature owners may only draft changes for their own features.', 403)
    }
    proposedValue = kind === 'kill_switch'
      ? validateKillSwitchProposal(flag, body.proposedValue)
      : await validateRolloutProposal(flag, environment, body.proposedValue)
  }

  const riskLevel = riskFor({
    kind,
    definition,
    feature: flag,
    environment,
    proposedValue,
  })
  const requiresApproval = riskLevel === 'high' || riskLevel === 'critical'
  const impactSummary = await computeImpact({
    definitionKey: definition?.key ?? null,
    featureKey: flag?.key ?? null,
    environment,
    proposedValue,
  })
  const id = randomUUID()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      `INSERT INTO config_change_requests
        (id, kind, definition_key, feature_key, environment, proposed_value,
         reason, impact_summary, status, risk_level, requires_approval,
         requester_platform_user_id, scheduled_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'draft', $9, $10, $11, $12)`,
      [
        id,
        kind,
        definition?.key ?? null,
        flag?.key ?? null,
        environment,
        jsonParam(proposedValue),
        reason,
        jsonParam(impactSummary),
        riskLevel,
        requiresApproval,
        actor.platformUserId,
        scheduledAt ? scheduledAt.toISOString() : null,
      ],
    )
    await auditConfig(client, {
      actor,
      action: 'change_requested',
      definitionKey: definition?.key ?? null,
      featureKey: flag?.key ?? null,
      environment,
      after: redactValue(definition ?? { type: null }, proposedValue),
      reason,
      requestId: actor.requestId,
      changeRequestId: id,
      severity: 'medium',
    })
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  return loadChangeRequest(id)
}

export async function validateChangeRequest({ actor, id }) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT c.*, d.type AS "definitionType", d.risk_level AS "definitionRisk",
          d.validation_schema AS "validationSchema", d.editable,
          d.editable_in_production AS "editableInProduction",
          f.key AS "flagKey", f.status AS "flagStatus",
          f.protected AS "flagProtected", f.risk_level AS "flagRiskLevel"
       FROM config_change_requests c
       LEFT JOIN config_definitions d ON d.key = c.definition_key
       LEFT JOIN feature_flags f ON f.key = c.feature_key
       WHERE c.id = $1
       FOR UPDATE OF c`,
      [id],
    )
    const request = rows[0]
    if (!request) throw new ConfigError('Configuration change request was not found.', 404)
    if (request.status === 'validated' || request.status === 'pending_approval') {
      await client.query('COMMIT')
      return loadChangeRequest(id)
    }
    if (request.status !== 'draft') {
      throw new ConfigError('Only draft change requests can be validated.', 409)
    }
    let definition = null
    let flag = null
    let proposedValue
    if (request.kind === 'setting') {
      definition = {
        key: request.definition_key,
        type: request.definitionType,
        validationSchema: request.validationSchema,
        riskLevel: request.definitionRisk,
        editable: request.editable,
        editableInProduction: request.editableInProduction,
      }
      if (!definition.editable) {
        throw new ConfigError('This setting is owned by another module.', 409)
      }
      if (request.environment === 'production' && !definition.editableInProduction) {
        throw new ConfigError('This setting cannot be edited in production.', 409)
      }
      proposedValue = validateConfigValue(definition, request.proposed_value)
      const effective = await loadEffectiveMap(client, request.environment)
      dependencyWarnings(definition.key, proposedValue, effective)
    } else {
      flag = {
        key: request.flagKey,
        status: request.flagStatus,
        protected: request.flagProtected,
        riskLevel: request.flagRiskLevel,
      }
      proposedValue = request.kind === 'kill_switch'
        ? validateKillSwitchProposal(flag, request.proposed_value)
        : await validateRolloutProposal(
          flag,
          request.environment,
          request.proposed_value,
        )
    }
    const riskLevel = riskFor({
      kind: request.kind,
      definition,
      feature: flag,
      environment: request.environment,
      proposedValue,
    })
    const requiresApproval = riskLevel === 'high' || riskLevel === 'critical'
    const impactSummary = await computeImpact({
      definitionKey: request.definition_key,
      featureKey: request.feature_key,
      environment: request.environment,
      proposedValue,
    })
    const nextStatus = requiresApproval ? 'pending_approval' : 'validated'
    await client.query(
      `UPDATE config_change_requests
       SET proposed_value = $2, impact_summary = $3, status = $4,
           risk_level = $5, requires_approval = $6, validated_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [
        id,
        jsonParam(proposedValue),
        jsonParam(impactSummary),
        nextStatus,
        riskLevel,
        requiresApproval,
      ],
    )
    await auditConfig(client, {
      actor,
      action: 'change_validated',
      definitionKey: request.definition_key,
      featureKey: request.feature_key,
      environment: request.environment,
      before: request.impact_summary,
      after: impactSummary,
      reason: request.reason,
      requestId: actor.requestId,
      changeRequestId: id,
      severity: requiresApproval ? 'high' : 'medium',
    })
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  return loadChangeRequest(id)
}

async function transactionFor(handler) {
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

export async function approveChangeRequest({ actor, id, reason = null }) {
  await transactionFor(async (client) => {
    const { rows } = await client.query(
      `SELECT id, status, requester_platform_user_id, requires_approval,
          definition_key, feature_key, environment
       FROM config_change_requests WHERE id = $1 FOR UPDATE`,
      [id],
    )
    const request = rows[0]
    if (!request) throw new ConfigError('Configuration change request was not found.', 404)
    if (request.status === 'validated') return
    if (request.status !== 'pending_approval') {
      throw new ConfigError('This change request is not awaiting approval.', 409)
    }
    if (request.requester_platform_user_id === actor.platformUserId) {
      throw new ConfigError('Requesters cannot approve their own high-risk change.', 403)
    }
    await client.query(
      `INSERT INTO config_approvals
        (id, change_request_id, approver_platform_user_id, decision, reason)
       VALUES ($1, $2, $3, 'approved', $4)`,
      [randomUUID(), id, actor.platformUserId, reason],
    )
    await client.query(
      `UPDATE config_change_requests
       SET status = 'validated', approved_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [id],
    )
    await auditConfig(client, {
      actor,
      action: 'change_approved',
      definitionKey: request.definition_key ?? null,
      featureKey: request.feature_key ?? null,
      environment: request.environment ?? null,
      after: { decision: 'approved', reason },
      requestId: actor.requestId,
      changeRequestId: id,
      severity: 'high',
    })
  })
  return loadChangeRequest(id)
}

export async function rejectChangeRequest({ actor, id, reason }) {
  const rejectionReason = validateReason(reason)
  await transactionFor(async (client) => {
    const { rows } = await client.query(
      `SELECT id, status, definition_key, feature_key, environment
       FROM config_change_requests WHERE id = $1 FOR UPDATE`,
      [id],
    )
    const request = rows[0]
    if (!request) throw new ConfigError('Configuration change request was not found.', 404)
    if (['rejected', 'active', 'expired', 'rolled_back'].includes(request.status)) {
      throw new ConfigError('This change request can no longer be rejected.', 409)
    }
    await client.query(
      `UPDATE config_change_requests
       SET status = 'rejected', rejected_at = NOW(), rejection_reason = $2,
           updated_at = NOW()
       WHERE id = $1`,
      [id, rejectionReason],
    )
    await auditConfig(client, {
      actor,
      action: 'change_rejected',
      definitionKey: request.definition_key,
      featureKey: request.feature_key,
      environment: request.environment,
      reason: rejectionReason,
      requestId: actor.requestId,
      changeRequestId: id,
      severity: 'medium',
    })
  })
  return loadChangeRequest(id)
}

async function activateWithinTransaction(client, { request, actor, requestId }) {
  const now = new Date()
  if (request.kind === 'setting') {
    const { rows: definitionRows } = await client.query(
      `SELECT key, type, risk_level AS "riskLevel", validation_schema AS "validationSchema"
       FROM config_definitions WHERE key = $1`,
      [request.definition_key],
    )
    const definition = definitionRows[0]
    if (!definition) throw new ConfigError('Configuration setting was not found.', 404)
    const proposedValue = validateConfigValue(
      definition,
      request.proposed_value,
    )
    const { rows: priorRows } = await client.query(
      `SELECT id::TEXT AS id, version, value_json AS value
       FROM config_versions
       WHERE definition_key = $1 AND environment = $2 AND status = 'active'
       FOR UPDATE`,
      [request.definition_key, request.environment],
    )
    const prior = priorRows[0]
    if (prior && deepEqual(prior.value, proposedValue)) {
      await client.query(
        `UPDATE config_change_requests
         SET status = 'active', resulting_version_id = $2, activated_at = NOW(),
             updated_at = NOW()
         WHERE id = $1`,
        [request.id, prior.id],
      )
      await auditConfig(client, {
        actor,
        action: 'change_activated',
        definitionKey: request.definition_key,
        environment: request.environment,
        before: redactValue(definition, prior.value),
        after: redactValue(definition, proposedValue),
        reason: request.reason,
        requestId,
        changeRequestId: request.id,
        severity: 'medium',
      })
      return { activated: true, noop: true }
    }
    if (prior) {
      await client.query(
        `UPDATE config_versions
         SET status = 'expired', effective_to = $2
         WHERE id = $1`,
        [prior.id, now.toISOString()],
      )
    }
    const { rows: versionRows } = await client.query(
      `SELECT COALESCE(MAX(version), 0)::INT + 1 AS version
       FROM config_versions
       WHERE definition_key = $1 AND environment = $2`,
      [request.definition_key, request.environment],
    )
    const versionId = randomUUID()
    await client.query(
      `INSERT INTO config_versions
        (id, definition_key, environment, value_json, version, status,
         effective_from, change_request_id, created_by_platform_user_id)
       VALUES ($1, $2, $3, $4, $5, 'active', $6, $7, $8)`,
      [
        versionId,
        request.definition_key,
        request.environment,
        jsonParam(proposedValue),
        versionRows[0].version,
        now.toISOString(),
        request.id,
        actor.platformUserId,
      ],
    )
    await client.query(
      `UPDATE config_change_requests
       SET status = 'active', resulting_version_id = $2, activated_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [request.id, versionId],
    )
    await auditConfig(client, {
      actor,
      action: 'change_activated',
      definitionKey: request.definition_key,
      environment: request.environment,
      before: prior ? redactValue(definition, prior.value) : null,
      after: redactValue(definition, proposedValue),
      reason: request.reason,
      requestId,
      changeRequestId: request.id,
      severity: request.risk_level === 'high' ? 'high' : 'medium',
    })
    return { activated: true, versionId }
  }

  if (request.kind === 'feature_rollout') {
    const { rows: flagRows } = await client.query(
      `SELECT key, status, protected, risk_level AS "riskLevel"
       FROM feature_flags WHERE key = $1`,
      [request.feature_key],
    )
    const flag = flagRows[0]
    const value = await validateRolloutProposal(
      flag,
      request.environment,
      request.proposed_value,
    )
    const { rows: approvalRows } = await client.query(
      `SELECT approver_platform_user_id::TEXT AS "approverPlatformUserId"
       FROM config_approvals
       WHERE change_request_id = $1 AND decision = 'approved'
       LIMIT 1`,
      [request.id],
    )
    if (value.cohort) {
      const { rows: cohortRows } = await client.query(
        'SELECT cohort_key FROM feature_cohorts WHERE cohort_key = $1 FOR UPDATE',
        [value.cohort],
      )
      if (!cohortRows.length) {
        throw new ConfigError('Feature cohort does not exist.', 404, 'cohort_not_found')
      }
    }
    await upsertRollout(client, {
      flag,
      environment: request.environment,
      value,
      actor,
      changeRequestId: request.id,
      approvedByPlatformUserId: approvalRows[0]?.approverPlatformUserId ?? null,
    })
    const rolloutStatus = new Date(value.startsAt) > now ? 'scheduled' : 'active'
    await client.query(
      `UPDATE config_change_requests
       SET status = $2, activated_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [request.id, rolloutStatus],
    )
    await auditConfig(client, {
      actor,
      action: 'feature_rollout_activated',
      featureKey: request.feature_key,
      environment: request.environment,
      after: value,
      reason: request.reason,
      requestId,
      changeRequestId: request.id,
      severity: request.risk_level === 'high' ? 'high' : 'medium',
    })
    return { activated: true, scheduled: rolloutStatus === 'scheduled' }
  }

  const { rows: flagRows } = await client.query(
    `SELECT key, protected FROM feature_flags WHERE key = $1 FOR UPDATE`,
    [request.feature_key],
  )
  const flag = flagRows[0]
  if (!flag) throw new ConfigError('Feature flag was not found.', 404)
  if (flag.protected) {
    throw new ConfigError('Protected security safeguards cannot be disabled.', 409)
  }
  const active = request.proposed_value?.active === true
  await client.query(
    `UPDATE feature_flags
     SET kill_switch_active = $2,
         kill_switch_reason = $3,
         kill_switch_updated_at = NOW(),
         updated_at = NOW()
     WHERE key = $1`,
    [request.feature_key, active, active ? request.reason : null],
  )
  await client.query(
    `UPDATE config_change_requests
     SET status = 'active', activated_at = NOW(), updated_at = NOW()
     WHERE id = $1`,
    [request.id],
  )
  await auditConfig(client, {
    actor,
    action: active ? 'kill_switch_activated' : 'kill_switch_deactivated',
    featureKey: request.feature_key,
    environment: request.environment,
    after: { active, reason: request.reason },
    reason: request.reason,
    requestId,
    changeRequestId: request.id,
    severity: 'high',
  })
  return { activated: true }
}

export async function activateChangeRequest({ actor, id, requestId = null }) {
  const effectiveRequestId = requestId ?? actor.requestId
  const result = await transactionFor(async (client) => {
    const { rows } = await client.query(
      `SELECT c.*, d.type AS "definitionType"
       FROM config_change_requests c
       LEFT JOIN config_definitions d ON d.key = c.definition_key
       WHERE c.id = $1
       FOR UPDATE OF c`,
      [id],
    )
    const request = rows[0]
    if (!request) throw new ConfigError('Configuration change request was not found.', 404)
    if (request.status === 'active' || request.status === 'scheduled') {
      return { alreadyActive: true, scheduled: request.status === 'scheduled' }
    }
    if (request.status !== 'validated') {
      throw new ConfigError('Only validated change requests can be activated.', 409)
    }
    if (request.requires_approval) {
      const { rows: approvalRows } = await client.query(
        `SELECT 1 FROM config_approvals
         WHERE change_request_id = $1 AND decision = 'approved'
         LIMIT 1`,
        [id],
      )
      if (!approvalRows[0]) {
        throw new ConfigError('A separate approver must approve this change before activation.', 409)
      }
    }
    if (request.scheduled_at && new Date(request.scheduled_at) > new Date()) {
      await client.query(
        `UPDATE config_change_requests
         SET status = 'scheduled', updated_at = NOW()
         WHERE id = $1`,
        [id],
      )
      await auditConfig(client, {
        actor,
        action: 'change_scheduled',
        definitionKey: request.definition_key,
        featureKey: request.feature_key,
        environment: request.environment,
        after: { scheduledAt: request.scheduled_at },
        reason: request.reason,
        requestId: effectiveRequestId,
        changeRequestId: id,
        severity: 'medium',
      })
      return { scheduled: true }
    }
    const activation = await activateWithinTransaction(client, {
      request,
      actor,
      requestId: effectiveRequestId,
    })
    return {
      activated: activation.activated,
      scheduled: Boolean(activation.scheduled),
    }
  })
  return { request: await loadChangeRequest(id), ...result }
}

export async function rollbackSetting({
  actor,
  key,
  environment,
  toVersionId,
  reason,
}) {
  const changeReason = validateReason(reason)
  if (!environmentSet.has(environment)) throw new ConfigError('Environment is invalid.')
  const target = await pool.query(
    `SELECT v.id::TEXT AS id, v.value_json AS value, v.version,
        d.type, d.risk_level AS "riskLevel"
     FROM config_versions v
     JOIN config_definitions d ON d.key = v.definition_key
     WHERE v.id = $1 AND v.definition_key = $2 AND v.environment = $3
       AND v.status <> 'active'
     LIMIT 1`,
    [toVersionId, key, environment],
  )
  const version = target.rows[0]
  if (!version) {
    throw new ConfigError('The rollback target version was not found for this setting.', 404)
  }
  const created = await createChangeRequest({
    actor,
    input: {
      kind: 'setting',
      key,
      environment,
      proposedValue: version.value,
      reason: changeReason,
    },
  })
  const validated = await validateChangeRequest({ actor, id: created.id })
  if (validated.status === 'validated') {
    const activated = await activateChangeRequest({ actor, id: created.id })
    return { request: activated.request, activated: true, rollbackVersion: version.version }
  }
  await pool.query(
    `UPDATE config_change_requests
     SET rollback_version_id = $2, updated_at = NOW()
     WHERE id = $1`,
    [created.id, version.id],
  )
  return {
    request: await loadChangeRequest(created.id),
    activated: false,
    rollbackVersion: version.version,
    approvalRequired: true,
  }
}

async function upsertRollout(client, {
  flag,
  environment,
  value,
  actor,
  changeRequestId = null,
  approvedByPlatformUserId = null,
}) {
  const startsAt = new Date(value.startsAt)
  const status = startsAt > new Date() ? 'scheduled' : 'active'
  const { rows } = await client.query(
    `SELECT id::TEXT AS id FROM feature_rollouts
     WHERE flag_key = $1 AND environment = $2
       AND status IN ('scheduled', 'active')
     FOR UPDATE`,
    [flag.key, environment],
  )
  const existing = rows[0]
  const rolloutId = existing?.id ?? randomUUID()
  if (existing) {
    await client.query(
      `UPDATE feature_rollouts
       SET cohort = $2, organization_allowlist = $3::UUID[], percentage = $4,
           starts_at = $5, expires_at = $6, status = $7,
           change_request_id = COALESCE($8, change_request_id),
           approved_by_platform_user_id = COALESCE($9, approved_by_platform_user_id),
           updated_at = NOW()
       WHERE id = $1`,
      [
        rolloutId,
        value.cohort,
        value.organizationAllowlist,
        value.percentage,
        value.startsAt,
        value.expiresAt,
        status,
        changeRequestId,
        approvedByPlatformUserId,
      ],
    )
  } else {
    await client.query(
      `INSERT INTO feature_rollouts
        (id, flag_key, environment, cohort, organization_allowlist, percentage,
         starts_at, expires_at, status, change_request_id,
         created_by_platform_user_id, approved_by_platform_user_id)
       VALUES ($1, $2, $3, $4, $5::UUID[], $6, $7, $8, $9, $10, $11, $12)`,
      [
        rolloutId,
        flag.key,
        environment,
        value.cohort,
        value.organizationAllowlist,
        value.percentage,
        value.startsAt,
        value.expiresAt,
        status,
        changeRequestId,
        actor.platformUserId,
        approvedByPlatformUserId,
      ],
    )
  }
  return { rolloutId, status }
}

export async function loadFeatureFlags() {
  try {
    await applyDueConfigChanges()
  } catch (error) {
    // Scheduling is best-effort on reads; a propagation fault must not make the
    // feature catalogue unavailable.
    console.error('Configuration propagation failed during feature read:', error)
  }
  const [flagResult, rolloutResult, dependencyResult] = await Promise.all([
    pool.query(
      `SELECT key, name, description, owner_module AS "ownerModule", status,
          protected, kill_switch_active AS "killSwitchActive",
          kill_switch_reason AS "killSwitchReason",
          kill_switch_updated_at AS "killSwitchUpdatedAt",
          linked_reference AS "linkedReference", risk_level AS "riskLevel",
          supported_clients AS "supportedClients",
          required_entitlement AS "requiredEntitlement",
          required_permission AS "requiredPermission",
          default_states AS "defaultStates",
          created_at AS "createdAt", updated_at AS "updatedAt"
       FROM feature_flags
       ORDER BY protected DESC, name`,
    ),
    pool.query(
      `SELECT id::TEXT AS id, flag_key AS "flagKey", environment, cohort,
          organization_allowlist AS "organizationAllowlist", percentage,
          starts_at AS "startsAt", expires_at AS "expiresAt", status,
          change_request_id::TEXT AS "changeRequestId",
          created_by_platform_user_id::TEXT AS "createdByPlatformUserId",
          approved_by_platform_user_id::TEXT AS "approvedByPlatformUserId",
          updated_at AS "updatedAt"
       FROM feature_rollouts
       WHERE status <> 'cancelled'
       ORDER BY flag_key, environment`,
    ),
    pool.query(
      `SELECT feature_key AS "featureKey",
          dependency_key AS "dependencyKey",
          required_entitlement AS "requiredEntitlement",
          required_permission AS "requiredPermission"
       FROM feature_dependencies
       ORDER BY feature_key, dependency_key NULLS LAST`,
    ),
  ])
  const flags = flagResult.rows.map((flag) => ({
    ...flag,
    rollouts: rolloutResult.rows.filter((rollout) => rollout.flagKey === flag.key),
    dependencies: dependencyResult.rows
      .filter((dependency) => dependency.featureKey === flag.key)
      .map((dependency) => ({
        dependencyKey: dependency.dependencyKey,
        requiredEntitlement: dependency.requiredEntitlement,
        requiredPermission: dependency.requiredPermission,
      })),
  }))
  return {
    environments: CONFIG_ENVIRONMENTS,
    flags,
    summary: {
      total: flags.length,
      active: flags.filter((flag) => flag.status === 'active').length,
      protected: flags.filter((flag) => flag.protected).length,
      killSwitches: flags.filter((flag) => flag.killSwitchActive).length,
      rollouts: rolloutResult.rows.filter((rollout) => rollout.status === 'active').length,
    },
    propagationTargetSeconds: CONFIG_PROPAGATION_TARGET_SECONDS,
  }
}

export async function loadFeatureFlag(key) {
  const { flags } = await loadFeatureFlags()
  const flag = flags.find((entry) => entry.key === key)
  if (!flag) throw new ConfigError('Feature flag was not found.', 404)
  return flag
}

export async function updateFeatureRollout({
  actor,
  key,
  input,
  changeRequestId = null,
  requestId = null,
}) {
  const body = requireObject(input, 'Rollout details are required.')
  const environment = typeof body.environment === 'string' ? body.environment : ''
  if (!environmentSet.has(environment)) throw new ConfigError('Environment is invalid.')
  const reason = validateReason(body.reason)
  const { rows: flagRows } = await pool.query(
    `SELECT key, status, protected, risk_level AS "riskLevel"
     FROM feature_flags WHERE key = $1`,
    [key],
  )
  const flag = flagRows[0]
  if (!flag) throw new ConfigError('Feature flag was not found.', 404)
  const value = await validateRolloutProposal(flag, environment, {
    cohort: body.cohort,
    organizationAllowlist: body.organizationAllowlist,
    percentage: body.percentage,
    startsAt: body.startsAt,
    expiresAt: body.expiresAt,
  })
  const riskLevel = riskFor({
    kind: 'feature_rollout',
    feature: flag,
    environment,
    proposedValue: value,
  })
  const requiresApproval = riskLevel === 'high' || riskLevel === 'critical'
  let approvedByPlatformUserId = null
  if (requiresApproval) {
    if (!changeRequestId) {
      throw new ConfigError(
        'This high-risk rollout requires an approved change request from a separate approver.',
        409,
        'approval_required',
      )
    }
    const changeRequest = await loadChangeRequest(changeRequestId)
    if (
      changeRequest.kind !== 'feature_rollout' ||
      changeRequest.featureKey !== key ||
      changeRequest.environment !== environment ||
      !['validated', 'active', 'scheduled'].includes(changeRequest.status) ||
      canonicalJson(changeRequest.proposedValue) !== canonicalJson(value)
    ) {
      throw new ConfigError('The supplied change request does not match this rollout.', 409)
    }
    if (
      changeRequest.requiresApproval &&
      !changeRequest.approvals.some((approval) => approval.decision === 'approved')
    ) {
      throw new ConfigError('The change request is still awaiting approval.', 409)
    }
    approvedByPlatformUserId = changeRequest.approvals.find(
      (approval) => approval.decision === 'approved',
    )?.approverPlatformUserId ?? null
  }
  const result = await transactionFor(async (client) => {
    if (value.cohort) {
      const { rows } = await client.query(
        'SELECT cohort_key FROM feature_cohorts WHERE cohort_key = $1 FOR UPDATE',
        [value.cohort],
      )
      if (!rows.length) {
        throw new ConfigError('Feature cohort does not exist.', 404, 'cohort_not_found')
      }
    }
    const rollout = await upsertRollout(client, {
      flag,
      environment,
      value,
      actor,
      changeRequestId,
      approvedByPlatformUserId,
    })
    if (changeRequestId) {
      await client.query(
        `UPDATE config_change_requests
         SET status = $2, activated_at = COALESCE(activated_at, NOW()), updated_at = NOW()
         WHERE id = $1`,
        [changeRequestId, rollout.status],
      )
    }
    await auditConfig(client, {
      actor,
      action: 'feature_rollout_updated',
      featureKey: key,
      environment,
      after: value,
      reason,
      requestId: requestId ?? actor.requestId,
      changeRequestId,
      severity: requiresApproval ? 'high' : 'medium',
    })
    return rollout
  })
  return { flag: await loadFeatureFlag(key), rollout: result }
}

export async function setKillSwitch({
  actor,
  key,
  active,
  reason,
  changeRequestId = null,
  requestId = null,
}) {
  const changeReason = validateReason(reason)
  if (typeof active !== 'boolean') throw new ConfigError('Kill switch state is required.')
  const { rows: flagRows } = await pool.query(
    `SELECT key, status, protected, kill_switch_active AS "killSwitchActive"
     FROM feature_flags WHERE key = $1`,
    [key],
  )
  const flag = flagRows[0]
  if (!flag) throw new ConfigError('Feature flag was not found.', 404)
  if (flag.protected) {
    throw new ConfigError(
      'This safeguard cannot be disabled through a feature flag or kill switch.',
      409,
    )
  }
  if (active) {
    if (!changeRequestId) {
      throw new ConfigError(
        'Activating a kill switch requires an approved change request.',
        409,
        'approval_required',
      )
    }
    const request = await loadChangeRequest(changeRequestId)
    if (
      request.kind !== 'kill_switch' ||
      request.featureKey !== key ||
      !['validated', 'active'].includes(request.status) ||
      request.proposedValue?.active !== true
    ) {
      throw new ConfigError('The supplied change request does not match this kill switch.', 409)
    }
    if (
      request.requiresApproval &&
      !request.approvals.some((approval) => approval.decision === 'approved')
    ) {
      throw new ConfigError('The kill switch change request is still awaiting approval.', 409)
    }
  }
  await transactionFor(async (client) => {
    await client.query(
      `UPDATE feature_flags
       SET kill_switch_active = $2,
           kill_switch_reason = $3,
           kill_switch_updated_at = NOW(),
           updated_at = NOW()
       WHERE key = $1`,
      [key, active, active ? changeReason : null],
    )
    if (changeRequestId) {
      await client.query(
        `UPDATE config_change_requests
         SET status = 'active', activated_at = COALESCE(activated_at, NOW()),
             updated_at = NOW()
         WHERE id = $1`,
        [changeRequestId],
      )
    }
    await auditConfig(client, {
      actor,
      action: active ? 'kill_switch_activated' : 'kill_switch_deactivated',
      featureKey: key,
      environment: 'production',
      after: { active },
      reason: changeReason,
      requestId: requestId ?? actor.requestId,
      changeRequestId,
      severity: 'high',
    })
  })
  return loadFeatureFlag(key)
}

export async function loadConfigAudit(filters = {}) {
  const page = Number.isInteger(filters.page) && filters.page > 0 ? filters.page : 1
  const pageSize =
    Number.isInteger(filters.pageSize) && filters.pageSize > 0
      ? Math.min(filters.pageSize, 100)
      : 25
  const conditions = []
  const values = []
  const add = (value) => {
    values.push(value)
    return `$${values.length}`
  }
  if (filters.action) conditions.push(`e.action = ${add(filters.action)}`)
  if (filters.environment) {
    conditions.push(`e.environment = ${add(filters.environment)}`)
  }
  if (filters.key) {
    conditions.push(`(e.definition_key = ${add(filters.key)} OR e.feature_key = ${add(filters.key)})`)
  }
  if (filters.q) {
    const term = `%${filters.q}%`
    conditions.push(`(e.action ILIKE ${add(term)}
      OR e.definition_key ILIKE ${add(term)}
      OR e.feature_key ILIKE ${add(term)}
      OR e.reason ILIKE ${add(term)}
      OR pu.work_email ILIKE ${add(term)})`)
  }
  const where = conditions.length ? conditions.join(' AND ') : 'TRUE'
  const countResult = await pool.query(
    `SELECT COUNT(*)::INT AS total
     FROM config_audit_events e
     LEFT JOIN platform_users pu ON pu.id = e.actor_platform_user_id
     WHERE ${where}`,
    values,
  )
  const total = countResult.rows[0].total
  const { rows } = await pool.query(
    `SELECT e.id::TEXT AS id, e.action, e.definition_key AS "definitionKey",
        e.feature_key AS "featureKey", e.environment,
        e.before_json AS before, e.after_json AS after, e.reason,
        e.change_request_id::TEXT AS "changeRequestId",
        e.occurred_at AS "occurredAt",
        pu.work_email AS "actorEmail"
     FROM config_audit_events e
     LEFT JOIN platform_users pu ON pu.id = e.actor_platform_user_id
     WHERE ${where}
     ORDER BY e.occurred_at DESC
     LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, pageSize, (page - 1) * pageSize],
  )
  return {
    events: rows,
    pagination: { page, pageSize, total, pageCount: Math.ceil(total / pageSize) },
  }
}

export async function logSensitiveConfigRead({ actor, definition, requestId }) {
  await auditConfig(pool, {
    actor,
    action: 'sensitive_config_read',
    definitionKey: definition.key,
    environment: null,
    after: { sensitivity: definition.sensitivity, type: definition.type },
    requestId,
    severity: 'medium',
  })
}

export async function applyDueConfigChanges() {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows: dueRequests } = await client.query(
      `SELECT id FROM config_change_requests
       WHERE status = 'scheduled' AND scheduled_at IS NOT NULL
         AND scheduled_at <= NOW()
       ORDER BY scheduled_at
       LIMIT 25
       FOR UPDATE SKIP LOCKED`,
    )
    for (const due of dueRequests) {
      // A failed activation must not abort the surrounding transaction; otherwise
      // every configuration read fails until the scheduled row is repaired.
      await client.query('SAVEPOINT config_due_change')
      const { rows } = await client.query(
        `SELECT * FROM config_change_requests WHERE id = $1`,
        [due.id],
      )
      const request = rows[0]
      try {
        await activateWithinTransaction(client, {
          request,
          actor: { platformUserId: request.requester_platform_user_id },
          requestId: randomUUID(),
        })
        await client.query('RELEASE SAVEPOINT config_due_change')
      } catch (error) {
        const message = String(error.message ?? error).slice(0, 500)
        await client.query('ROLLBACK TO SAVEPOINT config_due_change')
        try {
          await client.query(
            `UPDATE config_change_requests
             SET status = 'rejected', rejected_at = NOW(),
                 rejection_reason = $2, updated_at = NOW()
             WHERE id = $1`,
            [due.id, `Automatic activation failed validation: ${message}`.slice(0, 1000)],
          )
          await auditConfig(client, {
            actor: null,
            action: 'change_activation_failed',
            definitionKey: request.definition_key,
            featureKey: request.feature_key,
            environment: request.environment,
            after: { error: message },
            reason: 'Automatic activation failed; the prior valid version remains in force.',
            requestId: randomUUID(),
            changeRequestId: request.id,
            severity: 'high',
          })
        } catch (recoveryError) {
          // If even the rejection audit fails, roll back its partial work and
          // keep processing the remaining changes.
          console.error('Could not record a failed scheduled configuration change:', recoveryError)
          await client.query('ROLLBACK TO SAVEPOINT config_due_change')
        }
        await client.query('RELEASE SAVEPOINT config_due_change')
      }
    }

    const { rows: starting } = await client.query(
      `UPDATE feature_rollouts
       SET status = 'active', updated_at = NOW()
       WHERE status = 'scheduled' AND starts_at <= NOW()
       RETURNING id::TEXT AS id, flag_key AS "flagKey", environment`,
    )
    for (const rollout of starting) {
      await auditConfig(client, {
        actor: null,
        action: 'feature_rollout_started',
        featureKey: rollout.flagKey,
        environment: rollout.environment,
        after: { rolloutId: rollout.id },
        reason: 'Scheduled feature rollout started automatically.',
        requestId: randomUUID(),
        severity: 'medium',
      })
      await client.query(
        `UPDATE config_change_requests
         SET status = 'active', activated_at = COALESCE(activated_at, NOW()),
             updated_at = NOW()
         WHERE kind = 'feature_rollout' AND feature_key = $1
           AND environment = $2 AND status = 'scheduled'`,
        [rollout.flagKey, rollout.environment],
      )
    }

    const { rows: expired } = await client.query(
      `UPDATE feature_rollouts
       SET status = 'expired', updated_at = NOW()
       WHERE status IN ('scheduled', 'active')
         AND expires_at IS NOT NULL AND expires_at <= NOW()
       RETURNING id::TEXT AS id, flag_key AS "flagKey", environment,
         change_request_id::TEXT AS "changeRequestId"`,
    )
    for (const rollout of expired) {
      await auditConfig(client, {
        actor: null,
        action: 'feature_rollout_expired',
        featureKey: rollout.flagKey,
        environment: rollout.environment,
        after: { rolloutId: rollout.id },
        reason: 'Rollout expired automatically and reverted to the configured default.',
        requestId: randomUUID(),
        changeRequestId: rollout.changeRequestId,
        severity: 'medium',
      })
      if (rollout.changeRequestId) {
        await client.query(
          `UPDATE config_change_requests
           SET status = 'expired', updated_at = NOW()
           WHERE id = $1 AND status IN ('scheduled', 'active')`,
          [rollout.changeRequestId],
        )
      }
    }

    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

export function startConfigPropagationLoop() {
  const timer = setInterval(() => {
    applyDueConfigChanges().catch((error) => {
      console.error('Configuration propagation failed:', error)
    })
  }, CONFIG_PROPAGATION_TARGET_SECONDS * 1000)
  timer.unref?.()
  return () => clearInterval(timer)
}

export async function getEffectiveConfig(key, environment = 'production') {
  if (!environmentSet.has(environment)) throw new ConfigError('Environment is invalid.')
  const { rows } = await pool.query(
    `SELECT d.type, d.default_json AS "defaultJson", v.value_json AS "activeValue",
        v.version, v.effective_from AS "effectiveFrom"
     FROM config_definitions d
     LEFT JOIN config_versions v
       ON v.definition_key = d.key
      AND v.environment = $2
      AND v.status = 'active'
     WHERE d.key = $1`,
    [key, environment],
  )
  const row = rows[0]
  if (!row) throw new ConfigError('Configuration setting was not found.', 404)
  const value = row.activeValue ?? row.defaultJson
  return {
    key,
    environment,
    value: redactValue(row, value),
    version: row.version ?? 0,
    effectiveFrom: row.effectiveFrom ?? null,
    source: row.activeValue === null ? 'default' : 'version',
  }
}
