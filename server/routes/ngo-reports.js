import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { requireCsrf } from '../auth/csrf.js'
import { pool } from '../db/pool.js'
import { getOrganizationPlanAccess } from '../plans/access.js'
import { WorkspaceInputError } from '../workspace/modules.js'
import {
  DATASET_EXPORT_FORMATS,
  DATASET_RESOURCE_TYPES,
  DATASET_WARNINGS,
  MAX_DATASET_ROWS,
  REPORT_EXPORT_FORMATS,
  REPORT_WARNINGS,
  ReportExportError,
  countDatasetRecords,
  enqueueReportExport,
  getDatasetFields,
} from '../reports/export-jobs.js'
import {
  WorkspaceRequestError,
  attachWorkspace,
  requireProjectAccess,
  withTransaction,
  writeAudit,
} from './ngo-workspace.js'

const router = Router()
const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const datePattern = /^\d{4}-\d{2}-\d{2}$/
const sourceTypes = new Set([
  'indicators',
  'submissions',
  'learning_reviews',
  'actions',
])
const templateReportTypes = new Set([
  'project_progress',
  'monthly_learning',
  'indicator_summary',
])
const templateSectionIdPattern = /^[a-z][a-z0-9_]{0,39}$/
const templateKeyPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/
const templateSectionKinds = new Set(['narrative', 'evidence'])

class ReportRequestError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

function route(handler) {
  return async (request, response, next) => {
    try {
      await handler(request, response)
    } catch (error) {
      if (error instanceof WorkspaceInputError) {
        response.status(400).json({ error: error.message })
        return
      }
      if (error instanceof ReportRequestError) {
        response.status(error.status).json({ error: error.message })
        return
      }
      if (error instanceof ReportExportError || error instanceof WorkspaceRequestError) {
        response.status(error.status).json({ error: error.message })
        return
      }
      next(error)
    }
  }
}

function sendJson(response, status, body) {
  response.setHeader('Cache-Control', 'no-store')
  response.status(status).json(body)
}

