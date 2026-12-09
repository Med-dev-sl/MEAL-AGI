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
  validateProjectLocations,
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
      if (error.code === '23505') {
        response.status(409).json({ error: 'A project with this code already exists in this organization.' })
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
          c.contact_type AS "contactType", member.role AS "workspaceRole"
       FROM organizations o
       LEFT JOIN organization_contacts c
         ON c.organization_id = o.id AND LOWER(c.email) = LOWER($2)
       LEFT JOIN organization_workspace_members member
         ON member.organization_id = o.id AND member.user_id = $3
          AND member.status = 'active'
       WHERE o.id = $1
         AND (
           c.contact_type IN ('owner', 'operational')
           OR member.id IS NOT NULL
         )
       ORDER BY (c.contact_type = 'owner') DESC
       LIMIT 1`,
      [organizationId, user.email, user.id],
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
      workspaceRole: organization.workspaceRole ??
        (user.role === 'admin' && organization.contactType === 'owner'
          ? 'organization_admin'
          : 'field_officer'),
      isManager:
        (user.role === 'admin' && organization.contactType === 'owner') ||
        organization.workspaceRole === 'organization_admin',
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

function requireTeamManager(request) {
  if (!request.workspace.isManager && request.workspace.workspaceRole !== 'meal_admin') {
    throw new WorkspaceRequestError('Organization administrator permission is required to manage project assignments.', 403)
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

async function requireProjectRecordWrite(client, workspace, resourceType, details) {
  const projectId = details?.projectId
  if (!projectId) {
    if (!workspace.isManager && !['organization_admin', 'meal_admin'].includes(workspace.workspaceRole)) {
      throw new WorkspaceRequestError('Assign the record to a project before managing it.', 403)
    }
    return null
  }
  return requireProjectAccess(client, workspace, projectId, { write: true })
}

async function insertProjectLocations(client, request, projectId, locations) {
  for (const location of locations) {
    await client.query(
      `INSERT INTO organization_workspace_project_locations
        (id, organization_id, project_id, label, country, admin_hierarchy,
         latitude, longitude, precision, source_provider, is_primary,
         created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6::JSONB, $7, $8, $9, 'manual', $10, $11, $11)`,
      [
        randomUUID(),
        request.workspace.id,
        projectId,
        location.label,
        location.country,
        JSON.stringify(location.adminHierarchy),
        location.latitude,
        location.longitude,
        location.precision,
        location.isPrimary,
        request.workspace.userId,
      ],
    )
  }
}

async function getProjectMembership(client, workspace, projectId) {
  const { rows } = await client.query(
    `SELECT membership.id::TEXT AS id,
        membership.project_role AS "projectRole",
        member.role AS "workspaceRole",
        membership.scope
     FROM organization_workspace_project_memberships membership
     JOIN organization_workspace_members member
       ON member.organization_id = membership.organization_id
      AND member.id = membership.member_id
     WHERE membership.organization_id = $1 AND membership.project_id = $2
       AND member.user_id = $3 AND member.status = 'active'
       AND membership.status = 'active'
     LIMIT 1`,
    [workspace.id, projectId, workspace.userId],
  )
  return rows[0] ?? null
}

async function requireProjectAccess(
  client,
  workspace,
  projectId,
  { write = false, allowClosed = false } = {},
) {
  const isWorkspaceManager =
    workspace.isManager ||
    ['organization_admin', 'meal_admin'].includes(workspace.workspaceRole)
  let membership = null
  if (!isWorkspaceManager) {
    membership = await getProjectMembership(client, workspace, projectId)
    if (!membership) {
      throw new WorkspaceRequestError('Project was not found.', 404)
    }
    if (write && !['project_manager', 'meal_admin'].includes(membership.projectRole)) {
      throw new WorkspaceRequestError('Project manager permission is required.', 403)
    }
  }
  if (write && !allowClosed) {
    const { rows } = await client.query(
      `SELECT status FROM organization_workspace_records
       WHERE organization_id = $1 AND id = $2 AND resource_type = 'projects'
       FOR UPDATE`,
      [workspace.id, projectId],
    )
    if (!rows[0]) throw new WorkspaceRequestError('Project was not found.', 404)
    if (['completed', 'cancelled', 'archived'].includes(rows[0].status)) {
      throw new WorkspaceRequestError('This project is read-only. Restore or reopen it before making changes.', 409)
    }
  }
  return membership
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
  '/:organizationId/members',
  route(async (request, response) => {
    requireTeamManager(request)
    const { rows } = await pool.query(
      `SELECT member.id::TEXT AS id, member.role, member.status,
          member.created_at AS "createdAt", users.email,
          COALESCE(owner_contact.name, operational_contact.name, users.email) AS name
       FROM organization_workspace_members member
       JOIN users ON users.id = member.user_id
       LEFT JOIN organization_contacts owner_contact
         ON owner_contact.organization_id = member.organization_id
        AND owner_contact.contact_type = 'owner'
        AND LOWER(owner_contact.email) = LOWER(users.email)
       LEFT JOIN organization_contacts operational_contact
         ON operational_contact.organization_id = member.organization_id
        AND operational_contact.contact_type = 'operational'
        AND LOWER(operational_contact.email) = LOWER(users.email)
       WHERE member.organization_id = $1 AND member.status = 'active'
       ORDER BY name, users.email`,
      [request.workspace.id],
    )
    sendJson(response, 200, { members: rows })
  }),
)

router.patch(
  '/:organizationId/projects/:projectId',
  requireCsrf,
  route(async (request, response) => {
    const { projectId } = request.params
    if (!uuidPattern.test(projectId)) {
      throw new WorkspaceRequestError('Project was not found.', 404)
    }
    const updatedProject = await withTransaction(async (client) => {
      await requireProjectAccess(client, request.workspace, projectId, { write: true })
      const { rows } = await client.query(
        `SELECT title, status, details, updated_at AS "updatedAt"
         FROM organization_workspace_records
         WHERE organization_id = $1 AND id = $2 AND resource_type = 'projects'
         FOR UPDATE`,
        [request.workspace.id, projectId],
      )
      const current = rows[0]
      if (!current) throw new WorkspaceRequestError('Project was not found.', 404)
      if (
        request.body?.expectedUpdatedAt &&
        new Date(request.body.expectedUpdatedAt).getTime() !==
          new Date(current.updatedAt).getTime()
      ) {
        throw new WorkspaceRequestError('This project changed since you opened it. Reload and try again.', 409)
      }
      const normalized = validateWorkspaceRecord('projects', {
        title: request.body?.title,
        status: current.status,
        details: request.body?.details,
      }, {
        currentTitle: current.title,
        currentStatus: current.status,
        currentDetails: current.details,
      })
      const { rows: managers } = await client.query(
        `SELECT COALESCE(contact.name, users.email) AS name
         FROM organization_workspace_project_memberships assignment
         JOIN organization_workspace_members member
           ON member.organization_id = assignment.organization_id
          AND member.id = assignment.member_id
         JOIN users ON users.id = member.user_id
         LEFT JOIN organization_contacts contact
           ON contact.organization_id = member.organization_id
          AND LOWER(contact.email) = LOWER(users.email)
         WHERE assignment.organization_id = $1 AND assignment.project_id = $2
           AND assignment.project_role = 'project_manager'
           AND assignment.status = 'active' AND member.status = 'active'
         ORDER BY assignment.created_at, assignment.id LIMIT 1`,
        [request.workspace.id, projectId],
      )
      if (managers[0]) normalized.details.accountableManager = managers[0].name
      if (
        current.status !== 'draft' &&
        normalized.details.code !== current.details.code
      ) {
        const reason = typeof request.body?.codeCorrectionReason === 'string'
          ? request.body.codeCorrectionReason.trim()
          : ''
        if (reason.length < 5 || reason.length > 500) {
          throw new WorkspaceInputError('Changing an activated project code requires a correction reason of 5–500 characters.')
        }
        await writeAudit(
          client,
          request,
          'project.code.corrected',
          'projects',
          projectId,
          `Project code correction: ${reason.slice(0, 150)}`,
        )
      }
      const { rows: duplicate } = await client.query(
        `SELECT 1 FROM organization_workspace_records
         WHERE organization_id = $1 AND resource_type = 'projects'
           AND UPPER(details->>'code') = UPPER($2) AND id <> $3`,
        [request.workspace.id, normalized.details.code, projectId],
      )
      if (duplicate.length) {
        throw new WorkspaceRequestError('A project with this code already exists in this organization.', 409)
      }
      const { rows: updated } = await client.query(
        `UPDATE organization_workspace_records
         SET title = $3, details = $4::JSONB, updated_by = $5, updated_at = NOW()
         WHERE organization_id = $1 AND id = $2 AND resource_type = 'projects'
         RETURNING id::TEXT AS id, title, status, details,
           created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          request.workspace.id,
          projectId,
          normalized.title,
          JSON.stringify(normalized.details),
          request.workspace.userId,
        ],
      )
      await client.query(
        `UPDATE organization_workspace_project_locations
         SET status = 'removed', is_primary = FALSE, updated_by = $3,
           updated_at = NOW()
         WHERE organization_id = $1 AND project_id = $2 AND status = 'active'`,
        [request.workspace.id, projectId, request.workspace.userId],
      )
      await insertProjectLocations(
        client,
        request,
        projectId,
        normalized.details.locations,
      )
      await writeAudit(
        client,
        request,
        'project.updated',
        'projects',
        projectId,
        'Project metadata updated.',
      )
      return updated[0]
    })
    sendJson(response, 200, { project: updatedProject })
  }),
)

