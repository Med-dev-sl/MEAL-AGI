import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import './PlatformConfiguration.css'

const environmentLabels = {
  development: 'Development',
  staging: 'Staging',
  production: 'Production',
}

const typeLabels = {
  boolean: 'Boolean',
  integer: 'Integer',
  decimal: 'Decimal',
  string: 'Text',
  enum: 'Option list',
  json: 'JSON',
  secret_reference: 'Secret reference',
}

const statusLabels = {
  draft: 'Draft',
  validated: 'Validated',
  pending_approval: 'Pending approval',
  scheduled: 'Scheduled',
  active: 'Active',
  rejected: 'Rejected',
  rolled_back: 'Rolled back',
  expired: 'Expired',
}

const rolloutStatusLabels = {
  scheduled: 'Scheduled',
  active: 'Active',
  expired: 'Expired',
  cancelled: 'Cancelled',
}

const scopeLabels = {
  'platform-global': 'Platform global',
  environment: 'Environment specific',
  'organization-default': 'Organization default',
}

function formatDateTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString()
}

function formatRelative(value) {
  if (!value) return 'not scheduled'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'not scheduled'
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

function localInputValue(value) {
  const date = value ? new Date(value) : new Date()
  if (Number.isNaN(date.getTime())) return ''
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function prettyValue(value) {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'boolean') return value ? 'Enabled' : 'Disabled'
  if (typeof value === 'object') return JSON.stringify(value, null, 2)
  return String(value)
}

function compactValue(value) {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'boolean') return value ? 'Enabled' : 'Disabled'
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function editableValue(definition, value) {
  if (definition?.type === 'secret_reference' && value && typeof value === 'object') {
    return { secretId: value.secretId ?? '', provider: value.provider ?? 'environment' }
  }
  return value
}

function valueText(definition, value) {
  if (definition?.type === 'json' || definition?.type === 'secret_reference') {
    return JSON.stringify(editableValue(definition, value ?? {}), null, 2)
  }
  if (definition?.type === 'boolean') return String(Boolean(value))
  return value === null || value === undefined ? '' : String(value)
}

function parseValue(definition, text) {
  if (definition.type === 'integer') {
    const number = Number(text)
    if (!Number.isInteger(number)) throw new Error('Enter a whole number.')
    return number
  }
  if (definition.type === 'decimal') {
    const number = Number(text)
    if (!Number.isFinite(number)) throw new Error('Enter a number.')
    return number
  }
  if (definition.type === 'boolean') return text === 'true'
  if (definition.type === 'json' || definition.type === 'secret_reference') {
    try {
      return JSON.parse(text)
    } catch {
      throw new Error('Enter valid JSON for this setting.')
    }
  }
  return text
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
    throw new Error('The platform configuration service returned an unreadable response.')
  }
  if (!response.ok) {
    const error = new Error(result.error ?? 'The platform configuration request failed.')
    error.code = result.code
    error.status = response.status
    throw error
  }
  return result
}

async function csrfHeaders(extraHeaders = {}) {
  const { csrfToken } = await requestJson('/api/auth/csrf')
  return { 'X-CSRF-Token': csrfToken, ...extraHeaders }
}

async function mutate(path, method, body, { idempotent = false } = {}) {
  const headers = await csrfHeaders({
    'Content-Type': 'application/json',
    ...(idempotent ? { 'Idempotency-Key': window.crypto.randomUUID() } : {}),
  })
  return requestJson(path, {
    method,
    headers,
    body: JSON.stringify(body ?? {}),
  })
}

function StatusPill({ status }) {
  return (
    <span className={`config-pill config-pill-${status}`}>
      {statusLabels[status] ?? status}
    </span>
  )
}

function RiskPill({ risk }) {
  return <span className={`config-risk config-risk-${risk}`}>{risk}</span>
}

function SummaryCard({ label, value, note }) {
  return (
    <article className="config-summary-card">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{note}</small>
    </article>
  )
}

function ValueBlock({ value }) {
  if (typeof value === 'object' && value !== null) {
    return <pre className="config-value-block">{JSON.stringify(value, null, 2)}</pre>
  }
  return <code className="config-inline-value">{prettyValue(value)}</code>
}

function ValueEditor({ definition, value, onChange }) {
  if (definition.type === 'boolean') {
    return (
      <select
        aria-label={`${definition.name} value`}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      >
        <option value="true">Enabled</option>
        <option value="false">Disabled</option>
      </select>
    )
  }
  if (definition.type === 'enum') {
    return (
      <select
        aria-label={`${definition.name} value`}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      >
        {(definition.validationSchema?.enum ?? []).map((option) => (
          <option key={option} value={option}>{option}</option>
        ))}
      </select>
    )
  }
  if (definition.type === 'integer' || definition.type === 'decimal') {
    return (
      <input
        aria-label={`${definition.name} value`}
        onChange={(event) => onChange(event.target.value)}
        step={definition.type === 'integer' ? '1' : 'any'}
        type="number"
        value={value}
      />
    )
  }
  if (definition.type === 'json' || definition.type === 'secret_reference') {
    return (
      <textarea
        aria-label={`${definition.name} value`}
        className="config-json-editor"
        onChange={(event) => onChange(event.target.value)}
        rows={definition.type === 'secret_reference' ? 4 : 7}
        spellCheck="false"
        value={value}
      />
    )
  }
  return (
    <input
      aria-label={`${definition.name} value`}
      onChange={(event) => onChange(event.target.value)}
      value={value}
    />
  )
}

