import { randomUUID } from 'node:crypto'
import express from 'express'
import session from 'express-session'
import connectPgSimple from 'connect-pg-simple'
import helmet from 'helmet'
import { pool } from './db/pool.js'
import { isProduction, sessionSecret } from './config.js'
import adminRouter from './routes/admin.js'
import authRouter from './routes/auth.js'
import healthRouter from './routes/health.js'
import platformOrganizationsRouter from './routes/platform-organizations.js'
import platformPlansRouter from './routes/platform-plans.js'
import platformUsersRouter, { platformRolesRouter } from './routes/platform-users.js'
import platformAuthRouter from './routes/platform-auth.js'
import platformSupportRouter from './routes/platform-support.js'
import platformSecurityRouter from './routes/platform-security.js'

const PgStore = connectPgSimple(session)

export function createApp() {
  const app = express()

  app.disable('x-powered-by')
  app.set('trust proxy', 'loopback')
  app.use((request, response, next) => {
    request.id = randomUUID()
    response.setHeader('X-Request-ID', request.id)
    next()
  })
  app.use(helmet())
  app.use(express.json({ limit: '10kb' }))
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
  app.use('/api/platform-auth', platformAuthRouter)
  app.use('/api/admin', adminRouter)
  app.use('/api/v1/platform/organizations', platformOrganizationsRouter)
  app.use('/api/v1/platform/users', platformUsersRouter)
  app.use('/api/v1/platform/roles', platformRolesRouter)
  app.use('/api/v1/platform/support', platformSupportRouter)
  app.use('/api/v1/platform', platformSecurityRouter)
  app.use('/api/v1/platform', platformPlansRouter)
  app.use('/api', healthRouter)
  app.use((error, _request, response, next) => {
    console.error('Unhandled API error:', error)
    if (response.headersSent) {
      next(error)
      return
    }

    response.status(500).json({ error: 'An unexpected server error occurred.' })
  })

  return app
}
