import { useEffect, useState } from 'react'
import Brand from './Brand.jsx'

function AdminDashboard() {
  const [user, setUser] = useState(null)
  const [overview, setOverview] = useState(null)
  const [error, setError] = useState('')
  const [signingOut, setSigningOut] = useState(false)

  useEffect(() => {
    let active = true

    async function loadDashboard() {
      try {
        const userResponse = await fetch('/api/auth/me', {
          credentials: 'same-origin',
          cache: 'no-store',
        })

        if (userResponse.status === 401 || userResponse.status === 403) {
          window.location.assign('/login')
          return
        }
        if (!userResponse.ok) {
          throw new Error('Could not verify the current account.')
        }

        const { user: currentUser } = await userResponse.json()
        if (currentUser.role !== 'superadmin') {
          window.location.assign('/')
          return
        }

        const overviewResponse = await fetch('/api/admin/overview', {
          credentials: 'same-origin',
          cache: 'no-store',
        })
        if (!overviewResponse.ok) {
          throw new Error('Could not load the platform overview.')
        }

        const currentOverview = await overviewResponse.json()
        if (active) {
          setUser(currentUser)
          setOverview(currentOverview)
        }
      } catch {
        if (active) {
          setError('Could not load the dashboard. Please try again.')
        }
      }
    }

    loadDashboard()
    return () => {
      active = false
    }
  }, [])

  async function signOut() {
    setSigningOut(true)
    setError('')

    try {
      const csrfResponse = await fetch('/api/auth/csrf', {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      if (!csrfResponse.ok) throw new Error('Unable to start sign-out.')

      const { csrfToken } = await csrfResponse.json()
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-CSRF-Token': csrfToken },
      })
      if (!response.ok) throw new Error('Unable to sign out.')

      window.location.assign('/login')
    } catch {
      setError('Could not sign out. Please try again.')
      setSigningOut(false)
    }
  }

  return (
    <main className="admin-page">
      <header className="admin-header">
        <Brand />
        <div className="admin-account">
          <span>{user?.email ?? 'Verifying session…'}</span>
          <button
            className="admin-signout"
            disabled={signingOut}
            onClick={signOut}
            type="button"
          >
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </header>

      <section className="admin-content" aria-labelledby="admin-title">
        <p className="section-kicker">Platform administration</p>
        <div className="admin-heading">
          <div>
            <h1 id="admin-title">Superadmin dashboard</h1>
            <p>Manage MEAL AGI platform access and monitor system status.</p>
          </div>
          <span className="admin-role">SUPERADMIN</span>
        </div>

        {error && (
          <p className="admin-error" role="alert">
            {error}
          </p>
        )}

        <div className="admin-stats">
          <article className="admin-stat">
            <span className="admin-stat-label">Platform users</span>
            <strong>{overview?.userCount ?? '—'}</strong>
            <span className="admin-stat-note">
              {overview ? 'Accounts in the platform' : 'Loading account data'}
            </span>
          </article>
          <article className="admin-stat">
            <span className="admin-stat-label">Database</span>
            <strong className="admin-status-value">
              {overview?.database === 'connected' ? 'Connected' : 'Checking'}
            </strong>
            <span className="admin-stat-note">
              PostgreSQL service status
            </span>
          </article>
          <article className="admin-stat">
            <span className="admin-stat-label">Signed in as</span>
            <strong className="admin-role-value">
              {user?.role ?? 'Verifying'}
            </strong>
            <span className="admin-stat-note">
              Access is managed by server-side roles
            </span>
          </article>
        </div>

        <section className="admin-modules" aria-labelledby="modules-title">
          <div>
            <p className="section-kicker">Platform modules</p>
            <h2 id="modules-title">A secure foundation for MEAL operations.</h2>
            <p>
              Superadmin authentication is connected. Project management,
              custom forms, offline submissions, and AI analysis can be added
              as the next modules.
            </p>
          </div>
          <ul>
            <li>
              <span>01</span> Project and organization management
            </li>
            <li>
              <span>02</span> Custom data-collection forms
            </li>
            <li>
              <span>03</span> Offline field submissions
            </li>
            <li>
              <span>04</span> AI-assisted analysis
            </li>
          </ul>
        </section>
      </section>
    </main>
  )
}

export default AdminDashboard
