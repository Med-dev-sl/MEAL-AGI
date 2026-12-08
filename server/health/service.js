import { randomUUID } from 'node:crypto'
import { pool } from '../db/pool.js'
import { resendConfigured } from '../email/resend.js'
import { requestMetricsSnapshot } from './request-metrics.js'

const CHECK_INTERVAL_SECONDS = 60
const DB_LATENCY_DEGRADED_MS = 1000
const DB_LATENCY_UNAVAILABLE_MS = 5000
const API_LATENCY_DEGRADED_MS = 1000
const API_ERROR_RATE_DEGRADED_PCT = 1
const API_ERROR_RATE_UNAVAILABLE_PCT = 10
const API_MIN_SAMPLES = 5
const AVAILABILITY_TARGET_PCT = 99.5
const AVAILABILITY_WINDOW_DAYS = 30
const TELEMETRY_ALERT_PREFIX = 'Telemetry unavailable:'

const metricLabels = {
  api_p95_ms: 'API p95 latency',
  api_error_rate_pct: 'API error rate',
  db_latency_ms: 'Database query latency',
  db_pool_waiting: 'Database pool waiters',
  db_size_bytes: 'Database storage',
  audit_age_minutes: 'Audit event age',
  backup_age_hours: 'Backup age',
  queue_oldest_seconds: 'Oldest background job',
  mobile_pending_age_minutes: 'Oldest pending mobile sync',
}

const metricUnits = {
  api_p95_ms: 'ms',
  api_error_rate_pct: '%',
  db_latency_ms: 'ms',
  db_pool_waiting: 'sessions',
  db_size_bytes: 'bytes',
  audit_age_minutes: 'minutes',
  backup_age_hours: 'hours',
  queue_oldest_seconds: 'seconds',
  mobile_pending_age_minutes: 'minutes',
}

const componentCapabilities = {
  web_api: ['Dashboard', 'REST API'],
  database: ['All platform data', 'Sessions', 'Audit storage'],
  background_jobs: ['Asynchronous processing', 'Outbound notifications'],
  submission_processing: ['Submission intake', 'Downstream processing'],
  audit_pipeline: ['Security audit', 'Compliance evidence'],
  identity_provider: ['OIDC sign-in', 'SSO callbacks'],
  notifications: ['Invitation email', 'Transactional email'],
  object_storage: ['File uploads', 'Document exports'],
  backups: ['Recovery', 'Restore testing'],
  mobile_sync: ['Field app sync', 'Offline submissions'],
  ai_provider: ['AI-assisted briefs', 'AI jobs'],
}

const detailExplanations = {
  responsive: 'The component is responding to health checks within configured thresholds.',
  latency_threshold:
    'The component is responding, but latency has breached the current threshold.',
  latency_critical:
    'The component is responding very slowly and cannot reliably perform its core function.',
  connectivity_failed: 'The component could not be reached by the latest health check.',
  write_verified:
    'Audit event writes were verified and the latest event is within the freshness window.',
  write_failed: 'The audit pipeline could not accept a test event.',
  provider_configured: 'The email and invitation provider is configured.',
  provider_not_configured:
    'No email provider is configured, so invitations and transactional email cannot be delivered.',
  not_configured:
    'This integration is not configured in the current environment; no telemetry is available.',
  not_enabled:
    'No external identity provider is enabled. Email-code sign-in is in use instead.',
  telemetry_missing:
    'No telemetry source is connected for this component. The state is unknown, not healthy.',
  maintenance_window: 'A planned maintenance window is currently active for this component.',
  within_thresholds: 'Current measurements are within configured thresholds.',
  error_rate_threshold:
    'The component is responding, but the recent error rate has breached its threshold.',
  unknown: 'The component state could not be determined from available telemetry.',
}

function buildMetrics({ api, database, audit }) {
  const metrics = []
  if (api.sampleCount >= API_MIN_SAMPLES && api.p95Ms !== null) {
    metrics.push({ key: 'api_p95_ms', value: api.p95Ms, componentKey: 'web_api' })
  }
  if (api.sampleCount >= API_MIN_SAMPLES && api.errorRatePct !== null) {
    metrics.push({
      key: 'api_error_rate_pct',
      value: api.errorRatePct,
      componentKey: 'web_api',
    })
  }
  if (database.latencyMs !== null) {
    metrics.push({
      key: 'db_latency_ms',
      value: database.latencyMs,
      componentKey: 'database',
    })
  }
  metrics.push({
    key: 'db_pool_waiting',
    value: database.pool.waiting,
    componentKey: 'database',
  })
  if (database.sizeBytes !== null) {
    metrics.push({
      key: 'db_size_bytes',
      value: database.sizeBytes,
      componentKey: 'database',
    })
  }
  if (audit.ageMinutes !== null) {
    metrics.push({
      key: 'audit_age_minutes',
      value: audit.ageMinutes,
      componentKey: 'audit_pipeline',
    })
  }
  return metrics.map((metric) => ({
    ...metric,
    unit: metricUnits[metric.key] ?? '',
  }))
}

