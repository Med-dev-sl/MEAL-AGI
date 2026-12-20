import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import multer from 'multer'
import rateLimit from 'express-rate-limit'
import { requireCsrf } from '../auth/csrf.js'
import { requireSuperadmin } from '../auth/session.js'
import {
  generateTemporaryPassword,
  hashPassword,
  organizationInitialPassword,
} from '../auth/password.js'
import { pool } from '../db/pool.js'

const router = Router()
const logoLimit = 2 * 1024 * 1024
const logoTypes = new Set(['image/png', 'image/jpeg', 'image/webp'])
const organizationStatuses = new Set([
  'pending_setup',
  'active',
  'suspended',
  'closure_scheduled',
  'closed',
])
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const colorPattern = /^#[\da-f]{6}$/i
const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const sortColumns = {
  name: 'o.display_name',
  created: 'o.created_at',
  status: 'o.status',
  country: 'o.country',
}
const organizationCreateRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Organization creation limit reached. Try again later.' },
})

class OrganizationInputError extends Error {}
class LogoInputError extends Error {}

const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: logoLimit, files: 1, fields: 0 },
  fileFilter(_request, file, callback) {
    if (!logoTypes.has(file.mimetype)) {
      callback(new LogoInputError('Use a PNG, JPEG, or WebP logo image.'))
      return
    }
    callback(null, true)
  },
})

function parseOrganizationInput(body, { includePlanVersion = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new OrganizationInputError('Organization details are required.')
  }

  const allowedFields = new Set([
    'displayName',
    'legalName',
    'country',
    'owner',
    'operationalContact',
    'primaryColor',
    'accentColor',
  ])
  if (includePlanVersion) allowedFields.add('planVersionId')
  if (Object.keys(body).some((field) => !allowedFields.has(field))) {
    throw new OrganizationInputError('Organization details contain an unsupported field.')
  }

  const readText = (value, label, maxLength, required = true) => {
    if (value === undefined && !required) return undefined
    if (typeof value !== 'string') {
      throw new OrganizationInputError(`${label} is required.`)
    }
    const text = value.trim()
    if ((!text && required) || text.length > maxLength) {
      throw new OrganizationInputError(
        `${label} must be ${required ? 'provided and ' : ''}no more than ${maxLength} characters.`,
      )
    }
    return text || null
  }

  const readContact = (value, label) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new OrganizationInputError(`${label} details are required.`)
    }
    const name = readText(value.name, `${label} name`, 120)
    const email = readText(value.email, `${label} email`, 254).toLowerCase()
    if (!emailPattern.test(email)) {
      throw new OrganizationInputError(`${label} email is invalid.`)
    }
    return { name, email }
  }

  const readColor = (value, label, fallback) => {
    if (value === undefined) return fallback
    const color = readText(value, label, 7)
    if (!colorPattern.test(color)) {
      throw new OrganizationInputError(`${label} must be a six-digit hex color.`)
    }
    return color.toUpperCase()
  }

  const planVersionId = body.planVersionId
  if (
    includePlanVersion &&
    (typeof planVersionId !== 'string' || !uuidPattern.test(planVersionId))
  ) {
    throw new OrganizationInputError('Select an active organization plan.')
  }

  return {
    displayName: readText(body.displayName, 'Organization name', 120),
    legalName: readText(body.legalName, 'Legal name', 160, false),
    country: readText(body.country, 'Country', 100),
    owner: readContact(body.owner, 'Owner'),
    operationalContact: readContact(
      body.operationalContact,
      'Operational contact',
    ),
    ...(includePlanVersion ? { planVersionId } : {}),
    primaryColor: readColor(body.primaryColor, 'Primary color', '#43266B'),
    accentColor: readColor(body.accentColor, 'Accent color', '#DF896C'),
  }
}

function sendInputError(error, response) {
  if (!(error instanceof OrganizationInputError)) return false
  response.status(400).json({ error: error.message })
  return true
}

