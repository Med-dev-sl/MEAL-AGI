import { createApp } from './app.js'
import { port } from './config.js'
import { startConfigPropagationLoop } from './config/service.js'
import { migrate } from './db/migrate.js'
import { pool } from './db/pool.js'
import {
  resumeReportExports,
  startReportExportMaintenance,
} from './reports/export-jobs.js'

try {
  await migrate()
  await pool.query('SELECT 1')
} catch (error) {
  console.error('Could not initialize PostgreSQL:', error)
  await pool.end()
  process.exit(1)
}

const bootstrapEmail = process.env.BOOTSTRAP_SUPERADMIN_EMAIL?.trim().toLowerCase()
if (bootstrapEmail) {
  try {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(bootstrapEmail) || bootstrapEmail.length > 254) {
      throw new Error('BOOTSTRAP_SUPERADMIN_EMAIL is not a valid email address.')
    }
    const { rows } = await pool.query(
      "SELECT id FROM users WHERE role = 'superadmin' LIMIT 1",
    )
    if (rows.length === 0) {
      await pool.query(
        `INSERT INTO users (email, role) VALUES ($1, 'superadmin')
         ON CONFLICT (email) DO NOTHING`,
        [bootstrapEmail],
      )
      console.log('Created the initial superadmin account from BOOTSTRAP_SUPERADMIN_EMAIL.')
    }
  } catch (error) {
    console.error('Could not create the bootstrap superadmin account:', error.message)
  }
}

startConfigPropagationLoop()
try {
  await resumeReportExports()
  startReportExportMaintenance()
} catch (error) {
  console.error('Could not resume pending report exports:', error)
}

const app = createApp()
const server = app.listen(port, '0.0.0.0', () => {
  console.log(`API server listening on http://0.0.0.0:${port}`)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(async () => {
      await pool.end()
      process.exit(0)
    })
  })
}
