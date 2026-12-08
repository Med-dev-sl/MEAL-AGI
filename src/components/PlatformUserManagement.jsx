import { useEffect, useMemo, useState } from 'react'
import AdminIcon from './AdminIcon.jsx'
import './PlatformUserManagement.css'

const emptyPagination = { page: 1, pageSize: 10, total: 0, pageCount: 0 }

const userStatusLabels = {
  invited: 'Invited',
  active: 'Active',
  suspended: 'Suspended',
  deactivated: 'Deactivated',
}

const invitationStatusLabels = {
  pending: 'Pending delivery',
  sent: 'Sent',
  delivery_pending: 'Sending',
  delivery_failed: 'Delivery failed',
  accepted: 'Accepted',
  expired: 'Expired',
  cancelled: 'Cancelled',
  not_invited: 'No invitation',
}

function formatDate(value) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? '—'
    : new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(date)
}

async function readResponse(response, fallback) {
  const result = await response.json()
  if (!response.ok) throw new Error(result.error ?? fallback)
  return result
}

function PlatformUserManagement() {
  const [configuration, setConfiguration] = useState(null)
  const [roles, setRoles] = useState([])
  const [users, setUsers] = useState([])
  const [pagination, setPagination] = useState(emptyPagination)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [roleKey, setRoleKey] = useState('')
  const [invitationStatus, setInvitationStatus] = useState('')
  const [mfaState, setMfaState] = useState('')
  const [lastSignInFrom, setLastSignInFrom] = useState('')
  const [lastSignInTo, setLastSignInTo] = useState('')
  const [sort, setSort] = useState('created')
  const [order, setOrder] = useState('desc')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [selectedId, setSelectedId] = useState('')
  const [profile, setProfile] = useState(null)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [invite, setInvite] = useState({
    email: '',
    displayName: '',
    roleKey: '',
    expiresInHours: 72,
    reason: '',
  })
  const [cancelReason, setCancelReason] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)

  const searchParams = useMemo(
    () =>
      new URLSearchParams({
        q: query.trim(),
        status,
        role: roleKey,
        invitationStatus,
        mfaState,
        lastSignInFrom,
        lastSignInTo,
        sort,
        order,
        page: String(page),
        pageSize: String(pageSize),
      }).toString(),
    [
      invitationStatus,
      lastSignInFrom,
      lastSignInTo,
      mfaState,
      order,
      page,
      pageSize,
      query,
      roleKey,
      sort,
      status,
    ],
  )

  useEffect(() => {
    let active = true
    async function loadSetup() {
      try {
        const [configResponse, rolesResponse] = await Promise.all([
          fetch('/api/v1/platform/users/configuration', {
            credentials: 'same-origin',
            cache: 'no-store',
          }),
          fetch('/api/v1/platform/roles', {
            credentials: 'same-origin',
            cache: 'no-store',
          }),
        ])
        const [configResult, rolesResult] = await Promise.all([
          readResponse(configResponse, 'Could not load platform-user configuration.'),
          readResponse(rolesResponse, 'Could not load platform roles.'),
        ])
        if (active) {
          setConfiguration(configResult)
          setRoles(rolesResult.roles)
        }
      } catch (loadError) {
        if (active) setError(loadError.message || 'Could not load platform-user configuration.')
      }
    }
    loadSetup()
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    async function loadUsers() {
      setLoading(true)
      try {
        const response = await fetch(`/api/v1/platform/users?${searchParams}`, {
          credentials: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        })
        const result = await readResponse(response, 'Could not load platform users.')
        if (active) {
          setUsers(result.users)
          setPagination(result.pagination)
        }
      } catch (loadError) {
        if (active && loadError.name !== 'AbortError') {
          setError(loadError.message || 'Could not load platform users.')
        }
      } finally {
        if (active) setLoading(false)
      }
    }
    loadUsers()
    return () => {
      active = false
      controller.abort()
    }
  }, [refresh, searchParams])

  useEffect(() => {
    if (!selectedId) return undefined
    let active = true
    const controller = new AbortController()
    async function loadProfile() {
      try {
        const response = await fetch(`/api/v1/platform/users/${selectedId}`, {
          credentials: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        })
        const result = await readResponse(response, 'Could not load this platform-user profile.')
        if (active) setProfile(result)
      } catch (loadError) {
        if (active && loadError.name !== 'AbortError') {
          setError(loadError.message || 'Could not load this platform-user profile.')
        }
      }
    }
    loadProfile()
    return () => {
      active = false
      controller.abort()
    }
  }, [selectedId, refresh])

  const selectedRole = roles.find((item) => item.roleKey === invite.roleKey)
  const visibleProfile =
    selectedId && profile?.user.id === selectedId ? profile : null

  function updateFilter(setter, value) {
    setter(value)
    setPage(1)
    setError('')
  }

  async function getCsrfToken() {
    const response = await fetch('/api/auth/csrf', {
      credentials: 'same-origin',
      cache: 'no-store',
    })
    const result = await readResponse(response, 'Could not start a secure platform-user action.')
    return result.csrfToken
  }

  async function submitInvitation(event) {
    event.preventDefault()
    if (
      !window.confirm(
        `Send a platform invitation to ${invite.email.trim()} as ${selectedRole?.name ?? 'the selected role'}?`,
      )
    ) {
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const csrfToken = await getCsrfToken()
      const response = await fetch('/api/v1/platform/users/invitations', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify(invite),
      })
      const result = await response.json()
      if (!response.ok) {
        if (result.userId) {
          setSelectedId(result.userId)
          setRefresh((value) => value + 1)
        }
        throw new Error(result.error ?? 'Could not send this invitation.')
      }
      setInviteOpen(false)
      setInvite({ email: '', displayName: '', roleKey: '', expiresInHours: 72, reason: '' })
      setSelectedId(result.invitation.userId)
      setNotice(result.message ?? 'Invitation is being sent.')
      setRefresh((value) => value + 1)
    } catch (requestError) {
      setError(requestError.message || 'Could not send this invitation.')
    } finally {
      setSaving(false)
    }
  }

  async function resendInvitation() {
    if (!profile || !window.confirm(`Resend the invitation to ${profile.user.workEmail}? The previous link will be invalidated.`)) {
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const csrfToken = await getCsrfToken()
      const response = await fetch(
        `/api/v1/platform/users/${profile.user.id}/resend-invitation`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken,
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify({}),
        },
      )
      const result = await response.json()
      if (!response.ok) {
        setRefresh((value) => value + 1)
        throw new Error(result.error ?? 'Could not resend this invitation.')
      }
      setNotice(result.message ?? 'Replacement invitation sent.')
      setRefresh((value) => value + 1)
    } catch (requestError) {
      setError(requestError.message || 'Could not resend this invitation.')
    } finally {
      setSaving(false)
    }
  }

  async function cancelInvitation(event) {
    event.preventDefault()
    if (!profile || !window.confirm(`Cancel the pending account for ${profile.user.workEmail}?`)) {
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const csrfToken = await getCsrfToken()
      const response = await fetch(
        `/api/v1/platform/users/${profile.user.id}/cancel-invitation`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken,
          },
          body: JSON.stringify({ reason: cancelReason.trim() }),
        },
      )
      await readResponse(response, 'Could not cancel this invitation.')
      setCancelReason('')
      setNotice('Invitation cancelled. The platform account remains in the audit history.')
      setRefresh((value) => value + 1)
    } catch (requestError) {
      setError(requestError.message || 'Could not cancel this invitation.')
    } finally {
      setSaving(false)
    }
  }

  function toggleSort(nextSort) {
    if (sort === nextSort) setOrder((value) => (value === 'asc' ? 'desc' : 'asc'))
    else {
      setSort(nextSort)
      setOrder('asc')
    }
    setPage(1)
  }

  return (
    <section aria-labelledby="platform-users-title" className="platform-users">
      <header className="platform-users-heading">
        <div>
          <p className="admin-eyebrow">Platform administration</p>
          <h1 id="platform-users-title">Platform user management</h1>
          <p>
            Manage internal platform staff only. NGO workspace users and permissions are not managed here.
          </p>
        </div>
        <button
          className="pum-primary-button"
          disabled={!configuration?.emailConfigured || !configuration?.acceptanceEnabled}
          onClick={() => {
            setInviteOpen((value) => !value)
            setError('')
          }}
          type="button"
        >
          <AdminIcon name="users" size={16} />
          {inviteOpen ? 'Close invitation' : 'Invite staff'}
        </button>
      </header>

      {configuration && (
        <div className="pum-readiness" role="status">
          <span className={configuration.emailConfigured ? 'is-ready' : 'is-missing'}>
            Resend {configuration.emailConfigured ? 'connected' : 'not configured'}
          </span>
          <span className={configuration.identityProviderSettingsPresent ? 'is-ready' : 'is-missing'}>
            OIDC settings {configuration.identityProviderSettingsPresent ? 'present' : 'missing'}
          </span>
          <strong>
            Privileged access requires a fresh provider MFA claim (
            {configuration.mfaAmrValues.join(', ') || 'configured ACR'}).
          </strong>
        </div>
      )}
      {(!configuration?.emailConfigured || !configuration?.acceptanceEnabled) && (
        <p className="pum-info" role="note">
          Invitations need both Resend and OIDC configured. Set <code>RESEND_API_KEY</code>,
          verified <code>RESEND_FROM_EMAIL</code>, and OIDC settings in the server
          environment, then restart the API.
        </p>
      )}
      {error && <p className="pum-error" role="alert">{error}</p>}
      {notice && <p className="pum-notice" role="status">{notice}</p>}

      {inviteOpen && (
        <form className="pum-invite-form" onSubmit={submitInvitation}>
          <div className="pum-form-heading">
            <div>
              <p className="admin-eyebrow">New staff access</p>
              <h2>Send platform invitation</h2>
            </div>
            <span>Superadmin role grants are unavailable pending second-person approval.</span>
          </div>
          <div className="pum-form-grid">
            <label>
              Work email
              <input
                autoComplete="email"
                maxLength={254}
                onChange={(event) => setInvite({ ...invite, email: event.target.value })}
                required
                type="email"
                value={invite.email}
              />
            </label>
            <label>
              Full name
              <input
                autoComplete="name"
                maxLength={120}
                onChange={(event) => setInvite({ ...invite, displayName: event.target.value })}
                required
                value={invite.displayName}
              />
            </label>
            <label>
              Platform role
              <select
                onChange={(event) => setInvite({ ...invite, roleKey: event.target.value })}
                required
                value={invite.roleKey}
              >
                <option value="">Select a role</option>
                {roles.filter((item) => item.assignable).map((item) => (
                  <option key={item.roleKey} value={item.roleKey}>{item.name}</option>
                ))}
              </select>
            </label>
            <label>
              Invitation expires in
              <select
                onChange={(event) =>
                  setInvite({ ...invite, expiresInHours: Number(event.target.value) })
                }
                value={invite.expiresInHours}
              >
                <option value={24}>24 hours</option>
                <option value={72}>72 hours</option>
                <option value={168}>7 days</option>
              </select>
            </label>
            <label className="pum-field-wide">
              Reason for access
              <textarea
                maxLength={1000}
                onChange={(event) => setInvite({ ...invite, reason: event.target.value })}
                placeholder="Record the operational reason for this invitation."
                rows={3}
                value={invite.reason}
              />
            </label>
          </div>
          {selectedRole && (
            <div className="pum-role-preview">
              <strong>{selectedRole.name}</strong>
              <span>{selectedRole.description}</span>
              <p>
                {selectedRole.mfaRequired
                  ? 'MFA will be required by policy. Enrollment cannot be enforced until OIDC is integrated.'
                  : 'This role does not currently have a privileged capability requiring mandatory MFA.'}
              </p>
              <ul>
                {selectedRole.permissions.map((permission) => (
                  <li key={permission.key}>
                    <code>{permission.key}</code> — {permission.description}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="pum-form-actions">
            <button
              className="pum-secondary-button"
              onClick={() => setInviteOpen(false)}
              type="button"
            >
              Cancel
            </button>
            <button className="pum-primary-button" disabled={saving} type="submit">
              {saving ? 'Sending…' : 'Confirm and send invitation'}
            </button>
          </div>
        </form>
      )}

      <div className="pum-filter-bar">
        <label className="pum-search">
          <AdminIcon name="search" size={15} />
          <span className="pum-visually-hidden">Search by name, email, user ID, or identity subject</span>
          <input
            onChange={(event) => updateFilter(setQuery, event.target.value)}
            placeholder="Search platform staff"
            type="search"
            value={query}
          />
        </label>
        <label>
          <span>Status</span>
          <select onChange={(event) => updateFilter(setStatus, event.target.value)} value={status}>
            <option value="">All statuses</option>
            {Object.entries(userStatusLabels).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label>
          <span>Role</span>
          <select onChange={(event) => updateFilter(setRoleKey, event.target.value)} value={roleKey}>
            <option value="">All roles</option>
            {roles.map((item) => <option key={item.roleKey} value={item.roleKey}>{item.name}</option>)}
          </select>
        </label>
        <label>
          <span>Invitation</span>
          <select
            onChange={(event) => updateFilter(setInvitationStatus, event.target.value)}
            value={invitationStatus}
          >
            <option value="">All invitation states</option>
            {Object.entries(invitationStatusLabels).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label>
          <span>MFA</span>
          <select onChange={(event) => updateFilter(setMfaState, event.target.value)} value={mfaState}>
            <option value="">All MFA states</option>
            <option value="required">Required</option>
            <option value="enrolled">Enrolled</option>
            <option value="incomplete">Incomplete</option>
            <option value="not_available">Not available</option>
          </select>
        </label>
        <label>
          <span>Last sign-in from</span>
          <input
            max={lastSignInTo || undefined}
            onChange={(event) => updateFilter(setLastSignInFrom, event.target.value)}
            type="date"
            value={lastSignInFrom}
          />
        </label>
        <label>
          <span>Last sign-in to</span>
          <input
            min={lastSignInFrom || undefined}
            onChange={(event) => updateFilter(setLastSignInTo, event.target.value)}
            type="date"
            value={lastSignInTo}
          />
        </label>
      </div>

      <div className="pum-directory-card">
        <div className="pum-directory-summary">
          <div>
            <strong>{pagination.total} platform staff account{pagination.total === 1 ? '' : 's'}</strong>
            <span>Customer NGO users are excluded from this directory.</span>
          </div>
          <label>
            <span>Rows</span>
            <select
              onChange={(event) => {
                setPageSize(Number(event.target.value))
                setPage(1)
              }}
              value={pageSize}
            >
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
            </select>
          </label>
        </div>
        <div className="pum-table-scroll">
          <table>
            <thead>
              <tr>
                <th><button onClick={() => toggleSort('name')} type="button">Name / email</button></th>
                <th><button onClick={() => toggleSort('role')} type="button">Platform roles</button></th>
                <th><button onClick={() => toggleSort('status')} type="button">Status</button></th>
                <th>MFA</th>
                <th>Invitation</th>
                <th>Invited</th>
                <th><button onClick={() => toggleSort('last_sign_in')} type="button">Last sign-in</button></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td className="pum-empty" colSpan="7">Loading platform staff…</td></tr>
              ) : users.length === 0 ? (
                <tr><td className="pum-empty" colSpan="7">No platform accounts match these filters.</td></tr>
              ) : users.map((item) => (
                <tr className={selectedId === item.id ? 'is-selected' : ''} key={item.id}>
                  <td>
                    <button className="pum-user-link" onClick={() => setSelectedId(item.id)} type="button">
                      <strong>{item.displayName}</strong>
                      <span>{item.workEmail}</span>
                    </button>
                  </td>
                  <td>
                    <div className="pum-role-list">
                      {item.roles.map((userRole) => <span key={userRole.key}>{userRole.name}</span>)}
                    </div>
                  </td>
                  <td><span className={`pum-status is-${item.status}`}>{userStatusLabels[item.status]}</span></td>
                  <td>{item.mfaState === 'required' ? 'Required' : item.mfaState === 'enrolled' ? 'Enrolled' : item.mfaState === 'incomplete' ? 'Incomplete' : 'Unavailable'}</td>
                  <td>{invitationStatusLabels[item.invitationStatus] ?? '—'}</td>
                  <td>{formatDate(item.invitedAt)}</td>
                  <td>{formatDate(item.lastSignInAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="pum-pagination">
          <span>
            {pagination.total === 0
              ? 'No accounts'
              : `Page ${pagination.page} of ${Math.max(1, pagination.pageCount)}`}
          </span>
          <div>
            <button
              className="pum-secondary-button"
              disabled={page <= 1 || loading}
              onClick={() => setPage((value) => Math.max(1, value - 1))}
              type="button"
            >
              Previous
            </button>
            <button
              className="pum-secondary-button"
              disabled={page >= pagination.pageCount || loading}
              onClick={() => setPage((value) => value + 1)}
              type="button"
            >
              Next
            </button>
          </div>
        </div>
      </div>

      {visibleProfile && (
        <section aria-labelledby="pum-profile-title" className="pum-profile">
          <header className="pum-profile-heading">
            <div>
              <p className="admin-eyebrow">Platform account</p>
              <h2 id="pum-profile-title">{visibleProfile.user.displayName}</h2>
              <p>{visibleProfile.user.workEmail}</p>
            </div>
            <button
              aria-label="Close profile"
              className="pum-icon-button"
              onClick={() => setSelectedId('')}
              type="button"
            >
              ×
            </button>
          </header>
          <dl className="pum-profile-grid">
            <div><dt>Account status</dt><dd>{userStatusLabels[visibleProfile.user.status]}</dd></div>
            <div><dt>MFA state</dt><dd>{visibleProfile.user.mfaState}</dd></div>
            <div><dt>Identity-provider subject</dt><dd>{visibleProfile.user.identitySubject ?? 'Not linked'}</dd></div>
            <div><dt>Created</dt><dd>{formatDate(visibleProfile.user.createdAt)}</dd></div>
            <div><dt>Last sign-in</dt><dd>{formatDate(visibleProfile.user.lastSignInAt)}</dd></div>
            <div><dt>OIDC settings</dt><dd>{visibleProfile.identityProviderSettingsPresent ? 'Present; sign-in integration still pending' : 'Missing'}</dd></div>
          </dl>
          <div className="pum-profile-section">
            <h3>Assigned roles and capabilities</h3>
            {visibleProfile.roles.map((item) => (
              <article className="pum-profile-role" key={item.roleKey}>
                <strong>{item.name}</strong>
                <p>{item.description}</p>
                <ul>
                  {(item.permissions ?? []).map((permission) => (
                    <li key={permission.key}><code>{permission.key}</code> — {permission.description}</li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
          {visibleProfile.user.status === 'invited' && (
            <div className="pum-profile-actions">
              <button
                className="pum-secondary-button"
                disabled={
                  saving ||
                  !configuration?.emailConfigured ||
                  !configuration?.acceptanceEnabled
                }
                onClick={resendInvitation}
                type="button"
              >
                Resend invitation
              </button>
              <form onSubmit={cancelInvitation}>
                <label>
                  Cancellation reason
                  <input
                    maxLength={1000}
                    onChange={(event) => setCancelReason(event.target.value)}
                    required
                    value={cancelReason}
                  />
                </label>
                <button className="pum-danger-button" disabled={saving} type="submit">
                  Cancel pending account
                </button>
              </form>
            </div>
          )}
          <div className="pum-profile-section">
            <h3>Invitation history</h3>
            {visibleProfile.invitations.length ? (
              <ul className="pum-timeline">
                {visibleProfile.invitations.map((item) => (
                  <li key={item.id}>
                    <strong>{invitationStatusLabels[item.status] ?? item.status}</strong>
                    <span>Created {formatDate(item.createdAt)} · expires {formatDate(item.expiresAt)}</span>
                    <span>Invited by {item.invitedBy} · resends {item.resendCount}</span>
                  </li>
                ))}
              </ul>
            ) : <p>No invitation history.</p>}
          </div>
          <div className="pum-profile-section">
            <h3>Administrative audit timeline</h3>
            {visibleProfile.audit.length ? (
              <ol className="pum-timeline">
                {visibleProfile.audit.map((event) => (
                  <li key={event.id}>
                    <strong>{event.action.replaceAll('.', ' ')}</strong>
                    <span>{formatDate(event.occurredAt)} · {event.actorEmail}</span>
                    {event.reason && <span>Reason: {event.reason}</span>}
                  </li>
                ))}
              </ol>
            ) : <p>No administrative activity recorded.</p>}
          </div>
        </section>
      )}
    </section>
  )
}

export default PlatformUserManagement
