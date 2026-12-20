import { useEffect, useState } from 'react'
import OrganizationProjects from './OrganizationProjects.jsx'
import OrganizationReports from './OrganizationReports.jsx'
import './OrganizationWorkspaceModules.css'

const moduleInfo = {
  projects: {
    title: 'Projects',
    description: 'Manage project plans, locations, leads, and delivery dates.',
  },
  forms: {
    title: 'Forms and data collection',
    description: 'Build versioned forms, assign project roles, and configure encrypted mobile collection.',
  },
  submissions: {
    title: 'Submissions and data quality',
    description: 'Review form responses and track data-quality checks.',
  },
  indicators: {
    title: 'Indicators',
    description: 'Track indicator baselines, targets, current values, and status.',
  },
  feedback: {
    title: 'Feedback',
    description: 'Record and triage feedback, track its status, and review project context. Restricted case handling is not yet available.',
  },
  learning: {
    title: 'Learning reviews and actions',
    description: 'Review project learning and track follow-up actions with status and due-date analytics.',
  },
  people: {
    title: 'People and partners',
    description: 'Maintain the organization directory and partner register.',
  },
  reports: {
    title: 'Reports',
    description: 'Review workspace activity and download plan-authorized CSV summaries.',
  },
  settings: {
    title: 'Organization settings',
    description: 'Manage your organization profile and brand colors.',
  },
  audit: {
    title: 'Audit history',
    description: 'Review changes made in this organization workspace.',
  },
}

const statusChoices = {
  projects: ['draft', 'active', 'on_hold', 'completed', 'archived'],
  forms: ['draft'],
  indicators: ['on_track', 'at_risk', 'off_track', 'archived'],
  feedback: ['open', 'in_review', 'resolved', 'archived'],
  learning_reviews: ['planned', 'completed', 'archived'],
  actions: ['open', 'in_progress', 'blocked', 'completed', 'archived'],
  people: ['active', 'inactive', 'archived'],
  partners: ['active', 'inactive', 'archived'],
}

const textFields = {
  projects: [
    ['description', 'Description', 'textarea'],
    ['location', 'Location or region', 'text'],
    ['lead', 'Project lead', 'text'],
    ['sector', 'Sector', 'text'],
    ['startDate', 'Start date', 'date'],
    ['endDate', 'End date', 'date'],
  ],
  forms: [
    ['description', 'Description', 'textarea'],
    ['purpose', 'Collection purpose', 'textarea'],
    ['language', 'Form language', 'text'],
    ['projectId', 'Project', 'project'],
  ],
  indicators: [
    ['definition', 'Definition', 'textarea'],
    ['projectId', 'Project', 'project'],
    ['unit', 'Measurement unit', 'text'],
    ['baseline', 'Baseline', 'number'],
    ['target', 'Target', 'number'],
    ['frequency', 'Reporting frequency', 'text'],
    ['currentValue', 'Current value', 'number'],
    ['lastMeasuredOn', 'Last measured date', 'date'],
  ],
  feedback: [
    ['category', 'Feedback type', 'choice', ['question', 'complaint', 'suggestion', 'request', 'appreciation', 'other']],
    ['projectId', 'Project', 'project'],
    ['receivedOn', 'Date received', 'date'],
    ['channel', 'Received through', 'choice', ['in_person', 'phone', 'community_meeting', 'partner_report', 'paper', 'other']],
    ['location', 'Location or area', 'text'],
    ['language', 'Language', 'text'],
    ['priority', 'Priority', 'choice', ['low', 'normal', 'high', 'urgent']],
    ['message', 'Feedback summary', 'textarea'],
    ['confidential', 'Mark as confidential', 'checkbox'],
  ],
  learning_reviews: [
    ['projectId', 'Project', 'project'],
    ['reviewedOn', 'Review date', 'date'],
    ['summary', 'Learning summary', 'textarea'],
    ['participants', 'Participants', 'textarea'],
  ],
  actions: [
    ['description', 'Description', 'textarea'],
    ['projectId', 'Project', 'project'],
    ['reviewId', 'Learning review', 'review'],
    ['assignee', 'Assignee', 'text'],
    ['dueDate', 'Due date', 'date'],
    ['priority', 'Priority', 'choice', ['low', 'normal', 'high', 'urgent']],
  ],
  people: [
    ['email', 'Email', 'email'],
    ['role', 'Role or responsibility', 'text'],
    ['phone', 'Phone', 'text'],
    ['team', 'Team', 'text'],
  ],
  partners: [
    ['partnerType', 'Partner type', 'text'],
    ['contactName', 'Contact name', 'text'],
    ['email', 'Contact email', 'email'],
    ['phone', 'Phone', 'text'],
    ['relationship', 'Relationship or agreement notes', 'textarea'],
  ],
}

function basePath(organizationId) {
  return `/api/v1/organization/workspaces/${encodeURIComponent(organizationId)}`
}

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error ?? 'Could not complete the workspace request.')
  return result
}

async function csrfToken() {
  const result = await requestJson('/api/auth/csrf')
  return result.csrfToken
}

function labelize(value) {
  return String(value ?? '').replaceAll('_', ' ')
}

function emptyDetails(resourceType) {
  return resourceType === 'forms'
    ? {
        description: '',
        purpose: '',
        language: '',
        projectId: '',
        sections: [],
        fields: [{ key: 'question_1', label: '', type: 'short_text', required: true, options: [] }],
      }
    : resourceType === 'feedback'
      ? {
          category: 'other',
          projectId: '',
          receivedOn: new Date().toISOString().slice(0, 10),
          channel: 'other',
          location: '',
          language: '',
          priority: 'normal',
          message: '',
          confidential: true,
        }
      : {}
}

function OrganizationWorkspaceModules(props) {
  if (props.section === 'projects') {
    return (
      <OrganizationProjects
        canManage={props.canManage}
        workspace={props.workspace}
      />
    )
  }
  if (props.section === 'reports') {
    return (
      <OrganizationReports
        canManage={props.canManage}
        workspace={props.workspace}
      />
    )
  }
  return <WorkspaceModulePage {...props} />
}