function organizationSlug(name, id) {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 42)
  return `${base || 'organization'}-${id.slice(0, 8)}`
}

function toOrganizationMetadata(input) {
  return {
    displayName: input.displayName,
    legalName: input.legalName,
    country: input.country,
    primaryColor: input.primaryColor,
    accentColor: input.accentColor,
  }
}

async function writeAuditEvent(
  client,
  request,
  { action, organizationId, before = null, after = null },
) {
  await client.query(
    `INSERT INTO platform_audit_events
      (actor_id, action, resource_type, resource_id, request_id, before_metadata, after_metadata)
     VALUES ($1, $2, 'organization', $3, $4, $5, $6)`,
    [
      request.user.id,
      action,
      organizationId,
      request.id,
      before,
      after,
    ],
  )
}

function parseLogo(request, response, next) {
  logoUpload.single('logo')(request, response, (error) => {
    if (error instanceof LogoInputError) {
      response.status(400).json({ error: error.message })
      return
    }
    if (error instanceof multer.MulterError) {
      const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400
      response.status(status).json({
        error:
          error.code === 'LIMIT_FILE_SIZE'
            ? 'Logo files must be 2 MB or smaller.'
            : 'Provide one logo image in the logo field.',
      })
      return
    }
    if (error) {
      next(error)
      return
    }
    next()
  })
}

function detectedLogoType(buffer) {
  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (buffer.subarray(0, 8).equals(pngSignature)) return 'image/png'
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp'
  }
  return null
}

router.get('/', requireSuperadmin, async (request, response) => {
  const query = typeof request.query.q === 'string' ? request.query.q.trim() : ''
  const status =
    typeof request.query.status === 'string' ? request.query.status : ''
  const country =
    typeof request.query.country === 'string' ? request.query.country.trim() : ''
  const plan = typeof request.query.plan === 'string' ? request.query.plan.trim() : ''
  const page = Math.max(1, Number.parseInt(request.query.page, 10) || 1)
  const pageSizeValue = Number.parseInt(request.query.pageSize, 10) || 10
  const pageSize = [10, 25, 50].includes(pageSizeValue) ? pageSizeValue : 10
  const sortColumn = sortColumns[request.query.sort] ?? sortColumns.created
  const sortDirection = request.query.order === 'asc' ? 'ASC' : 'DESC'

  if (status && !organizationStatuses.has(status)) {
    response.status(400).json({ error: 'Organization status filter is invalid.' })
    return
  }
  if (
    query.length > 120 ||
    country.length > 100 ||
    plan.length > 80 ||
    page > 100000
  ) {
    response.status(400).json({ error: 'Organization search filters are invalid.' })
    return
  }

  const values = [query, status, country, plan]
  const filter = `
    WHERE ($1 = '' OR o.display_name ILIKE '%' || $1 || '%'
      OR o.id::TEXT ILIKE '%' || $1 || '%'
      OR o.slug ILIKE '%' || $1 || '%'
      OR owner.email ILIKE '%' || $1 || '%')
      AND ($2 = '' OR o.status = $2)
      AND ($3 = '' OR o.country ILIKE '%' || $3 || '%')
      AND ($4 = '' OR plan.plan_name ILIKE '%' || $4 || '%')`
  const joins = `
    LEFT JOIN organization_contacts owner
      ON owner.organization_id = o.id AND owner.contact_type = 'owner'
    LEFT JOIN LATERAL (
      SELECT plan_name FROM organization_plan_assignments
      WHERE organization_id = o.id AND status = 'active'
      ORDER BY effective_from DESC, id DESC LIMIT 1
    ) plan ON TRUE
    LEFT JOIN organization_branding branding ON branding.organization_id = o.id`

  const [countResult, organizationResult] = await Promise.all([
    pool.query(
      `SELECT COUNT(*)::INTEGER AS total
       FROM organizations o ${joins} ${filter}`,
      values,
    ),
    pool.query(
      `SELECT o.id, o.slug, o.display_name AS "displayName",
          o.country, o.status, o.created_at AS "createdAt",
          owner.name AS "ownerName", owner.email AS "ownerEmail",
          plan.plan_name AS "planName",
          branding.primary_color AS "primaryColor",
          branding.accent_color AS "accentColor",
          branding.logo_updated_at AS "logoUpdatedAt",
          (branding.logo_data IS NOT NULL) AS "hasLogo"
       FROM organizations o ${joins} ${filter}
       ORDER BY ${sortColumn} ${sortDirection}, o.id
       LIMIT $5 OFFSET $6`,
      [...values, pageSize, (page - 1) * pageSize],
    ),
  ])

  response.setHeader('Cache-Control', 'no-store')
  response.json({
    organizations: organizationResult.rows,
    pagination: {
      page,
      pageSize,
      total: countResult.rows[0].total,
      pageCount: Math.ceil(countResult.rows[0].total / pageSize),
    },
  })
})

