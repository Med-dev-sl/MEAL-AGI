import { useCallback, useEffect, useState } from 'react'
import './OrganizationAiAssistant.css'

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
  })
  let result
  try {
    result = await response.json()
  } catch {
    throw new Error('The AI service returned an unreadable response.')
  }
  if (!response.ok) {
    const error = new Error(result.error ?? 'The AI request failed.')
    error.status = response.status
    throw error
  }
  return result
}

async function mutate(path, method, body) {
  const { csrfToken } = await requestJson('/api/auth/csrf')
  return requestJson(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken,
      'Idempotency-Key': window.crypto.randomUUID(),
    },
    body: JSON.stringify(body),
  })
}

const accessReasonLabels = {
  feature_not_enabled: 'AI assistance is not enabled for this environment or organization rollout.',
  platform_ai_disabled: 'AI is disabled by the platform.',
  policy_not_active: 'There is no active AI policy.',
  provider_model_not_approved: 'There is no approved model for this environment.',
  provider_connection_not_active: 'The local AI provider connection is not active.',
  plan_not_entitled: 'Your organization plan does not include AI-assisted features.',
  organization_not_opted_in: 'An organization owner has not enabled AI processing.',
  consent_policy_outdated: 'Your organization needs to review the current AI policy.',
  task_not_allowed_by_policy: 'This task is not allowed by the active AI policy.',
  task_not_supported_by_model: 'The approved model does not support this task.',
  user_not_authorized: 'Only the organization owner can use this workspace.',
}

