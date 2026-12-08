import { useCallback, useEffect, useState } from 'react'
import './SupportAccess.css'

const categoryLabels = {
  account_access: 'Account access',
  billing_or_plan: 'Billing or plan',
  integration: 'Integration',
  data_import: 'Data import',
  system_issue: 'System issue',
  other: 'Other',
}

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
  })
  const result = await response.json()
  if (!response.ok) {
    throw new Error(result.error ?? 'The support access request failed.')
  }
  return result
}

async function csrfHeaders(extraHeaders = {}) {
  const { csrfToken } = await requestJson('/api/auth/csrf')
  return { 'X-CSRF-Token': csrfToken, ...extraHeaders }
}

function formatDate(value) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString()
}

function SupportAccess() {
  const [requests, setRequests] = useState([])
  const [organizations, setOrganizations] = useState([])
  const [organizationQuery, setOrganizationQuery] = useState('')
  const [selectedOrganization, setSelectedOrganization] = useState(null)
  const [requestForm, setRequestForm] = useState({
    ticketRef: '',
    category: 'system_issue',
    purpose: '',
  })
  const [metadata, setMetadata] = useState(null)
  const [selectedRequestId, setSelectedRequestId] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)

  const loadRequests = useCallback(async () => {
    setLoading(true)
    try {
      const result = await requestJson('/api/v1/platform/support/requests')
      setRequests(result.requests)
      setError('')
    } catch (loadError) {
      setError(loadError.message)
    } finally {
      setLoading(false)
    }
  }, [])

  async function searchOrganizations(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const result = await requestJson(
        `/api/v1/platform/support/organizations?q=${encodeURIComponent(organizationQuery)}`,
      )
      setOrganizations(result.organizations)
      setNotice(
        result.organizations.length
          ? 'Choose the organization for this support ticket.'
          : 'No organizations matched that search.',
      )
    } catch (searchError) {
      setError(searchError.message)
    } finally {
      setBusy(false)
    }
  }

  async function createRequest(event) {
    event.preventDefault()
    if (!selectedOrganization) {
      setError('Search for and select an organization first.')
      return
    }

    setBusy(true)
    setError('')
    setNotice('')
    try {
      const headers = await csrfHeaders({
        'Content-Type': 'application/json',
        'Idempotency-Key': window.crypto.randomUUID(),
      })
      const result = await requestJson('/api/v1/platform/support/requests', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          organizationId: selectedOrganization.id,
          ticketRef: requestForm.ticketRef,
          category: requestForm.category,
          purpose: requestForm.purpose,
        }),
      })
      setNotice('Metadata-only support request opened. It expires in 30 minutes.')
      setRequestForm({ ticketRef: '', category: 'system_issue', purpose: '' })
      setSelectedRequestId(result.request.id)
      await loadRequests()
    } catch (createError) {
      setError(createError.message)
    } finally {
      setBusy(false)
    }
  }

  async function viewMetadata(supportRequest) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await requestJson(
        `/api/v1/platform/support/requests/${supportRequest.id}/metadata`,
      )
      setSelectedRequestId(supportRequest.id)
      setMetadata(result)
    } catch (viewError) {
      setError(viewError.message)
      setMetadata(null)
    } finally {
      setBusy(false)
    }
  }

  async function closeRequest(supportRequest) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const headers = await csrfHeaders({
        'Idempotency-Key': window.crypto.randomUUID(),
      })
      await requestJson(
        `/api/v1/platform/support/requests/${supportRequest.id}/close`,
        { method: 'POST', headers },
      )
      setMetadata(null)
      setNotice('Support request closed. Metadata access is no longer available.')
      await loadRequests()
    } catch (closeError) {
      setError(closeError.message)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    let active = true
    requestJson('/api/v1/platform/support/requests')
      .then((result) => {
        if (active) {
          setRequests(result.requests)
          setError('')
        }
      })
      .catch((loadError) => {
        if (active) setError(loadError.message)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  const selectedRequest = requests.find((item) => item.id === selectedRequestId)

  useEffect(() => {
    if (!metadata || !selectedRequest) return undefined
    const remaining = new Date(selectedRequest.expiresAt).getTime() - Date.now()
    const timer = window.setTimeout(() => {
      setMetadata(null)
      setNotice('The support metadata access window has expired.')
    }, Math.max(remaining, 0))
    return () => window.clearTimeout(timer)
  }, [metadata, selectedRequest])

  return (
    <div className="platform-users support-access">
      <header className="platform-users-heading">
        <div>
          <p className="admin-eyebrow">Platform support operations</p>
          <h1>Support access</h1>
          <p>
            Time-limited, read-only access to organization account metadata for
            a documented support ticket.
          </p>
        </div>
      </header>

      <div className="support-access-banner" role="note">
        <strong>Metadata only — no NGO project content</strong>
        <span>
          This first release does not access submissions, forms, feedback,
          safeguarding records, files, or tenant workspaces. NGO approval and
          resource-scoped grants are deferred until NGO identity and dashboard
          services exist.
        </span>
      </div>

      {error && <p className="pum-error" role="alert">{error}</p>}
      {notice && <p className="pum-notice" role="status">{notice}</p>}

      <section aria-labelledby="support-request-title" className="pum-invite-form">
        <div className="pum-form-heading">
          <h2 id="support-request-title">Open a support request</h2>
          <span>Metadata access expires automatically after 30 minutes.</span>
        </div>

        <form onSubmit={searchOrganizations}>
          <div className="support-organization-search">
            <label htmlFor="support-org-search">Find an organization</label>
            <input
              id="support-org-search"
              maxLength={120}
              onChange={(event) => {
                setOrganizationQuery(event.target.value)
                setSelectedOrganization(null)
              }}
              placeholder="Search by organization name or workspace slug"
              value={organizationQuery}
            />
            <button className="pum-secondary-button" disabled={busy} type="submit">
              Search
            </button>
          </div>
        </form>

        {organizations.length > 0 && (
          <ul className="support-organization-results">
            {organizations.map((organization) => (
              <li key={organization.id}>
                <span>
                  <strong>{organization.displayName}</strong>
                  <small>{organization.country} · {organization.status}</small>
                </span>
                <button
                  aria-pressed={selectedOrganization?.id === organization.id}
                  className="pum-secondary-button"
                  onClick={() => setSelectedOrganization(organization)}
                  type="button"
                >
                  {selectedOrganization?.id === organization.id ? 'Selected' : 'Select'}
                </button>
              </li>
            ))}
          </ul>
        )}

        {selectedOrganization && (
          <p className="support-selected-organization">
            Organization selected: <strong>{selectedOrganization.displayName}</strong>
          </p>
        )}

        <form className="support-request-form" onSubmit={createRequest}>
          <div className="pum-form-grid">
            <label>
              Support ticket / incident ID
              <input
                autoComplete="off"
                maxLength={160}
                onChange={(event) =>
                  setRequestForm((form) => ({ ...form, ticketRef: event.target.value }))
                }
                required
                value={requestForm.ticketRef}
              />
            </label>
            <label>
              Issue category
              <select
                onChange={(event) =>
                  setRequestForm((form) => ({ ...form, category: event.target.value }))
                }
                value={requestForm.category}
              >
                {Object.entries(categoryLabels).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
            <label className="support-purpose-field">
              Purpose / justification
              <textarea
                maxLength={1000}
                onChange={(event) =>
                  setRequestForm((form) => ({ ...form, purpose: event.target.value }))
                }
                required
                rows={3}
                value={requestForm.purpose}
              />
            </label>
          </div>
          <button
            className="pum-primary-button"
            disabled={busy || !selectedOrganization}
            type="submit"
          >
            Open metadata-only request
          </button>
        </form>
      </section>

      <section aria-labelledby="support-requests-title" className="support-requests-section">
        <div className="pum-form-heading">
          <h2 id="support-requests-title">Support request history</h2>
          <button className="pum-secondary-button" disabled={loading} onClick={loadRequests} type="button">
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        </div>
        {requests.length ? (
          <ul className="support-request-list">
            {requests.map((supportRequest) => (
              <li key={supportRequest.id}>
                <div>
                  <strong>{supportRequest.organizationName}</strong>
                  <span>{supportRequest.ticketRef} · {categoryLabels[supportRequest.category]}</span>
                  <small>
                    {supportRequest.status} · expires {formatDate(supportRequest.expiresAt)}
                  </small>
                  <p>{supportRequest.purpose}</p>
                </div>
                <div className="support-request-actions">
                  {supportRequest.status === 'open' && (
                    <>
                      <button
                        className="pum-secondary-button"
                        disabled={busy}
                        onClick={() => viewMetadata(supportRequest)}
                        type="button"
                      >
                        View metadata
                      </button>
                      <button
                        className="pum-danger-button"
                        disabled={busy}
                        onClick={() => closeRequest(supportRequest)}
                        type="button"
                      >
                        Close request
                      </button>
                    </>
                  )}
                  {supportRequest.status !== 'open' && (
                    <span className="support-closed-label">No active access</span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="support-empty-state">
            {loading ? 'Loading requests…' : 'No support requests have been opened.'}
          </p>
        )}
      </section>

      {metadata && selectedRequest && (
        <section aria-labelledby="support-metadata-title" className="support-metadata-panel">
          <div className="pum-form-heading">
            <div>
              <h2 id="support-metadata-title">Read-only account metadata</h2>
              <span>
                {metadata.organization.displayName} · ticket {selectedRequest.ticketRef}
              </span>
            </div>
            <strong>Support access · expires {formatDate(selectedRequest.expiresAt)}</strong>
          </div>
          <dl className="support-metadata-grid">
            {[
              ['Workspace', metadata.organization.slug],
              ['Legal name', metadata.organization.legalName],
              ['Country', metadata.organization.country],
              ['Account status', metadata.organization.status],
              ['Created', formatDate(metadata.organization.createdAt)],
              ['Last updated', formatDate(metadata.organization.updatedAt)],
              ['Current plan', metadata.organization.currentPlan?.name ?? 'No active plan'],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value || '—'}</dd>
              </div>
            ))}
          </dl>
          <h3>Usage aggregates</h3>
          {metadata.organization.usageAggregates.length ? (
            <div className="support-usage-list">
              {metadata.organization.usageAggregates.map((item) => (
                <div key={`${item.meterKey}-${item.periodStart}`}>
                  <strong>{item.meterKey.replaceAll('_', ' ')}</strong>
                  <span>{item.quantity}</span>
                  <small>
                    {item.periodStart} to {item.periodEnd} · measured {formatDate(item.measuredAt)}
                  </small>
                </div>
              ))}
            </div>
          ) : (
            <p>No usage aggregates have been measured.</p>
          )}
          <h3>Access audit events</h3>
          <ol className="support-event-list">
            {metadata.events.map((event) => (
              <li key={event.id}>
                <strong>{event.action.replaceAll('_', ' ')}</strong>
                <span>{event.resourceType.replaceAll('_', ' ')}</span>
                <time dateTime={event.occurredAt}>{formatDate(event.occurredAt)}</time>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  )
}

export default SupportAccess
