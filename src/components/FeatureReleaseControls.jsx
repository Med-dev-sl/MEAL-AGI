import { useCallback, useEffect, useMemo, useState } from 'react'
import PlatformConfiguration from './PlatformConfiguration.jsx'
import './FeatureReleaseControls.css'

const environments = ['development', 'staging', 'production']
const clientTypes = ['web', 'api', 'android', 'ios', 'worker']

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
    throw new Error('The release controls service returned an unreadable response.')
  }
  if (!response.ok) {
    const error = new Error(result.error ?? 'The release controls request failed.')
    error.status = response.status
    error.code = result.code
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
    },
    body: JSON.stringify(body),
  })
}

function formatDate(value) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString()
}

function initialFeatureForm() {
  return {
    key: '',
    name: '',
    description: '',
    ownerModule: '',
    linkedReference: '',
    riskLevel: 'medium',
    supportedClients: ['web'],
    requiredEntitlement: '',
    requiredPermission: '',
    dependencyKeys: '',
    defaultStates: {
      development: false,
      staging: false,
      production: false,
    },
    reason: '',
  }
}

function FeatureDefinitionForm({ onCreated, setError, user }) {
  const [form, setForm] = useState(initialFeatureForm)
  const [busy, setBusy] = useState(false)
  const canDraft =
    user?.role === 'superadmin' ||
    user?.permissions?.includes('platform.features.draft')

  function patch(updates) {
    setForm((current) => ({ ...current, ...updates }))
  }

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await mutate('/api/v1/platform/features', 'POST', {
        ...form,
        dependencies: [
          ...form.dependencyKeys
            .split(',')
            .map((key) => key.trim())
            .filter(Boolean)
            .map((dependencyKey) => ({ dependencyKey })),
          ...(form.requiredEntitlement
            ? [{ requiredEntitlement: form.requiredEntitlement.trim() }]
            : []),
          ...(form.requiredPermission
            ? [{ requiredPermission: form.requiredPermission.trim() }]
            : []),
        ],
      })
      setForm(initialFeatureForm())
      onCreated()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="release-panel release-feature-create">
      <summary>Create feature definition</summary>
      <form className="release-form-grid" onSubmit={submit}>
        <label>
          Stable feature key
          <input
            maxLength={80}
            onChange={(event) => patch({ key: event.target.value })}
            pattern="[a-z][a-z0-9_.-]{2,79}"
            required
            value={form.key}
          />
        </label>
        <label>
          Feature name
          <input
            maxLength={120}
            onChange={(event) => patch({ name: event.target.value })}
            required
            value={form.name}
          />
        </label>
        <label>
          Owner or module
          <input
            maxLength={100}
            onChange={(event) => patch({ ownerModule: event.target.value })}
            required
            value={form.ownerModule}
          />
        </label>
        <label>
          Risk class
          <select
            onChange={(event) => patch({ riskLevel: event.target.value })}
            value={form.riskLevel}
          >
            {['low', 'medium', 'high', 'critical'].map((risk) => (
              <option key={risk} value={risk}>{risk}</option>
            ))}
          </select>
        </label>
        <label className="release-form-wide">
          Description
          <textarea
            maxLength={1000}
            onChange={(event) => patch({ description: event.target.value })}
            required
            rows={3}
            value={form.description}
          />
        </label>
        <label>
          Linked backlog or product reference
          <input
            maxLength={200}
            onChange={(event) => patch({ linkedReference: event.target.value })}
            value={form.linkedReference}
          />
        </label>
        <label>
          Required plan entitlement
          <input
            maxLength={120}
            onChange={(event) => patch({ requiredEntitlement: event.target.value })}
            value={form.requiredEntitlement}
          />
        </label>
        <label>
          Required application permission
          <input
            maxLength={120}
            onChange={(event) => patch({ requiredPermission: event.target.value })}
            value={form.requiredPermission}
          />
        </label>
        <label>
          Feature dependencies (keys, comma-separated)
          <input
            maxLength={800}
            onChange={(event) => patch({ dependencyKeys: event.target.value })}
            value={form.dependencyKeys}
          />
        </label>
        <fieldset className="release-client-fieldset release-form-wide">
          <legend>Supported clients</legend>
          {clientTypes.map((client) => (
            <label key={client}>
              <input
                checked={form.supportedClients.includes(client)}
                onChange={(event) => {
                  const supportedClients = event.target.checked
                    ? [...form.supportedClients, client]
                    : form.supportedClients.filter((value) => value !== client)
                  patch({ supportedClients })
                }}
                type="checkbox"
              />
              {client}
            </label>
          ))}
        </fieldset>
        <fieldset className="release-client-fieldset release-form-wide">
          <legend>Default state when no rollout is active</legend>
          {environments.map((environment) => (
            <label key={environment}>
              <input
                checked={form.defaultStates[environment]}
                onChange={(event) => patch({
                  defaultStates: {
                    ...form.defaultStates,
                    [environment]: event.target.checked,
                  },
                })}
                type="checkbox"
              />
              {environment}
            </label>
          ))}
        </fieldset>
        <label className="release-form-wide">
          Reason for creating this definition
          <textarea
            maxLength={1000}
            minLength={10}
            onChange={(event) => patch({ reason: event.target.value })}
            required
            rows={2}
            value={form.reason}
          />
        </label>
        <button className="pum-primary-button" disabled={!canDraft || busy} type="submit">
          {busy ? 'Creating…' : canDraft ? 'Create feature' : 'Feature drafting permission required'}
        </button>
      </form>
    </details>
  )
}

