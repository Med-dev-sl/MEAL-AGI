import { useCallback, useEffect, useMemo, useState } from 'react'
import Brand from './Brand.jsx'
import OrganizationWorkspaceModules from './OrganizationWorkspaceModules.jsx'
import './OrganizationWorkspace.css'

const meterDefinitions = [
  {
    key: 'active_projects',
    label: 'Active projects',
    icon: 'P',
    description: 'Current project workspace usage',
  },
  {
    key: 'accepted_submissions',
    label: 'Accepted submissions',
    icon: 'D',
    description: 'Submissions recorded for the measured period',
  },
  {
    key: 'active_seats',
    label: 'Team seats',
    icon: 'T',
    description: 'Active workspace seats',
  },
  {
    key: 'persistent_storage_bytes',
    label: 'Storage',
    icon: 'S',
    description: 'Latest measured storage snapshot',
  },
]

const statusLabels = {
  pending_setup: 'Setup in progress',
  active: 'Active workspace',
  suspended: 'Access restricted',
  closure_scheduled: 'Closure scheduled',
  closed: 'Workspace closed',
}

const workspaceNavigation = [
  ['overview', 'Overview', '◫'],
  ['projects', 'Projects', '▧'],
  ['forms', 'Forms & collection', '▤'],
  ['submissions', 'Submissions & quality', '✓'],
  ['indicators', 'Indicators', '◷'],
  ['feedback', 'Feedback', '♡'],
  ['learning', 'Learning & actions', '↗'],
  ['reports', 'Reports', '▥'],
  ['people', 'People & partners', '♧'],
  ['settings', 'Organization settings', '⚙'],
  ['audit', 'Audit history', '◷'],
]

function requestJson(path, options = {}) {
  return fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
  }).then(async (response) => {
    let result
    try {
      result = await response.json()
    } catch {
      throw new Error('The workspace service returned an unreadable response.')
    }
    if (!response.ok) {
      const error = new Error(result.error ?? 'Could not load the workspace.')
      error.status = response.status
      throw error
    }
    return result
  })
}

function formatQuantity(value, meterKey) {
  const quantity = Number(value)
  if (!Number.isFinite(quantity)) return '—'
  if (meterKey === 'persistent_storage_bytes') {
    if (quantity >= 1024 ** 3) return `${(quantity / 1024 ** 3).toFixed(1)} GB`
    if (quantity >= 1024 ** 2) return `${(quantity / 1024 ** 2).toFixed(1)} MB`
    if (quantity >= 1024) return `${(quantity / 1024).toFixed(1)} KB`
    return `${quantity.toLocaleString()} B`
  }
  return quantity.toLocaleString(undefined, { maximumFractionDigits: 1 })
}

function formatPeriod(metric) {
  if (!metric?.periodStart || !metric?.periodEnd) return ''
  const start = new Date(`${metric.periodStart}T00:00:00`)
  const end = new Date(`${metric.periodEnd}T00:00:00`)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return ''
  return `${start.toLocaleDateString()} – ${end.toLocaleDateString()}`
}

