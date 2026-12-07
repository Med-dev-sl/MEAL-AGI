import AdminIcon from './AdminIcon.jsx'

function AdminModulePlaceholder({ module, onBack }) {
  return (
    <section aria-labelledby="planned-module-title" className="admin-planned-module">
      <span className="admin-planned-icon">
        <AdminIcon name={module.icon} size={22} />
      </span>
      <p className="admin-eyebrow">Platform roadmap</p>
      <h1 id="planned-module-title">{module.title}</h1>
      <p>{module.description}</p>
      <span className="admin-module-status">Planned</span>
      <button className="admin-planned-back" onClick={onBack} type="button">
        <AdminIcon name="chevron" size={15} />
        Return to platform overview
      </button>
    </section>
  )
}

export default AdminModulePlaceholder
