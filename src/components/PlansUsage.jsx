import { useEffect, useMemo, useState } from 'react'
import AdminIcon from './AdminIcon.jsx'
import PlanEditor from './PlanEditor.jsx'
import './PlansUsage.css'

const meterLabels = {
  active_seats: 'Active seats',
  active_projects: 'Active projects',
  accepted_submissions: 'Accepted submissions',
  persistent_storage_bytes: 'Persistent storage',
  ai_jobs: 'AI jobs',
}

const levelPlanNames = [
  'Level 1 - Basic',
  'Level 2 - Standard',
  'Level 3 - Enterprise',
]

function PlansUsage() {
  const [tab, setTab] = useState('plans')
  const [plans, setPlans] = useState([])
  const [organizations, setOrganizations] = useState([])
  const [usage, setUsage] = useState([])
  const [usageAvailable, setUsageAvailable] = useState(false)
  const [loadingPlans, setLoadingPlans] = useState(true)
  const [loadingUsage, setLoadingUsage] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editorPlan, setEditorPlan] = useState(null)
  const [showEditor, setShowEditor] = useState(false)
  const [versions, setVersions] = useState({})
  const [openVersionPlan, setOpenVersionPlan] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [usageFilters, setUsageFilters] = useState({ query: '', meter: '', status: '' })
  const [selectedOrganizationId, setSelectedOrganizationId] = useState('')
  const [organizationPlan, setOrganizationPlan] = useState(null)
  const [loadingOrganizationPlan, setLoadingOrganizationPlan] = useState(false)
  const [assignment, setAssignment] = useState({
    planVersionId: '',
    effectiveFrom: new Date().toISOString().slice(0, 10),
    effectiveTo: '',
    reason: '',
  })
  const [assigning, setAssigning] = useState(false)
  const [creatingLevels, setCreatingLevels] = useState(false)

  const activePlans = useMemo(
    () => plans.filter((plan) => plan.status === 'active' && plan.versionId),
    [plans],
  )
  const hasMissingLevelPlans = useMemo(
    () => levelPlanNames.some((name) => !plans.some((plan) => plan.name === name)),
    [plans],
  )

  useEffect(() => {
    let active = true
    async function loadPlans() {
      setLoadingPlans(true)
      setError('')
      try {
        const [planResponse, organizationResponse] = await Promise.all([
          fetch('/api/v1/platform/plans', {
            credentials: 'same-origin',
            cache: 'no-store',
          }),
          fetch('/api/v1/platform/organizations?page=1&pageSize=50&sort=name&order=asc', {
            credentials: 'same-origin',
            cache: 'no-store',
          }),
        ])
        const [planResult, organizationResult] = await Promise.all([
          planResponse.json(),
          organizationResponse.json(),
        ])
        if (!planResponse.ok) {
          throw new Error(planResult.error ?? 'Could not load plans.')
        }
        if (!organizationResponse.ok) {
          throw new Error(organizationResult.error ?? 'Could not load organizations.')
        }
        if (active) {
          setPlans(planResult.plans)
          setOrganizations(organizationResult.organizations)
        }
      } catch (loadError) {
        if (active) setError(loadError.message || 'Could not load Plans and Usage.')
      } finally {
        if (active) setLoadingPlans(false)
      }
    }
    loadPlans()
    return () => {
      active = false
    }
  }, [refresh])

  useEffect(() => {
    if (tab !== 'usage') return undefined
    let active = true
    const params = new URLSearchParams({
      q: usageFilters.query.trim(),
      meter: usageFilters.meter,
      status: usageFilters.status,
    })
    fetch(`/api/v1/platform/usage?${params}`, {
      credentials: 'same-origin',
      cache: 'no-store',
    })
      .then(async (response) => {
        const result = await response.json()
        if (!response.ok) throw new Error(result.error ?? 'Could not load usage.')
        if (active) {
          setUsage(result.usage)
          setUsageAvailable(result.aggregationAvailable)
        }
      })
      .catch((loadError) => {
        if (active) setError(loadError.message || 'Could not load usage.')
      })
      .finally(() => {
        if (active) setLoadingUsage(false)
      })
    return () => {
      active = false
    }
  }, [tab, usageFilters])

  useEffect(() => {
    if (!selectedOrganizationId) return undefined
    let active = true
    fetch(`/api/v1/platform/organizations/${selectedOrganizationId}/usage`, {
      credentials: 'same-origin',
      cache: 'no-store',
    })
      .then(async (response) => {
        const result = await response.json()
        if (!response.ok) {
          throw new Error(result.error ?? 'Could not load the organization plan.')
        }
        if (active) {
          setOrganizationPlan(result)
          setAssignment((current) => ({
            ...current,
            planVersionId: '',
            effectiveFrom: new Date().toISOString().slice(0, 10),
          }))
        }
      })
      .catch((loadError) => {
        if (active) setError(loadError.message || 'Could not load organization plan.')
      })
      .finally(() => {
        if (active) setLoadingOrganizationPlan(false)
      })
    return () => {
      active = false
    }
  }, [selectedOrganizationId])

  async function getCsrfToken() {
    const response = await fetch('/api/auth/csrf', {
      credentials: 'same-origin',
      cache: 'no-store',
    })
    if (!response.ok) throw new Error('Could not start a secure plan update.')
    return (await response.json()).csrfToken
  }

  async function handlePlanSaved() {
    setShowEditor(false)
    setEditorPlan(null)
    setNotice('Plan draft saved.')
    setLoadingPlans(true)
    setRefresh((current) => current + 1)
  }

  async function createLevelPlans() {
    if (
      !window.confirm(
        'Create the three level plans (Basic, Standard, Enterprise)? Plans with the same names are skipped.',
      )
    ) {
      return
    }
    setCreatingLevels(true)
    setError('')
    setNotice('')
    try {
      const csrfToken = await getCsrfToken()
      const response = await fetch('/api/v1/platform/plans/create-levels', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
          'Idempotency-Key': crypto.randomUUID(),
        },
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not create the level plans.')
      const createdCount = result.created?.length ?? 0
      const skippedCount = result.skipped?.length ?? 0
      setNotice(
        createdCount > 0
          ? `Created ${createdCount} level plan${createdCount === 1 ? '' : 's'}${skippedCount > 0 ? `; ${skippedCount} already existed.` : '.'}`
          : 'All three level plans already exist.',
      )
      setLoadingPlans(true)
      setRefresh((current) => current + 1)
    } catch (requestError) {
      setError(requestError.message || 'Could not create the level plans.')
    } finally {
      setCreatingLevels(false)
    }
  }

  async function activatePlan(plan) {
    if (!plan.versionId) return
    if (!window.confirm(`Activate ${plan.name} version ${plan.version}?`)) return
    setError('')
    setNotice('')
    try {
      const csrfToken = await getCsrfToken()
      const response = await fetch(`/api/v1/platform/plans/${plan.id}/activate`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          versionId: plan.versionId,
          expectedCurrentVersionId: plan.currentVersionId,
        }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not activate this plan.')
      setNotice(`${plan.name} version ${plan.version} is now active.`)
      setLoadingPlans(true)
      setRefresh((current) => current + 1)
    } catch (requestError) {
      setError(requestError.message || 'Could not activate this plan.')
    }
  }

  async function retirePlan(plan) {
    if (!window.confirm(`Retire ${plan.name} for new organization assignments? Existing assignments will remain in place.`)) return
    setError('')
    setNotice('')
    try {
      const csrfToken = await getCsrfToken()
      const response = await fetch(`/api/v1/platform/plans/${plan.id}/retire`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({ expectedCurrentVersionId: plan.currentVersionId }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not retire this plan.')
      setNotice(`${plan.name} is retired for new assignments.`)
      setLoadingPlans(true)
      setRefresh((current) => current + 1)
    } catch (requestError) {
      setError(requestError.message || 'Could not retire this plan.')
    }
  }

  async function toggleVersionHistory(planId) {
    if (openVersionPlan === planId) {
      setOpenVersionPlan('')
      return
    }
    setOpenVersionPlan(planId)
    if (versions[planId]) return
    try {
      const response = await fetch(`/api/v1/platform/plans/${planId}/versions`, {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not load plan versions.')
      setVersions((current) => ({ ...current, [planId]: result.versions }))
    } catch (loadError) {
      setError(loadError.message || 'Could not load plan versions.')
    }
  }

  async function submitAssignment(event) {
    event.preventDefault()
    if (!selectedOrganizationId || !assignment.planVersionId || !organizationPlan) return
    setAssigning(true)
    setError('')
    setNotice('')
    try {
      const csrfToken = await getCsrfToken()
      const response = await fetch(
        `/api/v1/platform/organizations/${selectedOrganizationId}/plan`,
        {
          method: 'PUT',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken,
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify({
            planVersionId: assignment.planVersionId,
            effectiveFrom: assignment.effectiveFrom,
            effectiveTo: assignment.effectiveTo || null,
            reason: assignment.reason,
            expectedCurrentPlanVersionId:
              organizationPlan.organization.planVersionId ?? null,
          }),
        },
      )
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not assign this plan.')
      setNotice(
        `Plan ${result.assignment.status === 'scheduled' ? 'scheduled' : 'assigned'}. Customer notification is not configured.`,
      )
      const refreshed = await fetch(
        `/api/v1/platform/organizations/${selectedOrganizationId}/usage`,
        { credentials: 'same-origin', cache: 'no-store' },
      )
      const refreshedResult = await refreshed.json()
      if (!refreshed.ok) throw new Error(refreshedResult.error ?? 'Plan saved, but the profile refresh failed.')
      setOrganizationPlan(refreshedResult)
      setAssignment((current) => ({ ...current, planVersionId: '', reason: '' }))
      setLoadingPlans(true)
      setRefresh((current) => current + 1)
    } catch (requestError) {
      setError(requestError.message || 'Could not assign this plan.')
    } finally {
      setAssigning(false)
    }
  }

  return (
    <section aria-labelledby="plans-usage-title" className="plans-usage">
      <header className="plans-usage-heading">
        <div>
          <p className="admin-eyebrow">Platform administration</p>
          <h1 id="plans-usage-title">Plans and usage</h1>
          <p>Manage plan entitlements and limits, organization assignments, and aggregated operational usage.</p>
        </div>
        {tab === 'plans' && !showEditor && (
          <div className="plans-heading-actions">
            {hasMissingLevelPlans && (
              <button
                className="org-secondary-button"
                disabled={creatingLevels || loadingPlans}
                onClick={createLevelPlans}
                type="button"
              >
                {creatingLevels ? 'Creating level plans…' : 'Create level plans'}
              </button>
            )}
            <button
              className="org-primary-button"
              onClick={() => {
                setEditorPlan(null)
                setShowEditor(true)
                setError('')
              }}
              type="button"
            >
              <span aria-hidden="true">+</span>
              Create plan
            </button>
          </div>
        )}
      </header>

      <div aria-label="Plans and usage sections" className="plans-tabs" role="tablist">
        <button
          aria-selected={tab === 'plans'}
          className={tab === 'plans' ? 'is-selected' : ''}
          onClick={() => {
            setTab('plans')
            setShowEditor(false)
            setNotice('')
          }}
          role="tab"
          type="button"
        >
          Plan catalog
        </button>
        <button
          aria-selected={tab === 'assignments'}
          className={tab === 'assignments' ? 'is-selected' : ''}
          onClick={() => {
            setTab('assignments')
            setShowEditor(false)
            setNotice('')
          }}
          role="tab"
          type="button"
        >
          Organization assignments
        </button>
        <button
          aria-selected={tab === 'usage'}
          className={tab === 'usage' ? 'is-selected' : ''}
          onClick={() => {
            setTab('usage')
            setShowEditor(false)
            setLoadingUsage(true)
            setNotice('')
          }}
          role="tab"
          type="button"
        >
          Usage overview
        </button>
      </div>

      {notice && <p className="plans-notice" role="status">{notice}</p>}
      {error && <p className="org-error" role="alert">{error}</p>}

      {showEditor ? (
        <PlanEditor
          onCancel={() => {
            setShowEditor(false)
            setEditorPlan(null)
          }}
          onSaved={handlePlanSaved}
          plan={editorPlan}
        />
      ) : tab === 'plans' ? (
        <PlanCatalog
          loading={loadingPlans}
          onActivate={activatePlan}
          onEdit={(plan) => {
            setEditorPlan(plan)
            setShowEditor(true)
            setError('')
          }}
          onRetire={retirePlan}
          onToggleHistory={toggleVersionHistory}
          openVersionPlan={openVersionPlan}
          plans={plans}
          versions={versions}
        />
      ) : tab === 'assignments' ? (
        <AssignmentPanel
          activePlans={activePlans}
          assignment={assignment}
          assigning={assigning}
          loadingOrganizationPlan={loadingOrganizationPlan}
          loadingPlans={loadingPlans}
          onAssignmentChange={(field, value) =>
            setAssignment((current) => ({ ...current, [field]: value }))
          }
          onOrganizationChange={(id) => {
            setSelectedOrganizationId(id)
            setOrganizationPlan(null)
            setLoadingOrganizationPlan(Boolean(id))
            setError('')
          }}
          onSubmit={submitAssignment}
          organizationPlan={organizationPlan}
          organizations={organizations}
          selectedOrganizationId={selectedOrganizationId}
        />
      ) : (
        <UsagePanel
          filters={usageFilters}
          loading={loadingUsage}
          onFilterChange={(key, value) => {
            setLoadingUsage(true)
            setUsageFilters((current) => ({ ...current, [key]: value }))
          }}
          organizations={organizations}
          usage={usage}
          usageAvailable={usageAvailable}
        />
      )}
    </section>
  )
}

function PlanCatalog({
  loading,
  onActivate,
  onEdit,
  onRetire,
  onToggleHistory,
  openVersionPlan,
  plans,
  versions,
}) {
  if (loading) return <p className="plans-empty">Loading plan catalog…</p>
  if (plans.length === 0) {
    return (
      <div className="plans-empty-card">
        <span className="plans-empty-icon"><AdminIcon name="plans" size={22} /></span>
        <h2>No plans created yet</h2>
        <p>Create a draft plan to define feature access and resource limits.</p>
      </div>
    )
  }
  return (
    <div className="plans-card-list">
      {plans.map((plan) => (
        <article className="plan-card" key={plan.id}>
          <div className="plan-card-header">
            <div>
              <span className={`plan-status plan-status-${plan.status}`}>{plan.status}</span>
              <h2>{plan.name}</h2>
              <p>{plan.description || 'No description provided.'}</p>
            </div>
            <div className="plan-card-version">
              <strong>Version {plan.version ?? '—'}</strong>
              <span>{plan.effectiveFrom ? `Effective ${formatDate(plan.effectiveFrom)}` : 'No active version'}</span>
            </div>
          </div>

          <div className="plan-card-metrics">
            <div>
              <span>Assigned organizations</span>
              <strong>{plan.assignedOrganizations ?? 0}</strong>
            </div>
            {Object.entries(meterLabels).map(([key, label]) => {
              const meter = plan.limits?.[key]
              return (
                <div key={key}>
                  <span>{label}</span>
                  <strong>
                    {meter?.limit === null || meter?.limit === undefined
                      ? 'Not set'
                      : `${formatNumber(meter.limit)} ${meter.unit}`}
                  </strong>
                </div>
              )
            })}
          </div>

          <div className="plan-card-actions">
            <button className="plans-link-button" onClick={() => onToggleHistory(plan.id)} type="button">
              {openVersionPlan === plan.id ? 'Hide versions' : `Version history (${plan.versionCount})`}
            </button>
            {plan.status !== 'retired' && (
              <button
                className="org-secondary-button"
                onClick={() => onEdit(plan)}
                type="button"
              >
                {plan.status === 'active' ? 'Create new version' : 'Edit draft'}
              </button>
            )}
            {plan.status === 'draft' && (
              <button
                className="org-primary-button"
                disabled={!plan.versionId}
                onClick={() => onActivate(plan)}
                type="button"
              >
                Activate version
              </button>
            )}
            {plan.status === 'active' && (
              <button className="plans-retire-button" onClick={() => onRetire(plan)} type="button">
                Retire plan
              </button>
            )}
          </div>

          {openVersionPlan === plan.id && (
            <div className="plan-version-list">
              {(versions[plan.id] ?? []).map((version) => (
                <div className="plan-version-row" key={version.id}>
                  <strong>Version {version.version}</strong>
                  <span className={`plan-status plan-status-${version.status}`}>{version.status}</span>
                  <span>Effective {formatDate(version.effectiveFrom)}</span>
                  <span>{version.createdBy}</span>
                  {version.id !== plan.versionId && version.status === 'draft' && (
                    <button
                      className="plans-link-button"
                      onClick={() => onActivate({ ...plan, versionId: version.id, version: version.version })}
                      type="button"
                    >
                      Activate
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </article>
      ))}
    </div>
  )
}

function AssignmentPanel({
  activePlans,
  assignment,
  assigning,
  loadingOrganizationPlan,
  loadingPlans,
  onAssignmentChange,
  onOrganizationChange,
  onSubmit,
  organizationPlan,
  organizations,
  selectedOrganizationId,
}) {
  const selectedPlan = activePlans.find((plan) => plan.versionId === assignment.planVersionId)
  const currentPlan =
    organizationPlan?.organization?.id === selectedOrganizationId
      ? organizationPlan.organization
      : null
  const currentUsagePlan =
    organizationPlan?.organization?.id === selectedOrganizationId
      ? organizationPlan
      : null
  const isDowngrade = Boolean(
    currentPlan?.limits &&
      selectedPlan?.limits &&
      Object.entries(currentPlan.limits).some(([meter, oldLimit]) => {
        const nextLimit = selectedPlan.limits[meter]?.limit
        return oldLimit?.limit != null && nextLimit != null && nextLimit < oldLimit.limit
      }),
  )
  return (
    <div className="assignment-layout">
      <form className="assignment-card" onSubmit={onSubmit}>
        <p className="admin-eyebrow">Plan assignment</p>
        <h2>Assign or schedule a plan</h2>
        <p className="assignment-description">
          Select an organization and preview the current assignment before saving.
        </p>
        <label>
          Organization
          <select
            onChange={(event) => onOrganizationChange(event.target.value)}
            required
            value={selectedOrganizationId}
          >
            <option value="">Select an organization</option>
            {organizations.map((organization) => (
              <option key={organization.id} value={organization.id}>
                {organization.displayName} · {organization.country}
              </option>
            ))}
          </select>
        </label>

        {selectedOrganizationId && (
          <div aria-live="polite" className="assignment-current">
            {loadingOrganizationPlan ? (
              <span>Loading current assignment…</span>
            ) : currentPlan ? (
              <>
                <span>Current plan</span>
                <strong>
                  {currentPlan.planName ?? 'Unassigned'}
                  {currentPlan.planVersion ? ` · v${currentPlan.planVersion}` : ''}
                </strong>
              </>
            ) : (
              <span>No active plan assignment.</span>
            )}
          </div>
        )}

        <label>
          Active plan version
          <select
            disabled={!activePlans.length}
            onChange={(event) => onAssignmentChange('planVersionId', event.target.value)}
            required
            value={assignment.planVersionId}
          >
            <option value="">Choose an active version</option>
            {activePlans.map((plan) => (
              <option key={plan.versionId} value={plan.versionId}>
                {plan.name} · v{plan.version}
              </option>
            ))}
          </select>
        </label>

        <div className="assignment-dates">
          <label>
            Effective from
            <input
              onChange={(event) => onAssignmentChange('effectiveFrom', event.target.value)}
              required
              type="date"
              value={assignment.effectiveFrom}
            />
          </label>
          <label>
            Optional end date
            <input
              onChange={(event) => onAssignmentChange('effectiveTo', event.target.value)}
              type="date"
              value={assignment.effectiveTo}
            />
          </label>
        </div>

        <label>
          Reason for change
          <textarea
            maxLength="1000"
            onChange={(event) => onAssignmentChange('reason', event.target.value)}
            required
            rows="3"
            value={assignment.reason}
          />
        </label>

        {isDowngrade && (
          <p className="assignment-warning" role="alert">
            This plan has lower configured limits. Current usage is not available
            for a downgrade preview; no data will be removed automatically.
          </p>
        )}
        {assignment.effectiveFrom > new Date().toISOString().slice(0, 10) && (
          <p className="assignment-scheduled-note">
            This change will be scheduled. Automatic activation and customer
            notification delivery are not configured yet.
          </p>
        )}
        {!activePlans.length && !loadingPlans && (
          <p className="assignment-warning">
            No active plan versions are available. Create and activate a plan first.
          </p>
        )}
        <button
          className="org-primary-button"
          disabled={
            assigning ||
            loadingOrganizationPlan ||
            !selectedOrganizationId ||
            !activePlans.length
          }
          type="submit"
        >
          {assigning ? 'Saving assignment…' : 'Save plan assignment'}
        </button>
      </form>

      <section aria-labelledby="assignment-meter-title" className="assignment-meter-card">
        <span className="plans-empty-icon"><AdminIcon name="database" size={20} /></span>
        <p className="admin-eyebrow">Current usage</p>
        <h2 id="assignment-meter-title">Usage preview</h2>
        {!currentUsagePlan ? (
          <p>Select an organization to review its plan and measured usage.</p>
        ) : currentUsagePlan.usage.length === 0 ? (
          <p>
            No usage aggregates are available yet. Usage will appear here after
            event collection and aggregation are connected.
          </p>
        ) : (
          <div className="usage-meter-list">
            {currentUsagePlan.usage.map((item) => (
              <div key={`${item.meterKey}-${item.periodStart}`}>
                <span>{meterLabels[item.meterKey] ?? item.meterKey}</span>
                <strong>{formatNumber(item.quantity)}</strong>
                <small>Measured {new Date(item.measuredAt).toLocaleString()}</small>
              </div>
            ))}
          </div>
        )}
        {currentUsagePlan?.planChanges?.length > 0 && (
          <div className="assignment-change-history">
            <strong>Plan change history</strong>
            {currentUsagePlan.planChanges.map((change) => (
              <div key={change.id}>
                <span>
                  {change.oldPlanName
                    ? `${change.oldPlanName} v${change.oldVersion} → `
                    : 'Initial assignment → '}
                  {change.newPlanName} v{change.newVersion}
                </span>
                <small>
                  Effective {new Date(change.effectiveAt).toLocaleDateString()} ·
                  notification {change.notificationStatus.replaceAll('_', ' ')}
                </small>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

function UsagePanel({ filters, loading, onFilterChange, organizations, usage, usageAvailable }) {
  return (
    <div className="usage-section">
      <div className="usage-overview-cards">
        <article>
          <span>Organizations represented</span>
          <strong>{new Set(usage.map((item) => item.organizationId)).size}</strong>
        </article>
        <article>
          <span>Meter records</span>
          <strong>{usage.length}</strong>
        </article>
        <article>
          <span>Organizations in directory</span>
          <strong>{organizations.length}</strong>
        </article>
      </div>
      {!usageAvailable && (
        <p className="usage-not-ready" role="status">
          Usage aggregation is not connected yet. No usage values are inferred
          from organizations, and no records are exposed until a meter has a
          measured aggregate.
        </p>
      )}
      <div className="usage-filter-bar">
        <label>
          <span>Organization search</span>
          <input
            maxLength="120"
            onChange={(event) => onFilterChange('query', event.target.value)}
            placeholder="Search organization or country"
            value={filters.query}
          />
        </label>
        <label>
          <span>Meter</span>
          <select
            onChange={(event) => onFilterChange('meter', event.target.value)}
            value={filters.meter}
          >
            <option value="">All meters</option>
            {Object.entries(meterLabels).map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Organization status</span>
          <select
            onChange={(event) => onFilterChange('status', event.target.value)}
            value={filters.status}
          >
            <option value="">All statuses</option>
            <option value="pending_setup">Pending setup</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
            <option value="closure_scheduled">Closure scheduled</option>
            <option value="closed">Closed</option>
          </select>
        </label>
      </div>
      <div aria-busy={loading} className="org-table-card">
        <div className="org-table-scroll">
          <table className="org-table usage-table">
            <thead>
              <tr>
                <th scope="col">Organization</th>
                <th scope="col">Country</th>
                <th scope="col">Status</th>
                <th scope="col">Plan</th>
                <th scope="col">Meter</th>
                <th scope="col">Measured usage</th>
                <th scope="col">Period</th>
                <th scope="col">Measured at</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td className="org-empty" colSpan="8">Loading usage…</td></tr>
              ) : usage.length === 0 ? (
                <tr>
                  <td className="org-empty" colSpan="8">
                    No usage aggregates match these filters.
                  </td>
                </tr>
              ) : usage.map((item) => (
                <tr key={`${item.organizationId}-${item.meterKey}-${item.periodStart}`}>
                  <td>{item.organizationName}</td>
                  <td>{item.country}</td>
                  <td>{item.organizationStatus}</td>
                  <td>{item.planName ?? 'Unassigned'}</td>
                  <td>{meterLabels[item.meterKey] ?? item.meterKey}</td>
                  <td>{formatNumber(item.quantity)}</td>
                  <td>{item.periodStart ? `${formatDate(item.periodStart)} – ${formatDate(item.periodEnd)}` : 'Current snapshot'}</td>
                  <td>{new Date(item.measuredAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <p className="org-data-note">
        Only account-level meter aggregates are shown. This dashboard does not
        expose submissions, survey answers, feedback, or beneficiary records.
      </p>
    </div>
  )
}

function formatNumber(value) {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(Number(value))
}

function formatDate(value) {
  if (!value) return '—'
  return new Date(`${String(value).slice(0, 10)}T00:00:00`).toLocaleDateString()
}

export default PlansUsage
