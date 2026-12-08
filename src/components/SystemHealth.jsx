import { useCallback, useEffect, useMemo, useState } from 'react'
import './SystemHealth.css'

const stateLabels = {
  healthy: 'Healthy',
  degraded: 'Degraded',
  unavailable: 'Unavailable',
  maintenance: 'Maintenance',
  unknown: 'Unknown',
}

const severityLabels = ['critical', 'high', 'medium', 'low']

const overallCopy = {
  healthy: 'All monitored services are within their configured thresholds.',
  degraded:
    'One or more services need attention, or telemetry is missing for a core service. Review components and active alerts.',
  unavailable:
    'A critical service cannot perform its core function. Treat this as an active incident.',
  maintenance: 'A planned maintenance window is currently active.',
  unknown: 'Health telemetry is unavailable for the monitored core services.',
}

const integrationLabels = {
  identity_provider: 'Identity provider',
  notifications: 'Email and invitations',
  ai_provider: 'AI provider',
  audit_pipeline: 'Audit pipeline',
  object_storage: 'Object storage',
}

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
  })
  const result = await response.json()
  if (!response.ok) {
    throw new Error(result.error ?? 'The system health request failed.')
  }
  return result
}

async function csrfHeaders(extraHeaders = {}) {
  const { csrfToken } = await requestJson('/api/auth/csrf')
  return { 'X-CSRF-Token': csrfToken, ...extraHeaders }
}

async function mutate(path, method, body) {
  const headers = await csrfHeaders({ 'Content-Type': 'application/json' })
  return requestJson(path, {
    method,
    headers,
    body: JSON.stringify(body ?? {}),
  })
}

function formatDateTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString()
}

function formatRelative(value) {
  if (!value) return 'not reported'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'not reported'
  const seconds = Math.round((Date.now() - date.getTime()) / 1000)
  if (seconds < 45) return 'just now'
  if (seconds < 90) return '1 minute ago'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} minutes ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`
  const days = Math.round(hours / 24)
  return `${days} day${days === 1 ? '' : 's'} ago`
}

function formatBytes(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Not reported'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`
}

function formatNumber(value, suffix = '') {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `${value.toLocaleString('en-US', { maximumFractionDigits: 1 })}${suffix}`
}

function formatEventType(value) {
  if (!value) return 'Unknown event'
  return String(value).replaceAll('_', ' ').replaceAll('.', ' · ')
}

