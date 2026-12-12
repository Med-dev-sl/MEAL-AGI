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

test('learning actions cannot link a review from a different project', async () => {
  const projectId = '88888888-8888-4888-8888-888888888888'
  const reviewId = '99999999-9999-4999-8999-999999999999'
  const transactionQuery = async (sql) => {
    if (sql.includes("SELECT details->>'projectId' AS \"projectId\"")) {
      return { rows: [{ projectId }] }
    }
    if (sql.includes('SELECT 1 FROM organization_workspace_records')) {
      return { rows: [{}], rowCount: 1 }
    }
    if (sql.startsWith('INSERT INTO organization_workspace_records')) {
      assert.fail('Invalid action must not be inserted.')
    }
    return { rows: [], rowCount: 1 }
  }
  await withWorkspaceServer({
    user: { id: 7 },
    query: sessionQueries(),
    transactionQuery,
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/records/actions`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
        },
        body: JSON.stringify({
          title: 'Review follow-up',
          status: 'open',
          details: {
            description: 'Complete an action from a different project review.',
            reviewId,
            assignee: 'Project owner',
            dueDate: '2026-12-20',
            priority: 'normal',
          },
        }),
      },
    )
    const result = await response.json()
    assert.equal(response.status, 400)
    assert.match(result.error, /same project/)
  })
})

test('assigned form submissions return idempotent receipts and reject changed retries', async () => {
  const formId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  const assignmentId = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
  const versionId = '99999999-9999-4999-8999-999999999999'
  const projectId = '88888888-8888-4888-8888-888888888888'
  const clientSubmissionId = '77777777-7777-4777-8777-777777777777'
  let storedSubmission = null
  const baseQuery = sessionQueries()
  const query = async (sql, values) => {
    if (sql.includes('FROM organization_plan_assignments')) {
      return { rows: [{ entitlements: { custom_form_builder: true } }] }
    }
    return baseQuery(sql, values)
  }
  const transactionQuery = async (sql, values) => {
    if (sql.includes('client_submission_id = $2')) {
      return {
        rows: storedSubmission
          ? [{
              id: storedSubmission.id,
              title: storedSubmission.title,
              status: storedSubmission.status,
              details: storedSubmission.details,
              isCreator: storedSubmission.createdBy === values[2],
              formVersionId: storedSubmission.formVersionId,
              clientSubmissionId: storedSubmission.clientSubmissionId,
              submissionPayloadHash: storedSubmission.submissionPayloadHash,
              reportingPeriod: storedSubmission.reportingPeriod,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            }]
          : [],
      }
    }
    if (sql.includes('FROM organization_workspace_form_assignments assignment')) {
      return {
        rows: [{
          projectId,
          roles: ['field_officer'],
          availableFrom: null,
          availableUntil: null,
          offlineAllowed: false,
          allowLateSubmissions: false,
          reviewRequired: true,
          formVersionId: versionId,
          formId,
          versionNumber: 1,
          formTitle: 'Visit check',
          form: {
            projectId,
            fields: [{
              key: 'households',
              label: 'Households reached',
              type: 'integer',
              required: true,
              options: [],
              validation: { min: 0 },
            }],
          },
          projectStatus: 'active',
          allowNewSubmissions: 'true',
        }],
      }
    }
    if (sql.includes('SELECT id FROM organization_workspace_records')) {
      return { rows: [{ id: projectId }] }
    }
    if (sql.includes('SELECT 1 FROM organization_workspace_records')) {
      return { rows: [{}], rowCount: 1 }
    }
    if (sql.startsWith('INSERT INTO organization_workspace_records')) {
      storedSubmission = {
        id: values[0],
        resourceType: values[2],
        title: values[3],
        status: values[4],
        details: JSON.parse(values[5]),
        createdBy: values[6],
        formVersionId: values[7],
        clientSubmissionId: values[8],
        reportingPeriod: values[9],
        submissionPayloadHash: values[10],
      }
      return {
        rows: [{
          id: storedSubmission.id,
          resourceType: storedSubmission.resourceType,
          title: storedSubmission.title,
          status: storedSubmission.status,
          details: storedSubmission.details,
          formVersionId: storedSubmission.formVersionId,
          clientSubmissionId: storedSubmission.clientSubmissionId,
          reportingPeriod: storedSubmission.reportingPeriod,
        }],
      }
    }
    return { rows: [], rowCount: 1 }
  }

  await withWorkspaceServer({ user: { id: 7 }, query, transactionQuery }, async (origin) => {
    const endpoint = `${origin}/api/v1/organization/workspaces/${organizationA}/records/submissions`
    const body = {
      assignmentId,
      formId,
      clientSubmissionId,
      answers: { households: '12' },
    }
    const first = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify(body),
    })
    const firstResult = await first.json()
    assert.equal(first.status, 201)
    assert.equal(firstResult.record.formVersionId, versionId)
    assert.equal(firstResult.record.status, 'submitted')

    const replay = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify(body),
    })
    assert.equal(replay.status, 200)
    assert.equal((await replay.json()).record.id, firstResult.record.id)

    const changedRetry = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ ...body, answers: { households: 13 } }),
    })
    assert.equal(changedRetry.status, 409)
  })
})

test('assigned form submissions enforce the assigned project role', async () => {
  const formId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  const assignmentId = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
  const versionId = '99999999-9999-4999-8999-999999999999'
  const projectId = '88888888-8888-4888-8888-888888888888'
  const baseQuery = sessionQueries({ role: 'member' })
  const query = async (sql, values) => {
    if (sql.includes('FROM organization_plan_assignments')) {
      return { rows: [{ entitlements: { custom_form_builder: true } }] }
    }
    return baseQuery(sql, values)
  }
  const transactionQuery = async (sql) => {
    if (sql.includes('client_submission_id = $2')) return { rows: [] }
    if (sql.includes('FROM organization_workspace_form_assignments assignment')) {
      return {
        rows: [{
          projectId,
          roles: ['reviewer'],
          availableFrom: null,
          availableUntil: null,
          offlineAllowed: false,
          allowLateSubmissions: false,
          reviewRequired: true,
          formVersionId: versionId,
          formId,
          versionNumber: 1,
          formTitle: 'Visit check',
          form: {
            projectId,
            fields: [{
              key: 'households',
              label: 'Households reached',
              type: 'integer',
              required: true,
              options: [],
              validation: {},
            }],
          },
          projectStatus: 'active',
          allowNewSubmissions: 'true',
        }],
      }
    }
    if (sql.includes('SELECT membership.project_role AS "projectRole"')) {
      return { rows: [{ projectRole: 'field_officer' }] }
    }
    return { rows: [], rowCount: 0 }
  }

  await withWorkspaceServer({
    user: { id: 7 },
    query,
    transactionQuery,
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/records/submissions`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({
          assignmentId,
          formId,
          clientSubmissionId: '77777777-7777-4777-8777-777777777777',
          answers: { households: 12 },
        }),
      },
    )
    assert.equal(response.status, 403)
    assert.match((await response.json()).error, /does not allow you to collect/i)
  })
})

