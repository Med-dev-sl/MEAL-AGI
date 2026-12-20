import { pool } from '../db/pool.js'
import {
  buildCsv,
  buildDocx,
  buildPdf,
  buildXlsx,
} from './export-formats.js'

export const REPORT_EXPORT_FORMATS = new Set(['pdf', 'docx', 'csv'])
export const DATASET_EXPORT_FORMATS = new Set(['csv', 'xlsx'])
export const EXPORT_TTL_HOURS = 24
export const MAX_DATASET_ROWS = 10000

export const DATASET_RESOURCE_TYPES = {
  projects: [
    ['code', 'Project code'],
    ['title', 'Project title'],
    ['status', 'Status'],
    ['summary', 'Summary'],
    ['country', 'Country'],
    ['sector', 'Sector'],
    ['accountableManager', 'Accountable manager'],
    ['startDate', 'Start date'],
    ['endDate', 'End date'],
    ['donor', 'Donor'],
    ['grantReference', 'Grant reference'],
    ['primaryLocation', 'Primary location'],
  ],
  submissions: [
    ['title', 'Submission title'],
    ['status', 'Status'],
    ['formTitle', 'Form'],
    ['qualityStatus', 'Quality status'],
    ['createdAt', 'Submitted at'],
  ],
  indicators: [
    ['title', 'Indicator'],
    ['status', 'Status'],
    ['unit', 'Measurement unit'],
    ['baseline', 'Baseline'],
    ['target', 'Target'],
    ['currentValue', 'Current value'],
    ['lastMeasuredOn', 'Last measured'],
    ['frequency', 'Reporting frequency'],
    ['definition', 'Definition'],
  ],
  feedback: [
    ['title', 'Feedback title'],
    ['status', 'Status'],
    ['category', 'Feedback type'],
    ['confidential', 'Confidential'],
    ['receivedOn', 'Received on'],
    ['channel', 'Received through'],
    ['priority', 'Priority'],
  ],
  learning_reviews: [
    ['title', 'Learning review'],
    ['status', 'Status'],
    ['reviewedOn', 'Review date'],
    ['summary', 'Learning summary'],
  ],
  actions: [
    ['title', 'Action'],
    ['status', 'Status'],
    ['assignee', 'Assignee'],
    ['dueDate', 'Due date'],
    ['priority', 'Priority'],
  ],
}

export const DATASET_WARNINGS = [
  'Direct identifiers, raw submission answers, and participant details are excluded.',
  'Restricted feedback narratives, safeguarding details, and internal review comments are excluded.',
  'Only records from projects you are authorized to access are included.',
  'Row-level records are exported without small-cell aggregation; no group counts below five are produced.',
]

export const REPORT_WARNINGS = [
  'Internal review comments and discussion notes are excluded from published exports.',
  'Restricted feedback, safeguarding narratives, and direct identifiers are excluded.',
  'Observations are kept separate from interpretations, and missing values are not treated as zero.',
  'The export uses the approved version snapshot; later edits create a new draft version.',
]

class ExportGenerationError extends Error {}

export class ReportExportError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

export function getDatasetFields(resourceType, requestedFields = undefined) {
  const definitions = DATASET_RESOURCE_TYPES[resourceType]
  if (!definitions) {
    throw new ReportExportError('Choose a supported data table to export.', 400)
  }
  if (requestedFields === undefined || requestedFields === null) {
    return definitions.map(([key, label]) => ({ key, label }))
  }
  if (!Array.isArray(requestedFields) || !requestedFields.length || requestedFields.length > definitions.length) {
    throw new ReportExportError('Choose at least one permitted field to export.', 400)
  }
  const permitted = new Map(definitions)
  const seen = new Set()
  const selected = []
  for (const field of requestedFields) {
    if (typeof field !== 'string' || !permitted.has(field) || seen.has(field)) {
      throw new ReportExportError('The export includes an unsupported or duplicate field.', 400)
    }
    seen.add(field)
    selected.push({ key: field, label: permitted.get(field) })
  }
  return selected
}

function datasetRows(row, resourceType, fields) {
  return fields.map(({ key }) => {
    if (key === 'title' || key === 'status') return row[key] ?? ''
    if (key === 'createdAt') {
      return row.createdAt ? new Date(row.createdAt).toISOString() : ''
    }
    if (key === 'primaryLocation') {
      return row.details?.locations?.find((location) => location.isPrimary)?.label ??
        row.details?.location ?? ''
    }
    const value = row.details?.[key]
    if (value === null || value === undefined) return ''
    return typeof value === 'object' ? JSON.stringify(value) : String(value)
  })
}