function ReleaseManagement({ releases, onRefresh, setError, setNotice, user }) {
  const [releaseForm, setReleaseForm] = useState({
    version: '',
    buildRef: '',
    clientTypes: ['web'],
    environment: 'development',
    reason: '',
  })
  const [noteForm, setNoteForm] = useState({
    releaseId: '',
    audience: 'customer',
    locale: 'en',
    content: '',
    status: 'draft',
    reason: '',
  })
  const [busy, setBusy] = useState('')
  const canManage =
    user?.role === 'superadmin' ||
    user?.permissions?.includes('platform.releases.manage')
  const canPublish =
    user?.role === 'superadmin' ||
    user?.permissions?.includes('platform.releases.publish_notes')
  const selectedRelease = releases.find((release) => release.id === noteForm.releaseId)

  async function createRelease(event) {
    event.preventDefault()
    setBusy('release')
    setError('')
    setNotice('')
    try {
      const release = await mutate('/api/v1/platform/releases', 'POST', releaseForm)
      setReleaseForm({
        version: '',
        buildRef: '',
        clientTypes: ['web'],
        environment: 'development',
        reason: '',
      })
      setNoteForm((current) => ({ ...current, releaseId: release.id }))
      setNotice('Release metadata saved. Deployment remains unreported until a pipeline event is connected.')
      onRefresh()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy('')
    }
  }

  async function saveNotes(event) {
    event.preventDefault()
    setBusy('notes')
    setError('')
    setNotice('')
    try {
      await mutate(
        `/api/v1/platform/releases/${encodeURIComponent(noteForm.releaseId)}/notes`,
        'PUT',
        noteForm,
      )
      setNoteForm((current) => ({ ...current, content: '', reason: '', status: 'draft' }))
      setNotice(
        noteForm.status === 'published'
          ? 'A new published release-note version was created.'
          : 'A new draft release-note version was created.',
      )
      onRefresh()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy('')
    }
  }

  return (
    <>
      <section className="release-panel">
        <div className="release-panel-heading">
          <div>
            <h2>Release overview</h2>
            <p>
              Records here describe releases; they do not deploy code. Deployment
              status is shown as unknown until a trusted CI/CD event source is connected.
            </p>
          </div>
          <span className="release-status-pill">Deployment feed not connected</span>
        </div>
        {canManage && (
          <form className="release-form-grid" onSubmit={createRelease}>
            <label>
              Release version
              <input
                maxLength={80}
                onChange={(event) => setReleaseForm((current) => ({
                  ...current,
                  version: event.target.value,
                }))}
                placeholder="1.2.0"
                required
                value={releaseForm.version}
              />
            </label>
            <label>
              Build or commit reference
              <input
                maxLength={200}
                onChange={(event) => setReleaseForm((current) => ({
                  ...current,
                  buildRef: event.target.value,
                }))}
                value={releaseForm.buildRef}
              />
            </label>
            <label>
              Environment
              <select
                onChange={(event) => setReleaseForm((current) => ({
                  ...current,
                  environment: event.target.value,
                }))}
                value={releaseForm.environment}
              >
                {environments.map((environment) => (
                  <option key={environment} value={environment}>{environment}</option>
                ))}
              </select>
            </label>
            <fieldset className="release-client-fieldset">
              <legend>Target clients</legend>
              {clientTypes.map((client) => (
                <label key={client}>
                  <input
                    checked={releaseForm.clientTypes.includes(client)}
                    onChange={(event) => setReleaseForm((current) => ({
                      ...current,
                      clientTypes: event.target.checked
                        ? [...current.clientTypes, client]
                        : current.clientTypes.filter((value) => value !== client),
                    }))}
                    type="checkbox"
                  />
                  {client}
                </label>
              ))}
            </fieldset>
            <label className="release-form-wide">
              Reason
              <textarea
                maxLength={1000}
                minLength={10}
                onChange={(event) => setReleaseForm((current) => ({
                  ...current,
                  reason: event.target.value,
                }))}
                required
                rows={2}
                value={releaseForm.reason}
              />
            </label>
            <button className="pum-primary-button" disabled={busy === 'release'} type="submit">
              {busy === 'release' ? 'Saving…' : 'Create release record'}
            </button>
          </form>
        )}
      </section>

      <section className="release-panel">
        <div className="release-panel-heading">
          <div>
            <h2>Release records</h2>
            <p>Versioned metadata and audience-specific notes. No deployment commands are run here.</p>
          </div>
          <span className="release-count">{releases.length} release(s)</span>
        </div>
        {releases.length ? (
          <div className="release-record-grid">
            {releases.map((release) => (
              <article className="release-record" key={release.id}>
                <div className="release-record-heading">
                  <div>
                    <strong>{release.version}</strong>
                    <span>{release.environment}</span>
                  </div>
                  <span className="release-status-pill">
                    {release.deploymentStatus === 'unknown'
                      ? 'Deployment unknown'
                      : release.deploymentStatus}
                  </span>
                </div>
                <dl>
                  <div><dt>Build</dt><dd>{release.buildRef ?? 'Not linked'}</dd></div>
                  <div><dt>Clients</dt><dd>{release.clientTypes.join(', ')}</dd></div>
                  <div><dt>Owner</dt><dd>{release.ownerName ?? release.ownerEmail}</dd></div>
                  <div><dt>Deployed</dt><dd>{formatDate(release.deployedAt)}</dd></div>
                </dl>
                {release.notes.length > 0 && (
                  <ul className="release-note-list">
                    {release.notes.map((note) => (
                      <li key={`${note.audience}-${note.locale}`}>
                        <strong>{note.audience} · {note.locale} · v{note.version}</strong>
                        <span>{note.status}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </article>
            ))}
          </div>
        ) : (
          <p className="pum-info">No release metadata has been entered yet.</p>
        )}
      </section>

      {releases.length > 0 && (
        <section className="release-panel">
          <h2>Release notes</h2>
          {canManage ? (
            <form className="release-form-grid" onSubmit={saveNotes}>
              <label>
                Release
                <select
                  onChange={(event) => setNoteForm((current) => ({
                    ...current,
                    releaseId: event.target.value,
                  }))}
                  required
                  value={noteForm.releaseId}
                >
                  <option value="">Select a release</option>
                  {releases.map((release) => (
                    <option key={release.id} value={release.id}>
                      {release.version} · {release.environment}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Audience
                <select
                  onChange={(event) => setNoteForm((current) => ({
                    ...current,
                    audience: event.target.value,
                  }))}
                  value={noteForm.audience}
                >
                  <option value="internal">Internal operators</option>
                  <option value="customer">NGO administrators</option>
                  <option value="mobile">Mobile field users</option>
                </select>
              </label>
              <label>
                Locale
                <input
                  maxLength={32}
                  onChange={(event) => setNoteForm((current) => ({
                    ...current,
                    locale: event.target.value,
                  }))}
                  required
                  value={noteForm.locale}
                />
              </label>
              <label>
                Save as
                <select
                  onChange={(event) => setNoteForm((current) => ({
                    ...current,
                    status: event.target.value,
                  }))}
                  value={noteForm.status}
                >
                  <option value="draft">Draft</option>
                  {canPublish && <option value="published">Published</option>}
                </select>
              </label>
              <label className="release-form-wide">
                Notes
                <textarea
                  maxLength={20000}
                  onChange={(event) => setNoteForm((current) => ({
                    ...current,
                    content: event.target.value,
                  }))}
                  required
                  rows={5}
                  value={noteForm.content}
                />
              </label>
              <label className="release-form-wide">
                Reason
                <textarea
                  maxLength={1000}
                  minLength={10}
                  onChange={(event) => setNoteForm((current) => ({
                    ...current,
                    reason: event.target.value,
                  }))}
                  required
                  rows={2}
                  value={noteForm.reason}
                />
              </label>
              {noteForm.status === 'published' && !canPublish && (
                <p className="pum-error">Publishing requires the platform.releases.publish_notes capability.</p>
              )}
              <button
                className="pum-primary-button"
                disabled={
                  busy === 'notes' ||
                  !noteForm.releaseId ||
                  (noteForm.status === 'published' && !canPublish)
                }
                type="submit"
              >
                {busy === 'notes' ? 'Saving…' : noteForm.status === 'published' ? 'Publish new version' : 'Save draft version'}
              </button>
            </form>
          ) : (
            <p className="pum-info">Release-note editing requires the release manager capability.</p>
          )}
          {selectedRelease?.notes?.length > 0 && (
            <p className="release-note-current">
              Latest notes for selected release: {selectedRelease.notes.map((note) => `${note.audience}/${note.locale} v${note.version}`).join(' · ')}
            </p>
          )}
        </section>
      )}
    </>
  )
}

function MobileCompatibility({ onRefresh, setError, setNotice, user, policies }) {
  const [form, setForm] = useState({
    platform: 'android',
    latestVersion: '',
    minimumVersion: '',
    enforcementMode: 'notice',
    effectiveAt: '',
    reason: '',
  })
  const [busy, setBusy] = useState(false)
  const canManage =
    user?.role === 'superadmin' ||
    user?.permissions?.includes('platform.releases.manage')

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await mutate('/api/v1/platform/mobile-compatibility', 'PUT', form)
      setNotice('Mobile compatibility notice saved. It will not block sign-in, offline work, or sync.')
      setForm((current) => ({ ...current, reason: '' }))
      onRefresh()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="release-panel">
      <div className="release-panel-heading">
        <div>
          <h2>Mobile compatibility</h2>
          <p>
            Only optional updates and notices are supported. Forced upgrades are
            disabled until mobile clients can preserve and sync unsent offline data.
          </p>
        </div>
        <span className="release-status-pill">No forced updates</span>
      </div>
      {canManage ? (
        <form className="release-form-grid" onSubmit={submit}>
          <label>
            Platform
            <select
              onChange={(event) => setForm((current) => ({
                ...current,
                platform: event.target.value,
              }))}
              value={form.platform}
            >
              <option value="android">Android</option>
              <option value="ios">iOS</option>
            </select>
          </label>
          <label>
            Latest version
            <input
              onChange={(event) => setForm((current) => ({
                ...current,
                latestVersion: event.target.value,
              }))}
              placeholder="1.2.0"
              required
              value={form.latestVersion}
            />
          </label>
          <label>
            Minimum supported version
            <input
              onChange={(event) => setForm((current) => ({
                ...current,
                minimumVersion: event.target.value,
              }))}
              placeholder="1.0.0"
              required
              value={form.minimumVersion}
            />
          </label>
          <label>
            Update behavior
            <select
              onChange={(event) => setForm((current) => ({
                ...current,
                enforcementMode: event.target.value,
              }))}
              value={form.enforcementMode}
            >
              <option value="optional">Optional update</option>
              <option value="notice">Show update notice</option>
            </select>
          </label>
          <label>
            Effective at
            <input
              onChange={(event) => setForm((current) => ({
                ...current,
                effectiveAt: event.target.value,
              }))}
              type="datetime-local"
              value={form.effectiveAt}
            />
          </label>
          <label className="release-form-wide">
            Reason
            <textarea
              maxLength={1000}
              minLength={10}
              onChange={(event) => setForm((current) => ({
                ...current,
                reason: event.target.value,
              }))}
              required
              rows={2}
              value={form.reason}
            />
          </label>
          <button className="pum-primary-button" disabled={busy} type="submit">
            {busy ? 'Saving…' : 'Save compatibility notice'}
          </button>
        </form>
      ) : (
        <p className="pum-info">Mobile compatibility changes require the release manager capability.</p>
      )}
      <div className="release-compatibility-list">
        {policies.length ? policies.map((policy) => (
          <article key={policy.platform}>
            <strong>{policy.platform.toUpperCase()}</strong>
            <span>Latest {policy.latestVersion} · minimum {policy.minimumVersion}</span>
            <span>{policy.enforcementMode} · effective {formatDate(policy.effectiveAt)}</span>
          </article>
        )) : <p className="pum-info">No mobile compatibility policies have been recorded.</p>}
      </div>
    </section>
  )
}

function FeatureCohortManagement({ cohorts, onRefresh, setError, setNotice, user }) {
  const [cohortKey, setCohortKey] = useState('')
  const [organizationIds, setOrganizationIds] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const canManage =
    user?.role === 'superadmin' ||
    user?.permissions?.includes('platform.features.manage')

  async function loadCohort() {
    setBusy(true)
    setError('')
    try {
      const result = await requestJson(
        `/api/v1/platform/features/cohorts/${encodeURIComponent(cohortKey.trim())}`,
      )
      setOrganizationIds(result.organizationIds.join('\n'))
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const ids = organizationIds
        .split(/[\n,]/)
        .map((id) => id.trim())
        .filter(Boolean)
      const result = await mutate(
        `/api/v1/platform/features/cohorts/${encodeURIComponent(cohortKey.trim())}`,
        'PUT',
        { organizationIds: ids, reason },
      )
      setNotice(
        `Cohort ${result.cohortKey} now includes ${result.organizationCount} organization(s).`,
      )
      setOrganizationIds('')
      setReason('')
      onRefresh()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="release-panel">
      <div className="release-panel-heading">
        <div>
          <h2>Named rollout cohorts</h2>
          <p>Membership changes replace the full list and are blocked while a production rollout uses that cohort.</p>
        </div>
      </div>
      {cohorts.length ? (
        <ul className="release-cohort-list">
          {cohorts.map((cohort) => (
            <li key={cohort.cohortKey}>
              <code>{cohort.cohortKey}</code>
              <span>{cohort.organizationCount} organization(s)</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="pum-info">No named cohorts have been created.</p>
      )}
      {canManage && (
        <form className="release-form-grid" onSubmit={submit}>
          <label>
            Cohort name
            <input
              maxLength={120}
              onChange={(event) => setCohortKey(event.target.value)}
              required
              value={cohortKey}
            />
            {canManage && cohorts.some((cohort) => cohort.cohortKey === cohortKey.trim()) && (
              <button
                className="pum-secondary-button"
                disabled={busy}
                onClick={loadCohort}
                type="button"
              >
                Load current membership
              </button>
            )}
          </label>
          <label className="release-form-wide">
            Complete organization UUID list
            <textarea
              onChange={(event) => setOrganizationIds(event.target.value)}
              placeholder="One organization UUID per line"
              rows={4}
              value={organizationIds}
            />
          </label>
          <label className="release-form-wide">
            Reason
            <input
              maxLength={1000}
              minLength={10}
              onChange={(event) => setReason(event.target.value)}
              required
              value={reason}
            />
          </label>
          <button className="pum-primary-button" disabled={busy} type="submit">
            {busy ? 'Saving…' : 'Replace cohort membership'}
          </button>
        </form>
      )}
    </section>
  )
}

function ReleaseAudit({ events }) {
  return (
    <section className="release-panel">
      <h2>Release and feature audit history</h2>
      <p>Metadata only. Release note content and customer program data are not copied into audit events.</p>
      <div className="release-audit-list">
        {events.length ? events.map((event) => (
          <article key={event.id}>
            <div>
              <strong>{event.action.replaceAll('_', ' ')}</strong>
              <span>{event.targetType} · {event.targetId}</span>
            </div>
            <time>{formatDate(event.occurredAt)}</time>
            <p>{event.reason ?? 'No reason recorded'}</p>
            <small>{event.actorName ?? event.actorEmail ?? 'System'} · request {event.requestId}</small>
          </article>
        )) : <p className="pum-info">No release control audit events yet.</p>}
      </div>
    </section>
  )
}

function FeatureReleaseControls() {
  const [tab, setTab] = useState('features')
  const [user, setUser] = useState(null)
  const [features, setFeatures] = useState([])
  const [cohorts, setCohorts] = useState([])
  const [releases, setReleases] = useState([])
  const [policies, setPolicies] = useState([])
  const [auditEvents, setAuditEvents] = useState([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [loading, setLoading] = useState(true)

  const loadData = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [me, featureResult, cohortResult, releaseResult, compatibilityResult] =
        await Promise.all([
          requestJson('/api/auth/me'),
          requestJson('/api/v1/platform/features'),
          requestJson('/api/v1/platform/features/cohorts'),
          requestJson('/api/v1/platform/releases'),
          requestJson('/api/v1/platform/mobile-compatibility'),
        ])
      setUser(me.user)
      setFeatures(featureResult.flags ?? [])
      setCohorts(cohortResult.cohorts ?? [])
      setReleases(releaseResult.releases ?? [])
      setPolicies(compatibilityResult.policies ?? [])
    } catch (loadError) {
      setError(loadError.message)
    } finally {
      setLoading(false)
    }
  }, [])

  const loadAudit = useCallback(async () => {
    try {
      const result = await requestJson('/api/v1/platform/releases/audit?page=1&pageSize=50')
      setAuditEvents(result.events ?? [])
    } catch (loadError) {
      setError(loadError.message)
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(loadData, 0)
    return () => window.clearTimeout(timer)
  }, [loadData, refreshKey])

  useEffect(() => {
    if (tab !== 'audit') return undefined
    const timer = window.setTimeout(loadAudit, 0)
    return () => window.clearTimeout(timer)
  }, [tab, loadAudit, refreshKey])

  const featureNames = useMemo(
    () => new Map(features.map((feature) => [feature.key, feature.name])),
    [features],
  )
  const canReadAudit =
    user?.role === 'superadmin' ||
    user?.permissions?.includes('platform.releases.audit.read')

  return (
    <div className="feature-release-controls">
      <header className="release-module-heading">
        <div>
          <p className="admin-eyebrow">Platform product operations</p>
          <h1>Feature and release controls</h1>
          <p>
            Rollout controls affect feature presentation only. Backend permissions,
            organization status, plan entitlement, and security policy remain authoritative.
          </p>
        </div>
        <button
          className="pum-secondary-button"
          disabled={loading}
          onClick={() => setRefreshKey((key) => key + 1)}
          type="button"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </header>
      <nav aria-label="Feature and release sections" className="release-tabs">
        {[
          ['features', 'Feature catalogue and rollouts'],
          ['releases', 'Releases and notes'],
          ['mobile', 'Mobile compatibility'],
          ['audit', 'Audit history'],
        ].map(([id, label]) => (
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
      {error && <p className="pum-error" role="alert">{error}</p>}
      {notice && <p className="pum-notice" role="status">{notice}</p>}
      {loading ? (
        <p className="pum-info" role="status">Loading release controls…</p>
      ) : tab === 'features' ? (
        <>
          <section className="release-panel">
            <div className="release-panel-heading">
              <div>
                <h2>Feature catalogue</h2>
                <p>Unknown features default off. Stable keys are immutable after creation.</p>
              </div>
              <span className="release-count">{features.length} feature(s)</span>
            </div>
            <div className="release-catalogue-grid">
              {features.map((feature) => (
                <article key={feature.key}>
                  <div className="release-record-heading">
                    <div><strong>{feature.name}</strong><code>{feature.key}</code></div>
                    <span className={`release-status-pill is-${feature.status}`}>{feature.status}</span>
                  </div>
                  <p>{feature.description}</p>
                  <dl>
                    <div><dt>Owner</dt><dd>{feature.ownerModule}</dd></div>
                    <div><dt>Risk</dt><dd>{feature.riskLevel ?? 'unclassified'}</dd></div>
                    <div><dt>Clients</dt><dd>{feature.supportedClients?.join(', ') ?? 'not recorded'}</dd></div>
                    <div><dt>Entitlement</dt><dd>{feature.requiredEntitlement ?? 'None specified'}</dd></div>
                    <div><dt>Default by environment</dt><dd>{environments.map((environment) => `${environment}: ${feature.defaultStates?.[environment] ? 'on' : 'off'}`).join(' · ')}</dd></div>
                  </dl>
                  {feature.dependencies?.length > 0 && (
                    <p className="release-dependencies">
                      Depends on: {feature.dependencies.map((dependency) =>
                        dependency.dependencyKey
                          ? featureNames.get(dependency.dependencyKey) ?? dependency.dependencyKey
                          : dependency.requiredEntitlement ?? dependency.requiredPermission,
                      ).join(', ')}
                    </p>
                  )}
                  {feature.linkedReference && <code>{feature.linkedReference}</code>}
                </article>
              ))}
            </div>
            <FeatureDefinitionForm
              onCreated={() => {
                setNotice('Feature definition created. It is off by default until a rollout is configured.')
                setRefreshKey((key) => key + 1)
              }}
              setError={setError}
              user={user}
            />
          </section>
          <FeatureCohortManagement
            cohorts={cohorts}
            onRefresh={() => setRefreshKey((key) => key + 1)}
            setError={setError}
            setNotice={setNotice}
            user={user}
          />
          <PlatformConfiguration featureOnly />
        </>
      ) : tab === 'releases' ? (
        <ReleaseManagement
          onRefresh={() => setRefreshKey((key) => key + 1)}
          releases={releases}
          setError={setError}
          setNotice={setNotice}
          user={user}
        />
      ) : tab === 'mobile' ? (
        <MobileCompatibility
          onRefresh={() => setRefreshKey((key) => key + 1)}
          policies={policies}
          setError={setError}
          setNotice={setNotice}
          user={user}
        />
      ) : canReadAudit ? (
        <ReleaseAudit events={auditEvents} />
      ) : (
        <p className="pum-info">The platform.releases.audit.read capability is required to view history.</p>
      )}
    </div>
  )
}

export default FeatureReleaseControls