function WorkspaceModulePage({
  section,
  workspace,
  canManage,
  onWorkspaceChange,
}) {
  const [subtab, setSubtab] = useState(
    section === 'learning'
      ? 'learning_reviews'
      : section === 'forms'
        ? 'forms'
        : section === 'people' && !canManage
          ? 'partners'
          : 'people',
  )
  const [records, setRecords] = useState([])
  const [projects, setProjects] = useState([])
  const [indicators, setIndicators] = useState([])
  const [indicatorError, setIndicatorError] = useState('')
  const [forms, setForms] = useState([])
  const [learningReviews, setLearningReviews] = useState([])
  const [learningActions, setLearningActions] = useState([])
  const [reportCounts, setReportCounts] = useState({})
  const [settings, setSettings] = useState(null)
  const [contacts, setContacts] = useState([])
  const [auditEvents, setAuditEvents] = useState([])
  const [editing, setEditing] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const selectedResource =
    ['forms', 'learning', 'people'].includes(section) ? subtab : section
  const path = basePath(workspace.id)
  const canLoadIndicators = workspace.entitlements?.indicator_dashboards === true
  const canUseLearningAi =
    workspace.contactType === 'owner' &&
    workspace.entitlements?.ai_assisted_draft_briefs === true

  async function loadRecords(resourceType = selectedResource) {
    const result = await requestJson(`${path}/records/${resourceType}`)
    setRecords(result.records)
  }

  useEffect(() => {
    let active = true
    async function load() {
      setLoading(true)
      setError('')
      try {
        if (section === 'learning') {
          const [reviewResult, actionResult, projectResult] = await Promise.all([
            requestJson(`${path}/records/learning_reviews`),
            requestJson(`${path}/records/actions`),
            requestJson(`${path}/records/projects`),
          ])
          if (active) {
            setLearningReviews(reviewResult.records)
            setLearningActions(actionResult.records)
            setProjects(projectResult.records)
            setForms(reviewResult.records)
            setRecords(subtab === 'actions' ? actionResult.records : reviewResult.records)
          }
        } else if (['projects', 'forms', 'submissions', 'indicators', 'feedback', 'people'].includes(section)) {
          const resourceType =
            ['forms', 'people'].includes(section) ? subtab : section
          const result = await requestJson(`${path}/records/${resourceType}`)
          if (active) setRecords(result.records)
          if (
            ['forms', 'submissions', 'indicators', 'feedback'].includes(section)
          ) {
            const projectResult = await requestJson(`${path}/records/projects`)
            if (active) setProjects(projectResult.records)
          }
          if (section === 'forms' && subtab === 'forms' && canLoadIndicators) {
            try {
              const indicatorResult = await requestJson(`${path}/records/indicators`)
              if (active) {
                setIndicators(indicatorResult.records)
                setIndicatorError('')
              }
            } catch (indicatorLoadError) {
              if (active) {
                setIndicators([])
                setIndicatorError(indicatorLoadError.message)
              }
            }
          } else if (section === 'forms' && subtab === 'forms' && active) {
            setIndicators([])
            setIndicatorError('')
          }
          if (resourceType === 'submissions') {
            const formsResult = await requestJson(`${path}/my/assigned-forms`)
            if (active) setForms(formsResult.forms)
          }
        } else if (section === 'reports') {
          const result = await requestJson(`${path}/reports/summary`)
          if (active) setReportCounts(result.counts)
        } else if (section === 'settings') {
          const result = await requestJson(`${path}/settings`)
          if (active) {
            setSettings(result.settings)
            setContacts(result.contacts)
          }
        } else if (section === 'audit') {
          const result = await requestJson(`${path}/audit`)
          if (active) setAuditEvents(result.events)
        }
      } catch (loadError) {
        if (active) setError(loadError.message)
      } finally {
        if (active) setLoading(false)
      }
    }
    load()
    return () => {
      active = false
    }
  }, [canLoadIndicators, path, section, subtab])

  async function saveRecord(resourceType, payload, record) {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const token = await csrfToken()
      const response = await requestJson(
        `${path}/records/${resourceType}${record ? `/${encodeURIComponent(record.id)}` : ''}`,
        {
          method: record ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
          body: JSON.stringify(payload),
        },
      )
      setEditing(null)
      setNotice(record ? 'Changes saved.' : 'Record created.')
      if (section === 'learning') {
        const [reviewResult, actionResult] = await Promise.all([
          requestJson(`${path}/records/learning_reviews`),
          requestJson(`${path}/records/actions`),
        ])
        setLearningReviews(reviewResult.records)
        setLearningActions(actionResult.records)
        setForms(reviewResult.records)
        setRecords(resourceType === 'actions' ? actionResult.records : reviewResult.records)
      } else {
        await loadRecords(resourceType)
      }
      if (section === 'reports') {
        const summary = await requestJson(`${path}/reports/summary`)
        setReportCounts(summary.counts)
      }
      return response.record
    } catch (saveError) {
      setError(saveError.message)
      return null
    } finally {
      setSaving(false)
    }
  }

  async function runFormAction(form, action) {
    if (
      action === 'archive' &&
      !window.confirm(`Archive "${form.title}" and revoke its active assignments?`)
    ) {
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const token = await csrfToken()
      const result = await requestJson(`${path}/forms/${encodeURIComponent(form.id)}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({}),
      })
      await loadRecords('forms')
      setNotice(
        action === 'publish'
          ? 'Form version published.'
          : action === 'archive'
            ? 'Form archived and active assignments revoked.'
            : `Draft version ${result.form.details.schemaVersion} created.`,
      )
    } catch (actionError) {
      setError(actionError.message)
    } finally {
      setSaving(false)
    }
  }

  async function saveFormAssignment(formId, payload) {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const token = await csrfToken()
      await requestJson(`${path}/forms/${encodeURIComponent(formId)}/assignments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify(payload),
      })
      setEditing(null)
      setNotice('Form assigned to the selected project and roles.')
    } catch (assignmentError) {
      setError(assignmentError.message)
    } finally {
      setSaving(false)
    }
  }

  async function saveSubmissionCorrection(record, payload) {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const token = await csrfToken()
      const response = await requestJson(
        `${path}/records/submissions/${encodeURIComponent(record.id)}/correction`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
          body: JSON.stringify(payload),
        },
      )
      setEditing(null)
      setNotice('Corrected submission returned for review.')
      await loadRecords('submissions')
      return response.record
    } catch (correctionError) {
      setError(correctionError.message)
      return null
    } finally {
      setSaving(false)
    }
  }

  async function saveSettings(event) {
    event.preventDefault()
    setSaving(true)
    setError('')
    setNotice('')
    const data = new FormData(event.currentTarget)
    const payload = Object.fromEntries(data.entries())
    try {
      const token = await csrfToken()
      const result = await requestJson(`${path}/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify(payload),
      })
      setSettings((current) => ({ ...current, ...result.settings }))
      setNotice('Organization settings saved.')
      onWorkspaceChange()
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setSaving(false)
    }
  }

  const title = moduleInfo[section]?.title ?? 'Workspace'
  const description = moduleInfo[section]?.description ?? ''
  if (loading) {
    return <section className="ngo-module-page"><p role="status">Loading {title.toLowerCase()}…</p></section>
  }

  if (section === 'settings') {
    return (
      <section aria-labelledby="ngo-module-title" className="ngo-module-page">
        <ModuleHeader title={title} description={description} />
        {error && <p className="ngo-inline-error" role="alert">{error}</p>}
        {notice && <p className="ngo-module-notice" role="status">{notice}</p>}
        {settings && (
          <div className="ngo-module-grid">
            <form className="ngo-module-card ngo-module-form" onSubmit={saveSettings}>
              <h2>Organization profile</h2>
              <label>Display name<input maxLength="120" name="displayName" required defaultValue={settings.displayName} /></label>
              <label>Legal name<input maxLength="160" name="legalName" defaultValue={settings.legalName ?? ''} /></label>
              <label>Country or operating region<input maxLength="100" name="country" required defaultValue={settings.country} /></label>
              <label>Primary color<input name="primaryColor" pattern="^#[0-9A-Fa-f]{6}$" required defaultValue={settings.primaryColor} /></label>
              <label>Accent color<input name="accentColor" pattern="^#[0-9A-Fa-f]{6}$" required defaultValue={settings.accentColor} /></label>
              {settings.hasLogo && (
                <div className="ngo-settings-logo">
                  <span>Current organization logo</span>
                  <img
                    alt={`${settings.displayName} logo`}
                    src={`/api/v1/organization/workspace/${encodeURIComponent(workspace.id)}/logo`}
                  />
                </div>
              )}
              {canManage ? (
                <button className="ngo-module-primary" disabled={saving} type="submit">
                  {saving ? 'Saving…' : 'Save settings'}
                </button>
              ) : (
                <p className="ngo-module-muted">Only the workspace owner can update organization settings.</p>
              )}
            </form>
            <section className="ngo-module-card">
              <h2>Organization contacts</h2>
              <ul className="ngo-module-contact-list">
                {contacts.map((contact) => (
                  <li key={contact.type}>
                    <strong>{contact.name}</strong>
                    <span>{labelize(contact.type)} · {contact.email}</span>
                  </li>
                ))}
              </ul>
              <p className="ngo-module-muted">Contact details and logo changes are managed by your platform administrator.</p>
            </section>
          </div>
        )}
      </section>
    )
  }

  if (section === 'audit') {
    return (
      <section aria-labelledby="ngo-module-title" className="ngo-module-page">
        <ModuleHeader title={title} description={description} />
        {error && <p className="ngo-inline-error" role="alert">{error}</p>}
        <div className="ngo-module-card">
          {auditEvents.length ? (
            <ol className="ngo-audit-list">
              {auditEvents.map((event, index) => (
                <li key={`${event.occurredAt}-${index}`}>
                  <div><strong>{event.summary}</strong><span>{event.resourceType}</span></div>
                  <small>{event.actorEmail} · {new Date(event.occurredAt).toLocaleString()}</small>
                </li>
              ))}
            </ol>
          ) : <p className="ngo-module-muted">No audit activity has been recorded yet.</p>}
        </div>
      </section>
    )
  }

  if (section === 'reports') {
    const reportItems = [
      ['Projects', countFor(reportCounts, 'projects')],
      ['Forms', countFor(reportCounts, 'forms')],
      ['Submissions', countFor(reportCounts, 'submissions')],
      ['Indicators', countFor(reportCounts, 'indicators')],
      ['Open feedback', countFor(reportCounts, 'feedback', ['open', 'in_review'])],
      ['Open actions', countFor(reportCounts, 'actions', ['open', 'in_progress', 'blocked'])],
    ]
    const canExport =
      canManage && workspace.entitlements?.advanced_exports === true
    return (
      <section aria-labelledby="ngo-module-title" className="ngo-module-page">
        <ModuleHeader title={title} description={description} />
        {error && <p className="ngo-inline-error" role="alert">{error}</p>}
        <div className="ngo-report-grid">
          {reportItems.map(([label, count]) => (
            <article className="ngo-module-card ngo-report-card" key={label}>
              <span>{label}</span><strong>{count}</strong>
            </article>
          ))}
        </div>
        <section className="ngo-module-card ngo-report-exports">
          <h2>Download summary CSV</h2>
          {canExport ? (
            <div className="ngo-module-toolbar">
              {['projects', 'submissions', 'indicators', 'feedback', 'actions'].map((type) => (
                <a className="ngo-module-secondary" href={`${path}/reports/export?type=${type}`} key={type}>
                  Export {labelize(type)}
                </a>
              ))}
            </div>
          ) : (
            <p className="ngo-module-muted">
              {canManage
                ? 'CSV exports are available on plans that include advanced exports.'
                : 'Only the workspace owner can download reports.'}
            </p>
          )}
        </section>
      </section>
    )
  }

  const tabs = section === 'forms'
    ? [['forms', 'Forms'], ['submissions', 'Submissions & data quality']]
    : section === 'people'
      ? [
        ...(canManage ? [['people', 'People']] : []),
        ['partners', 'Partners'],
      ]
      : section === 'learning'
        ? [['learning_reviews', 'Learning reviews'], ['actions', 'Actions']]
        : []
  const resourceType = selectedResource
  const recordsForCurrent = records
  const createAllowed =
    canManage ||
    (resourceType === 'submissions' && forms.length > 0) ||
    resourceType === 'feedback'
  const showSubmissionForm = resourceType === 'submissions' && editing?.kind === 'submission'
  const editingRecord = editing?.kind === 'record' ? editing.record : null

  return (
    <section aria-labelledby="ngo-module-title" className="ngo-module-page">
      <ModuleHeader
        title={title}
        description={description}
        action={
          createAllowed && !editing && section !== 'feedback'
            ? <button className="ngo-module-primary" onClick={() => setEditing({ kind: resourceType === 'submissions' ? 'submission' : 'record', record: null })} type="button">+ Add {resourceLabel(resourceType)}</button>
            : null
        }
      />
      {tabs.length > 0 && (
        <div aria-label={`${title} sections`} className="ngo-module-tabs">
          {tabs.map(([value, label]) => (
            <button
              aria-pressed={subtab === value}
              className={subtab === value ? 'is-selected' : ''}
              key={value}
              onClick={() => {
                setSubtab(value)
                setEditing(null)
              }}
              type="button"
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {error && <p className="ngo-inline-error" role="alert">{error}</p>}
      {notice && <p className="ngo-module-notice" role="status">{notice}</p>}
      {showSubmissionForm ? (
          <SubmissionCapture
            forms={forms}
            saving={saving}
            onCancel={() => setEditing(null)}
            onSave={(payload) => saveRecord('submissions', payload, null)}
          />
      ) : editing?.kind === 'assignment' ? (
          <FormAssignmentForm
            form={editing.form}
            path={path}
            projects={projects}
            saving={saving}
            onCancel={() => setEditing(null)}
            onSave={(payload) => saveFormAssignment(editing.form.id, payload)}
          />
      ) : editing?.kind === 'record' && resourceType === 'indicators' ? (
          <IndicatorRecordForm
            projects={projects}
            record={editingRecord}
            saving={saving}
            onCancel={() => setEditing(null)}
            onSave={(payload) => saveRecord(resourceType, payload, editingRecord)}
          />
      ) : editing?.kind === 'record' && resourceType === 'feedback' ? (
          <FeedbackRecordForm
            projects={projects}
            record={editingRecord}
            saving={saving}
            onCancel={() => setEditing(null)}
            onSave={(payload) => saveRecord(resourceType, payload, editingRecord)}
          />
      ) : editing?.kind === 'record' && resourceType === 'learning_reviews' ? (
          <LearningReviewForm
            aiOptedIn={workspace.aiOptedIn === true}
            canUseAi={canUseLearningAi}
            organizationId={workspace.id}
            projects={projects}
            record={editingRecord}
            saving={saving}
            onCancel={() => setEditing(null)}
            onSave={(payload) => saveRecord(resourceType, payload, editingRecord)}
          />
      ) : editing?.kind === 'record' && resourceType === 'actions' ? (
          <LearningActionForm
            aiOptedIn={workspace.aiOptedIn === true}
            canUseAi={canUseLearningAi}
            organizationId={workspace.id}
            projects={projects}
            reviews={forms}
            record={editingRecord}
            saving={saving}
            onCancel={() => setEditing(null)}
            onSave={(payload) => saveRecord(resourceType, payload, editingRecord)}
          />
      ) : editing?.kind === 'record' ? (
          <WorkspaceRecordForm
            indicators={indicators}
            indicatorError={indicatorError}
            projects={projects}
            reviews={forms}
            record={editingRecord}
            resourceType={resourceType}
            saving={saving}
            onCancel={() => setEditing(null)}
            onSave={(payload) => saveRecord(resourceType, payload, editingRecord)}
          />
      ) : editing?.kind === 'correction' ? (
          <SubmissionCorrection
            record={editing.record}
            saving={saving}
            onCancel={() => setEditing(null)}
            onSave={(payload) => saveSubmissionCorrection(editing.record, payload)}
          />
      ) : null}
      {!editing && section === 'indicators' && (
        <IndicatorPortfolio
          canManage={canManage}
          indicators={recordsForCurrent}
          projects={projects}
          workspace={workspace}
          onEdit={(record) => {
            setEditing({ kind: 'record', record })
            setError('')
            setNotice('')
          }}
        />
      )}
      {!editing && section === 'feedback' && (
        <FeedbackPortfolio
          canManage={canManage}
          projects={projects}
          records={recordsForCurrent}
          onEdit={(record) => {
            setEditing({ kind: 'record', record })
            setError('')
            setNotice('')
          }}
          onCreate={() => setEditing({ kind: 'record', record: null })}
        />
      )}
      {!editing && section === 'learning' && (
        <LearningWorkspace
          activeTab={subtab}
          actions={learningActions}
          canManage={canManage}
          key={subtab}
          projects={projects}
          reviews={learningReviews}
          onCreate={() => setEditing({ kind: 'record', record: null })}
          onEdit={(record) => {
            setEditing({ kind: 'record', record })
            setError('')
            setNotice('')
          }}
        />
      )}
      {!editing && !['indicators', 'feedback', 'learning'].includes(section) && (
        <RecordList
          canManage={canManage}
          records={recordsForCurrent}
          resourceType={resourceType}
          onEdit={(record) => {
            setEditing({ kind: 'record', record })
            setError('')
            setNotice('')
          }}
          onReview={(record) => {
            setEditing({ kind: 'review', record })
            setError('')
            setNotice('')
          }}
          onCorrection={(record) => {
            setEditing({ kind: 'correction', record })
            setError('')
            setNotice('')
          }}
          onFormAction={(record, action) => runFormAction(record, action)}
          onAssignForm={(record) => {
            setEditing({ kind: 'assignment', form: record })
            setError('')
            setNotice('')
          }}
        />
      )}
      {editing?.kind === 'review' && (
        <SubmissionReview
          record={editing.record}
          saving={saving}
          onCancel={() => setEditing(null)}
          onSave={(payload) => saveRecord('submissions', payload, editing.record)}
        />
      )}
      {!canManage && !['feedback', 'submissions'].includes(resourceType) && (
        <p className="ngo-module-muted">This section is read-only for your workspace role.</p>
      )}
      {section === 'reports' && !canManage && (
        <p className="ngo-module-muted">Exports are only available to the workspace owner.</p>
      )}
      {section === 'settings' && !canManage && (
        <p className="ngo-module-muted">Settings are only available to the workspace owner.</p>
      )}
      {section === 'audit' && !canManage && (
        <p className="ngo-module-muted">Audit history is only available to the workspace owner.</p>
      )}
    </section>
  )
}

function countFor(counts, type, statuses = null) {
  return Object.entries(counts)
    .filter(([key]) => {
      const [resourceType, status] = key.split('.')
      return resourceType === type && (!statuses || statuses.includes(status))
    })
    .reduce((sum, [, count]) => sum + count, 0)
}

function resourceLabel(resourceType) {
  return ({
    projects: 'project',
    forms: 'form',
    submissions: 'submission',
    indicators: 'indicator',
    feedback: 'feedback item',
    learning_reviews: 'learning review',
    actions: 'action',
    people: 'person',
    partners: 'partner',
  })[resourceType] ?? 'record'
}

function ModuleHeader({ title, description, action }) {
  return (
    <header className="ngo-module-header">
      <div>
        <p className="ngo-eyebrow">ORGANIZATION WORKSPACE</p>
        <h1 id="ngo-module-title">{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </header>
  )
}

const feedbackCategories = [
  ['question', 'Question'],
  ['complaint', 'Complaint'],
  ['suggestion', 'Suggestion'],
  ['request', 'Request'],
  ['appreciation', 'Appreciation'],
  ['safeguarding', 'Safeguarding concern · referral only'],
  ['other', 'Other'],
]

const feedbackChannels = [
  ['in_person', 'In person'],
  ['phone', 'Phone'],
  ['community_meeting', 'Community meeting'],
  ['partner_report', 'Partner report'],
  ['paper', 'Paper form'],
  ['other', 'Other'],
]

const feedbackPriorities = [
  ['low', 'Low'],
  ['normal', 'Normal'],
  ['high', 'High'],
  ['urgent', 'Urgent'],
]

function FeedbackRecordForm({ record, projects, saving, onCancel, onSave }) {
  const [title, setTitle] = useState(record?.title ?? '')
  const [status, setStatus] = useState(record?.status ?? 'open')
  const [details, setDetails] = useState(() => ({
    category: 'other',
    projectId: '',
    receivedOn: new Date().toISOString().slice(0, 10),
    channel: 'other',
    location: '',
    language: '',
    priority: 'normal',
    message: '',
    confidential: true,
    ...(record?.details ?? {}),
  }))

  function updateDetail(key, value) {
    setDetails((current) => ({ ...current, [key]: value }))
  }

  function submit(event) {
    event.preventDefault()
    onSave({
      title,
      status,
      details: {
        category: details.category,
        projectId: details.projectId || null,
        receivedOn: details.receivedOn || null,
        channel: details.channel,
        location: details.location,
        language: details.language,
        priority: details.priority,
        message: details.message,
        confidential: details.confidential,
      },
    })
  }

  return (
    <form className="ngo-module-card ngo-module-form ngo-form-builder ngo-feedback-form" onSubmit={submit}>
      <header className="ngo-form-builder-header">
        <div>
          <span className="ngo-form-kicker">FEEDBACK INTAKE · {record ? 'EDITING' : 'NEW CASE'}</span>
          <h2>{record ? 'Update feedback record' : 'Record feedback'}</h2>
          <p>Capture the minimum information needed to review and follow up on feedback.</p>
        </div>
        <span className={`ngo-module-status is-${status}`}>{labelize(status)}</span>
      </header>

      <p className="ngo-feedback-safety-notice" role="note">
        <strong>Privacy and safeguarding:</strong> The confidential flag does not create restricted, case-level access in this version. Do not enter names, contact details, precise household locations, or sensitive safeguarding narratives. For an urgent or safeguarding concern, follow your organization’s approved referral process and record only the minimum non-identifying referral note here.
      </p>

      <section className="ngo-form-details-card">
        <div className="ngo-form-step-heading">
          <span className="ngo-form-step-number">01</span>
          <div>
            <h3>Feedback details</h3>
            <p>Use a brief subject and a de-identified summary.</p>
          </div>
        </div>
        <div className="ngo-form-details-grid">
          <label className="ngo-form-field-wide">Subject
            <input maxLength="160" onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Request for additional water-point maintenance" required value={title} />
            <small className="ngo-indicator-field-hint">Use a short, non-identifying description. Avoid names or sensitive allegation details.</small>
          </label>
          <label>Feedback type
            <select onChange={(event) => updateDetail('category', event.target.value)} value={details.category}>
              {feedbackCategories.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <small className="ngo-indicator-field-hint">Choose the main reason for the feedback.</small>
          </label>
          <label>Project <span className="ngo-form-optional">Optional</span>
            <select onChange={(event) => updateDetail('projectId', event.target.value)} value={details.projectId ?? ''}>
              <option value="">Not linked to a project</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}
            </select>
            <small className="ngo-indicator-field-hint">Link only when the project is known and appropriate.</small>
          </label>
          <label>Received on
            <input onChange={(event) => updateDetail('receivedOn', event.target.value)} required type="date" value={details.receivedOn ?? ''} />
            <small className="ngo-indicator-field-hint">When the organization received this feedback.</small>
          </label>
          <label>Received through
            <select onChange={(event) => updateDetail('channel', event.target.value)} value={details.channel ?? 'other'}>
              {feedbackChannels.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <small className="ngo-indicator-field-hint">The original channel, not the staff member recording it.</small>
          </label>
          <label>Location or area <span className="ngo-form-optional">Optional</span>
            <input maxLength="200" onChange={(event) => updateDetail('location', event.target.value)} placeholder="e.g. West ward" value={details.location ?? ''} />
            <small className="ngo-indicator-field-hint">Use a broad area only; do not enter a household address or precise location.</small>
          </label>
          <label>Language <span className="ngo-form-optional">Optional</span>
            <input maxLength="35" onChange={(event) => updateDetail('language', event.target.value)} placeholder="e.g. Swahili" value={details.language ?? ''} />
            <small className="ngo-indicator-field-hint">Language used by the person providing feedback, if known.</small>
          </label>
          <label>Priority
            <select onChange={(event) => updateDetail('priority', event.target.value)} value={details.priority ?? 'normal'}>
              {feedbackPriorities.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <small className="ngo-indicator-field-hint">Staff-assessed follow-up priority; this does not trigger an escalation.</small>
          </label>
          <label>Status
            <select onChange={(event) => setStatus(event.target.value)} value={status}>
              {statusChoices.feedback.map((value) => <option key={value} value={value}>{labelize(value)}</option>)}
            </select>
            <small className="ngo-indicator-field-hint">Use Open for new feedback, In review while being handled, and Resolved when action is complete.</small>
          </label>
          <label className="ngo-form-field-wide">De-identified feedback summary
            <textarea maxLength="5000" onChange={(event) => updateDetail('message', event.target.value)} placeholder="Record the issue or request in brief, neutral terms. Remove names and unnecessary personal details." required rows="5" value={details.message ?? ''} />
            <small className="ngo-indicator-field-hint">Keep the summary factual and minimal. Do not include contact details, identifying case notes, or restricted information.</small>
          </label>
          <label className="ngo-module-checkbox ngo-feedback-confidential-toggle">
            <input checked={details.confidential === true} onChange={(event) => updateDetail('confidential', event.target.checked)} type="checkbox" />
            Mark as confidential
          </label>
          <p className="ngo-indicator-field-hint ngo-feedback-confidential-hint">This marker is visible to users who can access the record; it is not an access-control setting.</p>
        </div>
      </section>

      <div className="ngo-module-toolbar">
        <button className="ngo-module-primary" disabled={saving} type="submit">
          {saving ? 'Saving…' : record ? 'Save changes' : 'Save feedback'}
        </button>
        <button className="ngo-module-secondary" onClick={onCancel} type="button">Cancel</button>
      </div>
    </form>
  )
}

function FeedbackPortfolio({ records, projects, canManage, onEdit, onCreate }) {
  const [search, setSearch] = useState('')
  const [projectFilter, setProjectFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [expandedId, setExpandedId] = useState('')
  const projectNames = new Map(projects.map((project) => [project.id, project.title]))
  const counts = Object.fromEntries(
    statusChoices.feedback.map((status) => [
      status,
      records.filter((record) => record.status === status).length,
    ]),
  )
  const visibleRecords = records.filter((record) => {
    const projectName = projectNames.get(record.details.projectId) ?? ''
    const terms = [record.title, record.details.category, record.details.channel, record.details.location, projectName]
    return (
      (!search.trim() || terms.some((term) => String(term ?? '').toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))) &&
      (!projectFilter || record.details.projectId === projectFilter) &&
      (!statusFilter || record.status === statusFilter) &&
      (!categoryFilter || record.details.category === categoryFilter)
    )
  })

  return (
    <div className="ngo-feedback-portfolio">
      <div className="ngo-feedback-overview">
        <article className="ngo-feedback-stat-card is-purple">
          <span aria-hidden="true">✉</span><div><small>Feedback in inbox</small><strong>{records.length}</strong></div>
        </article>
        <article className="ngo-feedback-stat-card is-amber">
          <span aria-hidden="true">◷</span><div><small>Open</small><strong>{counts.open ?? 0}</strong></div>
        </article>
        <article className="ngo-feedback-stat-card is-blue">
          <span aria-hidden="true">↗</span><div><small>In review</small><strong>{counts.in_review ?? 0}</strong></div>
        </article>
        <article className="ngo-feedback-stat-card is-green">
          <span aria-hidden="true">✓</span><div><small>Resolved</small><strong>{counts.resolved ?? 0}</strong></div>
        </article>
      </div>

      <aside className="ngo-feedback-safety-notice ngo-feedback-access-notice" role="note">
        <strong>Before using this for sensitive cases:</strong> this inbox does not yet provide restricted safeguarding permissions, case assignment, safe-contact management, response timelines, or public intake. The current “confidential” field is a label, not a security boundary. Do not use this module to store sensitive case details.
      </aside>

      <section aria-labelledby="ngo-feedback-inbox-title" className="ngo-feedback-inbox">
        <header className="ngo-feedback-inbox-heading">
          <div>
            <span className="ngo-indicator-section-label">ACCOUNTABILITY</span>
            <h2 id="ngo-feedback-inbox-title">Feedback inbox</h2>
            <p>Search and filter the feedback records available to your workspace role.</p>
          </div>
          <button className="ngo-module-primary" onClick={onCreate} type="button">+ Record feedback</button>
        </header>
        <div className="ngo-feedback-filters">
          <label className="ngo-feedback-search">Search
            <input onChange={(event) => setSearch(event.target.value)} placeholder="Subject, category, channel, or project" type="search" value={search} />
          </label>
          <label>Project
            <select onChange={(event) => setProjectFilter(event.target.value)} value={projectFilter}>
              <option value="">All projects</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}
            </select>
          </label>
          <label>Status
            <select onChange={(event) => setStatusFilter(event.target.value)} value={statusFilter}>
              <option value="">All statuses</option>
              {statusChoices.feedback.map((status) => <option key={status} value={status}>{labelize(status)}</option>)}
            </select>
          </label>
          <label>Feedback type
            <select onChange={(event) => setCategoryFilter(event.target.value)} value={categoryFilter}>
              <option value="">All types</option>
              {feedbackCategories.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>
        <div className="ngo-feedback-result-count">{visibleRecords.length} of {records.length} records</div>
        {visibleRecords.length ? (
          <div className="ngo-feedback-case-list">
            {visibleRecords.map((record) => {
              const details = record.details
              const isExpanded = expandedId === record.id
              return (
                <article className="ngo-feedback-case" key={record.id}>
                  <div className="ngo-feedback-case-main">
                    <div className="ngo-feedback-case-heading">
                      <div>
                        <span className="ngo-feedback-case-meta">{projectNames.get(details.projectId) ?? 'Organization-wide'} · {labelize(details.category)}</span>
                        <h3>{record.title}</h3>
                      </div>
                      <div className="ngo-feedback-case-badges">
                        <span className={`ngo-module-status is-${record.status}`}>{labelize(record.status)}</span>
                        <span className={`ngo-feedback-priority is-${details.priority ?? 'normal'}`}>{labelize(details.priority ?? 'normal')} priority</span>
                        {details.confidential && <span className="ngo-feedback-confidential-badge">Marked confidential</span>}
                      </div>
                    </div>
                    <div className="ngo-feedback-case-facts">
                      <span>{formatIndicatorDate(details.receivedOn)}</span>
                      <span>{labelize(details.channel || 'other')}</span>
                      {details.location && <span>{details.location}</span>}
                    </div>
                    {isExpanded && (
                      <div className="ngo-feedback-case-detail">
                        <p>{details.message || 'No feedback summary recorded.'}</p>
                        {details.language && <small>Language: {details.language}</small>}
                      </div>
                    )}
                  </div>
                  <div className="ngo-feedback-case-actions">
                    <button
                      aria-expanded={isExpanded}
                      className="ngo-module-secondary"
                      onClick={() => setExpandedId(isExpanded ? '' : record.id)}
                      type="button"
                    >
                      {isExpanded ? 'Hide summary' : 'View summary'}
                    </button>
                    {canManage && (
                      <button className="ngo-module-secondary" onClick={() => onEdit(record)} type="button">Edit</button>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        ) : (
          <div className="ngo-module-card ngo-module-empty">
            <strong>{records.length ? 'No feedback matches these filters' : 'No feedback has been recorded yet'}</strong>
            <span>{records.length ? 'Clear or adjust filters to see other records.' : 'Record feedback received through a meeting, phone call, partner report, paper, or in-person conversation.'}</span>
            {(search || projectFilter || statusFilter || categoryFilter) && (
              <button
                className="ngo-module-secondary"
                onClick={() => {
                  setSearch('')
                  setProjectFilter('')
                  setStatusFilter('')
                  setCategoryFilter('')
                }}
                type="button"
              >
                Clear filters
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  )
}

function LearningReviewForm({
  aiOptedIn,
  canUseAi,
  organizationId,
  record,
  projects,
  saving,
  onCancel,
  onSave,
}) {
  const [title, setTitle] = useState(record?.title ?? '')
  const [status, setStatus] = useState(record?.status ?? 'planned')
  const [details, setDetails] = useState(() => ({
    projectId: '',
    reviewedOn: '',
    summary: '',
    participants: '',
    ...(record?.details ?? {}),
  }))

  function updateDetail(key, value) {
    setDetails((current) => ({ ...current, [key]: value }))
  }

  function submit(event) {
    event.preventDefault()
    onSave({
      title,
      status,
      details: {
        projectId: details.projectId || null,
        reviewedOn: details.reviewedOn || null,
        summary: details.summary,
        participants: details.participants,
      },
    })
  }

  return (
    <form className="ngo-module-card ngo-module-form ngo-form-builder ngo-learning-form" onSubmit={submit}>
      <header className="ngo-form-builder-header">
        <div>
          <span className="ngo-form-kicker">LEARNING CYCLE · {record ? 'EDITING' : 'NEW REVIEW'}</span>
          <h2>{record ? 'Update learning review' : 'Plan a learning review'}</h2>
          <p>Set a project and review date, then record the learning summary when the discussion is complete.</p>
        </div>
        <span className={`ngo-module-status is-${status}`}>{labelize(status)}</span>
      </header>
      {projects.length === 0 && (
        <p className="ngo-learning-boundary-note">Create or get access to a project before setting up a project learning review.</p>
      )}
      <section className="ngo-form-details-card">
        <div className="ngo-form-step-heading">
          <span className="ngo-form-step-number">01</span>
          <div>
            <h3>Review setup</h3>
            <p>Keep this record tied to a project and a clear review date.</p>
          </div>
        </div>
        <div className="ngo-form-details-grid">
          <label className="ngo-form-field-wide">Review title
            <input maxLength="160" onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Q4 community health review" required value={title} />
            <small className="ngo-learning-field-hint">Use a simple title that identifies the review period or milestone.</small>
          </label>
          <label>Project
            <select onChange={(event) => updateDetail('projectId', event.target.value)} required value={details.projectId ?? ''}>
              <option value="">Select a project</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}
            </select>
            <small className="ngo-learning-field-hint">Choose the project this review relates to.</small>
          </label>
          <label>Review date
            <input onChange={(event) => updateDetail('reviewedOn', event.target.value)} required type="date" value={details.reviewedOn ?? ''} />
            <small className="ngo-learning-field-hint">The date the review is planned for or took place.</small>
          </label>
          <label>Review status
            <select onChange={(event) => setStatus(event.target.value)} value={status}>
              {statusChoices.learning_reviews.filter((value) => value !== 'archived').map((value) => (
                <option key={value} value={value}>{labelize(value)}</option>
              ))}
            </select>
            <small className="ngo-learning-field-hint">This workspace currently supports Planned and Completed review statuses.</small>
          </label>
          <label>Participants <span className="ngo-form-optional">Optional</span>
            <textarea maxLength="1000" onChange={(event) => updateDetail('participants', event.target.value)} placeholder="Add participant names or roles only when appropriate." rows="3" value={details.participants ?? ''} />
            <small className="ngo-learning-field-hint">Avoid sensitive personal information; access follows the workspace’s project permissions.</small>
          </label>
          <label className="ngo-form-field-wide">Learning summary <span className="ngo-form-optional">Optional</span>
            <textarea maxLength="5000" onChange={(event) => updateDetail('summary', event.target.value)} placeholder="What did the team observe? What worked, what was difficult, and what remains uncertain?" rows="5" value={details.summary ?? ''} />
            <small className="ngo-learning-field-hint">Separate observed evidence from interpretation. Do not claim causal impact unless supported by an appropriate evaluation.</small>
          </label>
          {canUseAi && (
            <div className="ngo-form-field-wide">
              <LearningAiDraftPanel
                aiOptedIn={aiOptedIn}
                contextLabel="Review narrative"
                getNarrative={() => details.summary ?? ''}
                onApply={(summary) => updateDetail('summary', summary)}
                organizationId={organizationId}
                useLabel="Use draft in learning summary"
              />
            </div>
          )}
        </div>
      </section>
      <p className="ngo-learning-boundary-note">
        Evidence snapshots, agenda templates, structured findings, decisions, approval, and brief export are not part of this current review record.
      </p>
      <div className="ngo-module-toolbar">
        <button className="ngo-module-primary" disabled={saving || projects.length === 0} type="submit">{saving ? 'Saving…' : record ? 'Save review' : 'Create review'}</button>
        <button className="ngo-module-secondary" onClick={onCancel} type="button">Cancel</button>
      </div>
    </form>
  )
}

function LearningActionForm({
  aiOptedIn,
  canUseAi,
  organizationId,
  record,
  projects,
  reviews,
  saving,
  onCancel,
  onSave,
}) {
  const [title, setTitle] = useState(record?.title ?? '')
  const [status, setStatus] = useState(record?.status ?? 'open')
  const [details, setDetails] = useState(() => ({
    description: '',
    projectId: '',
    reviewId: '',
    assignee: '',
    dueDate: '',
    priority: 'normal',
    ...(record?.details ?? {}),
  }))

  function updateDetail(key, value) {
    setDetails((current) => ({ ...current, [key]: value }))
  }

  function submit(event) {
    event.preventDefault()
    onSave({
      title,
      status,
      details: {
        description: details.description,
        projectId: details.projectId || null,
        reviewId: details.reviewId || null,
        assignee: details.assignee,
        dueDate: details.dueDate || null,
        priority: details.priority,
      },
    })
  }

  return (
    <form className="ngo-module-card ngo-module-form ngo-form-builder ngo-learning-form" onSubmit={submit}>
      <header className="ngo-form-builder-header">
        <div>
          <span className="ngo-form-kicker">FOLLOW-UP · {record ? 'EDITING' : 'NEW ACTION'}</span>
          <h2>{record ? 'Update follow-up action' : 'Create a follow-up action'}</h2>
          <p>Make the next step specific, assign an accountable owner, and set a due date.</p>
        </div>
        <span className={`ngo-module-status is-${status}`}>{labelize(status)}</span>
      </header>
      {projects.length === 0 && (
        <p className="ngo-learning-boundary-note">Create or get access to a project before assigning a follow-up action.</p>
      )}
      <section className="ngo-form-details-card">
        <div className="ngo-form-step-heading">
          <span className="ngo-form-step-number">01</span>
          <div>
            <h3>Action details</h3>
            <p>Link the work to a project or a learning review where possible.</p>
          </div>
        </div>
        <div className="ngo-form-details-grid">
          <label className="ngo-form-field-wide">Action title
            <input maxLength="160" onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Validate water-point maintenance schedule" required value={title} />
            <small className="ngo-learning-field-hint">Start with a clear action verb and describe the expected result.</small>
          </label>
          <label className="ngo-form-field-wide">Action description
            <textarea maxLength="3000" onChange={(event) => updateDetail('description', event.target.value)} placeholder="Add the steps or context needed to complete this action." rows="4" value={details.description ?? ''} />
            <small className="ngo-learning-field-hint">Keep the action focused on follow-up work, not sensitive review discussion.</small>
          </label>
          {canUseAi && (
            <div className="ngo-form-field-wide">
              <LearningAiDraftPanel
                aiOptedIn={aiOptedIn}
                contextLabel="Proposed action and linked review summary"
                getNarrative={() => {
                  const linkedReview = reviews.find((review) => review.id === details.reviewId)
                  return [
                    title && `Proposed action: ${title}`,
                    details.description && `Current description: ${details.description}`,
                    linkedReview?.details.summary &&
                      `Related review summary: ${linkedReview.details.summary}`,
                  ].filter(Boolean).join('\n\n')
                }}
                onApply={(summary) => updateDetail('description', summary)}
                organizationId={organizationId}
                useLabel="Use draft in action description"
              />
            </div>
          )}
          <label>Project
            <select
              onChange={(event) => {
                const projectId = event.target.value
                updateDetail('projectId', projectId)
                if (
                  details.reviewId &&
                  reviews.find((review) => review.id === details.reviewId)?.details.projectId !== projectId
                ) {
                  updateDetail('reviewId', '')
                }
              }}
              required
              value={details.projectId ?? ''}
            >
              <option value="">Select a project</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}
            </select>
            <small className="ngo-learning-field-hint">Project scope controls which project team can access this action.</small>
          </label>
          <label>Linked learning review <span className="ngo-form-optional">Optional</span>
            <select onChange={(event) => updateDetail('reviewId', event.target.value)} value={details.reviewId ?? ''}>
              <option value="">Not linked to a review</option>
              {reviews
                .filter((review) => !details.projectId || review.details.projectId === details.projectId)
                .map((review) => <option key={review.id} value={review.id}>{review.title}</option>)}
            </select>
            <small className="ngo-learning-field-hint">Choose a review from this project, or leave unlinked.</small>
          </label>
          <label>Action owner
            <input maxLength="120" onChange={(event) => updateDetail('assignee', event.target.value)} placeholder="Enter the responsible team member" required value={details.assignee ?? ''} />
            <small className="ngo-learning-field-hint">Owner is recorded as text in this version; assignment notifications are not available.</small>
          </label>
          <label>Due date
            <input onChange={(event) => updateDetail('dueDate', event.target.value)} required type="date" value={details.dueDate ?? ''} />
            <small className="ngo-learning-field-hint">Use a date the owner and team have agreed.</small>
          </label>
          <label>Priority
            <select onChange={(event) => updateDetail('priority', event.target.value)} value={details.priority ?? 'normal'}>
              {feedbackPriorities.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <small className="ngo-learning-field-hint">Priority is for visibility and does not trigger an automatic reminder.</small>
          </label>
          <label>Status
            <select onChange={(event) => setStatus(event.target.value)} value={status}>
              {statusChoices.actions.filter((value) => value !== 'archived').map((value) => (
                <option key={value} value={value}>{labelize(value)}</option>
              ))}
            </select>
            <small className="ngo-learning-field-hint">Use Blocked when progress needs attention; mark Completed when finished.</small>
          </label>
        </div>
      </section>
      <p className="ngo-learning-boundary-note">
        Progress notes, completion evidence, reassignment history, reminders, and cancellation reasons are not yet stored by this action record.
      </p>
      <div className="ngo-module-toolbar">
        <button className="ngo-module-primary" disabled={saving || projects.length === 0} type="submit">{saving ? 'Saving…' : record ? 'Save action' : 'Create action'}</button>
        <button className="ngo-module-secondary" onClick={onCancel} type="button">Cancel</button>
      </div>
    </form>
  )
}

function LearningAiDraftPanel({
  aiOptedIn,
  contextLabel,
  getNarrative,
  onApply,
  organizationId,
  useLabel,
}) {
  const [open, setOpen] = useState(false)
  const [narrative, setNarrative] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [output, setOutput] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  function toggle() {
    if (!open) {
      setNarrative(getNarrative())
      setConfirmed(false)
      setOutput(null)
      setError('')
    }
    setOpen(!open)
  }

  async function generateDraft() {
    setBusy(true)
    setError('')
    setOutput(null)
    try {
      const token = await csrfToken()
      const result = await requestJson('/api/v1/organization/ai-inference', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({
          organizationId,
          taskType: 'review_summary',
          narrative,
          confirmApprovedNarrative: confirmed,
        }),
      })
      setOutput(result.output)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="ngo-learning-ai-panel">
      <div className="ngo-learning-ai-heading">
        <div>
          <span className="ngo-form-kicker">GOVERNED AI ASSISTANCE</span>
          <strong>Draft a concise summary</strong>
          <small>AI can summarize approved narrative; it does not create actions or make decisions.</small>
        </div>
        <button
          aria-expanded={open}
          className="ngo-module-secondary"
          onClick={toggle}
          type="button"
        >
          {open ? 'Close AI assistant' : 'Open AI assistant'}
        </button>
      </div>
      {open && (
        <div className="ngo-learning-ai-content">
          <p className="ngo-learning-ai-privacy">
            Only the text below is sent after you choose Generate. Remove names, contact details, restricted review notes, and sensitive feedback. The draft is not saved unless you choose to use it, and it still requires your review.
          </p>
          {!aiOptedIn && (
            <p className="ngo-module-notice">
              AI is not enabled for this workspace. Review its policy and opt in from the{' '}
              <a href="/organization/ai-assistant">AI assistant settings</a>.
            </p>
          )}
          {error && <p className="ngo-inline-error" role="alert">{error}</p>}
          <label className="ngo-learning-ai-input">
            {contextLabel}
            <textarea
              maxLength={2000}
              onChange={(event) => {
                setNarrative(event.target.value)
                setConfirmed(false)
                setOutput(null)
              }}
              placeholder="Add or edit approved narrative for a draft summary."
              required
              rows={5}
              value={narrative}
            />
            <small className="ngo-learning-field-hint">
              Review the text before sending. {narrative.length}/2,000 characters.
              {narrative.length > 2000 && ' Shorten the context to continue.'}
            </small>
          </label>
          <label className="ngo-module-checkbox ngo-learning-ai-confirm">
            <input
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              type="checkbox"
            />
            I confirm this narrative is approved for AI processing and contains no restricted or identifying information.
          </label>
          <button
            className="ngo-module-primary"
            disabled={!aiOptedIn || !confirmed || !narrative.trim() || narrative.length > 2000 || busy}
            onClick={generateDraft}
            type="button"
          >
            {busy ? 'Processing locally…' : 'Generate AI summary'}
          </button>
          {output && (
            <section aria-live="polite" className="ngo-learning-ai-output">
              <div className="ngo-learning-ai-output-heading">
                <h3>AI draft · human review required</h3>
                <span>Not saved</span>
              </div>
              <p>{output.summary}</p>
              {output.keyPoints?.length > 0 && (
                <div>
                  <strong>Key points</strong>
                  <ul>{output.keyPoints.map((point, index) => <li key={`${point}-${index}`}>{point}</li>)}</ul>
                </div>
              )}
              {output.caveats?.length > 0 && (
                <div>
                  <strong>Caveats</strong>
                  <ul>{output.caveats.map((caveat, index) => <li key={`${caveat}-${index}`}>{caveat}</li>)}</ul>
                </div>
              )}
              <button
                className="ngo-module-secondary"
                onClick={() => onApply(output.summary)}
                type="button"
              >
                {useLabel}
              </button>
            </section>
          )}
        </div>
      )}
    </section>
  )
}

function LearningWorkspace({ activeTab, reviews, actions, projects, canManage, onCreate, onEdit }) {
  const today = localDateString()
  const activeActions = actions.filter((action) => action.status !== 'completed' && action.status !== 'archived')
  const overdueActions = activeActions.filter((action) => action.details.dueDate && action.details.dueDate < today)
  const completedReviews = reviews.filter((review) => review.status === 'completed').length
  const plannedReviews = reviews.filter((review) => review.status === 'planned').length
  const projectNames = new Map(projects.map((project) => [project.id, project.title]))
  const isActionsTab = activeTab === 'actions'
  const currentRecords = isActionsTab ? actions : reviews
  const [search, setSearch] = useState('')
  const [projectFilter, setProjectFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [priorityFilter, setPriorityFilter] = useState('')
  const filteredRecords = currentRecords.filter((record) => {
    const details = record.details
    const searchText = isActionsTab
      ? [record.title, details.description, details.assignee, projectNames.get(details.projectId)]
      : [record.title, details.summary, projectNames.get(details.projectId)]
    return (
      (!search.trim() || searchText.some((value) => String(value ?? '').toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))) &&
      (!projectFilter || details.projectId === projectFilter) &&
      (!statusFilter || record.status === statusFilter) &&
      (!priorityFilter || details.priority === priorityFilter)
    )
  })

  return (
    <div className="ngo-learning-workspace">
      <p className="ngo-learning-scope-note">Analytics use the review and action records available to your workspace role.</p>
      <section aria-label="Learning and action statistics" className="ngo-learning-stat-grid">
        <LearningStatCard icon="◷" label="Planned reviews" value={plannedReviews} tone="amber" />
        <LearningStatCard icon="✓" label="Completed reviews" value={completedReviews} tone="green" />
        <LearningStatCard icon="↗" label="Active actions" value={activeActions.length} tone="blue" />
        <LearningStatCard icon="!" label="Overdue actions" value={overdueActions.length} tone="rose" />
      </section>

      <section className="ngo-learning-analytics-grid">
        <article className="ngo-learning-analytics-card">
          <div className="ngo-learning-card-heading">
            <div>
              <span className="ngo-indicator-section-label">REVIEW ACTIVITY</span>
              <h2>Reviews by month</h2>
            </div>
            <span className="ngo-learning-chart-context">By scheduled/review date</span>
          </div>
          <LearningReviewChart reviews={reviews} />
          <p className="ngo-learning-chart-note">Counts reflect review records and do not measure program impact.</p>
        </article>
        <article className="ngo-learning-analytics-card">
          <div className="ngo-learning-card-heading">
            <div>
              <span className="ngo-indicator-section-label">ACTION FOLLOW-THROUGH</span>
              <h2>Action status</h2>
            </div>
            <span className="ngo-learning-total">{actions.length} total</span>
          </div>
          <LearningActionStatusChart actions={actions} />
          <div className="ngo-learning-overdue-callout">
            <span aria-hidden="true">!</span>
            <p><strong>{overdueActions.length} overdue</strong> {overdueActions.length === 1 ? 'action needs' : 'actions need'} attention based on its due date and current status.</p>
          </div>
        </article>
      </section>

      <section aria-labelledby="ngo-learning-register-title" className="ngo-learning-register">
        <header className="ngo-learning-register-heading">
          <div>
            <span className="ngo-indicator-section-label">{isActionsTab ? 'FOLLOW-THROUGH' : 'REFLECTION CYCLE'}</span>
            <h2 id="ngo-learning-register-title">{isActionsTab ? 'Action register' : 'Learning review register'}</h2>
            <p>{isActionsTab ? 'Track owners, due dates, and current action status.' : 'Plan project reflections and retain concise learning summaries.'}</p>
          </div>
          {canManage && (
            <button className="ngo-module-primary" onClick={onCreate} type="button">
              {isActionsTab ? '+ Add action' : '+ Plan review'}
            </button>
          )}
        </header>
        <div className="ngo-learning-filters">
          <label className="ngo-learning-search">Search
            <input onChange={(event) => setSearch(event.target.value)} placeholder={isActionsTab ? 'Search title, owner, or project' : 'Search title, summary, or project'} type="search" value={search} />
          </label>
          <label>Project
            <select onChange={(event) => setProjectFilter(event.target.value)} value={projectFilter}>
              <option value="">All projects</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}
            </select>
          </label>
          <label>Status
            <select onChange={(event) => setStatusFilter(event.target.value)} value={statusFilter}>
              <option value="">All statuses</option>
              {(isActionsTab ? statusChoices.actions : statusChoices.learning_reviews)
                .filter((value) => value !== 'archived')
                .map((status) => <option key={status} value={status}>{labelize(status)}</option>)}
            </select>
          </label>
          {isActionsTab && (
            <label>Priority
              <select onChange={(event) => setPriorityFilter(event.target.value)} value={priorityFilter}>
                <option value="">All priorities</option>
                {feedbackPriorities.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          )}
        </div>
        <p className="ngo-learning-result-count">{filteredRecords.length} of {currentRecords.length} records</p>
        {filteredRecords.length ? (
          <div className="ngo-learning-record-list">
            {filteredRecords.map((record) => (
              isActionsTab ? (
                <LearningActionCard
                  key={record.id}
                  action={record}
                  projectName={projectNames.get(record.details.projectId) ?? 'Project not linked'}
                  review={reviews.find((item) => item.id === record.details.reviewId)}
                  canManage={canManage}
                  onEdit={onEdit}
                />
              ) : (
                <LearningReviewCard
                  key={record.id}
                  review={record}
                  projectName={projectNames.get(record.details.projectId) ?? 'Project not linked'}
                  canManage={canManage}
                  onEdit={onEdit}
                />
              )
            ))}
          </div>
        ) : (
          <div className="ngo-learning-empty">
            <span aria-hidden="true">{isActionsTab ? '↗' : '◷'}</span>
            <strong>{currentRecords.length ? 'No records match these filters' : isActionsTab ? 'No follow-up actions yet' : 'No learning reviews yet'}</strong>
            <p>
              {currentRecords.length
                ? 'Change or clear a filter to see other records.'
                : isActionsTab
                  ? 'Create a focused action with an owner and due date to carry learning into practice.'
                  : 'Plan a project review to capture observations, questions, and lessons.'}
            </p>
            {canManage && currentRecords.length === 0 && (
              <button className="ngo-module-secondary" onClick={onCreate} type="button">{isActionsTab ? 'Create an action' : 'Plan a review'}</button>
            )}
          </div>
        )}
      </section>
      {!canManage && <p className="ngo-module-muted">This section is read-only for your workspace role.</p>}
    </div>
  )
}

function LearningStatCard({ icon, label, value, tone }) {
  return (
    <article className={`ngo-learning-stat-card is-${tone}`}>
      <span aria-hidden="true">{icon}</span>
      <div><small>{label}</small><strong>{value}</strong></div>
    </article>
  )
}

function LearningReviewChart({ reviews }) {
  const now = new Date()
  const months = Array.from({ length: 6 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth() - 5 + index, 1)
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
    return {
      key,
      label: date.toLocaleDateString(undefined, { month: 'short' }),
      count: reviews.filter((review) => review.details.reviewedOn?.slice(0, 7) === key).length,
    }
  })
  const maxCount = Math.max(...months.map((month) => month.count), 1)
  const chartHeight = 126
  const chartTop = 12
  const barWidth = 38
  const chartWidth = 600
  const gap = (chartWidth - barWidth * months.length) / (months.length + 1)

  return (
    <div className="ngo-learning-chart">
      <svg
        aria-label={`Learning reviews by month for the last six months: ${months.map((month) => `${month.label} ${month.count}`).join(', ')}`}
        className="ngo-learning-review-svg"
        preserveAspectRatio="none"
        role="img"
        viewBox="0 0 600 160"
      >
        {[0, 0.5, 1].map((fraction) => {
          const y = chartTop + chartHeight * fraction
          return <line className="ngo-learning-chart-gridline" key={fraction} x1="0" x2="600" y1={y} y2={y} />
        })}
        {months.map((month, index) => {
          const height = month.count ? Math.max(4, (month.count / maxCount) * chartHeight) : 0
          const x = gap + index * (barWidth + gap)
          return (
            <g key={month.key}>
              <title>{`${month.label}: ${month.count} ${month.count === 1 ? 'review' : 'reviews'}`}</title>
              <rect
                className="ngo-learning-chart-bar"
                height={height}
                rx="6"
                width={barWidth}
                x={x}
                y={chartTop + chartHeight - height}
              />
              <text className="ngo-learning-chart-value" textAnchor="middle" x={x + barWidth / 2} y={chartTop + chartHeight - height - 7}>
                {month.count || ''}
              </text>
            </g>
          )
        })}
      </svg>
      <div aria-hidden="true" className="ngo-learning-chart-labels">
        {months.map((month) => <span key={month.key}>{month.label}</span>)}
      </div>
      {!reviews.length && <p className="ngo-learning-chart-empty">Review counts will appear here as reviews are scheduled.</p>}
    </div>
  )
}

function LearningActionStatusChart({ actions }) {
  const statuses = statusChoices.actions.filter((status) => status !== 'archived')
  const counts = Object.fromEntries(statuses.map((status) => [
    status,
    actions.filter((action) => action.status === status).length,
  ]))
  const colorByStatus = {
    open: 'is-open',
    in_progress: 'is-in-progress',
    blocked: 'is-blocked',
    completed: 'is-completed',
  }

  return (
    <div className="ngo-learning-action-chart">
      <div
        aria-label={statuses.map((status) => `${labelize(status)}: ${counts[status]}`).join(', ')}
        className="ngo-learning-status-bar"
        role="img"
      >
        {statuses.map((status) => counts[status] > 0 && (
          <span className={colorByStatus[status]} key={status} style={{ flexGrow: counts[status] }} />
        ))}
      </div>
      <div className="ngo-learning-status-legend">
        {statuses.map((status) => (
          <span key={status}>
            <i className={colorByStatus[status]} />
            {labelize(status)}
            <strong>{counts[status]}</strong>
          </span>
        ))}
      </div>
    </div>
  )
}

function LearningReviewCard({ review, projectName, canManage, onEdit }) {
  return (
    <article className="ngo-learning-record-card">
      <div className="ngo-learning-record-main">
        <span className="ngo-learning-project-label">{projectName}</span>
        <div className="ngo-learning-record-heading">
          <h3>{review.title}</h3>
          <span className={`ngo-module-status is-${review.status}`}>{labelize(review.status)}</span>
        </div>
        <p>{review.details.summary || 'No learning summary recorded yet.'}</p>
        <div className="ngo-learning-record-facts">
          <span>Review date · {formatIndicatorDate(review.details.reviewedOn)}</span>
          {review.details.participants && <span>Participants · {review.details.participants}</span>}
        </div>
      </div>
      {canManage && <button className="ngo-module-secondary" onClick={() => onEdit(review)} type="button">Edit review</button>}
    </article>
  )
}

function LearningActionCard({ action, projectName, review, canManage, onEdit }) {
  const dueDate = action.details.dueDate
  const today = localDateString()
  const overdue = dueDate && dueDate < today && !['completed', 'archived'].includes(action.status)
  return (
    <article className={`ngo-learning-record-card${overdue ? ' is-overdue' : ''}`}>
      <div className="ngo-learning-record-main">
        <span className="ngo-learning-project-label">{projectName}{review ? ` · ${review.title}` : ''}</span>
        <div className="ngo-learning-record-heading">
          <h3>{action.title}</h3>
          <div className="ngo-learning-action-badges">
            <span className={`ngo-module-status is-${action.status}`}>{labelize(action.status)}</span>
            <span className={`ngo-feedback-priority is-${action.details.priority ?? 'normal'}`}>{labelize(action.details.priority ?? 'normal')} priority</span>
            {overdue && <span className="ngo-learning-overdue-badge">Overdue</span>}
          </div>
        </div>
        <p>{action.details.description || 'No additional action details.'}</p>
        <div className="ngo-learning-record-facts">
          <span>Owner · {action.details.assignee || 'Not assigned'}</span>
          <span>Due · {formatIndicatorDate(dueDate)}</span>
        </div>
      </div>
      {canManage && <button className="ngo-module-secondary" onClick={() => onEdit(action)} type="button">Edit action</button>}
    </article>
  )
}

function IndicatorPortfolio({ indicators, projects, workspace, canManage, onEdit }) {
  const [search, setSearch] = useState('')
  const [projectFilter, setProjectFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [aiReviewOpen, setAiReviewOpen] = useState(false)
  const canUseAi =
    workspace.contactType === 'owner' &&
    workspace.entitlements?.ai_assisted_draft_briefs === true
  const projectNames = new Map(projects.map((project) => [project.id, project.title]))
  const statusCounts = Object.fromEntries(
    statusChoices.indicators.map((status) => [
      status,
      indicators.filter((indicator) => indicator.status === status).length,
    ]),
  )
  const activeCount = indicators.filter((indicator) => indicator.status !== 'archived').length
  const attentionCount = (statusCounts.at_risk ?? 0) + (statusCounts.off_track ?? 0)
  const measuredCount = indicators.filter(
    (indicator) => indicator.details.currentValue !== null && indicator.details.currentValue !== undefined,
  ).length
  const normalizedSearch = search.trim().toLocaleLowerCase()
  const filteredIndicators = indicators.filter((indicator) => {
    const projectName = projectNames.get(indicator.details.projectId) ?? ''
    const matchesSearch = !normalizedSearch || [
      indicator.title,
      indicator.details.definition,
      indicator.details.unit,
      indicator.details.frequency,
      projectName,
    ].some((value) => String(value ?? '').toLocaleLowerCase().includes(normalizedSearch))
    const matchesProject =
      !projectFilter || indicator.details.projectId === projectFilter
    const matchesStatus = !statusFilter || indicator.status === statusFilter
    return matchesSearch && matchesProject && matchesStatus
  })

  return (
    <div className="ngo-indicator-portfolio">
      <div className="ngo-indicator-stat-grid">
        <article className="ngo-indicator-stat-card is-purple">
          <span className="ngo-indicator-stat-icon" aria-hidden="true">◎</span>
          <div><span>Active indicators</span><strong>{activeCount}</strong></div>
          <small>{indicators.length} in the organization catalogue</small>
        </article>
        <article className="ngo-indicator-stat-card is-green">
          <span className="ngo-indicator-stat-icon" aria-hidden="true">↗</span>
          <div><span>On track</span><strong>{statusCounts.on_track ?? 0}</strong></div>
          <small>Based on the current indicator status</small>
        </article>
        <article className="ngo-indicator-stat-card is-amber">
          <span className="ngo-indicator-stat-icon" aria-hidden="true">!</span>
          <div><span>Needs attention</span><strong>{attentionCount}</strong></div>
          <small>At risk or off track</small>
        </article>
        <article className="ngo-indicator-stat-card is-blue">
          <span className="ngo-indicator-stat-icon" aria-hidden="true">◷</span>
          <div><span>With latest actual</span><strong>{measuredCount}</strong></div>
          <small>Have a recorded current value</small>
        </article>
      </div>

      <section aria-labelledby="ngo-indicator-health-title" className="ngo-indicator-health">
        <div className="ngo-indicator-health-copy">
          <div>
            <span className="ngo-indicator-section-label">PORTFOLIO SNAPSHOT</span>
            <h2 id="ngo-indicator-health-title">Indicator status</h2>
          </div>
          <p>Actuals and targets are shown as reported values. Status summarizes progress without assuming whether the desired direction is up or down.</p>
        </div>
        {indicators.length > 0 ? (
          <>
            <div
              aria-label={statusChoices.indicators.map((status) => `${labelize(status)}: ${statusCounts[status]}`).join(', ')}
              className="ngo-indicator-status-bar"
              role="img"
            >
              {statusChoices.indicators.map((status) => statusCounts[status] > 0 && (
                <span
                  className={`is-${status}`}
                  key={status}
                  style={{ flexGrow: statusCounts[status] }}
                />
              ))}
            </div>
            <div className="ngo-indicator-status-legend">
              {statusChoices.indicators.map((status) => (
                <span key={status}>
                  <i className={`is-${status}`} />
                  {labelize(status)}
                  <strong>{statusCounts[status]}</strong>
                </span>
              ))}
            </div>
          </>
        ) : (
          <p className="ngo-indicator-health-empty">Add indicators to see a portfolio status summary.</p>
        )}
      </section>

      {canUseAi && (
        <section className="ngo-indicator-ai-launch">
          <div className="ngo-indicator-ai-launch-copy">
            <span className="ngo-indicator-ai-mark" aria-hidden="true">✦</span>
            <div>
              <span className="ngo-indicator-section-label">GOVERNED AI ASSISTANCE</span>
              <h2>Review the indicator portfolio</h2>
              <p>Prepare a draft finding from the recorded measures. Check the context and approve it before anything is sent.</p>
            </div>
            <button
              aria-expanded={aiReviewOpen}
              className="ngo-module-secondary"
              onClick={() => setAiReviewOpen((open) => !open)}
              type="button"
            >
              {aiReviewOpen ? 'Close AI review' : 'Open AI review'}
            </button>
          </div>
          {aiReviewOpen && (
            <IndicatorAiReview
              aiOptedIn={workspace.aiOptedIn === true}
              indicators={indicators}
              organizationId={workspace.id}
            />
          )}
        </section>
      )}

      <section aria-labelledby="ngo-indicator-register-title" className="ngo-indicator-register">
        <div className="ngo-indicator-register-heading">
          <div>
            <span className="ngo-indicator-section-label">MEASUREMENT CATALOGUE</span>
            <h2 id="ngo-indicator-register-title">Indicator register</h2>
          </div>
          <span className="ngo-indicator-result-count">
            {filteredIndicators.length} of {indicators.length} indicators
          </span>
        </div>
        <div className="ngo-indicator-filters">
          <label className="ngo-indicator-search">
            <span>Search indicators</span>
            <input
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search by name, project, or definition"
              type="search"
              value={search}
            />
          </label>
          <label>
            Project
            <select onChange={(event) => setProjectFilter(event.target.value)} value={projectFilter}>
              <option value="">All projects</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>{project.title}</option>
              ))}
            </select>
          </label>
          <label>
            Status
            <select onChange={(event) => setStatusFilter(event.target.value)} value={statusFilter}>
              <option value="">All statuses</option>
              {statusChoices.indicators.map((status) => (
                <option key={status} value={status}>{labelize(status)}</option>
              ))}
            </select>
          </label>
        </div>

        {filteredIndicators.length > 0 ? (
          <div className="ngo-indicator-list">
            {filteredIndicators.map((indicator) => {
              const details = indicator.details
              const projectName = projectNames.get(details.projectId) ?? 'Organization-wide'
              return (
                <article className="ngo-indicator-card" key={indicator.id}>
                  <div className="ngo-indicator-card-header">
                    <div className="ngo-indicator-card-title">
                      <span className="ngo-indicator-project-name">{projectName}</span>
                      <h3>{indicator.title}</h3>
                    </div>
                    <span className={`ngo-module-status is-${indicator.status}`}>
                      {labelize(indicator.status)}
                    </span>
                    {canManage && (
                      <button className="ngo-module-secondary" onClick={() => onEdit(indicator)} type="button">
                        Edit indicator
                      </button>
                    )}
                  </div>
                  <p className="ngo-indicator-definition">
                    {details.definition || 'No indicator definition has been added.'}
                  </p>
                  <div className="ngo-indicator-measures">
                    <IndicatorMeasure label="Baseline" value={formatIndicatorValue(details.baseline, details.unit)} />
                    <IndicatorMeasure label="Latest actual" value={formatIndicatorValue(details.currentValue, details.unit)} />
                    <IndicatorMeasure label="Target" value={formatIndicatorValue(details.target, details.unit)} />
                    <IndicatorMeasure label="Frequency" value={details.frequency || 'Not set'} />
                  </div>
                  <div className="ngo-indicator-card-footer">
                    <span>
                      <i aria-hidden="true">◷</i>
                      Last measured {formatIndicatorDate(details.lastMeasuredOn)}
                    </span>
                    <span>Updated {formatIndicatorDate(indicator.updatedAt)}</span>
                  </div>
                </article>
              )
            })}
          </div>
        ) : (
          <div className="ngo-indicator-empty">
            <span aria-hidden="true">◎</span>
            <strong>{indicators.length ? 'No indicators match these filters' : 'Your indicator register is ready'}</strong>
            <p>
              {indicators.length
                ? 'Try another search or clear a filter to see more results.'
                : 'Create a measure with a clear definition, unit, baseline, and target to start tracking results.'}
            </p>
            {(search || projectFilter || statusFilter) && (
              <button
                className="ngo-module-secondary"
                onClick={() => {
                  setSearch('')
                  setProjectFilter('')
                  setStatusFilter('')
                }}
                type="button"
              >
                Clear filters
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  )
}

function IndicatorMeasure({ label, value }) {
  return (
    <div className="ngo-indicator-measure">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

function formatIndicatorValue(value, unit) {
  if (value === null || value === undefined || value === '') return 'Not recorded'
  const number = Number(value)
  const formatted = Number.isFinite(number)
    ? new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(number)
    : String(value)
  return [formatted, unit].filter(Boolean).join(' ')
}

function formatIndicatorDate(value) {
  if (!value) return 'not recorded'
  const dateValue = String(value).slice(0, 10)
  const date = new Date(`${dateValue}T00:00:00`)
  return Number.isNaN(date.getTime()) ? 'not recorded' : date.toLocaleDateString()
}

function localDateString(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function buildIndicatorNarrative(indicators) {
  const lines = [
    `Indicator portfolio snapshot: ${indicators.length} measures. Values and statuses are reported as recorded; no time series or indicator direction is provided.`,
  ]
  let length = lines[0].length
  let included = 0

  for (const indicator of indicators) {
    const details = indicator.details
    const definition = String(details.definition ?? '').trim()
    const line = [
      `- ${String(indicator.title ?? 'Untitled indicator').slice(0, 160)}`,
      `status: ${labelize(indicator.status)}`,
      `baseline: ${formatIndicatorValue(details.baseline, details.unit)}`,
      `latest actual: ${formatIndicatorValue(details.currentValue, details.unit)}`,
      `target: ${formatIndicatorValue(details.target, details.unit)}`,
      `frequency: ${details.frequency || 'not set'}`,
      definition && `definition: ${definition.slice(0, 120)}${definition.length > 120 ? '...' : ''}`,
    ].filter(Boolean).join(' | ')
    if (length + line.length + 1 > 1850) {
      lines.push(`[${indicators.length - included} additional indicator records omitted due to the 2,000-character limit.]`)
      break
    }
    lines.push(line)
    length += line.length + 1
    included += 1
  }

  return lines.join('\n')
}

function IndicatorAiReview({ aiOptedIn, indicators, organizationId }) {
  const [narrative, setNarrative] = useState(() => buildIndicatorNarrative(indicators))
  const [confirmed, setConfirmed] = useState(false)
  const [output, setOutput] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function generateDraft(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setOutput(null)
    try {
      const token = await csrfToken()
      const result = await requestJson('/api/v1/organization/ai-inference', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({
          organizationId,
          taskType: 'draft_finding',
          narrative,
          confirmApprovedNarrative: confirmed,
        }),
      })
      setOutput(result.output)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ngo-indicator-ai">
      <div className="ngo-indicator-ai-description">
        <p>Uses the approved local AI model to draft a finding from the indicator context below. It does not calculate progress or change indicator records. Review and verify every result.</p>
        <ul>
          <li>Only the text below is sent, and only after you select Generate.</li>
          <li>Remove names, direct identifiers, safeguarding details, and restricted information.</li>
          <li>AI output is an unverified draft and is not saved to the portfolio.</li>
        </ul>
        {!aiOptedIn && (
          <p className="ngo-module-notice">
            AI processing is not enabled for this workspace. Review its policy and opt in from the{' '}
            <a href="/organization/ai-assistant">AI assistant settings</a>.
          </p>
        )}
        {indicators.length === 0 && (
          <p className="ngo-module-muted">Add an indicator before preparing a portfolio finding.</p>
        )}
      </div>
      {error && <p className="ngo-inline-error" role="alert">{error}</p>}
      <form className="ngo-indicator-ai-form" onSubmit={generateDraft}>
        <label>
          Portfolio context
          <textarea
            maxLength={2000}
            onChange={(event) => {
              setNarrative(event.target.value)
              setConfirmed(false)
              setOutput(null)
            }}
            placeholder="Add or edit aggregate indicator context for the AI review."
            required
            rows={7}
            value={narrative}
          />
          <small className="ngo-indicator-field-hint">
            Edit this draft to include only information approved for AI processing. Maximum 2,000 characters.
          </small>
        </label>
        <label className="ngo-module-checkbox">
          <input
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
            type="checkbox"
          />
          I confirm this context is approved for AI processing and excludes restricted or identifying information.
        </label>
        <button
          className="ngo-module-primary"
          disabled={!aiOptedIn || !confirmed || busy || indicators.length === 0}
          type="submit"
        >
          {busy ? 'Processing locally…' : 'Generate portfolio finding'}
        </button>
      </form>
      {output && (
        <section aria-live="polite" className="ngo-indicator-ai-output">
          <h3>AI draft finding · human review required</h3>
          {output.finding && <p>{output.finding}</p>}
          {output.sources?.length > 0 && (
            <div>
              <strong>References from the submitted context</strong>
              <ul>{output.sources.map((source, index) => <li key={`${source}-${index}`}>{source}</li>)}</ul>
            </div>
          )}
          <p>Verify this finding against source records before using it. It has not been added to the indicator portfolio.</p>
        </section>
      )}
    </div>
  )
}

function IndicatorRecordForm({ record, projects, saving, onCancel, onSave }) {
  const [title, setTitle] = useState(record?.title ?? '')
  const [status, setStatus] = useState(record?.status ?? 'on_track')
  const [details, setDetails] = useState(() => ({
    projectId: '',
    definition: '',
    unit: '',
    baseline: '',
    target: '',
    frequency: '',
    currentValue: '',
    lastMeasuredOn: '',
    ...(record?.details ?? {}),
  }))

  function updateDetail(key, value) {
    setDetails((current) => ({ ...current, [key]: value }))
  }

  function updateNumber(key, value) {
    updateDetail(key, value === '' ? '' : Number(value))
  }

  function submit(event) {
    event.preventDefault()
    onSave({
      title,
      status,
      details: {
        projectId: details.projectId || null,
        definition: details.definition,
        unit: details.unit,
        baseline: details.baseline === '' ? null : details.baseline,
        target: details.target === '' ? null : details.target,
        frequency: details.frequency,
        currentValue: details.currentValue === '' ? null : details.currentValue,
        lastMeasuredOn: details.lastMeasuredOn || null,
      },
    })
  }

  return (
    <form className="ngo-module-card ngo-module-form ngo-form-builder ngo-indicator-form" onSubmit={submit}>
      <header className="ngo-form-builder-header">
        <div>
          <span className="ngo-form-kicker">INDICATOR SETUP · {record ? 'EDITING' : 'NEW'}</span>
          <h2>{record ? 'Update indicator' : 'Create an indicator'}</h2>
          <p>Define what will be measured, how often, and the values your team will track.</p>
        </div>
        <span className={`ngo-module-status is-${status}`}>{labelize(status)}</span>
      </header>

      <section className="ngo-form-details-card">
        <div className="ngo-form-step-heading">
          <span className="ngo-form-step-number">01</span>
          <div>
            <h3>Indicator definition</h3>
            <p>Describe the measure and where it belongs.</p>
          </div>
        </div>
        <div className="ngo-form-details-grid">
          <label className="ngo-form-field-wide">Indicator name
            <input maxLength="160" onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Households with access to safe water" required value={title} />
            <small className="ngo-indicator-field-hint">Use a concise measure name that identifies the outcome or service being tracked.</small>
          </label>
          <label>Project <span className="ngo-form-optional">Optional</span>
            <select onChange={(event) => updateDetail('projectId', event.target.value)} value={details.projectId ?? ''}>
              <option value="">Organization-wide</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.title}</option>)}
            </select>
            <small className="ngo-indicator-field-hint">Choose a project, or leave organization-wide for a shared measure.</small>
          </label>
          <label className="ngo-form-field-wide">Operational definition
            <textarea maxLength="4000" onChange={(event) => updateDetail('definition', event.target.value)} placeholder="Explain what is counted, who is included, and any exclusions." rows="4" value={details.definition ?? ''} />
            <small className="ngo-indicator-field-hint">Explain the counting rule, population, and exclusions. For a percentage, define both numerator and denominator.</small>
          </label>
        </div>
      </section>

      <section className="ngo-form-details-card">
        <div className="ngo-form-step-heading">
          <span className="ngo-form-step-number">02</span>
          <div>
            <h3>Measurement plan</h3>
            <p>Set the unit, reporting rhythm, and reference values.</p>
          </div>
        </div>
        <div className="ngo-form-details-grid">
          <label>Unit of measure
            <input maxLength="80" onChange={(event) => updateDetail('unit', event.target.value)} placeholder="e.g. households, people, %" required value={details.unit ?? ''} />
            <small className="ngo-indicator-field-hint">Keep the same unit for baseline, latest actual, and target.</small>
          </label>
          <label>Reporting frequency
            <input list="ngo-indicator-frequency-options" maxLength="80" onChange={(event) => updateDetail('frequency', event.target.value)} placeholder="e.g. Quarterly" value={details.frequency ?? ''} />
            <datalist id="ngo-indicator-frequency-options">
              {['Monthly', 'Quarterly', 'Semiannual', 'Annual', 'Custom'].map((frequency) => (
                <option key={frequency} value={frequency} />
              ))}
            </datalist>
            <small className="ngo-indicator-field-hint">How often the team expects to measure and report this indicator.</small>
          </label>
          <label>Baseline value <span className="ngo-form-optional">Optional</span>
            <input onChange={(event) => updateNumber('baseline', event.target.value)} step="any" type="number" value={details.baseline ?? ''} />
            <small className="ngo-indicator-field-hint">Starting reference value, recorded in the selected unit.</small>
          </label>
          <label>Target value <span className="ngo-form-optional">Optional</span>
            <input onChange={(event) => updateNumber('target', event.target.value)} step="any" type="number" value={details.target ?? ''} />
            <small className="ngo-indicator-field-hint">Intended value in the same unit; progress is not calculated automatically.</small>
          </label>
        </div>
      </section>

      <section className="ngo-form-details-card">
        <div className="ngo-form-step-heading">
          <span className="ngo-form-step-number">03</span>
          <div>
            <h3>Latest measurement</h3>
            <p>Record the most recent aggregate value and its measurement date.</p>
          </div>
        </div>
        <div className="ngo-form-details-grid">
          <label>Current actual <span className="ngo-form-optional">Optional</span>
            <input onChange={(event) => updateNumber('currentValue', event.target.value)} step="any" type="number" value={details.currentValue ?? ''} />
            <small className="ngo-indicator-field-hint">Most recent aggregate value available for this indicator.</small>
          </label>
          <label>Measured on <span className="ngo-form-optional">Optional</span>
            <input onChange={(event) => updateDetail('lastMeasuredOn', event.target.value)} type="date" value={details.lastMeasuredOn ?? ''} />
            <small className="ngo-indicator-field-hint">Date the current actual was measured, not the date it was entered.</small>
          </label>
          <label>Status
            <select onChange={(event) => setStatus(event.target.value)} value={status}>
              {statusChoices.indicators.map((value) => (
                <option key={value} value={value}>{labelize(value)}</option>
              ))}
            </select>
            <small className="ngo-indicator-field-hint">Set the team's assessed status; it is not inferred from the numeric values.</small>
          </label>
          <p className="ngo-indicator-privacy-note">
            Store aggregated values here. Individual respondent records belong in their assigned form submissions.
          </p>
        </div>
      </section>

      <div className="ngo-module-toolbar">
        <button className="ngo-module-primary" disabled={saving} type="submit">
          {saving ? 'Saving…' : record ? 'Save changes' : 'Save indicator'}
        </button>
        <button className="ngo-module-secondary" onClick={onCancel} type="button">Cancel</button>
      </div>
    </form>
  )
}

function WorkspaceRecordForm({
  resourceType,
  record,
  projects,
  reviews,
  indicators,
  indicatorError,
  saving,
  onCancel,
  onSave,
}) {
  const [title, setTitle] = useState(record?.title ?? '')
  const [status, setStatus] = useState(record?.status ?? statusChoices[resourceType]?.[0] ?? 'active')
  const [details, setDetails] = useState(() => {
    const defaults = emptyDetails(resourceType)
    const savedDetails = record?.details ?? {}
    return {
      ...defaults,
      ...savedDetails,
      ...(resourceType === 'forms'
        ? {
            fields: savedDetails.fields ?? defaults.fields,
            sections: savedDetails.sections ?? [],
          }
        : {}),
    }
  })
  const [previewing, setPreviewing] = useState(false)
  const definition = textFields[resourceType] ?? []
  const titleLabel = resourceType === 'people' ? 'Full name' : resourceType === 'partners' ? 'Partner name' : resourceType === 'indicators' ? 'Indicator name' : resourceType === 'forms' ? 'Form name' : resourceType === 'learning_reviews' ? 'Review title' : resourceType === 'actions' ? 'Action title' : resourceType === 'feedback' ? 'Subject' : 'Project name'

  function updateDetail(key, value) {
    setDetails((current) => ({ ...current, [key]: value }))
  }

  function updateFormField(index, key, value) {
    setDetails((current) => {
      const fields = current.fields ?? []
      let updatedKey
      if (key === 'label') {
        const base = value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || `question_${index + 1}`
        updatedKey = base
        let suffix = 2
        while (fields.some((field, fieldIndex) => fieldIndex !== index && field.key === updatedKey)) {
          const suffixText = `_${suffix}`
          updatedKey = `${base.slice(0, 40 - suffixText.length)}${suffixText}`
          suffix += 1
        }
      }
      return {
        ...current,
        fields: fields.map((field, fieldIndex) =>
          fieldIndex === index
            ? {
                ...field,
                [key]: value,
                ...(key === 'type'
                  ? {
                      ...(!['single_select', 'multiple_select', 'select_list'].includes(value)
                        ? { options: [] }
                        : {}),
                      ...(value !== 'indicator_value' ? { indicatorId: null } : {}),
                    }
                  : {}),
                ...(key === 'label' ? { key: updatedKey } : {}),
              }
            : field,
        ),
      }
    })
  }

  function removeFormSection(index) {
    setDetails((current) => {
      const removedSectionId = current.sections[index]?.id
      return {
        ...current,
        sections: current.sections.filter((_, sectionIndex) => sectionIndex !== index),
        fields: current.fields.map((field) =>
          field.sectionId === removedSectionId ? { ...field, sectionId: '' } : field,
        ),
      }
    })
  }

  function submit(event) {
    event.preventDefault()
    const recordDetails = { ...details }
    delete recordDetails.schemaVersion
    const payload = { title, status, details: recordDetails }
    onSave(payload)
  }

  return (
    <form
      className={`ngo-module-card ngo-module-form${resourceType === 'forms' ? ' ngo-form-builder' : ''}`}
      onSubmit={submit}
    >
      {resourceType === 'forms' ? (
        <header className="ngo-form-builder-header">
          <div>
            <span className="ngo-form-kicker">FORM DESIGNER · DRAFT</span>
            <h2>{record ? 'Edit form' : 'Create a form'}</h2>
            <p>Build a clear, field-ready form. Preview it before you publish and assign it to a project.</p>
          </div>
          <span className="ngo-form-draft-badge">Draft</span>
        </header>
      ) : (
        <h2>{record ? `Edit ${resourceLabel(resourceType)}` : `New ${resourceLabel(resourceType)}`}</h2>
      )}
      {resourceType !== 'forms' && (
        <label>{titleLabel}<input maxLength="160" onChange={(event) => setTitle(event.target.value)} required value={title} /></label>
      )}
      {resourceType !== 'submissions' && resourceType !== 'forms' && (
        <label>Status
          <select onChange={(event) => setStatus(event.target.value)} value={status}>
            {(statusChoices[resourceType] ?? []).map((value) => <option key={value} value={value}>{labelize(value)}</option>)}
          </select>
        </label>
      )}
      {resourceType === 'forms' ? (
        <section className="ngo-form-details-card">
          <div className="ngo-form-step-heading">
            <span className="ngo-form-step-number">01</span>
            <div>
              <h3>Form details</h3>
              <p>Give your form a name and explain what it is for.</p>
            </div>
          </div>
          <div className="ngo-form-details-grid">
            <label className="ngo-form-field-wide">Form name
              <input maxLength="160" onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Community Needs Assessment" required value={title} />
            </label>
            {definition.map(([key, label, type, choices]) => (
              <WorkspaceField
                choices={choices}
                details={details}
                key={key}
                label={label}
                name={key}
                onChange={updateDetail}
                projects={projects}
                reviews={reviews}
                type={type}
              />
            ))}
          </div>
        </section>
      ) : definition.map(([key, label, type, choices]) => (
          <WorkspaceField
            choices={choices}
            details={details}
            key={key}
            label={label}
            name={key}
            onChange={updateDetail}
            projects={projects}
            reviews={reviews}
            type={type}
          />
        ))}
      {resourceType === 'forms' && (
        <FormQuestions
          fields={details.fields ?? []}
          indicators={indicators}
          indicatorError={indicatorError}
          onPreview={() => setPreviewing((current) => !current)}
          previewing={previewing}
          projectId={details.projectId}
          sections={details.sections ?? []}
          onChange={setDetails}
          onFieldChange={updateFormField}
          onRemoveSection={removeFormSection}
        />
      )}
      {resourceType === 'forms' && previewing && (
        <FormPreview details={details} title={title || 'Untitled form'} />
      )}
      <div className="ngo-module-toolbar">
        <button className="ngo-module-primary" disabled={saving} type="submit">
          {saving ? 'Saving…' : resourceType === 'forms' ? 'Save draft' : 'Save'}
        </button>
        <button className="ngo-module-secondary" onClick={onCancel} type="button">Cancel</button>
      </div>
    </form>
  )
}

function WorkspaceField({ name, label, type, details, onChange, projects, reviews, choices }) {
  const value = details[name]
  if (type === 'project' || type === 'review') {
    const options = type === 'project' ? projects : reviews
    return (
      <label className={type === 'project' ? 'ngo-form-field-wide' : undefined}>{label}
        <select onChange={(event) => onChange(name, event.target.value)} value={value ?? ''}>
          <option value="">Not linked</option>
          {options.map((record) => <option key={record.id} value={record.id}>{record.title}</option>)}
        </select>
      </label>
    )
  }
  if (type === 'checkbox') {
    return (
      <label className="ngo-module-checkbox">
        <input checked={value === true} onChange={(event) => onChange(name, event.target.checked)} type="checkbox" />
        {label}
      </label>
    )
  }
  if (type === 'textarea') {
    return (
      <label className={['description', 'purpose'].includes(name) ? 'ngo-form-field-wide' : undefined}>
        {label}
        <textarea
          maxLength={5000}
          onChange={(event) => onChange(name, event.target.value)}
          placeholder={
            name === 'description'
              ? 'Briefly describe what this form collects.'
              : name === 'purpose'
                ? 'Explain how the collected information will be used.'
                : undefined
          }
          rows="4"
          value={value ?? ''}
        />
      </label>
    )
  }
  if (type === 'choice') {
    return (
      <label>{label}
        <select onChange={(event) => onChange(name, event.target.value)} value={value ?? choices[0]}>
          {choices.map((choice) => <option key={choice} value={choice}>{labelize(choice)}</option>)}
        </select>
      </label>
    )
  }
  return (
    <label>{label}
      <input
        maxLength={type === 'email' ? 254 : name === 'language' ? 35 : undefined}
        onChange={(event) => onChange(name, type === 'number' && event.target.value !== '' ? Number(event.target.value) : event.target.value)}
        placeholder={name === 'language' ? 'e.g. en' : undefined}
        required={name === 'unit' || name === 'email'}
        type={type}
        value={value ?? ''}
      />
    </label>
  )
}

function FormQuestions({
  fields,
  sections,
  indicators,
  indicatorError,
  projectId,
  previewing,
  onChange,
  onFieldChange,
  onRemoveSection,
  onPreview,
}) {
  function addField() {
    onChange((current) => ({
      ...current,
      fields: [
        ...(current.fields ?? []),
        {
          key: nextQuestionKey(current.fields ?? []),
          label: '',
          type: 'short_text',
          required: false,
          options: [],
        },
      ],
    }))
  }

  function removeField(index) {
    onChange((current) => ({
      ...current,
      fields: current.fields.filter((_, fieldIndex) => fieldIndex !== index),
    }))
  }

  function addSection() {
    onChange((current) => {
      const currentSections = current.sections ?? []
      let number = currentSections.length + 1
      while (currentSections.some((section) => section.id === `section_${number}`)) number += 1
      return {
        ...current,
        sections: [
          ...currentSections,
          { id: `section_${number}`, title: '', instructions: '' },
        ],
      }
    })
  }

  function updateSection(index, key, value) {
    onChange((current) => ({
      ...current,
      sections: current.sections.map((section, sectionIndex) =>
        sectionIndex === index ? { ...section, [key]: value } : section,
      ),
    }))
  }

  function moveField(index, offset) {
    onChange((current) => {
      const targetIndex = index + offset
      if (targetIndex < 0 || targetIndex >= current.fields.length) return current
      const updatedFields = [...current.fields]
      const currentField = updatedFields[index]
      updatedFields[index] = updatedFields[targetIndex]
      updatedFields[targetIndex] = currentField
      return { ...current, fields: updatedFields }
    })
  }

  const availableIndicators = indicators.filter(
    (indicator) => projectId && indicator.details?.projectId === projectId,
  )

  return (
    <fieldset className="ngo-form-questions">
      <legend className="ngo-module-sr-only">Form questions</legend>
      <div className="ngo-form-step-heading">
        <span className="ngo-form-step-number">02</span>
        <div>
          <h3>Build your form</h3>
          <p>Add questions, group them into sections, and set response rules.</p>
        </div>
        <span className="ngo-form-question-count">{fields.length} question{fields.length === 1 ? '' : 's'}</span>
      </div>
      {indicatorError && <p className="ngo-inline-error" role="alert">Indicators could not be loaded: {indicatorError}</p>}
      <div className="ngo-form-builder-actions">
        <button className="ngo-module-secondary" disabled={sections.length >= 30} onClick={addSection} type="button">
          <span aria-hidden="true">＋</span> Add section
        </button>
        <button className="ngo-module-secondary" onClick={onPreview} type="button">
          <span aria-hidden="true">◉</span> {previewing ? 'Hide preview' : 'Preview form'}
        </button>
      </div>
      {sections.length > 0 && (
        <div className="ngo-form-sections-list">
          {sections.map((section, index) => (
            <section className="ngo-form-section-card" key={section.id}>
              <div className="ngo-form-section-header">
                <span className="ngo-form-section-mark" aria-hidden="true">S{index + 1}</span>
                <div>
                  <strong>{section.title || `Section ${index + 1}`}</strong>
                  <span>Group related questions together</span>
                </div>
                <button className="ngo-form-text-button" onClick={() => onRemoveSection(index)} type="button">
                  Remove section
                </button>
              </div>
              <div className="ngo-form-section-fields">
                <label>Section title
                  <input maxLength="120" onChange={(event) => updateSection(index, 'title', event.target.value)} required value={section.title} />
                </label>
                <label>Instructions <span className="ngo-form-optional">Optional</span>
                  <textarea maxLength="500" onChange={(event) => updateSection(index, 'instructions', event.target.value)} placeholder="Tell collectors what to consider before answering." rows="2" value={section.instructions ?? ''} />
                </label>
              </div>
            </section>
          ))}
        </div>
      )}
      <div className="ngo-form-questions-list">
        {fields.map((field, index) => (
          <article className="ngo-form-question" key={`${index}-${field.key}`}>
            <header className="ngo-form-question-header">
              <span className="ngo-form-question-number">{String(index + 1).padStart(2, '0')}</span>
              <div className="ngo-form-question-heading">
                <strong>Question {index + 1}</strong>
                <span>Field ID <code>{field.key}</code></span>
              </div>
              <div className="ngo-form-question-actions">
                <button aria-label={`Move question ${index + 1} up`} className="ngo-form-icon-button" disabled={index === 0} onClick={() => moveField(index, -1)} title="Move up" type="button">↑</button>
                <button aria-label={`Move question ${index + 1} down`} className="ngo-form-icon-button" disabled={index === fields.length - 1} onClick={() => moveField(index, 1)} title="Move down" type="button">↓</button>
                <button aria-label={`Remove question ${index + 1}`} className="ngo-form-icon-button ngo-form-icon-danger" disabled={fields.length <= 1} onClick={() => removeField(index)} title="Remove question" type="button">×</button>
              </div>
            </header>
            <div className="ngo-form-question-grid">
              <label className="ngo-form-field-wide">Question label
                <input onChange={(event) => onFieldChange(index, 'label', event.target.value)} placeholder="e.g. How many people live in this household?" required value={field.label} />
              </label>
              <label className="ngo-form-field-wide">Help text <span className="ngo-form-optional">Optional</span>
                <input maxLength="500" onChange={(event) => onFieldChange(index, 'helpText', event.target.value)} placeholder="Add guidance to help the collector answer accurately." value={field.helpText ?? ''} />
              </label>
              <label>Answer type
                <select onChange={(event) => onFieldChange(index, 'type', event.target.value)} value={field.type}>
                  <option value="short_text">Short text</option>
                  <option value="long_text">Long text</option>
                  <option value="integer">Whole number</option>
                  <option value="decimal">Decimal</option>
                  <option value="number">Legacy number</option>
                  <option value="date">Date</option>
                  <option value="single_select">Single choice</option>
                  <option value="multiple_select">Multiple choice</option>
                  <option value="select_list">Configured list</option>
                  <option value="yes_no">Yes / No</option>
                  <option value="rating">Rating</option>
                  {(availableIndicators.length > 0 || field.type === 'indicator_value') && (
                    <option value="indicator_value">Indicator value</option>
                  )}
                </select>
              </label>
              <label>Section
                <select onChange={(event) => onFieldChange(index, 'sectionId', event.target.value)} value={field.sectionId ?? ''}>
                  <option value="">No section</option>
                  {sections.map((section) => <option key={section.id} value={section.id}>{section.title || section.id}</option>)}
                </select>
              </label>
            </div>
            {field.type === 'indicator_value' && (
              <label>Linked indicator
                <select onChange={(event) => onFieldChange(index, 'indicatorId', event.target.value || null)} required value={field.indicatorId ?? ''}>
                  <option value="">Choose an indicator</option>
                  {availableIndicators.map((indicator) => <option key={indicator.id} value={indicator.id}>{indicator.title}</option>)}
                </select>
              </label>
            )}
            {['single_select', 'multiple_select', 'select_list'].includes(field.type) && (
              <label>Answer choices <span className="ngo-form-optional">One per line</span>
                <textarea
                  className="ngo-form-options-input"
                  onChange={(event) => onFieldChange(index, 'options', event.target.value.split('\n').map((option) => option.trim()).filter(Boolean))}
                  placeholder={'Option 1\nOption 2\nOption 3'}
                  rows="4"
                  value={(field.options ?? []).join('\n')}
                />
              </label>
            )}
            {['integer', 'decimal', 'number', 'rating', 'indicator_value'].includes(field.type) && (
              <div className="ngo-form-rules-panel">
                <div className="ngo-form-rules-heading">
                  <strong>Response rules</strong>
                  <span>Optional</span>
                </div>
                <div className="ngo-form-rule-grid">
                  <label>Minimum value
                    <input
                      onChange={(event) => onFieldChange(index, 'validation', {
                        ...field.validation,
                        min: event.target.value === '' ? undefined : Number(event.target.value),
                      })}
                      step={['integer', 'rating'].includes(field.type) ? '1' : 'any'}
                      type="number"
                      value={field.validation?.min ?? ''}
                    />
                  </label>
                  <label>Maximum value
                    <input
                      onChange={(event) => onFieldChange(index, 'validation', {
                        ...field.validation,
                        max: event.target.value === '' ? undefined : Number(event.target.value),
                      })}
                      step={['integer', 'rating'].includes(field.type) ? '1' : 'any'}
                      type="number"
                      value={field.validation?.max ?? ''}
                    />
                  </label>
                  <label>Unit <span className="ngo-form-optional">Optional</span>
                    <input maxLength="80" onChange={(event) => onFieldChange(index, 'unit', event.target.value)} placeholder="e.g. people" value={field.unit ?? ''} />
                  </label>
                </div>
              </div>
            )}
            {['short_text', 'long_text'].includes(field.type) && (
              <div className="ngo-form-rules-panel">
                <div className="ngo-form-rules-heading">
                  <strong>Response rules</strong>
                  <span>Optional</span>
                </div>
                <div className="ngo-form-rule-grid">
                  <label>Minimum characters
                    <input max="5000" min="0" onChange={(event) => onFieldChange(index, 'validation', {
                      ...field.validation,
                      minLength: event.target.value === '' ? undefined : Number(event.target.value),
                    })} type="number" value={field.validation?.minLength ?? ''} />
                  </label>
                  <label>Maximum characters
                    <input max="5000" min="0" onChange={(event) => onFieldChange(index, 'validation', {
                      ...field.validation,
                      maxLength: event.target.value === '' ? undefined : Number(event.target.value),
                    })} type="number" value={field.validation?.maxLength ?? ''} />
                  </label>
                  <label className="ngo-form-rule-message">Validation message <span className="ngo-form-optional">Optional</span>
                    <input maxLength="250" onChange={(event) => onFieldChange(index, 'validation', {
                      ...field.validation,
                      message: event.target.value || undefined,
                    })} placeholder="Shown when the answer does not meet the rule." value={field.validation?.message ?? ''} />
                  </label>
                </div>
              </div>
            )}
            {['integer', 'decimal', 'number', 'rating', 'indicator_value'].includes(field.type) && (
              <label>Validation message <span className="ngo-form-optional">Optional</span>
                <input maxLength="250" onChange={(event) => onFieldChange(index, 'validation', {
                  ...field.validation,
                  message: event.target.value || undefined,
                })} placeholder="Shown when the answer is outside the allowed range." value={field.validation?.message ?? ''} />
              </label>
            )}
            <footer className="ngo-form-question-footer">
              <label>Sensitivity
                <select onChange={(event) => onFieldChange(index, 'sensitivity', event.target.value)} value={field.sensitivity ?? 'standard'}>
                  <option value="standard">Standard</option>
                  <option value="personal">Personal</option>
                  <option value="restricted">Restricted</option>
                  <option value="safeguarding">Safeguarding</option>
                </select>
              </label>
              <label className="ngo-form-required-toggle">
                <input checked={field.required} onChange={(event) => onFieldChange(index, 'required', event.target.checked)} type="checkbox" />
                <span>Required question</span>
              </label>
            </footer>
          </article>
        ))}
      </div>
      <button className="ngo-form-add-question" disabled={fields.length >= 100} onClick={addField} type="button">
        <span aria-hidden="true">＋</span> Add question
      </button>
    </fieldset>
  )
}

function nextQuestionKey(fields) {
  let number = fields.length + 1
  while (fields.some((field) => field.key === `question_${number}`)) number += 1
  return `question_${number}`
}

function FormPreview({ title, details }) {
  const [answers, setAnswers] = useState({})
  const fields = details.fields ?? []
  const sections = details.sections ?? []
  const unsectionedFields = fields.filter((field) => !field.sectionId)
  return (
    <section className="ngo-module-card ngo-form-preview">
      <header className="ngo-form-preview-header">
        <div>
          <span className="ngo-form-kicker">LIVE PREVIEW</span>
          <h2>{title}</h2>
        </div>
        <span className="ngo-form-preview-device">Web &amp; mobile</span>
      </header>
      <div className="ngo-form-preview-canvas">
        {(details.description || details.purpose) && (
          <div className="ngo-form-preview-intro">
            {details.purpose && <p>{details.purpose}</p>}
            {details.description && <p>{details.description}</p>}
          </div>
        )}
        {unsectionedFields.map((field) => (
          <SubmissionField
            field={field}
            key={field.key}
            onChange={(key, value) => setAnswers((current) => ({ ...current, [key]: value }))}
            value={answers[field.key]}
          />
        ))}
        {sections.map((section) => (
          <fieldset className="ngo-module-fieldset ngo-form-preview-section" key={section.id}>
            <legend>{section.title || section.id}</legend>
            {section.instructions && <p className="ngo-module-muted">{section.instructions}</p>}
            {fields.filter((field) => field.sectionId === section.id).map((field) => (
              <SubmissionField
                field={field}
                key={field.key}
                onChange={(key, value) => setAnswers((current) => ({ ...current, [key]: value }))}
                value={answers[field.key]}
              />
            ))}
          </fieldset>
        ))}
        <div className="ngo-form-preview-submit">Submit response</div>
      </div>
    </section>
  )
}

function FormAssignmentForm({ form, path, projects, saving, onCancel, onSave }) {
  const [versions, setVersions] = useState([])
  const [formVersionId, setFormVersionId] = useState('')
  const [projectId, setProjectId] = useState(form.details.projectId ?? '')
  const [roles, setRoles] = useState(['field_officer'])
  const [availableFrom, setAvailableFrom] = useState('')
  const [availableUntil, setAvailableUntil] = useState('')
  const [offlineAllowed, setOfflineAllowed] = useState(false)
  const [allowLateSubmissions, setAllowLateSubmissions] = useState(false)
  const [reviewRequired, setReviewRequired] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    requestJson(`${path}/forms/${encodeURIComponent(form.id)}/versions`)
      .then((result) => {
        if (!active) return
        const published = result.versions.filter((version) => version.status === 'published')
        setVersions(published)
        setFormVersionId(published[0]?.id ?? '')
      })
      .catch((loadError) => {
        if (active) setError(loadError.message)
      })
    return () => {
      active = false
    }
  }, [form.id, path])

  const activeVersion = versions.find((version) => version.id === formVersionId)
  const hasSensitiveFields = (activeVersion?.schema.details?.fields ?? []).some(
    (field) => field.sensitivity !== 'standard',
  )

  function toggleRole(role) {
    setRoles((current) =>
      current.includes(role)
        ? current.filter((value) => value !== role)
        : [...current, role],
    )
  }

  function submit(event) {
    event.preventDefault()
    setError('')
    if (!formVersionId || !projectId || !roles.length) {
      setError('Choose a published version, project, and at least one collection role.')
      return
    }
    if (offlineAllowed && hasSensitiveFields) {
      setError('Forms with personal or restricted fields cannot be cached offline.')
      return
    }
    onSave({
      formVersionId,
      projectId,
      roles,
      availableFrom: availableFrom ? new Date(availableFrom).toISOString() : null,
      availableUntil: availableUntil ? new Date(availableUntil).toISOString() : null,
      offlineAllowed,
      allowLateSubmissions,
      reviewRequired,
    })
  }

  return (
    <form className="ngo-module-card ngo-module-form" onSubmit={submit}>
      <h2>Assign {form.title}</h2>
      {error && <p className="ngo-inline-error" role="alert">{error}</p>}
      <label>Published form version
        <select onChange={(event) => setFormVersionId(event.target.value)} required value={formVersionId}>
          <option value="">Choose a published version</option>
          {versions.map((version) => (
            <option key={version.id} value={version.id}>
              Version {version.versionNumber}{version.changeSummary ? ` · ${version.changeSummary}` : ''}
            </option>
          ))}
        </select>
      </label>
      <label>Project
        <select onChange={(event) => setProjectId(event.target.value)} required value={projectId}>
          <option value="">Choose a project</option>
          {projects.filter((project) => project.status === 'active').map((project) => (
            <option key={project.id} value={project.id}>{project.title}</option>
          ))}
        </select>
      </label>
      <fieldset className="ngo-form-questions">
        <legend>Who can collect this form?</legend>
        {[
          ['field_officer', 'Field officer'],
          ['project_manager', 'Project manager'],
          ['meal_admin', 'MEAL administrator'],
          ['reviewer', 'Submission reviewer'],
        ].map(([value, label]) => (
          <label className="ngo-module-checkbox" key={value}>
            <input checked={roles.includes(value)} onChange={() => toggleRole(value)} type="checkbox" />
            {label}
          </label>
        ))}
      </fieldset>
      <label>Available from (optional)<input onChange={(event) => setAvailableFrom(event.target.value)} type="datetime-local" value={availableFrom} /></label>
      <label>Available until (optional)<input onChange={(event) => setAvailableUntil(event.target.value)} type="datetime-local" value={availableUntil} /></label>
      <label className="ngo-module-checkbox">
        <input checked={offlineAllowed} disabled={hasSensitiveFields} onChange={(event) => setOfflineAllowed(event.target.checked)} type="checkbox" />
        Allow encrypted offline collection (standard-sensitivity fields only)
      </label>
      <label className="ngo-module-checkbox">
        <input checked={allowLateSubmissions} onChange={(event) => setAllowLateSubmissions(event.target.checked)} type="checkbox" />
        Accept late sync after the availability window
      </label>
      <label className="ngo-module-checkbox">
        <input checked={reviewRequired} onChange={(event) => setReviewRequired(event.target.checked)} type="checkbox" />
        Require reviewer decision
      </label>
      <div className="ngo-module-toolbar">
        <button className="ngo-module-primary" disabled={saving || !versions.length} type="submit">{saving ? 'Assigning…' : 'Save assignment'}</button>
        <button className="ngo-module-secondary" onClick={onCancel} type="button">Cancel</button>
      </div>
    </form>
  )
}

function SubmissionCapture({ forms, saving, onCancel, onSave }) {
  const [assignmentId, setAssignmentId] = useState(forms[0]?.assignmentId ?? '')
  const [answers, setAnswers] = useState({})
  const [reportingPeriod, setReportingPeriod] = useState('')
  const [clientSubmissionId, setClientSubmissionId] = useState(() => globalThis.crypto.randomUUID())
  const activeAssignmentId = assignmentId || forms[0]?.assignmentId || ''
  const form = forms.find((item) => item.assignmentId === activeAssignmentId)

  function setAnswer(key, value) {
    setAnswers((current) => ({ ...current, [key]: value }))
  }

  function submit(event) {
    event.preventDefault()
    onSave({
      assignmentId,
      formId: form.formId,
      clientSubmissionId,
      reportingPeriod,
      answers,
    }).then((record) => {
      if (record) setClientSubmissionId(globalThis.crypto.randomUUID())
    })
  }

  if (!forms.length) {
    return (
      <div className="ngo-module-card ngo-module-empty">
        <strong>No published forms</strong>
        <span>Ask the workspace owner to publish a form before submitting data.</span>
        <button className="ngo-module-secondary" onClick={onCancel} type="button">Close</button>
      </div>
    )
  }
  return (
    <form className="ngo-module-card ngo-module-form" onSubmit={submit}>
      <h2>New submission</h2>
      <label>Assigned form
        <select onChange={(event) => { setAssignmentId(event.target.value); setAnswers({}) }} required value={activeAssignmentId}>
          {forms.map((item) => <option key={item.assignmentId} value={item.assignmentId}>{item.title} — {item.projectTitle}</option>)}
        </select>
      </label>
      <label>Reporting period<input maxLength="40" onChange={(event) => setReportingPeriod(event.target.value)} placeholder="e.g. 2025-Q1" value={reportingPeriod} /></label>
      {form?.details.fields?.map((field) => (
        <SubmissionField field={field} key={field.key} onChange={setAnswer} value={answers[field.key]} />
      ))}
      <div className="ngo-module-toolbar">
        <button className="ngo-module-primary" disabled={saving || !form} type="submit">{saving ? 'Submitting…' : 'Submit response'}</button>
        <button className="ngo-module-secondary" onClick={onCancel} type="button">Cancel</button>
      </div>
    </form>
  )
}

function SubmissionField({ field, value, onChange }) {
  if (field.type === 'multiple_select') {
    return (
      <fieldset className="ngo-module-fieldset">
        <legend>{field.label}{field.required ? ' *' : ''}</legend>
        {field.options.map((option) => (
          <label key={option}>
            <input
              checked={(value ?? []).includes(option)}
              onChange={(event) => onChange(
                field.key,
                event.target.checked
                  ? [...(value ?? []), option]
                  : (value ?? []).filter((item) => item !== option),
              )}
              type="checkbox"
            />
            {option}
          </label>
        ))}
      </fieldset>
    )
  }
  if (field.type === 'long_text') {
    return <label>{field.label}<textarea onChange={(event) => onChange(field.key, event.target.value)} required={field.required} rows="4" value={value ?? ''} /></label>
  }
  if (['single_select', 'select_list'].includes(field.type)) {
    return (
      <label>{field.label}
        <select onChange={(event) => onChange(field.key, event.target.value)} required={field.required} value={value ?? ''}>
          <option value="">Choose…</option>
          {field.options.map((option) => <option key={option} value={option}>{option}</option>)}
        </select>
      </label>
    )
  }
  if (field.type === 'yes_no') {
    return (
      <label>{field.label}
        <select onChange={(event) => onChange(field.key, event.target.value === '' ? '' : event.target.value === 'true')} required={field.required} value={value === undefined ? '' : String(value)}>
          <option value="">Choose…</option><option value="true">Yes</option><option value="false">No</option>
        </select>
      </label>
    )
  }
  return (
    <label>{field.label}
      <input
        max={field.validation?.max}
        maxLength={field.validation?.maxLength}
        min={field.validation?.min}
        minLength={field.validation?.minLength}
        onChange={(event) => onChange(
          field.key,
          ['number', 'integer', 'decimal', 'rating', 'indicator_value'].includes(field.type) &&
            event.target.value !== ''
            ? Number(event.target.value)
            : event.target.value,
        )}
        required={field.required}
        type={
          field.type === 'date'
            ? 'date'
            : ['number', 'integer', 'decimal', 'rating', 'indicator_value'].includes(field.type)
              ? 'number'
              : 'text'
        }
        value={value ?? ''}
      />
    </label>
  )
}

function SubmissionCorrection({ record, saving, onCancel, onSave }) {
  const [answers, setAnswers] = useState({ ...record.details.answers })
  return (
    <form className="ngo-module-card ngo-module-form" onSubmit={(event) => {
      event.preventDefault()
      onSave({ answers })
    }}>
      <h2>Correct returned submission</h2>
      <p className="ngo-module-muted">
        {record.details.formTitle} · Reviewer note: {record.details.qualityNote || 'No note supplied'}
      </p>
      {record.details.fieldSnapshot.map((field) => (
        <SubmissionField
          field={field}
          key={field.key}
          onChange={(key, value) => setAnswers((current) => ({ ...current, [key]: value }))}
          value={answers[field.key]}
        />
      ))}
      <div className="ngo-module-toolbar">
        <button className="ngo-module-primary" disabled={saving} type="submit">{saving ? 'Submitting…' : 'Return corrected submission'}</button>
        <button className="ngo-module-secondary" onClick={onCancel} type="button">Cancel</button>
      </div>
    </form>
  )
}

function SubmissionReview({ record, saving, onCancel, onSave }) {
  const [status, setStatus] = useState(record.details.qualityStatus ?? record.status)
  const [qualityNote, setQualityNote] = useState(record.details.qualityNote ?? '')
  return (
    <form className="ngo-module-card ngo-module-form" onSubmit={(event) => {
      event.preventDefault()
      onSave({ status, qualityNote })
    }}>
      <h2>Review submission</h2>
      <p className="ngo-module-muted">{record.details.formTitle} · {Object.keys(record.details.answers ?? {}).length} response(s)</p>
      <dl className="ngo-submission-answers">
        {record.details.fieldSnapshot.map((field) => (
          <div key={field.key}>
            <dt>{field.label}</dt>
            <dd>{String(record.details.answers[field.key] ?? '—')}</dd>
          </div>
        ))}
      </dl>
      <label>Data quality status
        <select onChange={(event) => setStatus(event.target.value)} value={status}>
          <option value="accepted">Accepted</option>
          <option value="submitted">Submitted</option>
          <option value="in_review">In review</option>
          <option value="approved">Approved</option>
          <option value="returned">Return for correction</option>
          <option value="rejected">Rejected</option>
          <option value="flagged">Flagged</option>
        </select>
      </label>
      <label>Quality note<textarea maxLength="2000" onChange={(event) => setQualityNote(event.target.value)} rows="3" value={qualityNote} /></label>
      <div className="ngo-module-toolbar">
        <button className="ngo-module-primary" disabled={saving} type="submit">{saving ? 'Saving…' : 'Save review'}</button>
        <button className="ngo-module-secondary" onClick={onCancel} type="button">Cancel</button>
      </div>
    </form>
  )
}

function RecordList({
  resourceType,
  records,
  canManage,
  onEdit,
  onReview,
  onCorrection,
  onFormAction,
  onAssignForm,
}) {
  if (!records.length) {
    return <div className="ngo-module-card ngo-module-empty"><strong>No {resourceLabel(resourceType)} records yet</strong><span>Create the first record to get started.</span></div>
  }
  return (
    <div className="ngo-module-record-list">
      {records.map((record) => (
        <article className="ngo-module-record" key={record.id}>
          <div className="ngo-module-record-main">
            <div>
              <h2>{record.title}</h2>
              <span className={`ngo-module-status is-${record.status}`}>{labelize(record.status)}</span>
            </div>
            <p>{recordSummary(resourceType, record.details)}</p>
            <small>Updated {new Date(record.updatedAt).toLocaleString()}</small>
          </div>
          {(canManage || (resourceType === 'submissions' && record.status === 'returned' && record.canCorrect)) && (
            <div className="ngo-module-record-actions">
              {resourceType === 'forms' ? (
                <>
                  {record.status === 'draft' && (
                    <>
                      <button className="ngo-module-secondary" onClick={() => onEdit(record)} type="button">Edit draft</button>
                      <button className="ngo-module-secondary" disabled={record.details.fields?.length === 0} onClick={() => onFormAction(record, 'publish')} type="button">Publish</button>
                    </>
                  )}
                  {record.status === 'published' && (
                    <button className="ngo-module-secondary" onClick={() => onFormAction(record, 'versions')} type="button">New version</button>
                  )}
                  {record.status !== 'archived' && (
                    <>
                      <button className="ngo-module-secondary" onClick={() => onAssignForm(record)} type="button">Assign</button>
                      <button className="ngo-module-secondary" onClick={() => onFormAction(record, 'archive')} type="button">Archive</button>
                    </>
                  )}
                </>
              ) : resourceType === 'submissions' ? (
                record.status === 'returned' && record.canCorrect
                  ? <button className="ngo-module-secondary" onClick={() => onCorrection(record)} type="button">Correct</button>
                  : canManage
                    ? <button className="ngo-module-secondary" onClick={() => onReview(record)} type="button">Review</button>
                    : null
              ) : (
                <button className="ngo-module-secondary" onClick={() => onEdit(record)} type="button">Edit</button>
              )}
            </div>
          )}
        </article>
      ))}
    </div>
  )
}

function recordSummary(resourceType, details) {
  switch (resourceType) {
    case 'projects':
      return [details.location, details.sector, details.lead].filter(Boolean).join(' · ') || details.description || 'No project details added.'
    case 'forms':
      return `${details.fields?.length ?? 0} question(s) · ${details.description || 'No description'}`
    case 'submissions':
      return `${details.formTitle} · ${Object.keys(details.answers ?? {}).length} answer(s)${details.qualityNote ? ` · ${details.qualityNote}` : ''}`
    case 'indicators':
      return `${details.currentValue ?? 'Not measured'} / ${details.target ?? 'No target'} ${details.unit ?? ''}`.trim()
    case 'feedback':
      return `${labelize(details.category)} · ${details.confidential ? 'Confidential' : 'Standard'}`
    case 'learning_reviews':
      return [details.reviewedOn, details.summary].filter(Boolean).join(' · ') || 'No review summary added.'
    case 'actions':
      return [details.assignee, details.dueDate, labelize(details.priority)].filter(Boolean).join(' · ')
    case 'people':
      return [details.email, details.team, details.role].filter(Boolean).join(' · ')
    case 'partners':
      return [details.partnerType, details.contactName, details.email].filter(Boolean).join(' · ')
    default:
      return ''
  }
}

export default OrganizationWorkspaceModules