async function checkDatabase() {
  const startedAt = performance.now()
  try {
    await pool.query('SELECT 1')
    const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100
    let sizeBytes = null
    try {
      const { rows } = await pool.query(
        'SELECT pg_database_size(current_database()) AS bytes',
      )
      sizeBytes = Number(rows[0].bytes)
    } catch {
      sizeBytes = null
    }

    return {
      state:
        latencyMs > DB_LATENCY_UNAVAILABLE_MS
          ? 'unavailable'
          : latencyMs > DB_LATENCY_DEGRADED_MS
            ? 'degraded'
            : 'healthy',
      latencyMs,
      sizeBytes,
      detailCode:
        latencyMs > DB_LATENCY_UNAVAILABLE_MS
          ? 'latency_critical'
          : latencyMs > DB_LATENCY_DEGRADED_MS
            ? 'latency_threshold'
            : 'responsive',
      pool: {
        max: pool.options?.max ?? null,
        total: pool.totalCount,
        idle: pool.idleCount,
        waiting: pool.waitingCount,
      },
    }
  } catch {
    return {
      state: 'unavailable',
      latencyMs: null,
      sizeBytes: null,
      detailCode: 'connectivity_failed',
      pool: {
        max: pool.options?.max ?? null,
        total: pool.totalCount,
        idle: pool.idleCount,
        waiting: pool.waitingCount,
      },
    }
  }
}

function checkWebApi(api) {
  if (api.sampleCount >= API_MIN_SAMPLES) {
    if (api.errorRatePct >= API_ERROR_RATE_UNAVAILABLE_PCT) {
      return { state: 'unavailable', detailCode: 'error_rate_threshold' }
    }
    if (
      api.errorRatePct >= API_ERROR_RATE_DEGRADED_PCT ||
      (api.p95Ms !== null && api.p95Ms > API_LATENCY_DEGRADED_MS)
    ) {
      return { state: 'degraded', detailCode: 'latency_threshold' }
    }
    return { state: 'healthy', detailCode: 'within_thresholds' }
  }
  return { state: 'healthy', detailCode: 'responsive' }
}

async function checkAuditPipeline() {
  const probeId = randomUUID()
  const startedAt = performance.now()
  let writeMs
  try {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(
        `INSERT INTO platform_security_events
          (id, event_type, severity, outcome, request_id, changes)
         VALUES ($1, 'platform_health.audit_write_probe', 'low', 'success', $2,
           '{"probe": true}'::JSONB)`,
        [probeId, randomUUID()],
      )
      writeMs = Math.round((performance.now() - startedAt) * 100) / 100
      await client.query('ROLLBACK')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  } catch {
    return {
      state: 'unavailable',
      detailCode: 'write_failed',
      latencyMs: null,
      latestEventAt: null,
      ageMinutes: null,
      writeMs: null,
    }
  }

  let latestEventAt = null
  let ageMinutes = null
  try {
    const { rows } = await pool.query(
      `SELECT MAX(occurred_at) AS latest FROM platform_security_events`,
    )
    if (rows[0].latest) {
      latestEventAt = rows[0].latest
      ageMinutes =
        Math.round(
          ((Date.now() - new Date(rows[0].latest).getTime()) / 60000) * 10,
        ) / 10
    }
  } catch {
    latestEventAt = null
  }

  return {
    state: 'healthy',
    detailCode: 'write_verified',
    latencyMs: writeMs,
    latestEventAt,
    ageMinutes,
    writeMs,
  }
}

async function loadMaintenanceWindowComponents() {
  const { rows } = await pool.query(
    `SELECT id, component_keys AS "componentKeys"
     FROM maintenance_windows
     WHERE status IN ('scheduled', 'active')
       AND starts_at <= NOW() AND ends_at > NOW()`,
  )
  const keys = new Set()
  for (const row of rows) {
    for (const key of row.componentKeys) keys.add(key)
  }
  return { keys, windows: rows }
}

