const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const datePattern = /^\d{4}-\d{2}-\d{2}$/
const fieldTypes = new Set([
  'short_text',
  'long_text',
  'integer',
  'decimal',
  'number',
  'date',
  'single_select',
  'multiple_select',
  'yes_no',
  'rating',
  'select_list',
  'indicator_value',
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

function readStringList(value, label, { maxItems = 30, maxLength = 500 } = {}) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new WorkspaceInputError(`${label} must be a list of no more than ${maxItems} items.`)
  }
  return value.map((item, index) =>
    readText(item, `${label} item ${index + 1}`, maxLength, { required: true }),
  )
}

function readProjectLocations(value, country, locationToBeConfirmed) {
  if (value === undefined || value === null) value = []
  if (!Array.isArray(value) || value.length > 50) {
    throw new WorkspaceInputError('Project locations must be a list of no more than 50 locations.')
  }
  if (!value.length && !locationToBeConfirmed) {
    throw new WorkspaceInputError('Add an operating location or mark the location as to be confirmed.')
  }

  const locations = value.map((location, index) => {
    if (!isObject(location)) {
      throw new WorkspaceInputError(`Location ${index + 1} is invalid.`)
    }
    const label = readText(location.label, `Location ${index + 1}`, 200, { required: true })
    const locationCountry = readText(location.country, `Location ${index + 1} country`, 100, {
      required: true,
      fallback: country,
    })
    const adminHierarchy = readStringList(
      location.adminHierarchy,
      `Location ${index + 1} administrative hierarchy`,
      { maxItems: 8, maxLength: 120 },
    )
    const latitude = readNumber(location.latitude, `Location ${index + 1} latitude`)
    const longitude = readNumber(location.longitude, `Location ${index + 1} longitude`)
    if (
      (latitude === null) !== (longitude === null) ||
      (latitude !== null && (latitude < -90 || latitude > 90)) ||
      (longitude !== null && (longitude < -180 || longitude > 180))
    ) {
      throw new WorkspaceInputError(`Location ${index + 1} coordinates are invalid.`)
    }
    const precision = readChoice(
      location.precision,
      `Location ${index + 1} precision`,
      ['exact', 'approximate'],
      'approximate',
    )
    if (precision === 'exact' && latitude === null) {
      throw new WorkspaceInputError(`Location ${index + 1} needs coordinates for exact precision.`)
    }
    if (location.isPrimary !== undefined && typeof location.isPrimary !== 'boolean') {
      throw new WorkspaceInputError(`Location ${index + 1} primary setting is invalid.`)
    }
    return {
      label,
      country: locationCountry,
      adminHierarchy,
      latitude,
      longitude,
      precision,
      sourceProvider: 'manual',
      isPrimary: location.isPrimary === true,
    }
  })

  if (locations.length) {
    const primaryCount = locations.filter((location) => location.isPrimary).length
    if (primaryCount > 1) {
      throw new WorkspaceInputError('Choose no more than one primary project location.')
    }
    if (primaryCount === 0) locations[0].isPrimary = true
  }
  return locations
}

export function validateProjectLocations(value, country) {
  const normalizedCountry = readText(country, 'Country', 100, { required: true })
  return readProjectLocations(value, normalizedCountry, true)
}

function readChoice(value, label, choices, fallback) {
  const choice = value ?? fallback
  if (!choices.includes(choice)) {
    throw new WorkspaceInputError(`${label} is invalid.`)
  }
  return choice
}

function validateFormSections(value) {
  const sections = value ?? []
  if (!Array.isArray(sections) || sections.length > 30) {
    throw new WorkspaceInputError('A form may have no more than 30 sections.')
  }
  const ids = new Set()
  return sections.map((section, index) => {
    if (
      !isObject(section) ||
      Object.keys(section).some((key) => !['id', 'title', 'instructions'].includes(key))
    ) {
      throw new WorkspaceInputError(`Form section ${index + 1} is invalid.`)
    }
    const id = readText(section.id, `Form section ${index + 1} identifier`, 40, { required: true })
    if (!/^[a-z][a-z0-9_-]{0,39}$/.test(id) || ids.has(id)) {
      throw new WorkspaceInputError(`Form section ${index + 1} identifier must be unique and use lowercase letters, numbers, dashes, or underscores.`)
    }
    ids.add(id)
    return {
      id,
      title: readText(section.title, `Form section ${index + 1} title`, 120, { required: true }),
      instructions: readText(section.instructions, `Form section ${index + 1} instructions`, 500),
    }
  })
}