router.post(
  '/',
  requireSuperadmin,
  requireCsrf,
  organizationCreateRateLimit,
  async (request, response, next) => {
    let input
    try {
      input = parseOrganizationInput(request.body, { includePlanVersion: true })
    } catch (error) {
      if (sendInputError(error, response)) return
      next(error)
      return
    }

    const id = randomUUID()
    const slug = organizationSlug(input.displayName, id)
    const client = await pool.connect()
    let assignedPlan
    let loginCredentials

    try {
      await client.query('BEGIN')
      const planResult = await client.query(
        `SELECT p.name AS "planName", pv.id AS "planVersionId",
            pv.version AS "planVersion", pv.limits_json AS limits
         FROM plans p
         JOIN plan_versions pv ON pv.id = p.current_version_id
         WHERE pv.id = $1 AND p.status = 'active' AND pv.status = 'active'
           AND pv.effective_from <= CURRENT_DATE
           AND (pv.effective_to IS NULL OR pv.effective_to >= CURRENT_DATE)
         FOR SHARE OF p, pv`,
        [input.planVersionId],
      )
      assignedPlan = planResult.rows[0]
      if (!assignedPlan) {
        await client.query('ROLLBACK')
        response.status(409).json({
          error: 'Select a currently active plan version before creating the organization.',
        })
        return
      }
      await client.query(
        `INSERT INTO organizations
          (id, slug, display_name, legal_name, country, status)
         VALUES ($1, $2, $3, $4, $5, 'active')`,
        [id, slug, input.displayName, input.legalName, input.country],
      )
      await client.query(
        `INSERT INTO organization_contacts
          (organization_id, contact_type, name, email)
         VALUES ($1, 'owner', $2, $3), ($1, 'operational', $4, $5)`,
        [
          id,
          input.owner.name,
          input.owner.email,
          input.operationalContact.name,
          input.operationalContact.email,
        ],
      )
      const requestedAccounts = [
        {
          name: input.owner.name,
          email: input.owner.email.trim().toLowerCase(),
          contactType: 'owner',
          role: 'admin',
        },
        {
          name: input.operationalContact.name,
          email: input.operationalContact.email.trim().toLowerCase(),
          contactType: 'operational',
          role: 'member',
        },
      ]
      const accountGroups = new Map()
      for (const account of requestedAccounts) {
        const group = accountGroups.get(account.email) ?? {
          email: account.email,
          role: account.role,
          contacts: [],
        }
        if (account.role === 'admin') group.role = 'admin'
        group.contacts.push({
          name: account.name,
          contactType: account.contactType,
        })
        accountGroups.set(account.email, group)
      }

      const accountEmails = [...accountGroups.keys()].sort()
      for (const email of accountEmails) {
        await client.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          [email],
        )
      }
      const { rows: existingUsers } = await client.query(
        `SELECT id, email, role, password_hash AS "passwordHash"
         FROM users WHERE LOWER(email) = ANY($1::TEXT[])
         ORDER BY id FOR UPDATE`,
        [accountEmails],
      )
      const { rows: existingPlatformUsers } = await client.query(
        `SELECT LOWER(work_email) AS email
         FROM platform_users WHERE LOWER(work_email) = ANY($1::TEXT[])`,
        [accountEmails],
      )
      const usersByEmail = new Map()
      for (const user of existingUsers) {
        const matches = usersByEmail.get(user.email.toLowerCase()) ?? []
        matches.push(user)
        usersByEmail.set(user.email.toLowerCase(), matches)
      }
      const platformEmails = new Set(
        existingPlatformUsers.map((user) => user.email),
      )
      const conflictingEmail = accountEmails.find((email) => {
        const matches = usersByEmail.get(email) ?? []
        return (
          platformEmails.has(email) ||
          matches.length > 1 ||
          matches.some((user) => user.role === 'superadmin')
        )
      })
      if (conflictingEmail) {
        await client.query('ROLLBACK')
        response.status(409).json({
          error: `The contact email ${conflictingEmail} is already assigned to an incompatible account. Update the organization contact details and try again.`,
        })
        return
      }

      const temporaryPassword = organizationInitialPassword(slug)
      const temporaryPasswordHash = await hashPassword(temporaryPassword)
      loginCredentials = []
      for (const group of accountGroups.values()) {
        const existingUser = usersByEmail.get(group.email)?.[0]
        let accountId = existingUser?.id
        let credentialStatus = 'existing'
        let accountTemporaryPassword = null
        if (!existingUser || !existingUser.passwordHash) {
          if (existingUser) {
            await client.query(
              `UPDATE users
               SET password_hash = $2, must_change_password = TRUE
               WHERE id = $1`,
              [existingUser.id, temporaryPasswordHash],
            )
            credentialStatus = 'password_set'
          } else {
            const { rows: createdUsers } = await client.query(
              `INSERT INTO users
                (email, role, password_hash, must_change_password)
               VALUES ($1, $2, $3, TRUE)
               RETURNING id`,
              [group.email, group.role, temporaryPasswordHash],
            )
            accountId = createdUsers[0].id
            credentialStatus = 'created'
          }
          accountTemporaryPassword = temporaryPassword
        }
        await client.query(
          `INSERT INTO organization_workspace_members
            (id, organization_id, user_id, role, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $5)
           ON CONFLICT (organization_id, user_id) DO NOTHING`,
          [
            randomUUID(),
            id,
            accountId,
            group.role === 'admin' ? 'organization_admin' : 'field_officer',
            request.user.id,
          ],
        )
        loginCredentials.push({
          ...group,
          status: credentialStatus,
          temporaryPassword: accountTemporaryPassword,
        })
      }
      await client.query(
        `INSERT INTO organization_plan_assignments
          (organization_id, plan_name, plan_version_id, status, effective_from,
           limits_json, assigned_by)
         VALUES ($1, $2, $3, 'active', CURRENT_DATE, $4, $5)`,
        [
          id,
          assignedPlan.planName,
          assignedPlan.planVersionId,
          assignedPlan.limits,
          request.user.id,
        ],
      )
      await client.query(
        `INSERT INTO plan_change_events
          (id, organization_id, new_plan_version_id, effective_at, actor_id,
           reason, request_id, notification_status)
         VALUES ($1, $2, $3, NOW(), $4, $5, $6, 'not_configured')`,
        [
          randomUUID(),
          id,
          assignedPlan.planVersionId,
          request.user.id,
          'Initial plan assignment on organization creation.',
          request.id,
        ],
      )
      await client.query(
        `INSERT INTO organization_branding
          (organization_id, primary_color, accent_color)
         VALUES ($1, $2, $3)`,
        [id, input.primaryColor, input.accentColor],
      )
      await writeAuditEvent(client, request, {
        action: 'organization.created',
        organizationId: id,
        after: {
          ...toOrganizationMetadata(input),
          planName: assignedPlan.planName,
          planVersion: assignedPlan.planVersion,
          slug,
          status: 'active',
          accountEmails: loginCredentials.map(({ email }) => email),
        },
      })
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      if (error.code === '23505') {
        response.status(409).json({ error: 'Organization already exists.' })
        return
      }
      next(error)
      return
    } finally {
      client.release()
    }

    response.setHeader('Cache-Control', 'no-store')
    response.status(201).json({
      organization: {
        id,
        slug,
        displayName: input.displayName,
        country: input.country,
        status: 'active',
        planName: assignedPlan.planName,
        planVersion: assignedPlan.planVersion,
        primaryColor: input.primaryColor,
        accentColor: input.accentColor,
        hasLogo: false,
      },
      loginCredentials,
    })
  },
)

