import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { requireCsrf } from '../auth/csrf.js'
import { requireSuperadmin } from '../auth/session.js'
import {
  appBaseUrl,
  oidcMfaAcrValues,
  oidcMfaAmrValues,
  oidcMaxAuthAgeSeconds,
  platformOidcConfigured,
} from '../config.js'
import { resendConfigured, sendPlatformInvitation } from '../email/resend.js'
import { pool } from '../db/pool.js'

const router = Router()
export const platformRolesRouter = Router()
const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const idempotencyPattern = /^[\w:.-]{8,128}$/
const statuses = new Set(['invited', 'active', 'suspended', 'deactivated'])
const invitationStatuses = new Set([
  'pending',
  'sent',
  'delivery_failed',
  'accepted',
  'expired',
  'cancelled',
  'not_invited',
])
const sortColumns = {
  name: '"displayName"',
  role: 'role_names',
  status: 'status',
  created: '"createdAt"',
  last_sign_in: '"lastSignInAt"',
}
const invitationRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Platform invitation limit reached. Try again later.' },
})

class UserInputError extends Error {}

function validDate(value) {
  if (!value) return true
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function parseInvitation(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new UserInputError('Invitation details are required.')
  }
  const allowedFields = new Set(['email', 'displayName', 'roleKey', 'expiresInHours', 'reason'])
  if (Object.keys(body).some((key) => !allowedFields.has(key))) {
    throw new UserInputError('Invitation contains an unsupported field.')
  }

  const email =
    typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  const displayName =
    typeof body.displayName === 'string' ? body.displayName.trim() : ''
  const roleKey = typeof body.roleKey === 'string' ? body.roleKey : ''
  const expiresInHours = body.expiresInHours ?? 72
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (!emailPattern.test(email) || email.length > 254) {
    throw new UserInputError('Enter a valid work email address.')
  }
  if (
    !displayName ||
    displayName.length > 120 ||
    Array.from(displayName).some((character) => {
      const codePoint = character.codePointAt(0)
      return codePoint < 32 || codePoint === 127
    })
  ) {
    throw new UserInputError('Name is required and must be 120 characters or fewer.')
  }
  if (!Number.isInteger(expiresInHours) || expiresInHours < 24 || expiresInHours > 168) {
    throw new UserInputError('Invitation expiry must be between 24 and 168 hours.')
  }
  if (reason.length > 1000) {
    throw new UserInputError('Reason must be 1,000 characters or fewer.')
  }
  return { email, displayName, roleKey, expiresInHours, reason }
}

function parseError(error, response) {
  if (!(error instanceof UserInputError)) return false
  response.status(400).json({ error: error.message })
  return true
}

function noStore(response) {
  response.setHeader('Cache-Control', 'no-store')
}