function datasetFilters(organizationId, resourceType, scope) {
  const values = [organizationId, resourceType]
  let filters = ''
  if (scope.projectId) {
    values.push(scope.projectId)
    filters += ` AND details->>'projectId' = $${values.length}`
  }
  const dateExpression = `COALESCE(
    NULLIF(
      CASE resource_type
        WHEN 'indicators' THEN details->>'lastMeasuredOn'
        WHEN 'learning_reviews' THEN details->>'reviewedOn'
        WHEN 'actions' THEN details->>'dueDate'
        ELSE NULL
      END,
      ''
    ),
    created_at::DATE::TEXT
  )`
  if (scope.periodStart) {
    values.push(scope.periodStart)
    filters += ` AND ${dateExpression} >= $${values.length}::DATE`
  }
  if (scope.periodEnd) {
    values.push(scope.periodEnd)
    filters += ` AND ${dateExpression} <= $${values.length}::DATE`
  }
  return { values, filters }
}

export async function countDatasetRecords(client, organizationId, resourceType, scope) {
  const { values, filters } = datasetFilters(organizationId, resourceType, scope)
  const { rows } = await client.query(
    `SELECT COUNT(*)::INTEGER AS count
     FROM organization_workspace_records
     WHERE organization_id = $1 AND resource_type = $2 AND status <> 'archived'
       ${filters}`,
    values,
  )
  return rows[0]?.count ?? 0
}

async function loadDatasetRows(client, organizationId, resourceType, scope, fields) {
  const { values, filters } = datasetFilters(organizationId, resourceType, scope)
  const { rows } = await client.query(
    `SELECT title, status, details, created_at AS "createdAt"
     FROM organization_workspace_records
     WHERE organization_id = $1 AND resource_type = $2 AND status <> 'archived'
       ${filters}
     ORDER BY created_at DESC, id
     LIMIT ${MAX_DATASET_ROWS + 1}`,
    values,
  )
  if (rows.length > MAX_DATASET_ROWS) {
    throw new ExportGenerationError(
      `This table has more than ${MAX_DATASET_ROWS.toLocaleString('en')} records. Narrow it by project or period and try again.`,
    )
  }
  return rows.map((row) => datasetRows(row, resourceType, fields))
}

function labelize(value) {
  return String(value ?? '').replaceAll('_', ' ')
}

function formatDateOnly(value) {
  if (!value) return '—'
  return value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value).slice(0, 10)
}

function formatDateTime(value) {
  if (!value) return '—'
  return new Date(value).toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
}

function slugify(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'report'
}

function evidenceDetailEntries(details) {
  return Object.entries(details ?? {}).filter(
    ([, value]) => value !== null && value !== undefined && value !== '',
  )
}