router.get('/:id/logo', requireSuperadmin, async (request, response) => {
  if (!uuidPattern.test(request.params.id)) {
    response.status(404).end()
    return
  }
  const { rows } = await pool.query(
    `SELECT logo_data, logo_content_type
     FROM organization_branding WHERE organization_id = $1`,
    [request.params.id],
  )
  const logo = rows[0]
  if (!logo?.logo_data) {
    response.status(404).end()
    return
  }
  response.setHeader('Content-Type', logo.logo_content_type)
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Cache-Control', 'private, max-age=3600')
  response.send(logo.logo_data)
})

router.put(
  '/:id/logo',
  requireSuperadmin,
  requireCsrf,
  parseLogo,
  async (request, response, next) => {
    const { id } = request.params
    if (!uuidPattern.test(id)) {
      response.status(404).json({ error: 'Organization was not found.' })
      return
    }
    if (!request.file) {
      response.status(400).json({ error: 'Select a logo image to upload.' })
      return
    }
    const contentType = detectedLogoType(request.file.buffer)
    if (!contentType || contentType !== request.file.mimetype) {
      response.status(400).json({ error: 'Logo file contents are not a supported image.' })
      return
    }

    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const result = await client.query(
        `UPDATE organization_branding
         SET logo_data = $2, logo_content_type = $3,
             logo_updated_at = NOW(), updated_at = NOW()
         WHERE organization_id = $1
         RETURNING organization_id`,
        [id, request.file.buffer, contentType],
      )
      if (result.rowCount === 0) {
        await client.query('ROLLBACK')
        response.status(404).json({ error: 'Organization was not found.' })
        return
      }
      await writeAuditEvent(client, request, {
        action: 'organization.logo_updated',
        organizationId: id,
        after: { contentType, sizeBytes: request.file.size },
      })
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      next(error)
      return
    } finally {
      client.release()
    }
    response.status(204).end()
  },
)