router.post(
  '/:organizationId/members',
  requireCsrf,
  route(async (request, response) => {
    requireManager(request)
    const email = typeof request.body?.email === 'string'
      ? request.body.email.trim().toLowerCase()
      : ''
    const role = request.body?.role
    const roles = [
      'organization_admin',
      'meal_admin',
      'project_manager',
      'field_officer',
      'reviewer',
      'read_only_viewer',
    ]
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !roles.includes(role)) {
      throw new WorkspaceInputError('Enter an existing organization account and choose a valid workspace role.')
    }

    const member = await withTransaction(async (client) => {
      const { rows: users } = await client.query(
        `SELECT id, role FROM users WHERE LOWER(email) = $1 LIMIT 2`,
        [email],
      )
      if (users.length !== 1 || !['admin', 'member'].includes(users[0].role)) {
        throw new WorkspaceInputError('This email does not belong to an existing organization account.')
      }
      const userId = users[0].id
      const { rows } = await client.query(
        `INSERT INTO organization_workspace_members
          (id, organization_id, user_id, role, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $5)
         ON CONFLICT (organization_id, user_id)
         DO UPDATE SET role = EXCLUDED.role, status = 'active',
           updated_by = EXCLUDED.updated_by, updated_at = NOW()
         RETURNING id::TEXT AS id, role, status, created_at AS "createdAt"`,
        [randomUUID(), request.workspace.id, userId, role, request.workspace.userId],
      )
      await writeAudit(
        client,
        request,
        'member.assigned',
        'organization_member',
        rows[0].id,
        `Workspace role ${role.replaceAll('_', ' ')} assigned.`,
      )
      return { ...rows[0], email }
    })
    sendJson(response, 201, { member })
  }),
)

router.delete(
  '/:organizationId/members/:memberId',
  requireCsrf,
  route(async (request, response) => {
    requireManager(request)
    const { memberId } = request.params
    if (!uuidPattern.test(memberId)) {
      throw new WorkspaceRequestError('Workspace member was not found.', 404)
    }
    const result = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `UPDATE organization_workspace_members member
         SET status = 'revoked', updated_by = $3, updated_at = NOW()
         FROM users
         WHERE member.organization_id = $1 AND member.id = $2
           AND member.user_id = users.id AND member.status = 'active'
           AND NOT EXISTS (
             SELECT 1 FROM organization_contacts contact
             WHERE contact.organization_id = member.organization_id
               AND LOWER(contact.email) = LOWER(users.email)
               AND contact.contact_type = 'owner'
           )
         RETURNING member.id::TEXT AS id, users.email`,
        [request.workspace.id, memberId, request.workspace.userId],
      )
      if (!rows[0]) {
        throw new WorkspaceRequestError('Workspace member was not found or cannot be revoked.', 404)
      }
      await client.query(
        `UPDATE organization_workspace_project_memberships
         SET status = 'revoked', updated_at = NOW()
         WHERE organization_id = $1 AND member_id = $2 AND status = 'active'`,
        [request.workspace.id, memberId],
      )
      await writeAudit(
        client,
        request,
        'member.revoked',
        'organization_member',
        memberId,
        'Workspace member access revoked.',
      )
      return rows[0]
    })
    sendJson(response, 200, { member: result })
  }),
)

