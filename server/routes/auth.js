import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { requireCsrf, issueCsrfToken } from '../auth/csrf.js'
import { hashPassword, validatePassword, verifyPassword } from '../auth/password.js'
import { getSessionUser } from '../auth/session.js'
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

router.get('/csrf', issueCsrfToken)

router.post('/mobile/login', mobileLoginLimiter, async (request, response) => {
  const email =
    typeof request.body?.email === 'string'
      ? request.body.email.trim().toLowerCase()
      : ''
  const password = typeof request.body?.password === 'string' ? request.body.password : ''
  if (email.length > 254 || !emailPattern.test(email) || !password) {
    response.status(400).json({ error: 'Enter your email address and password.' })
    return
  }
  const { rows } = await pool.query(
    `SELECT u.id, u.email, u.role, u.password_hash AS "passwordHash",
        u.must_change_password AS "mustChangePassword"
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
  const user = rows[0]
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    response.status(401).json({ error: 'Email or password is incorrect.' })
    return
  }
  if (user.mustChangePassword) {
    response.status(403).json({
      error: 'Your password must be changed before mobile sign-in.',
      requiresPasswordChange: true,
    })
    return
  }

  const accessToken = randomBytes(32).toString('base64url')
  const refreshToken = randomBytes(48).toString('base64url')
  await pool.query(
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
  response.setHeader('Cache-Control', 'no-store')
  response.json({
    user: { id: user.id, email: user.email, role: user.role },
    accessToken,
    refreshToken,
    accessExpiresIn: 900,
    refreshExpiresIn: 30 * 24 * 60 * 60,
  })
})

router.post('/mobile/verify', mobileVerifyLimiter, async (request, response) => {
  response.status(410).json({
    error: 'Verification codes are no longer supported. Sign in with your password.',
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
       WHERE id = $1 AND role IN ('admin', 'member')
         AND must_change_password = FALSE`,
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
  const email =
    typeof request.body?.email === 'string'
      ? request.body.email.trim().toLowerCase()
      : ''
  const password = typeof request.body?.password === 'string' ? request.body.password : ''
  if (email.length > 254 || !emailPattern.test(email) || !password) {
    response.status(400).json({ error: 'Enter your email address and password.' })
    return
  }

  const { rows: users } = await pool.query(
    `SELECT id, email, role, password_hash AS "passwordHash",
        must_change_password AS "mustChangePassword"
     FROM users WHERE LOWER(email) = $1 ORDER BY id LIMIT 1`,
    [email],
  )
  let user = users[0] ?? null
  if (!user) {
    const { rows: platformUsers } = await pool.query(
      `SELECT id, work_email AS email, display_name AS "displayName",
          password_hash AS "passwordHash"
       FROM platform_users
       WHERE LOWER(work_email) = $1 AND status = 'active'`,
      [email],
    )
    if (platformUsers[0]) {
      user = { ...platformUsers[0], role: 'platform_staff' }
    }
  }

  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    response.status(401).json({ error: 'Email or password is incorrect.' })
    return
  }

  if (['admin', 'member'].includes(user.role) && user.mustChangePassword) {
    await regenerateSession(request)
    request.session.passwordChangeUserId = user.id
    request.session.csrfToken = randomBytes(32).toString('hex')
    await saveSession(request)
    response.setHeader('Cache-Control', 'no-store')
    response.json({
      user: { email: user.email, role: user.role },
      redirectTo: '/change-password',
      requiresPasswordChange: true,
    })
    return
  }

  if (user.role === 'platform_staff') {
    await pool.query(
      'UPDATE platform_users SET last_sign_in_at = NOW() WHERE id = $1',
      [user.id],
    )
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

router.post('/change-password', requireCsrf, async (request, response) => {
  const password = typeof request.body?.password === 'string' ? request.body.password : ''
  const passwordChangeUserId = request.session.passwordChangeUserId
  if (!passwordChangeUserId) {
    response.status(401).json({ error: 'Sign in is required to change this password.' })
    return
  }
  if (!validatePassword(password)) {
    response.status(400).json({ error: 'Password must be 12 to 128 characters.' })
    return
  }

  const { rows: accountRows } = await pool.query(
    `SELECT password_hash AS "passwordHash"
     FROM users
     WHERE id = $1 AND role IN ('admin', 'member')
       AND must_change_password = TRUE`,
    [passwordChangeUserId],
  )
  if (!accountRows[0]) {
    response.status(409).json({ error: 'This password change is no longer required. Sign in again.' })
    return
  }
  if (await verifyPassword(password, accountRows[0].passwordHash)) {
    response.status(400).json({ error: 'Choose a password different from your temporary password.' })
    return
  }

  const passwordHash = await hashPassword(password)
  const { rows } = await pool.query(
    `UPDATE users
     SET password_hash = $2, must_change_password = FALSE
     WHERE id = $1 AND role IN ('admin', 'member')
       AND must_change_password = TRUE
     RETURNING id, role`,
    [passwordChangeUserId, passwordHash],
  )
  if (!rows[0]) {
    response.status(409).json({ error: 'This password change is no longer required. Sign in again.' })
    return
  }
  await pool.query(
    `UPDATE mobile_auth_sessions SET revoked_at = NOW()
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [rows[0].id],
  )

  await regenerateSession(request)
  request.session.userId = rows[0].id
  request.session.csrfToken = randomBytes(32).toString('hex')
  await saveSession(request)
  response.setHeader('Cache-Control', 'no-store')
  response.json({ redirectTo: '/workspace' })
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
