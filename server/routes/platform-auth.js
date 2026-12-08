import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { requireCsrf } from '../auth/csrf.js'
import {
  generateEmailCode,
  hashEmailCode,
  matchesEmailCode,
  matchesHash,
} from '../auth/email-code.js'
import { getSessionUser } from '../auth/session.js'
import { resendConfigured, sendEmailCode } from '../email/resend.js'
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
  const id = randomUUID()
  const code = generateEmailCode()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      `UPDATE email_auth_codes SET consumed_at = NOW()
       WHERE invitation_id = $1 AND consumed_at IS NULL`,
      [invitationId],
    )
    await client.query(
      `INSERT INTO email_auth_codes
        (id, email, purpose, code_hash, invitation_id, invitation_token_hash, expires_at)
       VALUES ($1, $2, 'invitation', $3, $4, $5, NOW() + INTERVAL '10 minutes')`,
      [id, email, hashEmailCode(id, email, code), invitationId, tokenHash],
    )
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }

  try {
    await sendEmailCode({ challengeId: id, email, code })
  } catch (error) {
    await pool.query(
      'UPDATE email_auth_codes SET consumed_at = NOW() WHERE id = $1',
      [id],
    )
    throw error
  }
}

router.post(
  '/invitations/start',
  sendLimiter,
  requireCsrf,
  async (request, response) => {
    if (!resendConfigured) {
      response.status(503).json({
        error:
          'Email sign-in is unavailable. Configure RESEND_API_KEY and RESEND_FROM_EMAIL in the server environment, then restart the API.',
      })
      return
    }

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
      invitation.status !== 'sent' ||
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
    const code = typeof request.body?.code === 'string' ? request.body.code : ''
    const pending = request.session.pendingPlatformInvitation
    if (!pending || !/^\d{6}$/.test(code)) {
      response.status(400).json({ error: 'Enter the six-digit code sent to the invited email address.' })
      return
    }

    const client = await pool.connect()
    let platformUserId
    try {
      await client.query('BEGIN')
      const { rows: challengeRows } = await client.query(
        `SELECT id, email, code_hash AS "codeHash", attempts,
            invitation_token_hash AS "invitationTokenHash"
         FROM email_auth_codes
         WHERE invitation_id = $1 AND purpose = 'invitation'
           AND consumed_at IS NULL AND expires_at > NOW() AND attempts < 5
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [pending.invitationId],
      )
      const challenge = challengeRows[0]
      if (
        !challenge ||
        !matchesEmailCode(challenge.id, challenge.email, code, challenge.codeHash)
      ) {
        if (challenge) {
          await client.query(
            `UPDATE email_auth_codes
             SET attempts = attempts + 1,
                 consumed_at = CASE WHEN attempts >= 4 THEN NOW() ELSE consumed_at END
             WHERE id = $1`,
            [challenge.id],
          )
        }
        await client.query('COMMIT')
        response.status(401).json({ error: 'Verification code is invalid or expired.' })
        return
      }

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
        invitation.status !== 'sent' ||
        invitation.userStatus !== 'invited' ||
        new Date(invitation.expiresAt) <= new Date() ||
        challenge.email !== invitation.workEmail.trim().toLowerCase() ||
        !matchesHash(pending.tokenHash, invitation.tokenHash) ||
        !matchesHash(challenge.invitationTokenHash, pending.tokenHash)
      ) {
        await client.query('ROLLBACK')
        response.status(400).json({ error: 'Invitation is invalid, expired, or already used. Contact the person who invited you.' })
        return
      }

      platformUserId = invitation.userId
      await client.query(
        `UPDATE email_auth_codes SET consumed_at = NOW() WHERE id = $1`,
        [challenge.id],
      )
      await client.query(
        `UPDATE platform_invitations SET status = 'accepted', accepted_at = NOW()
         WHERE id = $1`,
        [invitation.id],
      )
      await client.query(
        `UPDATE platform_users
         SET status = 'active', last_sign_in_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [platformUserId],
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
