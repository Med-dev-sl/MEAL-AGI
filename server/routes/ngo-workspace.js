import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { getSessionUser } from '../auth/session.js'
import { requireCsrf } from '../auth/csrf.js'
import { pool } from '../db/pool.js'
import { getOrganizationPlanAccess } from '../plans/access.js'
import {
  isWorkspaceResourceType,
  validateSubmissionAnswers,
  validateSubmissionReview,
  validateWorkspaceRecord,
  WorkspaceInputError,
} from '../workspace/modules.js'

const router = Router()
const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const reportTypes = new Set([
  'projects',
  'submissions',
  'indicators',
  'feedback',
  'actions',
])
const entitlementsByResource = {
  forms: 'custom_form_builder',
  indicators: 'indicator_dashboards',
}

class WorkspaceRequestError extends Error {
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
      if (error instanceof WorkspaceRequestError) {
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

async function attachWorkspace(request, response, next) {
  try {
    const { organizationId } = request.params
    if (!uuidPattern.test(organizationId)) {
      response.status(404).json({ error: 'Workspace was not found.' })
      return
    }
    const user = await getSessionUser(request)
    if (
      !user ||
      user.platformUserId ||
      !user.id ||
      !user.email ||
      !['admin', 'member'].includes(user.role)
    ) {
      response.status(401).json({ error: 'Organization sign-in is required.' })
      return
    }
    const { rows } = await pool.query(
      `SELECT o.id::TEXT AS id, o.status,
          c.contact_type AS "contactType"
       FROM organizations o
       JOIN organization_contacts c ON c.organization_id = o.id
       WHERE o.id = $1 AND LOWER(c.email) = LOWER($2)
         AND c.contact_type IN ('owner', 'operational')
       ORDER BY (c.contact_type = 'owner') DESC
       LIMIT 1`,
      [organizationId, user.email],
    )
    const organization = rows[0]
    if (!organization) {
      response.status(404).json({ error: 'Workspace was not found.' })
      return
    }
    if (['suspended', 'closure_scheduled', 'closed'].includes(organization.status)) {
      response.status(403).json({ error: 'This organization workspace is not available.' })
      return
    }
    request.workspace = {
      id: organization.id,
      status: organization.status,
      contactType: organization.contactType,
      userId: user.id,
      email: user.email,
      isManager: user.role === 'admin' && organization.contactType === 'owner',
    }
    next()
  } catch (error) {
    next(error)
  }
}

function requireManager(request) {
  if (!request.workspace.isManager) {
    throw new WorkspaceRequestError(
      'Workspace owner permission is required for this action.',
      403,
    )
  }
}

async function requireEntitlement(request, entitlement) {
  const plan = await getOrganizationPlanAccess(pool, request.workspace.id)
  if (plan.entitlements[entitlement] !== true) {
    throw new WorkspaceRequestError(
      'This workspace plan does not include the requested feature.',
      403,
    )
  }
}

async function writeAudit(client, request, action, resourceType, resourceId, summary) {
  await client.query(
    `INSERT INTO organization_workspace_audit_events
      (organization_id, actor_id, actor_email, action, resource_type,
       resource_id, summary, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      request.workspace.id,
      request.workspace.userId,
      request.workspace.email,
      action,
      resourceType,
      resourceId,
      summary,
      request.id,
    ],
  )
}

async function assertReference(client, organizationId, resourceType, recordId, label) {
  if (!recordId) return
  const { rowCount } = await client.query(
    `SELECT 1 FROM organization_workspace_records
     WHERE organization_id = $1 AND resource_type = $2 AND id = $3
       AND status <> 'archived'`,
    [organizationId, resourceType, recordId],
  )
  if (!rowCount) {
    throw new WorkspaceInputError(`${label} was not found in this workspace.`)
  }
}

async function withTransaction(handler) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await handler(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

router.use('/:organizationId', attachWorkspace)

router.get(
  '/:organizationId/records/:resourceType',
  route(async (request, response) => {
    const { resourceType } = request.params
    if (!isWorkspaceResourceType(resourceType)) {
      throw new WorkspaceRequestError('Workspace module was not found.', 404)
    }
    if (entitlementsByResource[resourceType]) {
      await requireEntitlement(request, entitlementsByResource[resourceType])
    }
    const values = [request.workspace.id, resourceType]
    let ownershipFilter = ''
    if (
      !request.workspace.isManager &&
      ['submissions', 'feedback'].includes(resourceType)
    ) {
      values.push(request.workspace.userId)
      ownershipFilter = 'AND created_by = $3'
    }
    if (!request.workspace.isManager && resourceType === 'people') {
      throw new WorkspaceRequestError('Workspace owner permission is required.', 403)
    }
    const { rows } = await pool.query(
      `SELECT id::TEXT AS id, resource_type AS "resourceType", title, status,
          details, created_at AS "createdAt", updated_at AS "updatedAt"
       FROM organization_workspace_records
       WHERE organization_id = $1 AND resource_type = $2
         AND status <> 'archived' ${ownershipFilter}
       ORDER BY updated_at DESC, id`,
      values,
    )
    sendJson(response, 200, { records: rows })
  }),
)

router.post(
  '/:organizationId/records/:resourceType',
  requireCsrf,
  route(async (request, response) => {
    const { resourceType } = request.params
    if (!isWorkspaceResourceType(resourceType)) {
      throw new WorkspaceRequestError('Workspace module was not found.', 404)
    }
    if (resourceType === 'submissions' || resourceType === 'feedback') {
      if (resourceType === 'submissions') {
        await requireEntitlement(request, 'custom_form_builder')
      }
    } else {
      requireManager(request)
    }
    if (entitlementsByResource[resourceType]) {
      await requireEntitlement(request, entitlementsByResource[resourceType])
    }

    const record = await withTransaction(async (client) => {
      let normalized
      if (resourceType === 'submissions') {
        const formId = request.body?.formId
        if (typeof formId !== 'string' || !uuidPattern.test(formId)) {
          throw new WorkspaceInputError('Select a published form for this submission.')
        }
        const formResult = await client.query(
          `SELECT title, details FROM organization_workspace_records
           WHERE organization_id = $1 AND resource_type = 'forms'
             AND id = $2 AND status = 'published'`,
          [request.workspace.id, formId],
        )
        const form = formResult.rows[0]
        if (!form) {
          throw new WorkspaceInputError('Select a published form in this workspace.')
        }
        const answers = validateSubmissionAnswers(
          form.details.fields,
          request.body.answers,
        )
        const projectId = form.details.projectId ?? null
        normalized = {
          title: `${form.title} submission`,
          status: 'needs_review',
          details: {
            formId,
            formTitle: form.title,
            formVersion: form.details.schemaVersion ?? 1,
            fieldSnapshot: form.details.fields,
            answers,
            qualityStatus: 'needs_review',
            qualityNote: null,
            projectId,
          },
        }
      } else {
        normalized = validateWorkspaceRecord(resourceType, request.body)
      }
      await assertReference(
        client,
        request.workspace.id,
        'projects',
        normalized.details.projectId,
        'Project',
      )
      await assertReference(
        client,
        request.workspace.id,
        'learning_reviews',
        normalized.details.reviewId,
        'Learning review',
      )
      const id = randomUUID()
      const { rows } = await client.query(
        `INSERT INTO organization_workspace_records
          (id, organization_id, resource_type, title, status, details,
           created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6::JSONB, $7, $7)
         RETURNING id::TEXT AS id, resource_type AS "resourceType", title,
           status, details, created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          id,
          request.workspace.id,
          resourceType,
          normalized.title,
          normalized.status,
          JSON.stringify(normalized.details),
          request.workspace.userId,
        ],
      )
      await writeAudit(
        client,
        request,
        'created',
        resourceType,
        id,
        `${resourceType.replaceAll('_', ' ')} record created.`,
      )
      return rows[0]
    })
    sendJson(response, 201, { record })
  }),
)

