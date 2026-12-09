import { createHash } from 'node:crypto'
import { pool } from '../db/pool.js'

const environments = new Set(['development', 'staging', 'production'])

function percentageBucket(organizationId, featureKey) {
  const digest = createHash('sha256')
    .update(`${organizationId}:${featureKey}`)
    .digest()
  return digest.readUInt32BE(0) % 100
}

function rolloutIsEffective(rollout, now) {
  if (!rollout || !['active', 'scheduled'].includes(rollout.status)) return false
  const startsAt = new Date(rollout.startsAt).getTime()
  const expiresAt = rollout.expiresAt ? new Date(rollout.expiresAt).getTime() : null
  return (
    Number.isFinite(startsAt) &&
    startsAt <= now &&
    (expiresAt === null || (Number.isFinite(expiresAt) && expiresAt > now))
  )
}

export function evaluateFeatureState({
  feature,
  environment,
  organizationId,
  organizationActive,
  entitlements = {},
  permissions = [],
  policyAllows = true,
  dependencyStates = {},
  cohortMemberships = [],
  now = Date.now(),
}) {
  if (!feature) return { enabled: false, reason: 'unknown_feature' }
  if (feature.protected) return { enabled: true, reason: 'protected_safeguard' }
  if (!environments.has(environment)) {
    return { enabled: false, reason: 'invalid_environment' }
  }
  if (!organizationId || !organizationActive) {
    return { enabled: false, reason: 'organization_inactive' }
  }
  if (feature.status !== 'active') {
    return { enabled: false, reason: 'feature_inactive' }
  }
  if (feature.killSwitchActive) {
    return { enabled: false, reason: 'kill_switch_active' }
  }
  if (feature.requiredEntitlement && entitlements[feature.requiredEntitlement] !== true) {
    return { enabled: false, reason: 'plan_not_entitled' }
  }
  if (
    feature.requiredPermission &&
    !permissions.includes(feature.requiredPermission)
  ) {
    return { enabled: false, reason: 'permission_missing' }
  }
  if (!policyAllows) return { enabled: false, reason: 'policy_disallowed' }
  if (Object.values(dependencyStates).some((enabled) => enabled !== true)) {
    return { enabled: false, reason: 'dependency_disabled' }
  }

  const rollout = feature.rollout
  if (!rolloutIsEffective(rollout, now)) {
    return {
      enabled: feature.defaultStates?.[environment] === true,
      reason:
        feature.defaultStates?.[environment] === true
          ? 'environment_default'
          : 'default_off',
    }
  }

  if (rollout.organizationAllowlist?.length) {
    const enabled = rollout.organizationAllowlist.includes(organizationId)
    return { enabled, reason: enabled ? 'organization_allowlist' : 'outside_target' }
  }
  if (rollout.cohort) {
    const enabled = cohortMemberships.includes(rollout.cohort)
    return { enabled, reason: enabled ? 'organization_cohort' : 'outside_target' }
  }
  const enabled =
    Number.isInteger(rollout.percentage) &&
    rollout.percentage > 0 &&
    percentageBucket(organizationId, feature.key) < rollout.percentage
  return { enabled, reason: enabled ? 'percentage_rollout' : 'outside_target' }
}