router.get(
  '/:organizationId/projects',
  route(async (request, response) => {
    const q = typeof request.query.q === 'string' ? request.query.q.trim().slice(0, 120) : ''
    const status = typeof request.query.status === 'string' ? request.query.status : ''
    const country = typeof request.query.country === 'string' ? request.query.country.trim().slice(0, 100) : ''
    const sector = typeof request.query.sector === 'string' ? request.query.sector.trim().slice(0, 120) : ''
    const manager = typeof request.query.manager === 'string' ? request.query.manager.trim().slice(0, 254) : ''
    const partner = typeof request.query.partner === 'string' ? request.query.partner.trim().slice(0, 160) : ''
    const startAfter = typeof request.query.startAfter === 'string' ? request.query.startAfter : ''
    const endBefore = typeof request.query.endBefore === 'string' ? request.query.endBefore : ''
    const sort = typeof request.query.sort === 'string' ? request.query.sort : 'recent'
    const sortColumns = {
      name: 'record.title ASC, record.id',
      start_date: "record.details->>'startDate' ASC NULLS LAST, record.title",
      end_date: "record.details->>'endDate' ASC NULLS LAST, record.title",
      status: 'record.status, record.title',
      recent: 'record.updated_at DESC, record.id',
    }
    if (status && !['draft', 'active', 'on_hold', 'completed', 'cancelled', 'archived'].includes(status)) {
      throw new WorkspaceRequestError('Project status filter is invalid.', 400)
    }
    if (
      (startAfter && !/^\d{4}-\d{2}-\d{2}$/.test(startAfter)) ||
      (endBefore && !/^\d{4}-\d{2}-\d{2}$/.test(endBefore))
    ) {
      throw new WorkspaceRequestError('Project date filter is invalid.', 400)
    }
    if (!sortColumns[sort]) {
      throw new WorkspaceRequestError('Project sort order is invalid.', 400)
    }
    const page = Math.max(1, Math.min(Number.parseInt(request.query.page, 10) || 1, 10000))
    const pageSize = Math.max(1, Math.min(Number.parseInt(request.query.pageSize, 10) || 20, 100))
    const values = [request.workspace.id]
    const filters = [
      "record.organization_id = $1",
      "record.resource_type = 'projects'",
    ]
    if (!request.workspace.isManager && request.workspace.workspaceRole !== 'meal_admin') {
      values.push(request.workspace.userId)
      filters.push(`EXISTS (
        SELECT 1 FROM organization_workspace_project_memberships membership
        JOIN organization_workspace_members member
          ON member.organization_id = membership.organization_id
         AND member.id = membership.member_id
        WHERE membership.organization_id = record.organization_id
          AND membership.project_id = record.id
          AND membership.status = 'active' AND member.status = 'active'
          AND member.user_id = $${values.length}
      )`)
    }
    if (status) {
      values.push(status)
      filters.push(`record.status = $${values.length}`)
    }
    if (country) {
      values.push(country)
      filters.push(`LOWER(record.details->>'country') = LOWER($${values.length})`)
    }
    if (sector) {
      values.push(sector)
      filters.push(`LOWER(record.details->>'sector') = LOWER($${values.length})`)
    }
    if (manager) {
      values.push(manager)
      filters.push(`EXISTS (
        SELECT 1 FROM organization_workspace_project_memberships assignment
        JOIN organization_workspace_members member
          ON member.organization_id = assignment.organization_id
         AND member.id = assignment.member_id
        JOIN users ON users.id = member.user_id
        WHERE assignment.organization_id = record.organization_id
          AND assignment.project_id = record.id
          AND assignment.project_role = 'project_manager'
          AND assignment.status = 'active' AND member.status = 'active'
          AND LOWER(users.email) = LOWER($${values.length})
      )`)
    }
    if (partner) {
      values.push(`%${partner}%`)
      filters.push(`EXISTS (
        SELECT 1 FROM organization_workspace_project_partners assignment
        JOIN organization_workspace_records partner_record
          ON partner_record.organization_id = assignment.organization_id
         AND partner_record.id = assignment.partner_record_id
         AND partner_record.resource_type = 'partners'
        WHERE assignment.organization_id = record.organization_id
          AND assignment.project_id = record.id AND assignment.status = 'active'
          AND partner_record.title ILIKE $${values.length}
      )`)
    }
    if (startAfter) {
      values.push(startAfter)
      filters.push(`record.details->>'startDate' >= $${values.length}`)
    }
    if (endBefore) {
      values.push(endBefore)
      filters.push(`record.details->>'endDate' <= $${values.length}`)
    }
    if (q) {
      values.push(`%${q}%`)
      const index = values.length
      filters.push(`(
        record.title ILIKE $${index}
        OR record.details->>'code' ILIKE $${index}
        OR record.details->>'grantReference' ILIKE $${index}
        OR record.details->>'donor' ILIKE $${index}
        OR record.details->>'location' ILIKE $${index}
        OR record.details->>'country' ILIKE $${index}
        OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(record.details->'locations') = 'array'
              THEN record.details->'locations' ELSE '[]'::JSONB END
          ) location
          WHERE location->>'label' ILIKE $${index}
        )
      )`)
    }
    const where = filters.join(' AND ')
    const { rows: countRows } = await pool.query(
      `SELECT COUNT(*)::INTEGER AS total FROM organization_workspace_records record
       WHERE ${where}`,
      values,
    )
    const total = countRows[0]?.total ?? 0
    const statusValues = [request.workspace.id]
    const visibilityFilter = [
      'record.organization_id = $1',
      "record.resource_type = 'projects'",
    ]
    if (!request.workspace.isManager && request.workspace.workspaceRole !== 'meal_admin') {
      statusValues.push(request.workspace.userId)
      visibilityFilter.push(`EXISTS (
        SELECT 1 FROM organization_workspace_project_memberships membership
        JOIN organization_workspace_members member
          ON member.organization_id = membership.organization_id
         AND member.id = membership.member_id
        WHERE membership.organization_id = record.organization_id
          AND membership.project_id = record.id
          AND membership.status = 'active' AND member.status = 'active'
          AND member.user_id = $2
      )`)
    }
    const { rows: statusRows } = await pool.query(
      `SELECT record.status, COUNT(*)::INTEGER AS count
       FROM organization_workspace_records record
       WHERE ${visibilityFilter.join(' AND ')}
       GROUP BY record.status`,
       statusValues,
    )
    const pageValues = [...values, pageSize, (page - 1) * pageSize]
    const { rows } = await pool.query(
      `SELECT record.id::TEXT AS id, record.title, record.status, record.details,
          record.created_at AS "createdAt", record.updated_at AS "updatedAt",
          COALESCE((
            SELECT COUNT(*)::INTEGER FROM organization_workspace_project_partners partner
            WHERE partner.organization_id = record.organization_id
              AND partner.project_id = record.id AND partner.status = 'active'
          ), 0) AS "partnerCount",
          COALESCE((
            SELECT COUNT(*)::INTEGER FROM organization_workspace_project_memberships membership
            WHERE membership.organization_id = record.organization_id
              AND membership.project_id = record.id AND membership.status = 'active'
          ), 0) AS "memberCount"
       FROM organization_workspace_records record
       WHERE ${where}
       ORDER BY ${sortColumns[sort]}
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      pageValues,
    )
    sendJson(response, 200, {
      projects: rows,
      page,
      pageSize,
      total,
      pageCount: Math.ceil(total / pageSize),
      statusCounts: Object.fromEntries(statusRows.map((item) => [item.status, item.count])),
    })
  }),
)

router.get(
  '/:organizationId/projects/:projectId',
  route(async (request, response) => {
    const { projectId } = request.params
    if (!uuidPattern.test(projectId)) {
      throw new WorkspaceRequestError('Project was not found.', 404)
    }
    await requireProjectAccess(pool, request.workspace, projectId)
    const { rows } = await pool.query(
      `SELECT id::TEXT AS id, title, status, details,
          created_at AS "createdAt", updated_at AS "updatedAt"
       FROM organization_workspace_records
       WHERE organization_id = $1 AND id = $2 AND resource_type = 'projects'`,
      [request.workspace.id, projectId],
    )
    const project = rows[0]
    if (!project) throw new WorkspaceRequestError('Project was not found.', 404)
    const { rows: summaryRows } = await pool.query(
      `SELECT resource_type AS "resourceType", status, COUNT(*)::INTEGER AS count
       FROM organization_workspace_records record
       WHERE record.organization_id = $1 AND record.status <> 'archived'
         AND (
           (record.resource_type = 'forms' AND record.details->>'projectId' = $2)
           OR (record.resource_type = 'indicators' AND record.details->>'projectId' = $2)
           OR (record.resource_type = 'submissions' AND record.details->>'projectId' = $2)
           OR (record.resource_type = 'feedback' AND record.details->>'projectId' = $2)
           OR (record.resource_type = 'learning_reviews' AND record.details->>'projectId' = $2)
           OR (record.resource_type = 'actions' AND record.details->>'projectId' = $2)
         )
       GROUP BY resource_type, status
       ORDER BY resource_type, status`,
      [request.workspace.id, projectId],
    )
    const { rows: locations } = await pool.query(
      `SELECT id::TEXT AS id, label, country, admin_hierarchy AS "adminHierarchy",
          latitude, longitude, precision, source_provider AS "sourceProvider",
          source_reference AS "sourceReference", is_primary AS "isPrimary"
       FROM organization_workspace_project_locations
       WHERE organization_id = $1 AND project_id = $2 AND status = 'active'
       ORDER BY is_primary DESC, label, id`,
      [request.workspace.id, projectId],
    )
    const membership = await getProjectMembership(pool, request.workspace, projectId)
    sendJson(response, 200, {
      project: { ...project, locations },
      projectRole: request.workspace.isManager
        ? request.workspace.workspaceRole
        : membership?.projectRole ?? null,
      summary: Object.fromEntries(
        summaryRows.map((item) => [`${item.resourceType}.${item.status}`, item.count]),
      ),
    })
  }),
)

router.post(
  '/:organizationId/projects/:projectId/status',
  requireCsrf,
  route(async (request, response) => {
    const { projectId } = request.params
    const toStatus = request.body?.status
    const reason = typeof request.body?.reason === 'string'
      ? request.body.reason.trim()
      : ''
    const allowedStatuses = ['active', 'on_hold', 'completed', 'cancelled', 'archived']
    if (!uuidPattern.test(projectId) || !allowedStatuses.includes(toStatus)) {
      throw new WorkspaceInputError('Choose a valid project status.')
    }
    if (reason.length > 1000) {
      throw new WorkspaceInputError('Status change reason must be no more than 1000 characters.')
    }
    const result = await withTransaction(async (client) => {
      await requireProjectAccess(
        client,
        request.workspace,
        projectId,
        { write: true, allowClosed: true },
      )
      const { rows } = await client.query(
        `SELECT status, details, updated_at AS "updatedAt"
         FROM organization_workspace_records
         WHERE organization_id = $1 AND id = $2 AND resource_type = 'projects'
         FOR UPDATE`,
        [request.workspace.id, projectId],
      )
      const project = rows[0]
      if (!project) throw new WorkspaceRequestError('Project was not found.', 404)
      const transitions = {
        draft: ['active', 'cancelled', 'archived'],
        active: ['on_hold', 'completed', 'cancelled'],
        on_hold: ['active', 'completed', 'cancelled'],
        completed: ['active', 'archived'],
        cancelled: ['archived'],
        archived: ['active'],
      }
      if (!transitions[project.status]?.includes(toStatus)) {
        throw new WorkspaceRequestError(
          `A project cannot move from ${project.status} to ${toStatus}.`,
          409,
        )
      }
      if (
        ['on_hold', 'completed', 'cancelled', 'archived'].includes(toStatus) &&
        reason.length < 5
      ) {
        throw new WorkspaceInputError('Provide a reason of at least 5 characters for this status change.')
      }
      if (
        ['on_hold', 'completed'].includes(toStatus) &&
        typeof request.body?.allowNewSubmissions !== 'boolean'
      ) {
        throw new WorkspaceInputError('Choose whether this project may accept submissions during closeout or pause.')
      }
      if (
        ['on_hold', 'completed', 'cancelled', 'archived'].includes(toStatus) &&
        request.body?.confirmNoPendingOfflineData !== true
      ) {
        throw new WorkspaceInputError('Confirm field-device data is synchronized before changing this project status.')
      }
      if (
        toStatus === 'active' &&
        ['completed', 'archived'].includes(project.status) &&
        reason.length < 5
      ) {
        throw new WorkspaceInputError('Provide a reason of at least 5 characters to reopen or restore this project.')
      }

      if (toStatus === 'active' && project.status === 'draft') {
        const { rowCount } = await client.query(
          `SELECT 1
           FROM organization_workspace_project_memberships assignment
           JOIN organization_workspace_members member
             ON member.organization_id = assignment.organization_id
            AND member.id = assignment.member_id
           WHERE assignment.organization_id = $1 AND assignment.project_id = $2
             AND assignment.project_role = 'project_manager'
             AND assignment.status = 'active' AND member.status = 'active'
           LIMIT 1`,
          [request.workspace.id, projectId],
        )
        if (!rowCount) {
          throw new WorkspaceRequestError(
            'Assign an active project manager before activating this project.',
            409,
          )
        }
      }

      const impactResult = await client.query(
        `SELECT
          COUNT(*) FILTER (
            WHERE resource_type = 'forms' AND status = 'published'
          )::INTEGER AS "publishedForms",
          COUNT(*) FILTER (
            WHERE resource_type = 'submissions'
              AND status IN ('submitted', 'needs_review')
          )::INTEGER AS "pendingSubmissions",
          COUNT(*) FILTER (
            WHERE resource_type = 'actions'
              AND status IN ('open', 'in_progress', 'blocked')
          )::INTEGER AS "openActions"
         FROM organization_workspace_records
         WHERE organization_id = $1 AND status <> 'archived'
           AND details->>'projectId' = $2`,
        [request.workspace.id, projectId],
      )
      const impact = impactResult.rows[0]
      const hasImpact = Object.values(impact).some((count) => count > 0)
      if (
        hasImpact &&
        ['on_hold', 'completed', 'cancelled', 'archived'].includes(toStatus) &&
        request.body?.confirmImpact !== true
      ) {
        return { needsConfirmation: true, impact }
      }
      const allowNewSubmissions =
        ['on_hold', 'completed'].includes(toStatus)
          ? request.body.allowNewSubmissions
          : toStatus === 'active'

      await client.query(
        `UPDATE organization_workspace_records
         SET status = $3,
           details = jsonb_set(details, '{allowNewSubmissions}', to_jsonb($4::BOOLEAN), TRUE),
           updated_by = $5, updated_at = NOW()
         WHERE organization_id = $1 AND id = $2 AND resource_type = 'projects'`,
        [
          request.workspace.id,
          projectId,
          toStatus,
          allowNewSubmissions,
          request.workspace.userId,
        ],
      )
      await client.query(
        `INSERT INTO organization_workspace_project_status_events
          (organization_id, project_id, from_status, to_status, reason, actor_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          request.workspace.id,
          projectId,
          project.status,
          toStatus,
          reason || null,
          request.workspace.userId,
        ],
      )
      await writeAudit(
        client,
        request,
        'project.status.changed',
        'projects',
        projectId,
        `Project status changed from ${project.status} to ${toStatus}${reason ? `: ${reason.slice(0, 120)}` : '.'}`,
      )
      return {
        needsConfirmation: false,
        project: { id: projectId, status: toStatus },
        impact,
      }
    })
    if (result.needsConfirmation) {
      sendJson(response, 409, {
        error: 'Confirm the impact before changing this project status.',
        requiresConfirmation: true,
        impact: result.impact,
      })
      return
    }
    sendJson(response, 200, result)
  }),
)

