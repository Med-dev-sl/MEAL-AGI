import { useState } from 'react'

const entitlementOptions = {
  custom_form_builder: 'Custom form builder',
  offline_field_app: 'Offline field app',
  indicator_dashboards: 'Indicator dashboards',
  ai_assisted_draft_briefs: 'AI-assisted draft briefs',
  organization_custom_roles: 'Organization custom roles',
  advanced_exports: 'Advanced exports',
}

const meterOptions = {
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

const policyOptions = [
  ['observe', 'Observe only'],
  ['warn', 'Warn at configured thresholds'],
  ['restrict_new_usage', 'Restrict new usage'],
  ['allow_overage', 'Allow overage for review'],
]

function initialValues(plan) {
  const entitlements = plan?.entitlements ?? {}
  const currentLimits = plan?.limits ?? {}
  return {
    name: plan?.name ?? '',
    description: plan?.description ?? '',
    internalNotes: plan?.internalNotes ?? '',
    effectiveFrom: plan?.effectiveFrom
      ? String(plan.effectiveFrom).slice(0, 10)
      : new Date().toISOString().slice(0, 10),
    entitlements: Object.fromEntries(
      Object.keys(entitlementOptions).map((key) => [key, entitlements[key] === true]),
    ),
    limits: Object.fromEntries(
      Object.entries(meterOptions).map(([key, definition]) => {
        const meter = currentLimits[key] ?? {}
        return [
          key,
          {
            limit:
              meter.limit === null || meter.limit === undefined
                ? ''
                : String(meter.limit),
            policy: key === 'ai_jobs' ? 'observe' : meter.policy ?? 'observe',
            warningThresholds: (meter.warningThresholds ?? []).join(', '),
            unit: definition.unit,
            period: definition.period,
          },
        ]
      }),
    ),
  }
}

function PlanEditor({ onCancel, onSaved, plan }) {
  const [values, setValues] = useState(() => initialValues(plan))
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const isNewPlan = !plan

  function updateMeter(meterKey, field, value) {
    setValues((current) => ({
      ...current,
      limits: {
        ...current.limits,
        [meterKey]: { ...current.limits[meterKey], [field]: value },
      },
    }))
  }

  function makePayload() {
    const limits = Object.fromEntries(
      Object.entries(values.limits).map(([key, meter]) => {
        const limit = meter.limit.trim()
        const thresholds = meter.warningThresholds
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean)
          .map(Number)
        return [
          key,
          {
            limit: limit ? Number(limit) : null,
            policy: key === 'ai_jobs' ? 'observe' : meter.policy,
            warningThresholds: thresholds,
          },
        ]
      }),
    )
    return {
      ...(isNewPlan ? { name: values.name.trim() } : {}),
      description: values.description.trim(),
      internalNotes: values.internalNotes.trim(),
      effectiveFrom: values.effectiveFrom,
      entitlements: values.entitlements,
      limits,
      ...(plan ? { expectedVersion: plan.versionCount ?? plan.version } : {}),
    }
  }

  async function submit(event) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      const csrfResponse = await fetch('/api/auth/csrf', {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      if (!csrfResponse.ok) throw new Error('Could not start a secure plan update.')
      const { csrfToken } = await csrfResponse.json()
      const response = await fetch(
        isNewPlan
          ? '/api/v1/platform/plans'
          : `/api/v1/platform/plans/${plan.id}/versions`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken,
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify(makePayload()),
        },
      )
      const result = await response.json()
      if (!response.ok) {
        throw new Error(result.error ?? 'Could not save this plan.')
      }
      onSaved()
    } catch (submitError) {
      setError(submitError.message || 'Could not save this plan.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section aria-labelledby="plan-editor-title" className="plan-editor">
      <header className="plan-editor-heading">
        <div>
          <p className="admin-eyebrow">
            {isNewPlan ? 'New plan' : `New version of ${plan.name}`}
          </p>
          <h2 id="plan-editor-title">
            {isNewPlan ? 'Create a draft plan' : `Configure version ${(plan.versionCount ?? plan.version ?? 0) + 1}`}
          </h2>
        </div>
        {!isNewPlan && <span className="plan-editor-base-version">Based on version {plan.version}</span>}
      </header>
      <p className="plan-editor-note">
        Plans do not include prices or currencies. Limits default to unspecified
        and observe-only; selecting another policy configures metadata only and
        does not enforce limits until application services support it.
      </p>
      {error && <p className="org-error" role="alert">{error}</p>}

      <form className="plan-editor-form" onSubmit={submit}>
        <fieldset>
          <legend>Plan definition</legend>
          {isNewPlan && (
            <label>
              Plan name
              <input
                maxLength="100"
                onChange={(event) => setValues((current) => ({ ...current, name: event.target.value }))}
                required
                value={values.name}
              />
            </label>
          )}
          <label>
            Description
            <textarea
              maxLength="1000"
              onChange={(event) => setValues((current) => ({ ...current, description: event.target.value }))}
              rows="2"
              value={values.description}
            />
          </label>
          <div className="plan-editor-row">
            <label>
              Effective from
              <input
                onChange={(event) => setValues((current) => ({ ...current, effectiveFrom: event.target.value }))}
                required
                type="date"
                value={values.effectiveFrom}
              />
            </label>
            <label>
              Internal notes <span className="org-optional">Platform staff only</span>
              <textarea
                maxLength="2000"
                onChange={(event) => setValues((current) => ({ ...current, internalNotes: event.target.value }))}
                rows="2"
                value={values.internalNotes}
              />
            </label>
          </div>
        </fieldset>

        <fieldset>
          <legend>Feature entitlements</legend>
          <div className="plan-entitlement-grid">
            {Object.entries(entitlementOptions).map(([key, label]) => (
              <label className="plan-checkbox-row" key={key}>
                <input
                  checked={values.entitlements[key]}
                  onChange={(event) =>
                    setValues((current) => ({
                      ...current,
                      entitlements: {
                        ...current.entitlements,
                        [key]: event.target.checked,
                      },
                    }))
                  }
                  type="checkbox"
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend>Usage meters and limit handling</legend>
          <div className="plan-meter-table">
            <div className="plan-meter-header">
              <span>Meter</span>
              <span>Limit</span>
              <span>Handling policy</span>
              <span>Warning thresholds (%)</span>
            </div>
            {Object.entries(meterOptions).map(([key, meter]) => (
              <div className="plan-meter-row" key={key}>
                <div>
                  <strong>{meter.label}</strong>
                  <span>{meter.unit} · {meter.period === 'snapshot' ? 'Current snapshot' : 'Calendar month'}</span>
                </div>
                <label className="plan-meter-limit">
                  <span className="sr-only">{meter.label} limit</span>
                  <input
                    min="0"
                    onChange={(event) => updateMeter(key, 'limit', event.target.value)}
                    placeholder="Not set"
                    step={key === 'persistent_storage_bytes' ? '1' : 'any'}
                    type="number"
                    value={values.limits[key].limit}
                  />
                </label>
                <label>
                  <span className="sr-only">{meter.label} handling policy</span>
                  <select
                    disabled={key === 'ai_jobs'}
                    onChange={(event) => updateMeter(key, 'policy', event.target.value)}
                    value={key === 'ai_jobs' ? 'observe' : values.limits[key].policy}
                  >
                    {policyOptions.map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <span className="sr-only">{meter.label} warning thresholds</span>
                  <input
                    inputMode="numeric"
                    onChange={(event) => updateMeter(key, 'warningThresholds', event.target.value)}
                    placeholder="e.g. 80, 100"
                    value={values.limits[key].warningThresholds}
                  />
                </label>
              </div>
            ))}
          </div>
          <p className="plan-meter-footnote">
            AI usage is report-only. No application services currently block
            usage based on these limits.
          </p>
        </fieldset>

        <div className="org-form-actions">
          <button className="org-secondary-button" disabled={saving} onClick={onCancel} type="button">
            Cancel
          </button>
          <button className="org-primary-button" disabled={saving} type="submit">
            {saving ? 'Saving draft…' : isNewPlan ? 'Save draft plan' : 'Save new version'}
          </button>
        </div>
      </form>
    </section>
  )
}

export default PlanEditor
