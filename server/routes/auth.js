import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { requireCsrf, issueCsrfToken } from '../auth/csrf.js'
import {
  generateEmailCode,
  hashEmailCode,
  matchesEmailCode,
} from '../auth/email-code.js'
import { getSessionUser } from '../auth/session.js'
import { resendConfigured, sendEmailCode } from '../email/resend.js'
import { pool } from '../db/pool.js'
import { isProduction } from '../config.js'

const router = Router()
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many verification-code requests. Try again later.' },
})
const verificationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many verification attempts. Try again later.' },
})
const mobileLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many mobile sign-in requests. Try again later.' },
})
const mobileVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many mobile verification attempts. Try again later.' },
})
const mobileTokenPattern = /^[A-Za-z0-9_-]{43,64}$/

function hashMobileToken(token) {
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

async function issueCode({ email, purpose, userId = null, platformUserId = null }) {
  const id = randomUUID()
  const code = generateEmailCode()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      `UPDATE email_auth_codes SET consumed_at = NOW()
       WHERE LOWER(email) = $1 AND purpose = $2 AND consumed_at IS NULL`,
      [email, purpose],
    )
    await client.query(
      `INSERT INTO email_auth_codes
        (id, email, purpose, code_hash, user_id, platform_user_id, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW() + INTERVAL '10 minutes')`,
      [id, email, purpose, hashEmailCode(id, email, code), userId, platformUserId],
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

router.get('/csrf', issueCsrfToken)

router.post('/mobile/login', mobileLoginLimiter, async (request, response) => {
  if (!resendConfigured) {
    response.status(503).json({
      error: 'Email sign-in is unavailable. Contact the platform administrator.',
    })
    return
  }
  const email =
    typeof request.body?.email === 'string'
      ? request.body.email.trim().toLowerCase()
      : ''
  if (email.length > 254 || !emailPattern.test(email)) {
    response.status(400).json({ error: 'Enter a valid email address.' })
    return
  }
  const { rows } = await pool.query(
    `SELECT u.id, u.email
     FROM users u
     WHERE LOWER(u.email) = $1 AND u.role IN ('admin', 'member')
       AND EXISTS (
         SELECT 1 FROM organizations o
         LEFT JOIN organization_contacts contact
           ON contact.organization_id = o.id
          AND LOWER(contact.email) = LOWER(u.email)
          AND contact.contact_type IN ('owner', 'operational')
         LEFT JOIN organization_workspace_members member
           ON member.organization_id = o.id AND member.user_id = u.id
          AND member.status = 'active'
         WHERE o.status = 'active'
           AND (contact.organization_id IS NOT NULL OR member.id IS NOT NULL)
       )
     ORDER BY u.id LIMIT 1`,
    [email],
  )
  if (rows[0]) {
    await issueCode({
      email: rows[0].email.trim().toLowerCase(),
      purpose: 'login',
      userId: rows[0].id,
    })
  }
  response.setHeader('Cache-Control', 'no-store')
  response.json({
    message: 'If an active organization account exists for this email, a verification code has been sent.',
  })
})

router.post('/mobile/verify', mobileVerifyLimiter, async (request, response) => {
  const email =
    typeof request.body?.email === 'string'
      ? request.body.email.trim().toLowerCase()
      : ''
  const code = typeof request.body?.code === 'string' ? request.body.code : ''
  if (
    email.length > 254 ||
    !emailPattern.test(email) ||
    !/^\d{6}$/.test(code)
  ) {
    response.status(400).json({ error: 'Enter a valid email address and six-digit code.' })
    return
  }

  const accessToken = randomBytes(32).toString('base64url')
  const refreshToken = randomBytes(48).toString('base64url')
  const client = await pool.connect()
  let user
  try {
    await client.query('BEGIN')
    const { rows: challengeRows } = await client.query(
      `SELECT id, code_hash AS "codeHash", attempts, user_id AS "userId"
       FROM email_auth_codes
       WHERE LOWER(email) = $1 AND purpose = 'login'
         AND user_id IS NOT NULL AND platform_user_id IS NULL
         AND consumed_at IS NULL AND expires_at > NOW() AND attempts < 5
       ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [email],
    )
    const challenge = challengeRows[0]
    if (
      !challenge ||
      !matchesEmailCode(challenge.id, email, code, challenge.codeHash)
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

    const { rows: userRows } = await client.query(
      `SELECT u.id, u.email, u.role
       FROM users u
       WHERE u.id = $1 AND u.role IN ('admin', 'member')
         AND EXISTS (
           SELECT 1 FROM organizations o
           LEFT JOIN organization_contacts contact
             ON contact.organization_id = o.id
            AND LOWER(contact.email) = LOWER(u.email)
            AND contact.contact_type IN ('owner', 'operational')
           LEFT JOIN organization_workspace_members member
             ON member.organization_id = o.id AND member.user_id = u.id
            AND member.status = 'active'
           WHERE o.status = 'active'
             AND (contact.organization_id IS NOT NULL OR member.id IS NOT NULL)
         )
       FOR UPDATE`,
      [challenge.userId],
    )
    user = userRows[0]
    if (!user || user.email.trim().toLowerCase() !== email) {
      await client.query('ROLLBACK')
      response.status(401).json({ error: 'Verification code is invalid or expired.' })
      return
    }
    await client.query(
      'UPDATE email_auth_codes SET consumed_at = NOW() WHERE id = $1',
      [challenge.id],
    )
    await client.query(
      `INSERT INTO mobile_auth_sessions
        (id, user_id, access_token_hash, access_expires_at,
         refresh_token_hash, refresh_expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '15 minutes',
         $4, NOW() + INTERVAL '30 days')`,
      [
        randomUUID(),
        user.id,
        hashMobileToken(accessToken),
        hashMobileToken(refreshToken),
      ],
    )
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  response.setHeader('Cache-Control', 'no-store')
  response.json({
    user: { id: user.id, email: user.email, role: user.role },
    accessToken,
    refreshToken,
    accessExpiresIn: 900,
    refreshExpiresIn: 30 * 24 * 60 * 60,
  })
})

router.post('/mobile/refresh', mobileVerifyLimiter, async (request, response) => {
  const refreshToken = request.body?.refreshToken
  if (typeof refreshToken !== 'string' || !mobileTokenPattern.test(refreshToken)) {
    response.status(401).json({ error: 'Mobile session is invalid or expired. Sign in again.' })
    return
  }
  const presentedHash = hashMobileToken(refreshToken)
  const accessToken = randomBytes(32).toString('base64url')
  const nextRefreshToken = randomBytes(48).toString('base64url')
  const client = await pool.connect()
  let result
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT id, user_id AS "userId", refresh_token_hash AS "refreshTokenHash",
          previous_refresh_token_hash AS "previousRefreshTokenHash",
          refresh_expires_at AS "refreshExpiresAt", revoked_at AS "revokedAt"
       FROM mobile_auth_sessions
       WHERE refresh_token_hash = $1 OR previous_refresh_token_hash = $1
       FOR UPDATE`,
      [presentedHash],
    )
    const session = rows[0]
    if (!session || session.revokedAt || new Date(session.refreshExpiresAt) <= new Date()) {
      if (session && !session.revokedAt) {
        await client.query(
          'UPDATE mobile_auth_sessions SET revoked_at = NOW() WHERE id = $1',
          [session.id],
        )
      }
      await client.query('COMMIT')
      response.status(401).json({ error: 'Mobile session is invalid or expired. Sign in again.' })
      return
    }
    if (session.previousRefreshTokenHash === presentedHash) {
      await client.query(
        'UPDATE mobile_auth_sessions SET revoked_at = NOW() WHERE id = $1',
        [session.id],
      )
      await client.query('COMMIT')
      response.status(401).json({ error: 'This refresh token was already used. Sign in again.' })
      return
    }
    const { rows: userRows } = await client.query(
      `SELECT id, email, role FROM users
       WHERE id = $1 AND role IN ('admin', 'member')`,
      [session.userId],
    )
    if (!userRows[0]) {
      await client.query(
        'UPDATE mobile_auth_sessions SET revoked_at = NOW() WHERE id = $1',
        [session.id],
      )
      await client.query('COMMIT')
      response.status(401).json({ error: 'Mobile session is invalid or expired. Sign in again.' })
      return
    }
    await client.query(
      `UPDATE mobile_auth_sessions
       SET previous_refresh_token_hash = refresh_token_hash,
           refresh_token_hash = $2,
           access_token_hash = $3,
           access_expires_at = NOW() + INTERVAL '15 minutes',
           refresh_expires_at = NOW() + INTERVAL '30 days',
           last_used_at = NOW()
       WHERE id = $1`,
      [session.id, hashMobileToken(nextRefreshToken), hashMobileToken(accessToken)],
    )
    await client.query('COMMIT')
    result = { user: userRows[0] }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  response.setHeader('Cache-Control', 'no-store')
  response.json({
    ...result,
    accessToken,
    refreshToken: nextRefreshToken,
    accessExpiresIn: 900,
    refreshExpiresIn: 30 * 24 * 60 * 60,
  })
})

router.post('/mobile/logout', requireCsrf, async (request, response) => {
  const user = await getSessionUser(request)
  if (!user?.isMobileAuth || !user.mobileSessionId) {
    response.status(401).json({ error: 'Mobile sign-in is required.' })
    return
  }
  await pool.query(
    `UPDATE mobile_auth_sessions SET revoked_at = NOW()
     WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [user.mobileSessionId, user.id],
  )
  response.status(204).end()
})

router.post('/login', loginLimiter, requireCsrf, async (request, response) => {
  if (!resendConfigured) {
    response.status(503).json({
      error:
        'Email sign-in is unavailable. Configure RESEND_API_KEY and RESEND_FROM_EMAIL in the server environment, then restart the API.',
    })
    return
  }

  const email =
    typeof request.body?.email === 'string'
      ? request.body.email.trim().toLowerCase()
      : ''
  if (email.length > 254 || !emailPattern.test(email)) {
    response.status(400).json({ error: 'Enter a valid email address.' })
    return
  }

  const { rows: users } = await pool.query(
    `SELECT id FROM users WHERE LOWER(email) = $1 ORDER BY id LIMIT 1`,
    [email],
  )
  if (users[0]) {
    await issueCode({
      email,
      purpose: 'login',
      userId: users[0].id,
    })
  } else {
    const { rows: platformUsers } = await pool.query(
      `SELECT id FROM platform_users
       WHERE LOWER(work_email) = $1 AND status = 'active'`,
      [email],
    )
    if (platformUsers[0]) {
      await issueCode({
        email,
        purpose: 'login',
        platformUserId: platformUsers[0].id,
      })
    }
  }

  response.setHeader('Cache-Control', 'no-store')
  response.json({
    message: 'If an active account exists for this email, a verification code has been sent.',
  })
})

router.post('/verify', verificationLimiter, requireCsrf, async (request, response) => {
  const email =
    typeof request.body?.email === 'string'
      ? request.body.email.trim().toLowerCase()
      : ''
  const code = typeof request.body?.code === 'string' ? request.body.code : ''
  if (
    email.length > 254 ||
    !emailPattern.test(email) ||
    !/^\d{6}$/.test(code)
  ) {
    response.status(400).json({ error: 'Enter a valid email address and six-digit code.' })
    return
  }

  const client = await pool.connect()
  let user
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT id, code_hash AS "codeHash", attempts,
          user_id AS "userId", platform_user_id AS "platformUserId"
       FROM email_auth_codes
       WHERE LOWER(email) = $1 AND purpose = 'login'
         AND consumed_at IS NULL AND expires_at > NOW() AND attempts < 5
       ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [email],
    )
    const challenge = rows[0]
    if (
      !challenge ||
      !matchesEmailCode(challenge.id, email, code, challenge.codeHash)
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

    if (challenge.userId) {
      const { rows: userRows } = await client.query(
        'SELECT id, email, role FROM users WHERE id = $1',
        [challenge.userId],
      )
      user = userRows[0]
    } else {
      const { rows: platformUserRows } = await client.query(
        `SELECT id, work_email AS email, display_name AS "displayName"
         FROM platform_users WHERE id = $1 AND status = 'active'`,
        [challenge.platformUserId],
      )
      user = platformUserRows[0]
        ? { ...platformUserRows[0], role: 'platform_staff' }
        : null
      if (user) {
        await client.query(
          'UPDATE platform_users SET last_sign_in_at = NOW() WHERE id = $1',
          [challenge.platformUserId],
        )
        await client.query(
          `INSERT INTO platform_user_audit_events
            (actor_platform_user_id, target_user_id, action, after_json, request_id)
           VALUES ($1, $1, 'authentication.email_code_success', $2, $3)`,
          [
            challenge.platformUserId,
            { method: 'email_code' },
            request.id,
          ],
        )
      }
    }

    if (!user) {
      await client.query('ROLLBACK')
      response.status(401).json({ error: 'Verification code is invalid or expired.' })
      return
    }
    await client.query(
      'UPDATE email_auth_codes SET consumed_at = NOW() WHERE id = $1',
      [challenge.id],
    )
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }

  await regenerateSession(request)
  if (user.role === 'platform_staff') {
    request.session.platformUserId = user.id
    request.session.cookie.maxAge = 30 * 60 * 1000
  } else {
    request.session.userId = user.id
  }
  request.session.csrfToken = randomBytes(32).toString('hex')
  await saveSession(request)
  response.setHeader('Cache-Control', 'no-store')
  response.json({
    user: { email: user.email, role: user.role },
    redirectTo:
      user.role === 'superadmin'
        ? '/dashboard'
        : user.role === 'platform_staff'
          ? '/platform/console'
          : '/workspace',
  })
})

router.get('/me', async (request, response) => {
  const user = await getSessionUser(request)

  if (!user) {
    response.status(401).json({ error: 'Sign-in required.' })
    return
  }

  response.setHeader('Cache-Control', 'no-store')
  response.json({ user })
})

router.post('/logout', requireCsrf, async (request, response, next) => {
  request.session.destroy((error) => {
    if (error) {
      next(error)
      return
    }

    response.clearCookie('meal.sid', {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProduction,
      path: '/',
    })
    response.status(204).end()
  })
})

export default router