router.delete(
  '/:id/logo',
  requireSuperadmin,
  requireCsrf,
  async (request, response, next) => {
    const { id } = request.params
    if (!uuidPattern.test(id)) {
      response.status(404).json({ error: 'Organization was not found.' })
      return
    }
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const result = await client.query(
        `UPDATE organization_branding
         SET logo_data = NULL, logo_content_type = NULL,
             logo_updated_at = NULL, updated_at = NOW()
         WHERE organization_id = $1 AND logo_data IS NOT NULL`,
        [id],
      )
      if (result.rowCount === 0) {
        await client.query('ROLLBACK')
        response.status(404).json({ error: 'Organization logo was not found.' })
        return
      }
      await writeAuditEvent(client, request, {
        action: 'organization.logo_removed',
        organizationId: id,
      })
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      next(error)
      return
    } finally {
      client.release()
    }
    response.status(204).end()
  },
)

router.get('/:id', requireSuperadmin, async (request, response) => {
  const { id } = request.params
  if (!uuidPattern.test(id)) {
    response.status(404).json({ error: 'Organization was not found.' })
    return
  }

  const [organizationResult, contactsResult, activityResult] = await Promise.all([
    pool.query(
      `SELECT o.id, o.slug, o.display_name AS "displayName",
          o.legal_name AS "legalName", o.country, o.status,
          o.created_at AS "createdAt", o.updated_at AS "updatedAt",
          plan.plan_name AS "planName",
          plan.effective_from AS "planEffectiveFrom",
          branding.primary_color AS "primaryColor",
          branding.accent_color AS "accentColor",
          branding.logo_updated_at AS "logoUpdatedAt",
          (branding.logo_data IS NOT NULL) AS "hasLogo"
       FROM organizations o
       LEFT JOIN LATERAL (
         SELECT plan_name, effective_from FROM organization_plan_assignments
         WHERE organization_id = o.id AND status = 'active'
         ORDER BY effective_from DESC, id DESC LIMIT 1
       ) plan ON TRUE
       LEFT JOIN organization_branding branding ON branding.organization_id = o.id
       WHERE o.id = $1`,
      [id],
    ),
    pool.query(
      `SELECT c.contact_type AS type, c.name, c.email,
          EXISTS (
            SELECT 1 FROM users u
            WHERE LOWER(u.email) = LOWER(c.email)
              AND u.role IN ('admin', 'member')
          ) AS "hasWorkspaceAccount",
          EXISTS (
            SELECT 1 FROM platform_users pu
            WHERE LOWER(pu.work_email) = LOWER(c.email)
          ) AS "hasPlatformAccount"
       FROM organization_contacts c WHERE c.organization_id = $1`,
      [id],
    ),
    pool.query(
      `SELECT action, reason, request_id AS "requestId",
          before_metadata AS "before", after_metadata AS "after",
          occurred_at AS "occurredAt"
       FROM platform_audit_events
       WHERE resource_type = 'organization' AND resource_id = $1
       ORDER BY occurred_at DESC LIMIT 20`,
      [id],
    ),
  ])

  if (organizationResult.rows.length === 0) {
    response.status(404).json({ error: 'Organization was not found.' })
    return
  }
  response.setHeader('Cache-Control', 'no-store')
  response.json({
    organization: {
      ...organizationResult.rows[0],
      contacts: contactsResult.rows,
    },
    activity: activityResult.rows,
  })
})

