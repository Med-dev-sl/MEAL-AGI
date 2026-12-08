import { randomBytes } from 'node:crypto'
import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import bcrypt from 'bcryptjs'
import { requireCsrf, issueCsrfToken } from '../auth/csrf.js'
import { getSessionUser } from '../auth/session.js'
import { pool } from '../db/pool.js'
import { isProduction, platformOidcConfigured } from '../config.js'

const router = Router()
const dummyPasswordHash = await bcrypt.hash(randomBytes(32).toString('hex'), 12)

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: 'Too many sign-in attempts. Try again later.' },
})

router.get('/csrf', issueCsrfToken)

router.post('/login', loginLimiter, requireCsrf, async (request, response) => {
  if (platformOidcConfigured) {
    response.status(403).json({
      error: 'Platform sign-in uses your organization identity provider. Continue with platform SSO.',
    })
    return
  }

  const { email, password } = request.body ?? {}
  const normalizedEmail =
    typeof email === 'string' ? email.trim().toLowerCase() : ''

  if (
    normalizedEmail.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) ||
    typeof password !== 'string' ||
    Buffer.byteLength(password) > 72
  ) {
    response.status(401).json({ error: 'Email or password is incorrect.' })
    return
  }

  const { rows } = await pool.query(
    'SELECT id, email, role, password_hash FROM users WHERE email = $1',
    [normalizedEmail],
  )
  const user = rows[0]
  const passwordMatches = await bcrypt.compare(
    password,
    user?.password_hash ?? dummyPasswordHash,
  )

  if (!user || !passwordMatches || user.role !== 'superadmin') {
    response.status(401).json({ error: 'Email or password is incorrect.' })
    return
  }

  await new Promise((resolve, reject) => {
    request.session.regenerate((error) => {
      if (error) reject(error)
      else resolve()
    })
  })

  request.session.userId = user.id
  request.session.csrfToken = randomBytes(32).toString('hex')
  await new Promise((resolve, reject) => {
    request.session.save((error) => {
      if (error) reject(error)
      else resolve()
    })
  })

  response.setHeader('Cache-Control', 'no-store')
  response.json({
    user: { id: user.id, email: user.email, role: user.role },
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