function audit(client, request, { targetUserId, action, before = null, after = null, reason = null }) {
  return client.query(
    `INSERT INTO platform_user_audit_events
      (actor_id, target_user_id, action, before_json, after_json, reason, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [request.user.id, targetUserId, action, before, after, reason, request.id],
  )
}

async function beginIdempotency(client, request, action) {
  const key = request.get('idempotency-key')
  if (typeof key !== 'string' || !idempotencyPattern.test(key)) {
    throw new UserInputError('A valid Idempotency-Key header is required.')
  }
  const requestHash = createHash('sha256')
    .update(JSON.stringify(request.body ?? {}))
    .digest('hex')
  await client.query(
    `INSERT INTO platform_idempotency_keys (actor_id, action, idempotency_key, request_hash)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (actor_id, action, idempotency_key) DO NOTHING`,
    [request.user.id, action, key, requestHash],
  )
  const { rows } = await client.query(
    `SELECT request_hash, response_json, response_status
     FROM platform_idempotency_keys
     WHERE actor_id = $1 AND action = $2 AND idempotency_key = $3
     FOR UPDATE`,
    [request.user.id, action, key],
  )
  if (rows[0].request_hash !== requestHash) {
    throw new UserInputError('This Idempotency-Key was already used for a different request.')
  }
  if (rows[0].response_json) {
    return {
      replay: true,
      status: rows[0].response_status,
      body: rows[0].response_json,
    }
  }
  return { replay: false, key }
}

async function completeIdempotency(client, request, action, key, status, body) {
  await client.query(
    `UPDATE platform_idempotency_keys
     SET response_json = $4, response_status = $5
     WHERE actor_id = $1 AND action = $2 AND idempotency_key = $3`,
    [request.user.id, action, key, body, status],
  )
}

function sendJson(response, status, body) {
  noStore(response)
  response.status(status).json(body)
}

async function loadAssignableRole(roleKey) {
  const { rows } = await pool.query(
    `SELECT r.role_key AS "roleKey", r.name, r.description,
        r.privilege_level AS "privilegeLevel",
        COALESCE(BOOL_OR(p.permission_key IN (
          'platform.organizations.manage',
          'platform.plans.manage',
          'platform.users.suspend',
          'platform.roles.assign',
          'platform.roles.manage',
          'platform.support_access.request',
          'platform.audit.read'
        )), FALSE) AS "mfaRequired"
     FROM platform_roles r
     LEFT JOIN platform_role_permissions rp ON rp.role_key = r.role_key
     LEFT JOIN platform_permissions p ON p.permission_key = rp.permission_key
     WHERE r.role_key = $1 AND r.status = 'active' AND r.assignable = TRUE
     GROUP BY r.role_key`,
    [roleKey],
  )
  return rows[0] ?? null
}

async function dispatchInvitation({ invitation, token, email, displayName, roleName }) {
  let delivery
  try {
    delivery = await sendPlatformInvitation({
      invitationId: invitation.id,
      token,
      email,
      displayName,
      roleName,
      expiresAt: invitation.expiresAt,
    })
  } catch (error) {
    await pool.query(
      `UPDATE platform_invitations SET status = 'delivery_failed' WHERE id = $1`,
      [invitation.id],
    )
    await pool.query(
      `INSERT INTO platform_user_audit_events
        (actor_id, target_user_id, action, after_json, reason, request_id)
       VALUES ($1, $2, 'invitation.email_failed', $3, $4, $5)`,
      [
        invitation.invitedBy,
        invitation.userId,
        { invitationId: invitation.id },
        error.message,
        invitation.requestId,
      ],
    )
    return { delivered: false, error: error.message }
  }
  await pool.query(
    `UPDATE platform_invitations
     SET status = 'sent', sent_at = NOW()
     WHERE id = $1 AND status IN ('pending', 'delivery_failed')`,
    [invitation.id],
  )
  await pool.query(
    `INSERT INTO platform_user_audit_events
      (actor_id, target_user_id, action, after_json, request_id)
     VALUES ($1, $2, 'invitation.email_sent', $3, $4)`,
    [
      invitation.invitedBy,
      invitation.userId,
      { invitationId: invitation.id, resendEmailId: delivery.emailId },
      invitation.requestId,
    ],
  )
  return { delivered: true }
}

router.get('/configuration', requireSuperadmin, (_request, response) => {
  sendJson(response, 200, {
    emailConfigured: resendConfigured,
    identityProviderSettingsPresent: platformOidcConfigured,
    acceptanceEnabled: platformOidcConfigured,
    mfaAmrValues: oidcMfaAmrValues,
    mfaAcrValuesConfigured: oidcMfaAcrValues.length > 0,
    maxAuthenticationAgeSeconds: oidcMaxAuthAgeSeconds,
    invitationExpiryHours: { minimum: 24, maximum: 168, default: 72 },
    appBaseUrl,
  })
})

async function sendRoleCatalog(_request, response, next) {
  try {
    const { rows } = await pool.query(
      `SELECT r.role_key AS "roleKey", r.name, r.description,
        r.privilege_level AS "privilegeLevel", r.assignable, r.status,
        COALESCE(BOOL_OR(p.permission_key IN (
          'platform.organizations.manage',
          'platform.plans.manage',
          'platform.users.suspend',
          'platform.roles.assign',
          'platform.roles.manage',
          'platform.support_access.request',
          'platform.audit.read'
        )), FALSE) AS "mfaRequired",
        COALESCE(
          json_agg(
            json_build_object(
              'key', p.permission_key,
              'description', p.description
            ) ORDER BY p.permission_key
          ) FILTER (WHERE p.permission_key IS NOT NULL),
          '[]'::JSON
        ) AS permissions
     FROM platform_roles r
     LEFT JOIN platform_role_permissions rp ON rp.role_key = r.role_key
     LEFT JOIN platform_permissions p ON p.permission_key = rp.permission_key
     WHERE r.status = 'active'
     GROUP BY r.role_key
     ORDER BY r.privilege_level DESC`,
    )
    sendJson(response, 200, { roles: rows })
  } catch (error) {
    next(error)
  }
}

router.get('/roles', requireSuperadmin, sendRoleCatalog)
platformRolesRouter.get('/', requireSuperadmin, sendRoleCatalog)

router.get('/', requireSuperadmin, async (request, response) => {
  const query = typeof request.query.q === 'string' ? request.query.q.trim() : ''
  const status = typeof request.query.status === 'string' ? request.query.status : ''
  const role = typeof request.query.role === 'string' ? request.query.role : ''
  const invitationStatus =
    typeof request.query.invitationStatus === 'string'
      ? request.query.invitationStatus
      : ''
  const mfaState =
    typeof request.query.mfaState === 'string' ? request.query.mfaState : ''
  const lastSignInFrom =
    typeof request.query.lastSignInFrom === 'string' ? request.query.lastSignInFrom : ''
  const lastSignInTo =
    typeof request.query.lastSignInTo === 'string' ? request.query.lastSignInTo : ''
  const page = Math.max(1, Number.parseInt(request.query.page, 10) || 1)
  const requestedSize = Number.parseInt(request.query.pageSize, 10) || 10
  const pageSize = [10, 25, 50].includes(requestedSize) ? requestedSize : 10
  const sortColumn = sortColumns[request.query.sort] ?? sortColumns.created
  const direction = request.query.order === 'asc' ? 'ASC' : 'DESC'
  if (
    query.length > 120 ||
    (status && !statuses.has(status)) ||
    (invitationStatus && !invitationStatuses.has(invitationStatus)) ||
    (mfaState && !['required', 'enrolled', 'incomplete', 'not_available'].includes(mfaState)) ||
    !validDate(lastSignInFrom) ||
    !validDate(lastSignInTo) ||
    (lastSignInFrom && lastSignInTo && lastSignInFrom > lastSignInTo) ||
    page > 100000
  ) {
    response.status(400).json({ error: 'Platform user filters are invalid.' })
    return
  }

  const values = [
    query,
    status,
    role,
    invitationStatus,
    mfaState,
    lastSignInFrom || null,
    lastSignInTo || null,
  ]
  const where = `
    WHERE ($1 = '' OR pu.display_name ILIKE '%' || $1 || '%'
      OR pu.work_email ILIKE '%' || $1 || '%'
      OR pu.id::TEXT ILIKE '%' || $1 || '%'
      OR COALESCE(pu.identity_subject, '') ILIKE '%' || $1 || '%')
      AND ($2 = '' OR pu.status = $2)
      AND ($3 = '' OR EXISTS (
        SELECT 1 FROM platform_user_roles filter_role
        WHERE filter_role.user_id = pu.id AND filter_role.role_key = $3
      ))
      AND ($4 = '' OR COALESCE(invitation.status, 'not_invited') = $4)
      AND ($5 = '' OR pu.mfa_state = $5)
      AND ($6::DATE IS NULL OR pu.last_sign_in_at >= $6::DATE)
      AND ($7::DATE IS NULL OR pu.last_sign_in_at < ($7::DATE + INTERVAL '1 day'))`
  const joins = `
    LEFT JOIN LATERAL (
      SELECT CASE
          WHEN status IN ('pending', 'sent', 'delivery_failed')
            AND expires_at <= NOW() THEN 'expired'
          ELSE status
        END AS status,
        created_at, sent_at, expires_at
      FROM platform_invitations
      WHERE user_id = pu.id
      ORDER BY created_at DESC LIMIT 1
    ) invitation ON TRUE`
  const aggregate = `
    SELECT pu.id, pu.display_name AS "displayName",
      pu.work_email AS "workEmail", pu.identity_subject AS "identitySubject",
      pu.status, pu.mfa_state AS "mfaState",
      pu.invited_at AS "invitedAt", pu.created_at AS "createdAt",
      pu.last_sign_in_at AS "lastSignInAt",
      invitation.status AS "invitationStatus",
      invitation.created_at AS "invitationCreatedAt",
      invitation.sent_at AS "invitationSentAt",
      invitation.expires_at AS "invitationExpiresAt",
      COALESCE(
        json_agg(
          json_build_object(
            'key', r.role_key,
            'name', r.name,
            'privilegeLevel', r.privilege_level
          ) ORDER BY r.privilege_level DESC
        ) FILTER (WHERE r.role_key IS NOT NULL),
        '[]'::JSON
      ) AS roles,
      COALESCE(
        string_agg(r.name, ', ' ORDER BY r.privilege_level DESC),
        ''
      ) AS role_names
    FROM platform_users pu
    LEFT JOIN platform_user_roles pur
      ON pur.user_id = pu.id AND (pur.expires_at IS NULL OR pur.expires_at > NOW())
    LEFT JOIN platform_roles r ON r.role_key = pur.role_key
    ${joins}
    ${where}
    GROUP BY pu.id, invitation.status, invitation.created_at,
      invitation.sent_at, invitation.expires_at`
  const [countResult, usersResult] = await Promise.all([
    pool.query(
      `SELECT COUNT(*)::INTEGER AS total FROM platform_users pu ${joins} ${where}`,
      values,
    ),
    pool.query(
      `SELECT filtered.* FROM (${aggregate}) filtered
       ORDER BY ${sortColumn} ${direction} NULLS LAST, id
       LIMIT $8 OFFSET $9`,
      [...values, pageSize, (page - 1) * pageSize],
    ),
  ])
  sendJson(response, 200, {
    users: usersResult.rows,
    pagination: {
      page,
      pageSize,
      total: countResult.rows[0].total,
      pageCount: Math.ceil(countResult.rows[0].total / pageSize),
    },
  })
})

router.post(
  '/invitations',
  requireSuperadmin,
  invitationRateLimit,
  requireCsrf,
  async (request, response, next) => {
    if (!resendConfigured || !platformOidcConfigured) {
      response.status(503).json({
        error: 'Invitation delivery and acceptance require Resend and OIDC. Configure both in the server environment and restart the API.',
      })
      return
    }

    let input
    try {
      input = parseInvitation(request.body)
    } catch (error) {
      if (parseError(error, response)) return
      next(error)
      return
    }

    if (input.email === request.user.email.toLowerCase()) {
      response.status(400).json({ error: 'You cannot create a platform invitation for your own email address.' })
      return
    }

    const role = await loadAssignableRole(input.roleKey)
    if (!role) {
      response.status(400).json({
        error: 'Select an assignable platform role. Superadmin invitations require a separate approval workflow.',
      })
      return
    }

    const action = 'platform.user.invite'
    const client = await pool.connect()
    let invitation
    let token
    let userId
    try {
      await client.query('BEGIN')
      const idempotency = await beginIdempotency(client, request, action)
      if (idempotency.replay) {
        await client.query('COMMIT')
        sendJson(response, idempotency.status, idempotency.body)
        return
      }

      const existing = await client.query(
        `SELECT id, status FROM platform_users
         WHERE LOWER(work_email) = $1 FOR UPDATE`,
        [input.email],
      )
      if (existing.rowCount && existing.rows[0].status !== 'deactivated') {
        await client.query('ROLLBACK')
        response.status(409).json({
          error: 'An account already exists for this email. Use the existing invitation actions or review its account status.',
        })
        return
      }
      if (existing.rowCount) {
        userId = existing.rows[0].id
        await client.query(
          `UPDATE platform_users SET display_name = $2, status = 'invited',
             mfa_state = $3, invited_at = NOW(), updated_at = NOW()
           WHERE id = $1`,
          [userId, input.displayName, role.mfaRequired ? 'required' : 'not_available'],
        )
      } else {
        userId = randomUUID()
        await client.query(
          `INSERT INTO platform_users
            (id, work_email, display_name, status, mfa_state, invited_at)
           VALUES ($1, $2, $3, 'invited', $4, NOW())`,
          [
            userId,
            input.email,
            input.displayName,
            role.mfaRequired ? 'required' : 'not_available',
          ],
        )
      }
      await client.query(
        `INSERT INTO platform_user_roles (user_id, role_key, assigned_by)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id, role_key)
         DO UPDATE SET assigned_by = EXCLUDED.assigned_by,
           assigned_at = NOW(), expires_at = NULL`,
        [userId, role.roleKey, request.user.id],
      )
      invitation = {
        id: randomUUID(),
        userId,
        invitedBy: request.user.id,
        requestId: request.id,
        expiresAt: new Date(Date.now() + input.expiresInHours * 60 * 60 * 1000),
      }
      token = randomBytes(32).toString('base64url')
      await client.query(
        `INSERT INTO platform_invitations
          (id, user_id, token_hash, invited_by, expires_at, status)
         VALUES ($1, $2, $3, $4, $5, 'pending')`,
        [
          invitation.id,
          userId,
          createHash('sha256').update(token).digest('hex'),
          request.user.id,
          invitation.expiresAt,
        ],
      )
      await audit(client, request, {
        targetUserId: userId,
        action: 'invitation.created',
        after: {
          email: input.email,
          roleKey: role.roleKey,
          expiresAt: invitation.expiresAt,
          status: 'pending',
        },
        reason: input.reason || null,
      })
      const body = {
        invitation: {
          id: invitation.id,
          userId,
          status: 'delivery_pending',
          expiresAt: invitation.expiresAt,
        },
      }
      await completeIdempotency(client, request, action, idempotency.key, 202, body)
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      if (parseError(error, response)) return
      next(error)
      return
    } finally {
      client.release()
    }

    const delivery = await dispatchInvitation({
      invitation,
      token,
      email: input.email,
      displayName: input.displayName,
      roleName: role.name,
    })
    const status = delivery.delivered ? 201 : 502
    const result = delivery.delivered
      ? {
          invitation: {
            id: invitation.id,
            userId,
            status: 'sent',
            expiresAt: invitation.expiresAt,
          },
          acceptanceEnabled: true,
          message: 'Invitation email sent. The recipient must sign in with OIDC and satisfy the assigned role’s MFA policy.',
        }
      : {
          error: delivery.error,
          invitationId: invitation.id,
          userId,
          status: 'delivery_failed',
        }
    await pool.query(
      `UPDATE platform_idempotency_keys
       SET response_json = $4, response_status = $5
       WHERE actor_id = $1 AND action = $2 AND idempotency_key = $3`,
      [request.user.id, action, request.get('idempotency-key'), result, status],
    )
    sendJson(response, status, result)
  },
)

router.get('/:userId/audit', requireSuperadmin, async (request, response) => {
  const { userId } = request.params
  if (!uuidPattern.test(userId)) {
    response.status(404).json({ error: 'Platform user was not found.' })
    return
  }
  const { rows } = await pool.query(
    `SELECT e.id, e.action, e.before_json AS "before",
        e.after_json AS "after", e.reason, e.request_id AS "requestId",
        e.occurred_at AS "occurredAt",
        COALESCE(actor.email, platform_actor.work_email) AS "actorEmail"
     FROM platform_user_audit_events e
     LEFT JOIN users actor ON actor.id = e.actor_id
     LEFT JOIN platform_users platform_actor
       ON platform_actor.id = e.actor_platform_user_id
     WHERE e.target_user_id = $1 ORDER BY e.occurred_at DESC LIMIT 100`,
    [userId],
  )
  sendJson(response, 200, { events: rows })
})

router.get('/:userId', requireSuperadmin, async (request, response) => {
  const { userId } = request.params
  if (!uuidPattern.test(userId)) {
    response.status(404).json({ error: 'Platform user was not found.' })
    return
  }
  const [userResult, invitationResult, auditResult] = await Promise.all([
    pool.query(
      `SELECT id, identity_subject AS "identitySubject", work_email AS "workEmail",
          display_name AS "displayName", status, mfa_state AS "mfaState",
          invited_at AS "invitedAt", last_sign_in_at AS "lastSignInAt",
          created_at AS "createdAt", updated_at AS "updatedAt"
       FROM platform_users WHERE id = $1`,
      [userId],
    ),
    pool.query(
      `SELECT i.id,
          CASE
            WHEN i.status IN ('pending', 'sent', 'delivery_failed')
              AND i.expires_at <= NOW() THEN 'expired'
            ELSE i.status
          END AS status,
          i.expires_at AS "expiresAt", i.sent_at AS "sentAt",
          i.created_at AS "createdAt", i.resend_count AS "resendCount",
          inviter.email AS "invitedBy"
       FROM platform_invitations i
       JOIN users inviter ON inviter.id = i.invited_by
       WHERE i.user_id = $1 ORDER BY i.created_at DESC LIMIT 20`,
      [userId],
    ),
    pool.query(
      `SELECT e.id, e.action, e.before_json AS "before",
          e.after_json AS "after", e.reason, e.request_id AS "requestId",
          e.occurred_at AS "occurredAt",
          COALESCE(actor.email, platform_actor.work_email) AS "actorEmail"
       FROM platform_user_audit_events e
       LEFT JOIN users actor ON actor.id = e.actor_id
       LEFT JOIN platform_users platform_actor
         ON platform_actor.id = e.actor_platform_user_id
       WHERE e.target_user_id = $1 ORDER BY e.occurred_at DESC LIMIT 20`,
      [userId],
    ),
  ])
  if (userResult.rowCount === 0) {
    response.status(404).json({ error: 'Platform user was not found.' })
    return
  }
  const { rows: roles } = await pool.query(
    `SELECT r.role_key AS "roleKey", r.name, r.description,
        r.privilege_level AS "privilegeLevel",
        json_agg(json_build_object('key', p.permission_key, 'description', p.description)
          ORDER BY p.permission_key)
          FILTER (WHERE p.permission_key IS NOT NULL) AS permissions
     FROM platform_user_roles ur
     JOIN platform_roles r ON r.role_key = ur.role_key
     LEFT JOIN platform_role_permissions rp ON rp.role_key = r.role_key
     LEFT JOIN platform_permissions p ON p.permission_key = rp.permission_key
     WHERE ur.user_id = $1 AND (ur.expires_at IS NULL OR ur.expires_at > NOW())
     GROUP BY r.role_key ORDER BY r.privilege_level DESC`,
    [userId],
  )
  sendJson(response, 200, {
    user: userResult.rows[0],
    roles,
    invitations: invitationResult.rows,
    audit: auditResult.rows,
    identityProviderSettingsPresent: platformOidcConfigured,
    acceptanceEnabled: platformOidcConfigured,
  })
})

router.post(
  '/:userId/resend-invitation',
  requireSuperadmin,
  invitationRateLimit,
  requireCsrf,
  async (request, response, next) => {
    if (!resendConfigured || !platformOidcConfigured) {
      response.status(503).json({
        error: 'Invitation delivery and acceptance require Resend and OIDC. Configure both in the server environment and restart the API.',
      })
      return
    }
    const { userId } = request.params
    if (!uuidPattern.test(userId)) {
      response.status(404).json({ error: 'Platform user was not found.' })
      return
    }
    const action = `platform.user.invitation.resend:${userId}`
    const client = await pool.connect()
    let invitation
    let token
    let user
    let role
    try {
      await client.query('BEGIN')
      const idempotency = await beginIdempotency(client, request, action)
      if (idempotency.replay) {
        await client.query('COMMIT')
        sendJson(response, idempotency.status, idempotency.body)
        return
      }
      const userResult = await client.query(
        `SELECT id, work_email AS email, display_name AS "displayName", status
         FROM platform_users WHERE id = $1 FOR UPDATE`,
        [userId],
      )
      user = userResult.rows[0]
      if (!user || user.status !== 'invited') {
        await client.query('ROLLBACK')
        response.status(409).json({ error: 'Only a pending platform invitation can be resent.' })
        return
      }
      const latestResult = await client.query(
        `SELECT id, status, expires_at AS "expiresAt", resend_count AS "resendCount"
         FROM platform_invitations
         WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [userId],
      )
      const previous = latestResult.rows[0]
      if (
        previous &&
        ['pending', 'sent', 'delivery_failed'].includes(previous.status) &&
        new Date(previous.expiresAt) <= new Date()
      ) {
        await client.query(
          `UPDATE platform_invitations SET status = 'expired' WHERE id = $1`,
          [previous.id],
        )
        await audit(client, request, {
          targetUserId: userId,
          action: 'invitation.expired',
          before: { invitationId: previous.id, status: previous.status },
          after: { invitationId: previous.id, status: 'expired' },
        })
        await client.query('COMMIT')
        response.status(409).json({ error: 'The current invitation has expired. Create a new invitation after reviewing the account.' })
        return
      }
      if (!previous || !['pending', 'sent', 'delivery_failed'].includes(previous.status)) {
        await client.query('ROLLBACK')
        response.status(409).json({ error: 'The current invitation cannot be resent. Create a new invitation after reviewing the account.' })
        return
      }
      const roleResult = await client.query(
        `SELECT r.name, r.role_key AS "roleKey"
         FROM platform_user_roles ur JOIN platform_roles r ON r.role_key = ur.role_key
         WHERE ur.user_id = $1 ORDER BY r.privilege_level DESC LIMIT 1`,
        [userId],
      )
      role = roleResult.rows[0]
      if (!role) {
        await client.query('ROLLBACK')
        response.status(409).json({ error: 'The invited account has no assigned role.' })
        return
      }
      await client.query(
        `UPDATE platform_invitations SET status = 'cancelled' WHERE id = $1`,
        [previous.id],
      )
      invitation = {
        id: randomUUID(),
        userId,
        invitedBy: request.user.id,
        requestId: request.id,
        expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000),
      }
      token = randomBytes(32).toString('base64url')
      await client.query(
        `INSERT INTO platform_invitations
          (id, user_id, token_hash, invited_by, expires_at, status, resend_count)
         VALUES ($1, $2, $3, $4, $5, 'pending', $6)`,
        [
          invitation.id,
          userId,
          createHash('sha256').update(token).digest('hex'),
          request.user.id,
          invitation.expiresAt,
          previous.resendCount + 1,
        ],
      )
      await audit(client, request, {
        targetUserId: userId,
        action: 'invitation.resent',
        before: { invitationId: previous.id, status: previous.status },
        after: { invitationId: invitation.id, status: 'pending', expiresAt: invitation.expiresAt },
      })
      await completeIdempotency(client, request, action, idempotency.key, 202, {
        invitation: { id: invitation.id, userId, status: 'delivery_pending' },
      })
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      if (parseError(error, response)) return
      next(error)
      return
    } finally {
      client.release()
    }
    const delivery = await dispatchInvitation({
      invitation,
      token,
      email: user.email,
      displayName: user.displayName,
      roleName: role.name,
    })
    const status = delivery.delivered ? 200 : 502
    const result = delivery.delivered
      ? {
          invitation: { id: invitation.id, userId, status: 'sent', expiresAt: invitation.expiresAt },
          acceptanceEnabled: true,
          message: 'Replacement invitation email sent. The previous invitation has been invalidated.',
        }
      : { error: delivery.error, invitationId: invitation.id, userId, status: 'delivery_failed' }
    await pool.query(
      `UPDATE platform_idempotency_keys
       SET response_json = $4, response_status = $5
       WHERE actor_id = $1 AND action = $2 AND idempotency_key = $3`,
      [request.user.id, action, request.get('idempotency-key'), result, status],
    )
    sendJson(response, status, result)
  },
)