test('only the original collector can resubmit a valid correction after return', async () => {
  const recordId = '66666666-6666-4666-8666-666666666666'
  const baseQuery = sessionQueries()
  const query = async (sql, values) => {
    if (sql.includes('FROM organization_plan_assignments')) {
      return { rows: [{ entitlements: { custom_form_builder: true } }] }
    }
    return baseQuery(sql, values)
  }
  const historyWrites = []
  const transactionQuery = async (sql, values) => {
    if (sql.includes('FOR UPDATE') && sql.includes("resource_type = 'submissions'")) {
      return {
        rows: [{
          id: recordId,
          title: 'Visit check submission',
          status: 'returned',
          isCreator: true,
          details: {
            formTitle: 'Visit check',
            qualityStatus: 'returned',
            qualityNote: 'Check the number.',
            answers: { households: 12 },
            fieldSnapshot: [{
              key: 'households',
              label: 'Households reached',
              type: 'integer',
              required: true,
              options: [],
              validation: { min: 0 },
            }],
          },
        }],
      }
    }
    if (sql.startsWith('UPDATE organization_workspace_records')) {
      const details = JSON.parse(values[2])
      return {
        rows: [{
          id: recordId,
          resourceType: 'submissions',
          title: 'Visit check submission',
          status: 'submitted',
          details,
        }],
      }
    }
    if (sql.includes('INSERT INTO organization_workspace_submission_reviews')) {
      historyWrites.push({ sql, values })
    }
    return { rows: [], rowCount: 1 }
  }

  await withWorkspaceServer({ user: { id: 7 }, query, transactionQuery }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/records/submissions/${recordId}/correction`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ answers: { households: '14' } }),
      },
    )
    const result = await response.json()
    assert.equal(response.status, 200)
    assert.equal(result.record.status, 'submitted')
    assert.deepEqual(result.record.details.answers, { households: 14 })
    assert.equal(result.record.details.qualityNote, null)
    assert.equal(result.record.details.correctionCount, 1)
    assert.match(historyWrites[0].sql, /'corrected'/)
  })
})