router.patch(
  '/:id',
  requireSuperadmin,
  requireCsrf,
  async (request, response, next) => {
    const { id } = request.params
    if (!uuidPattern.test(id)) {
      response.status(404).json({ error: 'Organization was not found.' })
      return
    }

    let input
    try {
      input = parseOrganizationInput(request.body)
    } catch (error) {
      if (sendInputError(error, response)) return
      next(error)
      return
    }

    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const currentResult = await client.query(
        `SELECT o.id, o.display_name AS "displayName",
            o.legal_name AS "legalName", o.country, o.status,
            plan.plan_name AS "planName",
            branding.primary_color AS "primaryColor",
            branding.accent_color AS "accentColor"
         FROM organizations o
         LEFT JOIN LATERAL (
           SELECT plan_name FROM organization_plan_assignments
           WHERE organization_id = o.id AND status = 'active'
           ORDER BY effective_from DESC, id DESC LIMIT 1
         ) plan ON TRUE
         LEFT JOIN organization_branding branding ON branding.organization_id = o.id
         WHERE o.id = $1 FOR UPDATE OF o`,
        [id],
      )
      const current = currentResult.rows[0]
      if (!current) {
        await client.query('ROLLBACK')
        response.status(404).json({ error: 'Organization was not found.' })
        return
      }
      const before = current
      const after = { ...toOrganizationMetadata(input), planName: current.planName, status: current.status }

      await client.query(
        `UPDATE organizations SET display_name = $2, legal_name = $3,
           country = $4, updated_at = NOW()
         WHERE id = $1`,
        [id, input.displayName, input.legalName, input.country],
      )
      await client.query(
        `INSERT INTO organization_contacts (organization_id, contact_type, name, email)
         VALUES ($1, 'owner', $2, $3), ($1, 'operational', $4, $5)
         ON CONFLICT (organization_id, contact_type)
         DO UPDATE SET name = EXCLUDED.name, email = EXCLUDED.email`,
        [
          id,
          input.owner.name,
          input.owner.email,
          input.operationalContact.name,
          input.operationalContact.email,
        ],
      )
      await client.query(
        `INSERT INTO organization_branding
          (organization_id, primary_color, accent_color)
         VALUES ($1, $2, $3)
         ON CONFLICT (organization_id)
         DO UPDATE SET primary_color = EXCLUDED.primary_color,
           accent_color = EXCLUDED.accent_color, updated_at = NOW()`,
        [id, input.primaryColor, input.accentColor],
      )
      await writeAuditEvent(client, request, {
        action: 'organization.updated',
        organizationId: id,
        before,
        after,
      })
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      next(error)
      return
    } finally {
      client.release()
    }

    response.status(200).json({ organizationId: id })
  },
)