function validateFormFields(value, fallback = [], sections = []) {
  const fields = value ?? fallback
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > 100) {
    throw new WorkspaceInputError('A form must have between 1 and 100 questions.')
  }
  const keys = new Set()
  const sectionIds = new Set(sections.map((section) => section.id))
  return fields.map((field, index) => {
    if (!isObject(field)) {
      throw new WorkspaceInputError(`Question ${index + 1} is invalid.`)
    }
    const allowedKeys = new Set([
      'key',
      'label',
      'helpText',
      'type',
      'required',
      'options',
      'sensitivity',
      'validation',
      'unit',
      'sectionId',
      'indicatorId',
    ])
    if (Object.keys(field).some((key) => !allowedKeys.has(key))) {
      throw new WorkspaceInputError(`Question ${index + 1} contains an unsupported field.`)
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
    const choiceQuestion = ['single_select', 'multiple_select', 'select_list'].includes(type)
    if (
      (choiceQuestion &&
        (!Array.isArray(options) ||
          options.length < 1 ||
          options.length > 50 ||
          options.some((option) => typeof option !== 'string' || !option.trim() || option.length > 120))) ||
      (!choiceQuestion && options.length > 0)
    ) {
      throw new WorkspaceInputError(`Question ${index + 1} options are invalid.`)
    }
    const sensitivity = readChoice(
      field.sensitivity,
      `Question ${index + 1} sensitivity`,
      ['standard', 'personal', 'restricted', 'safeguarding'],
      'standard',
    )
    const helpText = readText(field.helpText, `Question ${index + 1} help text`, 500)
    const unit = readText(field.unit, `Question ${index + 1} unit`, 80)
    const sectionId = readText(field.sectionId, `Question ${index + 1} section`, 40)
    if (sectionId && !sectionIds.has(sectionId)) {
      throw new WorkspaceInputError(`Question ${index + 1} refers to an unknown section.`)
    }
    const indicatorId = readUuid(field.indicatorId, `Question ${index + 1} indicator`)
    const validationInput = field.validation ?? {}
    if (!isObject(validationInput)) {
      throw new WorkspaceInputError(`Question ${index + 1} validation rules are invalid.`)
    }
    const validationKeys = new Set(['min', 'max', 'minLength', 'maxLength', 'message'])
    if (Object.keys(validationInput).some((key) => !validationKeys.has(key))) {
      throw new WorkspaceInputError(`Question ${index + 1} validation rules contain an unsupported field.`)
    }
    const validation = {}
    for (const bound of ['min', 'max']) {
      if (validationInput[bound] !== undefined) {
        validation[bound] = readNumber(validationInput[bound], `Question ${index + 1} ${bound}`)
      }
    }
    if (
      validation.min !== undefined &&
      validation.max !== undefined &&
      validation.min > validation.max
    ) {
      throw new WorkspaceInputError(`Question ${index + 1} minimum must not exceed its maximum.`)
    }
    for (const bound of ['minLength', 'maxLength']) {
      if (validationInput[bound] !== undefined) {
        const number = readNumber(validationInput[bound], `Question ${index + 1} ${bound}`)
        if (!Number.isInteger(number) || number < 0 || number > 5000) {
          throw new WorkspaceInputError(`Question ${index + 1} ${bound} must be a whole number from 0 to 5000.`)
        }
        validation[bound] = number
      }
    }
    if (
      validation.minLength !== undefined &&
      validation.maxLength !== undefined &&
      validation.minLength > validation.maxLength
    ) {
      throw new WorkspaceInputError(`Question ${index + 1} minimum length must not exceed its maximum length.`)
    }
    if (validationInput.message !== undefined) {
      validation.message = readText(
        validationInput.message,
        `Question ${index + 1} validation message`,
        250,
      )
    }
    if (type === 'rating') {
      validation.min ??= 1
      validation.max ??= 5
      if (
        !Number.isInteger(validation.min) ||
        !Number.isInteger(validation.max) ||
        validation.min > validation.max
      ) {
        throw new WorkspaceInputError(`Question ${index + 1} rating range must use whole numbers in ascending order.`)
      }
    }
    if (type === 'indicator_value' && !indicatorId) {
      throw new WorkspaceInputError(`Question ${index + 1} must link to an existing indicator.`)
    }
    return {
      key,
      label,
      helpText,
      type,
      required: field.required,
      options: choiceQuestion ? options.map((option) => option.trim()) : [],
      sensitivity,
      validation,
      unit,
      sectionId,
      indicatorId,
    }
  })
}

