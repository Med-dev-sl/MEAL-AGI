import { createHash, randomBytes } from 'node:crypto'
import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { requireCsrf } from '../auth/csrf.js'
import {
  matchesHash,
} from '../auth/email-code.js'
import { hashPassword, validatePassword } from '../auth/password.js'
import { getSessionUser } from '../auth/session.js'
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
      `SELECT i.token_hash AS "tokenHash", i.status, i.expires_at AS "expiresAt",
          pu.status AS "userStatus", pu.work_email AS "workEmail"
       FROM platform_invitations i
       JOIN platform_users pu ON pu.id = i.user_id
       WHERE i.id = $1`,
      [invitationId],
    )
    const invitation = rows[0]
    if (
      !invitation ||
      !['pending', 'sent'].includes(invitation.status) ||
      invitation.userStatus !== 'invited' ||
      new Date(invitation.expiresAt) <= new Date() ||
      !matchesHash(hashToken(token), invitation.tokenHash)
    ) {
      response.status(400).json({ error: 'Invitation is invalid, expired, or already used. Contact the person who invited you.' })
      return
    }

    const normalizedEmail = invitation.workEmail.trim().toLowerCase()
    const tokenHash = hashToken(token)
    await issueInvitationCode({
      invitationId,
      tokenHash,
      email: normalizedEmail,
    })
    request.session.pendingPlatformInvitation = { invitationId, tokenHash }
    await saveSession(request)
    response.setHeader('Cache-Control', 'no-store')
    response.json({
      message: 'If this invitation is valid, a verification code has been sent to its email address.',
    })
  },
)

router.post(
  '/invitations/verify',
  verifyLimiter,
  requireCsrf,
  async (request, response) => {
    const password = typeof request.body?.password === 'string' ? request.body.password : ''
    const pending = request.session.pendingPlatformInvitation
    if (!pending || !validatePassword(password)) {
      response.status(400).json({ error: 'Password must be 12 to 128 characters.' })
      return
    }
    const passwordHash = await hashPassword(password)

    const client = await pool.connect()
    let platformUserId
    try {
      await client.query('BEGIN')
      const { rows: invitationRows } = await client.query(
        `SELECT i.id, i.user_id AS "userId", i.token_hash AS "tokenHash",
            i.status, i.expires_at AS "expiresAt",
            pu.work_email AS "workEmail", pu.status AS "userStatus"
         FROM platform_invitations i
         JOIN platform_users pu ON pu.id = i.user_id
         WHERE i.id = $1 FOR UPDATE OF i, pu`,
        [pending.invitationId],
      )
      const invitation = invitationRows[0]
      if (
        !invitation ||
        !['pending', 'sent'].includes(invitation.status) ||
        invitation.userStatus !== 'invited' ||
        new Date(invitation.expiresAt) <= new Date() ||
        !matchesHash(pending.tokenHash, invitation.tokenHash)
      ) {
        await client.query('ROLLBACK')
        response.status(400).json({ error: 'Invitation is invalid, expired, or already used. Contact the person who invited you.' })
        return
      }

      platformUserId = invitation.userId
      await client.query(
        `UPDATE platform_invitations SET status = 'accepted', accepted_at = NOW()
         WHERE id = $1`,
        [invitation.id],
      )
      await client.query(
        `UPDATE platform_users
         SET status = 'active', password_hash = $2,
             last_sign_in_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [platformUserId, passwordHash],
      )
      await client.query(
        `INSERT INTO platform_user_audit_events
          (actor_platform_user_id, target_user_id, action, after_json, request_id)
         VALUES ($1, $1, 'invitation.accepted', $2, $3)`,
        [
          platformUserId,
          { invitationId: invitation.id, authenticationMethod: 'email_code' },
          request.id,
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
    request.session.platformUserId = platformUserId
    request.session.csrfToken = randomBytes(32).toString('hex')
    request.session.cookie.maxAge = 30 * 60 * 1000
    await saveSession(request)
    response.setHeader('Cache-Control', 'no-store')
    response.json({ redirectTo: '/platform/console' })
  },
)

router.get('/me', async (request, response) => {
  const user = request.session.platformUserId
    ? await getSessionUser(request)
    : null
  if (!user) {
    response.status(401).json({ error: 'Platform sign-in required.' })
    return
  }

  response.setHeader('Cache-Control', 'no-store')
  response.json({
    user: {
      id: user.platformUserId,
      email: user.email,
      displayName: user.displayName,
      role: user.role,
      roles: user.platformRoles,
      permissions: user.permissions,
    },
  })
})

export default router