router.delete(
  '/:id',
  requireSuperadmin,
  requireCsrf,
  async (request, response, next) => {
    const { id } = request.params
    if (!uuidPattern.test(id)) {
      response.status(404).json({ error: 'Organization was not found.' })
      return
    }

    const confirmation =
      typeof request.body?.confirmation === 'string'
        ? request.body.confirmation.trim()
        : ''
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const { rows } = await client.query(
        `SELECT id, display_name AS "displayName", status
         FROM organizations WHERE id = $1 FOR UPDATE`,
        [id],
      )
      const organization = rows[0]
      if (!organization) {
        await client.query('ROLLBACK')
        response.status(404).json({ error: 'Organization was not found.' })
        return
      }
      if (confirmation !== organization.displayName) {
        await client.query('ROLLBACK')
        response.status(400).json({
          error: 'Enter the organization name exactly to confirm archival.',
        })
        return
      }
      if (organization.status === 'closed') {
        await client.query('ROLLBACK')
        response.status(409).json({ error: 'This organization is already archived.' })
        return
      }

      await client.query(
        `UPDATE organizations
         SET status = 'closed', updated_at = NOW()
         WHERE id = $1`,
        [id],
      )
      await writeAuditEvent(client, request, {
        action: 'organization.archived',
        organizationId: id,
        before: { displayName: organization.displayName, status: organization.status },
        after: { displayName: organization.displayName, status: 'closed' },
      })
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      next(error)
      return
    } finally {
      client.release()
    }

    response.setHeader('Cache-Control', 'no-store')
    response.json({ organizationId: id, status: 'closed' })
  },
)

router.post(
  '/:id/reopen',
  requireSuperadmin,
  requireCsrf,
  async (request, response, next) => {
    const { id } = request.params
    if (!uuidPattern.test(id)) {
      response.status(404).json({ error: 'Organization was not found.' })
      return
    }

    const confirmation =
      typeof request.body?.confirmation === 'string'
        ? request.body.confirmation.trim()
        : ''
    const client = await pool.connect()
    let restoredStatus
    try {
      await client.query('BEGIN')
      const { rows } = await client.query(
        `SELECT id, display_name AS "displayName", status
         FROM organizations WHERE id = $1 FOR UPDATE`,
        [id],
      )
      const organization = rows[0]
      if (!organization) {
        await client.query('ROLLBACK')
        response.status(404).json({ error: 'Organization was not found.' })
        return
      }
      if (confirmation !== organization.displayName) {
        await client.query('ROLLBACK')
        response.status(400).json({
          error: 'Enter the organization name exactly to confirm reopening.',
        })
        return
      }
      if (organization.status !== 'closed') {
        await client.query('ROLLBACK')
        response.status(409).json({ error: 'This organization is not archived.' })
        return
      }

      const { rows: archiveEvents } = await client.query(
        `SELECT before_metadata->>'status' AS "previousStatus"
         FROM platform_audit_events
         WHERE resource_type = 'organization' AND resource_id = $1
           AND action = 'organization.archived'
         ORDER BY occurred_at DESC LIMIT 1`,
        [id],
      )
      restoredStatus = archiveEvents[0]?.previousStatus
      if (
        !restoredStatus ||
        !organizationStatuses.has(restoredStatus) ||
        restoredStatus === 'closed'
      ) {
        await client.query('ROLLBACK')
        response.status(409).json({
          error: 'The organization’s previous status could not be determined, so it cannot be reopened automatically.',
        })
        return
      }

      await client.query(
        `UPDATE organizations
         SET status = $2, updated_at = NOW()
         WHERE id = $1`,
        [id, restoredStatus],
      )
      await writeAuditEvent(client, request, {
        action: 'organization.reopened',
        organizationId: id,
        before: { displayName: organization.displayName, status: 'closed' },
        after: { displayName: organization.displayName, status: restoredStatus },
      })
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      next(error)
      return
    } finally {
      client.release()
    }

    response.setHeader('Cache-Control', 'no-store')
    response.json({ organizationId: id, status: restoredStatus })
  },
)

