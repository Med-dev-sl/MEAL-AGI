import { useCallback, useEffect, useMemo, useState } from 'react'
import './OrganizationReports.css'

function basePath(organizationId) {
  return `/api/v1/organization/workspaces/${encodeURIComponent(organizationId)}/reports`
}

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
    throw new Error('The reporting service returned an unreadable response.')
  }
  if (!response.ok) throw new Error(result.error ?? 'Could not complete the report request.')
  return result
}

async function csrfToken() {
  const result = await requestJson('/api/auth/csrf')
  if (!result.csrfToken) throw new Error('Could not start a secure report update.')
  return result.csrfToken
}

function formatDate(value) {
  if (!value) return '—'
  return new Date(`${dateOnly(value)}T00:00:00`).toLocaleDateString()
}

function dateOnly(value) {
  return value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value).slice(0, 10)
}

function labelize(value) {
  return String(value ?? '').replaceAll('_', ' ')
}

function monthStart() {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10)
}

function OrganizationReports({ workspace, canManage }) {
  const path = basePath(workspace.id)
  const [templates, setTemplates] = useState([])
  const [projects, setProjects] = useState([])
  const [reports, setReports] = useState([])
  const [summary, setSummary] = useState({})
  const [selected, setSelected] = useState(null)
  const [sources, setSources] = useState([])
  const [selectedSourceIds, setSelectedSourceIds] = useState([])
  const [editorSources, setEditorSources] = useState([])
  const [editorEvidenceIds, setEditorEvidenceIds] = useState([])
  const [templateId, setTemplateId] = useState('')
  const [projectId, setProjectId] = useState('')
  const [title, setTitle] = useState('')
  const [periodStart, setPeriodStart] = useState(monthStart)
  const [periodEnd, setPeriodEnd] = useState(() => new Date().toISOString().slice(0, 10))
  const [filter, setFilter] = useState({ query: '', status: '' })
  const [loading, setLoading] = useState(true)
  const [loadingSources, setLoadingSources] = useState(false)
  const [saving, setSaving] = useState(false)
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState(false)
  const [comments, setComments] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const selectedTemplate = templates.find((item) => item.id === templateId)
  const filteredReports = useMemo(() => reports.filter((report) => {
    const matchesText = !filter.query ||
      `${report.title} ${report.projectTitle} ${report.authorEmail}`
        .toLowerCase()
        .includes(filter.query.toLowerCase())
    return matchesText && (!filter.status || report.status === filter.status)
  }), [filter, reports])

  const loadLibrary = useCallback(async () => {
    const [templateResult, projectResult, reportResult, summaryResult] =
      await Promise.all([
        requestJson(`${path}/templates`),
        requestJson(
          `/api/v1/organization/workspaces/${encodeURIComponent(workspace.id)}/records/projects`,
        ),
        requestJson(path),
        requestJson(`${path}/summary`),
      ])
    setTemplates(templateResult.templates)
    setProjects(projectResult.records.filter((project) => project.status !== 'archived'))
    setReports(reportResult.reports)
    setSummary(summaryResult.counts)
    setTemplateId((current) =>
      templateResult.templates.some((item) => item.id === current)
        ? current
        : templateResult.templates[0]?.id ?? '',
    )
    setProjectId((current) =>
      projectResult.records.some((project) => project.id === current)
        ? current
        : projectResult.records.find((project) => project.status !== 'archived')?.id ?? '',
    )
  }, [path, workspace.id])

  useEffect(() => {
    let active = true
    async function load() {
      setLoading(true)
      setError('')
      try {
        await loadLibrary()
      } catch (loadError) {
        if (active) setError(loadError.message)
      } finally {
        if (active) setLoading(false)
      }
    }
    load()
    return () => { active = false }
  }, [loadLibrary])

  useEffect(() => {
    if (!creating || !projectId || !templateId) return undefined
    let active = true
    async function loadSources() {
      setLoadingSources(true)
      setError('')
      try {
        const result = await requestJson(
          `${path}/evidence?projectId=${encodeURIComponent(projectId)}&templateId=${encodeURIComponent(templateId)}&periodStart=${encodeURIComponent(periodStart)}&periodEnd=${encodeURIComponent(periodEnd)}`,
        )
        if (active) {
          setSources(result.sources)
          setSelectedSourceIds((current) =>
            current.filter((id) => result.sources.some((source) => source.id === id)),
          )
        }
      } catch (loadError) {
        if (active) setError(loadError.message)
      } finally {
        if (active) setLoadingSources(false)
      }
    }
    loadSources()
    return () => { active = false }
  }, [creating, path, periodEnd, periodStart, projectId, templateId])

  async function openReport(reportId) {
    setLoading(true)
    setError('')
    setNotice('')
    try {
      const result = await requestJson(`${path}/${encodeURIComponent(reportId)}`)
      const evidenceResult = await requestJson(
        `${path}/evidence?projectId=${encodeURIComponent(result.report.projectId)}&templateId=${encodeURIComponent(result.report.templateId)}&periodStart=${encodeURIComponent(dateOnly(result.report.periodStart))}&periodEnd=${encodeURIComponent(dateOnly(result.report.periodEnd))}`,
      )
      setSelected(result)
      setEditorSources(evidenceResult.sources)
      setEditorEvidenceIds(result.report.evidenceSnapshot.map((source) => source.id))
      setEditing(result.report.canEdit && ['draft', 'returned'].includes(result.report.status))
      setComments('')
    } catch (loadError) {
      setError(loadError.message)
    } finally {
      setLoading(false)
    }
  }

  async function startCreate() {
    setError('')
    setNotice('')
    setSelected(null)
    setSources([])
    setSelectedSourceIds([])
    setTitle('')
    setPeriodStart(monthStart())
    setPeriodEnd(new Date().toISOString().slice(0, 10))
    setCreating(true)
  }

  function cancelCreate() {
    setCreating(false)
    setError('')
  }

  async function createReport(event) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      const token = await csrfToken()
      const result = await requestJson(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({
          projectId,
          templateId,
          title,
          periodStart,
          periodEnd,
          evidenceIds: selectedSourceIds,
        }),
      })
      setCreating(false)
      await openReport(result.reportId)
      await loadLibrary()
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setSaving(false)
    }
  }

  async function saveDraft(event) {
    event.preventDefault()
    if (!selected) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const token = await csrfToken()
      await requestJson(`${path}/${encodeURIComponent(selected.report.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({
          title: selected.report.title,
          content: selected.report.content,
          evidenceIds: editorEvidenceIds,
          periodStart: dateOnly(selected.report.periodStart),
          periodEnd: dateOnly(selected.report.periodEnd),
        }),
      })
      await openReport(selected.report.id)
      await loadLibrary()
      setNotice('Draft saved.')
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setSaving(false)
    }
  }

  async function submitForReview() {
    if (!selected) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const token = await csrfToken()
      await requestJson(`${path}/${encodeURIComponent(selected.report.id)}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: '{}',
      })
      await openReport(selected.report.id)
      await loadLibrary()
      setNotice('Report submitted for review.')
    } catch (submitError) {
      setError(submitError.message)
    } finally {
      setSaving(false)
    }
  }

  async function reviewReport(decision) {
    if (!selected) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const token = await csrfToken()
      await requestJson(`${path}/${encodeURIComponent(selected.report.id)}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({ decision, comments }),
      })
      await openReport(selected.report.id)
      await loadLibrary()
      setNotice(decision === 'approved' ? 'Report approved.' : 'Report returned to its author.')
    } catch (reviewError) {
      setError(reviewError.message)
    } finally {
      setSaving(false)
    }
  }

  function updateSection(sectionId, value) {
    setSelected((current) => ({
      ...current,
      report: {
        ...current.report,
        content: {
          ...current.report.content,
          sections: {
            ...current.report.content.sections,
            [sectionId]: value,
          },
        },
      },
    }))
  }

  if (loading && !selected && !creating) {
    return <section className="ngo-module-page"><p role="status">Loading reports…</p></section>
  }

  const report = selected?.report
  const sourceTypeLabels = {
    indicators: 'Indicators',
    submissions: 'Reviewed submissions',
    learning_reviews: 'Completed learning reviews',
    actions: 'Completed actions',
  }

  return (
    <section aria-labelledby="ngo-reports-title" className="ngo-module-page ngo-reports">
      <header className="ngo-module-header">
        <div>
          <p className="ngo-eyebrow">REPORTING &amp; EVIDENCE</p>
          <h1 id="ngo-reports-title">Reports</h1>
          <p>Turn project evidence into traceable drafts for review and approval.</p>
        </div>
        {!selected && !creating && canManage && (
          <button className="ngo-module-primary" onClick={startCreate} type="button">
            Create report
          </button>
        )}
      </header>
      {error && <p className="ngo-inline-error" role="alert">{error}</p>}
      {notice && <p className="ngo-module-notice" role="status">{notice}</p>}

      {creating ? (
        <form className="ngo-module-card ngo-report-create" onSubmit={createReport}>
          <div className="ngo-report-create-heading">
            <div>
              <p className="ngo-eyebrow">NEW REPORT</p>
              <h2>Choose a project, template, and period</h2>
            </div>
            <button className="ngo-module-secondary" onClick={cancelCreate} type="button">
              Back to library
            </button>
          </div>
          <div className="ngo-report-form-grid">
            <label>
              Project
              <select onChange={(event) => { setProjectId(event.target.value); setSources([]); setSelectedSourceIds([]) }} required value={projectId}>
                <option value="">Choose a project</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>{project.title}</option>
                ))}
              </select>
            </label>
            <label>
              Template
              <select onChange={(event) => { setTemplateId(event.target.value); setSources([]); setSelectedSourceIds([]) }} required value={templateId}>
                {templates.map((template) => (
                  <option key={template.id} value={template.id}>{template.name}</option>
                ))}
              </select>
            </label>
            <label>
              Report title
              <input maxLength="160" onChange={(event) => setTitle(event.target.value)} required value={title} />
            </label>
            <label>
              Period start
              <input onChange={(event) => setPeriodStart(event.target.value)} required type="date" value={periodStart} />
            </label>
            <label>
              Period end
              <input onChange={(event) => setPeriodEnd(event.target.value)} required type="date" value={periodEnd} />
            </label>
          </div>
          {selectedTemplate && (
            <div className="ngo-report-template-preview">
              <h3>{selectedTemplate.name} sections</h3>
              <ol>
                {selectedTemplate.sections.map((section) => (
                  <li key={section.id}>
                    {section.title}{section.required ? ' · required' : ''}
                    {section.kind === 'evidence' ? ' · evidence section' : ''}
                  </li>
                ))}
              </ol>
              <p>Permitted evidence: {selectedTemplate.sourceTypes.map((type) => sourceTypeLabels[type] ?? type).join(', ')}.</p>
            </div>
          )}
          <div className="ngo-report-evidence">
            <div>
              <h3>Select project evidence</h3>
              <p>Only evidence from this project that meets reporting eligibility is shown. Restricted feedback and submission answers are excluded.</p>
            </div>
            {loadingSources ? (
              <p role="status">Loading eligible evidence…</p>
            ) : sources.length ? (
              <div className="ngo-report-source-list">
                {sources.map((source) => (
                  <label className="ngo-report-source" key={source.id}>
                    <input
                      checked={selectedSourceIds.includes(source.id)}
                      onChange={(event) => setSelectedSourceIds((current) =>
                        event.target.checked
                          ? [...current, source.id]
                          : current.filter((id) => id !== source.id),
                      )}
                      type="checkbox"
                    />
                    <span>
                      <strong>{source.title}</strong>
                      <small>{sourceTypeLabels[source.type] ?? labelize(source.type)} · {labelize(source.status)} · updated {formatDate(source.sourceUpdatedAt)}</small>
                    </span>
                  </label>
                ))}
              </div>
            ) : (
              <p className="ngo-module-empty"><strong>No eligible evidence found</strong><span>You can save a draft now, then add eligible evidence before submitting it for review.</span></p>
            )}
          </div>
          <div className="ngo-module-toolbar">
            <button className="ngo-module-primary" disabled={saving || !projects.length} type="submit">
              {saving ? 'Creating…' : 'Create draft'}
            </button>
            <button className="ngo-module-secondary" onClick={cancelCreate} type="button">Cancel</button>
          </div>
        </form>
      ) : selected ? (
        <ReportEditor
          editing={editing}
          onBack={() => { setSelected(null); setEditing(false); setError(''); setNotice('') }}
          editorEvidenceIds={editorEvidenceIds}
          editorSources={editorSources}
          onEdit={() => setEditing(true)}
          onEvidenceChange={setEditorEvidenceIds}
          onReview={reviewReport}
          onSave={saveDraft}
          onSectionChange={updateSection}
          onSubmit={submitForReview}
          report={report}
          saving={saving}
          comments={comments}
          setComments={setComments}
          sections={selected.sections}
        />
      ) : (
        <>
          <div className="ngo-report-summary">
            {[
              ['Drafts', summary.draft ?? 0],
              ['Awaiting review', summary.in_review ?? 0],
              ['Approved', summary.approved ?? 0],
              ['Returned', summary.returned ?? 0],
            ].map(([label, count]) => (
              <article className="ngo-module-card" key={label}>
                <span>{label}</span><strong>{count}</strong>
              </article>
            ))}
          </div>
          <section aria-label="Report library" className="ngo-module-card ngo-report-library">
            <div className="ngo-report-library-toolbar">
              <label>
                Search reports
                <input onChange={(event) => setFilter((current) => ({ ...current, query: event.target.value }))} placeholder="Title, project, or author" value={filter.query} />
              </label>
              <label>
                Status
                <select onChange={(event) => setFilter((current) => ({ ...current, status: event.target.value }))} value={filter.status}>
                  <option value="">All statuses</option>
                  {['draft', 'in_review', 'approved', 'returned'].map((status) => (
                    <option key={status} value={status}>{labelize(status)}</option>
                  ))}
                </select>
              </label>
            </div>
            {filteredReports.length ? (
              <div className="ngo-report-table-wrap">
                <table className="ngo-report-table">
                  <thead><tr><th>Report</th><th>Type</th><th>Project</th><th>Period</th><th>Status</th><th>Owner</th><th>Version</th></tr></thead>
                  <tbody>
                    {filteredReports.map((item) => (
                      <tr key={item.id}>
                        <td><button className="ngo-report-link" onClick={() => openReport(item.id)} type="button">{item.title}</button><small>Updated {formatDate(item.updatedAt)}</small></td>
                        <td>{labelize(item.reportType)}</td>
                        <td>{item.projectTitle}</td>
                        <td>{formatDate(item.periodStart)} – {formatDate(item.periodEnd)}</td>
                        <td><span className={`ngo-module-status is-${item.status}`}>{labelize(item.status)}</span></td>
                        <td>{item.authorEmail}</td>
                        <td>v{item.currentVersion}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="ngo-module-empty">
                <strong>{reports.length ? 'No reports match these filters' : 'No reports yet'}</strong>
                <span>{reports.length ? 'Change or clear the search and status filters.' : 'Create a report draft from a project and one of the starter templates.'}</span>
                {!reports.length && canManage && <button className="ngo-module-primary" onClick={startCreate} type="button">Create first report</button>}
              </div>
            )}
          </section>
        </>
      )}
    </section>
  )
}

function ReportEditor({
  editing,
  onBack,
  onEdit,
  editorEvidenceIds,
  editorSources,
  onEvidenceChange,
  onReview,
  onSave,
  onSectionChange,
  onSubmit,
  report,
  saving,
  comments,
  setComments,
  sections,
}) {
  const canEdit = report.canEdit && editing
  const canReview = report.canReview
  const evidenceSnapshot = canEdit
    ? editorSources.filter((source) => editorEvidenceIds.includes(source.id))
    : report.evidenceSnapshot
  return (
    <div className="ngo-report-editor">
      <div className="ngo-report-editor-toolbar">
        <button className="ngo-module-secondary" onClick={onBack} type="button">Back to library</button>
        <span className={`ngo-module-status is-${report.status}`}>{labelize(report.status)} · v{report.currentVersion}</span>
        {report.status === 'approved' && report.canStartNewVersion && !editing && (
          <button className="ngo-module-primary" onClick={onEdit} type="button">Create new draft version</button>
        )}
        {report.canEdit && ['draft', 'returned'].includes(report.status) && !editing && (
          <button className="ngo-module-primary" onClick={onEdit} type="button">Edit draft</button>
        )}
        {report.status === 'approved' && (
          <a className="ngo-module-secondary" href={`${basePath(report.organizationId)}/${encodeURIComponent(report.id)}/download`}>Download approved CSV</a>
        )}
      </div>
      <header className="ngo-module-card ngo-report-editor-heading">
        <div>
          <p className="ngo-eyebrow">{labelize(report.reportType)} · {report.projectTitle}</p>
          <h2>{report.title}</h2>
          <p>{formatDate(report.periodStart)} – {formatDate(report.periodEnd)} · authored by {report.authorName ?? report.authorEmail}</p>
        </div>
        <div className="ngo-report-version-mark">v{report.currentVersion}</div>
      </header>
      <div className="ngo-report-quality-note">
        Evidence is a saved snapshot from this project, with source update timestamps. Missing values remain missing; observations are not interpretations. Feedback themes and direct submission answers are excluded.
      </div>
      <form className="ngo-report-sections" onSubmit={onSave}>
        {canEdit && (
          <section className="ngo-module-card ngo-report-editor-evidence">
            <div>
              <h3>Included evidence</h3>
              <p>Changes are captured as a source snapshot when the draft is saved. Sources are limited to this project and reporting period.</p>
            </div>
            {editorSources.length ? (
              <div className="ngo-report-source-list">
                {editorSources.map((source) => (
                  <label className="ngo-report-source" key={source.id}>
                    <input
                      checked={editorEvidenceIds.includes(source.id)}
                      onChange={(event) => onEvidenceChange((current) =>
                        event.target.checked
                          ? [...current, source.id]
                          : current.filter((id) => id !== source.id),
                      )}
                      type="checkbox"
                    />
                    <span>
                      <strong>{source.title}</strong>
                      <small>{labelize(source.type)} · {labelize(source.status)} · source {source.id}</small>
                    </span>
                  </label>
                ))}
              </div>
            ) : <p className="ngo-module-empty"><strong>No eligible evidence is available</strong><span>Complete or review project records within this reporting period before submitting.</span></p>}
          </section>
        )}
        {sections.map((section) => {
          const evidence = evidenceSnapshot.filter(
            (source) =>
              section.kind === 'evidence' &&
              (section.sourceTypes ?? []).includes(source.type),
          )
          return (
            <section className="ngo-module-card ngo-report-section" key={section.id}>
              <div className="ngo-report-section-heading">
                <div><span>{section.required ? 'Required section' : 'Optional section'}</span><h3>{section.title}</h3></div>
                {section.kind === 'evidence' && <span className="ngo-report-evidence-count">{evidence.length} source{evidence.length === 1 ? '' : 's'}</span>}
              </div>
              {section.kind === 'evidence' ? (
                evidence.length ? (
                  <div className="ngo-report-evidence-snapshot">
                    {evidence.map((source) => (
                      <article key={source.id}>
                        <span className="ngo-module-status is-active">{labelize(source.type)}</span>
                        <strong>{source.title}</strong>
                        <small>{labelize(source.status)} · source updated {formatDate(source.sourceUpdatedAt)}</small>
                        <EvidenceDetails source={source} />
                      </article>
                    ))}
                  </div>
                ) : <p className="ngo-module-empty"><strong>No evidence selected</strong><span>{canEdit ? 'Select eligible evidence above before submitting this report.' : 'This report was saved without evidence for this section.'}</span></p>
              ) : (
                <label className="ngo-report-narrative">
                  <span>{section.title} narrative</span>
                  <textarea
                    disabled={!canEdit}
                    maxLength="8000"
                    onChange={(event) => onSectionChange(section.id, event.target.value)}
                    placeholder={`Write ${section.title.toLowerCase()}. Separate measured findings from interpretation and note limitations.`}
                    rows="5"
                    value={report.content.sections?.[section.id] ?? ''}
                  />
                </label>
              )}
            </section>
          )
        })}
        {canEdit && (
          <div className="ngo-module-toolbar">
            <button className="ngo-module-primary" disabled={saving} type="submit">{saving ? 'Saving…' : 'Save draft'}</button>
            {['draft', 'returned'].includes(report.status) && (
              <button className="ngo-module-secondary" disabled={saving} onClick={onSubmit} type="button">Submit for review</button>
            )}
          </div>
        )}
      </form>
      {canReview && (
        <section className="ngo-module-card ngo-report-review">
          <h3>Review this report</h3>
          <label>
            Reviewer comments {report.status === 'in_review' ? '(required when returning)' : ''}
            <textarea maxLength="4000" onChange={(event) => setComments(event.target.value)} rows="3" value={comments} />
          </label>
          <div className="ngo-module-toolbar">
            <button className="ngo-module-primary" disabled={saving} onClick={() => onReview('approved')} type="button">Approve version</button>
            <button className="ngo-module-secondary" disabled={saving || !comments.trim()} onClick={() => onReview('returned')} type="button">Return for changes</button>
          </div>
        </section>
      )}
      {report.reviews?.length > 0 && (
        <section className="ngo-module-card ngo-report-review-history">
          <h3>Review history</h3>
          <ol>
            {report.reviews.map((review, index) => (
              <li key={`${review.createdAt}-${index}`}>
                <strong>{labelize(review.decision)} · v{review.versionNumber}</strong>
                <span>{review.comments}</span>
                <small>{review.reviewerEmail} · {new Date(review.createdAt).toLocaleString()}</small>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  )
}

function EvidenceDetails({ source }) {
  const detailEntries = Object.entries(source.details ?? {}).filter(
    ([, value]) => value !== null && value !== '',
  )
  if (!detailEntries.length) return null
  return (
    <dl className="ngo-report-evidence-details">
      {detailEntries.map(([key, value]) => (
        <div key={key}>
          <dt>{labelize(key)}</dt>
          <dd>{typeof value === 'object' ? JSON.stringify(value) : String(value)}</dd>
        </div>
      ))}
    </dl>
  )
}

export default OrganizationReports