function validateDate(value, label) {
  if (typeof value !== 'string' || !datePattern.test(value)) {
    throw new WorkspaceInputError(`${label} must be a valid calendar date.`)
  }
  const parsed = new Date(`${value}T00:00:00.000Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new WorkspaceInputError(`${label} must be a valid calendar date.`)
  }
  return value
}

function dateOnly(value) {
  return value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value).slice(0, 10)
}

function isReportManager(request, membership) {
  return request.workspace.isManager ||
    ['organization_admin', 'meal_admin'].includes(request.workspace.workspaceRole) ||
    membership?.projectRole === 'meal_admin'
}

function canEditReport(request, membership, report) {
  return isReportManager(request, membership) ||
    membership?.projectRole === 'project_manager' ||
    (report.created_by ?? report.createdBy) === request.workspace.userId
}

function canReviewReport(request, membership) {
  return isReportManager(request, membership) ||
    membership?.projectRole === 'reviewer'
}

function isWorkspaceReportAdmin(request) {
  return request.workspace.isManager ||
    ['organization_admin', 'meal_admin'].includes(request.workspace.workspaceRole)
}

function canManageTemplates(request) {
  return isWorkspaceReportAdmin(request)
}

function requireTemplateManager(request) {
  if (!canManageTemplates(request)) {
    throw new ReportRequestError('Workspace owner permission is required to customize report templates.', 403)
  }
}

async function requireAdvancedExports(request) {
  const { entitlements } = await getOrganizationPlanAccess(
    pool,
    request.workspace.id,
  )
  if (entitlements.advanced_exports !== true) {
    throw new ReportRequestError('This workspace plan does not include report exports.', 403)
  }
}

function truncate(value, maxLength = 200) {
  return String(value).slice(0, maxLength)
}

function labelize(value) {
  return String(value ?? '').replaceAll('_', ' ')
}

function parseScopeInput(input = {}) {
  const scope = {}
  if (input.projectId !== undefined && input.projectId !== null && input.projectId !== '') {
    if (typeof input.projectId !== 'string' || !uuidPattern.test(input.projectId)) {
      throw new WorkspaceInputError('Choose a valid project for the export.')
    }
    scope.projectId = input.projectId
  }
  if (input.periodStart !== undefined && input.periodStart !== null && input.periodStart !== '') {
    scope.periodStart = validateDate(input.periodStart, 'Period start')
  }
  if (input.periodEnd !== undefined && input.periodEnd !== null && input.periodEnd !== '') {
    scope.periodEnd = validateDate(input.periodEnd, 'Period end')
  }
  if (scope.periodStart && scope.periodEnd && scope.periodEnd < scope.periodStart) {
    throw new WorkspaceInputError('Period end must be on or after period start.')
  }
  return scope
}

async function requireDatasetExportAccess(client, request, resourceType, scope) {
  if (!DATASET_RESOURCE_TYPES[resourceType]) {
    throw new ReportExportError('Choose a supported data table to export.', 400)
  }
  if (isWorkspaceReportAdmin(request)) return
  if (!scope.projectId) {
    throw new ReportExportError(
      'Choose an assigned project to export data. Workspace owners can export across all projects.',
      403,
    )
  }
  const membership = await requireProjectAccess(
    client,
    request.workspace,
    scope.projectId,
  )
  if (!['project_manager', 'meal_admin'].includes(membership?.projectRole)) {
    throw new ReportExportError('Project manager permission is required to export project data.', 403)
  }
}

function validateTemplatePayload(body, fallback) {
  const allowedKeys = new Set([
    'sourceTemplateId',
    'name',
    'templateKey',
    'reportType',
    'sections',
    'sourceTypes',
  ])
  if (Object.keys(body).some((key) => !allowedKeys.has(key))) {
    throw new WorkspaceInputError('Report template contains an unsupported field.')
  }
  const name = body.name === undefined
    ? fallback?.name
    : typeof body.name === 'string'
      ? body.name.trim()
      : ''
  if (!name || name.length > 120) {
    throw new WorkspaceInputError('Template name must be between 1 and 120 characters.')
  }
  const reportType = body.reportType === undefined
    ? fallback?.reportType
    : body.reportType
  if (!templateReportTypes.has(reportType)) {
    throw new WorkspaceInputError('Choose a supported report type for the template.')
  }
  const allowedSourceTypes = body.sourceTypes === undefined
    ? fallback?.sourceTypes
    : body.sourceTypes
  if (
    !Array.isArray(allowedSourceTypes) ||
    !allowedSourceTypes.length ||
    allowedSourceTypes.length > sourceTypes.size ||
    allowedSourceTypes.some((type) => !sourceTypes.has(type)) ||
    new Set(allowedSourceTypes).size !== allowedSourceTypes.length
  ) {
    throw new WorkspaceInputError('Choose at least one permitted evidence source type.')
  }
  const rawSections = body.sections === undefined
    ? fallback?.sections
    : body.sections
  if (!Array.isArray(rawSections) || !rawSections.length || rawSections.length > 20) {
    throw new WorkspaceInputError('A report template must contain between 1 and 20 sections.')
  }
  const seenIds = new Set()
  const sections = rawSections.map((section) => {
    if (!section || typeof section !== 'object' || Array.isArray(section)) {
      throw new WorkspaceInputError('Each template section must be an object.')
    }
    const sectionKeys = new Set(['id', 'title', 'kind', 'required', 'sourceTypes'])
    if (Object.keys(section).some((key) => !sectionKeys.has(key))) {
      throw new WorkspaceInputError('A template section contains an unsupported field.')
    }
    if (typeof section.id !== 'string' || !templateSectionIdPattern.test(section.id)) {
      throw new WorkspaceInputError('Section identifiers must use lowercase letters, numbers, and underscores.')
    }
    if (seenIds.has(section.id)) {
      throw new WorkspaceInputError('Section identifiers must be unique within a template.')
    }
    seenIds.add(section.id)
    const title = typeof section.title === 'string' ? section.title.trim() : ''
    if (!title || title.length > 120) {
      throw new WorkspaceInputError('Section titles must be between 1 and 120 characters.')
    }
    if (!templateSectionKinds.has(section.kind)) {
      throw new WorkspaceInputError('Section kind must be narrative or evidence.')
    }
    if (section.required !== undefined && typeof section.required !== 'boolean') {
      throw new WorkspaceInputError('Section required flag must be true or false.')
    }
    const normalized = {
      id: section.id,
      title,
      kind: section.kind,
      required: section.required === true,
    }
    if (section.kind === 'evidence') {
      if (
        !Array.isArray(section.sourceTypes) ||
        !section.sourceTypes.length ||
        section.sourceTypes.some(
          (type) => !sourceTypes.has(type) || !allowedSourceTypes.includes(type),
        ) ||
        new Set(section.sourceTypes).size !== section.sourceTypes.length
      ) {
        throw new WorkspaceInputError(
          'Evidence sections must select permitted source types included in the template.',
        )
      }
      normalized.sourceTypes = [...section.sourceTypes]
    } else if (section.sourceTypes !== undefined) {
      throw new WorkspaceInputError('Narrative sections do not accept source types.')
    }
    return normalized
  })
  return { name, reportType, sourceTypes: [...allowedSourceTypes], sections }
}

function mapTemplate(row) {
  return {
    id: row.id,
    organizationId: row.organizationId ?? null,
    templateKey: row.templateKey,
    name: row.name,
    reportType: row.reportType,
    version: row.version,
    sections: row.sections,
    sourceTypes: row.sourceTypes,
  }
}

function exportSelectColumns() {
  return `job.id::TEXT AS id, job.organization_id::TEXT AS "organizationId",
    job.export_kind AS kind, job.report_id::TEXT AS "reportId",
    job.report_version_id::TEXT AS "reportVersionId",
    job.resource_type AS "resourceType", job.format, job.status,
    job.progress, job.scope_json AS scope, job.fields_json AS fields,
    job.file_name AS "fileName", job.content_type AS "contentType",
    job.file_size AS "fileSize", (job.file_data IS NOT NULL) AS "hasFile",
    job.error_message AS "errorMessage", job.attempts,
    job.requested_by AS "requestedBy", requester.email AS "requestedByEmail",
    job.requested_at AS "requestedAt", job.started_at AS "startedAt",
    job.completed_at AS "completedAt", job.expires_at AS "expiresAt"`
}

function mapExportJob(row) {
  const expired = Boolean(row.expiresAt && new Date(row.expiresAt) <= new Date())
  const status = row.status === 'completed' && expired ? 'expired' : row.status
  const downloadable = status === 'completed' && row.hasFile === true
  return {
    id: row.id,
    kind: row.kind,
    reportId: row.reportId ?? null,
    reportVersionId: row.reportVersionId ?? null,
    resourceType: row.resourceType ?? null,
    format: row.format,
    status,
    progress: row.progress,
    scope: row.scope ?? {},
    fields: row.fields ?? [],
    fileName: row.fileName ?? null,
    contentType: row.contentType ?? null,
    fileSize: row.fileSize ?? null,
    error: status === 'failed' ? row.errorMessage : null,
    attempts: row.attempts,
    requestedBy: row.requestedBy ?? null,
    requestedByEmail: row.requestedByEmail ?? null,
    requestedAt: row.requestedAt,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    expiresAt: row.expiresAt,
    downloadable,
    retryable: status === 'failed',
    downloadUrl: downloadable
      ? `/api/v1/organization/workspaces/${encodeURIComponent(row.organizationId)}/reports/exports/${row.id}/download`
      : null,
  }
}

async function loadExportJob(client, request, exportId, { lock = false } = {}) {
  if (!uuidPattern.test(exportId)) {
    throw new ReportExportError('Export was not found.', 404)
  }
  const { rows } = await client.query(
    `SELECT ${exportSelectColumns()},
        (job.file_data IS NOT NULL) AS "hasFileData", job.file_data AS "fileData"
     FROM ngo_report_exports job
     JOIN users requester ON requester.id = job.requested_by
     WHERE job.organization_id = $1 AND job.id = $2
     ${lock ? 'FOR UPDATE OF job' : ''}`,
    [request.workspace.id, exportId],
  )
  const job = rows[0]
  if (!job) throw new ReportExportError('Export was not found.', 404)
  return job
}

function assertExportOwnerOrAdmin(request, job) {
  if (
    job.requestedBy !== request.workspace.userId &&
    !isWorkspaceReportAdmin(request)
  ) {
    throw new ReportExportError('Export was not found.', 404)
  }
}

function safeEvidence(row) {
  let details
  switch (row.resourceType) {
    case 'indicators':
      details = {
        unit: row.details.unit ?? null,
        baseline: row.details.baseline ?? null,
        target: row.details.target ?? null,
        currentValue: row.details.currentValue ?? null,
        lastMeasuredOn: row.details.lastMeasuredOn ?? null,
        definition: row.details.definition ?? null,
      }
      break
    case 'submissions':
      details = {
        qualityStatus: row.details.qualityStatus ?? row.status,
        submittedAt: row.createdAt,
      }
      break
    case 'learning_reviews':
      details = {
        summary: row.details.summary ?? null,
        reviewedOn: row.details.reviewedOn ?? null,
      }
      break
    case 'actions':
      details = {
        description: row.details.description ?? null,
        dueDate: row.details.dueDate ?? null,
        priority: row.details.priority ?? null,
      }
      break
    default:
      throw new ReportRequestError('This evidence source is not permitted.', 400)
  }
  return {
    id: row.id,
    type: row.resourceType,
    title: row.title,
    status: row.status,
    details,
    sourceUpdatedAt: row.updatedAt,
  }
}

async function loadEvidence(
  client,
  organizationId,
  projectId,
  allowedTypes,
  selectedIds = null,
  periodStart,
  periodEnd,
) {
  const types = [...new Set(allowedTypes)].filter((type) => sourceTypes.has(type))
  if (!types.length) return []
  if (selectedIds && selectedIds.length === 0) return []
  const values = [organizationId, projectId, types]
  let selectedFilter = ''
  if (selectedIds) {
    values.push(selectedIds)
    selectedFilter = `AND id::TEXT = ANY($${values.length}::TEXT[])`
  }
  values.push(periodStart, periodEnd)
  const { rows } = await client.query(
    `SELECT id::TEXT AS id, resource_type AS "resourceType", title, status,
        details, created_at AS "createdAt", updated_at AS "updatedAt"
     FROM organization_workspace_records
     WHERE organization_id = $1 AND details->>'projectId' = $2
       AND resource_type = ANY($3::TEXT[]) AND status <> 'archived'
       AND (
         resource_type = 'indicators'
         OR (resource_type = 'submissions' AND status IN ('reviewed', 'approved'))
         OR (resource_type = 'learning_reviews' AND status = 'completed')
         OR (resource_type = 'actions' AND status = 'completed')
       )
       AND COALESCE(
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
       ) BETWEEN $${values.length - 1}::DATE AND $${values.length}::DATE
       ${selectedFilter}
     ORDER BY updated_at DESC, id
     LIMIT 300`,
    values,
  )
  return rows.map(safeEvidence)
}

async function loadReport(client, request, reportId, { lock = false } = {}) {
  if (!uuidPattern.test(reportId)) {
    throw new ReportRequestError('Report was not found.', 404)
  }
  const { rows } = await client.query(
    `SELECT report.id::TEXT AS id, report.organization_id::TEXT AS "organizationId",
        report.project_id::TEXT AS "projectId",
        report.template_id::TEXT AS "templateId",
        report.template_version AS "templateVersion", report.report_type AS "reportType",
        report.title, report.period_start AS "periodStart",
        report.period_end AS "periodEnd", report.status,
        report.current_version AS "currentVersion", report.created_by AS "createdBy",
        report.updated_at AS "updatedAt", project.title AS "projectTitle",
        version.id::TEXT AS "versionId", version.status AS "versionStatus",
        version.content_json AS content,
        version.evidence_snapshot AS "evidenceSnapshot",
        version.created_by AS "versionAuthorId",
        author.email AS "authorEmail", author_contact.name AS "authorName"
     FROM ngo_reports report
     JOIN organization_workspace_records project
       ON project.organization_id = report.organization_id
      AND project.id = report.project_id AND project.resource_type = 'projects'
     JOIN ngo_report_versions version
       ON version.organization_id = report.organization_id
      AND version.report_id = report.id
      AND version.version_number = report.current_version
     JOIN users author ON author.id = version.created_by
     LEFT JOIN LATERAL (
       SELECT contact.name
       FROM organization_contacts contact
       WHERE contact.organization_id = report.organization_id
         AND LOWER(contact.email) = LOWER(author.email)
       ORDER BY (contact.contact_type = 'owner') DESC
       LIMIT 1
     ) author_contact ON TRUE
     WHERE report.organization_id = $1 AND report.id = $2
     ${lock ? 'FOR UPDATE OF report' : ''}`,
    [request.workspace.id, reportId],
  )
  const report = rows[0]
  if (!report) throw new ReportRequestError('Report was not found.', 404)
  const membership = await requireProjectAccess(
    client,
    request.workspace,
    report.projectId,
  )
  const { rows: reviews } = await client.query(
    `SELECT review.decision, review.comments,
        review.created_at AS "createdAt", reviewer.email AS "reviewerEmail",
        version.version_number AS "versionNumber"
     FROM ngo_report_reviews review
     JOIN ngo_report_versions version
       ON version.organization_id = review.organization_id
      AND version.report_id = review.report_id
      AND version.id = review.report_version_id
     JOIN users reviewer ON reviewer.id = review.reviewer_id
     WHERE review.organization_id = $1 AND review.report_id = $2
     ORDER BY review.created_at DESC, review.id DESC`,
    [request.workspace.id, reportId],
  )
  return {
    ...report,
    canEdit: canEditReport(request, membership, report) &&
      ['draft', 'returned', 'approved'].includes(report.status),
    canReview: canReviewReport(request, membership) &&
      report.createdBy !== request.workspace.userId &&
      report.status === 'in_review',
    canStartNewVersion: report.status === 'approved' &&
      canEditReport(request, membership, report),
    projectRole: membership?.projectRole ?? null,
    reviews,
  }
}

router.use('/:organizationId', attachWorkspace)

router.get(
  '/:organizationId/reports/templates',
  route(async (request, response) => {
    const { rows } = await pool.query(
      `SELECT id::TEXT AS id, organization_id::TEXT AS "organizationId",
          template_key AS "templateKey", name,
          report_type AS "reportType", version, sections_json AS sections,
          source_types AS "sourceTypes"
       FROM ngo_report_templates
       WHERE status = 'active'
         AND (organization_id IS NULL OR organization_id = $1)
       ORDER BY organization_id NULLS FIRST, name, version DESC`,
      [request.workspace.id],
    )
    sendJson(response, 200, { templates: rows.map(mapTemplate) })
  }),
)

router.post(
  '/:organizationId/reports/templates',
  requireCsrf,
  route(async (request, response) => {
    requireTemplateManager(request)
    const body = request.body ?? {}
    if (typeof body !== 'object' || Array.isArray(body)) {
      throw new WorkspaceInputError('Report template is invalid.')
    }
    let fallback = null
    let sourceTemplateId = null
    if (body.sourceTemplateId !== undefined && body.sourceTemplateId !== null && body.sourceTemplateId !== '') {
      if (typeof body.sourceTemplateId !== 'string' || !uuidPattern.test(body.sourceTemplateId)) {
        throw new WorkspaceInputError('Choose a valid template to copy.')
      }
      sourceTemplateId = body.sourceTemplateId
    }
    const validated = await withTransaction(async (client) => {
      if (sourceTemplateId) {
        const { rows } = await client.query(
          `SELECT id::TEXT AS id, name, report_type AS "reportType",
              version, sections_json AS sections, source_types AS "sourceTypes"
           FROM ngo_report_templates
           WHERE id = $1 AND status = 'active'
             AND (organization_id IS NULL OR organization_id = $2)`,
          [sourceTemplateId, request.workspace.id],
        )
        if (!rows[0]) {
          throw new ReportRequestError('Source report template was not found.', 404)
        }
        fallback = rows[0]
      }
      const payload = validateTemplatePayload(body, fallback)
      let templateKey
      if (body.templateKey !== undefined && body.templateKey !== null && body.templateKey !== '') {
        if (typeof body.templateKey !== 'string' || !templateKeyPattern.test(body.templateKey)) {
          throw new WorkspaceInputError('Template key must use lowercase letters, numbers, dashes, or underscores.')
        }
        templateKey = body.templateKey
        const { rowCount } = await client.query(
          `SELECT 1 FROM ngo_report_templates
           WHERE organization_id = $1 AND template_key = $2`,
          [request.workspace.id, templateKey],
        )
        if (rowCount) {
          throw new ReportRequestError('A custom template with this key already exists.', 409)
        }
      } else {
        templateKey = `custom_${randomUUID().slice(0, 8)}`
      }
      const templateId = randomUUID()
      await client.query(
        `INSERT INTO ngo_report_templates
          (id, organization_id, template_key, name, report_type, version,
           sections_json, source_types, status, created_by)
         VALUES ($1, $2, $3, $4, $5, 1, $6::JSONB, $7::JSONB, 'active', $8)`,
        [
          templateId,
          request.workspace.id,
          templateKey,
          payload.name,
          payload.reportType,
          JSON.stringify(payload.sections),
          JSON.stringify(payload.sourceTypes),
          request.workspace.userId,
        ],
      )
      await writeAudit(
        client,
        request,
        'report.template_created',
        'report_template',
        templateId,
        truncate(`Report template "${payload.name}" created.`),
      )
      const result = await client.query(
        `SELECT id::TEXT AS id, organization_id::TEXT AS "organizationId",
            template_key AS "templateKey", name,
            report_type AS "reportType", version, sections_json AS sections,
            source_types AS "sourceTypes"
         FROM ngo_report_templates WHERE id = $1`,
        [templateId],
      )
      return result.rows[0]
    })
    sendJson(response, 201, { template: mapTemplate(validated) })
  }),
)

router.patch(
  '/:organizationId/reports/templates/:templateId',
  requireCsrf,
  route(async (request, response) => {
    requireTemplateManager(request)
    const templateId = request.params.templateId
    if (!uuidPattern.test(templateId)) {
      throw new ReportRequestError('Custom template was not found.', 404)
    }
    const body = request.body ?? {}
    if (typeof body !== 'object' || Array.isArray(body)) {
      throw new WorkspaceInputError('Report template is invalid.')
    }
    if (body.templateKey !== undefined || body.sourceTemplateId !== undefined) {
      throw new WorkspaceInputError('Template key and source cannot be changed.')
    }
    const updated = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `SELECT id::TEXT AS id, organization_id::TEXT AS "organizationId",
            template_key AS "templateKey", name,
            report_type AS "reportType", version, sections_json AS sections,
            source_types AS "sourceTypes"
         FROM ngo_report_templates
         WHERE id = $1 AND organization_id = $2 AND status = 'active'
         FOR UPDATE`,
        [templateId, request.workspace.id],
      )
      const current = rows[0]
      if (!current) {
        throw new ReportRequestError('Custom template was not found or cannot be edited.', 404)
      }
      const { templateKey, ...fallback } = current
      const payload = validateTemplatePayload(body, fallback)
      const versionResult = await client.query(
        `SELECT COALESCE(MAX(version), 0) + 1 AS version
         FROM ngo_report_templates
         WHERE organization_id = $1 AND template_key = $2`,
        [request.workspace.id, templateKey],
      )
      const newTemplateId = randomUUID()
      const nextVersion = versionResult.rows[0].version
      await client.query(
        `INSERT INTO ngo_report_templates
          (id, organization_id, template_key, name, report_type, version,
           sections_json, source_types, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7::JSONB, $8::JSONB, 'active', $9)`,
        [
          newTemplateId,
          request.workspace.id,
          templateKey,
          payload.name,
          payload.reportType,
          nextVersion,
          JSON.stringify(payload.sections),
          JSON.stringify(payload.sourceTypes),
          request.workspace.userId,
        ],
      )
      await client.query(
        `UPDATE ngo_report_templates SET status = 'archived'
         WHERE organization_id = $1 AND id = $2`,
        [request.workspace.id, templateId],
      )
      await writeAudit(
        client,
        request,
        'report.template_updated',
        'report_template',
        newTemplateId,
        truncate(`Report template "${payload.name}" saved as version ${nextVersion}.`),
      )
      const result = await client.query(
        `SELECT id::TEXT AS id, organization_id::TEXT AS "organizationId",
            template_key AS "templateKey", name,
            report_type AS "reportType", version, sections_json AS sections,
            source_types AS "sourceTypes"
         FROM ngo_report_templates WHERE id = $1`,
        [newTemplateId],
      )
      return result.rows[0]
    })
    sendJson(response, 200, { template: mapTemplate(updated) })
  }),
)

router.get(
  '/:organizationId/reports/evidence',
  route(async (request, response) => {
    const projectId = typeof request.query.projectId === 'string'
      ? request.query.projectId
      : ''
    const templateId = typeof request.query.templateId === 'string'
      ? request.query.templateId
      : ''
    const periodStart = validateDate(request.query.periodStart, 'Period start')
    const periodEnd = validateDate(request.query.periodEnd, 'Period end')
    if (!uuidPattern.test(projectId) || !uuidPattern.test(templateId)) {
      throw new WorkspaceInputError('Choose a project and report template.')
    }
    if (periodEnd < periodStart) {
      throw new WorkspaceInputError('Period end must be on or after period start.')
    }
    const { rows } = await pool.query(
      `SELECT source_types AS "sourceTypes"
       FROM ngo_report_templates
       WHERE id = $1 AND status = 'active'
         AND (organization_id IS NULL OR organization_id = $2)`,
      [templateId, request.workspace.id],
    )
    if (!rows[0]) throw new ReportRequestError('Report template was not found.', 404)
    await requireProjectAccess(pool, request.workspace, projectId)
    const sources = await loadEvidence(
      pool,
      request.workspace.id,
      projectId,
      rows[0].sourceTypes,
      null,
      periodStart,
      periodEnd,
    )
    sendJson(response, 200, { sources })
  }),
)

router.get(
  '/:organizationId/reports',
  route(async (request, response) => {
    const values = [request.workspace.id]
    let accessFilter = ''
    if (
      !request.workspace.isManager &&
      !['organization_admin', 'meal_admin'].includes(request.workspace.workspaceRole)
    ) {
      values.push(request.workspace.userId)
      accessFilter = `AND EXISTS (
        SELECT 1 FROM organization_workspace_project_memberships membership
        JOIN organization_workspace_members member
          ON member.organization_id = membership.organization_id
         AND member.id = membership.member_id
        WHERE membership.organization_id = report.organization_id
          AND membership.project_id = report.project_id
          AND membership.status = 'active' AND member.status = 'active'
          AND member.user_id = $2
      )`
    }
    const { rows } = await pool.query(
      `SELECT report.id::TEXT AS id, report.title,
          report.report_type AS "reportType", report.period_start AS "periodStart",
          report.period_end AS "periodEnd", report.status,
          report.current_version AS "currentVersion",
          report.updated_at AS "updatedAt", project.id::TEXT AS "projectId",
          project.title AS "projectTitle", author.email AS "authorEmail"
       FROM ngo_reports report
       JOIN organization_workspace_records project
         ON project.organization_id = report.organization_id
        AND project.id = report.project_id AND project.resource_type = 'projects'
       JOIN users author ON author.id = report.created_by
       WHERE report.organization_id = $1 AND report.status <> 'archived'
         ${accessFilter}
       ORDER BY report.updated_at DESC, report.id`,
      values,
    )
    sendJson(response, 200, { reports: rows })
  }),
)

router.post(
  '/:organizationId/reports',
  requireCsrf,
  route(async (request, response) => {
    const { projectId, templateId } = request.body ?? {}
    const title = typeof request.body?.title === 'string'
      ? request.body.title.trim()
      : ''
    const periodStart = validateDate(request.body?.periodStart, 'Period start')
    const periodEnd = validateDate(request.body?.periodEnd, 'Period end')
    const evidenceIds = request.body?.evidenceIds ?? []
    if (!uuidPattern.test(projectId ?? '') || !uuidPattern.test(templateId ?? '')) {
      throw new WorkspaceInputError('Choose a project and report template.')
    }
    if (!title || title.length > 160) {
      throw new WorkspaceInputError('Report title must be between 1 and 160 characters.')
    }
    if (periodEnd < periodStart) {
      throw new WorkspaceInputError('Period end must be on or after period start.')
    }
    if (
      !Array.isArray(evidenceIds) ||
      evidenceIds.length > 100 ||
      evidenceIds.some((id) => !uuidPattern.test(id)) ||
      new Set(evidenceIds).size !== evidenceIds.length
    ) {
      throw new WorkspaceInputError('Selected evidence is invalid.')
    }

    const report = await withTransaction(async (client) => {
      const membership = await requireProjectAccess(
        client,
        request.workspace,
        projectId,
      )
      if (
        !request.workspace.isManager &&
        !['organization_admin', 'meal_admin'].includes(request.workspace.workspaceRole) &&
        !['project_manager', 'meal_admin'].includes(membership?.projectRole)
      ) {
        throw new ReportRequestError('Project manager permission is required to create a report.', 403)
      }
      const { rows: templates } = await client.query(
        `SELECT id, template_key AS "templateKey", report_type AS "reportType",
            version, sections_json AS sections, source_types AS "sourceTypes"
         FROM ngo_report_templates
         WHERE id = $1 AND status = 'active'
           AND (organization_id IS NULL OR organization_id = $2)`,
        [templateId, request.workspace.id],
      )
      const template = templates[0]
      if (!template) throw new ReportRequestError('Report template was not found.', 404)
      const projectResult = await client.query(
        `SELECT title FROM organization_workspace_records
         WHERE organization_id = $1 AND id = $2 AND resource_type = 'projects'
           AND status <> 'archived'`,
        [request.workspace.id, projectId],
      )
      if (!projectResult.rows[0]) throw new ReportRequestError('Project was not found.', 404)
      const evidence = await loadEvidence(
        client,
        request.workspace.id,
        projectId,
        template.sourceTypes,
        evidenceIds,
        periodStart,
        periodEnd,
      )
      if (evidence.length !== evidenceIds.length) {
        throw new WorkspaceInputError(
          'Some selected evidence is unavailable, outside this project, or not approved for reporting.',
        )
      }
      const reportId = randomUUID()
      const versionId = randomUUID()
      const sections = Object.fromEntries(
        template.sections.map((section) => [section.id, '']),
      )
      await client.query(
        `INSERT INTO ngo_reports
          (id, organization_id, project_id, template_id, template_version,
           report_type, title, period_start, period_end, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
        [
          reportId,
          request.workspace.id,
          projectId,
          template.id,
          template.version,
          template.reportType,
          title,
          periodStart,
          periodEnd,
          request.workspace.userId,
        ],
      )
      await client.query(
        `INSERT INTO ngo_report_versions
          (id, organization_id, report_id, version_number, content_json,
           evidence_snapshot, created_by)
         VALUES ($1, $2, $3, 1, $4::JSONB, $5::JSONB, $6)`,
        [
          versionId,
          request.workspace.id,
          reportId,
          JSON.stringify({ sections }),
          JSON.stringify(evidence),
          request.workspace.userId,
        ],
      )
      await writeAudit(
        client,
        request,
        'report.created',
        'report',
        reportId,
        `Draft report "${title}" created.`,
      )
      return reportId
    })
    sendJson(response, 201, { reportId: report })
  }),
)