function buildReportContent(report) {
  const sections = Array.isArray(report.sections) ? report.sections : []
  const contentSections = report.content?.sections ?? {}
  const evidence = Array.isArray(report.evidenceSnapshot) ? report.evidenceSnapshot : []
  const blocks = [
    { type: 'meta', text: `Project: ${report.projectTitle}` },
    { type: 'meta', text: `Report type: ${labelize(report.reportType)}` },
    {
      type: 'meta',
      text: `Reporting period: ${formatDateOnly(report.periodStart)} to ${formatDateOnly(report.periodEnd)}`,
    },
    { type: 'meta', text: `Approved version: v${report.versionNumber}` },
    {
      type: 'meta',
      text: `Approved: ${formatDateTime(report.approvedAt)}${report.approverEmail ? ` by ${report.approverEmail}` : ''}`,
    },
    { type: 'spacer' },
  ]
  const sectionRows = []

  for (const section of sections) {
    blocks.push({ type: 'heading', text: section.title })
    if (section.kind === 'evidence') {
      const matching = evidence.filter(
        (source) => (section.sourceTypes ?? []).includes(source.type),
      )
      sectionRows.push([section.title, `${matching.length} evidence source(s)`])
      if (!matching.length) {
        blocks.push({ type: 'paragraph', text: 'No evidence snapshot was included for this section.' })
      }
      for (const source of matching) {
        blocks.push({
          type: 'bullet',
          text: `${source.title} — ${labelize(source.type)} · ${labelize(source.status)} · source updated ${formatDateOnly(source.sourceUpdatedAt)}`,
        })
        const details = evidenceDetailEntries(source.details)
        if (details.length) {
          blocks.push({
            type: 'paragraph',
            text: `Details: ${details.map(([key, value]) =>
              `${labelize(key)} ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`,
            ).join('; ')}`,
          })
        }
      }
    } else {
      const text = typeof contentSections[section.id] === 'string'
        ? contentSections[section.id].trim()
        : ''
      sectionRows.push([section.title, text || '(not recorded)'])
      blocks.push({ type: 'paragraph', text: text || 'Not recorded.' })
    }
    blocks.push({ type: 'spacer' })
  }

  blocks.push({
    type: 'meta',
    text: 'Evidence snapshot from approved workspace records. Restricted feedback, safeguarding narratives, direct identifiers, internal review comments, and small disaggregation cells are excluded. Missing values are not treated as zero.',
  })

  const csvRows = [
    ['Report', report.title],
    ['Project', report.projectTitle],
    ['Report type', labelize(report.reportType)],
    ['Period start', formatDateOnly(report.periodStart)],
    ['Period end', formatDateOnly(report.periodEnd)],
    ['Version', report.versionNumber],
    ['Status', report.versionStatus],
    [],
    ['Section', 'Narrative'],
    ...sectionRows,
    [],
    ['Evidence type', 'Evidence title', 'Status', 'Details', 'Source updated at'],
    ...evidence.map((source) => [
      source.type,
      source.title,
      source.status,
      JSON.stringify(source.details),
      formatDateOnly(source.sourceUpdatedAt),
    ]),
  ]

  return { blocks, csvRows }
}

async function generateReportFile(client, job) {
  const { rows } = await client.query(
    `SELECT report.title, report.report_type AS "reportType",
        report.period_start AS "periodStart", report.period_end AS "periodEnd",
        project.title AS "projectTitle",
        version.version_number AS "versionNumber", version.status AS "versionStatus",
        version.content_json AS content, version.evidence_snapshot AS "evidenceSnapshot",
        version.approved_at AS "approvedAt",
        approver.email AS "approverEmail",
        template.sections_json AS sections
     FROM ngo_reports report
     JOIN organization_workspace_records project
       ON project.organization_id = report.organization_id
      AND project.id = report.project_id
     JOIN ngo_report_versions version
       ON version.organization_id = report.organization_id
      AND version.report_id = report.id
      AND version.id = $3
     JOIN ngo_report_templates template ON template.id = report.template_id
     LEFT JOIN users approver ON approver.id = version.approved_by
     WHERE report.organization_id = $1 AND report.id = $2`,
    [job.organizationId, job.reportId, job.reportVersionId],
  )
  const report = rows[0]
  if (!report) throw new ExportGenerationError('The report version no longer exists.')
  if (report.versionStatus !== 'approved') {
    throw new ExportGenerationError('Only approved report versions can be exported.')
  }
  const { blocks, csvRows } = buildReportContent(report)
  const baseName = `report-${slugify(report.title)}-v${report.versionNumber}`
  if (job.format === 'csv') {
    return {
      data: buildCsv(csvRows),
      fileName: `${baseName}.csv`,
      contentType: 'text/csv; charset=utf-8',
    }
  }
  if (job.format === 'docx') {
    return {
      data: buildDocx({ title: report.title, blocks }),
      fileName: `${baseName}.docx`,
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }
  }
  return {
    data: buildPdf({ title: report.title, blocks }),
    fileName: `${baseName}.pdf`,
    contentType: 'application/pdf',
  }
}

async function generateDatasetFile(client, job) {
  if (!DATASET_RESOURCE_TYPES[job.resourceType]) {
    throw new ExportGenerationError('The selected data table is not supported.')
  }
  const selectedFields = getDatasetFields(job.resourceType, job.fields)
  const rows = await loadDatasetRows(
    client,
    job.organizationId,
    job.resourceType,
    job.scope ?? {},
    selectedFields,
  )
  const header = selectedFields.map(({ label }) => label)
  const table = [header, ...rows]
  if (job.format === 'xlsx') {
    return {
      data: buildXlsx({ sheetName: labelize(job.resourceType), rows: table }),
      fileName: `${job.resourceType}-export-${job.id.slice(0, 8)}.xlsx`,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }
  }
  return {
    data: buildCsv(table),
    fileName: `${job.resourceType}-export-${job.id.slice(0, 8)}.csv`,
    contentType: 'text/csv; charset=utf-8',
  }
}