router.get(
  '/:organizationId/projects/:projectId/history',
  route(async (request, response) => {
    const { projectId } = request.params
    if (!uuidPattern.test(projectId)) {
      throw new WorkspaceRequestError('Project was not found.', 404)
    }
    await requireProjectAccess(pool, request.workspace, projectId)
    const { rows } = await pool.query(
      `SELECT action, summary, actor_email AS "actorEmail", occurred_at AS "occurredAt"
       FROM organization_workspace_audit_events
       WHERE organization_id = $1 AND resource_id = $2
       UNION ALL
       SELECT 'status_changed' AS action,
          COALESCE(reason, 'Project status changed from ' || COALESCE(from_status, 'new')
            || ' to ' || to_status) AS summary,
          users.email AS "actorEmail", event.occurred_at AS "occurredAt"
       FROM organization_workspace_project_status_events event
       JOIN users ON users.id = event.actor_id
       WHERE event.organization_id = $1 AND event.project_id = $2
       ORDER BY "occurredAt" DESC LIMIT 250`,
      [request.workspace.id, projectId],
    )
    sendJson(response, 200, { events: rows })
  }),
)

router.post(
  '/:organizationId/projects/:projectId/locations',
  requireCsrf,
  route(async (request, response) => {
    const { projectId } = request.params
    if (!uuidPattern.test(projectId)) {
      throw new WorkspaceRequestError('Project was not found.', 404)
    }
    const { rows } = await pool.query(
      `SELECT details->>'country' AS country
       FROM organization_workspace_records
       WHERE organization_id = $1 AND id = $2 AND resource_type = 'projects'`,
      [request.workspace.id, projectId],
    )
    if (!rows[0]) throw new WorkspaceRequestError('Project was not found.', 404)
    const [location] = validateProjectLocations([request.body], rows[0].country)
    const saved = await withTransaction(async (client) => {
      await requireProjectAccess(client, request.workspace, projectId, { write: true })
      if (location.isPrimary) {
        await client.query(
          `UPDATE organization_workspace_project_locations
           SET is_primary = FALSE, updated_by = $3, updated_at = NOW()
           WHERE organization_id = $1 AND project_id = $2 AND status = 'active'`,
          [request.workspace.id, projectId, request.workspace.userId],
        )
      }
      const { rows: inserted } = await client.query(
        `INSERT INTO organization_workspace_project_locations
          (id, organization_id, project_id, label, country, admin_hierarchy,
           latitude, longitude, precision, source_provider, is_primary,
           created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6::JSONB, $7, $8, $9, 'manual', $10, $11, $11)
         RETURNING id::TEXT AS id, label, country,
           admin_hierarchy AS "adminHierarchy", latitude, longitude,
           precision, source_provider AS "sourceProvider",
           is_primary AS "isPrimary"`,
        [
          randomUUID(),
          request.workspace.id,
          projectId,
          location.label,
          location.country,
          JSON.stringify(location.adminHierarchy),
          location.latitude,
          location.longitude,
          location.precision,
          location.isPrimary,
          request.workspace.userId,
        ],
      )
      await writeAudit(
        client,
        request,
        'project.location.added',
        'projects',
        projectId,
        'Project location added.',
      )
      return inserted[0]
    })
    sendJson(response, 201, { location: saved })
  }),
)