function baseComponentState(key) {
  if (key === 'notifications') {
    return resendConfigured
      ? { state: 'healthy', detailCode: 'provider_configured' }
      : { state: 'unavailable', detailCode: 'provider_not_configured' }
  }
  if (key === 'identity_provider') {
    return { state: 'unknown', detailCode: 'not_enabled' }
  }
  if (key === 'ai_provider' || key === 'object_storage') {
    return { state: 'unknown', detailCode: 'not_configured' }
  }
  return { state: 'unknown', detailCode: 'telemetry_missing' }
}

function explanationFor(component, state, detailCode) {
  if (detailCode === 'error_rate_threshold') {
    return 'The application is responding, but the recent server error rate is elevated.'
  }
  return (
    detailExplanations[detailCode] ??
    detailExplanations[state] ??
    `${component.name} state could not be determined.`
  )
}

function deriveOverallState(components) {
  const enabled = components.filter((component) => component.enabled)
  if (enabled.length === 0) return 'unknown'
  const critical = enabled.filter((component) => component.criticality === 'critical')
  if (critical.some((component) => component.state === 'unavailable')) {
    return 'unavailable'
  }
  if (
    critical.some(
      (component) => component.state === 'degraded' || component.state === 'unknown',
    )
  ) {
    return 'degraded'
  }
  if (enabled.some((component) => component.state === 'unavailable')) {
    return 'degraded'
  }
  if (enabled.some((component) => component.state === 'degraded')) {
    return 'degraded'
  }
  if (enabled.every((component) => component.state === 'unknown')) return 'unknown'
  return 'healthy'
}

function compare(comparator, value, threshold) {
  switch (comparator) {
    case 'gt':
      return value > threshold
    case 'gte':
      return value >= threshold
    case 'lt':
      return value < threshold
    case 'lte':
      return value <= threshold
    default:
      return false
  }
}

function comparatorLabel(comparator) {
  return { gt: 'above', gte: 'at or above', lt: 'below', lte: 'at or below' }[
    comparator
  ]
}

