import { createHash, randomBytes } from 'node:crypto'
import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { requireCsrf } from '../auth/csrf.js'
import {
  matchesHash,
} from '../auth/email-code.js'
import { hashPassword, validatePassword } from '../auth/password.js'
import { pool } from '../db/pool.js'

const router = Router()
const invitationPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const tokenPattern = /^[A-Za-z0-9_-]{32,128}$/
const sendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many verification-code requests. Try again later.' },
})
const verifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many verification attempts. Try again later.' },
})

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

function saveSession(request) {
  return new Promise((resolve, reject) => {
    request.session.save((error) => (error ? reject(error) : resolve()))
  })
}

function regenerateSession(request) {
  return new Promise((resolve, reject) => {
    request.session.regenerate((error) => (error ? reject(error) : resolve()))
  })
}

async function issueInvitationCode({ invitationId, tokenHash, email }) {
  return { invitationId, tokenHash, email }
}

router.post(
  '/invitations/start',
  sendLimiter,
  requireCsrf,
  async (request, response) => {
    const { invitationId, token } = request.body ?? {}
    if (
      typeof invitationId !== 'string' ||
      !invitationPattern.test(invitationId) ||
      typeof token !== 'string' ||
      !tokenPattern.test(token)
    ) {
      response.status(400).json({ error: 'Invitation link is invalid or incomplete.' })
      return
    }

    const { rows } = await pool.query(
      `SELECT i.token_hash AS "tokenHash", i.status,
          i.expires_at AS "expiresAt", i.email,
          o.display_name AS "organizationName", o.status AS "organizationStatus",
          c.email AS "contactEmail"
       FROM organization_invitations i
       JOIN organizations o ON o.id = i.organization_id
       JOIN organization_contacts c
         ON c.organization_id = i.organization_id
         AND c.contact_type = i.contact_type
       WHERE i.id = $1`,
      [invitationId],
    )
    const invitation = rows[0]
    if (
      !invitation ||
      !['pending', 'sent'].includes(invitation.status) ||
      ['suspended', 'closure_scheduled', 'closed'].includes(invitation.organizationStatus) ||
      new Date(invitation.expiresAt) <= new Date() ||
      invitation.email !== invitation.contactEmail.trim().toLowerCase() ||
      !matchesHash(hashToken(token), invitation.tokenHash)
    ) {
      response.status(400).json({
        error: 'Invitation is invalid, expired, or no longer matches the organization contact. Contact the platform administrator.',
      })
      return
    }

    const tokenHash = hashToken(token)
    await issueInvitationCode({
      invitationId,
      tokenHash,
      email: invitation.email,
    })
    request.session.pendingOrganizationInvitation = { invitationId, tokenHash }
    await saveSession(request)
    response.setHeader('Cache-Control', 'no-store')
    response.json({
      message: `A verification code has been sent to the invited email address for ${invitation.organizationName}.`,
    })
  },
)

router.post(
  '/invitations/verify',
  verifyLimiter,
  requireCsrf,
  async (request, response) => {
    const password = typeof request.body?.password === 'string' ? request.body.password : ''
    const pending = request.session.pendingOrganizationInvitation
    if (!pending || !validatePassword(password)) {
      response.status(400).json({
        error: 'Password must be 12 to 128 characters.',
      })
      return
    }
    const passwordHash = await hashPassword(password)

    const client = await pool.connect()
    let user
    try {
      await client.query('BEGIN')
      const { rows: invitationRows } = await client.query(
        `SELECT i.id, i.organization_id AS "organizationId",
            i.contact_type AS "contactType", i.email,
            i.token_hash AS "tokenHash", i.status,
            i.expires_at AS "expiresAt", i.invited_by AS "invitedBy",
            o.status AS "organizationStatus", c.email AS "contactEmail"
         FROM organization_invitations i
         JOIN organizations o ON o.id = i.organization_id
         JOIN organization_contacts c
           ON c.organization_id = i.organization_id
           AND c.contact_type = i.contact_type
         WHERE i.id = $1
         FOR UPDATE OF i, o`,
        [pending.invitationId],
      )
      const invitation = invitationRows[0]
      if (
        !invitation ||
        !['pending', 'sent'].includes(invitation.status) ||
        ['suspended', 'closure_scheduled', 'closed'].includes(invitation.organizationStatus) ||
        new Date(invitation.expiresAt) <= new Date() ||
        invitation.email !== invitation.contactEmail.trim().toLowerCase() ||
        !matchesHash(pending.tokenHash, invitation.tokenHash)
      ) {
        await client.query('ROLLBACK')
        response.status(400).json({
          error: 'Invitation is invalid, expired, or no longer matches the organization contact. Contact the platform administrator.',
        })
        return
      }

      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [invitation.email],
      )
      const { rows: userRows } = await client.query(
        `SELECT id, email, role FROM users
         WHERE LOWER(email) = $1 ORDER BY id LIMIT 2 FOR UPDATE`,
        [invitation.email],
      )
      if (userRows.length > 1 || userRows.some((existing) => existing.role === 'superadmin')) {
        await client.query(
          `UPDATE organization_invitations
           SET status = 'cancelled', updated_at = NOW()
           WHERE id = $1`,
          [invitation.id],
        )
        await client.query(
          `INSERT INTO platform_audit_events
            (actor_id, action, resource_type, resource_id, request_id,
             before_metadata, after_metadata)
           VALUES ($1, 'organization.invitation.cancelled', 'organization',
             $2, $3, $4, $5)`,
          [
            invitation.invitedBy,
            invitation.organizationId,
            request.id,
            { invitationId: invitation.id, status: 'sent' },
            { invitationId: invitation.id, status: 'cancelled', reason: 'account_conflict' },
          ],
        )
        await client.query('COMMIT')
        response.status(409).json({
          error: 'This email is already assigned to an incompatible platform account. Contact the platform administrator.',
        })
        return
      }

      user = userRows[0] ?? null
      if (!user) {
        const role = invitation.contactType === 'owner' ? 'admin' : 'member'
        const { rows: createdUsers } = await client.query(
          `INSERT INTO users (email, role, password_hash)
           VALUES ($1, $2, $3)
           RETURNING id, email, role`,
          [invitation.email, role, passwordHash],
        )
        user = createdUsers[0]
      } else if (user) {
        await client.query(
          'UPDATE users SET password_hash = $2 WHERE id = $1',
          [user.id, passwordHash],
        )
      }
      await client.query(
        `UPDATE organization_invitations
         SET status = 'accepted', accepted_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [invitation.id],
      )
      await client.query(
        `INSERT INTO platform_audit_events
          (actor_id, action, resource_type, resource_id, request_id,
           before_metadata, after_metadata)
         VALUES ($1, 'organization.invitation.accepted', 'organization',
           $2, $3, $4, $5)`,
        [
          invitation.invitedBy,
          invitation.organizationId,
          request.id,
          { invitationId: invitation.id, status: 'sent' },
          {
            invitationId: invitation.id,
            contactType: invitation.contactType,
            email: invitation.email,
            accountRole: user.role,
            status: 'accepted',
          },
        ],
      )
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }

    await regenerateSession(request)
    request.session.userId = user.id
    request.session.csrfToken = randomBytes(32).toString('hex')
    await saveSession(request)
    response.setHeader('Cache-Control', 'no-store')
    response.json({ redirectTo: '/workspace' })
  },
)

export default router