router.patch(
  '/:organizationId/projects/:projectId/locations/:locationId',
  requireCsrf,
  route(async (request, response) => {
    const { projectId, locationId } = request.params
    if (!uuidPattern.test(projectId) || !uuidPattern.test(locationId)) {
      throw new WorkspaceRequestError('Project location was not found.', 404)
    }
    const saved = await withTransaction(async (client) => {
      await requireProjectAccess(client, request.workspace, projectId, { write: true })
      const { rows: currentRows } = await client.query(
        `SELECT location.*, project.details->>'country' AS project_country
         FROM organization_workspace_project_locations location
         JOIN organization_workspace_records project
           ON project.organization_id = location.organization_id
          AND project.id = location.project_id AND project.resource_type = 'projects'
         WHERE location.organization_id = $1 AND location.project_id = $2
           AND location.id = $3 AND location.status = 'active'
         FOR UPDATE OF location`,
        [request.workspace.id, projectId, locationId],
      )
      const current = currentRows[0]
      if (!current) throw new WorkspaceRequestError('Project location was not found.', 404)
      const candidate = {
        label: request.body?.label ?? current.label,
        country: request.body?.country ?? current.country,
        adminHierarchy: request.body?.adminHierarchy ?? current.admin_hierarchy,
        latitude: request.body?.latitude === undefined ? current.latitude : request.body.latitude,
        longitude: request.body?.longitude === undefined ? current.longitude : request.body.longitude,
        precision: request.body?.precision ?? current.precision,
        isPrimary: request.body?.isPrimary ?? current.is_primary,
      }
      const [location] = validateProjectLocations([candidate], current.project_country)
      if (location.isPrimary) {
        await client.query(
          `UPDATE organization_workspace_project_locations
           SET is_primary = FALSE, updated_by = $3, updated_at = NOW()
           WHERE organization_id = $1 AND project_id = $2 AND status = 'active'`,
          [request.workspace.id, projectId, request.workspace.userId],
        )
      }
      const { rows } = await client.query(
        `UPDATE organization_workspace_project_locations
         SET label = $4, country = $5, admin_hierarchy = $6::JSONB,
           latitude = $7, longitude = $8, precision = $9,
           is_primary = $10, updated_by = $11, updated_at = NOW()
         WHERE organization_id = $1 AND project_id = $2 AND id = $3
         RETURNING id::TEXT AS id, label, country,
           admin_hierarchy AS "adminHierarchy", latitude, longitude,
           precision, source_provider AS "sourceProvider",
           is_primary AS "isPrimary"`,
        [
          request.workspace.id,
          projectId,
          locationId,
          location.label,
          location.country,
          JSON.stringify(location.adminHierarchy),
          location.latitude,
          location.longitude,
          location.precision,
          location.isPrimary,
          request.workspace.userId,
        ],
      )
      await writeAudit(
        client,
        request,
        'project.location.updated',
        'projects',
        projectId,
        'Project location updated.',
      )
      return rows[0]
    })
    sendJson(response, 200, { location: saved })
  }),
)

router.delete(
  '/:organizationId/projects/:projectId/locations/:locationId',
  requireCsrf,
  route(async (request, response) => {
    const { projectId, locationId } = request.params
    if (!uuidPattern.test(projectId) || !uuidPattern.test(locationId)) {
      throw new WorkspaceRequestError('Project location was not found.', 404)
    }
    await withTransaction(async (client) => {
      await requireProjectAccess(client, request.workspace, projectId, { write: true })
      const { rows: currentRows } = await client.query(
        `SELECT is_primary AS "wasPrimary"
         FROM organization_workspace_project_locations
         WHERE organization_id = $1 AND project_id = $2 AND id = $3
           AND status = 'active'
         FOR UPDATE`,
        [request.workspace.id, projectId, locationId],
      )
      if (!currentRows[0]) {
        throw new WorkspaceRequestError('Project location was not found.', 404)
      }
      const { rows } = await client.query(
        `UPDATE organization_workspace_project_locations
         SET status = 'removed', is_primary = FALSE, updated_by = $4,
           updated_at = NOW()
         WHERE organization_id = $1 AND project_id = $2 AND id = $3
           AND status = 'active'
         RETURNING id`,
        [request.workspace.id, projectId, locationId, request.workspace.userId],
      )
      if (!rows[0]) throw new WorkspaceRequestError('Project location was not found.', 404)
      if (currentRows[0].wasPrimary) {
        await client.query(
          `UPDATE organization_workspace_project_locations
           SET is_primary = TRUE, updated_by = $3, updated_at = NOW()
           WHERE id = (
             SELECT id FROM organization_workspace_project_locations
             WHERE organization_id = $1 AND project_id = $2 AND status = 'active'
             ORDER BY created_at, id LIMIT 1
           )`,
          [request.workspace.id, projectId, request.workspace.userId],
        )
      }
      await writeAudit(
        client,
        request,
        'project.location.removed',
        'projects',
        projectId,
        'Project location removed.',
      )
    })
    sendJson(response, 200, { locationId, status: 'removed' })
  }),
)

router.get(
  '/:organizationId/projects/:projectId/members',
  route(async (request, response) => {
    const { projectId } = request.params
    if (!uuidPattern.test(projectId)) {
      throw new WorkspaceRequestError('Project was not found.', 404)
    }
    await requireProjectAccess(pool, request.workspace, projectId)
    const { rows } = await pool.query(
      `SELECT assignment.id::TEXT AS id, assignment.project_role AS "projectRole",
          assignment.scope, assignment.status, member.id::TEXT AS "memberId",
          member.role AS "workspaceRole", users.email, users.email AS name
       FROM organization_workspace_project_memberships assignment
       JOIN organization_workspace_members member
         ON member.organization_id = assignment.organization_id
        AND member.id = assignment.member_id
       JOIN users ON users.id = member.user_id
       WHERE assignment.organization_id = $1 AND assignment.project_id = $2
         AND assignment.status = 'active' AND member.status = 'active'
       ORDER BY users.email`,
      [request.workspace.id, projectId],
    )
    let available = []
    if (request.workspace.isManager || request.workspace.workspaceRole === 'meal_admin') {
      const { rows } = await pool.query(
        `SELECT member.id::TEXT AS id, member.role, users.email,
            users.email AS name
         FROM organization_workspace_members member
         JOIN users ON users.id = member.user_id
         WHERE member.organization_id = $1 AND member.status = 'active'
         ORDER BY users.email`,
        [request.workspace.id],
      )
      available = rows
    }
    sendJson(response, 200, { members: rows, availableMembers: available })
  }),
)

