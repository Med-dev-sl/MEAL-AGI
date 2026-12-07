import Brand from './Brand.jsx'
import AdminIcon from './AdminIcon.jsx'
import adminModules from './adminModules.js'

function AdminSidebar({ activeSection, isOpen, onNavigate, onClose }) {
  return (
    <aside
      aria-label="Superadmin navigation"
      className={`admin-sidebar${isOpen ? ' is-open' : ''}`}
      id="admin-sidebar"
    >
      <div className="admin-sidebar-brand">
        <Brand href="/" />
        <button
          aria-label="Close navigation"
          className="admin-sidebar-close"
          onClick={onClose}
          type="button"
        >
          <AdminIcon name="close" />
        </button>
      </div>

      <p className="admin-nav-label">Platform</p>
      <nav className="admin-nav">
        <a
          aria-current={activeSection === 'overview' ? 'page' : undefined}
          className={`admin-nav-link${activeSection === 'overview' ? ' is-active' : ''}`}
          href="#overview"
          onClick={() => onNavigate('overview')}
        >
          <AdminIcon name="overview" />
          <span>Platform overview</span>
        </a>
      </nav>

      <p className="admin-nav-label admin-modules-label">Administration</p>
      <nav aria-label="Platform modules" className="admin-nav">
        {adminModules.map((module) => (
          <a
            aria-current={activeSection === module.id ? 'page' : undefined}
            className={`admin-nav-link${activeSection === module.id ? ' is-active' : ''}`}
            href={`#${module.id}`}
            key={module.id}
            onClick={() => onNavigate(module.id)}
          >
            <AdminIcon name={module.icon} />
            <span>{module.label}</span>
            <span className={`admin-nav-badge${module.available ? ' is-available' : ''}`}>
              {module.available ? 'Ready' : 'Planned'}
            </span>
          </a>
        ))}
      </nav>

      <div className="admin-sidebar-footer">
        <span className="admin-sidebar-footer-icon">
          <AdminIcon name="shield" size={17} />
        </span>
        <div>
          <strong>Protected workspace</strong>
          <span>Superadmin access</span>
        </div>
      </div>
    </aside>
  )
}

export default AdminSidebar