const recordDefinitions = {
  projects: {
    fields: [
      'code',
      'summary',
      'description',
      'country',
      'timezone',
      'location',
      'locations',
      'locationToBeConfirmed',
      'allowNewSubmissions',
      'lead',
      'accountableManager',
      'mealFocalPoint',
      'sector',
      'startDate',
      'endDate',
      'objectives',
      'expectedOutcomes',
      'donor',
      'grantReference',
      'grantStartDate',
      'grantEndDate',
      'reportingFrequency',
      'targetPopulation',
      'plannedParticipants',
      'currency',
      'budgetReference',
      'language',
      'administrativeHierarchy',
    ],
    statuses: ['draft', 'active', 'on_hold', 'completed', 'cancelled', 'archived'],
    defaultStatus: 'draft',
  },
  forms: {
    fields: ['description', 'purpose', 'language', 'projectId', 'sections', 'fields'],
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
    fields: [
      'projectId',
      'category',
      'message',
      'confidential',
      'receivedOn',
      'channel',
      'location',
      'language',
      'priority',
    ],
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
      const code = readText(detailsInput.code, 'Project code', 40, { required: true })
      if (!/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code)) {
        throw new WorkspaceInputError('Project code must use 2–40 uppercase letters, numbers, dashes, or underscores.')
      }
      const summary = readText(detailsInput.summary, 'Project summary', 4000, { required: true })
      const country = readText(detailsInput.country, 'Country', 100, { required: true })
      const accountableManager = readText(
        detailsInput.accountableManager,
        'Accountable project manager',
        160,
        { required: true },
      )
      const startDate = readDate(detailsInput.startDate, 'Start date')
      if (!startDate) {
        throw new WorkspaceInputError('Project start date is required.')
      }
      const endDate = readDate(detailsInput.endDate, 'End date')
      if (startDate && endDate && endDate <= startDate) {
        throw new WorkspaceInputError('Project end date must be after the start date.')
      }
      const grantStartDate = readDate(detailsInput.grantStartDate, 'Grant start date')
      const grantEndDate = readDate(detailsInput.grantEndDate, 'Grant end date')
      if (grantStartDate && grantEndDate && grantEndDate < grantStartDate) {
        throw new WorkspaceInputError('Grant end date must be on or after the grant start date.')
      }
      const locationToBeConfirmed =
        detailsInput.locationToBeConfirmed === undefined
          ? false
          : detailsInput.locationToBeConfirmed
      if (typeof locationToBeConfirmed !== 'boolean') {
        throw new WorkspaceInputError('Location confirmation setting is invalid.')
      }
      const allowNewSubmissions =
        detailsInput.allowNewSubmissions === undefined
          ? false
          : detailsInput.allowNewSubmissions
      if (typeof allowNewSubmissions !== 'boolean') {
        throw new WorkspaceInputError('Project submission setting is invalid.')
      }
      const plannedParticipants = readNumber(
        detailsInput.plannedParticipants,
        'Planned participant count',
      )
      if (
        plannedParticipants !== null &&
        (!Number.isInteger(plannedParticipants) || plannedParticipants < 0)
      ) {
        throw new WorkspaceInputError('Planned participant count must be a non-negative whole number.')
      }
      const budgetReference = readNumber(detailsInput.budgetReference, 'Budget reference')
      if (budgetReference !== null && budgetReference < 0) {
        throw new WorkspaceInputError('Budget reference must be a non-negative amount.')
      }
      const currency = readText(detailsInput.currency, 'Currency', 3)
      if (currency && !/^[A-Za-z]{3}$/.test(currency)) {
        throw new WorkspaceInputError('Currency must be a three-letter code.')
      }
      const timezone = readText(detailsInput.timezone, 'Time zone', 80)
      if (timezone) {
        try {
          new Intl.DateTimeFormat('en', { timeZone: timezone })
        } catch {
          throw new WorkspaceInputError('Time zone is invalid.')
        }
      }
      details = {
        code,
        summary,
        description: readText(detailsInput.description, 'Description', 4000),
        country,
        timezone,
        location: readText(detailsInput.location, 'Location', 200),
        locations: readProjectLocations(
          detailsInput.locations,
          country,
          locationToBeConfirmed,
          allowNewSubmissions,
        ),
        locationToBeConfirmed,
        lead: readText(detailsInput.lead, 'Project lead', 120),
        accountableManager,
        mealFocalPoint: readText(detailsInput.mealFocalPoint, 'MEAL focal point', 160),
        sector: readText(detailsInput.sector, 'Sector', 120),
        startDate,
        endDate,
        objectives: readStringList(detailsInput.objectives, 'Objectives'),
        expectedOutcomes: readStringList(detailsInput.expectedOutcomes, 'Expected outcomes'),
        donor: readText(detailsInput.donor, 'Donor or funder', 160),
        grantReference: readText(detailsInput.grantReference, 'Grant reference', 120),
        grantStartDate,
        grantEndDate,
        reportingFrequency: readText(detailsInput.reportingFrequency, 'Reporting frequency', 80),
        targetPopulation: readText(detailsInput.targetPopulation, 'Target population summary', 1000),
        plannedParticipants,
        currency: currency?.toUpperCase() ?? null,
        budgetReference,
        language: readText(detailsInput.language, 'Project language', 35),
        administrativeHierarchy: readStringList(
          detailsInput.administrativeHierarchy,
          'Administrative location hierarchy',
          { maxItems: 8, maxLength: 120 },
        ),
      }
      break
    }
    case 'forms': {
      const sections = validateFormSections(detailsInput.sections)
      const fields = validateFormFields(
        detailsInput.fields,
        currentDetails.fields,
        sections,
      )
      details = {
        description: readText(detailsInput.description, 'Description', 4000),
        purpose: readText(detailsInput.purpose, 'Form purpose', 1000),
        language: readText(detailsInput.language, 'Form language', 35),
        projectId: readUuid(detailsInput.projectId, 'Project'),
        sections,
        fields,
        schemaVersion: currentDetails.schemaVersion ?? 1,
      }
      break
    }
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
          ['suggestion', 'complaint', 'question', 'request', 'appreciation', 'safeguarding', 'other'],
          'other',
        ),
        message: readText(detailsInput.message, 'Feedback', 5000, { required: true }),
        receivedOn: readDate(detailsInput.receivedOn, 'Date received'),
        channel: readChoice(
          detailsInput.channel,
          'Feedback channel',
          ['in_person', 'phone', 'community_meeting', 'partner_report', 'paper', 'other'],
          'other',
        ),
        location: readText(detailsInput.location, 'Location or area', 200),
        language: readText(detailsInput.language, 'Language', 35),
        priority: readChoice(
          detailsInput.priority,
          'Feedback priority',
          ['low', 'normal', 'high', 'urgent'],
          'normal',
        ),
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
        if (
          typeof value !== 'string' ||
          value.length > (
            field.validation?.maxLength ??
            (field.type === 'short_text' ? 500 : 5000)
          ) ||
          value.length < (field.validation?.minLength ?? 0)
        ) {
          throw new WorkspaceInputError(
            field.validation?.message || `${field.label} must be valid text.`,
          )
        }
        normalized[field.key] = value.trim()
        break
      case 'integer':
        {
          const number = readNumber(value, field.label, { required: true })
          if (!Number.isInteger(number)) {
            throw new WorkspaceInputError(`${field.label} must be a whole number.`)
          }
          if (
            (field.validation?.min !== undefined && number < field.validation.min) ||
            (field.validation?.max !== undefined && number > field.validation.max)
          ) {
            throw new WorkspaceInputError(
              field.validation?.message || `${field.label} is outside the allowed range.`,
            )
          }
          normalized[field.key] = number
        }
        break
      case 'decimal':
      case 'number':
      case 'rating':
      case 'indicator_value': {
        const number = readNumber(value, field.label, { required: true })
        if (
          (field.type === 'rating' && !Number.isInteger(number)) ||
          (field.validation?.min !== undefined && number < field.validation.min) ||
          (field.validation?.max !== undefined && number > field.validation.max)
        ) {
          throw new WorkspaceInputError(
            field.validation?.message || `${field.label} is outside the allowed range.`,
          )
        }
        normalized[field.key] = number
        break
      }
      case 'date':
        normalized[field.key] = readDate(value, field.label)
        break
      case 'single_select':
      case 'select_list':
        if (typeof value !== 'string' || !field.options.includes(value)) {
          throw new WorkspaceInputError(`Choose a valid option for ${field.label}.`)
        }
        normalized[field.key] = value
        break
      case 'multiple_select':
        if (
          !Array.isArray(value) ||
          value.some((option) => typeof option !== 'string' || !field.options.includes(option)) ||
          new Set(value).size !== value.length
        ) {
          throw new WorkspaceInputError(`Choose valid options for ${field.label}.`)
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
    ['accepted', 'submitted', 'needs_review', 'in_review', 'reviewed', 'approved', 'returned', 'rejected', 'flagged'],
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
