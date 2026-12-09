import { useEffect, useState } from 'react'
import AdminIcon from './AdminIcon.jsx'
import AdminModulePlaceholder from './AdminModulePlaceholder.jsx'
import AdminSidebar from './AdminSidebar.jsx'
import adminModules from './adminModules.js'
import OrganizationManagement from './OrganizationManagement.jsx'
import PlansUsage from './PlansUsage.jsx'
import PlatformUserManagement from './PlatformUserManagement.jsx'
import SupportAccess from './SupportAccess.jsx'
import SecurityAudit from './SecurityAudit.jsx'
import SystemHealth from './SystemHealth.jsx'
import PlatformConfiguration from './PlatformConfiguration.jsx'
import IntegrationsAI from './IntegrationsAI.jsx'
import FeatureReleaseControls from './FeatureReleaseControls.jsx'
import './AdminDashboard.css'

function AdminDashboard() {
  const [user, setUser] = useState(null)
  const [overview, setOverview] = useState(null)
  const [error, setError] = useState('')
  const [signingOut, setSigningOut] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [activeSection, setActiveSection] = useState(() => {
    const section = window.location.hash.slice(1)
    return section === 'overview' || adminModules.some((module) => module.id === section)
      ? section
      : 'overview'
  })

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
          window.location.assign(
            currentUser.role === 'platform_staff' ? '/platform/console' : '/',
          )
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

  useEffect(() => {
    if (!sidebarOpen) return undefined

    function closeOnEscape(event) {
      if (event.key === 'Escape') setSidebarOpen(false)
    }

    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [sidebarOpen])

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

  function navigateToSection(section) {
    setActiveSection(section)
    setSidebarOpen(false)
    window.history.replaceState(null, '', `#${section}`)
  }

  const activeModule = adminModules.find((module) => module.id === activeSection)
  const activePageTitle =
    activeSection === 'overview'
      ? 'Platform overview'
      : activeModule?.label ?? 'Platform overview'

  return (
    <div className="admin-page">
      <AdminSidebar
        activeSection={activeSection}
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onNavigate={navigateToSection}
      />
      <button
        aria-label="Close navigation"
        className={`admin-sidebar-backdrop${sidebarOpen ? ' is-open' : ''}`}
        onClick={() => setSidebarOpen(false)}
        tabIndex={sidebarOpen ? 0 : -1}
        type="button"
      />

      <div className="admin-main">
        <header className="admin-topbar">
          <div className="admin-topbar-leading">
            <button
              aria-controls="admin-sidebar"
              aria-expanded={sidebarOpen}
              aria-label={sidebarOpen ? 'Close navigation' : 'Open navigation'}
              className="admin-menu-toggle"
              onClick={() => setSidebarOpen((open) => !open)}
              type="button"
            >
              <AdminIcon name={sidebarOpen ? 'close' : 'menu'} />
            </button>
            <div aria-label="Current page" className="admin-breadcrumb">
              <span>Platform</span>
              <AdminIcon name="arrow" size={14} />
              <strong>{activePageTitle}</strong>
            </div>
          </div>

          <div className="admin-account">
            <span aria-hidden="true" className="admin-avatar">
              {user?.email?.charAt(0).toUpperCase() ?? 'S'}
            </span>
            <span className="admin-account-copy">
              <strong>{user?.email ?? 'Verifying session…'}</strong>
              <span>Superadmin</span>
            </span>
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

        <main className="admin-content">
          {activeSection === 'organizations' ? (
            <OrganizationManagement />
          ) : activeSection === 'plans' ? (
            <PlansUsage />
          ) : activeSection === 'users' ? (
            <PlatformUserManagement />
          ) : activeSection === 'support' ? (
            <SupportAccess />
          ) : activeSection === 'security' ? (
            <SecurityAudit />
          ) : activeSection === 'health' ? (
            <SystemHealth />
          ) : activeSection === 'configuration' ? (
            <PlatformConfiguration />
          ) : activeSection === 'integrations' ? (
            <IntegrationsAI />
          ) : activeSection === 'releases' ? (
            <FeatureReleaseControls />
          ) : activeSection !== 'overview' && activeModule ? (
            <AdminModulePlaceholder
              module={activeModule}
              onBack={() => navigateToSection('overview')}
            />
          ) : (
            <>
          <section aria-labelledby="admin-title" className="admin-welcome" id="overview">
            <div>
              <p className="admin-eyebrow">Platform administration</p>
              <h1 id="admin-title">Superadmin dashboard</h1>
              <p className="admin-welcome-copy">
                A clear view of your platform and the tools planned for MEAL
                teams.
              </p>
            </div>
            <span className="admin-role">
              <AdminIcon name="shield" size={15} />
              SUPERADMIN
            </span>
          </section>

          {error && (
            <p className="admin-error" role="alert">
              {error}
            </p>
          )}

          <section aria-label="Platform status" className="admin-stat-grid">
            <article className="admin-stat-card">
              <span className="admin-stat-icon admin-stat-icon-users">
                <AdminIcon name="users" />
              </span>
              <span className="admin-stat-label">Platform users</span>
              <strong>{overview?.userCount ?? '—'}</strong>
              <span className="admin-stat-note">
                {overview ? 'Accounts in the platform' : 'Loading account data'}
              </span>
            </article>
            <article className="admin-stat-card">
              <span className="admin-stat-icon admin-stat-icon-database">
                <AdminIcon name="database" />
              </span>
              <span className="admin-stat-label">Database</span>
              <strong
                className={
                  overview?.database === 'connected'
                    ? 'admin-connected'
                    : 'admin-checking'
                }
              >
                {overview?.database === 'connected' ? 'Connected' : 'Checking'}
              </strong>
              <span className="admin-stat-note">PostgreSQL service status</span>
            </article>
            <article className="admin-stat-card">
              <span className="admin-stat-icon admin-stat-icon-access">
                <AdminIcon name="shield" />
              </span>
              <span className="admin-stat-label">Access level</span>
              <strong className="admin-stat-role">
                {user?.role ?? 'Verifying'}
              </strong>
              <span className="admin-stat-note">
                Managed by server-side roles
              </span>
            </article>
          </section>

          <section aria-labelledby="modules-title" className="admin-modules-section">
            <div className="admin-section-heading">
              <div>
                <p className="admin-eyebrow">Built for NGO operations</p>
                <h2 id="modules-title">Platform modules</h2>
                <p>
                  Manage organizations, access, usage, security, and platform
                  services from one place.
                </p>
              </div>
              <span className="admin-roadmap-label">Platform roadmap</span>
            </div>

            <div className="admin-module-grid">
              {adminModules.map((module, index) => (
                <article
                  aria-labelledby={`${module.id}-title`}
                  className="admin-module-card"
                  id={module.id}
                  key={module.id}
                  style={{ '--card-index': index }}
                >
                  <div className="admin-module-card-top">
                    <span className="admin-module-icon">
                      <AdminIcon name={module.icon} size={20} />
                    </span>
                    <span className="admin-module-status">
                      {module.available ? 'Available' : 'Planned'}
                    </span>
                  </div>
                  <h3 id={`${module.id}-title`}>{module.title}</h3>
                  <p>{module.description}</p>
                  {module.available ? (
                    <button
                      className="admin-module-launch"
                      onClick={() => navigateToSection(module.id)}
                      type="button"
                    >
                      Open {module.label.toLowerCase()}
                      <AdminIcon name="arrow" size={14} />
                    </button>
                  ) : (
                    <span className="admin-module-foot">
                      <span className="admin-module-dot" />
                      On the platform roadmap
                    </span>
                  )}
                </article>
              ))}
            </div>
          </section>

          <footer className="admin-footer">
            <span>
              <AdminIcon name="shield" size={15} />
              Secure platform administration
            </span>
            <span>MEAL AGI · From field data to better decisions</span>
          </footer>
            </>
          )}
        </main>
      </div>
    </div>
  )
}

export default AdminDashboard
