import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { pool } from './pool.js'

const migrationUrl = new URL('./migrations/001_users.sql', import.meta.url)
const migrationVersion = '001_users'

export async function migrate() {
  const migration = await readFile(fileURLToPath(migrationUrl), 'utf8')
  const client = await pool.connect()

  try {
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())')
    const { rows } = await client.query(
      'SELECT 1 FROM schema_migrations WHERE version = $1',
      [migrationVersion],
    )

    if (rows.length > 0) {
      return
    }

    await client.query('BEGIN')
    await client.query(migration)
    await client.query(
      'INSERT INTO schema_migrations (version) VALUES ($1)',
      [migrationVersion],
    )
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