router.post(
  '/:organizationId/projects/:projectId/members',
  requireCsrf,
  route(async (request, response) => {
    const { projectId } = request.params
    if (!uuidPattern.test(projectId)) {
      throw new WorkspaceRequestError('Project was not found.', 404)
    }
    requireTeamManager(request)
    const roles = ['project_manager', 'meal_admin', 'field_officer', 'reviewer', 'read_only_viewer']
    if (!uuidPattern.test(request.body?.memberId) || !roles.includes(request.body?.projectRole)) {
      throw new WorkspaceInputError('Choose an active workspace member and a project role.')
    }
    const assignment = await withTransaction(async (client) => {
      await requireProjectAccess(client, request.workspace, projectId, { write: true })
      const { rows: memberRows } = await client.query(
        `SELECT COALESCE(contact.name, users.email) AS name
         FROM organization_workspace_members member
         JOIN users ON users.id = member.user_id
         LEFT JOIN organization_contacts contact
           ON contact.organization_id = member.organization_id
          AND LOWER(contact.email) = LOWER(users.email)
         WHERE member.organization_id = $1 AND member.id = $2
           AND member.status = 'active'
         ORDER BY (contact.contact_type = 'owner') DESC NULLS LAST
         LIMIT 1`,
        [request.workspace.id, request.body.memberId],
      )
      if (!memberRows[0]) {
        throw new WorkspaceInputError('Workspace member was not found.')
      }
      const { rows: existingRows } = await client.query(
        `SELECT project_role AS "projectRole"
         FROM organization_workspace_project_memberships
         WHERE organization_id = $1 AND project_id = $2
           AND member_id = $3 AND status = 'active'`,
        [request.workspace.id, projectId, request.body.memberId],
      )
      if (
        existingRows[0]?.projectRole === 'project_manager' &&
        request.body.projectRole !== 'project_manager'
      ) {
        const { rows: managerCountRows } = await client.query(
          `SELECT COUNT(*)::INTEGER AS count
           FROM organization_workspace_project_memberships
           WHERE organization_id = $1 AND project_id = $2
             AND project_role = 'project_manager' AND status = 'active'`,
          [request.workspace.id, projectId],
        )
        if (managerCountRows[0]?.count <= 1) {
          throw new WorkspaceRequestError('Assign another project manager before changing this member role.', 409)
        }
      }
      const { rows } = await client.query(
        `INSERT INTO organization_workspace_project_memberships
          (id, organization_id, project_id, member_id, project_role, scope, assigned_by)
         SELECT $1, $2, $3, member.id, $5, $6::JSONB, $7
         FROM organization_workspace_members member
         JOIN organization_workspace_records project
           ON project.organization_id = member.organization_id
          AND project.id = $3 AND project.resource_type = 'projects'
         WHERE member.organization_id = $2 AND member.id = $4
           AND member.status = 'active'
         ON CONFLICT (organization_id, project_id, member_id)
           WHERE status = 'active'
         DO UPDATE SET project_role = EXCLUDED.project_role,
           scope = EXCLUDED.scope, assigned_by = EXCLUDED.assigned_by,
           updated_at = NOW()
         RETURNING id::TEXT AS id, member_id::TEXT AS "memberId",
           project_role AS "projectRole", scope`,
        [
          randomUUID(),
          request.workspace.id,
          projectId,
          request.body.memberId,
          request.body.projectRole,
          JSON.stringify(request.body.scope && typeof request.body.scope === 'object'
            ? request.body.scope
            : {}),
          request.workspace.userId,
        ],
      )
      if (!rows[0]) throw new WorkspaceInputError('Workspace member or project was not found.')
      if (request.body.projectRole === 'project_manager') {
        await client.query(
          `UPDATE organization_workspace_records
           SET details = jsonb_set(details, '{accountableManager}', to_jsonb($3::TEXT), TRUE),
             updated_by = $4, updated_at = NOW()
           WHERE organization_id = $1 AND id = $2 AND resource_type = 'projects'`,
          [
            request.workspace.id,
            projectId,
            memberRows[0].name,
            request.workspace.userId,
          ],
        )
      }
      await writeAudit(
        client,
        request,
        'project.member.assigned',
        'projects',
        projectId,
        `Project role ${request.body.projectRole.replaceAll('_', ' ')} assigned.`,
      )
      return rows[0]
    })
    sendJson(response, 201, { assignment })
  }),
)

router.delete(
  '/:organizationId/projects/:projectId/members/:assignmentId',
  requireCsrf,
  route(async (request, response) => {
    const { projectId, assignmentId } = request.params
    if (!uuidPattern.test(projectId) || !uuidPattern.test(assignmentId)) {
      throw new WorkspaceRequestError('Project assignment was not found.', 404)
    }
    requireTeamManager(request)
    await withTransaction(async (client) => {
      await requireProjectAccess(client, request.workspace, projectId, { write: true })
      const { rows: assignmentRows } = await client.query(
        `SELECT project_role AS "projectRole"
         FROM organization_workspace_project_memberships
         WHERE organization_id = $1 AND project_id = $2 AND id = $3
           AND status = 'active'
         FOR UPDATE`,
        [request.workspace.id, projectId, assignmentId],
      )
      if (!assignmentRows[0]) {
        throw new WorkspaceRequestError('Project assignment was not found.', 404)
      }
      if (assignmentRows[0].projectRole === 'project_manager') {
        const { rows: managerCountRows } = await client.query(
          `SELECT COUNT(*)::INTEGER AS count
           FROM organization_workspace_project_memberships
           WHERE organization_id = $1 AND project_id = $2
             AND project_role = 'project_manager' AND status = 'active'`,
          [request.workspace.id, projectId],
        )
        if (managerCountRows[0]?.count <= 1) {
          throw new WorkspaceRequestError('Assign another project manager before revoking this assignment.', 409)
        }
      }
      const { rowCount } = await client.query(
        `UPDATE organization_workspace_project_memberships
         SET status = 'revoked', updated_at = NOW()
         WHERE organization_id = $1 AND project_id = $2 AND id = $3
           AND status = 'active'`,
        [request.workspace.id, projectId, assignmentId],
      )
      if (!rowCount) throw new WorkspaceRequestError('Project assignment was not found.', 404)
      await writeAudit(
        client,
        request,
        'project.member.revoked',
        'projects',
        projectId,
        'Project member assignment revoked.',
      )
    })
    sendJson(response, 200, { assignmentId, status: 'revoked' })
  }),
)

router.get(
  '/:organizationId/projects/:projectId/partners',
  route(async (request, response) => {
    const { projectId } = request.params
    if (!uuidPattern.test(projectId)) {
      throw new WorkspaceRequestError('Project was not found.', 404)
    }
    await requireProjectAccess(pool, request.workspace, projectId)
    const { rows } = await pool.query(
      `SELECT assignment.id::TEXT AS id, assignment.scope, assignment.status,
          partner.id::TEXT AS "partnerId", partner.title,
          partner.details AS "partnerDetails"
       FROM organization_workspace_project_partners assignment
       JOIN organization_workspace_records partner
         ON partner.organization_id = assignment.organization_id
        AND partner.id = assignment.partner_record_id
        AND partner.resource_type = 'partners'
       WHERE assignment.organization_id = $1 AND assignment.project_id = $2
         AND assignment.status = 'active'
       ORDER BY partner.title`,
      [request.workspace.id, projectId],
    )
    const { rows: available } = await pool.query(
      `SELECT id::TEXT AS id, title FROM organization_workspace_records
       WHERE organization_id = $1 AND resource_type = 'partners'
         AND status <> 'archived' ORDER BY title`,
      [request.workspace.id],
    )
    sendJson(response, 200, { partners: rows, availablePartners: available })
  }),
)

