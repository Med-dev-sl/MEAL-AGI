const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const datePattern = /^\d{4}-\d{2}-\d{2}$/
const fieldTypes = new Set([
  'short_text',
  'long_text',
  'number',
  'date',
  'single_select',
  'yes_no',
])

export class WorkspaceInputError extends Error {}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readText(value, label, maxLength, { required = false, fallback = '' } = {}) {
  if (value === undefined) value = fallback
  if (value === null && !required) return null
  if (typeof value !== 'string') {
    throw new WorkspaceInputError(`${label} must be text.`)
  }
  const text = value.trim()
  if ((required && !text) || text.length > maxLength) {
    throw new WorkspaceInputError(
      `${label} must be ${required ? 'provided and ' : ''}no more than ${maxLength} characters.`,
    )
  }
  return text || (required ? '' : null)
}

function readDate(value, label, fallback = null) {
  if (value === undefined) value = fallback
  if (value === null || value === '') return null
  if (typeof value !== 'string' || !datePattern.test(value)) {
    throw new WorkspaceInputError(`${label} must be a valid calendar date.`)
  }
  const parsed = new Date(`${value}T00:00:00.000Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new WorkspaceInputError(`${label} must be a valid calendar date.`)
  }
  return value
}

function readNumber(value, label, { required = false, fallback = null } = {}) {
  if (value === undefined) value = fallback
  if (value === null || value === '') {
    if (required) throw new WorkspaceInputError(`${label} is required.`)
    return null
  }
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) {
    throw new WorkspaceInputError(`${label} must be a valid number.`)
  }
  return number
}

function readUuid(value, label, fallback = null) {
  if (value === undefined) value = fallback
  if (value === null || value === '') return null
  if (typeof value !== 'string' || !uuidPattern.test(value)) {
    throw new WorkspaceInputError(`${label} is invalid.`)
  }
  return value
}

function readChoice(value, label, choices, fallback) {
  const choice = value ?? fallback
  if (!choices.includes(choice)) {
    throw new WorkspaceInputError(`${label} is invalid.`)
  }
  return choice
}

function validateFormFields(value, fallback = []) {
  const fields = value ?? fallback
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > 100) {
    throw new WorkspaceInputError('A form must have between 1 and 100 questions.')
  }
  const keys = new Set()
  return fields.map((field, index) => {
    if (!isObject(field)) {
      throw new WorkspaceInputError(`Question ${index + 1} is invalid.`)
    }
    const key = readText(field.key, `Question ${index + 1} key`, 40, { required: true })
    const label = readText(field.label, `Question ${index + 1}`, 120, { required: true })
    const type = readChoice(field.type, `Question ${index + 1} type`, [...fieldTypes], 'short_text')
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(key) || keys.has(key)) {
      throw new WorkspaceInputError(`Question ${index + 1} key must be unique and use lowercase letters, numbers, or underscores.`)
    }
    keys.add(key)
    if (typeof field.required !== 'boolean') {
      throw new WorkspaceInputError(`Question ${index + 1} must specify whether it is required.`)
    }
    const options = field.options ?? []
    if (
      (type === 'single_select' &&
        (!Array.isArray(options) ||
          options.length < 1 ||
          options.length > 50 ||
          options.some((option) => typeof option !== 'string' || !option.trim() || option.length > 120))) ||
      (type !== 'single_select' && options.length > 0)
    ) {
      throw new WorkspaceInputError(`Question ${index + 1} options are invalid.`)
    }
    return {
      key,
      label,
      type,
      required: field.required,
      options: type === 'single_select' ? options.map((option) => option.trim()) : [],
    }
  })
}

const recordDefinitions = {
  projects: {
    fields: ['description', 'location', 'lead', 'sector', 'startDate', 'endDate'],
    statuses: ['draft', 'active', 'on_hold', 'completed', 'archived'],
    defaultStatus: 'draft',
  },
  forms: {
    fields: ['description', 'projectId', 'fields'],
    statuses: ['draft', 'published', 'archived'],
    defaultStatus: 'draft',
  },
  indicators: {
    fields: [
      'projectId',
      'definition',
      'unit',
      'baseline',
      'target',
      'frequency',
      'currentValue',
      'lastMeasuredOn',
    ],
    statuses: ['on_track', 'at_risk', 'off_track', 'archived'],
    defaultStatus: 'on_track',
  },
  feedback: {
    fields: ['projectId', 'category', 'message', 'confidential'],
    statuses: ['open', 'in_review', 'resolved', 'archived'],
    defaultStatus: 'open',
  },
  learning_reviews: {
    fields: ['projectId', 'reviewedOn', 'summary', 'participants'],
    statuses: ['planned', 'completed', 'archived'],
    defaultStatus: 'planned',
  },
  actions: {
    fields: ['projectId', 'reviewId', 'description', 'assignee', 'dueDate', 'priority'],
    statuses: ['open', 'in_progress', 'blocked', 'completed', 'archived'],
    defaultStatus: 'open',
  },
  people: {
    fields: ['email', 'role', 'phone', 'team'],
    statuses: ['active', 'inactive', 'archived'],
    defaultStatus: 'active',
  },
  partners: {
    fields: ['partnerType', 'contactName', 'email', 'phone', 'relationship'],
    statuses: ['active', 'inactive', 'archived'],
    defaultStatus: 'active',
  },
}

export const workspaceResourceTypes = [
  ...Object.keys(recordDefinitions),
  'submissions',
]

export function isWorkspaceResourceType(value) {
  return workspaceResourceTypes.includes(value)
}

export function validateWorkspaceRecord(
  resourceType,
  payload,
  { currentTitle = '', currentStatus, currentDetails = {} } = {},
) {
  const definition = recordDefinitions[resourceType]
  if (!definition || resourceType === 'submissions') {
    throw new WorkspaceInputError('This workspace record type is not editable.')
  }
  if (!isObject(payload) || Object.keys(payload).some((key) => !['title', 'status', 'details'].includes(key))) {
    throw new WorkspaceInputError('Record details contain an unsupported field.')
  }
  const payloadDetails = payload.details ?? {}
  if (
    !isObject(payloadDetails) ||
    Object.keys(payloadDetails).some((key) => !definition.fields.includes(key))
  ) {
    throw new WorkspaceInputError('Record details contain an unsupported field.')
  }
  const detailsInput = { ...currentDetails, ...payloadDetails }
  const title = readText(payload.title, 'Title', 160, {
    required: true,
    fallback: currentTitle,
  })
  const status = readChoice(
    payload.status,
    'Status',
    definition.statuses,
    currentStatus ?? definition.defaultStatus,
  )

  let details
  switch (resourceType) {
    case 'projects': {
      const startDate = readDate(detailsInput.startDate, 'Start date')
      const endDate = readDate(detailsInput.endDate, 'End date')
      if (startDate && endDate && endDate < startDate) {
        throw new WorkspaceInputError('End date must be on or after the start date.')
      }
      details = {
        description: readText(detailsInput.description, 'Description', 4000),
        location: readText(detailsInput.location, 'Location', 200),
        lead: readText(detailsInput.lead, 'Project lead', 120),
        sector: readText(detailsInput.sector, 'Sector', 120),
        startDate,
        endDate,
      }
      break
    }
    case 'forms':
      details = {
        description: readText(detailsInput.description, 'Description', 4000),
        projectId: readUuid(detailsInput.projectId, 'Project'),
        fields: validateFormFields(detailsInput.fields, currentDetails.fields),
        schemaVersion: currentDetails.schemaVersion ?? 1,
      }
      break
    case 'indicators':
      details = {
        projectId: readUuid(detailsInput.projectId, 'Project'),
        definition: readText(detailsInput.definition, 'Definition', 4000),
        unit: readText(detailsInput.unit, 'Unit', 80, { required: true }),
        baseline: readNumber(detailsInput.baseline, 'Baseline'),
        target: readNumber(detailsInput.target, 'Target'),
        frequency: readText(detailsInput.frequency, 'Reporting frequency', 80),
        currentValue: readNumber(detailsInput.currentValue, 'Current value'),
        lastMeasuredOn: readDate(detailsInput.lastMeasuredOn, 'Last measured date'),
      }
      break
    case 'feedback':
      details = {
        projectId: readUuid(detailsInput.projectId, 'Project'),
        category: readChoice(
          detailsInput.category,
          'Feedback category',
          ['suggestion', 'complaint', 'question', 'safeguarding', 'other'],
          'other',
        ),
        message: readText(detailsInput.message, 'Feedback', 5000, { required: true }),
        confidential:
          detailsInput.confidential === undefined ? true : detailsInput.confidential,
      }
      if (typeof details.confidential !== 'boolean') {
        throw new WorkspaceInputError('Confidentiality selection is invalid.')
      }
      break
    case 'learning_reviews':
      details = {
        projectId: readUuid(detailsInput.projectId, 'Project'),
        reviewedOn: readDate(detailsInput.reviewedOn, 'Review date'),
        summary: readText(detailsInput.summary, 'Learning summary', 5000),
        participants: readText(detailsInput.participants, 'Participants', 1000),
      }
      break
    case 'actions':
      details = {
        projectId: readUuid(detailsInput.projectId, 'Project'),
        reviewId: readUuid(detailsInput.reviewId, 'Learning review'),
        description: readText(detailsInput.description, 'Description', 3000),
        assignee: readText(detailsInput.assignee, 'Assignee', 120),
        dueDate: readDate(detailsInput.dueDate, 'Due date'),
        priority: readChoice(
          detailsInput.priority,
          'Priority',
          ['low', 'normal', 'high', 'urgent'],
          'normal',
        ),
      }
      break
    case 'people': {
      const email = readText(detailsInput.email, 'Email', 254, { required: true })
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new WorkspaceInputError('Email address is invalid.')
      }
      details = {
        email: email.toLowerCase(),
        role: readText(detailsInput.role, 'Role', 120),
        phone: readText(detailsInput.phone, 'Phone', 40),
        team: readText(detailsInput.team, 'Team', 120),
      }
      break
    }
    case 'partners': {
      const email = readText(detailsInput.email, 'Email', 254)
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new WorkspaceInputError('Partner email address is invalid.')
      }
      details = {
        partnerType: readText(detailsInput.partnerType, 'Partner type', 120),
        contactName: readText(detailsInput.contactName, 'Contact name', 120),
        email: email?.toLowerCase() ?? null,
        phone: readText(detailsInput.phone, 'Phone', 40),
        relationship: readText(detailsInput.relationship, 'Relationship', 2000),
      }
      break
    }
    default:
      throw new WorkspaceInputError('This workspace record type is not editable.')
  }

  return { title, status, details }
}

export function validateSubmissionAnswers(fields, answers) {
  if (!Array.isArray(fields) || !isObject(answers)) {
    throw new WorkspaceInputError('Submission details are invalid.')
  }
  const fieldMap = new Map(fields.map((field) => [field.key, field]))
  if (Object.keys(answers).some((key) => !fieldMap.has(key))) {
    throw new WorkspaceInputError('Submission includes an unknown form question.')
  }
  const normalized = {}
  for (const field of fields) {
    const value = answers[field.key]
    if (value === undefined || value === null || value === '') {
      if (field.required) {
        throw new WorkspaceInputError(`${field.label} is required.`)
      }
      continue
    }
    switch (field.type) {
      case 'short_text':
      case 'long_text':
        if (typeof value !== 'string' || value.length > (field.type === 'short_text' ? 500 : 5000)) {
          throw new WorkspaceInputError(`${field.label} must be valid text.`)
        }
        normalized[field.key] = value.trim()
        break
      case 'number':
        normalized[field.key] = readNumber(value, field.label, { required: true })
        break
      case 'date':
        normalized[field.key] = readDate(value, field.label)
        break
      case 'single_select':
        if (typeof value !== 'string' || !field.options.includes(value)) {
          throw new WorkspaceInputError(`Choose a valid option for ${field.label}.`)
        }
        normalized[field.key] = value
        break
      case 'yes_no':
        if (typeof value !== 'boolean') {
          throw new WorkspaceInputError(`${field.label} must be yes or no.`)
        }
        normalized[field.key] = value
        break
      default:
        throw new WorkspaceInputError(`The form definition for ${field.label} is invalid.`)
    }
  }
  return normalized
}

export function validateSubmissionReview(payload, currentDetails) {
  if (
    !isObject(payload) ||
    Object.keys(payload).some((key) => !['status', 'qualityNote'].includes(key))
  ) {
    throw new WorkspaceInputError('Submission review details are invalid.')
  }
  const status = readChoice(
    payload.status,
    'Review status',
    ['needs_review', 'reviewed', 'flagged'],
    currentDetails.qualityStatus ?? 'needs_review',
  )
  const qualityNote = readText(
    payload.qualityNote,
    'Quality note',
    2000,
    { fallback: currentDetails.qualityNote ?? '' },
  )
  return {
    status,
    details: { ...currentDetails, qualityStatus: status, qualityNote },
  }
}
