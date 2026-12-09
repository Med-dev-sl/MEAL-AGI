import assert from 'node:assert/strict'
import test from 'node:test'
import {
  validateSubmissionAnswers,
  validateWorkspaceRecord,
  WorkspaceInputError,
} from './modules.js'

test('form records validate question keys, types, and required flags', () => {
  const record = validateWorkspaceRecord('forms', {
    title: 'Community check-in',
    details: {
      fields: [
        {
          key: 'household_size',
          label: 'Household size',
          type: 'number',
          required: true,
        },
      ],
    },
  })

  assert.equal(record.status, 'draft')
  assert.equal(record.details.schemaVersion, 1)
  assert.equal(record.details.fields[0].key, 'household_size')
  assert.throws(
    () =>
      validateWorkspaceRecord('forms', {
        title: 'Invalid form',
        details: {
          fields: [
            { key: 'answer', label: 'Answer', type: 'short_text', required: true },
            { key: 'answer', label: 'Duplicate', type: 'short_text', required: false },
          ],
        },
      }),
    WorkspaceInputError,
  )
})

test('published form submissions require valid required answers and reject unknown fields', () => {
  const fields = [
    { key: 'district', label: 'District', type: 'short_text', required: true, options: [] },
    {
      key: 'household_size',
      label: 'Household size',
      type: 'number',
      required: true,
      options: [],
    },
  ]

  assert.deepEqual(
    validateSubmissionAnswers(fields, { district: 'North', household_size: '4' }),
    { district: 'North', household_size: 4 },
  )
  assert.throws(
    () => validateSubmissionAnswers(fields, { district: 'North' }),
    /Household size is required/,
  )
  assert.throws(
    () =>
      validateSubmissionAnswers(fields, {
        district: 'North',
        household_size: 4,
        unexpected: 'value',
      }),
    /unknown form question/,
  )
})

test('feedback is confidential by default and project dates must be ordered', () => {
  const feedback = validateWorkspaceRecord('feedback', {
    title: 'Water access',
    details: { message: 'A new water point is needed.' },
  })
  assert.equal(feedback.details.confidential, true)

  assert.throws(
    () =>
      validateWorkspaceRecord('projects', {
        title: 'Project dates',
        details: { startDate: '2026-04-02', endDate: '2026-04-01' },
      }),
    /End date must be on or after the start date/,
  )
})