function greeting() {
  const hour = new Date().getHours()
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

function readableTextColor(hex) {
  const value = /^#[\da-f]{6}$/i.test(hex) ? hex.slice(1) : '43266B'
  const channels = [0, 2, 4].map((offset) => {
    const channel = Number.parseInt(value.slice(offset, offset + 2), 16) / 255
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4
  })
  const luminance =
    channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
  return luminance > 0.179 ? '#241A2E' : '#FFFFFF'
}

function OrganizationWorkspace() {
  const [workspaces, setWorkspaces] = useState([])
  const [selectedId, setSelectedId] = useState('')
  const [account, setAccount] = useState(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState(null)
  const [signingOut, setSigningOut] = useState(false)
  const [activeModule, setActiveModule] = useState('overview')
  const selectedWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.id === selectedId) ?? workspaces[0],
    [selectedId, workspaces],
  )

  const loadWorkspace = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true)
    else setLoading(true)
    setError(null)
    try {
      const [result, me] = await Promise.all([
        requestJson('/api/v1/organization/workspace'),
        requestJson('/api/auth/me'),
      ])
      setWorkspaces(result.workspaces ?? [])
      setSelectedId((current) =>
        result.workspaces?.some((workspace) => workspace.id === current)
          ? current
          : result.workspaces?.[0]?.id ?? '',
      )
      setAccount(me.user)
    } catch (loadError) {
      setError({
        status: loadError.status ?? 0,
        message: loadError.message,
      })
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => loadWorkspace(), 0)
    return () => window.clearTimeout(timer)
  }, [loadWorkspace])

  async function signOut() {
    setSigningOut(true)
    setError(null)
    try {
      const { csrfToken } = await requestJson('/api/auth/csrf')
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-CSRF-Token': csrfToken },
      })
      if (!response.ok) throw new Error('Could not sign out. Please try again.')
      window.location.assign('/login')
    } catch (requestError) {
      setError({ status: 0, message: requestError.message })
      setSigningOut(false)
    }
  }

  if (loading) {
    return (
      <main className="ngo-workspace ngo-workspace-loading">
        <p role="status">Loading your NGO workspace…</p>
      </main>
    )
  }

  if (!selectedWorkspace) {
    const signedOut = error?.status === 401
    const unlinked = error?.status === 403
    return (
      <main className="ngo-access-page">
        <section className="ngo-access-card">
          <Brand href="/" />
          <p className="ngo-eyebrow">Organization workspace</p>
          <h1>
            {signedOut
              ? 'Sign in to your workspace'
              : unlinked
                ? 'Workspace access isn’t linked yet'
                : 'We couldn’t load your workspace'}
          </h1>
          <p>
            {signedOut
              ? 'Your session may have expired. Sign in with the work email listed as your organization contact.'
              : unlinked
                ? 'Ask your organization owner or platform administrator to add this work email as an owner or operational contact.'
                : error?.message ?? 'No organization workspace is available for this account.'}
          </p>
          {error?.status !== 401 && error?.status !== 403 && (
            <button
              className="ngo-button ngo-button-primary"
              onClick={() => loadWorkspace()}
              type="button"
            >
              Try again
            </button>
          )}
          <a className="ngo-access-link" href="/login">Go to sign in</a>
        </section>
      </main>
    )
  }

  const workspace = selectedWorkspace
  const canManageWorkspace =
    (workspace.contactType === 'owner' && account?.role === 'admin') ||
    workspace.workspaceRole === 'organization_admin'
  const primaryColor = /^#[\da-f]{6}$/i.test(workspace.primaryColor)
    ? workspace.primaryColor
    : '#43266B'
  const accentColor = /^#[\da-f]{6}$/i.test(workspace.accentColor)
    ? workspace.accentColor
    : '#DF896C'
  const logoUrl = workspace.hasLogo
    ? `/api/v1/organization/workspace/${encodeURIComponent(workspace.id)}/logo?v=${encodeURIComponent(workspace.logoUpdatedAt ?? '')}`
    : ''
  const brandStyle = {
    '--ngo-primary': primaryColor,
    '--ngo-primary-contrast': readableTextColor(primaryColor),
    '--ngo-accent': accentColor,
  }
  const planLimits = workspace.limits ?? {}
  const usage = workspace.usage ?? {}
  const hasAiEntitlement =
    workspace.entitlements?.ai_assisted_draft_briefs === true
  const entitlements = Object.entries(workspace.entitlements ?? {})
    .filter(([, enabled]) => enabled === true)
    .map(([key]) => key.replaceAll('_', ' '))
  const usageTimestamps = Object.values(usage)
    .map((metric) => new Date(metric.measuredAt).getTime())
    .filter(Number.isFinite)
  const latestUsageAt = usageTimestamps.length
    ? new Date(Math.max(...usageTimestamps)).toLocaleString()
    : null
  const contactLabel = workspace.contactType === 'owner'
    ? 'Workspace owner'
    : 'Operational contact'

  return (
    <div className="ngo-workspace" style={brandStyle}>
      <aside className="ngo-sidebar">
        <Brand href="/workspace" />
        <div className="ngo-sidebar-organization">
          {logoUrl ? (
            <img alt={`${workspace.displayName} logo`} src={logoUrl} />
          ) : (
            <span aria-hidden="true">
              {workspace.displayName.charAt(0).toUpperCase()}
            </span>
          )}
          <div>
            <strong>{workspace.displayName}</strong>
            <small>{workspace.country}</small>
          </div>
        </div>
        <p className="ngo-sidebar-label">MEAL WORKSPACE</p>
        <nav aria-label="Workspace navigation" className="ngo-nav">
          {workspaceNavigation
            .filter(([id]) =>
              !['settings', 'audit'].includes(id) ||
              canManageWorkspace,
            )
            .map(([id, label, icon]) => (
              <button
                aria-current={activeModule === id ? 'page' : undefined}
                className={activeModule === id ? 'is-active' : ''}
                key={id}
                onClick={() => setActiveModule(id)}
                type="button"
              >
                <span aria-hidden="true">{icon}</span>{label}
              </button>
            ))}
          {workspace.contactType === 'owner' && hasAiEntitlement && (
            <a href="/organization/ai-assistant"><span>✦</span> AI assistant</a>
          )}
        </nav>
        <div className="ngo-sidebar-bottom">
          <div className="ngo-help-card">
            <span className="ngo-help-mark">?</span>
            <strong>Need help?</strong>
            <p>Contact your organization owner or platform administrator for workspace access.</p>
          </div>
          <button
            className="ngo-signout"
            disabled={signingOut}
            onClick={signOut}
            type="button"
          >
            <span aria-hidden="true">↪</span>
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </aside>

      <main className="ngo-main">
        <header className="ngo-topbar">
          <div className="ngo-breadcrumb">
            MEAL AGI <span>/</span> {workspaceNavigation.find(([id]) => id === activeModule)?.[1] ?? 'Workspace'}
          </div>
          <div className="ngo-account">
            <span className="ngo-avatar" aria-hidden="true">
              {(account?.displayName ?? account?.email ?? 'U').charAt(0).toUpperCase()}
            </span>
            <span>
              <strong>{account?.displayName ?? account?.email}</strong>
              <small>{contactLabel}</small>
            </span>
            <button
              aria-label="Refresh workspace"
              className="ngo-refresh"
              disabled={refreshing}
              onClick={() => loadWorkspace(true)}
              type="button"
            >
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
            <button
              className="ngo-topbar-signout"
              disabled={signingOut}
              onClick={signOut}
              type="button"
            >
              {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </header>

        <div className="ngo-content">
          {activeModule !== 'overview' ? (
            <OrganizationWorkspaceModules
              canManage={canManageWorkspace}
              key={activeModule}
              onWorkspaceChange={loadWorkspace}
              section={activeModule}
              workspace={workspace}
            />
          ) : (
            <>
          {error && (
            <p className="ngo-inline-error" role="alert">
              Workspace refresh failed: {error.message}
            </p>
          )}

          {workspaces.length > 1 && (
            <label className="ngo-workspace-switcher">
              Choose a workspace
              <select
                onChange={(event) => setSelectedId(event.target.value)}
                value={workspace.id}
              >
                {workspaces.map((item) => (
                  <option key={item.id} value={item.id}>{item.displayName}</option>
                ))}
              </select>
            </label>
          )}

          <section aria-labelledby="ngo-welcome-title" className="ngo-welcome" id="overview">
            <div className="ngo-welcome-copy">
              <p className="ngo-eyebrow">{greeting()} · {contactLabel}</p>
              <h1 id="ngo-welcome-title">
                {workspace.displayName}
              </h1>
              <p>
                {workspace.legalName ? `${workspace.legalName} · ` : ''}
                {workspace.country}. View your plan and the workspace tools available to your team.
              </p>
              <a className="ngo-button ngo-button-primary" href="#usage">
                View plan &amp; usage <span aria-hidden="true">→</span>
              </a>
            </div>
            <div className="ngo-welcome-art" aria-hidden="true">
              <div className="ngo-art-sun" />
              <div className="ngo-art-hill ngo-art-hill-back" />
              <div className="ngo-art-hill ngo-art-hill-front" />
              <span className="ngo-art-leaf ngo-art-leaf-one" />
              <span className="ngo-art-leaf ngo-art-leaf-two" />
              <span className="ngo-art-seed">M</span>
            </div>
          </section>

          {workspace.status !== 'active' && (
            <section className={`ngo-status-banner is-${workspace.status}`} role="status">
              <strong>{statusLabels[workspace.status] ?? workspace.status}</strong>
              <span>
                {workspace.status === 'pending_setup'
                  ? 'Some workspace features may not be available until setup is complete.'
                  : 'Some workspace features may be unavailable. Contact your platform administrator for support.'}
              </span>
            </section>
          )}

          <section aria-labelledby="ngo-overview-title" className="ngo-section">
            <div className="ngo-section-heading">
              <div>
                <p className="ngo-eyebrow">AT A GLANCE</p>
                <h2 id="ngo-overview-title">Workspace overview</h2>
              </div>
              <span className={`ngo-status-chip is-${workspace.status}`}>
                <span /> {statusLabels[workspace.status] ?? workspace.status}
              </span>
            </div>
            <div className="ngo-metric-grid">
              {meterDefinitions.map((meter) => {
                const measured = usage[meter.key]
                const limit = Number(planLimits[meter.key]?.limit)
                const current = Number(measured?.quantity)
                const progress =
                  measured && Number.isFinite(limit) && limit > 0
                    ? Math.min((current / limit) * 100, 100)
                    : null
                return (
                  <article className="ngo-metric-card" key={meter.key}>
                    <div className="ngo-metric-top">
                      <span className={`ngo-metric-icon is-${meter.key}`}>{meter.icon}</span>
                      {progress !== null && <span className="ngo-meter-percent">{Math.round(progress)}%</span>}
                    </div>
                    <p>{meter.label}</p>
                    <strong>{measured ? formatQuantity(measured.quantity, meter.key) : 'Not measured'}</strong>
                    {progress !== null ? (
                      <div
                        aria-label={`${meter.label} plan usage`}
                        aria-valuemax="100"
                        aria-valuemin="0"
                        aria-valuenow={Math.round(progress)}
                        className="ngo-meter-track"
                        role="progressbar"
                      >
                        <span style={{ width: `${progress}%` }} />
                      </div>
                    ) : (
                      <div className="ngo-meter-unavailable">Waiting for usage reporting</div>
                    )}
                    <small>
                      {measured
                        ? `${meter.description}${formatPeriod(measured) ? ` · ${formatPeriod(measured)}` : ''}`
                        : 'No usage aggregate has been reported yet'}
                    </small>
                  </article>
                )
              })}
            </div>
          </section>

          <div className="ngo-dashboard-grid">
            <section aria-labelledby="ngo-organization-title" className="ngo-panel" id="organization">
              <div className="ngo-panel-heading">
                <div>
                  <p className="ngo-eyebrow">YOUR ACCOUNT</p>
                  <h2 id="ngo-organization-title">Organization</h2>
                </div>
                <span className="ngo-org-monogram">
                  {logoUrl ? (
                    <img alt={`${workspace.displayName} logo`} src={logoUrl} />
                  ) : (
                    workspace.displayName.charAt(0).toUpperCase()
                  )}
                </span>
              </div>
              <h3>{workspace.displayName}</h3>
              {workspace.legalName && (
                <p className="ngo-legal-name">{workspace.legalName}</p>
              )}
              <p className="ngo-country">{workspace.country}</p>
              <dl className="ngo-details">
                <div><dt>Tenant ID</dt><dd>{workspace.id}</dd></div>
                <div><dt>Workspace slug</dt><dd>{workspace.slug}</dd></div>
                <div><dt>Your access</dt><dd>{contactLabel}</dd></div>
                <div><dt>Work email</dt><dd>{workspace.contactEmail}</dd></div>
                <div>
                  <dt>Workspace owner</dt>
                  <dd>
                    {workspace.ownerName ?? '—'}
                    {workspace.ownerEmail ? ` · ${workspace.ownerEmail}` : ''}
                  </dd>
                </div>
                <div>
                  <dt>Operational contact</dt>
                  <dd>
                    {workspace.operationalContactName ?? '—'}
                    {workspace.operationalContactEmail
                      ? ` · ${workspace.operationalContactEmail}`
                      : ''}
                  </dd>
                </div>
                <div>
                  <dt>Workspace created</dt>
                  <dd>{new Date(workspace.createdAt).toLocaleDateString()}</dd>
                </div>
              </dl>
              <div aria-label="Organization brand colors" className="ngo-brand-colors">
                <div>
                  <span style={{ backgroundColor: primaryColor }} />
                  <span>Primary</span>
                  <code>{primaryColor}</code>
                </div>
                <div>
                  <span style={{ backgroundColor: accentColor }} />
                  <span>Accent</span>
                  <code>{accentColor}</code>
                </div>
              </div>
            </section>

            <section aria-labelledby="ngo-plan-title" className="ngo-panel" id="usage">
              <div className="ngo-panel-heading">
                <div>
                  <p className="ngo-eyebrow">PLAN &amp; CAPACITY</p>
                  <h2 id="ngo-plan-title">Your plan</h2>
                </div>
                <span className="ngo-plan-mark">↗</span>
              </div>
              <h3>
                {workspace.planVersionId
                  ? workspace.planName
                  : 'No active plan assigned'}
              </h3>
              {workspace.planVersion && (
                <p className="ngo-country">Version {workspace.planVersion}</p>
              )}
              {workspace.planDescription && <p className="ngo-plan-description">{workspace.planDescription}</p>}
              <div className="ngo-plan-limits">
                {meterDefinitions.map((meter) => {
                  const limit = planLimits[meter.key]?.limit
                  return (
                    <div key={meter.key}>
                      <span>{meter.label}</span>
                      <strong>
                        {limit === undefined || limit === null
                          ? 'Not set'
                          : meter.key === 'persistent_storage_bytes'
                            ? formatQuantity(limit, meter.key)
                            : formatQuantity(limit, meter.key)}
                      </strong>
                    </div>
                  )
                })}
              </div>
              {entitlements.length > 0 && (
                <details className="ngo-entitlements">
                  <summary>{entitlements.length} included capabilities</summary>
                  <ul>{entitlements.map((entitlement) => <li key={entitlement}>{entitlement}</li>)}</ul>
                </details>
              )}
              {!workspace.planVersionId && (
                <p className="ngo-note">
                  Contact your platform administrator to assign an active plan version before accessing plan-based features.
                </p>
              )}
            </section>
          </div>

          <section aria-labelledby="ngo-tools-title" className="ngo-section" id="tools">
            <div className="ngo-section-heading">
              <div>
                <p className="ngo-eyebrow">TOOLS FOR YOUR TEAM</p>
                <h2 id="ngo-tools-title">MEAL workspace</h2>
              </div>
            </div>
            <div className="ngo-tools-grid">
              <article className="ngo-tool-card ngo-tool-ai">
                <span className="ngo-tool-icon">✦</span>
                <div>
                  <span className="ngo-tool-status">
                    {!hasAiEntitlement
                      ? 'Not included in this plan'
                      : workspace.aiOptedIn
                        ? 'Organization opt-in enabled'
                        : 'Optional · owner controlled'}
                  </span>
                  <h3>AI-assisted narrative review</h3>
                  <p>
                    Prepare summaries and draft findings from approved narrative, subject to your plan and platform safeguards.
                  </p>
                  {workspace.contactType === 'owner' && hasAiEntitlement ? (
                    <a href="/organization/ai-assistant">Open AI assistant <span aria-hidden="true">→</span></a>
                  ) : workspace.contactType === 'owner' ? (
                    <span className="ngo-tool-restricted">This feature is not included in the assigned plan</span>
                  ) : (
                    <span className="ngo-tool-restricted">Available to the organization owner</span>
                  )}
                  {workspace.aiJobsLast30Days > 0 && (
                    <small>{workspace.aiJobsLast30Days} job(s) recorded in the last 30 days</small>
                  )}
                </div>
              </article>
              {[
                ['Projects', 'Manage project plans, locations, and delivery dates.', 'projects'],
                ['Data collection', 'Publish forms and review submission quality.', 'forms'],
                ['Indicators', 'Track baselines, targets, and current values.', 'indicators'],
                ['Feedback', 'Record confidential feedback and follow resolution.', 'feedback'],
                ['Learning reviews', 'Capture learning and track follow-up actions.', 'learning'],
                ['Reports', 'Review workspace activity and available exports.', 'reports'],
              ].map(([title, description, module]) => (
                <article className="ngo-tool-card" key={module}>
                  <span className="ngo-tool-icon" aria-hidden="true">↗</span>
                  <div>
                    <span className="ngo-tool-status">Workspace module</span>
                    <h3>{title}</h3>
                    <p>{description}</p>
                    <button onClick={() => setActiveModule(module)} type="button">
                      Open module <span aria-hidden="true">→</span>
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>

          <footer className="ngo-footer">
            <span>MEAL AGI · NGO workspace</span>
            <span>
              {latestUsageAt
                ? `Usage last measured ${latestUsageAt}`
                : 'Usage reporting has not been connected'}
            </span>
          </footer>
            </>
          )}
        </div>
      </main>
    </div>
  )
}

export default OrganizationWorkspace