router.get(
  '/:organizationId/reports/summary',
  route(async (request, response) => {
    const values = [request.workspace.id]
    let accessFilter = ''
    if (
      !request.workspace.isManager &&
      !['organization_admin', 'meal_admin'].includes(request.workspace.workspaceRole)
    ) {
      values.push(request.workspace.userId)
      accessFilter = `AND EXISTS (
        SELECT 1 FROM organization_workspace_project_memberships membership
        JOIN organization_workspace_members member
          ON member.organization_id = membership.organization_id
         AND member.id = membership.member_id
        WHERE membership.organization_id = report.organization_id
          AND membership.project_id = report.project_id
          AND membership.status = 'active' AND member.status = 'active'
          AND member.user_id = $2
      )`
    }
    const { rows } = await pool.query(
      `SELECT report.status, COUNT(*)::INTEGER AS count
       FROM ngo_reports report
       WHERE report.organization_id = $1 AND report.status <> 'archived'
         ${accessFilter}
       GROUP BY report.status`,
      values,
    )
    sendJson(response, 200, {
      counts: Object.fromEntries(rows.map(({ status, count }) => [status, count])),
    })
  }),
)

router.get(
  '/:organizationId/reports/export-preview',
  route(async (request, response) => {
    await requireAdvancedExports(request)
    const kind = request.query.kind === 'report' ? 'report' : 'dataset'
    if (kind === 'report') {
      const reportId = typeof request.query.reportId === 'string'
        ? request.query.reportId
        : ''
      if (!uuidPattern.test(reportId)) {
        throw new WorkspaceInputError('Choose a report to preview.')
      }
      const report = await loadReport(pool, request, reportId)
      if (report.status !== 'approved') {
        throw new ReportRequestError('Only approved reports can be exported.', 409)
      }
      const evidenceCount = Array.isArray(report.evidenceSnapshot)
        ? report.evidenceSnapshot.length
        : 0
      sendJson(response, 200, {
        preview: {
          kind: 'report',
          reportId: report.id,
          reportTitle: report.title,
          version: report.currentVersion,
          fields: [
            'Report title, project, reporting period, and approved version',
            'Narrative sections from the approved version snapshot',
            'Evidence titles, statuses, source update dates, and approved aggregate details',
            'Data caveats and limitations',
          ],
          sectionCount: Object.keys(report.content?.sections ?? {}).length,
          evidenceCount,
          warnings: REPORT_WARNINGS,
          formats: [...REPORT_EXPORT_FORMATS],
        },
      })
      return
    }
    const resourceType = typeof request.query.resourceType === 'string'
      ? request.query.resourceType
      : ''
    if (!DATASET_RESOURCE_TYPES[resourceType]) {
      throw new ReportExportError('Choose a supported data table to export.', 400)
    }
    const scope = parseScopeInput(request.query)
    const requestedFields = typeof request.query.fields === 'string' && request.query.fields.trim()
      ? request.query.fields.split(',').map((field) => field.trim()).filter(Boolean)
      : undefined
    const selectedFields = getDatasetFields(resourceType, requestedFields)
    await requireDatasetExportAccess(pool, request, resourceType, scope)
    const recordCount = await countDatasetRecords(
      pool,
      request.workspace.id,
      resourceType,
      scope,
    )
    const warnings = [...DATASET_WARNINGS]
    if (recordCount > MAX_DATASET_ROWS) {
      warnings.push(
        `This selection contains ${recordCount.toLocaleString('en')} records. Narrow the project or period before exporting more than ${MAX_DATASET_ROWS.toLocaleString('en')}.`,
      )
    }
    sendJson(response, 200, {
      preview: {
        kind: 'dataset',
        resourceType,
        scope,
        fields: selectedFields,
        availableFields: DATASET_RESOURCE_TYPES[resourceType].map(([key, label]) => ({
          key,
          label,
        })),
        recordCount,
        warnings,
        formats: [...DATASET_EXPORT_FORMATS],
      },
    })
  }),
)

