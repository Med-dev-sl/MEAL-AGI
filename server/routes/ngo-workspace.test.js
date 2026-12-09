import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import express from 'express'
import { pool } from '../db/pool.js'
import ngoWorkspaceRouter from './ngo-workspace.js'

const organizationA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const organizationB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const csrf = 'test-csrf-token'

async function withWorkspaceServer({ user, query, transactionQuery }, run) {
  const originalQuery = pool.query
  const originalConnect = pool.connect
  pool.query = query
  if (transactionQuery) {
    pool.connect = async () => ({
      query: transactionQuery,
      release() {},
    })
  }

  const app = express()
  app.use(express.json())
  app.use((request, response, next) => {
    request.id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    request.session = { userId: user.id, csrfToken: csrf }
    next()
  })
  app.use('/api/v1/organization/workspaces', ngoWorkspaceRouter)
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
    pool.connect = originalConnect
  }
}

function sessionQueries({ role = 'admin', organizationId = organizationA, onRecords } = {}) {
  return async (sql, values) => {
    if (sql.includes('FROM users WHERE id = $1')) {
      return { rows: [{ id: 7, email: 'owner@example.org', role }] }
    }
    if (sql.includes('FROM organizations o')) {
      return {
        rows: values[0] === organizationId
          ? [{ id: organizationId, status: 'active', contactType: 'owner' }]
          : [],
      }
    }
    if (sql.includes('FROM organization_plan_assignments')) {
      return { rows: [] }
    }
    if (sql.includes('FROM organization_workspace_records')) {
      onRecords?.(sql, values)
      return { rows: [] }
    }
    throw new Error(`Unexpected query: ${sql}`)
  }
}

test('workspace record reads do not cross organization boundaries', async () => {
  let recordQueries = 0
  await withWorkspaceServer({
    user: { id: 7 },
    query: sessionQueries({ onRecords: () => { recordQueries += 1 } }),
  }, async (origin) => {
    const allowed = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/records/projects`,
    )
    assert.equal(allowed.status, 200)

    const denied = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationB}/records/projects`,
    )
    assert.equal(denied.status, 404)
    assert.equal(recordQueries, 1)
  })
})

test('members cannot read the owner-only people directory', async () => {
  let recordQueries = 0
  await withWorkspaceServer({
    user: { id: 7 },
    query: sessionQueries({
      role: 'member',
      onRecords: () => { recordQueries += 1 },
    }),
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/records/people`,
    )
    assert.equal(response.status, 403)
    assert.equal(recordQueries, 0)
  })
})

test('form access fails closed when the assigned plan has no entitlement', async () => {
  let recordQueries = 0
  await withWorkspaceServer({
    user: { id: 7 },
    query: sessionQueries({ onRecords: () => { recordQueries += 1 } }),
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/records/forms`,
    )
    assert.equal(response.status, 403)
    assert.equal(recordQueries, 0)
  })
})

test('workspace managers can create records and audit them in the same tenant', async () => {
  const transactionQueries = []
  const transactionQuery = async (sql, values) => {
    transactionQueries.push({ sql, values })
    if (sql.startsWith('INSERT INTO organization_workspace_records')) {
      return {
        rows: [{
          id: values[0],
          resourceType: values[2],
          title: values[3],
          status: values[4],
          details: JSON.parse(values[5]),
        }],
      }
    }
    return { rows: [] }
  }
  await withWorkspaceServer({
    user: { id: 7 },
    query: sessionQueries(),
    transactionQuery,
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/records/projects`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
        },
        body: JSON.stringify({
          title: 'Water access',
          status: 'active',
          details: { location: 'North district' },
        }),
      },
    )
    const result = await response.json()
    assert.equal(response.status, 201)
    assert.equal(result.record.title, 'Water access')
    const createQuery = transactionQueries.find(({ sql }) =>
      sql.startsWith('INSERT INTO organization_workspace_records'),
    )
    const auditQuery = transactionQueries.find(({ sql }) =>
      sql.startsWith('INSERT INTO organization_workspace_audit_events'),
    )
    assert.equal(createQuery.values[1], organizationA)
    assert.equal(auditQuery.values[0], organizationA)
  })
})