router.post(
  '/:userId/cancel-invitation',
  requireSuperadmin,
  requireCsrf,
  async (request, response, next) => {
    const { userId } = request.params
    const { reason } = request.body ?? {}
    if (
      !uuidPattern.test(userId) ||
      typeof reason !== 'string' ||
      reason.trim().length < 1 ||
      reason.trim().length > 1000
    ) {
      response.status(400).json({ error: 'A valid platform user ID and cancellation reason are required.' })
      return
    }
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const { rows } = await client.query(
        `SELECT id, status FROM platform_users WHERE id = $1 FOR UPDATE`,
        [userId],
      )
      if (!rows[0] || rows[0].status !== 'invited') {
        await client.query('ROLLBACK')
        response.status(409).json({ error: 'Only a pending platform account can be cancelled.' })
        return
      }
      const invitationResult = await client.query(
        `UPDATE platform_invitations SET status = 'cancelled'
         WHERE user_id = $1 AND status IN ('pending', 'sent', 'delivery_failed')
         RETURNING id`,
        [userId],
      )
      if (invitationResult.rowCount === 0) {
        await client.query('ROLLBACK')
        response.status(409).json({ error: 'No open invitation exists for this account.' })
        return
      }
      await client.query(
        `UPDATE platform_users SET status = 'deactivated', updated_at = NOW()
         WHERE id = $1`,
        [userId],
      )
      await audit(client, request, {
        targetUserId: userId,
        action: 'invitation.cancelled',
        before: { status: 'invited' },
        after: { status: 'deactivated', invitationId: invitationResult.rows[0].id },
        reason: reason.trim(),
      })
      await client.query('COMMIT')
      sendJson(response, 200, { userId, status: 'deactivated', invitationStatus: 'cancelled' })
    } catch (error) {
      await client.query('ROLLBACK')
      next(error)
    } finally {
      client.release()
    }
  },
)

export default router
