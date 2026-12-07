import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { pool } from './pool.js'

const migrationsDirectory = fileURLToPath(
  new URL('./migrations/', import.meta.url),
)

export async function migrate() {
  const migrationFiles = (await readdir(migrationsDirectory))
    .filter((file) => /^\d+_[a-z0-9_]+\.sql$/.test(file))
    .sort()
  const client = await pool.connect()

  try {
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())',
    )

    for (const file of migrationFiles) {
      const version = file.slice(0, -4)
      const { rows } = await client.query(
        'SELECT 1 FROM schema_migrations WHERE version = $1',
        [version],
      )
      if (rows.length > 0) continue

      const migration = await readFile(
        new URL(`./migrations/${file}`, import.meta.url),
        'utf8',
      )
      await client.query('BEGIN')
      try {
        await client.query(migration)
        await client.query(
          'INSERT INTO schema_migrations (version) VALUES ($1)',
          [version],
        )
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
    }
  } finally {
    client.release()
  }
}