function PlatformConfiguration({ featureOnly = false }) {
  const [tab, setTab] = useState(featureOnly ? 'features' : 'overview')
  const [environment, setEnvironment] = useState('production')
  const [catalogue, setCatalogue] = useState(null)
  const [featureState, setFeatureState] = useState(null)
  const [requests, setRequests] = useState([])
  const [requestPagination, setRequestPagination] = useState({
    page: 1,
    pageSize: 25,
    total: 0,
    pageCount: 0,
  })
  const [auditEvents, setAuditEvents] = useState([])
  const [auditPagination, setAuditPagination] = useState({
    page: 1,
    pageSize: 25,
    total: 0,
    pageCount: 0,
  })
  const [stepUp, setStepUp] = useState({ verified: false, expiresAt: null })
  const [currentUser, setCurrentUser] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [detail, setDetail] = useState(null)
  const [requestFilters, setRequestFilters] = useState({ q: '', status: '', kind: '' })
  const [requestPage, setRequestPage] = useState(1)
  const [auditFilters, setAuditFilters] = useState({ q: '', action: '' })
  const [auditPage, setAuditPage] = useState(1)
  const [catalogueFilters, setCatalogueFilters] = useState({
    q: '',
    groupKey: '',
    editable: '',
  })
  const [selectedRequest, setSelectedRequest] = useState(null)
  const [reviewReason, setReviewReason] = useState('')
  const [changeForm, setChangeForm] = useState({
    value: '',
    reason: '',
    scheduledAt: '',
  })
  const [rollbackReason, setRollbackReason] = useState('')
  const [rolloutDraft, setRolloutDraft] = useState(null)
  const [killDraft, setKillDraft] = useState(null)
  const [stepUpModal, setStepUpModal] = useState(null)
  const [pendingAction, setPendingAction] = useState(null)

  const loadRequests = useCallback(async () => {
    const params = new URLSearchParams({
      page: String(requestPage),
      pageSize: '25',
    })
    if (requestFilters.q.trim()) params.set('q', requestFilters.q.trim())
    if (requestFilters.status) params.set('status', requestFilters.status)
    if (requestFilters.kind) params.set('kind', requestFilters.kind)
    if (featureOnly) params.set('scope', 'features')
    const result = await requestJson(`/api/v1/platform/config/change-requests?${params}`)
    setRequests(result.requests)
    setRequestPagination(result.pagination)
  }, [featureOnly, requestFilters, requestPage])

  const loadAudit = useCallback(async () => {
    const params = new URLSearchParams({
      page: String(auditPage),
      pageSize: '25',
    })
    if (auditFilters.q.trim()) params.set('q', auditFilters.q.trim())
    if (auditFilters.action) params.set('action', auditFilters.action)
    const result = await requestJson(`/api/v1/platform/config/audit?${params}`)
    setAuditEvents(result.events)
    setAuditPagination(result.pagination)
  }, [auditFilters, auditPage])

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [catalogueResult, featureResult, requestResult, stepUpResult, meResult] =
        await Promise.all([
          featureOnly
            ? Promise.resolve(null)
            : requestJson(
                `/api/v1/platform/config/catalogue?environment=${encodeURIComponent(environment)}`,
              ),
          requestJson('/api/v1/platform/features'),
          requestJson(
            `/api/v1/platform/config/change-requests?pageSize=100${featureOnly ? '&scope=features' : ''}`,
          ),
          featureOnly
            ? Promise.resolve({ verified: false, expiresAt: null })
            : requestJson('/api/v1/platform/config/step-up'),
          requestJson('/api/auth/me').catch(() => null),
        ])
      setCatalogue(catalogueResult)
      setFeatureState(featureResult)
      setRequests(requestResult.requests)
      setRequestPagination(requestResult.pagination)
      setStepUp(stepUpResult)
      setCurrentUser(meResult?.user ?? null)
      setError('')
    } catch (loadError) {
      setError(loadError.message)
    } finally {
      setLoading(false)
    }
  }, [environment, featureOnly])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadAll()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [loadAll, refreshKey])

  useEffect(() => {
    if (tab !== 'audit') return undefined
    const timer = window.setTimeout(() => {
      loadAudit().catch((loadError) => setError(loadError.message))
    }, 0)
    return () => window.clearTimeout(timer)
  }, [tab, loadAudit, refreshKey])

  useEffect(() => {
    if (tab !== 'changes') return undefined
    const timer = window.setTimeout(() => {
      loadRequests().catch((loadError) => setError(loadError.message))
    }, 150)
    return () => window.clearTimeout(timer)
  }, [tab, loadRequests, refreshKey])

  const definitions = useMemo(
    () => catalogue?.definitions ?? [],
    [catalogue],
  )
  const flags = featureState?.flags ?? []

  const filteredDefinitions = useMemo(() => {
    const query = catalogueFilters.q.trim().toLowerCase()
    return definitions.filter((definition) => {
      if (catalogueFilters.groupKey && definition.groupKey !== catalogueFilters.groupKey) {
        return false
      }
      if (catalogueFilters.editable === 'yes' && !definition.editable) return false
      if (catalogueFilters.editable === 'no' && definition.editable) return false
      if (!query) return true
      return `${definition.key} ${definition.name} ${definition.ownerModule} ${definition.description}`
        .toLowerCase()
        .includes(query)
    })
  }, [definitions, catalogueFilters])

  const pendingApprovals = requests.filter(
    (request) => request.status === 'pending_approval',
  )
  const recentChanges = requests.slice(0, 6)
  const delegatedDefinitions = definitions.filter((definition) => !definition.editable)
  const editableFlags = flags.filter((flag) => !flag.protected)

  function resetMessages() {
    setError('')
    setNotice('')
  }

  function openStepUp(retryAction) {
    setPendingAction({ run: retryAction })
    setStepUpModal({ phase: 'start', challengeId: '', destination: '', code: '' })
    setNotice('Fresh step-up verification is required to continue.')
  }

  function handleActionError(actionError, retryAction) {
    if (actionError.code === 'step_up_required') {
      openStepUp(retryAction)
      return
    }
    setError(actionError.message)
  }

  async function runAction(label, action, retryAction) {
    setBusy(label)
    resetMessages()
    try {
      await action()
    } catch (actionError) {
      handleActionError(actionError, retryAction)
    } finally {
      setBusy('')
    }
  }

  async function openDefinition(key) {
    setBusy('detail')
    resetMessages()
    try {
      const result = await requestJson(
        `/api/v1/platform/config/${encodeURIComponent(key)}`,
      )
      setDetail(result)
      const effective = result.environments.find(
        (entry) => entry.environment === environment,
      )
      setChangeForm({
        value: valueText(result.definition, effective?.value),
        reason: '',
        scheduledAt: '',
      })
      setRollbackReason('')
    } catch (detailError) {
      setError(detailError.message)
    } finally {
      setBusy('')
    }
  }

  async function selectRequest(request) {
    setBusy('request')
    resetMessages()
    try {
      const result = await requestJson(
        `/api/v1/platform/config/change-requests/${request.id}`,
      )
      setSelectedRequest(result.request)
      setReviewReason('')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy('')
    }
  }

  function openPendingRequest(request) {
    setTab('changes')
    selectRequest(request)
  }

  async function submitChange(event) {
    event.preventDefault()
    if (!detail) return
    const definition = detail.definition
    await runAction(
      'change',
      async () => {
        let proposedValue
        try {
          proposedValue = parseValue(definition, changeForm.value)
        } catch (parseError) {
          throw new Error(parseError.message, { cause: parseError })
        }
        const created = await mutate(
          '/api/v1/platform/config/change-requests',
          'POST',
          {
            key: definition.key,
            environment,
            proposedValue,
            reason: changeForm.reason,
            scheduledAt: changeForm.scheduledAt
              ? new Date(changeForm.scheduledAt).toISOString()
              : null,
          },
          { idempotent: true },
        )
        const validated = await mutate(
          `/api/v1/platform/config/change-requests/${created.request.id}/validate`,
          'POST',
          {},
        )
        setSelectedRequest(validated.request)
        setTab('changes')
        setNotice(
          validated.request.requiresApproval
            ? 'Change validated and sent to a separate approver.'
            : 'Change validated. It is ready to activate.',
        )
        setRefreshKey((key) => key + 1)
      },
      () => submitChange(event),
    )
  }

  async function validateRequest(request) {
    await runAction('validate', async () => {
      const result = await mutate(
        `/api/v1/platform/config/change-requests/${request.id}/validate`,
        'POST',
        {},
      )
      setSelectedRequest(result.request)
      setNotice('Change request validated.')
      setRefreshKey((key) => key + 1)
    })
  }

  async function approveRequest(request) {
    await runAction('approve', async () => {
      const result = await mutate(
        `/api/v1/platform/config/change-requests/${request.id}/approve`,
        'POST',
        { reason: reviewReason || null },
      )
      setSelectedRequest(result.request)
      setNotice('Change approved. It can now be activated by an authorized administrator.')
      setRefreshKey((key) => key + 1)
    })
  }

  async function rejectRequest(request) {
    await runAction('reject', async () => {
      const result = await mutate(
        `/api/v1/platform/config/change-requests/${request.id}/reject`,
        'POST',
        { reason: reviewReason },
      )
      setSelectedRequest(result.request)
      setNotice('Change request rejected. The prior configuration remains in force.')
      setRefreshKey((key) => key + 1)
    })
  }

  async function activateRequest(request) {
    await runAction(
      'activate',
      async () => {
        const result = await mutate(
          `/api/v1/platform/config/change-requests/${request.id}/activate`,
          'POST',
          {},
        )
        setSelectedRequest(result.request)
        setNotice(
          result.scheduled
            ? 'Change scheduled. It will activate automatically within the propagation target.'
            : 'Change activated. The propagation target is under 60 seconds.',
        )
        setRefreshKey((key) => key + 1)
      },
      () => activateRequest(request),
    )
  }

  async function rollbackToVersion(version) {
    if (!detail) return
    await runAction(
      'rollback',
      async () => {
        const result = await mutate(
          `/api/v1/platform/config/${encodeURIComponent(detail.definition.key)}/rollback`,
          'POST',
          {
            environment,
            toVersionId: version.id,
            reason: rollbackReason,
          },
        )
        setSelectedRequest(result.request)
        setNotice(
          result.approvalRequired
            ? 'Rollback prepared and sent for separate approval.'
            : `Rolled back to version ${result.rollbackVersion}.`,
        )
        setTab('changes')
        setRefreshKey((key) => key + 1)
      },
      () => rollbackToVersion(version),
    )
  }

  async function startStepUp() {
    setBusy('stepup')
    setError('')
    try {
      const result = await mutate('/api/v1/platform/config/step-up/start', 'POST', {})
      setStepUpModal({
        phase: 'verify',
        challengeId: result.challengeId,
        destination: result.destination,
        code: '',
      })
      setNotice(`A verification code was sent to ${result.destination}.`)
    } catch (stepError) {
      setError(stepError.message)
    } finally {
      setBusy('')
    }
  }

  async function verifyStepUp(event) {
    event.preventDefault()
    setBusy('stepup')
    setError('')
    try {
      const result = await mutate('/api/v1/platform/config/step-up/verify', 'POST', {
        challengeId: stepUpModal.challengeId,
        code: stepUpModal.code,
      })
      setStepUp(result)
      setStepUpModal(null)
      setNotice('Step-up verification completed.')
      const retry = pendingAction
      setPendingAction(null)
      if (retry) await retry.run()
    } catch (stepError) {
      setError(stepError.message)
    } finally {
      setBusy('')
    }
  }

  function patchRolloutDraft(updates) {
    setRolloutDraft((current) => ({ ...current, ...updates }))
  }

  function startRollout(flag, env) {
    const existing = flag.rollouts?.find(
      (rollout) => rollout.environment === env && ['scheduled', 'active'].includes(rollout.status),
    )
    setRolloutDraft({
      key: flag.key,
      name: flag.name,
      environment: env,
      cohort: existing?.cohort ?? '',
      organizationAllowlist: (existing?.organizationAllowlist ?? []).join(', '),
      percentage: existing?.percentage ?? 0,
      startsAt: localInputValue(existing?.startsAt ?? new Date()),
      expiresAt: existing?.expiresAt ? localInputValue(existing.expiresAt) : '',
      reason: '',
      changeRequestId: '',
    })
    setKillDraft(null)
    resetMessages()
  }

  async function saveRollout(event) {
    event.preventDefault()
    if (!rolloutDraft) return
    const draft = rolloutDraft
    await runAction(
      'rollout',
      async () => {
        const allowlist = draft.organizationAllowlist
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean)
        const body = {
          environment: draft.environment,
          cohort: draft.cohort.trim() || null,
          organizationAllowlist: allowlist,
          percentage: Number(draft.percentage),
          startsAt: draft.startsAt
            ? new Date(draft.startsAt).toISOString()
            : new Date().toISOString(),
          expiresAt: draft.expiresAt
            ? new Date(draft.expiresAt).toISOString()
            : null,
          reason: draft.reason,
          changeRequestId: draft.changeRequestId || null,
        }
        const result = await mutate(
          `/api/v1/platform/features/${encodeURIComponent(draft.key)}/rollout`,
          'PUT',
          body,
          { idempotent: true },
        )
        setRolloutDraft(null)
        setNotice(
          result.rollout?.status === 'scheduled'
            ? 'Rollout scheduled. It will start automatically at the configured time.'
            : 'Rollout updated and audited.',
        )
        setRefreshKey((key) => key + 1)
      },
      () => saveRollout(event),
    )
  }

  async function draftRolloutRequest() {
    if (!rolloutDraft) return
    const draft = rolloutDraft
    await runAction(
      'rollout-draft',
      async () => {
        const proposedValue = {
          cohort: draft.cohort.trim() || null,
          organizationAllowlist: draft.organizationAllowlist
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean),
          percentage: Number(draft.percentage),
          startsAt: draft.startsAt
            ? new Date(draft.startsAt).toISOString()
            : new Date().toISOString(),
          expiresAt: draft.expiresAt
            ? new Date(draft.expiresAt).toISOString()
            : null,
        }
        const result = await mutate(
          '/api/v1/platform/config/change-requests',
          'POST',
          {
            kind: 'feature_rollout',
            featureKey: draft.key,
            environment: draft.environment,
            proposedValue,
            reason: draft.reason,
          },
          { idempotent: true },
        )
        setRolloutDraft(null)
        setNotice(
          `Rollout change request ${result.request.id.slice(0, 8)} created for validation.`,
        )
        setRefreshKey((key) => key + 1)
      },
      () => draftRolloutRequest(),
    )
  }

  function startKillSwitch(flag, active) {
    setKillDraft({
      key: flag.key,
      name: flag.name,
      active,
      reason: '',
      changeRequestId: '',
    })
    setRolloutDraft(null)
    resetMessages()
  }

  async function saveKillSwitch(event) {
    event.preventDefault()
    if (!killDraft) return
    const draft = killDraft
    await runAction(
      'kill',
      async () => {
        await mutate(
          `/api/v1/platform/features/${encodeURIComponent(draft.key)}/kill-switch`,
          'POST',
          {
            active: draft.active,
            reason: draft.reason,
            changeRequestId: draft.active ? draft.changeRequestId || null : null,
          },
          { idempotent: true },
        )
        setKillDraft(null)
        setNotice(
          draft.active
            ? 'Kill switch activated. Feature metadata and rollout history are preserved.'
            : 'Kill switch released. The configured rollout state applies again.',
        )
        setRefreshKey((key) => key + 1)
      },
      () => saveKillSwitch(event),
    )
  }

  const tabs = featureOnly
    ? [
        ['features', 'Feature rollouts'],
        ['changes', `Rollout approvals${pendingApprovals.filter((request) => request.kind !== 'setting').length ? ` (${pendingApprovals.filter((request) => request.kind !== 'setting').length})` : ''}`],
      ]
    : [
        ['overview', 'Overview'],
        ['catalogue', 'Catalogue'],
        ['changes', `Change requests${pendingApprovals.length ? ` (${pendingApprovals.length})` : ''}`],
        ['audit', 'Change history'],
      ]

  const canApprove = (request) =>
    (currentUser?.role === 'superadmin' ||
      currentUser?.permissions?.includes('platform.config.approve')) &&
    request.status === 'pending_approval' &&
    request.requesterEmail?.toLowerCase() !== currentUser?.email?.toLowerCase()
  const canManageFeatureFlags =
    currentUser?.role === 'superadmin' ||
    currentUser?.permissions?.some((permission) =>
      [
        'platform.features.manage',
        'platform.features.activate',
        'platform.features.pause',
        'platform.features.rollback',
      ].includes(permission),
    )
  const canDraftFeatureFlags =
    currentUser?.role === 'superadmin' ||
    currentUser?.permissions?.some((permission) =>
      ['platform.features.draft', 'platform.features.manage'].includes(permission),
    )

  return (
    <div className="platform-users platform-config">
      <header className="platform-users-heading">
        <div>
          <p className="admin-eyebrow">
            {featureOnly ? 'Feature availability and rollout' : 'Governed platform defaults'}
          </p>
          <h1>{featureOnly ? 'Feature rollouts' : 'Platform configuration'}</h1>
          <p>
            {featureOnly
              ? 'Control staged availability by environment and organization. Rollouts never replace plan, permission, or security checks.'
              : 'One catalogue for shared product defaults and platform safety caps. Feature flags are managed in Feature and release controls.'}
          </p>
        </div>
        <div className="config-heading-actions">
          <label className="config-environment">
            <span>Environment</span>
            <select
              onChange={(event) => {
                setEnvironment(event.target.value)
                setDetail(null)
                setSelectedRequest(null)
              }}
              value={environment}
            >
              {Object.entries(environmentLabels).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <span className={`config-stepup ${stepUp.verified ? 'is-verified' : ''}`}>
            {stepUp.verified ? 'Step-up verified' : 'Step-up required for activation'}
          </span>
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

      {error && <p className="pum-error" role="alert">{error}</p>}
      {notice && <p className="pum-notice">{notice}</p>}

      <nav aria-label="Platform configuration sections" className="config-tabs">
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

      {!catalogue && loading ? (
        <p className="pum-info">Loading platform configuration…</p>
      ) : !catalogue ? (
        <p className="pum-info">Platform configuration could not be loaded.</p>
      ) : tab === 'overview' ? (
        <OverviewTab
          catalogue={catalogue}
          definitions={definitions}
          delegatedDefinitions={delegatedDefinitions}
          featureState={featureState}
          pendingApprovals={pendingApprovals}
          recentChanges={recentChanges}
          onOpenRequest={openPendingRequest}
          onOpenSetting={openDefinition}
        />
      ) : tab === 'catalogue' ? (
        <section className="config-panel">
          <div className="config-panel-heading">
            <div>
              <h2>Setting catalogue</h2>
              <p>
                Every supported key is listed with its owner, scope, precedence,
                effective value, and change state. Unknown keys are rejected by
                the API.
              </p>
            </div>
            <button
              className="pum-secondary-button"
              onClick={() => setDetail(null)}
              type="button"
            >
              Clear selection
            </button>
          </div>

          <div className="config-filters">
            <label>
              <span>Search</span>
              <input
                onChange={(event) => setCatalogueFilters((current) => ({
                  ...current,
                  q: event.target.value,
                }))}
                placeholder="Key, name, or owner"
                value={catalogueFilters.q}
              />
            </label>
            <label>
              <span>Group</span>
              <select
                onChange={(event) => setCatalogueFilters((current) => ({
                  ...current,
                  groupKey: event.target.value,
                }))}
                value={catalogueFilters.groupKey}
              >
                <option value="">All groups</option>
                {catalogue.groups.map((group) => (
                  <option key={group.key} value={group.key}>
                    {group.label} ({group.count})
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Editability</span>
              <select
                onChange={(event) => setCatalogueFilters((current) => ({
                  ...current,
                  editable: event.target.value,
                }))}
                value={catalogueFilters.editable}
              >
                <option value="">All settings</option>
                <option value="yes">Editable here</option>
                <option value="no">Delegated read-only</option>
              </select>
            </label>
          </div>

          {detail && (
            <SettingDetail
              busy={busy}
              changeForm={changeForm}
              environment={environment}
              detail={detail}
              onOpen={openDefinition}
              onRollback={rollbackToVersion}
              onRollbackReason={setRollbackReason}
              onSubmit={submitChange}
              rollbackReason={rollbackReason}
              setChangeForm={setChangeForm}
              setDetail={setDetail}
            />
          )}

          <div className="config-table-wrap">
            <table className="config-table">
              <thead>
                <tr>
                  <th>Setting</th>
                  <th>Owner</th>
                  <th>Scope</th>
                  <th>Effective value</th>
                  <th>Risk</th>
                  <th>State</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {filteredDefinitions.map((definition) => (
                  <tr key={definition.key}>
                    <td>
                      <strong>{definition.name}</strong>
                      <code>{definition.key}</code>
                    </td>
                    <td>{definition.ownerModule}</td>
                    <td>{scopeLabels[definition.scope] ?? definition.scope}</td>
                    <td><span className="config-clamp">{compactValue(definition.effectiveValue)}</span></td>
                    <td><RiskPill risk={definition.riskLevel} /></td>
                    <td>
                      {definition.editable ? (
                        <span className="config-state config-state-editable">
                          {definition.source === 'version'
                            ? `Version ${definition.effectiveVersion}`
                            : 'Default value'}
                        </span>
                      ) : (
                        <span className="config-state config-state-delegated">Read-only</span>
                      )}
                    </td>
                    <td>
                      <button
                        className="config-link-button"
                        onClick={() => openDefinition(definition.key)}
                        type="button"
                      >
                        Open
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!filteredDefinitions.length && (
              <p className="pum-info">No settings match those filters.</p>
            )}
          </div>
        </section>
      ) : tab === 'changes' ? (
        <ChangesTab
          busy={busy}
          currentUser={currentUser}
          onApprove={approveRequest}
          onActivate={activateRequest}
          onFilter={(updates) => {
            setRequestFilters((current) => ({ ...current, ...updates }))
            setRequestPage(1)
          }}
          onReject={rejectRequest}
          onSelect={selectRequest}
          onValidate={validateRequest}
          pagination={requestPagination}
          reviewReason={reviewReason}
          selectedRequest={selectedRequest}
          setPage={setRequestPage}
          setReviewReason={setReviewReason}
          canApprove={canApprove}
          filters={requestFilters}
          requests={
            featureOnly
              ? requests.filter((request) => request.kind !== 'setting')
              : requests
          }
        />
      ) : tab === 'features' ? (
        <FeatureRolloutTab
          busy={busy}
          canManageFeatureFlags={canManageFeatureFlags}
          canDraftFeatureFlags={canDraftFeatureFlags}
          editableFlags={editableFlags}
          flags={flags}
          featureState={featureState}
          killDraft={killDraft}
          onKill={startKillSwitch}
          onRollout={startRollout}
          onDraftRollout={draftRolloutRequest}
          onSaveKill={saveKillSwitch}
          onSaveRollout={saveRollout}
          patchRolloutDraft={patchRolloutDraft}
          requests={requests}
          rolloutDraft={rolloutDraft}
          setKillDraft={setKillDraft}
          setRolloutDraft={setRolloutDraft}
        />
      ) : (
        <AuditTab
          events={auditEvents}
          filters={auditFilters}
          onFilter={(updates) => {
            setAuditFilters((current) => ({ ...current, ...updates }))
            setAuditPage(1)
          }}
          pagination={auditPagination}
          setPage={setAuditPage}
        />
      )}

      {stepUpModal && createPortal(
        <div className="config-modal-backdrop" role="presentation">
          <section
            aria-labelledby="config-stepup-title"
            aria-modal="true"
            className="config-modal"
            role="dialog"
          >
            <h2 id="config-stepup-title">Step-up verification</h2>
            <p>
              Activation and rollback require a fresh verification. This protects
              production configuration changes even when a session is already open.
            </p>
            {stepUpModal.phase === 'start' ? (
              <button
                className="pum-primary-button"
                disabled={busy === 'stepup'}
                onClick={startStepUp}
                type="button"
              >
                {busy === 'stepup' ? 'Sending…' : 'Send verification code'}
              </button>
            ) : (
              <form onSubmit={verifyStepUp}>
                <p className="config-modal-note">
                  Code sent to {stepUpModal.destination}. It expires in 10 minutes.
                </p>
                <label className="config-field">
                  <span>Six-digit code</span>
                  <input
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    maxLength={6}
                    onChange={(event) => setStepUpModal((current) => ({
                      ...current,
                      code: event.target.value.replace(/\D/g, ''),
                    }))}
                    pattern="\d{6}"
                    required
                    value={stepUpModal.code}
                  />
                </label>
                <div className="config-modal-actions">
                  <button
                    className="pum-secondary-button"
                    onClick={() => {
                      setStepUpModal(null)
                      setPendingAction(null)
                    }}
                    type="button"
                  >
                    Cancel
                  </button>
                  <button
                    className="pum-primary-button"
                    disabled={busy === 'stepup'}
                    type="submit"
                  >
                    {busy === 'stepup' ? 'Verifying…' : 'Verify and continue'}
                  </button>
                </div>
              </form>
            )}
            {stepUpModal.phase === 'start' && (
              <div className="config-modal-actions">
                <button
                  className="pum-secondary-button"
                  onClick={() => {
                    setStepUpModal(null)
                    setPendingAction(null)
                  }}
                  type="button"
                >
                  Cancel
                </button>
              </div>
            )}
          </section>
        </div>,
        document.body,
      )}
    </div>
  )
}

function OverviewTab({
  catalogue,
  delegatedDefinitions,
  featureState,
  pendingApprovals,
  recentChanges,
  onOpenRequest,
  onOpenSetting,
}) {
  const summary = catalogue.summary
  return (
    <>
      <section aria-label="Configuration summary" className="config-summary-grid">
        <SummaryCard
          label="Catalogue settings"
          note={`${summary.editable} editable here`}
          value={summary.definitions}
        />
        <SummaryCard
          label="Delegated read-only"
          note="Owned by another module"
          value={summary.delegated}
        />
        <SummaryCard
          label="Pending approval"
          note="High-risk changes need a second person"
          value={summary.pendingApproval}
        />
        <SummaryCard
          label="Scheduled changes"
          note={`Propagation target ${catalogue.propagationTargetSeconds}s`}
          value={summary.scheduled}
        />
        <SummaryCard
          label="Feature flags"
          note={`${summary.protectedFlags} protected safeguards`}
          value={summary.featureFlags}
        />
        <SummaryCard
          label="Kill switches active"
          note="Feature availability only; never access control"
          value={summary.killSwitches}
        />
      </section>

      <div className="config-overview-grid">
        <section className="config-panel">
          <div className="config-panel-heading">
            <div>
              <h2>Pending approvals</h2>
              <p>High-risk changes cannot be approved by the person who requested them.</p>
            </div>
          </div>
          {pendingApprovals.length ? (
            <ul className="config-approval-list">
              {pendingApprovals.map((request) => (
                <li key={request.id}>
                  <div>
                    <strong>{request.definitionName ?? request.featureName ?? request.definitionKey ?? request.featureKey}</strong>
                    <span>
                      {environmentLabels[request.environment]} · {request.requesterEmail}
                    </span>
                  </div>
                  <RiskPill risk={request.riskLevel} />
                  <button
                    className="config-link-button"
                    onClick={() => onOpenRequest(request)}
                    type="button"
                  >
                    Review
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="pum-info">No changes are waiting for approval.</p>
          )}
        </section>

        <section className="config-panel">
          <div className="config-panel-heading">
            <div>
              <h2>Recent changes</h2>
              <p>Every change records actor, reason, versions, approval, and effective time.</p>
            </div>
          </div>
          {recentChanges.length ? (
            <ul className="config-recent-list">
              {recentChanges.map((request) => (
                <li key={request.id}>
                  <div>
                    <strong>{request.definitionName ?? request.featureName ?? request.definitionKey ?? request.featureKey}</strong>
                    <span>{request.reason}</span>
                  </div>
                  <StatusPill status={request.status} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="pum-info">No configuration changes have been recorded yet.</p>
          )}
        </section>
      </div>

      <section className="config-panel">
        <div className="config-panel-heading">
          <div>
            <h2>Value precedence</h2>
            <p>A lower layer can never grant a capability denied by a higher layer.</p>
          </div>
        </div>
        <ol className="config-precedence">
          {catalogue.precedence.map((layer, index) => (
            <li key={layer}>
              <span>{index + 1}</span>
              {layer}
            </li>
          ))}
        </ol>
      </section>

      <section className="config-panel">
        <div className="config-panel-heading">
          <div>
            <h2>Ownership boundaries</h2>
            <p>
              These settings are visible for transparency but are editable only in
              their owning module. This screen is not a second source of truth.
            </p>
          </div>
        </div>
        <div className="config-table-wrap">
          <table className="config-table">
            <thead>
              <tr>
                <th>Setting</th>
                <th>Owning module</th>
                <th>Effective value</th>
                <th>Open owner</th>
              </tr>
            </thead>
            <tbody>
              {delegatedDefinitions.map((definition) => (
                <tr key={definition.key}>
                  <td>
                    <strong>{definition.name}</strong>
                    <code>{definition.key}</code>
                  </td>
                  <td>{definition.ownerModule}</td>
                  <td>{compactValue(definition.effectiveValue)}</td>
                  <td>
                    {definition.delegateRoute ? (
                      <a className="config-link-button" href={definition.delegateRoute}>
                        Open module
                      </a>
                    ) : (
                      'Owner module'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="config-panel config-secret-note">
        <h2>Secret handling</h2>
        <p>
          Secret values are never stored in configuration or returned to this
          browser. Only a managed secret identifier and provider are stored; the
          values remain in the external secret manager. Feature flags control
          rollout only and never grant authorization, plan entitlement, or access
          to tenant data.
        </p>
        <button
          className="config-link-button"
          onClick={() => onOpenSetting('notifications.email_provider_secret')}
          type="button"
        >
          Inspect the email provider secret reference
        </button>
        <span className="config-hint">
          {featureState?.summary?.rollouts ?? 0} live rollout(s) across{' '}
          {featureState?.summary?.total ?? 0} flags.
        </span>
      </section>
    </>
  )
}

function SettingDetail({
  busy,
  changeForm,
  detail,
  environment,
  onOpen,
  onRollback,
  onRollbackReason,
  onSubmit,
  rollbackReason,
  setChangeForm,
  setDetail,
}) {
  const definition = detail.definition
  return (
    <section className="config-detail">
      <div className="config-detail-heading">
        <div>
          <span className="config-eyebrow">{definition.groupLabel}</span>
          <h2>{definition.name}</h2>
          <code>{definition.key}</code>
        </div>
        <div className="config-detail-badges">
          <RiskPill risk={definition.riskLevel} />
          <span className="config-state">{typeLabels[definition.type] ?? definition.type}</span>
          <span className="config-state">{scopeLabels[definition.scope] ?? definition.scope}</span>
          <button
            className="config-link-button"
            onClick={() => setDetail(null)}
            type="button"
          >
            Close
          </button>
        </div>
      </div>
      <p>{definition.description}</p>
      <dl className="config-detail-meta">
        <div>
          <dt>Owner module</dt>
          <dd>{definition.ownerModule}</dd>
        </div>
        <div>
          <dt>Precedence layer</dt>
          <dd>{detail.precedence[definition.precedence - 1]}</dd>
        </div>
        <div>
          <dt>Sensitivity</dt>
          <dd>{definition.sensitivity}</dd>
        </div>
        <div>
          <dt>Editable</dt>
          <dd>{definition.editable ? 'Yes, through change requests' : 'Read-only in this module'}</dd>
        </div>
      </dl>

      <div className="config-effective-grid">
        {detail.environments.map((entry) => (
          <article
            className={`config-effective ${entry.environment === environment ? 'is-current' : ''}`}
            key={entry.environment}
          >
            <span>{environmentLabels[entry.environment]}</span>
            <ValueBlock value={entry.value} />
            <small>
              {entry.source === 'version'
                ? `Version ${entry.version} · ${formatDateTime(entry.effectiveFrom)}`
                : 'Catalogue default'}
            </small>
          </article>
        ))}
      </div>

      {definition.type === 'secret_reference' && (
        <p className="config-warning">
          Only the secret identifier and provider are stored. The secret value is
          never returned or written to the audit log.
        </p>
      )}

      {definition.editable ? (
        <form className="config-change-form" onSubmit={onSubmit}>
          <h3>Propose a change</h3>
          <p>
            The value is validated against its type, allowed range or schema, and
            dependency checks before activation. A reason is mandatory.
          </p>
          <div className="config-form-grid">
            <label className="config-field config-field-wide">
              <span>Proposed value</span>
              <ValueEditor
                definition={definition}
                onChange={(value) => setChangeForm((current) => ({ ...current, value }))}
                value={changeForm.value}
              />
              <small>
                Allowed: {typeLabels[definition.type] ?? definition.type}
                {definition.validationSchema?.enum
                  ? ` · ${definition.validationSchema.enum.join(', ')}`
                  : ''}
                {definition.validationSchema?.minimum !== undefined
                  ? ` · minimum ${definition.validationSchema.minimum}`
                  : ''}
                {definition.validationSchema?.maximum !== undefined
                  ? ` · maximum ${definition.validationSchema.maximum}`
                  : ''}
              </small>
            </label>
            <label className="config-field">
              <span>Environment</span>
              <input disabled value={environmentLabels[environment]} />
              <small>Change the environment at the top of the module.</small>
            </label>
            <label className="config-field">
              <span>Scheduled activation (optional)</span>
              <input
                onChange={(event) => setChangeForm((current) => ({
                  ...current,
                  scheduledAt: event.target.value,
                }))}
                type="datetime-local"
                value={changeForm.scheduledAt}
              />
            </label>
            <label className="config-field config-field-wide">
              <span>Reason</span>
              <textarea
                minLength={10}
                onChange={(event) => setChangeForm((current) => ({
                  ...current,
                  reason: event.target.value,
                }))}
                placeholder="Explain why this change is needed and what it affects."
                required
                rows={3}
                value={changeForm.reason}
              />
            </label>
          </div>
          <button
            className="pum-primary-button"
            disabled={busy === 'change'}
            type="submit"
          >
            {busy === 'change' ? 'Validating…' : 'Create and validate change'}
          </button>
        </form>
      ) : (
        <p className="config-warning">
          This setting is owned by {definition.ownerModule}. Edit it there; the
          catalogue only shows the effective value.
        </p>
      )}

      <section className="config-subsection">
        <h3>Version history</h3>
        {detail.versions.length ? (
          <div className="config-table-wrap">
            <table className="config-table">
              <thead>
                <tr>
                  <th>Version</th>
                  <th>Environment</th>
                  <th>Value</th>
                  <th>Status</th>
                  <th>Effective</th>
                  <th aria-label="Rollback" />
                </tr>
              </thead>
              <tbody>
                {detail.versions.map((version) => (
                  <tr key={version.id}>
                    <td>v{version.version}</td>
                    <td>{environmentLabels[version.environment]}</td>
                    <td><span className="config-clamp">{compactValue(version.value)}</span></td>
                    <td><StatusPill status={version.status} /></td>
                    <td>{formatDateTime(version.effectiveFrom)}</td>
                    <td>
                      {version.environment === environment && version.status !== 'active' ? (
                        <button
                          className="config-link-button"
                          onClick={() => onRollback(version)}
                          type="button"
                        >
                          Rollback
                        </button>
                      ) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="pum-info">No activated versions yet. The catalogue default is in force.</p>
        )}
        {detail.versions.some(
          (version) => version.environment === environment && version.status !== 'active',
        ) && (
          <label className="config-field config-field-wide">
            <span>Rollback reason</span>
            <input
              onChange={(event) => onRollbackReason(event.target.value)}
              placeholder="At least 10 characters; stored with the new version event."
              value={rollbackReason}
            />
          </label>
        )}
      </section>

      <section className="config-subsection">
        <h3>Change history</h3>
        {detail.changeRequests.length ? (
          <ul className="config-history-list">
            {detail.changeRequests.map((request) => (
              <li key={request.id}>
                <div>
                  <strong>{request.reason}</strong>
                  <span>
                    {request.requesterEmail} · {formatDateTime(request.createdAt)} ·{' '}
                    {request.propagation?.state ?? 'not applicable'}
                  </span>
                </div>
                <StatusPill status={request.status} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="pum-info">No change requests for this setting.</p>
        )}
      </section>

      <button
        className="config-link-button"
        onClick={() => onOpen(definition.key)}
        type="button"
      >
        Refresh setting detail
      </button>
    </section>
  )
}

function ChangesTab({
  busy,
  canApprove,
  currentUser,
  filters,
  onActivate,
  onApprove,
  onFilter,
  onReject,
  onSelect,
  onValidate,
  pagination,
  requests,
  reviewReason,
  selectedRequest,
  setPage,
  setReviewReason,
}) {
  return (
    <section className="config-panel">
      <div className="config-panel-heading">
        <div>
          <h2>Change requests</h2>
          <p>
            Draft, validate, approve, schedule, activate, reject, and roll back
            through one controlled workflow. Approvers must differ from requesters
            for high-risk changes.
          </p>
        </div>
      </div>

      <div className="config-filters">
        <label>
          <span>Search</span>
          <input
            onChange={(event) => onFilter({ q: event.target.value })}
            placeholder="Key, reason, or requester"
            value={filters.q}
          />
        </label>
        <label>
          <span>Status</span>
          <select
            onChange={(event) => onFilter({ status: event.target.value })}
            value={filters.status}
          >
            <option value="">All statuses</option>
            {Object.entries(statusLabels).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Kind</span>
          <select
            onChange={(event) => onFilter({ kind: event.target.value })}
            value={filters.kind}
          >
            <option value="">All kinds</option>
            <option value="setting">Setting</option>
            <option value="feature_rollout">Feature rollout</option>
            <option value="kill_switch">Kill switch</option>
          </select>
        </label>
      </div>

      {selectedRequest && (
        <RequestDetail
          busy={busy}
          canApprove={canApprove}
          currentUser={currentUser}
          onActivate={onActivate}
          onApprove={onApprove}
          onReject={onReject}
          onValidate={onValidate}
          request={selectedRequest}
          reviewReason={reviewReason}
          setReviewReason={setReviewReason}
        />
      )}

      <div className="config-table-wrap">
        <table className="config-table">
          <thead>
            <tr>
              <th>Change</th>
              <th>Environment</th>
              <th>Risk</th>
              <th>Status</th>
              <th>Requester</th>
              <th>Created</th>
              <th aria-label="Open" />
            </tr>
          </thead>
          <tbody>
            {requests.map((request) => (
              <tr key={request.id}>
                <td>
                  <strong>
                    {request.definitionName ?? request.featureName ?? request.definitionKey ?? request.featureKey}
                  </strong>
                  <span className="config-subtle">{request.reason}</span>
                </td>
                <td>{environmentLabels[request.environment]}</td>
                <td><RiskPill risk={request.riskLevel} /></td>
                <td><StatusPill status={request.status} /></td>
                <td>{request.requesterEmail}</td>
                <td>{formatRelative(request.createdAt)}</td>
                <td>
                  <button
                    className="config-link-button"
                    onClick={() => onSelect(request)}
                    type="button"
                  >
                    Open
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!requests.length && <p className="pum-info">No change requests match those filters.</p>}
      </div>
      <Pagination pagination={pagination} setPage={setPage} />
    </section>
  )
}

function RequestDetail({
  busy,
  canApprove,
  currentUser,
  onActivate,
  onApprove,
  onReject,
  onValidate,
  request,
  reviewReason,
  setReviewReason,
}) {
  const isRequester =
    request.requesterEmail?.toLowerCase() === currentUser?.email?.toLowerCase()
  return (
    <article className="config-request-detail">
      <div className="config-detail-heading">
        <div>
          <span className="config-eyebrow">{request.kind.replaceAll('_', ' ')}</span>
          <h3>{request.definitionName ?? request.featureName ?? request.definitionKey ?? request.featureKey}</h3>
          <span className="config-subtle">
            Requested by {request.requesterEmail} · {formatDateTime(request.createdAt)}
          </span>
        </div>
        <StatusPill status={request.status} />
      </div>

      <div className="config-request-grid">
        <div>
          <h4>Proposed value</h4>
          <pre className="config-value-block">{JSON.stringify(request.proposedValue, null, 2)}</pre>
        </div>
        <div>
          <h4>Impact preview</h4>
          <p>{request.impactSummary?.summary ?? 'Impact preview not generated yet.'}</p>
          <ul className="config-impact-list">
            <li>Environments: {(request.impactSummary?.environments ?? []).join(', ') || '—'}</li>
            <li>Affected organizations: {request.impactSummary?.affectedOrganizationCount ?? '—'}</li>
            <li>May affect active users: {request.impactSummary?.mayAffectActiveUsers ? 'Yes' : 'No'}</li>
            <li>Rollback available: {request.impactSummary?.rollbackAvailable ? 'Yes' : 'No'}</li>
          </ul>
          {(request.impactSummary?.warnings ?? []).map((warning) => (
            <p className="config-warning" key={warning}>{warning}</p>
          ))}
        </div>
      </div>

      <dl className="config-detail-meta">
        <div>
          <dt>Reason</dt>
          <dd>{request.reason}</dd>
        </div>
        <div>
          <dt>Risk / approval</dt>
          <dd>
            <RiskPill risk={request.riskLevel} />{' '}
            {request.requiresApproval ? 'Separate approval required' : 'No second approval required'}
          </dd>
        </div>
        <div>
          <dt>Scheduled activation</dt>
          <dd>{formatDateTime(request.scheduledAt)}</dd>
        </div>
        <div>
          <dt>Propagation</dt>
          <dd>
            {request.propagation?.state ?? 'not applicable'}
            {request.propagation?.targetSeconds
              ? ` · target ${request.propagation.targetSeconds}s`
              : ''}
          </dd>
        </div>
      </dl>

      <section className="config-subsection">
        <h3>Approvals</h3>
        {request.approvals?.length ? (
          <ul className="config-history-list">
            {request.approvals.map((approval) => (
              <li key={approval.id}>
                <div>
                  <strong>{approval.decision}</strong>
                  <span>
                    {approval.approverEmail} · {formatDateTime(approval.decidedAt)}
                  </span>
                  {approval.reason && <span>{approval.reason}</span>}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="pum-info">No approvals recorded.</p>
        )}
      </section>

      <div className="config-request-actions">
        {request.status === 'draft' && (
          <button
            className="pum-secondary-button"
            disabled={busy === 'validate'}
            onClick={() => onValidate(request)}
            type="button"
          >
            Validate
          </button>
        )}
        {request.status === 'pending_approval' && (
          <>
            <label className="config-field config-field-wide">
              <span>Review reason</span>
              <input
                onChange={(event) => setReviewReason(event.target.value)}
                placeholder="Required when rejecting; optional when approving."
                value={reviewReason}
              />
            </label>
            <button
              className="pum-primary-button"
              disabled={!canApprove(request) || busy === 'approve'}
              onClick={() => onApprove(request)}
              title={isRequester ? 'A requester cannot approve their own change.' : ''}
              type="button"
            >
              Approve change
            </button>
            <button
              className="pum-secondary-button"
              disabled={busy === 'reject'}
              onClick={() => onReject(request)}
              type="button"
            >
              Reject
            </button>
          </>
        )}
        {request.status === 'validated' && (
          <button
            className="pum-primary-button"
            disabled={busy === 'activate'}
            onClick={() => onActivate(request)}
            type="button"
          >
            {request.scheduledAt ? 'Schedule activation' : 'Activate change'}
          </button>
        )}
        {request.resultingVersionId && (
          <span className="config-subtle">
            Resulting version {request.resultingVersionId.slice(0, 8)}…
          </span>
        )}
      </div>
    </article>
  )
}

function FeatureRolloutTab({
  busy,
  canManageFeatureFlags,
  canDraftFeatureFlags,
  editableFlags,
  featureState,
  flags,
  killDraft,
  onKill,
  onRollout,
  onDraftRollout,
  onSaveKill,
  onSaveRollout,
  patchRolloutDraft,
  requests,
  rolloutDraft,
  setKillDraft,
  setRolloutDraft,
}) {
  const approvalOptions = requests.filter(
    (request) =>
      request.kind === 'feature_rollout' &&
      ['validated', 'active', 'scheduled'].includes(request.status) &&
      request.requiresApproval &&
      request.approvals?.some((approval) => approval.decision === 'approved'),
  )
  const killOptions = requests.filter(
    (request) =>
      request.kind === 'kill_switch' &&
      ['validated', 'active', 'scheduled'].includes(request.status) &&
      request.requiresApproval &&
      request.approvals?.some((approval) => approval.decision === 'approved'),
  )
  return (
    <section className="config-panel">
      <div className="config-panel-heading">
        <div>
          <h2>Feature rollouts</h2>
          <p>
            Rollouts target an environment, pilot cohort, organization allowlist,
            or stable percentage. Production rollouts expire automatically. Flags
            never replace server-side permission, plan, or security checks.
          </p>
        </div>
        <span className="config-hint">
          {featureState?.summary?.rollouts ?? 0} active rollout(s) ·{' '}
          {featureState?.summary?.protected ?? 0} protected safeguard(s)
        </span>
      </div>

      {rolloutDraft && (
        <form className="config-change-form" onSubmit={onSaveRollout}>
          <h3>Configure rollout · {rolloutDraft.name}</h3>
          <p>
            Choose one targeting mode. Production rollouts above zero must have an
            expiry. High-risk rollouts need a separate approved change request.
          </p>
          <div className="config-form-grid">
            <label className="config-field">
              <span>Environment</span>
              <select
                onChange={(event) => patchRolloutDraft({ environment: event.target.value })}
                value={rolloutDraft.environment}
              >
                {Object.entries(environmentLabels).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
            <label className="config-field">
              <span>Percentage of organizations</span>
              <input
                max="100"
                min="0"
                onChange={(event) => patchRolloutDraft({ percentage: event.target.value })}
                type="number"
                value={rolloutDraft.percentage}
              />
            </label>
            <label className="config-field">
              <span>Pilot cohort (optional)</span>
              <input
                onChange={(event) => patchRolloutDraft({ cohort: event.target.value })}
                placeholder="e.g. internal-pilot"
                value={rolloutDraft.cohort}
              />
            </label>
            <label className="config-field config-field-wide">
              <span>Organization allowlist (comma-separated UUIDs)</span>
              <input
                onChange={(event) => patchRolloutDraft({
                  organizationAllowlist: event.target.value,
                })}
                placeholder="Leave empty to use percentage or cohort targeting"
                value={rolloutDraft.organizationAllowlist}
              />
            </label>
            <label className="config-field">
              <span>Starts at</span>
              <input
                onChange={(event) => patchRolloutDraft({ startsAt: event.target.value })}
                type="datetime-local"
                value={rolloutDraft.startsAt}
              />
            </label>
            <label className="config-field">
              <span>Expires at</span>
              <input
                onChange={(event) => patchRolloutDraft({ expiresAt: event.target.value })}
                type="datetime-local"
                value={rolloutDraft.expiresAt}
              />
              <small>Required for production rollouts above zero.</small>
            </label>
            <label className="config-field config-field-wide">
              <span>Reason</span>
              <textarea
                minLength={10}
                onChange={(event) => patchRolloutDraft({ reason: event.target.value })}
                required
                rows={3}
                value={rolloutDraft.reason}
              />
            </label>
            <label className="config-field config-field-wide">
              <span>Approved change request (for a high-risk rollout)</span>
              <select
                onChange={(event) => patchRolloutDraft({ changeRequestId: event.target.value })}
                value={rolloutDraft.changeRequestId}
              >
                <option value="">Not required for pilot or lower percentages</option>
                {approvalOptions.map((request) => (
                  <option key={request.id} value={request.id}>
                    {request.featureName ?? request.featureKey} · {request.status} · {request.id.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="config-request-actions">
            {canManageFeatureFlags && (
              <button
                className="pum-primary-button"
                disabled={busy === 'rollout'}
                type="submit"
              >
                {busy === 'rollout' ? 'Saving…' : 'Save rollout'}
              </button>
            )}
            {canDraftFeatureFlags && (
              <button
                className="pum-secondary-button"
                disabled={busy === 'rollout-draft'}
                onClick={onDraftRollout}
                type="button"
              >
                {busy === 'rollout-draft' ? 'Creating draft…' : 'Create draft request'}
              </button>
            )}
            <button
              className="pum-secondary-button"
              onClick={() => setRolloutDraft(null)}
              type="button"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {killDraft && (
        <form className="config-change-form" onSubmit={onSaveKill}>
          <h3>
            {killDraft.active ? 'Activate kill switch' : 'Release kill switch'} ·{' '}
            {killDraft.name}
          </h3>
          <p>
            A kill switch disables feature availability only. It cannot disable
            authentication, tenant isolation, audit logging, data rights, or other
            required safeguards.
          </p>
          <div className="config-form-grid">
            <label className="config-field config-field-wide">
              <span>Reason</span>
              <textarea
                minLength={10}
                onChange={(event) => setKillDraft((current) => ({
                  ...current,
                  reason: event.target.value,
                }))}
                required
                rows={3}
                value={killDraft.reason}
              />
            </label>
            {killDraft.active && (
              <label className="config-field config-field-wide">
                <span>Approved kill-switch change request</span>
                <select
                  onChange={(event) => setKillDraft((current) => ({
                    ...current,
                    changeRequestId: event.target.value,
                  }))}
                  required
                  value={killDraft.changeRequestId}
                >
                  <option value="">Select an approved request</option>
                  {killOptions.map((request) => (
                    <option key={request.id} value={request.id}>
                      {request.featureName ?? request.featureKey} · {request.id.slice(0, 8)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="config-request-actions">
            <button
              className="pum-primary-button"
              disabled={busy === 'kill'}
              type="submit"
            >
              {busy === 'kill' ? 'Saving…' : 'Confirm'}
            </button>
            <button
              className="pum-secondary-button"
              onClick={() => setKillDraft(null)}
              type="button"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="config-flag-grid">
        {editableFlags.map((flag) => (
          <article className="config-flag-card" key={flag.key}>
            <div className="config-flag-heading">
              <div>
                <h3>{flag.name}</h3>
                <code>{flag.key}</code>
              </div>
              <span className={`config-state ${flag.killSwitchActive ? 'config-state-killed' : ''}`}>
                {flag.killSwitchActive ? 'Kill switch active' : flag.status}
              </span>
            </div>
            <p>{flag.description}</p>
            <span className="config-subtle">Owner: {flag.ownerModule}</span>
            {flag.killSwitchActive && (
              <p className="config-warning">
                Disabled by kill switch: {flag.killSwitchReason ?? 'reason not recorded'}
              </p>
            )}
            <div className="config-rollout-list">
              {featureState.environments.map((env) => {
                const rollout = flag.rollouts?.find(
                  (entry) => entry.environment === env && ['scheduled', 'active'].includes(entry.status),
                )
                const latest = rollout ?? flag.rollouts?.find((entry) => entry.environment === env)
                return (
                  <div className="config-rollout-row" key={env}>
                    <div>
                      <strong>{environmentLabels[env]}</strong>
                      {latest ? (
                        <span>
                          {latest.percentage}% ·{' '}
                          {latest.cohort ? `cohort ${latest.cohort} · ` : ''}
                          {latest.organizationAllowlist?.length
                            ? `${latest.organizationAllowlist.length} allowlisted · `
                            : ''}
                          {rolloutStatusLabels[latest.status] ?? latest.status}
                          {latest.expiresAt ? ` · expires ${formatDateTime(latest.expiresAt)}` : ''}
                        </span>
                      ) : (
                        <span>No rollout · feature uses its default availability.</span>
                      )}
                    </div>
                    <button
                      className="config-link-button"
                      disabled={!canManageFeatureFlags && !canDraftFeatureFlags}
                      onClick={() => onRollout(flag, env)}
                      type="button"
                    >
                      Configure
                    </button>
                  </div>
                )
              })}
            </div>
            <div className="config-flag-actions">
              {flag.killSwitchActive ? (
                <button
                  className="pum-secondary-button"
                  disabled={!canManageFeatureFlags}
                  onClick={() => onKill(flag, false)}
                  type="button"
                >
                  Release kill switch
                </button>
              ) : (
                <button
                  className="pum-secondary-button"
                  disabled={!canManageFeatureFlags}
                  onClick={() => onKill(flag, true)}
                  type="button"
                >
                  Disable feature
                </button>
              )}
            </div>
          </article>
        ))}
      </div>

      <section className="config-subsection">
        <h3>Protected safeguards</h3>
        <p className="config-hint">
          These flags are always on. The kill-switch API rejects any attempt to
          change them, so a general feature setting cannot weaken security.
        </p>
        <div className="config-protected-grid">
          {flags.filter((flag) => flag.protected).map((flag) => (
            <article key={flag.key}>
              <strong>{flag.name}</strong>
              <code>{flag.key}</code>
              <span>{flag.description}</span>
            </article>
          ))}
        </div>
      </section>
    </section>
  )
}

function AuditTab({ events, filters, onFilter, pagination, setPage }) {
  return (
    <section className="config-panel">
      <div className="config-panel-heading">
        <div>
          <h2>Configuration change history</h2>
          <p>
            Append-only records of every configuration action, including sensitive
            reads. Secret values are never written to this history.
          </p>
        </div>
      </div>
      <div className="config-filters">
        <label>
          <span>Search</span>
          <input
            onChange={(event) => onFilter({ q: event.target.value })}
            placeholder="Action, key, reason, or actor"
            value={filters.q}
          />
        </label>
        <label>
          <span>Action</span>
          <input
            onChange={(event) => onFilter({ action: event.target.value })}
            placeholder="e.g. change_activated"
            value={filters.action}
          />
        </label>
      </div>
      <div className="config-table-wrap">
        <table className="config-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Action</th>
              <th>Setting or flag</th>
              <th>Actor</th>
              <th>Reason</th>
              <th>Changes</th>
            </tr>
          </thead>
          <tbody>
            {events.map((event) => (
              <tr key={event.id}>
                <td>{formatDateTime(event.occurredAt)}</td>
                <td><code>{event.action}</code></td>
                <td>{event.definitionKey ?? event.featureKey ?? '—'}</td>
                <td>{event.actorEmail ?? 'system'}</td>
                <td><span className="config-clamp">{event.reason ?? '—'}</span></td>
                <td>
                  <details>
                    <summary>View</summary>
                    <pre className="config-value-block">
                      {JSON.stringify({ before: event.before, after: event.after }, null, 2)}
                    </pre>
                  </details>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!events.length && <p className="pum-info">No configuration audit events match those filters.</p>}
      </div>
      <Pagination pagination={pagination} setPage={setPage} />
    </section>
  )
}

function Pagination({ pagination, setPage }) {
  if (!pagination?.pageCount) return null
  return (
    <div className="config-pagination">
      <button
        className="pum-secondary-button"
        disabled={pagination.page <= 1}
        onClick={() => setPage(pagination.page - 1)}
        type="button"
      >
        Previous
      </button>
      <span>
        Page {pagination.page} of {pagination.pageCount} · {pagination.total} record(s)
      </span>
      <button
        className="pum-secondary-button"
        disabled={pagination.page >= pagination.pageCount}
        onClick={() => setPage(pagination.page + 1)}
        type="button"
      >
        Next
      </button>
    </div>
  )
}

export default PlatformConfiguration
