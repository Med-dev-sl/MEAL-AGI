import assert from 'node:assert/strict'
import test from 'node:test'
import { getOrganizationPlanAccess } from './access.js'

test('legacy assignments without a plan version fail closed', async () => {
  let queryText = ''
  const access = await getOrganizationPlanAccess(
    {
      async query(sql) {
        queryText = sql
        return { rows: [] }
      },
    },
    'organization-id',
  )

  assert.deepEqual(access, {
    planName: null,
    planVersionId: null,
    planVersion: null,
    entitlements: {},
    limits: {},
  })
  assert.match(queryText, /JOIN plan_versions pv ON pv\.id = a\.plan_version_id/)
  assert.doesNotMatch(queryText, /p\.name\s*=\s*a\.plan_name/)
})

test('plan access returns entitlements from the assigned version', async () => {
  const assignment = {
    planName: 'Level 2 - Standard',
    planVersionId: 'version-id',
    planVersion: 1,
    entitlements: { ai_assisted_draft_briefs: true },
    limits: { active_seats: { limit: 25 } },
  }
  const access = await getOrganizationPlanAccess(
    { async query() { return { rows: [assignment] } } },
    'organization-id',
  )

  assert.deepEqual(access, assignment)
})
