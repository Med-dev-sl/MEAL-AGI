import { randomUUID } from 'node:crypto'
import express from 'express'
import session from 'express-session'
import connectPgSimple from 'connect-pg-simple'
import helmet from 'helmet'
import { pool } from './db/pool.js'
import { isProduction, sessionSecret } from './config.js'
import adminRouter from './routes/admin.js'
import authRouter from './routes/auth.js'
import organizationAuthRouter from './routes/organization-auth.js'
import healthRouter from './routes/health.js'
import platformOrganizationsRouter from './routes/platform-organizations.js'
import platformPlansRouter from './routes/platform-plans.js'
import platformUsersRouter, { platformRolesRouter } from './routes/platform-users.js'
import platformAuthRouter from './routes/platform-auth.js'
import platformSupportRouter from './routes/platform-support.js'
import platformSecurityRouter from './routes/platform-security.js'
import platformHealthRouter from './routes/platform-health.js'
import platformConfigRouter from './routes/platform-config.js'
import platformIntegrationsRouter, {
  organizationRouter as organizationIntegrationsRouter,
} from './routes/platform-integrations.js'
import platformReleasesRouter from './routes/platform-releases.js'
import { recordRequestMetric } from './health/request-metrics.js'
import ngoWorkspaceRouter from './routes/ngo-workspace.js'

const PgStore = connectPgSimple(session)

export function createApp() {
  const app = express()

  app.disable('x-powered-by')
  // Render (and Vercel when proxying) terminates TLS in front of the app.
  // Trust one hop so secure cookies, rate limiting, and client IPs work.
  app.set('trust proxy', isProduction ? 1 : 'loopback')
  app.use((request, response, next) => {
    request.id = randomUUID()
    response.setHeader('X-Request-ID', request.id)
    const startedAt = process.hrtime.bigint()
    response.on('finish', () => {
      recordRequestMetric({
        durationMs: Number(process.hrtime.bigint() - startedAt) / 1e6,
        statusCode: response.statusCode,
      })
    })
    next()
  })
  app.use(helmet())
  // Release notes allow 20,000 characters and rollout allowlists can hold up
  // to 500 organization IDs, so a 10 KB cap rejected valid requests.
  app.use(express.json({ limit: '256kb' }))
  app.use(
    session({
      name: 'meal.sid',
      secret: sessionSecret,
      store: new PgStore({
        pool,
        tableName: 'user_sessions',
        createTableIfMissing: true,
      }),
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: isProduction,
        maxAge: 8 * 60 * 60 * 1000,
        path: '/',
      },
    }),
  )
  app.use('/api/auth', authRouter)
  app.use('/api/organization-auth', organizationAuthRouter)
  app.use('/api/platform-auth', platformAuthRouter)
  app.use('/api/admin', adminRouter)
  app.use('/api/v1/platform/organizations', platformOrganizationsRouter)
  app.use('/api/v1/platform/users', platformUsersRouter)
  app.use('/api/v1/platform/roles', platformRolesRouter)
  app.use('/api/v1/platform/support', platformSupportRouter)
  app.use('/api/v1/platform', platformSecurityRouter)
  app.use('/api/v1/platform', platformHealthRouter)
  app.use('/api/v1/platform', platformConfigRouter)
  app.use('/api/v1/platform', platformIntegrationsRouter)
  app.use('/api/v1/platform', platformReleasesRouter)
  app.use('/api/v1', organizationIntegrationsRouter)
  app.use('/api/v1/organization/workspaces', ngoWorkspaceRouter)
  app.use('/api/v1/platform', platformPlansRouter)
  app.use('/api', healthRouter)
  app.use((error, request, response, next) => {
    console.error(
      `Unhandled API error [${request.id}] ${request.method} ${request.originalUrl}:`,
      error,
    )
    if (response.headersSent) {
      next(error)
      return
    }

    if (error.type === 'entity.too.large') {
      response.status(413).json({
        error: 'The request is too large. Reduce the content and try again.',
      })
      return
    }

    if (error.type === 'entity.parse.failed') {
      response.status(400).json({ error: 'The request body is not valid JSON.' })
      return
    }

    const status = Number.isInteger(error.status) ? error.status : 500
    if (status >= 400 && status < 500) {
      response.status(status).json({ error: 'The request could not be processed.' })
      return
    }

    response.status(500).json({ error: 'An unexpected server error occurred.' })
  })

  return app
}