router.post(
  '/:organizationId/projects/:projectId/partners',
  requireCsrf,
  route(async (request, response) => {
    const { projectId } = request.params
    const partnerId = request.body?.partnerId
    if (!uuidPattern.test(projectId) || !uuidPattern.test(partnerId)) {
      throw new WorkspaceInputError('Choose a valid project and partner.')
    }
    requireTeamManager(request)
    const assignment = await withTransaction(async (client) => {
      await requireProjectAccess(client, request.workspace, projectId, { write: true })
      const { rows } = await client.query(
        `INSERT INTO organization_workspace_project_partners
          (id, organization_id, project_id, partner_record_id, scope, assigned_by)
         SELECT $1, $2, project.id, partner.id, $5::JSONB, $6
         FROM organization_workspace_records project
         JOIN organization_workspace_records partner
           ON partner.organization_id = project.organization_id
          AND partner.id = $4 AND partner.resource_type = 'partners'
          AND partner.status <> 'archived'
         WHERE project.organization_id = $2 AND project.id = $3
           AND project.resource_type = 'projects'
         ON CONFLICT (organization_id, project_id, partner_record_id)
           WHERE status = 'active'
         DO UPDATE SET scope = EXCLUDED.scope, assigned_by = EXCLUDED.assigned_by,
           updated_at = NOW()
         RETURNING id::TEXT AS id, partner_record_id::TEXT AS "partnerId", scope`,
        [
          randomUUID(),
          request.workspace.id,
          projectId,
          partnerId,
          JSON.stringify(request.body.scope && typeof request.body.scope === 'object'
            ? request.body.scope
            : {}),
          request.workspace.userId,
        ],
      )
      if (!rows[0]) throw new WorkspaceInputError('Project or partner was not found in this workspace.')
      await writeAudit(
        client,
        request,
        'project.partner.assigned',
        'projects',
        projectId,
        'Partner assigned to project.',
      )
      return rows[0]
    })
    sendJson(response, 201, { assignment })
  }),
)