router.post(
  '/:id/accounts/password-reset',
  requireSuperadmin,
  requireCsrf,
  async (request, response, next) => {
    const { id } = request.params
    if (!uuidPattern.test(id)) {
      response.status(404).json({ error: 'Organization was not found.' })
      return
    }

    const email =
      typeof request.body?.email === 'string'
        ? request.body.email.trim().toLowerCase()
        : ''
    if (email.length > 254 || !emailPattern.test(email)) {
      response.status(400).json({ error: 'Enter a valid organization login email.' })
      return
    }

    const client = await pool.connect()
    let temporaryPassword
    let user
    try {
      await client.query('BEGIN')
      const { rows } = await client.query(
        `SELECT o.status AS "organizationStatus", u.id, u.email,
            u.must_change_password AS "mustChangePassword"
         FROM organizations o
         JOIN organization_contacts contact
           ON contact.organization_id = o.id
          AND contact.contact_type IN ('owner', 'operational')
          AND LOWER(contact.email) = $2
         JOIN users u
           ON LOWER(u.email) = LOWER(contact.email)
          AND u.role IN ('admin', 'member')
         WHERE o.id = $1
         FOR UPDATE OF o, u`,
        [id, email],
      )
      user = rows[0]
      if (!user) {
        await client.query('ROLLBACK')
        response.status(404).json({
          error: 'No organization login account was found for that email.',
        })
        return
      }
      if (user.organizationStatus === 'closed') {
        await client.query('ROLLBACK')
        response.status(409).json({
          error: 'Reopen this organization before resetting its login password.',
        })
        return
      }

      temporaryPassword = generateTemporaryPassword()
      const passwordHash = await hashPassword(temporaryPassword)
      await client.query(
        `UPDATE users
         SET password_hash = $2, must_change_password = TRUE
         WHERE id = $1`,
        [user.id, passwordHash],
      )
      await client.query(
        `UPDATE mobile_auth_sessions
         SET revoked_at = NOW()
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [user.id],
      )
      await writeAuditEvent(client, request, {
        action: 'organization.account_password_reset',
        organizationId: id,
        before: {
          email: user.email,
          mustChangePassword: user.mustChangePassword,
        },
        after: { email: user.email, mustChangePassword: true },
      })
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      next(error)
      return
    } finally {
      client.release()
    }

    response.setHeader('Cache-Control', 'no-store')
    response.json({ email: user.email, temporaryPassword })
  },
)

router.get('/:id/activity', requireSuperadmin, async (request, response) => {
  const { id } = request.params
  if (!uuidPattern.test(id)) {
    response.status(404).json({ error: 'Organization was not found.' })
    return
  }
  const { rows } = await pool.query(
    `SELECT action, reason, request_id AS "requestId",
        before_metadata AS "before", after_metadata AS "after",
        occurred_at AS "occurredAt"
     FROM platform_audit_events
     WHERE resource_type = 'organization' AND resource_id = $1
     ORDER BY occurred_at DESC LIMIT 100`,
    [id],
  )
  response.setHeader('Cache-Control', 'no-store')
  response.json({ activity: rows })
})

export default router