router.get(
  '/:organizationId/reports/exports',
  route(async (request, response) => {
    await pool.query(
      `UPDATE ngo_report_exports
       SET status = 'expired', file_data = NULL, updated_at = NOW()
       WHERE organization_id = $1 AND status = 'completed'
         AND expires_at IS NOT NULL AND expires_at <= NOW()`,
      [request.workspace.id],
    )
    const values = [request.workspace.id]
    let ownerFilter = ''
    if (!isWorkspaceReportAdmin(request)) {
      values.push(request.workspace.userId)
      ownerFilter = `AND job.requested_by = $${values.length}`
    }
    const { rows } = await pool.query(
      `SELECT ${exportSelectColumns()}
       FROM ngo_report_exports job
       JOIN users requester ON requester.id = job.requested_by
       WHERE job.organization_id = $1 ${ownerFilter}
       ORDER BY job.requested_at DESC, job.id
       LIMIT 50`,
      values,
    )
    sendJson(response, 200, { exports: rows.map(mapExportJob) })
  }),
)

router.post(
  '/:organizationId/reports/exports',
  requireCsrf,
  route(async (request, response) => {
    await requireAdvancedExports(request)
    const body = request.body ?? {}
    if (typeof body !== 'object' || Array.isArray(body)) {
      throw new WorkspaceInputError('Export details are invalid.')
    }
    const allowedKeys = new Set([
      'resourceType',
      'format',
      'projectId',
      'periodStart',
      'periodEnd',
      'fields',
    ])
    if (Object.keys(body).some((key) => !allowedKeys.has(key))) {
      throw new WorkspaceInputError('Export details contain an unsupported field.')
    }
    const resourceType = body.resourceType
    if (!DATASET_RESOURCE_TYPES[resourceType]) {
      throw new ReportExportError('Choose a supported data table to export.', 400)
    }
    if (!DATASET_EXPORT_FORMATS.has(body.format)) {
      throw new WorkspaceInputError('Choose CSV or XLSX for a data table export.')
    }
    const scope = parseScopeInput(body)
    const fields = getDatasetFields(resourceType, body.fields).map(({ key }) => key)
    const created = await withTransaction(async (client) => {
      await requireDatasetExportAccess(client, request, resourceType, scope)
      const recordCount = await countDatasetRecords(
        client,
        request.workspace.id,
        resourceType,
        scope,
      )
      if (recordCount > MAX_DATASET_ROWS) {
        throw new ReportExportError(
          `This selection contains ${recordCount.toLocaleString('en')} records. Narrow the project or period to ${MAX_DATASET_ROWS.toLocaleString('en')} or fewer.`,
          400,
        )
      }
      const exportId = randomUUID()
      await client.query(
        `INSERT INTO ngo_report_exports
          (id, organization_id, export_kind, resource_type, format, scope_json,
           fields_json, request_id, requested_by)
         VALUES ($1, $2, 'dataset', $3, $4, $5::JSONB, $6::JSONB, $7, $8)`,
        [
          exportId,
          request.workspace.id,
          resourceType,
          body.format,
          JSON.stringify(scope),
          JSON.stringify(fields),
          request.id,
          request.workspace.userId,
        ],
      )
      await writeAudit(
        client,
        request,
        'report.export_requested',
        'report_export',
        exportId,
        truncate(
          `${labelize(resourceType)} data export requested as ${body.format.toUpperCase()}.`,
        ),
      )
      return loadExportJob(client, request, exportId)
    })
    enqueueReportExport(created.id)
    sendJson(response, 202, { export: mapExportJob(created) })
  }),
)