export async function evaluateFeatureFlag({
  featureKey,
  environment,
  organizationId,
  permissions = [],
  policyAllows = true,
  visited = new Set(),
}) {
  if (
    typeof organizationId !== 'string' ||
    !/^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(
      organizationId,
    )
  ) {
    return { enabled: false, reason: 'organization_inactive' }
  }
  if (!environments.has(environment)) {
    return { enabled: false, reason: 'invalid_environment' }
  }
  if (visited.has(featureKey)) {
    return { enabled: false, reason: 'dependency_cycle' }
  }
  const nextVisited = new Set(visited)
  nextVisited.add(featureKey)

  const { rows } = await pool.query(
    `SELECT f.key, f.status, f.protected,
        f.kill_switch_active AS "killSwitchActive",
        f.required_entitlement AS "requiredEntitlement",
        f.required_permission AS "requiredPermission",
        f.default_states AS "defaultStates",
        r.id::TEXT AS "rolloutId", r.cohort,
        r.organization_allowlist AS "organizationAllowlist",
        r.percentage, r.starts_at AS "startsAt",
        r.expires_at AS "expiresAt", r.status AS "rolloutStatus"
     FROM feature_flags f
     LEFT JOIN LATERAL (
       SELECT id, cohort, organization_allowlist, percentage,
           starts_at, expires_at, status
       FROM feature_rollouts
       WHERE flag_key = f.key AND environment = $2
         AND status IN ('scheduled', 'active')
       ORDER BY starts_at DESC, updated_at DESC
       LIMIT 1
     ) r ON TRUE
     WHERE f.key = $1`,
    [featureKey, environment],
  )
  const row = rows[0]
  if (!row) return { enabled: false, reason: 'unknown_feature' }

  const [organizationResult, planResult, dependenciesResult, cohortsResult] =
    await Promise.all([
      pool.query(
        'SELECT status FROM organizations WHERE id = $1',
        [organizationId],
      ),
      pool.query(
        `SELECT COALESCE(pv.entitlements_json, pv2.entitlements_json, '{}'::JSONB)
            AS entitlements
         FROM organization_plan_assignments a
         LEFT JOIN plan_versions pv ON pv.id = a.plan_version_id
         LEFT JOIN plans p ON p.name = a.plan_name
         LEFT JOIN plan_versions pv2 ON pv2.id = p.current_version_id
         WHERE a.organization_id = $1 AND a.status = 'active'
           AND (a.effective_to IS NULL OR a.effective_to >= CURRENT_DATE)
         ORDER BY a.effective_from DESC, a.id DESC LIMIT 1`,
        [organizationId],
      ),
      pool.query(
        `SELECT dependency_key AS "dependencyKey",
            required_entitlement AS "requiredEntitlement",
            required_permission AS "requiredPermission"
         FROM feature_dependencies WHERE feature_key = $1`,
        [featureKey],
      ),
      pool.query(
        `SELECT cohort_key AS "cohortKey"
         FROM feature_cohort_memberships WHERE organization_id = $1`,
        [organizationId],
      ),
    ])
  const entitlements = planResult.rows[0]?.entitlements ?? {}
  const dependencyStates = {}

  for (const dependency of dependenciesResult.rows) {
    if (dependency.dependencyKey) {
      const state = await evaluateFeatureFlag({
        featureKey: dependency.dependencyKey,
        environment,
        organizationId,
        permissions,
        policyAllows,
        visited: nextVisited,
      })
      dependencyStates[dependency.dependencyKey] = state.enabled
    } else if (dependency.requiredEntitlement) {
      dependencyStates[dependency.requiredEntitlement] =
        entitlements[dependency.requiredEntitlement] === true
    } else if (dependency.requiredPermission) {
      dependencyStates[dependency.requiredPermission] =
        permissions.includes(dependency.requiredPermission)
    }
  }

  const feature = {
    key: row.key,
    status: row.status,
    protected: row.protected,
    killSwitchActive: row.killSwitchActive,
    requiredEntitlement: row.requiredEntitlement,
    requiredPermission: row.requiredPermission,
    defaultStates: row.defaultStates,
    rollout: row.rolloutId
      ? {
          status: row.rolloutStatus,
          cohort: row.cohort,
          organizationAllowlist: row.organizationAllowlist,
          percentage: row.percentage,
          startsAt: row.startsAt,
          expiresAt: row.expiresAt,
        }
      : null,
  }
  const result = evaluateFeatureState({
    feature,
    environment,
    organizationId,
    organizationActive: organizationResult.rows[0]?.status === 'active',
    entitlements,
    permissions,
    policyAllows,
    dependencyStates,
    cohortMemberships: cohortsResult.rows.map((row) => row.cohortKey),
  })
  return result
}
