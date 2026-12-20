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
    request.session = { userId: 7 }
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

function workspaceQueries({ reportSql = [], allowedOrganization = organizationA } = {}) {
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
              workspaceRole: 'project_manager',
            }]
          : [],
      }
    }
    if (sql.includes('FROM ngo_report_templates')) {
      return {
        rows: [{
          id: 'a1000000-0000-4000-8000-000000000001',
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
