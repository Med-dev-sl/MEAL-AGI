import { useEffect, useState } from 'react'
import AdminIcon from './AdminIcon.jsx'
import OrganizationForm from './OrganizationForm.jsx'
import OrganizationProfile from './OrganizationProfile.jsx'
import './OrganizationManagement.css'

const statusLabels = {
  pending_setup: 'Pending setup',
  active: 'Active',
  suspended: 'Suspended',
  closure_scheduled: 'Closure scheduled',
  closed: 'Closed',
}

function OrganizationManagement() {
  const [view, setView] = useState('list')
  const [selectedId, setSelectedId] = useState('')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [country, setCountry] = useState('')
  const [plan, setPlan] = useState('')
  const [sort, setSort] = useState('created')
  const [order, setOrder] = useState('desc')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [organizations, setOrganizations] = useState([])
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 10,
    total: 0,
    pageCount: 0,
  })
  const [selected, setSelected] = useState(null)
  const [activity, setActivity] = useState([])
  const [loadingList, setLoadingList] = useState(true)
  const [loadingProfile, setLoadingProfile] = useState(false)
  const [savingError, setSavingError] = useState('')
  const [createdCredentials, setCreatedCredentials] = useState(null)
  const [resetCredentials, setResetCredentials] = useState(null)
  const [passwordResetTarget, setPasswordResetTarget] = useState('')
  const [passwordResetConfirmation, setPasswordResetConfirmation] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const [resettingAccountEmail, setResettingAccountEmail] = useState('')
  const [organizationAction, setOrganizationAction] = useState(null)
  const [actionConfirmation, setActionConfirmation] = useState('')
  const [updatingOrganizationState, setUpdatingOrganizationState] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [notice, setNotice] = useState('')
  const [reloadList, setReloadList] = useState(0)
  const [reloadProfile, setReloadProfile] = useState(0)

  const params = new URLSearchParams({
    q: search.trim(),
    status,
    country: country.trim(),
    plan: plan.trim(),
    sort,
    order,
    page: String(page),
    pageSize: String(pageSize),
  })
  const listQuery = params.toString()

  useEffect(() => {
    let active = true
    const controller = new AbortController()

    async function loadOrganizations() {
      try {
        const response = await fetch(
          `/api/v1/platform/organizations?${listQuery}`,
          { credentials: 'same-origin', cache: 'no-store', signal: controller.signal },
        )
        const result = await response.json()
        if (!response.ok) {
          throw new Error(result.error ?? 'Could not load organizations.')
        }
        if (active) {
          setOrganizations(result.organizations)
          setPagination(result.pagination)
        }
      } catch (error) {
        if (active && error.name !== 'AbortError') {
          setLoadError(error.message || 'Could not load organizations.')
        }
      } finally {
        if (active) setLoadingList(false)
      }
    }

    loadOrganizations()
    return () => {
      active = false
      controller.abort()
    }
  }, [listQuery, reloadList])

  useEffect(() => {
    if (!selectedId || view !== 'profile') return undefined

    let active = true
    const controller = new AbortController()

    async function loadProfile() {
      try {
        const response = await fetch(
          `/api/v1/platform/organizations/${selectedId}`,
          { credentials: 'same-origin', cache: 'no-store', signal: controller.signal },
        )
        const result = await response.json()
        if (!response.ok) {
          throw new Error(result.error ?? 'Could not load organization profile.')
        }
        if (active) {
          setSelected(result.organization)
          setActivity(result.activity)
        }
      } catch (error) {
        if (active && error.name !== 'AbortError') {
          setLoadError(error.message || 'Could not load organization profile.')
        }
      } finally {
        if (active) setLoadingProfile(false)
      }
    }

    loadProfile()
    return () => {
      active = false
      controller.abort()
    }
  }, [selectedId, view, reloadProfile])

  function openProfile(id) {
    setSelectedId(id)
    setSelected(null)
    setLoadingProfile(true)
    setLoadError('')
    setNotice('')
    setSavingError('')
    setView('profile')
  }

  function handleSaved(id, { logoError = '', loginCredentials = null } = {}) {
    setSelectedId(id)
    setSelected(null)
    setLoadingList(true)
    setLoadingProfile(true)
    setLoadError('')
    setView('profile')
    setSavingError('')
    const savedMessage = 'Organization details saved.'
    setNotice(logoError ? `${savedMessage} Logo update failed: ${logoError}` : savedMessage)
    setCreatedCredentials(loginCredentials?.length ? loginCredentials : null)
    setCopyStatus('')
    setReloadList((count) => count + 1)
    setReloadProfile((count) => count + 1)
  }

  function returnToList() {
    setView('list')
    setSelectedId('')
    setSelected(null)
    setNotice('')
    setSavingError('')
  }

  function requestArchive() {
    setSavingError('')
    setActionConfirmation('')
    setOrganizationAction({
      id: selected.id,
      displayName: selected.displayName,
      action: 'archive',
    })
  }

  function requestReopen() {
    setSavingError('')
    setActionConfirmation('')
    setOrganizationAction({
      id: selected.id,
      displayName: selected.displayName,
      action: 'reopen',
    })
  }

  function requestOrganizationAccountPasswordReset(email) {
    setSavingError('')
    setPasswordResetConfirmation('')
    setPasswordResetTarget(email)
  }

  async function resetOrganizationAccount(event) {
    event.preventDefault()
    if (
      !selected ||
      !passwordResetTarget ||
      passwordResetConfirmation.trim().toLowerCase() !== passwordResetTarget.toLowerCase()
    ) {
      return
    }

    const email = passwordResetTarget
    setSavingError('')
    setCopyStatus('')
    setResettingAccountEmail(email)
    try {
      const csrfResponse = await fetch('/api/auth/csrf', {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      const csrfResult = await csrfResponse.json()
      if (!csrfResponse.ok || !csrfResult.csrfToken) {
        throw new Error(csrfResult.error ?? 'Could not start a secure password reset.')
      }

      const response = await fetch(
        `/api/v1/platform/organizations/${selected.id}/accounts/password-reset`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfResult.csrfToken,
          },
          body: JSON.stringify({ email }),
        },
      )
      const result = await response.json()
      if (!response.ok) {
        throw new Error(result.error ?? 'Could not reset this organization account.')
      }

      setResetCredentials(result)
      setPasswordResetTarget('')
      setPasswordResetConfirmation('')
      setReloadProfile((count) => count + 1)
    } catch (error) {
      setSavingError(error.message || 'Could not reset this organization account.')
    } finally {
      setResettingAccountEmail('')
    }
  }

  async function updateOrganizationState(event) {
    event.preventDefault()
    if (
      !organizationAction ||
      actionConfirmation.trim() !== organizationAction.displayName
    ) {
      return
    }

    const isReopening = organizationAction.action === 'reopen'
    setUpdatingOrganizationState(true)
    setSavingError('')
    try {
      const csrfResponse = await fetch('/api/auth/csrf', {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      const csrfResult = await csrfResponse.json()
      if (!csrfResponse.ok) {
        throw new Error(csrfResult.error ?? 'Could not start a secure organization update.')
      }

      const response = await fetch(
        `/api/v1/platform/organizations/${organizationAction.id}${isReopening ? '/reopen' : ''}`,
        {
          method: isReopening ? 'POST' : 'DELETE',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfResult.csrfToken,
          },
          body: JSON.stringify({ confirmation: actionConfirmation }),
        },
      )
      const result = await response.json()
      if (!response.ok) {
        throw new Error(
          result.error ??
            `Could not ${isReopening ? 'reopen' : 'archive'} this organization.`,
        )
      }

      setSelected((current) =>
        current ? { ...current, status: result.status } : current,
      )
      setOrganizationAction(null)
      setActionConfirmation('')
      setNotice(
        isReopening
          ? `Organization reopened with its previous status: ${statusLabels[result.status] ?? result.status}.`
          : 'Organization archived. Its records and contact accounts were retained.',
      )
      setReloadList((count) => count + 1)
      setReloadProfile((count) => count + 1)
    } catch (error) {
      setSavingError(
        error.message ||
          `Could not ${isReopening ? 'reopen' : 'archive'} this organization.`,
      )
    } finally {
      setUpdatingOrganizationState(false)
    }
  }

  async function copyCredentials(credentials) {
    try {
      await navigator.clipboard.writeText(credentials)
      setCopyStatus('Credentials copied to clipboard.')
    } catch {
      setCopyStatus('Copy failed. Select and copy the credentials manually.')
    }
  }

  function updateListFilter(setter, value) {
    setLoadingList(true)
    setLoadError('')
    setPage(1)
    setter(value)
  }

  function changePage(update) {
    setLoadingList(true)
    setLoadError('')
    setPage(update)
  }

  return (
    <section aria-labelledby="organizations-title" className="org-page">
      <header className="org-page-heading">
        <div>
          <p className="admin-eyebrow">Platform administration</p>
          <h1 id="organizations-title">Organization management</h1>
          <p>
            Provision and manage NGO workspaces without exposing their program
            records or beneficiary data.
          </p>
        </div>
        {view === 'list' && (
          <button
            className="org-primary-button"
            onClick={() => {
              setNotice('')
              setView('create')
            }}
            type="button"
          >
            <span aria-hidden="true">+</span>
            Create organization
          </button>
        )}
      </header>

      {notice && (
        <p className="org-notice" role="status">
          {notice}
        </p>
      )}
      {savingError && (
        <p className="org-error" role="alert">
          {savingError}
        </p>
      )}

      {view === 'create' && (
        <OrganizationForm
          onCancel={returnToList}
          onSaved={handleSaved}
        />
      )}

      {view === 'edit' && selected && (
        <OrganizationForm
          key={selected.id}
          onCancel={() => setView('profile')}
          onSaved={handleSaved}
          organization={selected}
        />
      )}

      {view === 'profile' && (
        loadingProfile ? (
          <p className="org-loading" role="status">
            Loading organization profile…
          </p>
        ) : selected ? (
          <OrganizationProfile
            activity={activity}
            archiving={updatingOrganizationState}
            reopening={updatingOrganizationState}
            onBack={returnToList}
            onArchive={requestArchive}
            onEdit={() => setView('edit')}
            onReopen={requestReopen}
            onResetPassword={requestOrganizationAccountPasswordReset}
            organization={selected}
            resettingAccountEmail={resettingAccountEmail}
          />
        ) : loadError ? (
          <div className="org-error-panel">
            <p className="org-error" role="alert">{loadError}</p>
            <button className="org-secondary-button" onClick={returnToList} type="button">
              Back to organizations
            </button>
          </div>
        ) : null
      )}

      {createdCredentials && (
        <div className="org-credentials-backdrop">
          <section
            aria-labelledby="org-credentials-title"
            aria-modal="true"
            className="org-credentials-modal"
            role="dialog"
          >
            <header>
              <div>
                <p className="admin-eyebrow">Organization created</p>
                <h2 id="org-credentials-title">Copy the new login credentials</h2>
              </div>
              <button
                aria-label="Close credentials"
                className="org-credentials-close"
                onClick={() => setCreatedCredentials(null)}
                type="button"
              >
                ×
              </button>
            </header>
            <p className="org-credentials-warning">
              Temporary passwords are shown only now. Share them securely.
              Account holders must change their password at first sign-in.
            </p>
            <div className="org-credentials-list">
              {createdCredentials.map((credential) => (
                <article
                  className="org-credential-card"
                  key={credential.email}
                >
                  <div className="org-credential-heading">
                    <strong>
                      {credential.contacts.map((contact) => (
                        contact.contactType === 'owner'
                          ? 'Workspace owner / admin'
                          : 'Operational contact / member'
                      )).join(' · ')}
                    </strong>
                    <span>{credential.status === 'existing' ? 'Existing account' : 'New account'}</span>
                  </div>
                  <label>
                    Login email
                    <span className="org-credential-value">{credential.email}</span>
                  </label>
                  {credential.temporaryPassword ? (
                    <label>
                      Temporary password
                      <span className="org-credential-value">{credential.temporaryPassword}</span>
                    </label>
                  ) : (
                    <p className="org-credential-existing">
                      This login already existed. Its current password was not changed.
                    </p>
                  )}
                  <button
                    className="org-secondary-button"
                    onClick={() => copyCredentials(
                      [
                        ...credential.contacts.map((contact) =>
                          contact.contactType === 'owner'
                            ? 'Workspace owner / admin'
                            : 'Operational contact / member',
                        ),
                        `Email: ${credential.email}`,
                        ...(credential.temporaryPassword
                          ? [`Temporary password: ${credential.temporaryPassword}`]
                          : ['Existing password unchanged']),
                      ].join('\n'),
                    )}
                    type="button"
                  >
                    Copy credentials
                  </button>
                </article>
              ))}
            </div>
            {copyStatus && <p aria-live="polite" className="org-copy-status" role="status">{copyStatus}</p>}
            <footer>
              <button
                className="org-primary-button"
                onClick={() => setCreatedCredentials(null)}
                type="button"
              >
                Done
              </button>
            </footer>
          </section>
        </div>
      )}

      {resetCredentials && (
        <div className="org-credentials-backdrop">
          <section
            aria-labelledby="org-reset-credentials-title"
            aria-modal="true"
            className="org-credentials-modal"
            role="dialog"
          >
            <header>
              <div>
                <p className="admin-eyebrow">Password reset</p>
                <h2 id="org-reset-credentials-title">Copy the temporary login</h2>
              </div>
              <button
                aria-label="Close password reset details"
                className="org-credentials-close"
                onClick={() => setResetCredentials(null)}
                type="button"
              >
                ×
              </button>
            </header>
            <p className="org-credentials-warning">
              This temporary password is shown only once. The account holder
              must create a new password before accessing the workspace. This
              login may be shared across organizations using the same email.
            </p>
            <div className="org-credentials-list">
              <article className="org-credential-card">
                <label>
                  Login email
                  <span className="org-credential-value">{resetCredentials.email}</span>
                </label>
                <button
                  className="org-secondary-button"
                  onClick={() => copyCredentials(resetCredentials.email)}
                  type="button"
                >
                  Copy login email
                </button>
                <label>
                  Temporary password
                  <span className="org-credential-value">{resetCredentials.temporaryPassword}</span>
                </label>
                <button
                  className="org-secondary-button"
                  onClick={() => copyCredentials(resetCredentials.temporaryPassword)}
                  type="button"
                >
                  Copy password
                </button>
                <button
                  className="org-secondary-button"
                  onClick={() =>
                    copyCredentials(
                      `Login email: ${resetCredentials.email}\nTemporary password: ${resetCredentials.temporaryPassword}`,
                    )
                  }
                  type="button"
                >
                  Copy login details
                </button>
              </article>
            </div>
            {copyStatus && <p aria-live="polite" className="org-copy-status" role="status">{copyStatus}</p>}
            <footer>
              <button
                className="org-primary-button"
                onClick={() => setResetCredentials(null)}
                type="button"
              >
                Done
              </button>
            </footer>
          </section>
        </div>
      )}

      {passwordResetTarget && (
        <div className="org-credentials-backdrop">
          <section
            aria-labelledby="org-reset-confirmation-title"
            aria-modal="true"
            className="org-credentials-modal org-password-reset-confirmation"
            role="dialog"
          >
            <header>
              <div>
                <p className="admin-eyebrow">Reset organization account</p>
                <h2 id="org-reset-confirmation-title">Reset this login password?</h2>
              </div>
              <button
                aria-label="Close password reset confirmation"
                className="org-credentials-close"
                disabled={Boolean(resettingAccountEmail)}
                onClick={() => setPasswordResetTarget('')}
                type="button"
              >
                ×
              </button>
            </header>
            <p className="org-credentials-warning">
              This changes the password for <strong>{passwordResetTarget}</strong>,
              revokes its active mobile sessions, and requires a new password
              at the next sign-in. If the email is used by multiple
              organizations, the same login is affected everywhere.
            </p>
            <form onSubmit={resetOrganizationAccount}>
              <label className="org-archive-confirm-field">
                Type the login email to confirm
                <input
                  autoComplete="off"
                  disabled={Boolean(resettingAccountEmail)}
                  onChange={(event) => setPasswordResetConfirmation(event.target.value)}
                  value={passwordResetConfirmation}
                />
              </label>
              {savingError && <p className="org-error" role="alert">{savingError}</p>}
              <footer>
                <button
                  className="org-secondary-button"
                  disabled={Boolean(resettingAccountEmail)}
                  onClick={() => setPasswordResetTarget('')}
                  type="button"
                >
                  Cancel
                </button>
                <button
                  className="org-primary-button"
                  disabled={
                    Boolean(resettingAccountEmail) ||
                    passwordResetConfirmation.trim().toLowerCase() !==
                      passwordResetTarget.toLowerCase()
                  }
                  type="submit"
                >
                  {resettingAccountEmail ? 'Resetting password…' : 'Reset password'}
                </button>
              </footer>
            </form>
          </section>
        </div>
      )}

      {organizationAction && (
        <div className="org-credentials-backdrop">
          <section
            aria-labelledby="org-state-change-title"
            aria-modal="true"
            className={`org-credentials-modal org-archive-modal org-${organizationAction.action}-modal`}
            role="dialog"
          >
            <header>
              <div>
                <p className="admin-eyebrow">
                  Confirm {organizationAction.action}
                </p>
                <h2 id="org-state-change-title">
                  {organizationAction.action === 'reopen'
                    ? 'Reopen this organization?'
                    : 'Archive this organization?'}
                </h2>
              </div>
              <button
                aria-label="Close confirmation"
                className="org-credentials-close"
                disabled={updatingOrganizationState}
                onClick={() => setOrganizationAction(null)}
                type="button"
              >
                ×
              </button>
            </header>
            <p className={`org-state-change-warning org-${organizationAction.action}-warning`}>
              {organizationAction.action === 'reopen' ? (
                <>
                  <strong>{organizationAction.displayName}</strong> will be
                  restored to its status from immediately before archival.
                  Workspace access will follow that status.
                </>
              ) : (
                <>
                  <strong>{organizationAction.displayName}</strong> will be
                  closed and removed from active use. Organization records and
                  contact login accounts will be retained. You can reopen it
                  later.
                </>
              )}
            </p>
            <form onSubmit={updateOrganizationState}>
              <label className="org-archive-confirm-field">
                Type <strong>{organizationAction.displayName}</strong> to confirm
                <input
                  autoComplete="off"
                  disabled={updatingOrganizationState}
                  onChange={(event) => setActionConfirmation(event.target.value)}
                  value={actionConfirmation}
                />
              </label>
              {savingError && <p className="org-error" role="alert">{savingError}</p>}
              <footer>
                <button
                  className="org-secondary-button"
                  disabled={updatingOrganizationState}
                  onClick={() => setOrganizationAction(null)}
                  type="button"
                >
                  Cancel
                </button>
                <button
                  className={organizationAction.action === 'reopen' ? 'org-primary-button' : 'org-danger-button'}
                  disabled={
                    updatingOrganizationState ||
                    actionConfirmation.trim() !== organizationAction.displayName
                  }
                  type="submit"
                >
                  {updatingOrganizationState
                    ? `${organizationAction.action === 'reopen' ? 'Reopening' : 'Archiving'}…`
                    : `${organizationAction.action === 'reopen' ? 'Reopen' : 'Archive'} organization`}
                </button>
              </footer>
            </form>
          </section>
        </div>
      )}

      {view === 'list' && (
        <>
          <div className="org-directory-summary">
            <span className="org-summary-icon"><AdminIcon name="organization" /></span>
            <div>
              <strong>{pagination.total.toLocaleString()} organizations</strong>
              <span>Workspace accounts with the current filters applied</span>
            </div>
          </div>

          <div aria-label="Organization filters" className="org-filter-bar">
            <label className="org-search">
              <AdminIcon name="search" size={17} />
              <span className="sr-only">Search organizations</span>
              <input
                onChange={(event) => {
                  updateListFilter(setSearch, event.target.value)
                }}
                placeholder="Search name, tenant ID, slug, or owner email"
                maxLength="120"
                type="search"
                value={search}
              />
            </label>
            <label className="org-filter-field">
              <span>Status</span>
              <select
                onChange={(event) => {
                  updateListFilter(setStatus, event.target.value)
                }}
                value={status}
              >
                <option value="">All statuses</option>
                {Object.entries(statusLabels).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
            <label className="org-filter-field">
              <span>Country</span>
              <input
                onChange={(event) => {
                  updateListFilter(setCountry, event.target.value)
                }}
                maxLength="100"
                placeholder="Any country"
                type="search"
                value={country}
              />
            </label>
            <label className="org-filter-field">
              <span>Plan</span>
              <input
                onChange={(event) => {
                  updateListFilter(setPlan, event.target.value)
                }}
                maxLength="80"
                placeholder="Any plan"
                type="search"
                value={plan}
              />
            </label>
            <label className="org-filter-field">
              <span>Sort by</span>
              <select
                onChange={(event) => updateListFilter(setSort, event.target.value)}
                value={sort}
              >
                <option value="created">Created date</option>
                <option value="name">Name</option>
                <option value="status">Status</option>
                <option value="country">Country</option>
              </select>
            </label>
            <button
              aria-label={`Sort ${order === 'asc' ? 'descending' : 'ascending'}`}
              className="org-sort-order"
              onClick={() => {
                setLoadingList(true)
                setLoadError('')
                setOrder((current) => current === 'asc' ? 'desc' : 'asc')
              }}
              title={`Currently ${order === 'asc' ? 'ascending' : 'descending'}`}
              type="button"
            >
              <AdminIcon name="sort" size={17} />
            </button>
          </div>

          {loadError && (
            <p className="org-error" role="alert">{loadError}</p>
          )}

          <div aria-busy={loadingList} className="org-table-card">
            <div className="org-table-scroll">
              <table className="org-table">
                <thead>
                  <tr>
                    <th scope="col">Organization</th>
                    <th scope="col">Tenant ID</th>
                    <th scope="col">Primary contact</th>
                    <th scope="col">Country</th>
                    <th scope="col">Status</th>
                    <th scope="col">Plan</th>
                    <th scope="col">Brand</th>
                    <th scope="col">Created</th>
                  </tr>
                </thead>
                <tbody>
                  {loadingList ? (
                    <tr><td className="org-empty" colSpan="8">Loading organizations…</td></tr>
                  ) : organizations.length === 0 ? (
                    <tr>
                      <td className="org-empty" colSpan="8">
                        {search || status || country || plan
                          ? 'No organizations match these filters.'
                          : 'No organizations yet. Create the first NGO workspace.'}
                      </td>
                    </tr>
                  ) : (
                    organizations.map((organization) => (
                      <tr key={organization.id}>
                        <td>
                          <button
                            className="org-name-link"
                            onClick={() => openProfile(organization.id)}
                            type="button"
                          >
                            {organization.displayName}
                          </button>
                          <span className="org-slug">{organization.slug}</span>
                        </td>
                        <td><span className="org-tenant-id">{organization.id}</span></td>
                        <td>
                          <span className="org-contact-name">{organization.ownerName ?? '—'}</span>
                          <span className="org-contact-email">{organization.ownerEmail ?? '—'}</span>
                        </td>
                        <td>{organization.country}</td>
                        <td>
                          <span className={`org-status org-status-${organization.status}`}>
                            {statusLabels[organization.status] ?? organization.status}
                          </span>
                        </td>
                        <td>{organization.planName ?? 'Unassigned'}</td>
                        <td>
                          <span className="org-brand-swatches" aria-label="Organization brand colors">
                            <span style={{ backgroundColor: organization.primaryColor }} />
                            <span style={{ backgroundColor: organization.accentColor }} />
                          </span>
                          {organization.hasLogo && (
                            <img
                              alt=""
                              className="org-table-logo"
                              height="26"
                              src={`/api/v1/platform/organizations/${organization.id}/logo?v=${encodeURIComponent(organization.logoUpdatedAt ?? '')}`}
                              width="26"
                            />
                          )}
                        </td>
                        <td>{new Date(organization.createdAt).toLocaleDateString()}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <div className="org-table-footer">
              <span>
                {pagination.total === 0
                  ? 'Showing 0 organizations'
                  : `Showing ${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, pagination.total)} of ${pagination.total}`}
              </span>
              <label>
                Rows
                <select
                  onChange={(event) => {
                    updateListFilter(setPageSize, Number(event.target.value))
                  }}
                  value={pageSize}
                >
                  <option value="10">10</option>
                  <option value="25">25</option>
                  <option value="50">50</option>
                </select>
              </label>
              <div className="org-pagination">
                <button
                  aria-label="Previous page"
                  disabled={page <= 1 || loadingList}
                  onClick={() => changePage((current) => Math.max(1, current - 1))}
                  type="button"
                >
                  <AdminIcon name="chevron" size={16} />
                </button>
                <span>Page {page} of {Math.max(pagination.pageCount, 1)}</span>
                <button
                  aria-label="Next page"
                  disabled={page >= pagination.pageCount || loadingList}
                  onClick={() => changePage((current) => current + 1)}
                  type="button"
                >
                  <AdminIcon name="chevron" size={16} />
                </button>
              </div>
            </div>
          </div>
          <p className="org-data-note">
            Organization management shows account metadata only. Program records
            and beneficiary information are not available here.
          </p>
        </>
      )}
    </section>
  )
}

export default OrganizationManagement
