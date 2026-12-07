import { createApp } from './app.js'
import { port } from './config.js'
import { migrate } from './db/migrate.js'
import { pool } from './db/pool.js'

try {
  await migrate()
  await pool.query('SELECT 1')
} catch (error) {
  console.error('Could not initialize PostgreSQL:', error)
  await pool.end()
  process.exit(1)
}

const app = createApp()
const server = app.listen(port, '127.0.0.1', () => {
  console.log(`API server listening on http://127.0.0.1:${port}`)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(async () => {
      await pool.end()
      process.exit(0)
    })
  })
}
