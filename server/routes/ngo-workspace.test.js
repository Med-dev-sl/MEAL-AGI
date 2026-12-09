import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import express from 'express'
import { pool } from '../db/pool.js'
import ngoWorkspaceRouter from './ngo-workspace.js'

const organizationA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const organizationB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const workspaceMemberId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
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
    if (sql.includes('FROM organization_workspace_project_memberships')) {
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

test('project list search is scoped to the caller project assignments', async () => {
  const projectQueries = []
  await withWorkspaceServer({
    user: { id: 7 },
    query: sessionQueries({
      role: 'member',
      onRecords: (sql, values) => projectQueries.push({ sql, values }),
    }),
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/projects?q=water&page=2&pageSize=10`,
    )
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.deepEqual(result.projects, [])
    assert.ok(projectQueries.length >= 3)
    assert.ok(projectQueries.some(({ sql }) =>
      sql.includes('organization_workspace_project_memberships'),
    ))
    assert.ok(projectQueries.some(({ values }) => values.includes(7)))
  })
})

test('project status transitions require explicit impact confirmation', async () => {
  const transactionQueries = []
  const transactionQuery = async (sql, values) => {
    transactionQueries.push({ sql, values })
    if (sql.includes('FOR UPDATE') && sql.includes("resource_type = 'projects'")) {
      return {
        rows: [{
          status: 'active',
          details: { allowNewSubmissions: true },
          updatedAt: new Date().toISOString(),
        }],
      }
    }
    if (sql.includes("project_role = 'project_manager'")) {
      return { rows: [{}], rowCount: 1 }
    }
    if (sql.includes("COUNT(*) FILTER") && sql.includes("'published'")) {
      return {
        rows: [{ publishedForms: 2, pendingSubmissions: 1, openActions: 3 }],
      }
    }
    return { rows: [], rowCount: 1 }
  }
  await withWorkspaceServer({
    user: { id: 7 },
    query: sessionQueries(),
    transactionQuery,
  }, async (origin) => {
    const endpoint = `${origin}/api/v1/organization/workspaces/${organizationA}/projects/${workspaceMemberId}/status`
    const requestBody = {
      status: 'completed',
      reason: 'Implementation completed',
      allowNewSubmissions: true,
      confirmNoPendingOfflineData: true,
      confirmImpact: false,
    }
    const first = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify(requestBody),
    })
    const firstResult = await first.json()
    assert.equal(first.status, 409)
    assert.equal(firstResult.requiresConfirmation, true)
    assert.deepEqual(firstResult.impact, {
      publishedForms: 2,
      pendingSubmissions: 1,
      openActions: 3,
    })

    const confirmed = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ ...requestBody, confirmImpact: true }),
    })
    assert.equal(confirmed.status, 200)
    assert.ok(transactionQueries.some(({ sql }) =>
      sql.includes('organization_workspace_project_status_events'),
    ))
  })
})

test('project membership cannot revoke the last active project manager', async () => {
  const transactionQueries = []
  const transactionQuery = async (sql, values) => {
    transactionQueries.push({ sql, values })
    if (sql.includes('SELECT status FROM organization_workspace_records')) {
      return { rows: [{ status: 'active' }] }
    }
    if (sql.includes('SELECT project_role AS "projectRole"')) {
      return { rows: [{ projectRole: 'project_manager' }] }
    }
    if (sql.includes('COUNT(*)::INTEGER AS count')) {
      return { rows: [{ count: 1 }] }
    }
    return { rows: [], rowCount: 1 }
  }
  await withWorkspaceServer({
    user: { id: 7 },
    query: sessionQueries(),
    transactionQuery,
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/projects/${workspaceMemberId}/members/${workspaceMemberId}`,
      { method: 'DELETE', headers: { 'X-CSRF-Token': csrf } },
    )
    assert.equal(response.status, 409)
    assert.match((await response.json()).error, /another project manager/i)
    assert.ok(!transactionQueries.some(({ sql }) =>
      sql.includes("SET status = 'revoked'"),
    ))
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
    if (sql.includes('FROM organization_workspace_members')) {
      return { rows: [{}], rowCount: 1 }
    }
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
          status: 'draft',
          managerMemberId: workspaceMemberId,
          details: {
            code: 'WASH-2026',
            summary: 'Improve reliable access to safe water.',
            country: 'Kenya',
            accountableManager: 'Amina Example',
            startDate: '2026-04-01',
            location: 'North district',
            locationToBeConfirmed: false,
            locations: [{ label: 'North district', country: 'Kenya' }],
          },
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