router.delete(
  '/:organizationId/projects/:projectId/partners/:assignmentId',
  requireCsrf,
  route(async (request, response) => {
    const { projectId, assignmentId } = request.params
    if (!uuidPattern.test(projectId) || !uuidPattern.test(assignmentId)) {
      throw new WorkspaceRequestError('Project partner assignment was not found.', 404)
    }
    requireTeamManager(request)
    await withTransaction(async (client) => {
      await requireProjectAccess(client, request.workspace, projectId, { write: true })
      const { rowCount } = await client.query(
        `UPDATE organization_workspace_project_partners
         SET status = 'revoked', updated_at = NOW()
         WHERE organization_id = $1 AND project_id = $2 AND id = $3
           AND status = 'active'`,
        [request.workspace.id, projectId, assignmentId],
      )
      if (!rowCount) throw new WorkspaceRequestError('Project partner assignment was not found.', 404)
      await writeAudit(
        client,
        request,
        'project.partner.revoked',
        'projects',
        projectId,
        'Project partner assignment revoked.',
      )
    })
    sendJson(response, 200, { assignmentId, status: 'revoked' })
  }),
)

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
      (
        resourceType === 'feedback' ||
        (resourceType === 'submissions' &&
          request.workspace.workspaceRole !== 'meal_admin')
      )
    ) {
      values.push(request.workspace.userId)
      ownershipFilter = resourceType === 'submissions'
        ? `AND (
          created_by = $3 OR (
            details->>'projectId' IS NOT NULL AND EXISTS (
              SELECT 1 FROM organization_workspace_project_memberships membership
              JOIN organization_workspace_members member
                ON member.organization_id = membership.organization_id
               AND member.id = membership.member_id
              WHERE membership.organization_id = organization_workspace_records.organization_id
                AND membership.project_id::TEXT = organization_workspace_records.details->>'projectId'
                AND membership.status = 'active' AND member.status = 'active'
                AND member.user_id = $3
                AND membership.project_role IN ('project_manager', 'reviewer', 'meal_admin')
            )
          )
        )`
        : 'AND created_by = $3'
    }
    if (
      !request.workspace.isManager &&
      request.workspace.workspaceRole !== 'meal_admin' &&
      ['forms', 'indicators', 'learning_reviews', 'actions', 'submissions', 'feedback'].includes(resourceType)
    ) {
      if (['forms', 'indicators', 'learning_reviews', 'actions'].includes(resourceType)) {
        values.push(request.workspace.userId)
        ownershipFilter += ` AND details->>'projectId' IS NOT NULL AND EXISTS (
          SELECT 1 FROM organization_workspace_project_memberships membership
          JOIN organization_workspace_members member
            ON member.organization_id = membership.organization_id
           AND member.id = membership.member_id
          WHERE membership.organization_id = organization_workspace_records.organization_id
            AND membership.project_id::TEXT = organization_workspace_records.details->>'projectId'
            AND membership.status = 'active' AND member.status = 'active'
            AND member.user_id = $${values.length}
        )`
      } else {
        values.push(request.workspace.userId)
        ownershipFilter += ` AND (
          details->>'projectId' IS NULL OR EXISTS (
            SELECT 1 FROM organization_workspace_project_memberships membership
            JOIN organization_workspace_members member
              ON member.organization_id = membership.organization_id
             AND member.id = membership.member_id
            WHERE membership.organization_id = organization_workspace_records.organization_id
              AND membership.project_id::TEXT = organization_workspace_records.details->>'projectId'
              AND membership.status = 'active' AND member.status = 'active'
              AND member.user_id = $${values.length}
          )
        )`
      }
    }
    if (
      resourceType === 'projects' &&
      !request.workspace.isManager &&
      request.workspace.workspaceRole !== 'meal_admin'
    ) {
      values.push(request.workspace.userId)
      ownershipFilter = `AND EXISTS (
        SELECT 1 FROM organization_workspace_project_memberships membership
        JOIN organization_workspace_members member
          ON member.organization_id = membership.organization_id
         AND member.id = membership.member_id
        WHERE membership.organization_id = organization_workspace_records.organization_id
          AND membership.project_id = organization_workspace_records.id
          AND membership.status = 'active' AND member.status = 'active'
          AND member.user_id = $${values.length}
      )`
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
    } else if (
      !['forms', 'indicators', 'learning_reviews', 'actions'].includes(resourceType)
    ) {
      requireManager(request)
    }
    if (entitlementsByResource[resourceType]) {
      await requireEntitlement(request, entitlementsByResource[resourceType])
    }

    const record = await withTransaction(async (client) => {
      let normalized
      let projectManagerMemberId = null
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
        if (projectId) {
          const projectResult = await client.query(
            `SELECT status, details->>'allowNewSubmissions' AS "allowNewSubmissions"
             FROM organization_workspace_records
             WHERE organization_id = $1 AND id = $2 AND resource_type = 'projects'`,
            [request.workspace.id, projectId],
          )
          const project = projectResult.rows[0]
          if (!project) {
            throw new WorkspaceInputError('The selected form is linked to a missing project.')
          }
          if (
            !['active', 'on_hold', 'completed'].includes(project.status) ||
            project.allowNewSubmissions !== 'true'
          ) {
            throw new WorkspaceRequestError('This project is not accepting new submissions.', 409)
          }
          await requireProjectAccess(client, request.workspace, projectId)
        }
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
        if (resourceType === 'projects') {
          projectManagerMemberId = request.body?.managerMemberId
          if (!uuidPattern.test(projectManagerMemberId ?? '')) {
            throw new WorkspaceInputError('Assign an accountable project manager from this workspace before saving.')
          }
          normalized = validateWorkspaceRecord('projects', {
            title: request.body?.title,
            status: request.body?.status,
            details: request.body?.details,
          })
        } else {
          normalized = validateWorkspaceRecord(resourceType, request.body)
        }
      }
      if (resourceType === 'projects') {
        if (normalized.status !== 'draft') {
          throw new WorkspaceInputError('New projects must be saved as drafts and activated separately.')
        }
        const { rows: managers } = await client.query(
          `SELECT COALESCE(contact.name, users.email) AS name
           FROM organization_workspace_members member
           JOIN users ON users.id = member.user_id
           LEFT JOIN organization_contacts contact
             ON contact.organization_id = member.organization_id
            AND LOWER(contact.email) = LOWER(users.email)
           WHERE member.organization_id = $1 AND member.id = $2
             AND member.status = 'active'
           ORDER BY (contact.contact_type = 'owner') DESC NULLS LAST
           LIMIT 1`,
          [request.workspace.id, projectManagerMemberId],
        )
        if (!managers[0]) {
          throw new WorkspaceInputError('The selected project manager is not an active workspace member.')
        }
        normalized.details.accountableManager = managers[0].name
        const duplicate = await client.query(
          `SELECT 1 FROM organization_workspace_records
           WHERE organization_id = $1 AND resource_type = 'projects'
             AND UPPER(details->>'code') = UPPER($2)`,
          [request.workspace.id, normalized.details.code],
        )
        if (duplicate.rowCount) {
          throw new WorkspaceRequestError('A project with this code already exists in this organization.', 409)
        }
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
        ['forms', 'indicators', 'learning_reviews', 'actions'].includes(resourceType)
      ) {
        await requireProjectRecordWrite(
          client,
          request.workspace,
          resourceType,
          normalized.details,
        )
      } else if (
        ['submissions', 'feedback'].includes(resourceType) &&
        normalized.details.projectId
      ) {
        await requireProjectAccess(
          client,
          request.workspace,
          normalized.details.projectId,
        )
      }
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
      if (resourceType === 'projects') {
        await insertProjectLocations(
          client,
          request,
          id,
          normalized.details.locations,
        )
        await client.query(
          `INSERT INTO organization_workspace_project_memberships
            (id, organization_id, project_id, member_id, project_role,
             assigned_by)
           VALUES ($1, $2, $3, $4, 'project_manager', $5)`,
          [
            randomUUID(),
            request.workspace.id,
            id,
            projectManagerMemberId,
            request.workspace.userId,
          ],
        )
      }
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
    if (
      !['forms', 'indicators', 'learning_reviews', 'actions', 'submissions'].includes(resourceType)
    ) {
      requireManager(request)
    }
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
      if (
        resourceType === 'projects' &&
        ['completed', 'cancelled', 'archived'].includes(current.status)
      ) {
        throw new WorkspaceRequestError('This project is read-only. Reopen or restore it before making changes.', 409)
      }
      if (['forms', 'indicators', 'learning_reviews', 'actions'].includes(resourceType)) {
        await requireProjectRecordWrite(
          client,
          request.workspace,
          resourceType,
          current.details,
        )
      } else if (resourceType === 'submissions' && current.details.projectId) {
        const membership = await requireProjectAccess(
          client,
          request.workspace,
          current.details.projectId,
        )
        if (
          !request.workspace.isManager &&
          request.workspace.workspaceRole !== 'meal_admin' &&
          !['project_manager', 'reviewer', 'meal_admin'].includes(membership?.projectRole)
        ) {
          throw new WorkspaceRequestError('Reviewer permission is required for this submission.', 403)
        }
      } else if (resourceType === 'submissions' && !request.workspace.isManager) {
        throw new WorkspaceRequestError('Workspace owner permission is required to review an unassigned submission.', 403)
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
      if (resourceType === 'projects') {
        if (normalized.status !== current.status) {
          throw new WorkspaceInputError('Use the project status workflow to change a project lifecycle status.')
        }
        if (
          current.status !== 'draft' &&
          normalized.details.code !== current.details.code
        ) {
          throw new WorkspaceInputError('Project codes are immutable after activation.')
        }
        const duplicate = await client.query(
          `SELECT 1 FROM organization_workspace_records
           WHERE organization_id = $1 AND resource_type = 'projects'
             AND UPPER(details->>'code') = UPPER($2) AND id <> $3`,
          [request.workspace.id, normalized.details.code, recordId],
        )
        if (duplicate.rowCount) {
          throw new WorkspaceRequestError('A project with this code already exists in this organization.', 409)
        }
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
      if (resourceType === 'projects') {
        await client.query(
          `UPDATE organization_workspace_project_locations
           SET status = 'removed', is_primary = FALSE, updated_by = $3,
             updated_at = NOW()
           WHERE organization_id = $1 AND project_id = $2 AND status = 'active'`,
          [request.workspace.id, recordId, request.workspace.userId],
        )
        await insertProjectLocations(
          client,
          request,
          recordId,
          normalized.details.locations,
        )
      }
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
    const values = [request.workspace.id]
    let accessFilter = ''
    if (
      !request.workspace.isManager &&
      !['organization_admin', 'meal_admin'].includes(request.workspace.workspaceRole)
    ) {
      values.push(request.workspace.userId)
      accessFilter = `AND (
        (
          resource_type = 'projects'
          AND EXISTS (
            SELECT 1 FROM organization_workspace_project_memberships membership
            JOIN organization_workspace_members member
              ON member.organization_id = membership.organization_id
             AND member.id = membership.member_id
            WHERE membership.organization_id = organization_workspace_records.organization_id
              AND membership.project_id = organization_workspace_records.id
              AND membership.status = 'active' AND member.status = 'active'
              AND member.user_id = $2
          )
        )
        OR (
          details->>'projectId' IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM organization_workspace_project_memberships membership
            JOIN organization_workspace_members member
              ON member.organization_id = membership.organization_id
             AND member.id = membership.member_id
            WHERE membership.organization_id = organization_workspace_records.organization_id
              AND membership.project_id::TEXT = organization_workspace_records.details->>'projectId'
              AND membership.status = 'active' AND member.status = 'active'
              AND member.user_id = $2
          )
        )
        OR (
          details->>'projectId' IS NULL
          AND resource_type IN ('submissions', 'feedback')
          AND created_by = $2
        )
      )`
    }
    const { rows } = await pool.query(
      `SELECT resource_type AS "resourceType", status,
          COUNT(*)::INTEGER AS count
       FROM organization_workspace_records
       WHERE organization_id = $1 AND status <> 'archived'
         ${accessFilter}
       GROUP BY resource_type, status
       ORDER BY resource_type, status`,
      values,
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
    await withTransaction((client) =>
      writeAudit(
        client,
        request,
        'report.exported',
        resourceType,
        null,
        `${resourceType.replaceAll('_', ' ')} CSV report exported.`,
      ),
    )
    const csvValue = (value) => {
      let text = String(value ?? '')
      if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
      return `"${text.replaceAll('"', '""')}"`
    }
    const columns = {
      projects: [
        'code',
        'title',
        'status',
        'summary',
        'country',
        'sector',
        'accountableManager',
        'startDate',
        'endDate',
        'donor',
        'grantReference',
        'primaryLocation',
      ],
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
                : column === 'primaryLocation'
                  ? row.details.locations?.find((location) => location.isPrimary)?.label ??
                    row.details.location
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