function localInputValue(date) {
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function StateBadge({ state }) {
  return (
    <span className={`health-state health-state-${state}`}>
      {stateLabels[state] ?? state}
    </span>
  )
}

function SeverityBadge({ severity }) {
  return <span className={`health-severity health-severity-${severity}`}>{severity}</span>
}

function IncidentStatusBadge({ status }) {
  return <span className={`health-incident-status health-incident-status-${status}`}>{status}</span>
}

function MetricCard({ label, value, note }) {
  return (
    <article className="health-metric-card">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{note}</small>
    </article>
  )
}

function SystemHealth() {
  const [overview, setOverview] = useState(null)
  const [alerts, setAlerts] = useState([])
  const [incidents, setIncidents] = useState([])
  const [windows, setWindows] = useState([])
  const [tab, setTab] = useState('overview')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [selectedComponentKey, setSelectedComponentKey] = useState('')
  const [componentDetail, setComponentDetail] = useState(null)
  const [incidentDetail, setIncidentDetail] = useState(null)
  const [incidentEdit, setIncidentEdit] = useState(null)
  const [exportResult, setExportResult] = useState(null)
  const [traceId, setTraceId] = useState('')
  const [traceResult, setTraceResult] = useState(null)
  const [alertFilters, setAlertFilters] = useState({
    state: '',
    severity: '',
    componentKey: '',
    q: '',
  })
  const [linkAlertId, setLinkAlertId] = useState('')
  const [incidentForm, setIncidentForm] = useState({
    title: '',
    severity: 'high',
    status: 'investigating',
    affectedComponents: [],
    impactSummary: '',
    internalNotes: '',
  })
  const [maintenanceForm, setMaintenanceForm] = useState(() => {
    const startsAt = new Date(Date.now() + 60 * 60 * 1000)
    const endsAt = new Date(startsAt.getTime() + 60 * 60 * 1000)
    return {
      componentKeys: [],
      startsAt: localInputValue(startsAt),
      endsAt: localInputValue(endsAt),
      publicMessage: '',
      internalNotes: '',
      notificationAudience: 'none',
    }
  })

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [overviewResult, alertResult, incidentResult, maintenanceResult] =
        await Promise.all([
          requestJson('/api/v1/platform/health/overview'),
          requestJson('/api/v1/platform/health/alerts?pageSize=100'),
          requestJson('/api/v1/platform/health/incidents?pageSize=50'),
          requestJson('/api/v1/platform/health/maintenance'),
        ])
      setOverview(overviewResult)
      setAlerts(alertResult.alerts)
      setIncidents(incidentResult.incidents)
      setWindows(maintenanceResult.windows)
      setError('')
    } catch (loadError) {
      setError(loadError.message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadAll()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [loadAll, refreshKey])

  const components = overview?.components ?? []

  const filteredAlerts = useMemo(() => {
    const query = alertFilters.q.trim().toLowerCase()
    return alerts.filter((alert) => {
      if (alertFilters.state && alert.state !== alertFilters.state) return false
      if (alertFilters.severity && alert.severity !== alertFilters.severity) return false
      if (alertFilters.componentKey && alert.componentKey !== alertFilters.componentKey) {
        return false
      }
      if (
        query &&
        !`${alert.summary} ${alert.componentName} ${alert.incidentTitle ?? ''}`
          .toLowerCase()
          .includes(query)
      ) {
        return false
      }
      return true
    })
  }, [alerts, alertFilters])

  const unlinkedAlerts = alerts.filter(
    (alert) => alert.state !== 'resolved' && !alert.incidentId,
  )

  function refresh() {
    setNotice('')
    setRefreshKey((current) => current + 1)
  }

  async function openComponent(key) {
    setTab('components')
    setSelectedComponentKey(key)
    setBusy('component')
    setError('')
    try {
      const result = await requestJson(
        `/api/v1/platform/health/components/${encodeURIComponent(key)}`,
      )
      setComponentDetail(result)
    } catch (loadError) {
      setError(loadError.message)
      setComponentDetail(null)
    } finally {
      setBusy('')
    }
  }

  async function openIncident(id) {
    setBusy('incident')
    setError('')
    setNotice('')
    try {
      const result = await requestJson(
        `/api/v1/platform/health/incidents/${encodeURIComponent(id)}`,
      )
      setIncidentDetail(result)
      setIncidentEdit({
        status: result.incident.status,
        severity: result.incident.severity,
        impactSummary: result.incident.impactSummary,
        internalNotes: result.incident.internalNotes,
      })
      setLinkAlertId('')
    } catch (loadError) {
      setError(loadError.message)
      setIncidentDetail(null)
    } finally {
      setBusy('')
    }
  }

  async function acknowledgeAlert(alert, state, incidentId) {
    setBusy(`alert:${alert.id}`)
    setError('')
    setNotice('')
    try {
      await mutate(
        `/api/v1/platform/health/alerts/${encodeURIComponent(alert.id)}/acknowledge`,
        'POST',
        { state, assignToMe: true, incidentId: incidentId ?? undefined },
      )
      setNotice(
        state === 'resolved'
          ? 'Alert resolved and recorded in the audit trail.'
          : 'Alert acknowledged and assigned to you.',
      )
      await loadAll()
      if (incidentDetail) await openIncident(incidentDetail.incident.id)
    } catch (actionError) {
      setError(actionError.message)
    } finally {
      setBusy('')
    }
  }

  async function createIncident(event) {
    event.preventDefault()
    setBusy('create-incident')
    setError('')
    setNotice('')
    try {
      const result = await mutate('/api/v1/platform/health/incidents', 'POST', {
        title: incidentForm.title,
        severity: incidentForm.severity,
        status: incidentForm.status,
        affectedComponents: incidentForm.affectedComponents,
        impactSummary: incidentForm.impactSummary,
        internalNotes: incidentForm.internalNotes,
      })
      setNotice('Incident opened and audited.')
      setIncidentForm({
        title: '',
        severity: 'high',
        status: 'investigating',
        affectedComponents: [],
        impactSummary: '',
        internalNotes: '',
      })
      await loadAll()
      await openIncident(result.incident.id)
    } catch (createError) {
      setError(createError.message)
    } finally {
      setBusy('')
    }
  }

  async function updateIncident(event) {
    event.preventDefault()
    if (!incidentDetail) return
    setBusy('update-incident')
    setError('')
    setNotice('')
    try {
      await mutate(
        `/api/v1/platform/health/incidents/${encodeURIComponent(incidentDetail.incident.id)}`,
        'PATCH',
        incidentEdit,
      )
      setNotice('Incident updated and audited.')
      await loadAll()
      await openIncident(incidentDetail.incident.id)
    } catch (updateError) {
      setError(updateError.message)
    } finally {
      setBusy('')
    }
  }

  async function linkAlert() {
    if (!incidentDetail || !linkAlertId) return
    const alert = alerts.find((entry) => entry.id === linkAlertId)
    if (!alert) return
    await acknowledgeAlert(alert, 'acknowledged', incidentDetail.incident.id)
    setLinkAlertId('')
  }

  async function createMaintenance(event) {
    event.preventDefault()
    setBusy('create-maintenance')
    setError('')
    setNotice('')
    try {
      await mutate('/api/v1/platform/health/maintenance', 'POST', {
        componentKeys: maintenanceForm.componentKeys,
        startsAt: new Date(maintenanceForm.startsAt).toISOString(),
        endsAt: new Date(maintenanceForm.endsAt).toISOString(),
        publicMessage: maintenanceForm.publicMessage,
        internalNotes: maintenanceForm.internalNotes,
        notificationAudience: maintenanceForm.notificationAudience,
      })
      setNotice('Maintenance window scheduled and audited.')
      setMaintenanceForm((current) => ({
        ...current,
        componentKeys: [],
        publicMessage: '',
        internalNotes: '',
      }))
      await loadAll()
    } catch (createError) {
      setError(createError.message)
    } finally {
      setBusy('')
    }
  }

  async function updateMaintenanceWindow(id, status) {
    setBusy(`window:${id}`)
    setError('')
    setNotice('')
    try {
      await mutate(
        `/api/v1/platform/health/maintenance/${encodeURIComponent(id)}`,
        'PATCH',
        { status },
      )
      setNotice(`Maintenance window marked ${status}.`)
      await loadAll()
    } catch (updateError) {
      setError(updateError.message)
    } finally {
      setBusy('')
    }
  }

  async function exportDiagnostics() {
    setBusy('export')
    setError('')
    setNotice('')
    try {
      const result = await mutate(
        '/api/v1/platform/health/diagnostic-exports',
        'POST',
        {},
      )
      setExportResult(result.export)
      setNotice(
        `Sanitized diagnostic export created with ${result.export.recordCount} records.`,
      )
    } catch (exportError) {
      setError(exportError.message)
    } finally {
      setBusy('')
    }
  }

  function downloadExport() {
    if (!exportResult) return
    const blob = new Blob([JSON.stringify(exportResult.payload, null, 2)], {
      type: 'application/json',
    })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `meal-agi-diagnostics-${exportResult.id}.json`
    anchor.click()
    URL.revokeObjectURL(url)
  }

  async function lookupTrace(event) {
    event.preventDefault()
    setBusy('trace')
    setError('')
    setTraceResult(null)
    try {
      const result = await requestJson(
        `/api/v1/platform/health/diagnostics/requests/${encodeURIComponent(traceId.trim())}`,
      )
      setTraceResult(result)
    } catch (traceError) {
      setError(traceError.message)
    } finally {
      setBusy('')
    }
  }

  const tabs = [
    ['overview', 'Overview'],
    ['components', 'Components'],
    ['alerts', `Alerts${overview?.alerts?.total ? ` (${overview.alerts.total})` : ''}`],
    ['incidents', `Incidents${overview?.activeIncidents?.length ? ` (${overview.activeIncidents.length})` : ''}`],
    ['maintenance', 'Maintenance'],
  ]

  return (
    <div className="platform-users system-health">
      <header className="platform-users-heading">
        <div>
          <p className="admin-eyebrow">Platform reliability and operations</p>
          <h1>System health</h1>
          <p>
            Service availability, latency, queues, integrations, and incidents.
            Diagnostics are sanitized; NGO program content is never shown here.
          </p>
        </div>
        <div className="health-heading-actions">
          <button
            className="pum-secondary-button"
            disabled={loading || Boolean(busy)}
            onClick={refresh}
            type="button"
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
          <button
            className="pum-primary-button"
            disabled={busy === 'export'}
            onClick={exportDiagnostics}
            type="button"
          >
            {busy === 'export' ? 'Exporting…' : 'Export diagnostics'}
          </button>
        </div>
      </header>

      {error && (
        <p className="pum-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p className="pum-notice">{notice}</p>}

      <nav aria-label="System health sections" className="health-tabs">
        {tabs.map(([id, label]) => (
          <button
            aria-current={tab === id ? 'page' : undefined}
            className={tab === id ? 'is-active' : ''}
            key={id}
            onClick={() => setTab(id)}
            type="button"
          >
            {label}
          </button>
        ))}
      </nav>

      {!overview && loading ? (
        <p className="pum-info">Loading platform health…</p>
      ) : !overview ? (
        <p className="pum-info">System health could not be loaded.</p>
      ) : tab === 'overview' ? (
        <>
          <section
            aria-label="Overall platform state"
            className={`health-overall health-overall-${overview.overallState}`}
          >
            <div>
              <span className="health-overall-label">Overall platform state</span>
              <StateBadge state={overview.overallState} />
              <p>{overallCopy[overview.overallState]}</p>
            </div>
            <div className="health-overall-meta">
              <span>Last telemetry update</span>
              <strong>{formatRelative(overview.telemetry.lastCheckedAt)}</strong>
              <small>
                {overview.telemetry.totalComponents - overview.telemetry.unknownComponents}{' '}
                of {overview.telemetry.totalComponents} components reporting
              </small>
            </div>
          </section>

          {overview.activeIncidents.length > 0 && (
            <section className="health-incident-banner" aria-label="Active incidents">
              <div>
                <strong>Active incident</strong>
                <p>
                  {overview.activeIncidents[0].title} ·{' '}
                  {overview.activeIncidents[0].impactSummary || 'Impact being assessed.'}
                </p>
              </div>
              <button
                className="pum-secondary-button"
                onClick={() => setTab('incidents')}
                type="button"
              >
                Open incidents
              </button>
            </section>
          )}

          <section aria-label="Service-level metrics" className="health-metric-grid">
            <MetricCard
              label="Availability"
              value={
                overview.availability.availabilityPct === null
                  ? '—'
                  : `${overview.availability.availabilityPct}%`
              }
              note={`${overview.availability.windowDays}-day target ${overview.availability.targetPct}%`}
            />
            <MetricCard
              label="API p95 latency"
              value={formatNumber(overview.metrics.api.p95Ms, ' ms')}
              note={`${overview.metrics.api.sampleCount} samples in ${overview.metrics.api.windowMinutes} min`}
            />
            <MetricCard
              label="API error rate"
              value={formatNumber(overview.metrics.api.errorRatePct, '%')}
              note="Server errors (5xx)"
            />
            <MetricCard
              label="Database latency"
              value={formatNumber(overview.metrics.database.latencyMs, ' ms')}
              note={`${formatBytes(overview.metrics.database.sizeBytes)} stored`}
            />
            <MetricCard
              label="Open alerts"
              value={formatNumber(overview.alerts.total)}
              note={`${overview.alerts.critical ?? 0} critical · ${overview.alerts.high ?? 0} high`}
            />
            <MetricCard
              label="Unknown telemetry"
              value={formatNumber(overview.telemetry.unknownComponents)}
              note={`${overview.telemetry.totalComponents} components monitored`}
            />
          </section>

          <div className="health-overview-grid">
            <section aria-labelledby="health-components-title" className="pum-directory-card">
              <div className="pum-form-heading">
                <div>
                  <h2 id="health-components-title">Core component status</h2>
                  <span>Unknown is shown explicitly and is never treated as healthy.</span>
                </div>
                <span>
                  {overview.counts.healthy} healthy · {overview.counts.degraded} degraded ·{' '}
                  {overview.counts.unavailable} unavailable
                </span>
              </div>
              <ul className="health-component-list">
                {components.map((component) => (
                  <li key={component.key}>
                    <button
                      className="health-component-row"
                      onClick={() => openComponent(component.key)}
                      type="button"
                    >
                      <span className={`health-dot health-dot-${component.state}`} />
                      <span className="health-component-name">
                        <strong>{component.name}</strong>
                        <small>{component.ownerTeam}</small>
                      </span>
                      <span className="health-criticality">{component.criticality}</span>
                      <StateBadge state={component.state} />
                      <span className="health-component-age">
                        {formatRelative(component.lastCheckedAt)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <div className="health-side-stack">
              <section aria-labelledby="health-signals-title" className="pum-directory-card">
                <div className="pum-form-heading">
                  <div>
                    <h2 id="health-signals-title">Operational signals</h2>
                    <span>Metrics without a connected telemetry source stay unknown.</span>
                  </div>
                </div>
                <dl className="health-kv">
                  <div>
                    <dt>Queue depth</dt>
                    <dd>{overview.queue.depth ?? 'Not reported'}</dd>
                  </div>
                  <div>
                    <dt>Oldest job</dt>
                    <dd>
                      {overview.queue.oldestSeconds === null
                        ? 'Not reported'
                        : formatNumber(overview.queue.oldestSeconds, ' s')}
                    </dd>
                  </div>
                  <div>
                    <dt>Dead-letter jobs</dt>
                    <dd>{overview.queue.deadLetterCount ?? 'Not reported'}</dd>
                  </div>
                  <div>
                    <dt>Mobile sync success</dt>
                    <dd>
                      {overview.mobileSync.successRatePct === null
                        ? 'Not reported'
                        : `${overview.mobileSync.successRatePct}%`}
                    </dd>
                  </div>
                  <div>
                    <dt>Pending sync backlog</dt>
                    <dd>{overview.mobileSync.backlog ?? 'Not reported'}</dd>
                  </div>
                  <div>
                    <dt>Oldest pending sync</dt>
                    <dd>
                      {overview.mobileSync.oldestPendingMinutes === null
                        ? 'Not reported'
                        : formatNumber(overview.mobileSync.oldestPendingMinutes, ' min')}
                    </dd>
                  </div>
                  <div>
                    <dt>Last backup</dt>
                    <dd>{formatDateTime(overview.backups.lastBackupAt)}</dd>
                  </div>
                  <div>
                    <dt>Last restore test</dt>
                    <dd>{formatDateTime(overview.backups.lastRestoreTestAt)}</dd>
                  </div>
                  <div>
                    <dt>Database pool</dt>
                    <dd>
                      {overview.metrics.database.pool.total} open ·{' '}
                      {overview.metrics.database.pool.waiting} waiting
                    </dd>
                  </div>
                  <div>
                    <dt>Audit event age</dt>
                    <dd>
                      {overview.metrics.audit.ageMinutes === null
                        ? 'No events recorded'
                        : formatNumber(overview.metrics.audit.ageMinutes, ' min')}
                    </dd>
                  </div>
                </dl>
              </section>

              <section aria-labelledby="health-integrations-title" className="pum-directory-card">
                <div className="pum-form-heading">
                  <div>
                    <h2 id="health-integrations-title">Integrations</h2>
                    <span>Provider configuration and pipeline status.</span>
                  </div>
                </div>
                <ul className="health-integration-list">
                  {Object.entries(integrationLabels).map(([key, label]) => {
                    const integration = overview.integrations[key]
                    return (
                      <li key={key}>
                        <div>
                          <strong>{label}</strong>
                          <small>{integration.explanation}</small>
                        </div>
                        <StateBadge state={integration.state} />
                      </li>
                    )
                  })}
                </ul>
              </section>
            </div>
          </div>

          <section aria-labelledby="health-diagnostics-title" className="pum-directory-card">
            <div className="pum-form-heading">
              <div>
                <h2 id="health-diagnostics-title">Sanitized diagnostics</h2>
                <span>
                  Look up a correlation ID to inspect audit metadata. Request bodies and
                  secrets are never returned.
                </span>
              </div>
            </div>
            <form className="health-trace-form" onSubmit={lookupTrace}>
              <label>
                Request or correlation ID
                <input
                  onChange={(event) => setTraceId(event.target.value)}
                  placeholder="00000000-0000-0000-0000-000000000000"
                  value={traceId}
                />
              </label>
              <button
                className="pum-secondary-button"
                disabled={busy === 'trace' || !traceId.trim()}
                type="submit"
              >
                {busy === 'trace' ? 'Looking up…' : 'Look up trace'}
              </button>
            </form>
            {traceResult && (
              <div className="health-trace-result">
                <p>{traceResult.note}</p>
                {traceResult.events.length === 0 ? (
                  <p className="pum-info">No audit metadata matched that request ID.</p>
                ) : (
                  <ul className="health-timeline">
                    {traceResult.events.map((event, index) => (
                      <li key={`${event.occurredAt}-${index}`}>
                        <SeverityBadge severity={event.severity} />
                        <div>
                          <strong>{formatEventType(event.eventType)}</strong>
                          <small>
                            {event.actorEmail || 'System'} · {event.source} ·{' '}
                            {formatDateTime(event.occurredAt)}
                          </small>
                          {event.reasonCode && <small>Reason: {event.reasonCode}</small>}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {exportResult && (
              <div className="health-export-result">
                <p>
                  Export <code>{exportResult.id}</code> created with{' '}
                  {exportResult.recordCount} records. Expires{' '}
                  {formatDateTime(exportResult.expiresAt)}.
                </p>
                <div className="health-inline-actions">
                  <button className="pum-secondary-button" onClick={downloadExport} type="button">
                    Download JSON
                  </button>
                  <button
                    className="pum-secondary-button"
                    onClick={() => setExportResult(null)}
                    type="button"
                  >
                    Dismiss
                  </button>
                </div>
                <details>
                  <summary>Preview sanitized payload</summary>
                  <pre>{JSON.stringify(exportResult.payload, null, 2)}</pre>
                </details>
              </div>
            )}
          </section>
        </>
      ) : tab === 'components' ? (
        <ComponentsTab
          busy={busy}
          componentDetail={componentDetail}
          components={components}
          onClose={() => {
            setComponentDetail(null)
            setSelectedComponentKey('')
          }}
          onOpen={openComponent}
          selectedComponentKey={selectedComponentKey}
        />
      ) : tab === 'alerts' ? (
        <>
          <section aria-labelledby="health-alerts-title" className="pum-directory-card">
            <div className="pum-form-heading">
              <div>
                <h2 id="health-alerts-title">Alerts</h2>
                <span>
                  Threshold breaches and telemetry gaps. Acknowledging and resolving is
                  audited.
                </span>
              </div>
              <span>{filteredAlerts.length} shown of {alerts.length}</span>
            </div>
            <div className="health-filter-form">
              <label>
                Search
                <input
                  onChange={(event) =>
                    setAlertFilters((current) => ({ ...current, q: event.target.value }))
                  }
                  placeholder="Summary, component, or incident"
                  value={alertFilters.q}
                />
              </label>
              <label>
                State
                <select
                  onChange={(event) =>
                    setAlertFilters((current) => ({ ...current, state: event.target.value }))
                  }
                  value={alertFilters.state}
                >
                  <option value="">All states</option>
                  <option value="open">Open</option>
                  <option value="acknowledged">Acknowledged</option>
                  <option value="resolved">Resolved</option>
                </select>
              </label>
              <label>
                Severity
                <select
                  onChange={(event) =>
                    setAlertFilters((current) => ({ ...current, severity: event.target.value }))
                  }
                  value={alertFilters.severity}
                >
                  <option value="">All severities</option>
                  {severityLabels.map((severity) => (
                    <option key={severity} value={severity}>{severity}</option>
                  ))}
                </select>
              </label>
              <label>
                Component
                <select
                  onChange={(event) =>
                    setAlertFilters((current) => ({
                      ...current,
                      componentKey: event.target.value,
                    }))
                  }
                  value={alertFilters.componentKey}
                >
                  <option value="">All components</option>
                  {components.map((component) => (
                    <option key={component.key} value={component.key}>
                      {component.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="pum-secondary-button"
                onClick={() =>
                  setAlertFilters({ state: '', severity: '', componentKey: '', q: '' })
                }
                type="button"
              >
                Clear
              </button>
            </div>

            {filteredAlerts.length === 0 ? (
              <p className="pum-info">No alerts match the current filters.</p>
            ) : (
              <ul className="health-alert-list">
                {filteredAlerts.map((alert) => (
                  <li className={`health-alert health-alert-${alert.state}`} key={alert.id}>
                    <div className="health-alert-leading">
                      <SeverityBadge severity={alert.severity} />
                      <div>
                        <strong>{alert.summary}</strong>
                        <small>
                          {alert.componentName} · started {formatDateTime(alert.startedAt)}
                          {alert.assigneeEmail ? ` · assigned to ${alert.assigneeEmail}` : ''}
                        </small>
                        {alert.incidentTitle && (
                          <small>Incident: {alert.incidentTitle}</small>
                        )}
                      </div>
                    </div>
                    <div className="health-alert-actions">
                      <span className={`health-alert-state health-alert-state-${alert.state}`}>
                        {alert.state}
                      </span>
                      {alert.state !== 'resolved' && (
                        <>
                          {alert.state === 'open' && (
                            <button
                              className="pum-secondary-button"
                              disabled={busy === `alert:${alert.id}`}
                              onClick={() => acknowledgeAlert(alert, 'acknowledged')}
                              type="button"
                            >
                              Acknowledge
                            </button>
                          )}
                          <button
                            className="pum-secondary-button"
                            disabled={busy === `alert:${alert.id}`}
                            onClick={() => acknowledgeAlert(alert, 'resolved')}
                            type="button"
                          >
                            Resolve
                          </button>
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : tab === 'incidents' ? (
        <div className="health-overview-grid">
          <section aria-labelledby="health-incidents-title" className="pum-directory-card">
            <div className="pum-form-heading">
              <div>
                <h2 id="health-incidents-title">Incidents</h2>
                <span>Internal impact assessment and status timeline.</span>
              </div>
              <span>{incidents.length} recent</span>
            </div>
            {incidents.length === 0 ? (
              <p className="pum-info">No incidents have been recorded.</p>
            ) : (
              <ul className="health-incident-list">
                {incidents.map((incident) => (
                  <li key={incident.id}>
                    <button
                      className="health-incident-row"
                      onClick={() => openIncident(incident.id)}
                      type="button"
                    >
                      <SeverityBadge severity={incident.severity} />
                      <span className="health-incident-name">
                        <strong>{incident.title}</strong>
                        <small>
                          {incident.affectedComponents.join(', ')} · started{' '}
                          {formatDateTime(incident.startedAt)}
                          {incident.alertCount ? ` · ${incident.alertCount} linked alerts` : ''}
                        </small>
                      </span>
                      <IncidentStatusBadge status={incident.status} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="health-incident-detail-title" className="pum-directory-card">
            <div className="pum-form-heading">
              <div>
                <h2 id="health-incident-detail-title">
                  {incidentDetail ? incidentDetail.incident.title : 'Incident detail'}
                </h2>
                <span>
                  {incidentDetail
                    ? `${incidentDetail.incident.status} · owner ${incidentDetail.incident.ownerEmail || 'unassigned'}`
                    : 'Select an incident to view its timeline and update its status.'}
                </span>
              </div>
              {incidentDetail && (
                <button
                  className="pum-secondary-button"
                  onClick={() => {
                    setIncidentDetail(null)
                    setIncidentEdit(null)
                  }}
                  type="button"
                >
                  Close
                </button>
              )}
            </div>

            {incidentDetail && incidentEdit ? (
              <>
                <form className="health-form-grid" onSubmit={updateIncident}>
                  <label>
                    Status
                    <select
                      onChange={(event) =>
                        setIncidentEdit((current) => ({
                          ...current,
                          status: event.target.value,
                        }))
                      }
                      value={incidentEdit.status}
                    >
                      {['investigating', 'identified', 'monitoring', 'resolved'].map(
                        (status) => (
                          <option key={status} value={status}>{status}</option>
                        ),
                      )}
                    </select>
                  </label>
                  <label>
                    Severity
                    <select
                      onChange={(event) =>
                        setIncidentEdit((current) => ({
                          ...current,
                          severity: event.target.value,
                        }))
                      }
                      value={incidentEdit.severity}
                    >
                      {severityLabels.map((severity) => (
                        <option key={severity} value={severity}>{severity}</option>
                      ))}
                    </select>
                  </label>
                  <label className="health-form-wide">
                    Customer impact summary
                    <textarea
                      maxLength={2000}
                      onChange={(event) =>
                        setIncidentEdit((current) => ({
                          ...current,
                          impactSummary: event.target.value,
                        }))
                      }
                      rows={2}
                      value={incidentEdit.impactSummary}
                    />
                  </label>
                  <label className="health-form-wide">
                    Internal notes
                    <textarea
                      maxLength={4000}
                      onChange={(event) =>
                        setIncidentEdit((current) => ({
                          ...current,
                          internalNotes: event.target.value,
                        }))
                      }
                      rows={3}
                      value={incidentEdit.internalNotes}
                    />
                  </label>
                  <div className="health-form-wide health-inline-actions">
                    <button
                      className="pum-primary-button"
                      disabled={busy === 'update-incident'}
                      type="submit"
                    >
                      {busy === 'update-incident' ? 'Saving…' : 'Save incident'}
                    </button>
                  </div>
                </form>

                <div className="health-link-alert">
                  <h3>Link an alert</h3>
                  {unlinkedAlerts.length === 0 ? (
                    <p>No unlinked active alerts.</p>
                  ) : (
                    <div className="health-inline-actions">
                      <select
                        onChange={(event) => setLinkAlertId(event.target.value)}
                        value={linkAlertId}
                      >
                        <option value="">Choose an alert…</option>
                        {unlinkedAlerts.map((alert) => (
                          <option key={alert.id} value={alert.id}>
                            [{alert.severity}] {alert.summary}
                          </option>
                        ))}
                      </select>
                      <button
                        className="pum-secondary-button"
                        disabled={!linkAlertId || Boolean(busy)}
                        onClick={linkAlert}
                        type="button"
                      >
                        Link
                      </button>
                    </div>
                  )}
                </div>

                <div className="health-detail-section">
                  <h3>Linked alerts</h3>
                  {incidentDetail.alerts.length === 0 ? (
                    <p>No alerts are linked to this incident.</p>
                  ) : (
                    <ul className="health-mini-list">
                      {incidentDetail.alerts.map((alert) => (
                        <li key={alert.id}>
                          <SeverityBadge severity={alert.severity} />
                          <span>{alert.summary}</span>
                          <span className={`health-alert-state health-alert-state-${alert.state}`}>
                            {alert.state}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="health-detail-section">
                  <h3>Timeline</h3>
                  <ul className="health-timeline">
                    {incidentDetail.events.map((event) => (
                      <li key={event.id}>
                        <div>
                          <strong>{formatEventType(event.eventType)}</strong>
                          <small>
                            {event.actorEmail || 'System'} · {formatDateTime(event.occurredAt)}
                          </small>
                          <p>{event.summary}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </>
            ) : (
              <form className="health-form-grid" onSubmit={createIncident}>
                <label className="health-form-wide">
                  Title
                  <input
                    maxLength={200}
                    onChange={(event) =>
                      setIncidentForm((current) => ({ ...current, title: event.target.value }))
                    }
                    required
                    value={incidentForm.title}
                  />
                </label>
                <label>
                  Severity
                  <select
                    onChange={(event) =>
                      setIncidentForm((current) => ({
                        ...current,
                        severity: event.target.value,
                      }))
                    }
                    value={incidentForm.severity}
                  >
                    {severityLabels.map((severity) => (
                      <option key={severity} value={severity}>{severity}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Status
                  <select
                    onChange={(event) =>
                      setIncidentForm((current) => ({
                        ...current,
                        status: event.target.value,
                      }))
                    }
                    value={incidentForm.status}
                  >
                    {['investigating', 'identified', 'monitoring'].map((status) => (
                      <option key={status} value={status}>{status}</option>
                    ))}
                  </select>
                </label>
                <label className="health-form-wide">
                  Affected components
                  <select
                    multiple
                    onChange={(event) =>
                      setIncidentForm((current) => ({
                        ...current,
                        affectedComponents: Array.from(
                          event.target.selectedOptions,
                          (option) => option.value,
                        ),
                      }))
                    }
                    required
                    value={incidentForm.affectedComponents}
                  >
                    {components.map((component) => (
                      <option key={component.key} value={component.key}>
                        {component.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="health-form-wide">
                  Customer impact summary
                  <textarea
                    maxLength={2000}
                    onChange={(event) =>
                      setIncidentForm((current) => ({
                        ...current,
                        impactSummary: event.target.value,
                      }))
                    }
                    rows={2}
                    value={incidentForm.impactSummary}
                  />
                </label>
                <label className="health-form-wide">
                  Internal notes
                  <textarea
                    maxLength={4000}
                    onChange={(event) =>
                      setIncidentForm((current) => ({
                        ...current,
                        internalNotes: event.target.value,
                      }))
                    }
                    rows={3}
                    value={incidentForm.internalNotes}
                  />
                </label>
                <div className="health-form-wide">
                  <button
                    className="pum-primary-button"
                    disabled={busy === 'create-incident'}
                    type="submit"
                  >
                    {busy === 'create-incident' ? 'Opening…' : 'Open incident'}
                  </button>
                </div>
              </form>
            )}
          </section>
        </div>
      ) : (
        <div className="health-overview-grid">
          <section aria-labelledby="health-maintenance-title" className="pum-directory-card">
            <div className="pum-form-heading">
              <div>
                <h2 id="health-maintenance-title">Maintenance windows</h2>
                <span>
                  Customer-facing text is separate from internal notes. Expired windows no
                  longer override component state.
                </span>
              </div>
              <span>{windows.length} recent</span>
            </div>
            {windows.length === 0 ? (
              <p className="pum-info">No maintenance windows have been scheduled.</p>
            ) : (
              <ul className="health-window-list">
                {windows.map((window) => (
                  <li className={window.isActive ? 'is-active' : ''} key={window.id}>
                    <div className="health-window-heading">
                      <div>
                        <strong>{window.publicMessage}</strong>
                        <small>
                          {window.componentKeys.join(', ')} ·{' '}
                          {formatDateTime(window.startsAt)} → {formatDateTime(window.endsAt)}
                        </small>
                      </div>
                      <span className={`health-window-status health-window-status-${window.status}`}>
                        {window.isActive ? 'active' : window.status}
                      </span>
                    </div>
                    {window.internalNotes && (
                      <p className="health-window-notes">{window.internalNotes}</p>
                    )}
                    <div className="health-inline-actions">
                      <small>Audience: {window.notificationAudience.replaceAll('_', ' ')}</small>
                      {['scheduled', 'active'].includes(window.status) && (
                        <>
                          <button
                            className="pum-secondary-button"
                            disabled={busy === `window:${window.id}`}
                            onClick={() => updateMaintenanceWindow(window.id, 'completed')}
                            type="button"
                          >
                            Complete
                          </button>
                          <button
                            className="pum-secondary-button"
                            disabled={busy === `window:${window.id}`}
                            onClick={() => updateMaintenanceWindow(window.id, 'cancelled')}
                            type="button"
                          >
                            Cancel
                          </button>
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="health-maintenance-form-title" className="pum-directory-card">
            <div className="pum-form-heading">
              <div>
                <h2 id="health-maintenance-form-title">Schedule maintenance</h2>
                <span>Scheduling and cancellation are audited.</span>
              </div>
            </div>
            <form className="health-form-grid" onSubmit={createMaintenance}>
              <label className="health-form-wide">
                Affected components
                <select
                  multiple
                  onChange={(event) =>
                    setMaintenanceForm((current) => ({
                      ...current,
                      componentKeys: Array.from(
                        event.target.selectedOptions,
                        (option) => option.value,
                      ),
                    }))
                  }
                  required
                  value={maintenanceForm.componentKeys}
                >
                  {components.map((component) => (
                    <option key={component.key} value={component.key}>
                      {component.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Starts
                <input
                  onChange={(event) =>
                    setMaintenanceForm((current) => ({
                      ...current,
                      startsAt: event.target.value,
                    }))
                  }
                  required
                  type="datetime-local"
                  value={maintenanceForm.startsAt}
                />
              </label>
              <label>
                Ends
                <input
                  onChange={(event) =>
                    setMaintenanceForm((current) => ({
                      ...current,
                      endsAt: event.target.value,
                    }))
                  }
                  required
                  type="datetime-local"
                  value={maintenanceForm.endsAt}
                />
              </label>
              <label className="health-form-wide">
                Customer-facing message
                <textarea
                  maxLength={1000}
                  onChange={(event) =>
                    setMaintenanceForm((current) => ({
                      ...current,
                      publicMessage: event.target.value,
                    }))
                  }
                  required
                  rows={2}
                  value={maintenanceForm.publicMessage}
                />
              </label>
              <label className="health-form-wide">
                Internal notes
                <textarea
                  maxLength={2000}
                  onChange={(event) =>
                    setMaintenanceForm((current) => ({
                      ...current,
                      internalNotes: event.target.value,
                    }))
                  }
                  rows={2}
                  value={maintenanceForm.internalNotes}
                />
              </label>
              <label>
                Notification audience
                <select
                  onChange={(event) =>
                    setMaintenanceForm((current) => ({
                      ...current,
                      notificationAudience: event.target.value,
                    }))
                  }
                  value={maintenanceForm.notificationAudience}
                >
                  <option value="none">None</option>
                  <option value="platform_staff">Platform staff</option>
                  <option value="affected_organizations">Affected organizations</option>
                  <option value="all_organizations">All organizations</option>
                </select>
              </label>
              <div className="health-form-wide">
                <button
                  className="pum-primary-button"
                  disabled={busy === 'create-maintenance'}
                  type="submit"
                >
                  {busy === 'create-maintenance' ? 'Scheduling…' : 'Schedule window'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  )
}

function ComponentsTab({
  busy,
  componentDetail,
  components,
  onClose,
  onOpen,
  selectedComponentKey,
}) {
  return (
    <>
      <section aria-labelledby="health-component-grid-title" className="pum-directory-card">
        <div className="pum-form-heading">
          <div>
            <h2 id="health-component-grid-title">Components</h2>
            <span>
              Select a component for recent checks, metric series, alerts, and incidents.
            </span>
          </div>
        </div>
        <div className="health-component-grid">
          {components.map((component) => (
            <button
              className={`health-component-card${selectedComponentKey === component.key ? ' is-selected' : ''}`}
              key={component.key}
              onClick={() => onOpen(component.key)}
              type="button"
            >
              <span className={`health-dot health-dot-${component.state}`} />
              <strong>{component.name}</strong>
              <small>{component.criticality} criticality · {component.ownerTeam}</small>
              <StateBadge state={component.state} />
              <p>{component.explanation}</p>
            </button>
          ))}
        </div>
      </section>

      {componentDetail && (
        <section aria-labelledby="health-component-detail-title" className="pum-profile">
          <div className="pum-profile-heading">
            <div>
              <p className="admin-eyebrow">Component detail</p>
              <h2 id="health-component-detail-title">
                {componentDetail.component.name}
              </h2>
              <p>{componentDetail.component.explanation}</p>
            </div>
            <button className="pum-secondary-button" onClick={onClose} type="button">
              Close
            </button>
          </div>

          <dl className="health-kv health-kv-inline">
            <div>
              <dt>State</dt>
              <dd><StateBadge state={componentDetail.component.state} /></dd>
            </div>
            <div>
              <dt>Criticality</dt>
              <dd>{componentDetail.component.criticality}</dd>
            </div>
            <div>
              <dt>Owner team</dt>
              <dd>{componentDetail.component.ownerTeam}</dd>
            </div>
            <div>
              <dt>Last checked</dt>
              <dd>{formatDateTime(componentDetail.component.lastCheckedAt)}</dd>
            </div>
            <div>
              <dt>Latency</dt>
              <dd>{formatNumber(componentDetail.component.latencyMs, ' ms')}</dd>
            </div>
            <div>
              <dt>Detail code</dt>
              <dd><code>{componentDetail.component.safeDetailCode}</code></dd>
            </div>
          </dl>

          <div className="health-detail-section">
            <h3>Impacted capabilities</h3>
            <p>{componentDetail.component.impactedCapabilities.join(', ')}</p>
          </div>

          <div className="health-detail-section">
            <h3>Recent checks</h3>
            {componentDetail.checks.length === 0 ? (
              <p>No checks recorded.</p>
            ) : (
              <div className="health-table-scroll">
                <table className="health-table">
                  <thead>
                    <tr>
                      <th scope="col">Checked</th>
                      <th scope="col">State</th>
                      <th scope="col">Latency</th>
                      <th scope="col">Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {componentDetail.checks.slice(0, 30).map((check, index) => (
                      <tr key={`${check.checkedAt}-${index}`}>
                        <td>{formatDateTime(check.checkedAt)}</td>
                        <td><StateBadge state={check.state} /></td>
                        <td>{formatNumber(check.latencyMs, ' ms')}</td>
                        <td><code>{check.safeDetailCode}</code></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="health-detail-section">
            <h3>Metric series (24 hours)</h3>
            {componentDetail.metrics.length === 0 ? (
              <p>No metric samples have been recorded for this component.</p>
            ) : (
              <div className="health-table-scroll">
                <table className="health-table">
                  <thead>
                    <tr>
                      <th scope="col">Metric</th>
                      <th scope="col">Period start</th>
                      <th scope="col">Value</th>
                      <th scope="col">Unit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {componentDetail.metrics.slice(0, 60).map((metric, index) => (
                      <tr key={`${metric.metricKey}-${metric.periodStart}-${index}`}>
                        <td>{metric.metricKey}</td>
                        <td>{formatDateTime(metric.periodStart)}</td>
                        <td>{formatNumber(Number(metric.aggregateValue))}</td>
                        <td>{metric.unit}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="health-detail-grid">
            <div className="health-detail-section">
              <h3>Alerts</h3>
              {componentDetail.alerts.length === 0 ? (
                <p>No alerts recorded.</p>
              ) : (
                <ul className="health-mini-list">
                  {componentDetail.alerts.slice(0, 10).map((alert) => (
                    <li key={alert.id}>
                      <SeverityBadge severity={alert.severity} />
                      <span>{alert.summary}</span>
                      <span className={`health-alert-state health-alert-state-${alert.state}`}>
                        {alert.state}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="health-detail-section">
              <h3>Incidents</h3>
              {componentDetail.incidents.length === 0 ? (
                <p>No incidents reference this component.</p>
              ) : (
                <ul className="health-mini-list">
                  {componentDetail.incidents.map((incident) => (
                    <li key={incident.id}>
                      <SeverityBadge severity={incident.severity} />
                      <span>{incident.title}</span>
                      <IncidentStatusBadge status={incident.status} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="health-detail-section">
            <h3>Maintenance windows</h3>
            {componentDetail.maintenanceWindows.length === 0 ? (
              <p>No maintenance windows reference this component.</p>
            ) : (
              <ul className="health-mini-list">
                {componentDetail.maintenanceWindows.map((window) => (
                  <li key={window.id}>
                    <span>{formatDateTime(window.startsAt)} → {formatDateTime(window.endsAt)}</span>
                    <span className={`health-window-status health-window-status-${window.status}`}>
                      {window.status}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {busy === 'component' && <p className="pum-info">Refreshing component detail…</p>}
        </section>
      )}
    </>
  )
}

export default SystemHealth