router.patch(
  '/:organizationId/records/:resourceType/:recordId',
  requireCsrf,
  route(async (request, response) => {
    const { resourceType, recordId } = request.params
    if (!isWorkspaceResourceType(resourceType) || !uuidPattern.test(recordId)) {
      throw new WorkspaceRequestError('Workspace record was not found.', 404)
    }
    requireManager(request)
    if (entitlementsByResource[resourceType]) {
      await requireEntitlement(request, entitlementsByResource[resourceType])
    }

    const record = await withTransaction(async (client) => {
      const currentResult = await client.query(
        `SELECT id, title, status, details FROM organization_workspace_records
         WHERE organization_id = $1 AND resource_type = $2 AND id = $3
         FOR UPDATE`,
        [request.workspace.id, resourceType, recordId],
      )
      const current = currentResult.rows[0]
      if (!current) {
        throw new WorkspaceRequestError('Workspace record was not found.', 404)
      }

      let normalized
      if (resourceType === 'submissions') {
        const reviewed = validateSubmissionReview(request.body, current.details)
        normalized = {
          title: current.title,
          status: reviewed.status,
          details: reviewed.details,
        }
      } else {
        normalized = validateWorkspaceRecord(resourceType, request.body, {
          currentTitle: current.title,
          currentStatus: current.status,
          currentDetails: current.details,
        })
      }
      await assertReference(
        client,
        request.workspace.id,
        'projects',
        normalized.details.projectId,
        'Project',
      )
      await assertReference(
        client,
        request.workspace.id,
        'learning_reviews',
        normalized.details.reviewId,
        'Learning review',
      )
      if (
        resourceType === 'forms' &&
        JSON.stringify(normalized.details.fields) !==
          JSON.stringify(current.details.fields)
      ) {
        normalized.details.schemaVersion = (current.details.schemaVersion ?? 1) + 1
        normalized.status = 'draft'
      }
      const { rows } = await client.query(
        `UPDATE organization_workspace_records
         SET title = $4, status = $5, details = $6::JSONB,
           updated_by = $7, updated_at = NOW()
         WHERE organization_id = $1 AND resource_type = $2 AND id = $3
         RETURNING id::TEXT AS id, resource_type AS "resourceType", title,
           status, details, created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          request.workspace.id,
          resourceType,
          recordId,
          normalized.title,
          normalized.status,
          JSON.stringify(normalized.details),
          request.workspace.userId,
        ],
      )
      await writeAudit(
        client,
        request,
        'updated',
        resourceType,
        recordId,
        `${resourceType.replaceAll('_', ' ')} record updated.`,
      )
      return rows[0]
    })
    sendJson(response, 200, { record })
  }),
)

router.get(
  '/:organizationId/settings',
  route(async (request, response) => {
    const { rows } = await pool.query(
      `SELECT o.id::TEXT AS id, o.display_name AS "displayName",
          o.legal_name AS "legalName", o.country, o.status,
          o.created_at AS "createdAt", o.updated_at AS "updatedAt",
          COALESCE(b.primary_color, '#43266B') AS "primaryColor",
          COALESCE(b.accent_color, '#DF896C') AS "accentColor",
          b.logo_updated_at AS "logoUpdatedAt",
          (b.logo_data IS NOT NULL) AS "hasLogo"
       FROM organizations o
       LEFT JOIN organization_branding b ON b.organization_id = o.id
       WHERE o.id = $1`,
      [request.workspace.id],
    )
    const { rows: contacts } = await pool.query(
      `SELECT contact_type AS type, name, email
       FROM organization_contacts WHERE organization_id = $1
       ORDER BY CASE contact_type WHEN 'owner' THEN 0 ELSE 1 END`,
      [request.workspace.id],
    )
    sendJson(response, 200, { settings: rows[0], contacts })
  }),
)

router.put(
  '/:organizationId/settings',
  requireCsrf,
  route(async (request, response) => {
    requireManager(request)
    const body = request.body
    const allowed = new Set([
      'displayName',
      'legalName',
      'country',
      'primaryColor',
      'accentColor',
    ])
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).some((key) => !allowed.has(key))
    ) {
      throw new WorkspaceInputError('Organization settings contain an unsupported field.')
    }
    const displayName =
      typeof body.displayName === 'string' ? body.displayName.trim() : ''
    const legalName =
      body.legalName === null || body.legalName === ''
        ? null
        : typeof body.legalName === 'string'
          ? body.legalName.trim() || null
          : undefined
    const country = typeof body.country === 'string' ? body.country.trim() : ''
    const primaryColor =
      typeof body.primaryColor === 'string' ? body.primaryColor.trim().toUpperCase() : ''
    const accentColor =
      typeof body.accentColor === 'string' ? body.accentColor.trim().toUpperCase() : ''
    if (
      !displayName ||
      displayName.length > 120 ||
      legalName === undefined ||
      (legalName && legalName.length > 160) ||
      !country ||
      country.length > 100 ||
      !/^#[\da-f]{6}$/i.test(primaryColor) ||
      !/^#[\da-f]{6}$/i.test(accentColor)
    ) {
      throw new WorkspaceInputError('Organization settings are invalid.')
    }

    const settings = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `UPDATE organizations
         SET display_name = $2, legal_name = $3, country = $4, updated_at = NOW()
         WHERE id = $1
         RETURNING id::TEXT AS id, display_name AS "displayName",
           legal_name AS "legalName", country, status, updated_at AS "updatedAt"`,
        [request.workspace.id, displayName, legalName, country],
      )
      await client.query(
        `INSERT INTO organization_branding
          (organization_id, primary_color, accent_color)
         VALUES ($1, $2, $3)
         ON CONFLICT (organization_id)
         DO UPDATE SET primary_color = EXCLUDED.primary_color,
           accent_color = EXCLUDED.accent_color, updated_at = NOW()`,
        [request.workspace.id, primaryColor, accentColor],
      )
      await writeAudit(
        client,
        request,
        'updated',
        'settings',
        null,
        'Organization settings updated.',
      )
      return { ...rows[0], primaryColor, accentColor }
    })
    sendJson(response, 200, { settings })
  }),
)

router.get(
  '/:organizationId/audit',
  route(async (request, response) => {
    requireManager(request)
    const { rows } = await pool.query(
      `SELECT action, resource_type AS "resourceType", summary,
          actor_email AS "actorEmail", occurred_at AS "occurredAt"
       FROM organization_workspace_audit_events
       WHERE organization_id = $1
       UNION ALL
       SELECT p.action, p.resource_type AS "resourceType", p.action AS summary,
          u.email AS "actorEmail", p.occurred_at AS "occurredAt"
       FROM platform_audit_events p
       JOIN users u ON u.id = p.actor_id
       WHERE p.resource_type = 'organization' AND p.resource_id = $1
       ORDER BY "occurredAt" DESC
       LIMIT 250`,
      [request.workspace.id],
    )
    sendJson(response, 200, { events: rows })
  }),
)

router.get(
  '/:organizationId/reports/summary',
  route(async (request, response) => {
    const { rows } = await pool.query(
      `SELECT resource_type AS "resourceType", status,
          COUNT(*)::INTEGER AS count
       FROM organization_workspace_records
       WHERE organization_id = $1 AND status <> 'archived'
       GROUP BY resource_type, status
       ORDER BY resource_type, status`,
      [request.workspace.id],
    )
    const counts = Object.fromEntries(
      rows.map(({ resourceType, status, count }) => [
        `${resourceType}.${status}`,
        count,
      ]),
    )
    sendJson(response, 200, { counts, generatedAt: new Date().toISOString() })
  }),
)

router.get(
  '/:organizationId/reports/export',
  route(async (request, response) => {
    requireManager(request)
    const resourceType =
      typeof request.query.type === 'string' ? request.query.type : ''
    if (!reportTypes.has(resourceType)) {
      throw new WorkspaceRequestError('Choose a supported report type.', 400)
    }
    await requireEntitlement(request, 'advanced_exports')
    const { rows } = await pool.query(
      `SELECT title, status, details, created_at AS "createdAt"
       FROM organization_workspace_records
       WHERE organization_id = $1 AND resource_type = $2
         AND status <> 'archived'
       ORDER BY created_at DESC`,
      [request.workspace.id, resourceType],
    )
    const csvValue = (value) => {
      let text = String(value ?? '')
      if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
      return `"${text.replaceAll('"', '""')}"`
    }
    const columns = {
      projects: ['title', 'status', 'location', 'lead', 'sector', 'startDate', 'endDate'],
      submissions: ['title', 'status', 'formTitle', 'qualityStatus', 'createdAt'],
      indicators: ['title', 'status', 'unit', 'baseline', 'target', 'currentValue'],
      feedback: ['title', 'status', 'category', 'confidential'],
      actions: ['title', 'status', 'assignee', 'dueDate', 'priority'],
    }[resourceType]
    const lines = [
      columns.map(csvValue).join(','),
      ...rows.map((row) =>
        columns
          .map((column) =>
            csvValue(
              column === 'title' || column === 'status'
                ? row[column]
                : column === 'createdAt'
                  ? row.createdAt.toISOString()
                  : row.details[column],
            ),
          )
          .join(','),
      ),
    ]
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Content-Type', 'text/csv; charset=utf-8')
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${resourceType}-report.csv"`,
    )
    response.send(lines.join('\r\n'))
  }),
)

export default router