function formatMetricValue(value) {
  if (!Number.isFinite(value)) return String(value)
  if (Math.abs(value) >= 1_000_000) {
    return `${Math.round(value / 1_000_000)} MB`
  }
  return Number.isInteger(value)
    ? value.toLocaleString('en-US')
    : value.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

function ruleSummary(rule, value) {
  const label = metricLabels[rule.metric_key] ?? rule.metric_key
  const unit = rule.unit || metricUnits[rule.metric_key] || ''
  return `${label} is ${formatMetricValue(value)} ${unit} (${comparatorLabel(rule.comparator)} threshold ${formatMetricValue(Number(rule.threshold))} ${unit}).`.trim()
}

async function recordComponentChecks(components) {
  if (components.length === 0) return
  const keys = components.map((component) => component.key)
  const states = components.map((component) => component.state)
  const latencies = components.map((component) =>
    Number.isFinite(component.latencyMs) ? component.latencyMs : null,
  )
  const details = components.map((component) => component.safeDetailCode)

  await pool.query(
    `INSERT INTO health_checks (component_key, state, latency_ms, safe_detail_code)
     SELECT candidate.key, candidate.state, candidate.latency_ms, candidate.detail
     FROM unnest($1::TEXT[], $2::TEXT[], $3::NUMERIC[], $4::TEXT[])
       AS candidate(key, state, latency_ms, detail)
     WHERE NOT EXISTS (
       SELECT 1 FROM health_checks recent
       WHERE recent.component_key = candidate.key
         AND recent.checked_at > NOW() - make_interval(secs => $5)
     )`,
    [keys, states, latencies, details, CHECK_INTERVAL_SECONDS],
  )
}

async function recordMetrics(metrics) {
  if (metrics.length === 0) return
  await pool.query(
    `INSERT INTO metric_series
      (component_key, metric_key, period, period_start, aggregate_value, unit)
     SELECT candidate.component_key, candidate.metric_key, 'minute',
       date_trunc('minute', NOW()), candidate.value, candidate.unit
     FROM unnest($1::TEXT[], $2::TEXT[], $3::NUMERIC[], $4::TEXT[])
       AS candidate(component_key, metric_key, value, unit)
     ON CONFLICT (component_key, metric_key, period, period_start)
     DO UPDATE SET aggregate_value = EXCLUDED.aggregate_value, recorded_at = NOW()`,
    [
      metrics.map((metric) => metric.componentKey),
      metrics.map((metric) => metric.key),
      metrics.map((metric) => metric.value),
      metrics.map((metric) => metric.unit),
    ],
  )
}

async function evaluateAndSyncAlerts(metrics, components) {
  const metricByKey = new Map(metrics.map((metric) => [metric.key, metric]))
  const { rows: rules } = await pool.query(
    `SELECT id::TEXT AS id, metric_key AS "metricKey",
        component_key AS "componentKey", comparator, threshold, unit,
        severity, enabled
     FROM alert_rules
     WHERE enabled = TRUE
     ORDER BY severity DESC, metric_key`,
  )

  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    for (const rule of rules) {
      const metric = metricByKey.get(rule.metricKey)
      if (!metric) continue
      const breached = compare(rule.comparator, metric.value, Number(rule.threshold))
      if (breached) {
        await client.query(
          `INSERT INTO alerts
            (id, rule_id, component_key, state, severity, summary)
           VALUES ($1, $2, $3, 'open', $4, $5)
           ON CONFLICT (rule_id, component_key)
             WHERE state IN ('open', 'acknowledged') DO NOTHING`,
          [
            randomUUID(),
            rule.id,
            rule.componentKey,
            rule.severity,
            ruleSummary(rule, metric.value).slice(0, 500),
          ],
        )
      } else {
        await client.query(
          `UPDATE alerts
           SET state = 'resolved', resolved_at = NOW()
           WHERE rule_id = $1 AND component_key = $2
             AND state IN ('open', 'acknowledged')`,
          [rule.id, rule.componentKey],
        )
      }
    }

    const criticalUnknown = components.filter(
      (component) =>
        component.enabled &&
        component.criticality === 'critical' &&
        component.state === 'unknown',
    )
    for (const component of criticalUnknown) {
      const summary = `${TELEMETRY_ALERT_PREFIX} ${component.name} has not reported health data.`
      await client.query(
        `INSERT INTO alerts
          (id, rule_id, component_key, state, severity, summary)
         VALUES ($1, NULL, $2, 'open', 'high', $3)
         ON CONFLICT (component_key, summary)
           WHERE state IN ('open', 'acknowledged') AND rule_id IS NULL DO NOTHING`,
        [randomUUID(), component.key, summary],
      )
    }

    const reportedCriticalKeys = components
      .filter(
        (component) =>
          component.enabled &&
          component.criticality === 'critical' &&
          component.state !== 'unknown',
      )
      .map((component) => component.key)

    if (reportedCriticalKeys.length > 0) {
      await client.query(
        `UPDATE alerts
         SET state = 'resolved', resolved_at = NOW()
         WHERE rule_id IS NULL AND summary LIKE $1
           AND component_key = ANY($2::TEXT[])
           AND state IN ('open', 'acknowledged')`,
        [`${TELEMETRY_ALERT_PREFIX}%`, reportedCriticalKeys],
      )
    }

    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

async function loadAlertSummary() {
  const { rows } = await pool.query(
    `SELECT state, severity, COUNT(*)::INTEGER AS count
     FROM alerts
     WHERE state IN ('open', 'acknowledged')
     GROUP BY state, severity`,
  )
  const summary = {
    open: 0,
    acknowledged: 0,
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    total: 0,
  }
  for (const row of rows) {
    const count = Number(row.count)
    summary[row.state] = (summary[row.state] ?? 0) + count
    summary[row.severity] = (summary[row.severity] ?? 0) + count
    summary.total += count
  }
  return summary
}

async function loadActiveIncidents() {
  const { rows } = await pool.query(
    `SELECT id::TEXT AS id, title, severity, status,
        affected_components AS "affectedComponents",
        impact_summary AS "impactSummary", started_at AS "startedAt",
        updated_at AS "updatedAt"
     FROM incidents
     WHERE status <> 'resolved'
     ORDER BY CASE severity
       WHEN 'critical' THEN 4 WHEN 'high' THEN 3
       WHEN 'medium' THEN 2 ELSE 1 END DESC,
       started_at DESC
     LIMIT 20`,
  )
  return rows
}

async function loadAvailability() {
  try {
    const { rows } = await pool.query(
      `SELECT
        COUNT(*) FILTER (
          WHERE hc.state IN ('healthy', 'maintenance')
        )::INTEGER AS available,
        COUNT(*) FILTER (WHERE hc.state <> 'unknown')::INTEGER AS measured
       FROM health_checks hc
       JOIN health_components c ON c.key = hc.component_key
       WHERE c.criticality = 'critical'
         AND hc.checked_at > NOW() - make_interval(days => $1)`,
      [AVAILABILITY_WINDOW_DAYS],
    )
    const measured = Number(rows[0].measured)
    const available = Number(rows[0].available)
    return {
      windowDays: AVAILABILITY_WINDOW_DAYS,
      targetPct: AVAILABILITY_TARGET_PCT,
      availabilityPct:
        measured > 0 ? Math.round((available / measured) * 10000) / 100 : null,
      measuredChecks: measured,
    }
  } catch {
    return {
      windowDays: AVAILABILITY_WINDOW_DAYS,
      targetPct: AVAILABILITY_TARGET_PCT,
      availabilityPct: null,
      measuredChecks: 0,
    }
  }
}

export async function loadHealthSnapshot() {
  const [api, database, audit, maintenance] = await Promise.all([
    Promise.resolve(requestMetricsSnapshot()),
    checkDatabase(),
    checkAuditPipeline(),
    loadMaintenanceWindowComponents(),
  ])

  const webApi = checkWebApi(api)
  const { rows: componentRows } = await pool.query(
    `SELECT key, name, description, criticality, owner_team AS "ownerTeam",
        enabled, display_order AS "displayOrder"
     FROM health_components
     WHERE enabled = TRUE
     ORDER BY display_order, name`,
  )

  const components = componentRows.map((component) => {
    let state
    let detailCode
    let latencyMs = null

    if (component.key === 'web_api') {
      state = webApi.state
      detailCode = webApi.detailCode
      latencyMs = api.p95Ms
    } else if (component.key === 'database') {
      state = database.state
      detailCode = database.detailCode
      latencyMs = database.latencyMs
    } else if (component.key === 'audit_pipeline') {
      state = audit.state
      detailCode = audit.detailCode
      latencyMs = audit.writeMs
    } else {
      const base = baseComponentState(component.key)
      state = base.state
      detailCode = base.detailCode
    }

    if (maintenance.keys.has(component.key)) {
      state = 'maintenance'
      detailCode = 'maintenance_window'
    }

    return {
      ...component,
      state,
      safeDetailCode: detailCode,
      latencyMs,
      lastCheckedAt: new Date().toISOString(),
      explanation: explanationFor(component, state, detailCode),
      impactedCapabilities: componentCapabilities[component.key] ?? [],
    }
  })

  const metrics = buildMetrics({ api, database, audit })

  try {
    await recordComponentChecks(components)
    await recordMetrics(metrics)
    await evaluateAndSyncAlerts(metrics, components)
  } catch (error) {
    console.error('System health synchronization failed:', error)
  }

  const [alertSummary, activeIncidents, availability, checkedRows] =
    await Promise.all([
      loadAlertSummary(),
      loadActiveIncidents(),
      loadAvailability(),
      pool.query('SELECT MAX(checked_at) AS "lastCheckedAt" FROM health_checks'),
    ])

  const overallState = deriveOverallState(components)
  const counts = components.reduce(
    (accumulator, component) => {
      accumulator[component.state] = (accumulator[component.state] ?? 0) + 1
      return accumulator
    },
    { healthy: 0, degraded: 0, unavailable: 0, maintenance: 0, unknown: 0 },
  )

  const deployment = {
    revision:
      process.env.RENDER_GIT_COMMIT?.slice(0, 12) ??
      process.env.GIT_COMMIT?.slice(0, 12) ??
      null,
    branch: process.env.RENDER_GIT_BRANCH ?? null,
    environment: process.env.NODE_ENV ?? 'development',
    nodeVersion: process.version,
    uptimeSeconds: Math.round(process.uptime()),
  }

  const componentByKey = new Map(
    components.map((component) => [component.key, component]),
  )

  return {
    generatedAt: new Date().toISOString(),
    overallState,
    counts,
    availability,
    deployment,
    metrics: {
      api,
      database: {
        latencyMs: database.latencyMs,
        sizeBytes: database.sizeBytes,
        pool: database.pool,
      },
      audit: {
        latestEventAt: audit.latestEventAt,
        ageMinutes: audit.ageMinutes,
        writeMs: audit.writeMs,
      },
    },
    queue: {
      depth: null,
      oldestSeconds: null,
      deadLetterCount: null,
      retryCount: null,
    },
    mobileSync: {
      successRatePct: null,
      backlog: null,
      oldestPendingMinutes: null,
    },
    backups: {
      lastBackupAt: null,
      lastRestoreTestAt: null,
      ageHours: null,
    },
    integrations: Object.fromEntries(
      [
        'identity_provider',
        'notifications',
        'ai_provider',
        'audit_pipeline',
        'object_storage',
      ].map((key) => {
        const component = componentByKey.get(key)
        return [
          key,
          component
            ? {
                state: component.state,
                detailCode: component.safeDetailCode,
                explanation: component.explanation,
              }
            : { state: 'unknown', detailCode: 'not_configured', explanation: '' },
        ]
      }),
    ),
    components,
    activeIncidents,
    maintenanceWindows: maintenance.windows.map((window) => ({
      id: window.id,
      componentKeys: window.componentKeys,
    })),
    alerts: alertSummary,
    telemetry: {
      lastCheckedAt: checkedRows.rows[0]?.lastCheckedAt ?? null,
      unknownComponents: counts.unknown,
      totalComponents: components.length,
    },
  }
}

const componentSelect = `
  SELECT key, name, description, criticality, owner_team AS "ownerTeam",
    enabled, display_order AS "displayOrder"
  FROM health_components`

export async function loadComponentDetail(key) {
  const { rows: componentRows } = await pool.query(
    `${componentSelect} WHERE key = $1`,
    [key],
  )
  const component = componentRows[0]
  if (!component) return null

  const [checks, metrics, alerts, incidents, maintenance, latest] =
    await Promise.all([
      pool.query(
        `SELECT state, checked_at AS "checkedAt", latency_ms AS "latencyMs",
            safe_detail_code AS "safeDetailCode"
         FROM health_checks
         WHERE component_key = $1
         ORDER BY checked_at DESC
         LIMIT 100`,
        [key],
      ),
      pool.query(
        `SELECT metric_key AS "metricKey", period, period_start AS "periodStart",
            aggregate_value AS "aggregateValue", unit
         FROM metric_series
         WHERE component_key = $1
           AND period_start > NOW() - INTERVAL '24 hours'
         ORDER BY metric_key, period_start DESC
         LIMIT 500`,
        [key],
      ),
      pool.query(
        `SELECT a.id::TEXT AS id, a.state, a.severity, a.summary,
            a.started_at AS "startedAt", a.acknowledged_at AS "acknowledgedAt",
            a.resolved_at AS "resolvedAt", a.incident_id::TEXT AS "incidentId",
            COALESCE(u.email, pu.work_email) AS "assigneeEmail"
         FROM alerts a
         LEFT JOIN users u ON u.id = a.assignee_user_id
         LEFT JOIN platform_users pu ON pu.id = a.assignee_platform_user_id
         WHERE a.component_key = $1
         ORDER BY a.started_at DESC
         LIMIT 50`,
        [key],
      ),
      pool.query(
        `SELECT id::TEXT AS id, title, severity, status,
            impact_summary AS "impactSummary",
            started_at AS "startedAt", resolved_at AS "resolvedAt"
         FROM incidents
         WHERE $1 = ANY(affected_components)
         ORDER BY started_at DESC
         LIMIT 20`,
        [key],
      ),
      pool.query(
        `SELECT id::TEXT AS id, component_keys AS "componentKeys",
            starts_at AS "startsAt", ends_at AS "endsAt",
            public_message AS "publicMessage", status,
            notification_audience AS "notificationAudience"
         FROM maintenance_windows
         WHERE $1 = ANY(component_keys)
         ORDER BY starts_at DESC
         LIMIT 10`,
        [key],
      ),
      pool.query(
        `SELECT MAX(checked_at) AS "lastCheckedAt"
         FROM health_checks WHERE component_key = $1`,
        [key],
      ),
    ])

  const latestCheck = checks.rows[0]
  const state = latestCheck?.state ?? 'unknown'
  const detailCode = latestCheck?.safeDetailCode ?? 'telemetry_missing'

  return {
    component: {
      ...component,
      state,
      safeDetailCode: detailCode,
      lastCheckedAt: latest.rows[0]?.lastCheckedAt ?? null,
      latencyMs: latestCheck?.latencyMs ?? null,
      explanation: explanationFor(component, state, detailCode),
      impactedCapabilities: componentCapabilities[key] ?? [],
    },
    checks: checks.rows,
    metrics: metrics.rows,
    alerts: alerts.rows,
    incidents: incidents.rows,
    maintenanceWindows: maintenance.rows,
  }
}

export const healthMetricLabels = metricLabels
export const healthComponentCapabilities = componentCapabilities