router.post(
  '/:organizationId/reports/:reportId/exports',
  requireCsrf,
  route(async (request, response) => {
    await requireAdvancedExports(request)
    const body = request.body ?? {}
    if (typeof body !== 'object' || Array.isArray(body)) {
      throw new WorkspaceInputError('Export details are invalid.')
    }
    if (Object.keys(body).some((key) => key !== 'format')) {
      throw new WorkspaceInputError('Export details contain an unsupported field.')
    }
    if (!REPORT_EXPORT_FORMATS.has(body.format)) {
      throw new WorkspaceInputError('Choose PDF, editable document, or CSV for a report export.')
    }
    const created = await withTransaction(async (client) => {
      const report = await loadReport(
        client,
        request,
        request.params.reportId,
        { lock: true },
      )
      if (report.status !== 'approved' || report.versionStatus !== 'approved') {
        throw new ReportRequestError('Only approved reports can be exported.', 409)
      }
      const exportId = randomUUID()
      await client.query(
        `INSERT INTO ngo_report_exports
          (id, organization_id, export_kind, report_id, report_version_id,
           format, fields_json, request_id, requested_by)
         VALUES ($1, $2, 'report', $3, $4, $5, '[]'::JSONB, $6, $7)`,
        [
          exportId,
          request.workspace.id,
          report.id,
          report.versionId,
          body.format,
          request.id,
          request.workspace.userId,
        ],
      )
      await writeAudit(
        client,
        request,
        'report.export_requested',
        'report_export',
        exportId,
        truncate(
          `Approved report "${report.title}" export requested as ${body.format.toUpperCase()}.`,
        ),
      )
      return loadExportJob(client, request, exportId)
    })
    enqueueReportExport(created.id)
    sendJson(response, 202, { export: mapExportJob(created) })
  }),
)

