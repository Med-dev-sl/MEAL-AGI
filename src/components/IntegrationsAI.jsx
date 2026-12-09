import { useCallback, useEffect, useMemo, useState } from 'react'
import './IntegrationsAI.css'

const taskTypes = ['review_summary', 'draft_finding']
const dataClasses = ['project_metadata', 'approved_narrative', 'indicator_values']
const excludedClasses = [
  'direct_identifiers',
  'safeguarding',
  'restricted_feedback',
  'authentication_data',
]
const tabs = [
  ['connections', 'Connections'],
  ['governance', 'AI governance'],
  ['changes', 'Approvals and history'],
  ['usage', 'AI usage'],
]

function formatDate(value) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString()
}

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
    throw new Error('The integrations service returned an unreadable response.')
  }
  if (!response.ok) {
    const error = new Error(result.error ?? 'The integrations request failed.')
    error.status = response.status
    error.code = result.code
    throw error
  }
  return result
}

async function mutation(path, method, body = {}) {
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

function Status({ value }) {
  return <span className={`iai-status iai-status-${value}`}>{value.replaceAll('_', ' ')}</span>
}

function hasPlatformPermission(user, permission) {
  return (
    user?.role === 'superadmin' ||
    user?.isSuperadmin === true ||
    user?.permissions?.includes(permission) === true
  )
}

function hasAnyPlatformPermission(user, permissions) {
  return permissions.some((permission) => hasPlatformPermission(user, permission))
}

function IntegrationsAI() {
  const [user, setUser] = useState(null)
  const [tab, setTab] = useState('connections')
  const [environment, setEnvironment] = useState(
    import.meta.env.MODE === 'development' ? 'development' : 'production',
  )
  const [integrations, setIntegrations] = useState(null)
  const [aiState, setAiState] = useState(null)
  const [policies, setPolicies] = useState([])
  const [usage, setUsage] = useState(null)
  const [changes, setChanges] = useState([])
  const [audit, setAudit] = useState([])
  const [organizationId, setOrganizationId] = useState('')
  const [organizationAi, setOrganizationAi] = useState(null)
  const [connectionForm, setConnectionForm] = useState({
    providerKey: 'openai',
    environment: 'staging',
    displayName: '',
    endpointUrl: 'https://api.openai.com/v1',
    region: 'us',
    secretProvider: 'vault',
    secretId: '',
    scopes: 'ai.inference,ai.models.read',
    reason: '',
  })
  const [modelForm, setModelForm] = useState({
    providerKey: 'ollama',
    modelKey: '',
    displayName: '',
    region: 'local',
    reason: '',
  })
  const [promptForm, setPromptForm] = useState({
    taskType: 'review_summary',
    templateRef: '',
    reason: '',
  })
  const [policyDraft, setPolicyDraft] = useState('')
  const [policyReason, setPolicyReason] = useState('')
  const [reviewReasons, setReviewReasons] = useState({})
  const [stepUp, setStepUp] = useState(null)
  const [pendingAction, setPendingAction] = useState(null)
  const [stepUpCode, setStepUpCode] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(true)
  const [refreshKey, setRefreshKey] = useState(0)

  const canReadIntegrations = hasAnyPlatformPermission(user, [
    'platform.integrations.read',
    'platform.ai.audit.read',
  ])
  const canReadAi = hasAnyPlatformPermission(user, [
    'platform.ai.settings.read',
    'platform.ai.audit.read',
  ])
  const canManageConnections = hasPlatformPermission(
    user,
    'platform.integrations.manage',
  )
  const canTestConnections = hasPlatformPermission(user, 'platform.integrations.test')
  const canManageAi = hasPlatformPermission(user, 'platform.ai.settings.manage')
  const canManagePrompts = hasPlatformPermission(user, 'platform.ai.prompts.manage')
  const canDisableAi = hasPlatformPermission(user, 'platform.ai.disable')
  const canReadAudit = hasPlatformPermission(user, 'platform.ai.audit.read')
  const canApprove = hasAnyPlatformPermission(user, [
    'platform.integrations.approve',
    'platform.ai.approve',
  ])

  const loadData = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const currentUser = await requestJson('/api/auth/me')
      setUser(currentUser.user)
      const canReadConnections = hasAnyPlatformPermission(currentUser.user, [
        'platform.integrations.read',
        'platform.ai.audit.read',
      ])
      const canReadAiSettings = hasAnyPlatformPermission(currentUser.user, [
        'platform.ai.settings.read',
        'platform.ai.audit.read',
      ])

      const requests = []
      if (canReadConnections) {
        requests.push(
          requestJson(`/api/v1/platform/integrations?environment=${environment}`).then(
            (result) => setIntegrations(result),
          ),
        )
        requests.push(
          requestJson('/api/v1/platform/integrations/change-requests?pageSize=100').then(
            (result) => setChanges(result.changes ?? []),
          ),
        )
      }
      if (canReadAiSettings) {
        requests.push(
          requestJson('/api/v1/platform/ai/state').then((result) => setAiState(result)),
        )
        requests.push(
          requestJson('/api/v1/platform/ai/providers').then((result) => {
            setAiState((current) => ({ ...current, models: result.models ?? [] }))
          }),
        )
        requests.push(
          requestJson('/api/v1/platform/ai/policies').then((result) => {
            setPolicies(result.policies ?? [])
          }),
        )
        requests.push(
          requestJson('/api/v1/platform/ai/usage?days=30').then(setUsage),
        )
      }
      if (hasPlatformPermission(currentUser.user, 'platform.ai.audit.read')) {
        requests.push(
          requestJson('/api/v1/platform/integrations/audit?pageSize=100').then(
            (result) => setAudit(result.events ?? []),
          ),
        )
      }
      await Promise.all(requests)
    } catch (loadError) {
      setError(loadError.message)
    } finally {
      setLoading(false)
    }
  }, [environment])

  useEffect(() => {
    const timer = window.setTimeout(loadData, 0)
    return () => window.clearTimeout(timer)
  }, [loadData, refreshKey])

  const visibleProviders = useMemo(
    () => (integrations?.providers ?? []).filter((provider) => provider.serviceType !== 'identity'),
    [integrations],
  )
  const modelProviders = visibleProviders.filter(
    (provider) => provider.manageable && provider.serviceType === 'ai_inference',
  )

  async function runAction(name, action) {
    setBusy(name)
    setError('')
    setNotice('')
    try {
      await action()
    } catch (actionError) {
      if (actionError.code === 'step_up_required') {
        setPendingAction(() => action)
        try {
          const result = await mutation('/api/v1/platform/integrations/step-up/start', 'POST')
          setStepUp({
            challengeId: result.challengeId,
            destination: result.destination,
          })
          setNotice(`A verification code was sent to ${result.destination}.`)
        } catch (stepError) {
          setError(stepError.message)
        }
      } else {
        setError(actionError.message)
      }
    } finally {
      setBusy('')
    }
  }

  async function verifyStepUp(event) {
    event.preventDefault()
    setBusy('step-up')
    setError('')
    try {
      await mutation('/api/v1/platform/integrations/step-up/verify', 'POST', {
        challengeId: stepUp.challengeId,
        code: stepUpCode,
      })
      const action = pendingAction
      setStepUp(null)
      setStepUpCode('')
      setPendingAction(null)
      if (action) await runAction('retry', action)
    } catch (verifyError) {
      setError(verifyError.message)
    } finally {
      setBusy('')
    }
  }

  async function createConnection(event) {
    event.preventDefault()
    const form = connectionForm
    const authMethod = form.providerKey === 'ollama' ? 'none' : 'api_key'
    const body = {
      providerKey: form.providerKey,
      environment: form.environment,
      displayName: form.displayName,
      authMethod,
      endpointUrl: form.endpointUrl,
      region: form.region,
      ...(authMethod === 'none'
        ? {}
        : {
            secretRef: {
              provider: form.secretProvider,
              secretId: form.secretId,
            },
          }),
      scopes: form.scopes.split(',').map((scope) => scope.trim()).filter(Boolean),
      reason: form.reason,
    }
    await runAction('create-connection', async () => {
      await mutation('/api/v1/platform/integrations', 'POST', body)
      setConnectionForm((current) => ({ ...current, displayName: '', secretId: '', reason: '' }))
      setNotice('Connection draft created. Stored credentials are references only.')
      setRefreshKey((key) => key + 1)
    })
  }

  async function connectionAction(connection, action) {
    await runAction(`${action}-${connection.id}`, async () => {
      const reasons = {
        activate: 'Activate after the safe preflight test passed.',
        disable: 'Disable this integration connection.',
        test: '',
      }
      const result = await mutation(
        `/api/v1/platform/integrations/${connection.id}/${action}`,
        'POST',
        action === 'test' ? {} : { reason: reasons[action] },
      )
      setNotice(
        action === 'test'
          ? result.test.message
          : `Connection ${action === 'activate' ? 'activation requested' : 'disabled'}.`,
      )
      setRefreshKey((key) => key + 1)
    })
  }

  async function registerModel(event) {
    event.preventDefault()
    const form = modelForm
    await runAction('register-model', async () => {
      await mutation('/api/v1/platform/ai/providers', 'POST', {
        providerKey: form.providerKey,
        environment,
        modelKey: form.modelKey,
        displayName: form.displayName,
        region: form.region,
        taskTypes,
        dataClasses:
          form.providerKey === 'ollama'
            ? ['approved_narrative']
            : dataClasses,
        contextLimit: form.providerKey === 'ollama' ? 8192 : 128000,
        outputLimit: form.providerKey === 'ollama' ? 1024 : 4096,
        retentionProfile: 'no_training_no_retention',
        trainingTerms: 'no_training',
        reason: form.reason,
      })
      setModelForm({
        providerKey: 'ollama',
        modelKey: '',
        displayName: '',
        region: 'local',
        reason: '',
      })
      setNotice('Model submitted for independent review. It is not available until approved and activated.')
      setRefreshKey((key) => key + 1)
    })
  }

  async function draftPrompt(event) {
    event.preventDefault()
    const form = promptForm
    const outputSchema = form.taskType === 'draft_finding'
      ? {
          type: 'object',
          required: ['finding', 'evidence', 'recommendation', 'caveats'],
          properties: {
            finding: { type: 'string' },
            evidence: { type: 'array' },
            recommendation: { type: 'string' },
            caveats: { type: 'array' },
          },
        }
      : {
          type: 'object',
          required: ['summary', 'keyPoints', 'caveats'],
          properties: {
            summary: { type: 'string' },
            keyPoints: { type: 'array' },
            caveats: { type: 'array' },
          },
        }
    await runAction('draft-prompt', async () => {
      await mutation('/api/v1/platform/ai/prompts', 'POST', {
        ...form,
        outputSchema,
        reason: form.reason,
      })
      setPromptForm({ taskType: 'review_summary', templateRef: '', reason: '' })
      setNotice('Prompt version drafted and submitted for independent approval.')
      setRefreshKey((key) => key + 1)
    })
  }

  async function draftPolicy(event) {
    event.preventDefault()
    let policy
    try {
      policy = JSON.parse(policyDraft)
    } catch {
      setError('AI policy must be valid JSON.')
      return
    }
    await runAction('draft-policy', async () => {
      await mutation('/api/v1/platform/ai/policies', 'POST', {
        policy,
        reason: policyReason,
      })
      setPolicyReason('')
      setNotice('AI policy submitted for independent review. The active policy is unchanged until approval and activation.')
      setRefreshKey((key) => key + 1)
    })
  }

  async function rotateConnectionSecret(connection) {
    const secretId = window.prompt('New secret-manager reference (not a secret value):')?.trim()
    if (!secretId) return
    const reason = window.prompt('Reason for rotation (at least 10 characters):')?.trim()
    if (!reason || reason.length < 10) {
      setError('A rotation reason of at least 10 characters is required.')
      return
    }
    await runAction(`rotate-${connection.id}`, async () => {
      await mutation(`/api/v1/platform/integrations/${connection.id}/rotate-secret`, 'POST', {
        secretRef: {
          provider: connection.secretRef?.provider ?? 'vault',
          secretId,
        },
        reason,
      })
      setNotice('Secret reference updated. The connection is marked for validation.')
      setRefreshKey((key) => key + 1)
    })
  }

  async function changeReview(change, action) {
    const reason = reviewReasons[change.id]?.trim()
    if (!reason || reason.length < 10) {
      setError('Enter a review reason of at least 10 characters.')
      return
    }
    await runAction(`${action}-${change.id}`, async () => {
      await mutation(
        `/api/v1/platform/integrations/change-requests/${change.id}/${action}`,
        'POST',
        { reason },
      )
      setNotice(action === 'approve' ? 'Change approved by a separate reviewer.' : 'Change activated.')
      setRefreshKey((key) => key + 1)
    })
  }

  async function setGlobalAiDisabled(disabled) {
    const confirmation = disabled ? 'DISABLE AI' : 'ENABLE AI'
    if (!window.confirm(`${confirmation}? This affects all new AI processing requests.`)) return
    const reason = window.prompt('Reason (at least 10 characters):')?.trim()
    if (!reason || reason.length < 10) {
      setError('A reason of at least 10 characters is required.')
      return
    }
    await runAction('global-ai', async () => {
      await mutation('/api/v1/platform/ai/global-disable', 'POST', {
        disabled,
        confirmation,
        reason,
      })
      setNotice(disabled ? 'New AI requests have been globally disabled.' : 'AI processing has been re-enabled.')
      setRefreshKey((key) => key + 1)
    })
  }

  async function loadOrganizationSettings(event) {
    event.preventDefault()
    setError('')
    setOrganizationAi(null)
    try {
      const result = await requestJson(
        `/api/v1/platform/organizations/${encodeURIComponent(organizationId.trim())}/ai-settings`,
      )
      setOrganizationAi(result)
    } catch (settingsError) {
      setError(settingsError.message)
    }
  }

  if (!user && loading) {
    return <p className="pum-info" role="status">Loading integrations and AI settings…</p>
  }

  if (user && !canReadIntegrations && !canReadAi) {
    return <p className="pum-error" role="alert">Your account does not have permission to view integrations or AI settings.</p>
  }

  return (
    <div className="platform-users integrations-ai">
      <header className="platform-users-heading">
        <div>
          <p className="admin-eyebrow">Platform governance</p>
          <h1>Integrations and AI settings</h1>
          <p>
            Approved provider connections, controlled AI policy, opt-in and
            usage. No secrets or NGO project content are displayed here.
          </p>
        </div>
        <div className="iai-header-actions">
          <label>
            Environment
            <select
              onChange={(event) => setEnvironment(event.target.value)}
              value={environment}
            >
              <option value="development">Development</option>
              <option value="staging">Staging</option>
              <option value="production">Production</option>
            </select>
          </label>
          <button
            className="pum-secondary-button"
            disabled={loading || Boolean(busy)}
            onClick={() => setRefreshKey((key) => key + 1)}
            type="button"
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </header>

      <div className="iai-callout" role="note">
        <strong>Local AI runtime</strong>
        <span>
          Ollama inference is available only in the development environment
          through the host-local connection. Other provider checks remain
          configuration preflight only. Customer narrative is not processed
          without an organization owner’s opt-in and an approved model. OIDC
          and MFA are outside this module.
        </span>
      </div>
      {error && <p className="pum-error" role="alert">{error}</p>}
      {notice && <p className="pum-notice" role="status">{notice}</p>}

      {stepUp && (
        <form className="iai-step-up" onSubmit={verifyStepUp}>
          <strong>Re-verify your email for this sensitive operation</strong>
          <span>A time-limited email verification code was sent to {stepUp.destination}. This is email re-verification, not MFA.</span>
          <label>
            Six-digit code
            <input
              autoComplete="one-time-code"
              inputMode="numeric"
              maxLength={6}
              onChange={(event) => setStepUpCode(event.target.value.replace(/\D/g, ''))}
              pattern="\d{6}"
              required
              value={stepUpCode}
            />
          </label>
          <button className="pum-primary-button" disabled={busy === 'step-up'} type="submit">
            {busy === 'step-up' ? 'Verifying…' : 'Verify and continue'}
          </button>
        </form>
      )}

      <nav aria-label="Integrations and AI sections" className="iai-tabs">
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

      {tab === 'connections' && (
        <>
          {integrations && (
            <div className="iai-summary">
              <article><span>Providers</span><strong>{integrations.summary.providers}</strong></article>
              <article><span>Active connections</span><strong>{integrations.summary.active}</strong></article>
              <article><span>Need attention</span><strong>{integrations.summary.attention}</strong></article>
              <article><span>Environment</span><strong>{environment}</strong></article>
            </div>
          )}
          {canManageConnections && (
            <form className="iai-panel" onSubmit={createConnection}>
              <div className="iai-panel-heading">
                <h2>Create a provider connection draft</h2>
                <span>Only reference an existing managed secret; never paste secret values.</span>
              </div>
              <div className="iai-form-grid">
                <label>
                  Provider
                  <select
                    onChange={(event) => setConnectionForm((form) => {
                      const providerKey = event.target.value
                      const isOllama = providerKey === 'ollama'
                      return {
                        ...form,
                        providerKey,
                        environment: isOllama ? 'development' : form.environment,
                        endpointUrl: isOllama
                          ? 'http://host.docker.internal:11434'
                          : providerKey === 'resend'
                            ? 'https://api.resend.com'
                            : 'https://api.openai.com/v1',
                        region: isOllama ? 'local' : 'us',
                        scopes: providerKey === 'resend'
                          ? 'email.send,email.verify'
                          : 'ai.inference,ai.models.read',
                        secretId: isOllama ? '' : form.secretId,
                      }
                    })}
                    value={connectionForm.providerKey}
                  >
                    {visibleProviders.filter((provider) => provider.manageable).map((provider) => (
                      <option key={provider.providerKey} value={provider.providerKey}>{provider.name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Environment
                  <select
                    onChange={(event) => setConnectionForm((form) => ({ ...form, environment: event.target.value }))}
                    value={connectionForm.environment}
                  >
                    <option value="development">Development</option>
                    <option value="staging">Staging</option>
                    <option value="production">Production</option>
                  </select>
                </label>
                <label>
                  Connection name
                  <input
                    maxLength={120}
                    onChange={(event) => setConnectionForm((form) => ({ ...form, displayName: event.target.value }))}
                    required
                    value={connectionForm.displayName}
                  />
                </label>
                <label>
                  Approved endpoint
                  <input
                    onChange={(event) => setConnectionForm((form) => ({ ...form, endpointUrl: event.target.value }))}
                    required
                    type="url"
                    value={connectionForm.endpointUrl}
                  />
                </label>
                <label>
                  Region
                  <input
                    maxLength={80}
                    onChange={(event) => setConnectionForm((form) => ({ ...form, region: event.target.value }))}
                    required
                    value={connectionForm.region}
                  />
                </label>
                {connectionForm.providerKey !== 'ollama' ? (
                  <>
                    <label>
                      Secret manager
                      <select
                        onChange={(event) => setConnectionForm((form) => ({ ...form, secretProvider: event.target.value }))}
                        value={connectionForm.secretProvider}
                      >
                        {['vault', 'aws_secrets_manager', 'azure_key_vault', 'gcp_secret_manager', 'environment'].map((provider) => (
                          <option key={provider} value={provider}>{provider.replaceAll('_', ' ')}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Secret reference
                      <input
                        maxLength={200}
                        onChange={(event) => setConnectionForm((form) => ({ ...form, secretId: event.target.value }))}
                        placeholder="secret-store/path/credential"
                        required
                        value={connectionForm.secretId}
                      />
                    </label>
                  </>
                ) : (
                  <p className="iai-muted">Local Ollama uses no API key. Keep it on the development network.</p>
                )}
                <label>
                  Approved scopes (comma-separated)
                  <input
                    onChange={(event) => setConnectionForm((form) => ({ ...form, scopes: event.target.value }))}
                    required
                    value={connectionForm.scopes}
                  />
                </label>
                <label className="iai-full-width">
                  Change reason
                  <textarea
                    maxLength={1000}
                    minLength={10}
                    onChange={(event) => setConnectionForm((form) => ({ ...form, reason: event.target.value }))}
                    required
                    rows={2}
                    value={connectionForm.reason}
                  />
                </label>
              </div>
              <button className="pum-primary-button" disabled={Boolean(busy)} type="submit">
                {busy === 'create-connection' ? 'Saving…' : 'Save draft'}
              </button>
            </form>
          )}

          <section className="iai-panel">
            <div className="iai-panel-heading">
              <div><h2>Provider catalogue</h2><p>Identity/OIDC and infrastructure are intentionally not configurable here.</p></div>
            </div>
            {visibleProviders.map((provider) => (
              <article className="iai-provider" key={provider.providerKey}>
                <header>
                  <div>
                    <strong>{provider.name}</strong>
                    <span>{provider.serviceType.replaceAll('_', ' ')} · owner: {provider.ownerModule}</span>
                  </div>
                  <span>{provider.manageable ? 'Manageable' : 'Read-only in this module'}</span>
                </header>
                {provider.connections.length ? provider.connections.map((connection) => (
                  <div className="iai-connection" key={connection.id}>
                    <div className="iai-connection-main">
                      <strong>{connection.displayName}</strong>
                      <span>{connection.environment} · {connection.region} · {connection.authMethod}</span>
                      <span>Secret: {connection.secretConfigured ? 'reference configured' : 'not configured'} · last test {formatDate(connection.lastTestedAt)}</span>
                      <small>Endpoint: {connection.endpointUrl || 'not set'} · scopes: {connection.scopes.join(', ') || 'none'}</small>
                      {connection.lastTestCode && <small>Last test result: {connection.lastTestResult} ({connection.lastTestCode})</small>}
                    </div>
                    <div className="iai-connection-actions">
                      <Status value={connection.status} />
                      {provider.manageable && canTestConnections && (
                        <button className="pum-secondary-button" disabled={Boolean(busy)} onClick={() => connectionAction(connection, 'test')} type="button">
                          Test preflight
                        </button>
                      )}
                      {provider.manageable && canManageConnections && connection.status !== 'active' && connection.lastTestResult === 'passed' && (
                        <button className="pum-primary-button" disabled={Boolean(busy)} onClick={() => connectionAction(connection, 'activate')} type="button">
                          Activate
                        </button>
                      )}
                      {provider.manageable && canManageConnections && connection.status !== 'disabled' && (
                        <button className="pum-danger-button" disabled={Boolean(busy)} onClick={() => connectionAction(connection, 'disable')} type="button">
                          Disable
                        </button>
                      )}
                      {provider.manageable && canManageConnections && connection.secretConfigured && (
                        <button className="pum-secondary-button" disabled={Boolean(busy)} onClick={() => rotateConnectionSecret(connection)} type="button">
                          Rotate reference
                        </button>
                      )}
                    </div>
                  </div>
                )) : <p className="iai-muted">No connection record for this provider.</p>}
              </article>
            ))}
            {!integrations && <p className="iai-muted">{loading ? 'Loading connections…' : 'Connection data is unavailable for this account.'}</p>}
          </section>
        </>
      )}

      {tab === 'governance' && (
        <>
          {aiState && (
            <>
              <section className="iai-panel iai-ai-state">
                <div>
                  <p className="admin-eyebrow">Global AI processing</p>
                  <h2>{aiState.platform.disabled ? 'Disabled' : 'Enabled by platform policy'}</h2>
                  <p>
                    New AI processing still requires an approved production model,
                    plan entitlement, organization opt-in, user authorization, and
                    permitted source data.
                  </p>
                  {aiState.platform.reason && <small>Last disable reason: {aiState.platform.reason}</small>}
                </div>
                {canDisableAi && (
                  <button
                    className={aiState.platform.disabled ? 'pum-primary-button' : 'pum-danger-button'}
                    disabled={Boolean(busy)}
                    onClick={() => setGlobalAiDisabled(!aiState.platform.disabled)}
                    type="button"
                  >
                    {aiState.platform.disabled ? 'Re-enable AI' : 'Disable all new AI requests'}
                  </button>
                )}
              </section>
              <div className="iai-summary">
                <article><span>Active policy</span><strong>{aiState.activePolicy ? `v${aiState.activePolicy.version}` : 'None'}</strong></article>
                <article><span>Approved models</span><strong>{(aiState.models ?? []).filter((model) => model.status === 'approved').length}</strong></article>
                <article><span>Prompt tasks</span><strong>{(aiState.prompts ?? []).length}</strong></article>
                <article><span>Training on NGO data</span><strong>No</strong></article>
              </div>
              <section className="iai-panel">
                <div className="iai-panel-heading"><h2>Approved models</h2><span>Arbitrary runtime model names are not accepted.</span></div>
                {(aiState.models ?? []).map((model) => (
                  <article className="iai-list-row" key={model.id}>
                    <div>
                      <strong>{model.displayName} <small>({model.modelKey})</small></strong>
                      <span>{model.providerName} · {model.environment} · {model.region}</span>
                      <small>Tasks: {model.taskTypes.join(', ')} · data: {model.dataClasses.join(', ')}</small>
                      <small>{model.retentionProfile.replaceAll('_', ' ')} · {model.trainingTerms.replaceAll('_', ' ')}</small>
                    </div>
                    <Status value={model.status} />
                  </article>
                ))}
                {(aiState.models ?? []).length === 0 && <p className="iai-muted">No AI model is registered.</p>}
              </section>
              {canManageAi && (
                <form className="iai-panel" onSubmit={registerModel}>
                  <div className="iai-panel-heading"><h2>Register a model for review</h2><span>Production registration requires separate approval.</span></div>
                  <div className="iai-form-grid">
                      <label>
                        AI provider
                        <select
                          onChange={(event) => setModelForm((form) => ({
                            ...form,
                            providerKey: event.target.value,
                            region: event.target.value === 'ollama' ? 'local' : 'us',
                          }))}
                          value={modelForm.providerKey}
                        >
                          {modelProviders.map((provider) => (
                            <option key={provider.providerKey} value={provider.providerKey}>{provider.name}</option>
                          ))}
                        </select>
                      </label>
                    <label>Model identifier<input maxLength={120} onChange={(event) => setModelForm((form) => ({ ...form, modelKey: event.target.value }))} required value={modelForm.modelKey} /></label>
                    <label>Display name<input maxLength={120} onChange={(event) => setModelForm((form) => ({ ...form, displayName: event.target.value }))} required value={modelForm.displayName} /></label>
                    <label>Region<input maxLength={80} onChange={(event) => setModelForm((form) => ({ ...form, region: event.target.value }))} required value={modelForm.region} /></label>
                    <label className="iai-full-width">Review reason<textarea minLength={10} onChange={(event) => setModelForm((form) => ({ ...form, reason: event.target.value }))} required rows={2} value={modelForm.reason} /></label>
                  </div>
                  <p className="iai-muted">Allowed data: {dataClasses.join(', ')}. Excluded: {excludedClasses.join(', ')}. Human review is required.</p>
                  <button className="pum-primary-button" disabled={Boolean(busy)} type="submit">Submit model</button>
                </form>
              )}
              <section className="iai-panel">
                <div className="iai-panel-heading"><h2>Active AI policy</h2></div>
                {aiState.activePolicy ? (
                  <pre className="iai-policy-json">{JSON.stringify(aiState.activePolicy.policy, null, 2)}</pre>
                ) : <p className="iai-muted">No active policy. AI requests remain blocked.</p>}
              </section>
              {canManageAi && (
                <form className="iai-panel" onSubmit={draftPolicy}>
                  <div className="iai-panel-heading">
                    <div><h2>Draft a policy version</h2><p>Restricted data stays excluded, training remains off, organization opt-in defaults off, and human review is mandatory.</p></div>
                  </div>
                  <label className="iai-policy-editor">
                    Policy JSON
                    <textarea
                      onChange={(event) => setPolicyDraft(event.target.value)}
                      required
                      rows={12}
                      value={policyDraft || JSON.stringify(aiState.activePolicy?.policy ?? {
                        allowedDataClasses: dataClasses,
                        excludedDataClasses: excludedClasses,
                        allowedTaskTypes: taskTypes,
                        trainingAllowed: false,
                        requireHumanReview: true,
                        defaultOrgOptIn: false,
                        retentionProfile: 'no_training_no_retention',
                        usageRateLimitPerOrganization: 200,
                      }, null, 2)}
                    />
                  </label>
                  <label className="iai-policy-editor">
                    Reason
                    <textarea minLength={10} onChange={(event) => setPolicyReason(event.target.value)} required rows={2} value={policyReason} />
                  </label>
                  <button className="pum-primary-button" disabled={Boolean(busy)} type="submit">Submit policy for review</button>
                </form>
              )}
              {canManagePrompts && (
                <form className="iai-panel" onSubmit={draftPrompt}>
                  <div className="iai-panel-heading"><h2>Draft a prompt version</h2><span>Production activation requires independent approval.</span></div>
                  <div className="iai-form-grid">
                    <label>Task type<select onChange={(event) => setPromptForm((form) => ({ ...form, taskType: event.target.value }))} value={promptForm.taskType}>{taskTypes.map((task) => <option key={task}>{task}</option>)}</select></label>
                    <label>Template reference<input maxLength={200} placeholder="prompt://task/version" onChange={(event) => setPromptForm((form) => ({ ...form, templateRef: event.target.value }))} required value={promptForm.templateRef} /></label>
                    <label className="iai-full-width">Reason<textarea minLength={10} onChange={(event) => setPromptForm((form) => ({ ...form, reason: event.target.value }))} required rows={2} value={promptForm.reason} /></label>
                  </div>
                  <button className="pum-primary-button" disabled={Boolean(busy)} type="submit">Draft prompt</button>
                </form>
              )}
              <section className="iai-panel">
                <div className="iai-panel-heading"><h2>Prompt versions</h2><span>Templates contain references and output schemas, not customer data.</span></div>
                {(aiState.prompts ?? []).map((prompt) => (
                  <article className="iai-list-row" key={prompt.id}>
                    <div><strong>{prompt.taskType} · v{prompt.version}</strong><span>{prompt.templateRef}</span></div>
                    <Status value={prompt.status} />
                  </article>
                ))}
              </section>
            </>
          )}
          {!aiState && <p className="iai-muted">{loading ? 'Loading AI governance…' : 'AI governance data is not available for this account.'}</p>}
          {policies.length > 1 && (
            <section className="iai-panel">
              <h2>Policy versions</h2>
              {policies.map((policy) => <p className="iai-history-row" key={policy.id}>v{policy.version} · <Status value={policy.status} /> · {formatDate(policy.effectiveFrom)}</p>)}
            </section>
          )}
          <section className="iai-panel">
            <div className="iai-panel-heading">
              <div><h2>Organization AI policy status</h2><p>Metadata only; this view does not expose prompts, source content, or generated findings.</p></div>
            </div>
            <form className="iai-org-lookup" onSubmit={loadOrganizationSettings}>
              <label>Organization ID<input onChange={(event) => setOrganizationId(event.target.value)} required value={organizationId} /></label>
              <button className="pum-secondary-button" type="submit">View effective settings</button>
            </form>
            {organizationAi && (
              <div className="iai-org-result">
                <strong>{organizationAi.organization.displayName} · {organizationAi.organization.slug}</strong>
                <span>Opt-in: {organizationAi.settings.enabled ? 'Enabled' : 'Disabled'} · plan entitlement: {organizationAi.entitlement.planEntitled ? 'Yes' : 'No'}</span>
                <span>Effective AI access: {organizationAi.effective.allowed ? 'Allowed' : 'Blocked'}</span>
                {!organizationAi.effective.allowed && <small>{organizationAi.effective.reasons.join(', ')}</small>}
              </div>
            )}
          </section>
        </>
      )}

      {tab === 'changes' && (
        <>
          <section className="iai-panel">
            <div className="iai-panel-heading"><div><h2>Change requests</h2><p>High-risk production changes require independent approval before activation.</p></div></div>
            {changes.length ? changes.map((change) => (
              <article className="iai-change" key={change.id}>
                <header>
                  <div><strong>{change.action.replaceAll('_', ' ')}</strong><span>{change.resourceType} · {change.environment || 'all environments'} · {formatDate(change.createdAt)}</span><small>Requested by {change.requesterEmail} · {change.reason}</small></div>
                  <Status value={change.status} />
                </header>
                {change.status === 'pending_approval' && canApprove && change.requesterPlatformUserId !== user?.id && (
                  <div className="iai-review-controls">
                    <input
                      aria-label="Approval reason"
                      minLength={10}
                      onChange={(event) => setReviewReasons((current) => ({ ...current, [change.id]: event.target.value }))}
                      placeholder="Independent review reason (10+ characters)"
                      value={reviewReasons[change.id] ?? ''}
                    />
                    <button className="pum-primary-button" disabled={Boolean(busy)} onClick={() => changeReview(change, 'approve')} type="button">Approve</button>
                    <button className="pum-danger-button" disabled={Boolean(busy)} onClick={() => changeReview(change, 'reject')} type="button">Reject</button>
                  </div>
                )}
                {change.status === 'validated' && (
                  <div className="iai-review-controls">
                    <span>Independent approval received.</span>
                    {hasAnyPlatformPermission(user, ['platform.integrations.manage', 'platform.ai.settings.manage', 'platform.ai.prompts.manage']) && (
                      <button className="pum-primary-button" disabled={Boolean(busy)} onClick={() => changeReview(change, 'activate')} type="button">Activate approved change</button>
                    )}
                  </div>
                )}
              </article>
            )) : <p className="iai-muted">{loading ? 'Loading change requests…' : 'No integration or AI change requests.'}</p>}
          </section>
          {canReadAudit && (
            <section className="iai-panel">
              <div className="iai-panel-heading"><h2>Integration and AI change history</h2></div>
              {audit.map((event) => (
                <article className="iai-list-row" key={event.id}>
                  <div><strong>{event.action.replaceAll('.', ' ')}</strong><span>{event.actorName || event.actorEmail || 'System'} · {event.resourceType} · {formatDate(event.occurredAt)}</span>{event.reason && <small>{event.reason}</small>}</div>
                  <span className="iai-muted">{event.environment ?? 'platform'}</span>
                </article>
              ))}
              {!audit.length && <p className="iai-muted">No integration or AI changes recorded.</p>}
            </section>
          )}
        </>
      )}

      {tab === 'usage' && (
        <>
          {usage ? (
            <>
              <div className="iai-summary">
                <article><span>Requests (30 days)</span><strong>{usage.totals.requests}</strong></article>
                <article><span>Usage units</span><strong>{usage.totals.usageCount}</strong></article>
                <article><span>Blocked</span><strong>{usage.totals.blocked}</strong></article>
                <article><span>Organizations</span><strong>{usage.organizations.length}</strong></article>
              </div>
              <section className="iai-panel">
                <div className="iai-panel-heading"><h2>Aggregated usage by organization</h2><span>No prompts, completions, or source values are included.</span></div>
                {usage.organizations.map((organization) => (
                  <article className="iai-list-row" key={organization.organizationId}>
                    <div><strong>{organization.organizationName}</strong><span>{organization.organizationId}</span><small>{organization.requests} requests · {organization.usageCount} units · {organization.blocked} blocked</small></div>
                    <button
                      className="pum-secondary-button"
                      onClick={() => {
                        setOrganizationId(organization.organizationId)
                        setTab('governance')
                      }}
                      type="button"
                    >
                      View policy
                    </button>
                  </article>
                ))}
                {!usage.organizations.length && <p className="iai-muted">No AI usage events have been recorded.</p>}
              </section>
            </>
          ) : <p className="iai-muted">{loading ? 'Loading aggregate usage…' : 'AI usage is not available for this account.'}</p>}
        </>
      )}
    </div>
  )
}

export default IntegrationsAI