function OrganizationAiAssistant() {
  const [settings, setSettings] = useState(null)
  const [taskType, setTaskType] = useState('review_summary')
  const [narrative, setNarrative] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [output, setOutput] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [loading, setLoading] = useState(true)

  const loadSettings = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setSettings(await requestJson('/api/v1/organization/ai-settings'))
    } catch (loadError) {
      setError(loadError.message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(loadSettings, 0)
    return () => window.clearTimeout(timer)
  }, [loadSettings])

  async function updateOptIn(enabled) {
    setBusy(enabled ? 'enable' : 'disable')
    setError('')
    try {
      const result = await mutate('/api/v1/organization/ai-settings', 'PUT', {
        organizationId: settings.organization.id,
        enabled,
        reason: enabled
          ? 'Organization owner enabled local Ollama AI after reviewing the consent notice.'
          : 'Organization owner disabled AI processing for this workspace.',
      })
      setSettings(result.settings)
      setOutput(null)
      setConfirmed(false)
    } catch (updateError) {
      setError(updateError.message)
    } finally {
      setBusy('')
    }
  }

  async function submitNarrative(event) {
    event.preventDefault()
    setBusy('inference')
    setError('')
    setOutput(null)
    try {
      const result = await mutate('/api/v1/organization/ai-inference', 'POST', {
        organizationId: settings.organization.id,
        taskType,
        narrative,
        confirmApprovedNarrative: confirmed,
      })
      setOutput(result)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy('')
    }
  }

  if (loading) {
    return <p className="pum-info" role="status">Loading workspace AI settings…</p>
  }

  if (!settings) {
    return (
      <main className="organization-ai-assistant">
        <a className="organization-ai-back" href="/">Back to MEAL AGI</a>
        <h1>Workspace AI assistant</h1>
        <p className="pum-error" role="alert">{error}</p>
        {error.includes('Sign in is required') && (
          <a className="pum-primary-button" href="/login">Sign in</a>
        )}
      </main>
    )
  }

  const reasons = settings.effective.reasons ?? []
  const isEnabled = settings.settings.enabled

  return (
    <main className="organization-ai-assistant">
      <a className="organization-ai-back" href="/">Back to MEAL AGI</a>
      <header>
        <p className="admin-eyebrow">Organization workspace</p>
        <h1>AI-assisted narrative review</h1>
        <p>{settings.organization.displayName}</p>
      </header>

      <section className="organization-ai-panel">
        <h2>Local processing and safeguards</h2>
        <p>
          Approved narrative text is processed by the organization’s local
          Ollama model. MEAL AGI does not save the submitted text or generated
          response. Usage metadata is recorded for audit and service monitoring.
        </p>
        <ul>
          <li>Do not submit names, direct identifiers, safeguarding cases, restricted feedback, or authentication data.</li>
          <li>Use only text approved for AI processing under your organization’s policy.</li>
          <li>Every result is a draft and requires qualified human review before use.</li>
        </ul>
        <p>
          Model: {settings.providerModel?.displayName ?? 'Not available'}
          {' · '}Environment: {settings.environment}
          {' · '}Policy: {settings.policy ? `v${settings.policy.version}` : 'not active'}
        </p>
        {reasons.length > 0 && (
          <div className="organization-ai-blockers" role="status">
            <strong>AI processing status</strong>
            <ul>
              {reasons.map((reason) => (
                <li key={reason}>{accessReasonLabels[reason] ?? reason}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {error && <p className="pum-error" role="alert">{error}</p>}

      {isEnabled ? (
        <>
          <form className="organization-ai-panel" onSubmit={submitNarrative}>
            <h2>Prepare a draft</h2>
            <label>
              Task
              <select
                onChange={(event) => {
                  setTaskType(event.target.value)
                  setOutput(null)
                }}
                value={taskType}
              >
                <option value="review_summary">Summarize approved narrative</option>
                <option value="draft_finding">Draft a finding from approved narrative</option>
              </select>
            </label>
            <label>
              Approved narrative
              <textarea
                maxLength={2000}
                minLength={1}
                onChange={(event) => {
                  setNarrative(event.target.value)
                  setConfirmed(false)
                  setOutput(null)
                }}
                required
                rows={8}
                value={narrative}
              />
            </label>
            <label className="organization-ai-confirm">
              <input
                checked={confirmed}
                onChange={(event) => setConfirmed(event.target.checked)}
                type="checkbox"
              />
              I confirm this contains only approved narrative and excludes direct identifiers, safeguarding cases, restricted feedback, and authentication data.
            </label>
            <button
              className="pum-primary-button"
              disabled={!settings.effective.allowed || !confirmed || Boolean(busy)}
              type="submit"
            >
              {busy === 'inference' ? 'Processing locally…' : 'Generate draft'}
            </button>
          </form>

          {output && (
            <section className="organization-ai-panel" aria-live="polite">
              <h2>Draft output</h2>
              {output.output.summary && <p>{output.output.summary}</p>}
              {output.output.finding && <p><strong>Draft finding:</strong> {output.output.finding}</p>}
              {output.output.keyPoints?.length > 0 && (
                <ul>{output.output.keyPoints.map((item, index) => <li key={index}>{item}</li>)}</ul>
              )}
              {output.output.sources?.length > 0 && (
                <div><strong>Sources from the narrative</strong><ul>{output.output.sources.map((item, index) => <li key={index}>{item}</li>)}</ul></div>
              )}
              {output.output.caveats?.length > 0 && (
                <div><strong>Caveats</strong><ul>{output.output.caveats.map((item, index) => <li key={index}>{item}</li>)}</ul></div>
              )}
              <p className="organization-ai-human-review">
                Human review required. This is not a verified finding.
              </p>
            </section>
          )}

          <button
            className="pum-secondary-button"
            disabled={Boolean(busy)}
            onClick={() => updateOptIn(false)}
            type="button"
          >
            {busy === 'disable' ? 'Disabling…' : 'Disable AI for this workspace'}
          </button>
        </>
      ) : (
        <section className="organization-ai-panel">
          <h2>Enable local AI processing</h2>
          <p>
            An organization owner must opt in before any narrative is sent to
            the local Ollama model. Your plan and platform policy must also
            permit AI-assisted features.
          </p>
          <button
            className="pum-primary-button"
            disabled={
              !settings.entitlement.planEntitled ||
              !settings.providerModel ||
              !settings.effective.providerConnectionActive ||
              Boolean(busy)
            }
            onClick={() => updateOptIn(true)}
            type="button"
          >
            {busy === 'enable' ? 'Enabling…' : 'Enable AI for this workspace'}
          </button>
        </section>
      )}
    </main>
  )
}

export default OrganizationAiAssistant