router.get(
  '/:organizationId/reports/exports/:exportId',
  route(async (request, response) => {
    const job = await loadExportJob(pool, request, request.params.exportId)
    assertExportOwnerOrAdmin(request, job)
    sendJson(response, 200, { export: mapExportJob(job) })
  }),
)

router.get(
  '/:organizationId/reports/exports/:exportId/download',
  route(async (request, response) => {
    const job = await loadExportJob(pool, request, request.params.exportId)
    assertExportOwnerOrAdmin(request, job)
    if (
      job.status === 'completed' &&
      job.expiresAt &&
      new Date(job.expiresAt) <= new Date()
    ) {
      await pool.query(
        `UPDATE ngo_report_exports
         SET status = 'expired', file_data = NULL, updated_at = NOW()
         WHERE organization_id = $1 AND id = $2 AND status = 'completed'`,
        [request.workspace.id, job.id],
      )
      throw new ReportExportError('This export has expired. Request a new export.', 410)
    }
    if (job.status === 'expired') {
      throw new ReportExportError('This export has expired. Request a new export.', 410)
    }
    if (job.status !== 'completed' || !job.hasFileData || !job.fileData) {
      throw new ReportExportError('This export is not ready for download.', 409)
    }
    await requireAdvancedExports(request)
    if (job.kind === 'report') {
      const report = await loadReport(pool, request, job.reportId)
      if (report.status === 'archived') {
        throw new ReportExportError('The report is no longer available for download.', 410)
      }
      const { rows } = await pool.query(
        `SELECT status FROM ngo_report_versions
         WHERE organization_id = $1 AND report_id = $2 AND id = $3`,
        [request.workspace.id, job.reportId, job.reportVersionId],
      )
      if (rows[0]?.status !== 'approved') {
        throw new ReportExportError(
          'The approved report version is no longer available for download.',
          410,
        )
      }
    } else {
      await requireDatasetExportAccess(
        pool,
        request,
        job.resourceType,
        job.scope ?? {},
      )
    }
    await withTransaction((client) =>
      writeAudit(
        client,
        request,
        'report.export_downloaded',
        'report_export',
        job.id,
        truncate(`Export "${job.fileName ?? 'export'}" downloaded.`),
      ),
    )
    const safeFileName = String(job.fileName ?? 'export')
      .replace(/[^a-zA-Z0-9._-]/g, '_')
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Content-Type', job.contentType ?? 'application/octet-stream')
    response.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`)
    response.setHeader('Content-Length', String(job.fileData.length))
    response.status(200).send(job.fileData)
  }),
)

router.post(
  '/:organizationId/reports/exports/:exportId/retry',
  requireCsrf,
  route(async (request, response) => {
    await requireAdvancedExports(request)
    const updated = await withTransaction(async (client) => {
      const job = await loadExportJob(
        client,
        request,
        request.params.exportId,
        { lock: true },
      )
      assertExportOwnerOrAdmin(request, job)
      if (job.status !== 'failed') {
        throw new ReportExportError('Only failed exports can be retried.', 409)
      }
      if (job.kind === 'report') {
        const report = await loadReport(client, request, job.reportId)
        if (report.status === 'archived') {
          throw new ReportExportError('The report is no longer available for export.', 410)
        }
        const { rows } = await client.query(
          `SELECT status FROM ngo_report_versions
           WHERE organization_id = $1 AND report_id = $2 AND id = $3`,
          [request.workspace.id, job.reportId, job.reportVersionId],
        )
        if (rows[0]?.status !== 'approved') {
          throw new ReportExportError('The approved report version is no longer available.', 410)
        }
      } else {
        await requireDatasetExportAccess(
          client,
          request,
          job.resourceType,
          job.scope ?? {},
        )
      }
      await client.query(
        `UPDATE ngo_report_exports
         SET status = 'queued', progress = 0, error_message = NULL,
             file_name = NULL, content_type = NULL, file_size = NULL,
             file_data = NULL, started_at = NULL, completed_at = NULL,
             expires_at = NULL, updated_at = NOW()
         WHERE organization_id = $1 AND id = $2`,
        [request.workspace.id, job.id],
      )
      await writeAudit(
        client,
        request,
        'report.export_retried',
        'report_export',
        job.id,
        truncate(`Export retry requested for "${job.kind === 'report' ? 'report' : labelize(job.resourceType)}".`),
      )
      return loadExportJob(client, request, job.id)
    })
    enqueueReportExport(updated.id)
    sendJson(response, 202, { export: mapExportJob(updated) })
  }),
)

router.get(
  '/:organizationId/reports/:reportId',
  route(async (request, response) => {
    const report = await loadReport(pool, request, request.params.reportId)
    const { rows } = await pool.query(
      `SELECT sections_json AS sections
       FROM ngo_report_templates WHERE id = $1 AND version = $2`,
      [report.templateId, report.templateVersion],
    )
    sendJson(response, 200, { report, sections: rows[0]?.sections ?? [] })
  }),
)

router.patch(
  '/:organizationId/reports/:reportId',
  requireCsrf,
  route(async (request, response) => {
    const body = request.body ?? {}
    if (
      Object.keys(body).some(
        (key) => !['title', 'content', 'evidenceIds', 'periodStart', 'periodEnd'].includes(key),
      )
    ) {
      throw new WorkspaceInputError('Report details contain an unsupported field.')
    }
    const result = await withTransaction(async (client) => {
      const report = await loadReport(
        client,
        request,
        request.params.reportId,
        { lock: true },
      )
      if (!canEditReport(request, { projectRole: report.projectRole }, report)) {
        throw new ReportRequestError('Report editing permission is required.', 403)
      }
      if (!['draft', 'returned', 'approved'].includes(report.status)) {
        throw new ReportRequestError('Reports in review cannot be edited.', 409)
      }
      const title = body.title === undefined
        ? report.title
        : typeof body.title === 'string'
          ? body.title.trim()
          : ''
      if (!title || title.length > 160) {
        throw new WorkspaceInputError('Report title must be between 1 and 160 characters.')
      }
      const periodStart = body.periodStart === undefined
        ? dateOnly(report.periodStart)
        : validateDate(body.periodStart, 'Period start')
      const periodEnd = body.periodEnd === undefined
        ? dateOnly(report.periodEnd)
        : validateDate(body.periodEnd, 'Period end')
      if (periodEnd < periodStart) {
        throw new WorkspaceInputError('Period end must be on or after period start.')
      }
      const { rows: templateRows } = await client.query(
        `SELECT sections_json AS sections, source_types AS "sourceTypes"
         FROM ngo_report_templates WHERE id = $1 AND version = $2`,
        [report.templateId, report.templateVersion],
      )
      const template = templateRows[0]
      if (!template) throw new ReportRequestError('Report template version was not found.', 409)
      const content = body.content ?? report.content
      if (
        !content ||
        typeof content !== 'object' ||
        Array.isArray(content) ||
        Object.keys(content).some((key) => key !== 'sections') ||
        !content.sections ||
        typeof content.sections !== 'object' ||
        Array.isArray(content.sections)
      ) {
        throw new WorkspaceInputError('Report section content is invalid.')
      }
      const allowedSectionIds = new Set(template.sections.map((section) => section.id))
      if (
        Object.keys(content.sections).some((id) => !allowedSectionIds.has(id)) ||
        Object.values(content.sections).some(
          (value) => typeof value !== 'string' || value.length > 8000,
        ) ||
        JSON.stringify(content).length > 50000
      ) {
        throw new WorkspaceInputError('Report section content is invalid or too large.')
      }
      let evidenceSnapshot = report.evidenceSnapshot
      if (body.evidenceIds !== undefined) {
        if (
          !Array.isArray(body.evidenceIds) ||
          body.evidenceIds.length > 100 ||
          body.evidenceIds.some((id) => !uuidPattern.test(id)) ||
          new Set(body.evidenceIds).size !== body.evidenceIds.length
        ) {
          throw new WorkspaceInputError('Selected evidence is invalid.')
        }
        evidenceSnapshot = await loadEvidence(
          client,
          request.workspace.id,
          report.projectId,
          template.sourceTypes,
          body.evidenceIds,
          periodStart,
          periodEnd,
        )
        if (evidenceSnapshot.length !== body.evidenceIds.length) {
          throw new WorkspaceInputError(
            'Some selected evidence is unavailable, outside this project, or not approved for reporting.',
          )
        }
      }
      let versionId = report.versionId
      let versionNumber = report.currentVersion
      let nextStatus = 'draft'
      if (report.status === 'approved') {
        versionNumber += 1
        versionId = randomUUID()
        await client.query(
          `INSERT INTO ngo_report_versions
            (id, organization_id, report_id, version_number, status,
             content_json, evidence_snapshot, created_by)
           VALUES ($1, $2, $3, $4, 'draft', $5::JSONB, $6::JSONB, $7)`,
          [
            versionId,
            request.workspace.id,
            report.id,
            versionNumber,
            JSON.stringify(content),
            JSON.stringify(evidenceSnapshot),
            request.workspace.userId,
          ],
        )
      } else {
        await client.query(
          `UPDATE ngo_report_versions
           SET status = 'draft', content_json = $4::JSONB,
               evidence_snapshot = $5::JSONB, updated_at = NOW()
           WHERE organization_id = $1 AND report_id = $2 AND id = $3`,
          [
            request.workspace.id,
            report.id,
            versionId,
            JSON.stringify(content),
            JSON.stringify(evidenceSnapshot),
          ],
        )
        if (report.status === 'returned') nextStatus = 'draft'
      }
      await client.query(
        `UPDATE ngo_reports
         SET title = $3, period_start = $4, period_end = $5, status = $6,
             current_version = $7, updated_by = $8, updated_at = NOW()
         WHERE organization_id = $1 AND id = $2`,
        [
          request.workspace.id,
          report.id,
          title,
          periodStart,
          periodEnd,
          nextStatus,
          versionNumber,
          request.workspace.userId,
        ],
      )
      await writeAudit(
        client,
        request,
        report.status === 'approved' ? 'report.version_created' : 'report.updated',
        'report',
        report.id,
        `Report "${title}" draft saved as version ${versionNumber}.`,
      )
      return { id: report.id, versionNumber }
    })
    sendJson(response, 200, { report: result })
  }),
)

router.post(
  '/:organizationId/reports/:reportId/submit',
  requireCsrf,
  route(async (request, response) => {
    await withTransaction(async (client) => {
      const report = await loadReport(
        client,
        request,
        request.params.reportId,
        { lock: true },
      )
      if (!canEditReport(request, { projectRole: report.projectRole }, report)) {
        throw new ReportRequestError('Report submission permission is required.', 403)
      }
      if (!['draft', 'returned'].includes(report.status)) {
        throw new ReportRequestError('Only a draft or returned report can be submitted.', 409)
      }
      const { rows } = await client.query(
        `SELECT template.sections_json AS sections,
            version.content_json AS content,
            version.evidence_snapshot AS evidence
         FROM ngo_report_versions version
         JOIN ngo_report_templates template ON template.id = $3
         WHERE version.organization_id = $1 AND version.id = $2`,
        [request.workspace.id, report.versionId, report.templateId],
      )
      const draft = rows[0]
      if (!draft) throw new ReportRequestError('Report draft was not found.', 404)
      for (const section of draft.sections) {
        if (
          section.required &&
          section.kind === 'narrative' &&
          !draft.content.sections?.[section.id]?.trim()
        ) {
          throw new WorkspaceInputError(`Complete the required section: ${section.title}.`)
        }
        if (
          section.required &&
          section.kind === 'evidence' &&
          !draft.evidence.some((source) => section.sourceTypes?.includes(source.type))
        ) {
          throw new WorkspaceInputError(
            `Select permitted evidence for the section: ${section.title}.`,
          )
        }
      }
      await client.query(
        `UPDATE ngo_report_versions
         SET status = 'in_review', submitted_at = NOW(), updated_at = NOW()
         WHERE organization_id = $1 AND id = $2`,
        [request.workspace.id, report.versionId],
      )
      await client.query(
        `UPDATE ngo_reports SET status = 'in_review', updated_by = $3, updated_at = NOW()
         WHERE organization_id = $1 AND id = $2`,
        [request.workspace.id, report.id, request.workspace.userId],
      )
      await writeAudit(
        client,
        request,
        'report.submitted',
        'report',
        report.id,
        `Report "${report.title}" submitted for review.`,
      )
    })
    sendJson(response, 200, { status: 'in_review' })
  }),
)

router.post(
  '/:organizationId/reports/:reportId/review',
  requireCsrf,
  route(async (request, response) => {
    const decision = request.body?.decision
    const comments = typeof request.body?.comments === 'string'
      ? request.body.comments.trim()
      : ''
    if (!['approved', 'returned'].includes(decision)) {
      throw new WorkspaceInputError('Choose approve or return for changes.')
    }
    if ((decision === 'returned' && !comments) || comments.length > 4000) {
      throw new WorkspaceInputError('Provide a review comment of up to 4,000 characters.')
    }
    await withTransaction(async (client) => {
      const report = await loadReport(
        client,
        request,
        request.params.reportId,
        { lock: true },
      )
      if (!canReviewReport(request, { projectRole: report.projectRole })) {
        throw new ReportRequestError('Reviewer permission is required.', 403)
      }
      if (report.createdBy === request.workspace.userId) {
        throw new ReportRequestError('Report authors cannot approve or return their own report.', 403)
      }
      if (report.status !== 'in_review') {
        throw new ReportRequestError('Only reports in review can be decided.', 409)
      }
      await client.query(
        `INSERT INTO ngo_report_reviews
          (organization_id, report_id, report_version_id, reviewer_id,
           decision, comments)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          request.workspace.id,
          report.id,
          report.versionId,
          request.workspace.userId,
          decision,
          comments || 'Approved without additional comments.',
        ],
      )
      await client.query(
        `UPDATE ngo_report_versions
         SET status = $3, approved_by = CASE WHEN $3 = 'approved' THEN $4 ELSE NULL END,
             approved_at = CASE WHEN $3 = 'approved' THEN NOW() ELSE NULL END,
             updated_at = NOW()
         WHERE organization_id = $1 AND id = $2`,
        [request.workspace.id, report.versionId, decision, request.workspace.userId],
      )
      await client.query(
        `UPDATE ngo_reports SET status = $3, updated_by = $4, updated_at = NOW()
         WHERE organization_id = $1 AND id = $2`,
        [request.workspace.id, report.id, decision, request.workspace.userId],
      )
      await writeAudit(
        client,
        request,
        `report.${decision}`,
        'report',
        report.id,
        `Report "${report.title}" ${decision === 'approved' ? 'approved' : 'returned for changes'}.`,
      )
    })
    sendJson(response, 200, { status: decision })
  }),
)