async function writeWorkerAudit(exportRow, action, summary) {
  await pool.query(
    `INSERT INTO organization_workspace_audit_events
      (organization_id, actor_id, actor_email, action, resource_type,
       resource_id, summary, request_id)
     SELECT job.organization_id, job.requested_by, requester.email, $2,
        'report_export', job.id, $3, job.request_id
     FROM ngo_report_exports job
     JOIN users requester ON requester.id = job.requested_by
     WHERE job.id = $1`,
    [exportRow.id, action, summary.slice(0, 200)],
  )
}

const pendingExports = new Set()

export async function processReportExport(exportId) {
  if (pendingExports.has(exportId)) return
  pendingExports.add(exportId)
  try {
    const claim = await pool.query(
      `UPDATE ngo_report_exports
       SET status = 'processing', progress = 10, attempts = attempts + 1,
           started_at = NOW(), error_message = NULL, updated_at = NOW()
       WHERE id = $1 AND status = 'queued'
       RETURNING id::TEXT AS id, organization_id::TEXT AS "organizationId",
         export_kind AS "exportKind", report_id::TEXT AS "reportId",
         report_version_id::TEXT AS "reportVersionId",
         resource_type AS "resourceType", format, scope_json AS scope,
         fields_json AS fields`,
      [exportId],
    )
    const job = claim.rows[0]
    if (!job) return

    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const generated = job.exportKind === 'report'
        ? await generateReportFile(client, job)
        : await generateDatasetFile(client, job)
      await client.query('COMMIT')

      await pool.query(
        `UPDATE ngo_report_exports
         SET status = 'completed', progress = 100, file_name = $2,
             content_type = $3, file_size = $4, file_data = $5,
             completed_at = NOW(), expires_at = NOW() + ($6 || ' hours')::INTERVAL,
             updated_at = NOW()
         WHERE id = $1 AND status = 'processing'`,
        [
          job.id,
          generated.fileName,
          generated.contentType,
          generated.data.length,
          generated.data,
          String(EXPORT_TTL_HOURS),
        ],
      )
      await writeWorkerAudit(
        job,
        'report.export_completed',
        `Export "${generated.fileName}" is ready to download.`,
      )
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      const message = error instanceof ExportGenerationError ||
          error instanceof ReportExportError
        ? error.message
        : 'The export could not be generated. Try again or adjust the selection.'
      if (!(error instanceof ExportGenerationError) && !(error instanceof ReportExportError)) {
        console.error(`Report export ${exportId} failed:`, error)
      }
      await pool.query(
        `UPDATE ngo_report_exports
         SET status = 'failed', progress = 100, error_message = $2,
             completed_at = NOW(), file_data = NULL, updated_at = NOW()
         WHERE id = $1 AND status = 'processing'`,
        [job.id, message.slice(0, 200)],
      )
      await writeWorkerAudit(job, 'report.export_failed', `Export failed: ${message}`)
    } finally {
      client.release()
    }
  } finally {
    pendingExports.delete(exportId)
  }
}

export function enqueueReportExport(exportId) {
  setImmediate(() => {
    processReportExport(exportId).catch((error) => {
      console.error(`Report export worker error for ${exportId}:`, error)
    })
  })
}

export async function expireReportExports() {
  await pool.query(
    `UPDATE ngo_report_exports
     SET status = 'expired', file_data = NULL, updated_at = NOW()
     WHERE status = 'completed' AND expires_at IS NOT NULL AND expires_at <= NOW()`,
  )
}

export async function resumeReportExports() {
  await expireReportExports()
  await pool.query(
    `UPDATE ngo_report_exports
     SET status = 'queued', progress = 0, updated_at = NOW()
     WHERE status = 'processing'`,
  )
  const { rows } = await pool.query(
    `SELECT id::TEXT AS id FROM ngo_report_exports
     WHERE status = 'queued' ORDER BY requested_at LIMIT 50`,
  )
  for (const row of rows) enqueueReportExport(row.id)
}

export function startReportExportMaintenance() {
  const timer = setInterval(() => {
    expireReportExports().catch((error) => {
      console.error('Could not expire report exports:', error)
    })
  }, 15 * 60 * 1000)
  timer.unref?.()
  return timer
}
