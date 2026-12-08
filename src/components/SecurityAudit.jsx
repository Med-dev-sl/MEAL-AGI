import { useEffect, useState } from 'react'
import './SecurityAudit.css'

const categoryLabels = {
  security: 'Security',
  platform_operator: 'Platform operator',
  support: 'Support access',
}

const outcomeOptions = ['success', 'denied', 'failed', 'pending']
const severityOptions = ['low', 'medium', 'high', 'critical']

const emptyFilters = {
  q: '',
  category: '',
  outcome: '',
  severity: '',
  from: '',
  to: '',
}

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
  })
  const result = await response.json()
  if (!response.ok) {
    throw new Error(result.error ?? 'The audit request failed.')
  }
  return result
}

function formatDateTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString()
}

function formatEventType(value) {
  if (!value) return 'Unknown event'
  return String(value).replaceAll('_', ' ').replaceAll('.', ' · ')
}

function shortId(value) {
  if (!value) return '—'
  const text = String(value)
  return text.length > 20 ? `${text.slice(0, 10)}…${text.slice(-6)}` : text
}

function SecurityAudit() {
  const [summary, setSummary] = useState(null)
  const [events, setEvents] = useState([])
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 25,
    total: 0,
    pageCount: 0,
  })
  const [filters, setFilters] = useState(emptyFilters)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [refreshKey, setRefreshKey] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [detail, setDetail] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)

  useEffect(() => {
    let active = true
    requestJson('/api/v1/platform/security/overview')
      .then((result) => {
        if (active) setSummary(result.summary)
      })
      .catch((loadError) => {
        if (active) setError(loadError.message)
      })
    return () => {
      active = false
    }
  }, [refreshKey])

  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      setLoading(true)
      try {
        const params = new URLSearchParams({
          page: String(page),
          pageSize: String(pageSize),
        })
        for (const [key, value] of Object.entries(filters)) {
          const trimmed = value.trim()
          if (trimmed) params.set(key, trimmed)
        }
        const result = await requestJson(
          `/api/v1/platform/audit/events?${params}`,
          { signal: controller.signal },
        )
        setEvents(result.events)
        setPagination(result.pagination)
        setError('')
      } catch (loadError) {
        if (loadError.name !== 'AbortError') {
          setError(loadError.message)
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }, 200)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [filters, page, pageSize, refreshKey])

  function updateFilter(key, value) {
    setFilters((current) => ({ ...current, [key]: value }))
    setPage(1)
    setDetail(null)
  }

  function clearFilters() {
    setFilters(emptyFilters)
    setPage(1)
    setDetail(null)
  }

  function refresh() {
    setDetail(null)
    setRefreshKey((current) => current + 1)
  }

  async function viewEvent(eventId) {
    setDetailLoading(true)
    setError('')
    try {
      const result = await requestJson(
        `/api/v1/platform/audit/events/${encodeURIComponent(eventId)}`,
      )
      setDetail(result.event)
    } catch (detailError) {
      setError(detailError.message)
      setDetail(null)
    } finally {
      setDetailLoading(false)
    }
  }

  const summaryCards = [
    ['Failed sign-ins', summary?.failedSignIns, 'Last 24 hours'],
    ['Role or access changes', summary?.privilegedRoleChanges, 'Last 24 hours'],
    ['Denied or failed activity', summary?.deniedActivity, 'Last 24 hours'],
    ['Support access events', summary?.supportActivity, 'Last 24 hours'],
    ['Total events', summary?.totalEvents, 'Last 24 hours'],
  ]

  return (
    <div className="platform-users security-audit">
      <header className="platform-users-heading">
        <div>
          <p className="admin-eyebrow">Platform trust and safety</p>
          <h1>Security and audit</h1>
          <p>
            Search authentication, operator, organization, plan, and support-access
            activity across the platform. Events are read-only and account-scoped.
          </p>
        </div>
        <button
          className="pum-secondary-button"
          disabled={loading}
          onClick={refresh}
          type="button"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </header>

      {error && <p className="pum-error" role="alert">{error}</p>}

      <section aria-label="Security activity summary" className="security-summary-grid">
        {summaryCards.map(([label, value, note]) => (
          <article className="security-summary-card" key={label}>
            <span>{label}</span>
            <strong>{value ?? '—'}</strong>
            <small>{note}</small>
          </article>
        ))}
      </section>

      <section aria-labelledby="security-filters-title" className="pum-directory-card">
        <div className="pum-form-heading">
          <div>
            <h2 id="security-filters-title">Filter audit events</h2>
            <span>Search the latest 1,000 events per source.</span>
          </div>
        </div>
        <form className="security-filter-form" onSubmit={(event) => event.preventDefault()}>
          <label className="security-search-field">
            Search
            <input
              maxLength={200}
              onChange={(event) => updateFilter('q', event.target.value)}
              placeholder="Event, actor, target, request ID, or reason"
              value={filters.q}
            />
          </label>
          <label>
            Category
            <select
              onChange={(event) => updateFilter('category', event.target.value)}
              value={filters.category}
            >
              <option value="">All categories</option>
              {Object.entries(categoryLabels).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <label>
            Outcome
            <select
              onChange={(event) => updateFilter('outcome', event.target.value)}
              value={filters.outcome}
            >
              <option value="">All outcomes</option>
              {outcomeOptions.map((value) => (
                <option key={value} value={value}>{value}</option>
              ))}
            </select>
          </label>
          <label>
            Severity
            <select
              onChange={(event) => updateFilter('severity', event.target.value)}
              value={filters.severity}
            >
              <option value="">All severities</option>
              {severityOptions.map((value) => (
                <option key={value} value={value}>{value}</option>
              ))}
            </select>
          </label>
          <label>
            From
            <input
              onChange={(event) => updateFilter('from', event.target.value)}
              type="date"
              value={filters.from}
            />
          </label>
          <label>
            To
            <input
              onChange={(event) => updateFilter('to', event.target.value)}
              type="date"
              value={filters.to}
            />
          </label>
          <button className="pum-secondary-button" onClick={clearFilters} type="button">
            Clear
          </button>
        </form>
      </section>

      <section aria-labelledby="security-events-title" className="pum-directory-card">
        <div className="pum-form-heading">
          <div>
            <h2 id="security-events-title">Audit events</h2>
            <span>
              {pagination.total} matching event{pagination.total === 1 ? '' : 's'}
            </span>
          </div>
          <span>
            Page {pagination.page} of {Math.max(pagination.pageCount, 1)}
          </span>
        </div>

        <div className="security-table-scroll">
          <table className="security-table">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Category</th>
                <th scope="col">Event</th>
                <th scope="col">Severity</th>
                <th scope="col">Outcome</th>
                <th scope="col">Actor</th>
                <th scope="col">Target</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td className="security-empty" colSpan="8">Loading audit events…</td>
                </tr>
              ) : events.length === 0 ? (
                <tr>
                  <td className="security-empty" colSpan="8">
                    No audit events match these filters.
                  </td>
                </tr>
              ) : events.map((event) => (
                <tr key={event.id}>
                  <td>
                    <time dateTime={event.occurredAt}>{formatDateTime(event.occurredAt)}</time>
                  </td>
                  <td>
                    <span className={`security-badge security-category-${event.category}`}>
                      {categoryLabels[event.category] ?? event.category}
                    </span>
                  </td>
                  <td>
                    <strong>{formatEventType(event.eventType)}</strong>
                    {event.reasonCode && <small>{event.reasonCode}</small>}
                  </td>
                  <td>
                    <span className={`security-badge security-severity-${event.severity}`}>
                      {event.severity}
                    </span>
                  </td>
                  <td>
                    <span className={`security-badge security-outcome-${event.outcome}`}>
                      {event.outcome}
                    </span>
                  </td>
                  <td>{event.actorEmail || 'System'}</td>
                  <td>
                    <span>{formatEventType(event.targetType)}</span>
                    <small>{shortId(event.targetId)}</small>
                  </td>
                  <td>
                    <button
                      className="security-detail-button"
                      disabled={detailLoading}
                      onClick={() => viewEvent(event.id)}
                      type="button"
                    >
                      View
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="security-pagination">
          <label>
            Rows per page
            <select
              onChange={(event) => {
                setPageSize(Number(event.target.value))
                setPage(1)
                setDetail(null)
              }}
              value={pageSize}
            >
              {[25, 50, 100].map((size) => (
                <option key={size} value={size}>{size}</option>
              ))}
            </select>
          </label>
          <div className="security-pagination-controls">
            <button
              className="pum-secondary-button"
              disabled={loading || pagination.page <= 1}
              onClick={() => {
                setPage((current) => Math.max(current - 1, 1))
                setDetail(null)
              }}
              type="button"
            >
              Previous
            </button>
            <button
              className="pum-secondary-button"
              disabled={loading || pagination.page >= pagination.pageCount}
              onClick={() => {
                setPage((current) => current + 1)
                setDetail(null)
              }}
              type="button"
            >
              Next
            </button>
          </div>
        </div>
      </section>

      {detail && (
        <section aria-labelledby="security-detail-title" className="pum-profile security-event-detail">
          <div className="pum-form-heading">
            <div>
              <h2 id="security-detail-title">{formatEventType(detail.eventType)}</h2>
              <span>
                {categoryLabels[detail.category] ?? detail.category} ·{' '}
                {formatDateTime(detail.occurredAt)}
              </span>
            </div>
            <button
              className="pum-secondary-button"
              onClick={() => setDetail(null)}
              type="button"
            >
              Close
            </button>
          </div>

          <dl className="security-detail-grid">
            {[
              ['Event ID', detail.id],
              ['Severity', detail.severity],
              ['Outcome', detail.outcome],
              ['Actor', detail.actorEmail || 'System'],
              ['Target type', formatEventType(detail.targetType)],
              ['Target ID', detail.targetId],
              ['Organization ID', detail.organizationId],
              ['Reason code', detail.reasonCode],
              ['Source IP', detail.sourceIp],
              ['Client', detail.client],
              ['Request ID', detail.requestId],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value || '—'}</dd>
              </div>
            ))}
          </dl>

          {detail.relatedEventIds?.length > 0 && (
            <div className="security-related-events">
              <h3>Related events</h3>
              <p>{detail.relatedEventIds.join(', ')}</p>
            </div>
          )}

          <div className="security-changes">
            <h3>Recorded changes</h3>
            <pre>{JSON.stringify(detail.changes ?? {}, null, 2)}</pre>
          </div>
        </section>
      )}
    </div>
  )
}

export default SecurityAudit
