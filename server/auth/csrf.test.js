import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import test from 'node:test'
import express from 'express'
import { requireCsrf } from './csrf.js'
import { pool } from '../db/pool.js'

async function withCsrfServer(query, run) {
  const originalQuery = pool.query
  pool.query = query
  const app = express()
  app.use((request, response, next) => {
    request.session = { userId: 7, csrfToken: 'cookie-csrf-token' }
    next()
  })
  app.post('/protected', requireCsrf, (_request, response) => response.sendStatus(204))
  const server = createServer(app)
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    await run(`http://127.0.0.1:${address.port}`)
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
    pool.query = originalQuery
  }
}

test('mobile bearer authentication passes CSRF only after token verification', async () => {
  const token = 'a'.repeat(43)
  const tokenHash = createHash('sha256').update(token).digest('hex')
  await withCsrfServer(async (sql, values) => {
    if (sql.includes('FROM mobile_auth_sessions')) {
      return values[0] === tokenHash
        ? { rows: [{ id: 7, email: 'field@example.org', role: 'member', mobileSessionId: 'session' }] }
        : { rows: [] }
    }
    return { rows: [] }
  }, async (origin) => {
    const valid = await fetch(`${origin}/protected`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    })
    assert.equal(valid.status, 204)

    const invalid = await fetch(`${origin}/protected`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${'b'.repeat(43)}` },
    })
    assert.equal(invalid.status, 403)
  })
})

test('browser cookie requests still require the matching CSRF token', async () => {
  await withCsrfServer(async () => ({ rows: [] }), async (origin) => {
    const missing = await fetch(`${origin}/protected`, { method: 'POST' })
    assert.equal(missing.status, 403)

    const valid = await fetch(`${origin}/protected`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': 'cookie-csrf-token' },
    })
    assert.equal(valid.status, 204)
  })
})
