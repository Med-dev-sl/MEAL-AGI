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

const sourceTypeLabels = {
  indicators: 'Indicators',
  submissions: 'Reviewed submissions',
  learning_reviews: 'Completed learning reviews',
  actions: 'Completed actions',
}

const reportTypeLabels = {
  monthly_learning: 'Monthly learning brief',
  project_progress: 'Project progress report',
  indicator_summary: 'Indicator summary',
}

const resourceTypeLabels = {
  projects: 'Projects',
  submissions: 'Submissions',
  indicators: 'Indicators',
  feedback: 'Feedback metadata',
  learning_reviews: 'Learning reviews',
  actions: 'Actions',
}

const exportFormatLabels = {
  pdf: 'PDF',
  docx: 'Editable document',
  csv: 'CSV',
  xlsx: 'XLSX',
}

function todayOnly() {
  return new Date().toISOString().slice(0, 10)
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
  const [exports, setExports] = useState([])
  const [exportPreview, setExportPreview] = useState(null)
  const [exportBusy, setExportBusy] = useState('')
  const [datasetForm, setDatasetForm] = useState({
    resourceType: 'indicators',
    projectId: '',
    periodStart: monthStart,
    periodEnd: todayOnly,
  })
  const [datasetPreview, setDatasetPreview] = useState(null)
  const [datasetFields, setDatasetFields] = useState([])
  const [aiPanel, setAiPanel] = useState(null)
  const [aiOutput, setAiOutput] = useState(null)
  const [aiConfirmed, setAiConfirmed] = useState(false)

  const selectedTemplate = templates.find((item) => item.id === templateId)
  const advancedExports = workspace.entitlements?.advanced_exports === true
  const filteredReports = useMemo(() => reports.filter((report) => {
    const matchesText = !filter.query ||
      `${report.title} ${report.projectTitle} ${report.authorEmail}`
        .toLowerCase()
        .includes(filter.query.toLowerCase())
    return matchesText && (!filter.status || report.status === filter.status)
  }), [filter, reports])

  const loadExports = useCallback(async () => {
    const exportResult = await requestJson(`${path}/exports`)
    setExports(exportResult.exports)
  }, [path])

  const loadLibrary = useCallback(async () => {
    const [templateResult, projectResult, reportResult, summaryResult, exportResult] =
      await Promise.all([
        requestJson(`${path}/templates`),
        requestJson(
          `/api/v1/organization/workspaces/${encodeURIComponent(workspace.id)}/records/projects`,
        ),
        requestJson(path),
        requestJson(`${path}/summary`),
        requestJson(`${path}/exports`).catch(() => ({ exports: [] })),
      ])
    setTemplates(templateResult.templates)
    setProjects(projectResult.records.filter((project) => project.status !== 'archived'))
    setReports(reportResult.reports)
    setSummary(summaryResult.counts)
    setExports(exportResult.exports)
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
    if (!exports.some((job) => ['queued', 'processing'].includes(job.status))) {
      return undefined
    }
    const timer = window.setInterval(() => {
      loadExports().catch(() => {})
    }, 1500)
    return () => window.clearInterval(timer)
  }, [exports, loadExports])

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

  async function previewReportExport(reportId) {
    setExportBusy('preview')
    setError('')
    setNotice('')
    try {
      const result = await requestJson(
        `${path}/export-preview?kind=report&reportId=${encodeURIComponent(reportId)}`,
      )
      setExportPreview(result.preview)
    } catch (previewError) {
      setError(previewError.message)
    } finally {
      setExportBusy('')
    }
  }

  async function startReportExport(reportId, format) {
    setExportBusy(format)
    setError('')
    setNotice('')
    try {
      const token = await csrfToken()
      await requestJson(`${path}/${encodeURIComponent(reportId)}/exports`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({ format }),
      })
      await loadExports()
      setNotice(`${exportFormatLabels[format]} export queued. It will be ready in the export center shortly.`)
    } catch (exportError) {
      setError(exportError.message)
    } finally {
      setExportBusy('')
    }
  }

  function datasetPreviewQuery() {
    const params = new URLSearchParams({
      kind: 'dataset',
      resourceType: datasetForm.resourceType,
    })
    if (datasetForm.projectId) params.set('projectId', datasetForm.projectId)
    if (datasetForm.periodStart) params.set('periodStart', datasetForm.periodStart)
    if (datasetForm.periodEnd) params.set('periodEnd', datasetForm.periodEnd)
    if (datasetFields.length) params.set('fields', datasetFields.join(','))
    return params.toString()
  }

  async function previewDatasetExport() {
    setExportBusy('dataset-preview')
    setError('')
    setNotice('')
    try {
      const result = await requestJson(
        `${path}/export-preview?${datasetPreviewQuery()}`,
      )
      setDatasetPreview(result.preview)
      setDatasetFields(result.preview.fields.map((field) => field.key))
    } catch (previewError) {
      setError(previewError.message)
    } finally {
      setExportBusy('')
    }
  }

  function toggleDatasetField(key) {
    setDatasetFields((current) => {
      const next = current.includes(key)
        ? current.filter((item) => item !== key)
        : [...current, key]
      setDatasetPreview((preview) =>
        preview
          ? {
              ...preview,
              fields: preview.fields.filter((field) => next.includes(field.key)),
            }
          : preview,
      )
      return next
    })
  }

  async function startDatasetExport(format) {
    if (!datasetFields.length) {
      setError('Choose at least one field to export.')
      return
    }
    setExportBusy(`dataset-${format}`)
    setError('')
    setNotice('')
    try {
      const token = await csrfToken()
      await requestJson(`${path}/exports`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({
          resourceType: datasetForm.resourceType,
          format,
          projectId: datasetForm.projectId || undefined,
          periodStart: datasetForm.periodStart || undefined,
          periodEnd: datasetForm.periodEnd || undefined,
          fields: datasetFields,
        }),
      })
      await loadExports()
      setNotice(
        `${resourceTypeLabels[datasetForm.resourceType]} export queued as ${format.toUpperCase()}.`,
      )
    } catch (exportError) {
      setError(exportError.message)
    } finally {
      setExportBusy('')
    }
  }

  async function retryExport(exportId) {
    setExportBusy(`retry-${exportId}`)
    setError('')
    setNotice('')
    try {
      const token = await csrfToken()
      await requestJson(
        `${path}/exports/${encodeURIComponent(exportId)}/retry`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
          body: '{}',
        },
      )
      await loadExports()
      setNotice('Export retry queued.')
    } catch (retryError) {
      setError(retryError.message)
    } finally {
      setExportBusy('')
    }
  }

  async function copyTemplate() {
    if (!selectedTemplate) return
    setExportBusy('template-copy')
    setError('')
    setNotice('')
    try {
      const token = await csrfToken()
      const result = await requestJson(`${path}/templates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({
          sourceTemplateId: selectedTemplate.id,
          name: `${selectedTemplate.name} (custom)`,
        }),
      })
      setTemplates((current) => [...current, result.template])
      setTemplateId(result.template.id)
      setSources([])
      setSelectedSourceIds([])
      setNotice('Custom template copied. Edit its sections and save the template.')
    } catch (copyError) {
      setError(copyError.message)
    } finally {
      setExportBusy('')
    }
  }

  function templateSaved(updated) {
    const previousId = selectedTemplate?.id
    setTemplates((current) => [
      ...current.filter(
        (item) =>
          item.id !== previousId &&
          item.id !== updated.id &&
          !(
            item.organizationId === updated.organizationId &&
            item.templateKey === updated.templateKey
          ),
      ),
      updated,
    ])
    setTemplateId(updated.id)
    setSources([])
    setSelectedSourceIds([])
    setNotice(`Template saved as version ${updated.version}.`)
  }

  async function runAiDraft(sectionId) {
    if (!selected) return
    const section = selected.sections.find((item) => item.id === sectionId)
    if (!aiConfirmed) {
      setError('Confirm the draft uses only approved narrative and aggregate evidence.')
      return
    }
    setExportBusy('ai')
    setError('')
    setNotice('')
    try {
      const token = await csrfToken()
      const report = selected.report
      const evidenceLines = (report.evidenceSnapshot ?? []).slice(0, 12).map((source) => {
        const details = Object.entries(source.details ?? {})
          .filter(([, value]) => value !== null && value !== undefined && value !== '')
          .map(([key, value]) => `${labelize(key)}: ${typeof value === 'object' ? JSON.stringify(value) : value}`)
          .join(', ')
        return `- ${labelize(source.type)}: ${source.title} (${labelize(source.status)})${details ? `; ${details}` : ''}`
      })
      const context = [
        `Report: ${report.title}`,
        `Project: ${report.projectTitle}`,
        `Section: ${section?.title ?? ''}`,
        `Current section text: ${(report.content.sections?.[sectionId] || '(empty)').slice(0, 700)}`,
        evidenceLines.length
          ? `Approved aggregate evidence:\n${evidenceLines.join('\n')}`
          : 'Approved aggregate evidence: none selected',
      ].join('\n').slice(0, 1900)
      const result = await requestJson('/api/v1/organization/ai-inference', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({
          organizationId: workspace.id,
          taskType: 'draft_finding',
          narrative: context,
          confirmApprovedNarrative: true,
        }),
      })
      setAiOutput(result.output)
    } catch (aiError) {
      setError(aiError.message)
    } finally {
      setExportBusy('')
    }
  }

  function applyAiDraft(sectionId) {
    if (!aiOutput?.finding) return
    const sources = Array.isArray(aiOutput.sources) && aiOutput.sources.length
      ? `\n\nSources noted by AI: ${aiOutput.sources.join('; ')}`
      : ''
    updateSection(
      sectionId,
      `AI draft — requires human review and editing before submission.\n${aiOutput.finding}${sources}`,
    )
    setAiPanel(null)
    setAiOutput(null)
    setAiConfirmed(false)
    setNotice('AI draft inserted. Edit or reject it before submitting for review.')
  }

  async function archiveReport(reportId) {
    if (!window.confirm('Archive this report? It will be removed from the active library.')) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const token = await csrfToken()
      await requestJson(`${path}/${encodeURIComponent(reportId)}/archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: '{}',
      })
      setSelected(null)
      setEditing(false)
      setExportPreview(null)
      await loadLibrary()
      setNotice('Report archived.')
    } catch (archiveError) {
      setError(archiveError.message)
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
            <>
              <div className="ngo-report-template-preview">
                <div className="ngo-report-template-heading">
                  <div>
                    <h3>{selectedTemplate.name}</h3>
                    <p>
                      Version {selectedTemplate.version}
                      {' · '}
                      {reportTypeLabels[selectedTemplate.reportType] ?? labelize(selectedTemplate.reportType)}
                      {selectedTemplate.organizationId ? ' · custom workspace template' : ' · starter template'}
                    </p>
                  </div>
                  {canManage && !selectedTemplate.organizationId && (
                    <button
                      className="ngo-module-secondary"
                      disabled={exportBusy === 'template-copy'}
                      onClick={copyTemplate}
                      type="button"
                    >
                      {exportBusy === 'template-copy' ? 'Copying…' : 'Copy for customization'}
                    </button>
                  )}
                </div>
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
              {selectedTemplate.organizationId === workspace.id && canManage && (
                <TemplateCustomizer
                  key={`${selectedTemplate.id}-${selectedTemplate.version}`}
                  onSaved={templateSaved}
                  path={path}
                  template={selectedTemplate}
                />
              )}
            </>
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
          onBack={() => { setSelected(null); setEditing(false); setError(''); setNotice(''); setExportPreview(null) }}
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
          aiEntitled={workspace.entitlements?.ai_assisted_draft_briefs === true}
          aiPanel={aiPanel}
          aiOutput={aiOutput}
          aiConfirmed={aiConfirmed}
          setAiConfirmed={setAiConfirmed}
          aiBusy={exportBusy === 'ai'}
          onOpenAiDraft={(sectionId) => {
            setAiPanel({ sectionId })
            setAiOutput(null)
            setAiConfirmed(false)
            setError('')
            setNotice('')
          }}
          onRunAiDraft={runAiDraft}
          onApplyAiDraft={applyAiDraft}
          onDiscardAiDraft={() => {
            setAiPanel(null)
            setAiOutput(null)
            setAiConfirmed(false)
          }}
          advancedExports={advancedExports}
          exportPreview={exportPreview}
          exportBusy={exportBusy}
          exports={exports.filter(
            (job) => job.kind === 'report' && job.reportId === report.id,
          )}
          onPreviewExport={previewReportExport}
          onExportReport={startReportExport}
          onRetryExport={retryExport}
          onArchive={archiveReport}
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
          {advancedExports && (
            <section aria-label="Data exports" className="ngo-module-card ngo-report-data-export">
              <div className="ngo-report-section-heading">
                <div>
                  <p className="ngo-eyebrow">DATA EXPORTS</p>
                  <h2>Export indicator tables and submission data</h2>
                  <p className="ngo-report-muted">Choose a project, period, and permitted fields. Exports run as background jobs, expire after 24 hours, and recheck access when downloaded.</p>
                </div>
              </div>
              <div className="ngo-report-form-grid">
                <label>
                  Data table
                  <select
                    onChange={(event) => {
                      setDatasetForm((current) => ({ ...current, resourceType: event.target.value }))
                      setDatasetPreview(null)
                      setDatasetFields([])
                    }}
                    value={datasetForm.resourceType}
                  >
                    {Object.entries(resourceTypeLabels).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Project
                  <select
                    onChange={(event) => {
                      setDatasetForm((current) => ({ ...current, projectId: event.target.value }))
                      setDatasetPreview(null)
                    }}
                    value={datasetForm.projectId}
                  >
                    <option value="">All authorized projects</option>
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>{project.title}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Period start
                  <input
                    onChange={(event) => {
                      setDatasetForm((current) => ({ ...current, periodStart: event.target.value }))
                      setDatasetPreview(null)
                    }}
                    type="date"
                    value={datasetForm.periodStart}
                  />
                </label>
                <label>
                  Period end
                  <input
                    onChange={(event) => {
                      setDatasetForm((current) => ({ ...current, periodEnd: event.target.value }))
                      setDatasetPreview(null)
                    }}
                    type="date"
                    value={datasetForm.periodEnd}
                  />
                </label>
              </div>
              <div className="ngo-module-toolbar">
                <button
                  className="ngo-module-secondary"
                  disabled={exportBusy === 'dataset-preview'}
                  onClick={previewDatasetExport}
                  type="button"
                >
                  {exportBusy === 'dataset-preview' ? 'Checking selection…' : 'Preview included fields'}
                </button>
              </div>
              {datasetPreview && (
                <div className="ngo-report-export-preview">
                  <p className="ngo-report-muted">
                    {datasetPreview.recordCount} matching record{datasetPreview.recordCount === 1 ? '' : 's'}
                    {' · '}Choose fields to include, then start the export.
                  </p>
                  <div className="ngo-report-field-grid">
                    {datasetPreview.availableFields.map((field) => (
                      <label className="ngo-report-field-option" key={field.key}>
                        <input
                          checked={datasetFields.includes(field.key)}
                          onChange={() => toggleDatasetField(field.key)}
                          type="checkbox"
                        />
                        <span>{field.label}</span>
                      </label>
                    ))}
                  </div>
                  <ul className="ngo-report-export-warnings">
                    {datasetPreview.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                  <div className="ngo-module-toolbar">
                    <button
                      className="ngo-module-secondary"
                      disabled={exportBusy === 'dataset-preview'}
                      onClick={previewDatasetExport}
                      type="button"
                    >
                      Refresh preview
                    </button>
                    {datasetPreview.formats.map((format) => (
                      <button
                        className="ngo-module-primary"
                        disabled={Boolean(exportBusy) || !datasetFields.length}
                        key={format}
                        onClick={() => startDatasetExport(format)}
                        type="button"
                      >
                        {exportBusy === `dataset-${format}` ? 'Queueing…' : `Export ${format.toUpperCase()}`}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}
          <section aria-label="Export center" className="ngo-module-card ngo-report-export-center">
            <div className="ngo-report-section-heading">
              <div>
                <h2>Export center</h2>
                <p className="ngo-report-muted">Queued exports show progress and expire after 24 hours. Downloads recheck current workspace permissions.</p>
              </div>
            </div>
            {exports.length ? (
              <div className="ngo-report-table-wrap">
                <table className="ngo-report-table">
                  <thead>
                    <tr>
                      <th>Export</th>
                      <th>Scope</th>
                      <th>Format</th>
                      <th>Requested</th>
                      <th>Status</th>
                      <th>Expires</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {exports.map((job) => (
                      <tr key={job.id}>
                        <td>
                          <strong>{job.fileName ?? `${job.kind === 'report' ? 'Report' : resourceTypeLabels[job.resourceType] ?? labelize(job.resourceType)} export`}</strong>
                          {job.kind === 'report' && <small>Report {job.reportId?.slice(0, 8)} · v{job.reportVersionId ? 'approved snapshot' : ''}</small>}
                        </td>
                        <td>{job.kind === 'report' ? 'Approved report' : resourceTypeLabels[job.resourceType] ?? labelize(job.resourceType)}</td>
                        <td>{exportFormatLabels[job.format] ?? job.format.toUpperCase()}</td>
                        <td>{job.requestedAt ? new Date(job.requestedAt).toLocaleString() : '—'}</td>
                        <td>
                          <span className={`ngo-module-status is-${job.status}`}>{labelize(job.status)}</span>
                          {['queued', 'processing'].includes(job.status) && (
                            <small className="ngo-report-export-progress">{job.progress}% complete</small>
                          )}
                          {job.status === 'failed' && job.error && (
                            <small className="ngo-report-export-error">{job.error}</small>
                          )}
                        </td>
                        <td>{job.expiresAt ? new Date(job.expiresAt).toLocaleString() : '—'}</td>
                        <td>
                          {job.downloadable && job.downloadUrl ? (
                            <a className="ngo-module-secondary" href={job.downloadUrl}>Download</a>
                          ) : job.retryable ? (
                            <button
                              className="ngo-module-secondary"
                              disabled={exportBusy === `retry-${job.id}`}
                              onClick={() => retryExport(job.id)}
                              type="button"
                            >
                              {exportBusy === `retry-${job.id}` ? 'Retrying…' : 'Retry'}
                            </button>
                          ) : (
                            <span className="ngo-report-muted">{job.status === 'expired' ? 'Request a new export' : 'Preparing…'}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="ngo-module-empty">
                <strong>No exports requested yet</strong>
                <span>Export an approved report or an authorized data table to see job status here.</span>
              </p>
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
  aiEntitled,
  aiPanel,
  aiOutput,
  aiConfirmed,
  setAiConfirmed,
  aiBusy,
  onOpenAiDraft,
  onRunAiDraft,
  onApplyAiDraft,
  onDiscardAiDraft,
  advancedExports,
  exportPreview,
  exportBusy,
  exports,
  onPreviewExport,
  onExportReport,
  onRetryExport,
  onArchive,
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
        {report.canEdit && ['draft', 'returned', 'approved'].includes(report.status) && (
          <button className="ngo-module-secondary" onClick={() => onArchive(report.id)} type="button">Archive report</button>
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
                <div className="ngo-report-narrative-wrap">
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
                  {canEdit && aiEntitled && (
                    <div className="ngo-module-toolbar">
                      <button
                        className="ngo-module-secondary"
                        onClick={() => onOpenAiDraft(section.id)}
                        type="button"
                      >
                        Draft this section with AI
                      </button>
                    </div>
                  )}
                  {canEdit && aiPanel?.sectionId === section.id && (
                    <div className="ngo-report-ai-panel">
                      <p>
                        AI drafting is optional. It uses only approved narrative and aggregate evidence from this report,
                        shows a draft for you to edit or reject, and cannot submit or approve the report.
                      </p>
                      <label className="ngo-report-ai-confirm">
                        <input
                          checked={aiConfirmed}
                          onChange={(event) => setAiConfirmed(event.target.checked)}
                          type="checkbox"
                        />
                        <span>I confirm this section contains no restricted cases, direct identifiers, or safeguarding details.</span>
                      </label>
                      <div className="ngo-module-toolbar">
                        <button
                          className="ngo-module-primary"
                          disabled={!aiConfirmed || aiBusy}
                          onClick={() => onRunAiDraft(section.id)}
                          type="button"
                        >
                          {aiBusy ? 'Drafting…' : 'Generate AI draft'}
                        </button>
                        <button className="ngo-module-secondary" onClick={onDiscardAiDraft} type="button">Close</button>
                      </div>
                      {aiOutput && (
                        <div className="ngo-report-ai-output" role="status">
                          <strong>AI draft — requires human review</strong>
                          <p>{aiOutput.finding}</p>
                          {Array.isArray(aiOutput.sources) && aiOutput.sources.length > 0 && (
                            <small>Sources noted: {aiOutput.sources.join('; ')}</small>
                          )}
                          <div className="ngo-module-toolbar">
                            <button
                              className="ngo-module-primary"
                              onClick={() => onApplyAiDraft(section.id)}
                              type="button"
                            >
                              Insert draft into section
                            </button>
                            <button className="ngo-module-secondary" onClick={onDiscardAiDraft} type="button">Discard</button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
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
      {((report.status === 'approved' && advancedExports) || exports.length > 0) && (
        <section className="ngo-module-card ngo-report-export-panel">
          <div className="ngo-report-section-heading">
            <div>
              <h3>Export approved report</h3>
              <p className="ngo-report-muted">
                Preview the included sections and evidence before generating a PDF, editable document, or CSV.
                Exports expire after 24 hours and recheck permissions on download.
              </p>
            </div>
          </div>
          {report.status === 'approved' && advancedExports && (
            <>
              {!exportPreview ? (
                <div className="ngo-module-toolbar">
                  <button
                    className="ngo-module-secondary"
                    disabled={exportBusy === 'preview'}
                    onClick={() => onPreviewExport(report.id)}
                    type="button"
                  >
                    {exportBusy === 'preview' ? 'Preparing preview…' : 'Preview approved export'}
                  </button>
                </div>
              ) : (
                <div className="ngo-report-export-preview">
                  <ul>
                    {exportPreview.fields.map((field) => (
                      <li key={field}>{field}</li>
                    ))}
                  </ul>
                  <ul className="ngo-report-export-warnings">
                    {exportPreview.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                  <div className="ngo-module-toolbar">
                    {exportPreview.formats.map((format) => (
                      <button
                        className="ngo-module-primary"
                        disabled={Boolean(exportBusy)}
                        key={format}
                        onClick={() => onExportReport(report.id, format)}
                        type="button"
                      >
                        {exportBusy === format
                          ? 'Queueing…'
                          : `Export ${exportFormatLabels[format] ?? format.toUpperCase()}`}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
          {!advancedExports && report.status === 'approved' && (
            <p className="ngo-report-muted">Report exports are available on plans that include advanced exports.</p>
          )}
          {exports.length > 0 && (
            <div className="ngo-report-export-jobs">
              <h4>Report export jobs</h4>
              <ul>
                {exports.map((job) => (
                  <li key={job.id}>
                    <div>
                      <strong>{job.fileName ?? `${exportFormatLabels[job.format] ?? job.format.toUpperCase()} export`}</strong>
                      <small>
                        {labelize(job.status)}
                        {['queued', 'processing'].includes(job.status) ? ` · ${job.progress}%` : ''}
                        {job.expiresAt ? ` · expires ${new Date(job.expiresAt).toLocaleString()}` : ''}
                      </small>
                      {job.status === 'failed' && job.error && (
                        <small className="ngo-report-export-error">{job.error}</small>
                      )}
                    </div>
                    <div className="ngo-module-toolbar">
                      {job.downloadable && job.downloadUrl && (
                        <a className="ngo-module-secondary" href={job.downloadUrl}>Download</a>
                      )}
                      {job.retryable && (
                        <button
                          className="ngo-module-secondary"
                          disabled={exportBusy === `retry-${job.id}`}
                          onClick={() => onRetryExport(job.id)}
                          type="button"
                        >
                          {exportBusy === `retry-${job.id}` ? 'Retrying…' : 'Retry'}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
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

function TemplateCustomizer({ template, path, onSaved }) {
  const [draft, setDraft] = useState(() => ({
    name: template.name,
    reportType: template.reportType,
    sourceTypes: [...template.sourceTypes],
    sections: template.sections.map((section) => ({
      id: section.id,
      title: section.title,
      kind: section.kind,
      required: Boolean(section.required),
      sourceTypes: section.sourceTypes ? [...section.sourceTypes] : undefined,
    })),
  }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  function updateSection(index, changes) {
    setDraft((current) => ({
      ...current,
      sections: current.sections.map((section, sectionIndex) =>
        sectionIndex === index ? { ...section, ...changes } : section,
      ),
    }))
  }

  function toggleSourceType(type) {
    setDraft((current) => {
      const nextSourceTypes = current.sourceTypes.includes(type)
        ? current.sourceTypes.filter((item) => item !== type)
        : [...current.sourceTypes, type]
      if (!nextSourceTypes.length) return current
      return {
        ...current,
        sourceTypes: nextSourceTypes,
        sections: current.sections.map((section) => {
          if (section.kind !== 'evidence') return section
          const remaining = (section.sourceTypes ?? []).filter((item) =>
            nextSourceTypes.includes(item),
          )
          return {
            ...section,
            sourceTypes: remaining.length ? remaining : [nextSourceTypes[0]],
          }
        }),
      }
    })
  }

  function toggleSectionSourceType(index, type) {
    const section = draft.sections[index]
    const current = section.sourceTypes ?? []
    if (current.includes(type) && current.length === 1) return
    updateSection(index, {
      sourceTypes: current.includes(type)
        ? current.filter((item) => item !== type)
        : [...current, type],
    })
  }

  function addSection(kind) {
    setDraft((current) => {
      let suffix = current.sections.length + 1
      let id = `section_${suffix}`
      const existing = new Set(current.sections.map((section) => section.id))
      while (existing.has(id)) {
        suffix += 1
        id = `section_${suffix}`
      }
      return {
        ...current,
        sections: [
          ...current.sections,
          kind === 'evidence'
            ? {
                id,
                title: 'New evidence section',
                kind: 'evidence',
                required: false,
                sourceTypes: [...current.sourceTypes],
              }
            : {
                id,
                title: 'New narrative section',
                kind: 'narrative',
                required: false,
                sourceTypes: undefined,
              },
        ],
      }
    })
  }

  function moveSection(index, direction) {
    const target = index + direction
    setDraft((current) => {
      if (target < 0 || target >= current.sections.length) return current
      const sections = [...current.sections]
      const [item] = sections.splice(index, 1)
      sections.splice(target, 0, item)
      return { ...current, sections }
    })
  }

  function removeSection(index) {
    setDraft((current) => ({
      ...current,
      sections: current.sections.filter((_, sectionIndex) => sectionIndex !== index),
    }))
  }

  async function saveTemplate(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    if (!draft.name.trim()) {
      setError('Template name is required.')
      return
    }
    if (draft.sections.some((section) => !section.title.trim())) {
      setError('Every template section needs a title.')
      return
    }
    setSaving(true)
    try {
      const token = await csrfToken()
      const result = await requestJson(`${path}/templates/${encodeURIComponent(template.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({
          name: draft.name.trim(),
          reportType: draft.reportType,
          sourceTypes: draft.sourceTypes,
          sections: draft.sections.map((section) => ({
            id: section.id,
            title: section.title.trim(),
            kind: section.kind,
            required: section.required,
            ...(section.kind === 'evidence' ? { sourceTypes: section.sourceTypes } : {}),
          })),
        }),
      })
      setNotice(`Saved as template version ${result.template.version}.`)
      onSaved(result.template)
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="ngo-report-template-editor" onSubmit={saveTemplate}>
      <div className="ngo-report-section-heading">
        <div>
          <h3>Customize workspace template</h3>
          <p className="ngo-report-muted">
            Changes create a new template version for future reports. Reports already created keep their original template version.
          </p>
        </div>
      </div>
      {error && <p className="ngo-inline-error" role="alert">{error}</p>}
      {notice && <p className="ngo-module-notice" role="status">{notice}</p>}
      <div className="ngo-report-form-grid">
        <label>
          Template name
          <input
            maxLength="120"
            onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
            required
            value={draft.name}
          />
        </label>
        <label>
          Report type
          <select
            onChange={(event) => setDraft((current) => ({ ...current, reportType: event.target.value }))}
            value={draft.reportType}
          >
            {Object.entries(reportTypeLabels).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
      </div>
      <fieldset className="ngo-report-template-sources">
        <legend>Permitted evidence data sources</legend>
        {Object.entries(sourceTypeLabels).map(([type, label]) => (
          <label key={type}>
            <input
              checked={draft.sourceTypes.includes(type)}
              disabled={draft.sourceTypes.includes(type) && draft.sourceTypes.length === 1}
              onChange={() => toggleSourceType(type)}
              type="checkbox"
            />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      <ol className="ngo-report-template-sections">
        {draft.sections.map((section, index) => (
          <li key={section.id}>
            <div className="ngo-report-template-section-fields">
              <label>
                Section title
                <input
                  maxLength="120"
                  onChange={(event) => updateSection(index, { title: event.target.value })}
                  value={section.title}
                />
              </label>
              <label>
                Type
                <select
                  onChange={(event) => {
                    const kind = event.target.value
                    updateSection(index, {
                      kind,
                      sourceTypes: kind === 'evidence' ? [...draft.sourceTypes] : undefined,
                    })
                  }}
                  value={section.kind}
                >
                  <option value="narrative">Narrative</option>
                  <option value="evidence">Evidence</option>
                </select>
              </label>
              <label className="ngo-report-template-required">
                <input
                  checked={section.required}
                  onChange={(event) => updateSection(index, { required: event.target.checked })}
                  type="checkbox"
                />
                <span>Required</span>
              </label>
            </div>
            {section.kind === 'evidence' && (
              <div className="ngo-report-template-section-sources">
                <span>Evidence for this section:</span>
                {draft.sourceTypes.map((type) => (
                  <label key={type}>
                    <input
                      checked={(section.sourceTypes ?? []).includes(type)}
                      disabled={
                        (section.sourceTypes ?? []).includes(type) &&
                        (section.sourceTypes ?? []).length === 1
                      }
                      onChange={() => toggleSectionSourceType(index, type)}
                      type="checkbox"
                    />
                    <span>{sourceTypeLabels[type] ?? type}</span>
                  </label>
                ))}
              </div>
            )}
            <div className="ngo-module-toolbar">
              <button
                className="ngo-module-secondary"
                disabled={index === 0}
                onClick={() => moveSection(index, -1)}
                type="button"
              >
                Move up
              </button>
              <button
                className="ngo-module-secondary"
                disabled={index === draft.sections.length - 1}
                onClick={() => moveSection(index, 1)}
                type="button"
              >
                Move down
              </button>
              <button
                className="ngo-module-secondary"
                disabled={draft.sections.length === 1}
                onClick={() => removeSection(index)}
                type="button"
              >
                Remove section
              </button>
            </div>
          </li>
        ))}
      </ol>
      <div className="ngo-module-toolbar">
        <button className="ngo-module-secondary" onClick={() => addSection('narrative')} type="button">Add narrative section</button>
        <button className="ngo-module-secondary" onClick={() => addSection('evidence')} type="button">Add evidence section</button>
        <button className="ngo-module-primary" disabled={saving} type="submit">
          {saving ? 'Saving template…' : 'Save template version'}
        </button>
      </div>
    </form>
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
