import assert from 'node:assert/strict'
import test from 'node:test'
import {
  validateSubmissionAnswers,
  validateSubmissionReview,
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

test('form records preserve sections and question customization settings', () => {
  const record = validateWorkspaceRecord('forms', {
    title: 'Household survey',
    details: {
      purpose: 'Track household access to services.',
      language: 'en',
      sections: [{
        id: 'household',
        title: 'Household details',
        instructions: 'Answer for the primary household.',
      }],
      fields: [{
        key: 'household_size',
        label: 'Household size',
        type: 'integer',
        required: true,
        options: [],
        unit: 'people',
        sectionId: 'household',
        validation: { min: 1, max: 30, message: 'Enter a value from 1 to 30.' },
      }],
    },
  })

  assert.equal(record.details.purpose, 'Track household access to services.')
  assert.equal(record.details.language, 'en')
  assert.equal(record.details.sections[0].id, 'household')
  assert.equal(record.details.fields[0].sectionId, 'household')
  assert.equal(record.details.fields[0].unit, 'people')
  assert.equal(record.details.fields[0].validation.message, 'Enter a value from 1 to 30.')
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

test('typed form answers enforce numeric bounds and multi-select options', () => {
  const fields = [
    {
      key: 'age',
      label: 'Age',
      type: 'integer',
      required: true,
      options: [],
      validation: { min: 1, max: 120 },
    },
    {
      key: 'services',
      label: 'Services received',
      type: 'multiple_select',
      required: true,
      options: ['water', 'health'],
    },
  ]

  assert.deepEqual(
    validateSubmissionAnswers(fields, { age: '30', services: ['water'] }),
    { age: 30, services: ['water'] },
  )
  assert.throws(
    () => validateSubmissionAnswers(fields, { age: 121, services: ['water'] }),
    /outside the allowed range/,
  )
  assert.throws(
    () => validateSubmissionAnswers(fields, { age: 30, services: ['unknown'] }),
    /Choose valid options/,
  )
})

test('submission validation reports a form designer custom rule message', () => {
  assert.throws(
    () => validateSubmissionAnswers([{
      key: 'age',
      label: 'Age',
      type: 'integer',
      required: true,
      options: [],
      validation: { min: 1, max: 120, message: 'Enter an age from 1 to 120.' },
    }], { age: 121 }),
    /Enter an age from 1 to 120/,
  )
})

test('submission reviews support approval, correction, and rejection decisions', () => {
  const current = {
    answers: { count: 4 },
    qualityStatus: 'submitted',
    qualityNote: null,
  }
  for (const status of ['approved', 'returned', 'rejected', 'flagged']) {
    const result = validateSubmissionReview({ status, qualityNote: 'Checked' }, current)
    assert.equal(result.status, status)
    assert.equal(result.details.qualityStatus, status)
  }
  assert.throws(
    () => validateSubmissionReview({ status: 'invalid' }, current),
    WorkspaceInputError,
  )
})

test('feedback is confidential by default', () => {
  const feedback = validateWorkspaceRecord('feedback', {
    title: 'Water access',
    details: {
      message: 'A new water point is needed.',
      category: 'request',
      receivedOn: '2026-12-12',
      channel: 'community_meeting',
      location: 'West ward',
      language: 'Swahili',
      priority: 'high',
    },
  })
  assert.equal(feedback.details.confidential, true)
  assert.equal(feedback.details.category, 'request')
  assert.equal(feedback.details.receivedOn, '2026-12-12')
  assert.equal(feedback.details.channel, 'community_meeting')
  assert.equal(feedback.details.location, 'West ward')
  assert.equal(feedback.details.language, 'Swahili')
  assert.equal(feedback.details.priority, 'high')
})

test('feedback rejects unsupported channel, priority, and date values', () => {
  const valid = {
    title: 'Water access',
    details: { message: 'A new water point is needed.' },
  }
  for (const [field, value] of [
    ['channel', 'social_media'],
    ['priority', 'critical'],
    ['receivedOn', '2026-02-30'],
  ]) {
    assert.throws(
      () => validateWorkspaceRecord('feedback', {
        ...valid,
        details: { ...valid.details, [field]: value },
      }),
      WorkspaceInputError,
    )
  }
})

test('projects require unique-code-ready metadata, an accountable lead, and a location decision', () => {
  const project = validateWorkspaceRecord('projects', {
    title: 'Water access',
    details: {
      code: 'WASH-2026',
      summary: 'Improve reliable access to safe water.',
      country: 'Kenya',
      accountableManager: 'Amina Example',
      startDate: '2026-04-01',
      endDate: '2026-12-01',
      locations: [{
        label: 'Kisumu County',
        country: 'Kenya',
        latitude: -0.0917,
        longitude: 34.768,
        precision: 'approximate',
      }],
      objectives: ['Improve water access'],
      plannedParticipants: '1200',
      currency: 'kes',
    },
  })

  assert.equal(project.status, 'draft')
  assert.equal(project.details.code, 'WASH-2026')
  assert.equal(project.details.locations[0].isPrimary, true)
  assert.equal(project.details.locations[0].sourceProvider, 'manual')
  assert.equal(project.details.plannedParticipants, 1200)
  assert.equal(project.details.currency, 'KES')
  assert.throws(
    () => validateWorkspaceRecord('projects', {
      title: 'Missing manager',
      details: {
        code: 'PROJECT-2',
        summary: 'A valid summary.',
        country: 'Kenya',
        startDate: '2026-04-01',
        locationToBeConfirmed: true,
      },
    }),
    /Accountable project manager/,
  )
  assert.throws(
    () =>
      validateWorkspaceRecord('projects', {
        title: 'Project dates',
        details: {
          code: 'PROJECT-3',
          summary: 'A valid summary.',
          country: 'Kenya',
          accountableManager: 'Amina Example',
          startDate: '2026-04-02',
          endDate: '2026-04-01',
          locationToBeConfirmed: true,
        },
      }),
    /Project end date must be after the start date/,
  )
  assert.throws(
    () => validateWorkspaceRecord('projects', {
      title: 'Invalid coordinates',
      details: {
        code: 'PROJECT-4',
        summary: 'A valid summary.',
        country: 'Kenya',
        accountableManager: 'Amina Example',
        startDate: '2026-04-01',
        locationToBeConfirmed: true,
        locations: [{
          label: 'Invalid',
          country: 'Kenya',
          latitude: 91,
          longitude: 35,
          precision: 'exact',
        }],
      },
    }),
    /coordinates are invalid/,
  )
})