router.post(
  '/:organizationId/reports/:reportId/archive',
  requireCsrf,
  route(async (request, response) => {
    await withTransaction(async (client) => {
      const report = await loadReport(
        client,
        request,
        request.params.reportId,
        { lock: true },
      )
      if (!canEditReport(request, { projectRole: report.projectRole }, report)) {
        throw new ReportRequestError('Report editing permission is required.', 403)
      }
      if (!['draft', 'returned', 'approved'].includes(report.status)) {
        throw new ReportRequestError('Reports in review cannot be archived.', 409)
      }
      await client.query(
        `UPDATE ngo_reports SET status = 'archived', updated_by = $3, updated_at = NOW()
         WHERE organization_id = $1 AND id = $2`,
        [request.workspace.id, report.id, request.workspace.userId],
      )
      await writeAudit(
        client,
        request,
        'report.archived',
        'report',
        report.id,
        truncate(`Report "${report.title}" archived.`),
      )
    })
    sendJson(response, 200, { status: 'archived' })
  }),
)

router.get(
  '/:organizationId/reports/:reportId/download',
  route(async (request, response) => {
    const report = await loadReport(pool, request, request.params.reportId)
    if (report.status !== 'approved') {
      throw new ReportRequestError('Only approved reports can be downloaded.', 409)
    }
    const { entitlements } = await getOrganizationPlanAccess(
      pool,
      request.workspace.id,
    )
    if (entitlements.advanced_exports !== true) {
      throw new ReportRequestError('This workspace plan does not include report exports.', 403)
    }
    await withTransaction((client) =>
      writeAudit(
        client,
        request,
        'report.exported',
        'report',
        report.id,
        `Approved report "${report.title}" exported as CSV.`,
      ),
    )
    const csvValue = (value) => {
      let text = String(value ?? '')
      if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
      return `"${text.replaceAll('"', '""')}"`
    }
    const rows = [
      ['Report', report.title],
      ['Project', report.projectTitle],
      ['Period start', dateOnly(report.periodStart)],
      ['Period end', dateOnly(report.periodEnd)],
      ['Version', report.currentVersion],
      ['Status', report.status],
      [],
      ['Section', 'Narrative'],
      ...Object.entries(report.content.sections ?? {}),
      [],
      ['Evidence type', 'Evidence title', 'Status', 'Details', 'Source updated at'],
      ...report.evidenceSnapshot.map((source) => [
        source.type,
        source.title,
        source.status,
        JSON.stringify(source.details),
        source.sourceUpdatedAt,
      ]),
    ]
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Content-Type', 'text/csv; charset=utf-8')
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="report-${report.id}.csv"`,
    )
    response.send(rows.map((row) => row.map(csvValue).join(',')).join('\r\n'))
  }),
)

export default router
