import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import express from 'express'
import { pool } from '../db/pool.js'
import ngoReportsRouter from './ngo-reports.js'

const organizationA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const organizationB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

async function withReportsServer({ query }, run) {
  const originalQuery = pool.query
  pool.query = query
  const app = express()
  app.use(express.json())
  app.use((request, response, next) => {
    request.session = { userId: 7, csrfToken: 'test-csrf-token' }
    next()
  })
  app.use('/api/v1/organization/workspaces', ngoReportsRouter)
  const server = createServer(app)
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    await run(`http://127.0.0.1:${server.address().port}`)
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
    pool.query = originalQuery
  }
}

function workspaceQueries({
  reportSql = [],
  exportSql = [],
  exportRow = null,
  allowedOrganization = organizationA,
  workspaceRole = 'project_manager',
  entitlements = {},
} = {}) {
  return async (sql, values) => {
    if (sql.includes('FROM users') && sql.includes('must_change_password')) {
      return { rows: [{ id: 7, email: 'manager@example.org', role: 'member' }] }
    }
    if (sql.includes('FROM organizations o')) {
      return {
        rows: values[0] === allowedOrganization
          ? [{
              id: allowedOrganization,
              status: 'active',
              contactType: null,
              workspaceRole,
            }]
          : [],
      }
    }
    if (sql.includes('FROM organization_plan_assignments')) {
      return { rows: [{ entitlements }] }
    }
    if (sql.includes('FROM ngo_report_templates')) {
      return {
        rows: [{
          id: 'a1000000-0000-4000-8000-000000000001',
          organizationId: null,
          templateKey: 'monthly_learning_brief',
          name: 'Monthly learning brief',
          reportType: 'monthly_learning',
          version: 1,
          sections: [],
          sourceTypes: ['indicators'],
        }],
      }
    }
    if (sql.includes('FROM ngo_reports report')) {
      reportSql.push({ sql, values })
      return { rows: [] }
    }
    if (sql.includes('UPDATE ngo_report_exports')) {
      return { rows: [], rowCount: 1 }
    }
    if (sql.includes('FROM ngo_report_exports job')) {
      exportSql.push({ sql, values })
      return { rows: exportRow ? [exportRow] : [] }
    }
    if (sql.includes('SELECT COUNT(*)::INTEGER AS count')) {
      return { rows: [{ count: 3 }] }
    }
    throw new Error(`Unexpected query: ${sql}`)
  }
}

test('report library lists only reports in the signed-in workspace and assigned projects', async () => {
  const queries = []
  await withReportsServer({
    query: workspaceQueries({ reportSql: queries }),
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/reports`,
    )
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { reports: [] })
    const reportQuery = queries.find(({ sql }) => sql.includes('FROM ngo_reports report'))
    assert.deepEqual(reportQuery.values, [organizationA, 7])
    assert.match(reportQuery.sql, /report\.organization_id = \$1/)
    assert.match(reportQuery.sql, /membership\.project_id = report\.project_id/)
  })
})

test('report templates are scoped to a verified workspace session', async () => {
  await withReportsServer({
    query: workspaceQueries(),
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/reports/templates`,
    )
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.templates[0].templateKey, 'monthly_learning_brief')
  })
})

test('report APIs reject an organization outside the signed-in account workspace', async () => {
  await withReportsServer({
    query: workspaceQueries({ allowedOrganization: organizationA }),
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationB}/reports`,
    )
    assert.equal(response.status, 404)
  })
})

test('export center lists only the caller jobs unless the workspace owner asks', async () => {
  const exportQueries = []
  await withReportsServer({
    query: workspaceQueries({ exportSql: exportQueries }),
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/reports/exports`,
    )
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { exports: [] })
    const query = exportQueries.find(({ sql }) => sql.includes('FROM ngo_report_exports job'))
    assert.deepEqual(query.values, [organizationA, 7])
    assert.match(query.sql, /job\.requested_by = \$2/)
  })
})

test('dataset export preview requires the export entitlement and returns excluded-data warnings', async () => {
  const projectId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
  await withReportsServer({
    query: workspaceQueries({
      workspaceRole: 'organization_admin',
      entitlements: { advanced_exports: true },
    }),
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/reports/export-preview?kind=dataset&resourceType=indicators&projectId=${projectId}`,
    )
    assert.equal(response.status, 200)
    const { preview } = await response.json()
    assert.equal(preview.kind, 'dataset')
    assert.equal(preview.recordCount, 3)
    assert.ok(preview.availableFields.some((field) => field.key === 'currentValue'))
    assert.ok(preview.warnings.some((warning) => warning.includes('Direct identifiers')))
    assert.deepEqual(preview.formats, ['csv', 'xlsx'])
  })

  await withReportsServer({
    query: workspaceQueries({ workspaceRole: 'organization_admin' }),
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/reports/export-preview?kind=dataset&resourceType=indicators`,
    )
    assert.equal(response.status, 403)
  })
})

test('active export downloads recheck the export entitlement before returning bytes', async () => {
  await withReportsServer({
    query: workspaceQueries({
      exportRow: {
        id: 'cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa',
        organizationId: organizationA,
        kind: 'dataset',
        reportId: null,
        reportVersionId: null,
        resourceType: 'indicators',
        format: 'csv',
        status: 'completed',
        progress: 100,
        scope: {},
        fields: ['title'],
        fileName: 'indicators-export.csv',
        contentType: 'text/csv; charset=utf-8',
        fileSize: 10,
        hasFile: true,
        hasFileData: true,
        fileData: Buffer.from('title\nabc\n'),
        errorMessage: null,
        attempts: 1,
        requestedBy: 7,
        requestedByEmail: 'manager@example.org',
        requestedAt: new Date(),
        startedAt: new Date(),
        completedAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      },
    }),
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/reports/exports/cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa/download`,
    )
    assert.equal(response.status, 403)
    const body = await response.json()
    assert.match(body.error, /plan does not include report exports/i)
  })
})

test('only workspace owners can create or customize report templates', async () => {
  await withReportsServer({
    query: workspaceQueries({ workspaceRole: 'project_manager' }),
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/reports/templates`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': 'test-csrf-token',
        },
        body: JSON.stringify({ name: 'Blocked template' }),
      },
    )
    assert.equal(response.status, 403)
    const body = await response.json()
    assert.match(body.error, /Workspace owner permission is required/i)
  })
})

test('expired export downloads are refused before any file bytes are returned', async () => {
  await withReportsServer({
    query: workspaceQueries({
      exportRow: {
        id: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
        organizationId: organizationA,
        kind: 'dataset',
        reportId: null,
        reportVersionId: null,
        resourceType: 'indicators',
        format: 'csv',
        status: 'completed',
        progress: 100,
        scope: {},
        fields: ['title'],
        fileName: 'indicators-export.csv',
        contentType: 'text/csv; charset=utf-8',
        fileSize: 10,
        hasFile: true,
        hasFileData: true,
        fileData: Buffer.from('title\nabc\n'),
        errorMessage: null,
        attempts: 1,
        requestedBy: 7,
        requestedByEmail: 'manager@example.org',
        requestedAt: new Date(),
        startedAt: new Date(),
        completedAt: new Date(),
        expiresAt: new Date(Date.now() - 60_000),
      },
    }),
  }, async (origin) => {
    const response = await fetch(
      `${origin}/api/v1/organization/workspaces/${organizationA}/reports/exports/bbbbbbbb-cccc-4ddd-8eee-ffffffffffff/download`,
    )
    assert.equal(response.status, 410)
    const body = await response.json()
    assert.match(body.error, /expired/i)
  })
})
