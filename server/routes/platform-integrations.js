import { createHash, randomUUID } from 'node:crypto'
import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { requireCsrf } from '../auth/csrf.js'
import {
  generateEmailCode,
  hashEmailCode,
  matchesEmailCode,
} from '../auth/email-code.js'
import {
  getSessionUser,
  requireAnyPlatformPermission,
  requirePlatformPermission,
} from '../auth/session.js'
import { pool } from '../db/pool.js'
import { resendConfigured, sendEmailCode } from '../email/resend.js'
import { loadOrganizationWorkspaces } from '../workspace/service.js'
import {
  INTEGRATION_STEP_UP_MINUTES,
  IntegrationError,
  activateChangeRequest,
  activateConnection,
  approveChangeRequest,
  createConnection,
  disableConnection,
  draftAiPolicy,
  draftPromptTemplate,
  getOrganizationAiSettings,
  getOrganizationAiSettingsForOwner,
  getOrganizationAiUsage,
  loadAiModels,
  loadAiPolicies,
  loadChangeRequest,
  loadChangeRequests,
  loadIntegration,
  loadIntegrationAudit,
  loadIntegrations,
  loadPlatformAiState,
  loadPlatformAiUsage,
  loadPromptTemplates,
  logSensitiveIntegrationRead,
  registerAiModel,
  rejectChangeRequest,
  rotateSecret,
  runOrganizationAiTask,
  setGlobalAiDisabled,
  testConnection,
  updateConnection,
  updateOrganizationAiSetting,
} from '../integrations/service.js'

const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const idempotencyPattern = /^[\w:.-]{8,128}$/
const stepUpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many step-up verification requests. Try again later.' },
})
const verifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many step-up verification attempts. Try again later.' },
})
const aiInferenceLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many AI requests. Try again later.' },
})

const integrationReader = requireAnyPlatformPermission([
  'platform.integrations.read',
  'platform.ai.audit.read',
])
const integrationManager = requirePlatformPermission('platform.integrations.manage')
const integrationTester = requirePlatformPermission('platform.integrations.test')
const changeApprover = requireAnyPlatformPermission([
  'platform.integrations.approve',
  'platform.ai.approve',
])
const aiReader = requireAnyPlatformPermission([
  'platform.ai.settings.read',
  'platform.ai.audit.read',
])
const aiManager = requirePlatformPermission('platform.ai.settings.manage')
const aiPrompter = requirePlatformPermission('platform.ai.prompts.manage')
const aiDisable = requirePlatformPermission('platform.ai.disable')
const auditReader = requirePlatformPermission('platform.ai.audit.read')
const stepUpPermission = requireAnyPlatformPermission([
  'platform.integrations.manage',
  'platform.ai.settings.manage',
  'platform.ai.disable',
  'platform.ai.prompts.manage',
])

function noStore(response) {
  response.setHeader('Cache-Control', 'no-store')
}

function sendJson(response, status, body) {
  noStore(response)
  response.status(status).json(body)
}

function route(handler) {
  return async (request, response, next) => {
    try {
      await handler(request, response)
    } catch (error) {
      if (error instanceof IntegrationError) {
        const body = { error: error.message }
        if (error.code) body.code = error.code
        if (error.changeRequestId) body.changeRequestId = error.changeRequestId
        sendJson(response, error.status, body)
        return
      }
      next(error)
    }
  }
}

function validUuid(value) {
  return typeof value === 'string' && uuidPattern.test(value)
}

function actorFrom(request, user) {
  const platformUserId = user.platformUserId ?? null
  return {
    platformUserId,
    legacyUserId: user.id ?? null,
    email: user.email,
    displayName: user.displayName ?? null,
    isSuperadmin:
      user.isSuperadmin === true || user.role === 'superadmin',
    requestId: request.id,
  }
}

async function resolveActor(request) {
  const user = request.user
  const actor = actorFrom(request, user)
  if (!actor.platformUserId && user.id != null) {
    const { rows } = await pool.query(
      `SELECT id::TEXT AS id FROM platform_users
       WHERE legacy_user_id = $1 AND status = 'active' LIMIT 1`,
      [user.id],
    )
    actor.platformUserId = rows[0]?.id ?? null
  }
  if (!actor.platformUserId) {
    throw new IntegrationError(
      'An active platform staff identity is required for integration operations.',
      403,
    )
  }
  return actor
}

async function requireUser(request, response, next) {
  try {
    const user = await getSessionUser(request)
    if (!user || request.session.platformUserId || user.role === 'superadmin') {
      sendJson(response, 401, { error: 'Sign in is required.' })
      return
    }
    request.user = user
    next()
  } catch (error) {
    next(error)
  }
}

function requestHash(request) {
  return createHash('sha256')
    .update(JSON.stringify({ method: request.method, path: request.originalUrl, body: request.body ?? {} }))
    .digest('hex')
}

async function beginIdempotency(request, actor, action) {
  const key = request.get('idempotency-key')
  if (typeof key !== 'string' || !idempotencyPattern.test(key)) {
    throw new IntegrationError('A valid Idempotency-Key header is required.')
  }
  const hash = requestHash(request)
  await pool.query(
    `INSERT INTO integration_idempotency_keys
      (actor_platform_user_id, action, idempotency_key, request_hash)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (actor_platform_user_id, action, idempotency_key) DO NOTHING`,
    [actor.platformUserId, action, key, hash],
  )
  const { rows } = await pool.query(
    `SELECT request_hash AS "requestHash", response_json AS "responseJson",
        response_status AS "responseStatus"
     FROM integration_idempotency_keys
     WHERE actor_platform_user_id = $1 AND action = $2 AND idempotency_key = $3`,
    [actor.platformUserId, action, key],
  )
  const stored = rows[0]
  if (!stored || stored.requestHash !== hash) {
    throw new IntegrationError(
      'This Idempotency-Key was already used for a different request.',
    )
  }
  if (stored.responseJson) {
    return { replay: true, status: stored.responseStatus, body: stored.responseJson }
  }
  return { replay: false, key }
}

async function completeIdempotency(actor, action, key, status, body) {
  await pool.query(
    `UPDATE integration_idempotency_keys
     SET response_json = $4, response_status = $5
     WHERE actor_platform_user_id = $1 AND action = $2 AND idempotency_key = $3`,
    [actor.platformUserId, action, key, body, status],
  )
}

async function beginUserIdempotency(request, userId, action) {
  const key = request.get('idempotency-key')
  if (typeof key !== 'string' || !idempotencyPattern.test(key)) {
    throw new IntegrationError('A valid Idempotency-Key header is required.')
  }
  const hash = requestHash(request)
  await pool.query(
    `INSERT INTO organization_ai_idempotency_keys
      (actor_user_id, action, idempotency_key, request_hash)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (actor_user_id, action, idempotency_key) DO NOTHING`,
    [userId, action, key, hash],
  )
  const { rows } = await pool.query(
    `SELECT request_hash AS "requestHash", response_json AS "responseJson",
        response_status AS "responseStatus"
     FROM organization_ai_idempotency_keys
     WHERE actor_user_id = $1 AND action = $2 AND idempotency_key = $3`,
    [userId, action, key],
  )
  const stored = rows[0]
  if (!stored || stored.requestHash !== hash) {
    throw new IntegrationError(
      'This Idempotency-Key was already used for a different request.',
    )
  }
  if (stored.responseJson) {
    return { replay: true, status: stored.responseStatus, body: stored.responseJson }
  }
  return { replay: false, key }
}

async function completeUserIdempotency(userId, action, key, status, body) {
  await pool.query(
    `UPDATE organization_ai_idempotency_keys
     SET response_json = $4, response_status = $5
     WHERE actor_user_id = $1 AND action = $2 AND idempotency_key = $3`,
    [userId, action, key, body, status],
  )
}

function stepUpStatus(request) {
  const verifiedAt = request.session.integrationStepUpAt
  if (!Number.isFinite(verifiedAt)) return { verified: false, expiresAt: null }
  const expiresAt = verifiedAt + INTEGRATION_STEP_UP_MINUTES * 60 * 1000
  return {
    verified: Date.now() < expiresAt,
    expiresAt: new Date(expiresAt).toISOString(),
  }
}

function requireStepUp(request, response) {
  if (stepUpStatus(request).verified) return true
  sendJson(response, 403, {
    error:
      'Fresh step-up verification is required before changing production integrations or AI settings.',
    code: 'step_up_required',
  })
  return false
}

function saveSession(request) {
  return new Promise((resolve, reject) => {
    request.session.save((error) => (error ? reject(error) : resolve()))
  })
}

function maskEmail(email) {
  if (typeof email !== 'string' || !email.includes('@')) return 'your email address'
  const [name, domain] = email.split('@')
  return `${name.slice(0, 2)}${'*'.repeat(Math.max(3, name.length - 2))}@${domain}`
}

function parsePaging(request) {
  const page = Number.parseInt(request.query.page, 10) || 1
  const pageSize = Number.parseInt(request.query.pageSize, 10) || 25
  if (page < 1 || pageSize < 1 || pageSize > 100) {
    throw new IntegrationError('Pagination values are invalid.')
  }
  return { page, pageSize }
}

async function requireChangePermission(request, response, change, kind) {
  if (request.user.isSuperadmin) return true
  const permission =
    kind === 'approve'
      ? change.resourceType === 'connection'
        ? 'platform.integrations.approve'
        : 'platform.ai.approve'
      : change.action === 'activate_ai_prompt'
        ? 'platform.ai.prompts.manage'
        : change.resourceType === 'connection'
          ? 'platform.integrations.manage'
          : 'platform.ai.settings.manage'
  if (!(request.user.permissions ?? []).includes(permission)) {
    sendJson(response, 403, {
      error: `The ${permission} capability is required for this change.`,
    })
    return false
  }
  return true
}

/* ------------------------------------------------------------------ */
/* Step-up verification                                               */
/* ------------------------------------------------------------------ */

const platformRouter = Router()

platformRouter.get(
  '/integrations/step-up',
  integrationReader,
  route(async (request, response) => {
    sendJson(response, 200, {
      ...stepUpStatus(request),
      stepUpMinutes: INTEGRATION_STEP_UP_MINUTES,
    })
  }),
)

platformRouter.post(
  '/integrations/step-up/start',
  stepUpLimiter,
  requireCsrf,
  stepUpPermission,
  route(async (request, response) => {
    if (!resendConfigured) {
      throw new IntegrationError(
        'Step-up email is not configured. Contact the platform administrator.',
        503,
      )
    }
    const actor = await resolveActor(request)
    const id = randomUUID()
    const code = generateEmailCode()
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000)
    await pool.query(
      `INSERT INTO platform_step_up_challenges
        (id, platform_user_id, scope, email, code_hash, expires_at)
       VALUES ($1, $2, 'integrations', $3, $4, $5)`,
      [
        id,
        actor.platformUserId,
        actor.email,
        hashEmailCode(id, actor.email.toLowerCase(), code),
        expiresAt.toISOString(),
      ],
    )
    try {
      await sendEmailCode({ challengeId: id, email: actor.email, code })
    } catch {
      await pool.query(
        'UPDATE platform_step_up_challenges SET consumed_at = NOW() WHERE id = $1',
        [id],
      )
      throw new IntegrationError(
        'The step-up verification email could not be delivered. Try again later.',
        503,
      )
    }
    sendJson(response, 201, {
      challengeId: id,
      expiresAt: expiresAt.toISOString(),
      destination: maskEmail(actor.email),
      stepUpMinutes: INTEGRATION_STEP_UP_MINUTES,
    })
  }),
)

platformRouter.post(
  '/integrations/step-up/verify',
  verifyLimiter,
  requireCsrf,
  stepUpPermission,
  route(async (request, response) => {
    const actor = await resolveActor(request)
    const challengeId =
      typeof request.body?.challengeId === 'string' ? request.body.challengeId : ''
    const code = typeof request.body?.code === 'string' ? request.body.code : ''
    if (!validUuid(challengeId) || !/^\d{6}$/.test(code)) {
      throw new IntegrationError('Enter the six-digit verification code.')
    }
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const { rows } = await client.query(
        `SELECT id, email, code_hash AS "codeHash", attempts
         FROM platform_step_up_challenges
         WHERE id = $1 AND platform_user_id = $2 AND scope = 'integrations'
           AND consumed_at IS NULL AND expires_at > NOW() AND attempts < 5
         FOR UPDATE`,
        [challengeId, actor.platformUserId],
      )
      const challenge = rows[0]
      const email = challenge?.email?.toLowerCase()
      if (
        !challenge ||
        !matchesEmailCode(challenge.id, email, code, challenge.codeHash)
      ) {
        if (challenge) {
          await client.query(
            `UPDATE platform_step_up_challenges
             SET attempts = attempts + 1,
                 consumed_at = CASE WHEN attempts >= 4 THEN NOW() ELSE consumed_at END
             WHERE id = $1`,
            [challenge.id],
          )
        }
        await client.query('COMMIT')
        throw new IntegrationError('Verification code is invalid or expired.', 401)
      }
      await client.query(
        'UPDATE platform_step_up_challenges SET consumed_at = NOW() WHERE id = $1',
        [challenge.id],
      )
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
    request.session.integrationStepUpAt = Date.now()
    await saveSession(request)
    sendJson(response, 200, { ...stepUpStatus(request), verified: true })
  }),
)

/* ------------------------------------------------------------------ */
/* Integrations                                                        */
/* ------------------------------------------------------------------ */

platformRouter.get(
  '/integrations',
  integrationReader,
  route(async (request, response) => {
    const environment =
      typeof request.query.environment === 'string'
        ? request.query.environment
        : ''
    sendJson(response, 200, await loadIntegrations(environment))
  }),
)

platformRouter.get(
  '/integrations/audit',
  auditReader,
  route(async (request, response) => {
    sendJson(
      response,
      200,
      await loadIntegrationAudit({
        q: typeof request.query.q === 'string' ? request.query.q.trim() : '',
        action: typeof request.query.action === 'string' ? request.query.action : '',
        resourceType:
          typeof request.query.resourceType === 'string'
            ? request.query.resourceType
            : '',
        environment:
          typeof request.query.environment === 'string'
            ? request.query.environment
            : '',
        ...parsePaging(request),
      }),
    )
  }),
)

platformRouter.get(
  '/integrations/change-requests',
  integrationReader,
  route(async (request, response) => {
    sendJson(
      response,
      200,
      await loadChangeRequests({
        status: typeof request.query.status === 'string' ? request.query.status : '',
        environment:
          typeof request.query.environment === 'string'
            ? request.query.environment
            : '',
        resourceType:
          typeof request.query.resourceType === 'string'
            ? request.query.resourceType
            : '',
        ...parsePaging(request),
      }),
    )
  }),
)

platformRouter.get(
  '/integrations/change-requests/:id',
  integrationReader,
  route(async (request, response) => {
    sendJson(response, 200, { change: await loadChangeRequest(request.params.id) })
  }),
)

platformRouter.post(
  '/integrations/change-requests/:id/approve',
  requireCsrf,
  changeApprover,
  route(async (request, response) => {
    const change = await loadChangeRequest(request.params.id)
    if (!(await requireChangePermission(request, response, change, 'approve'))) return
    if (change.requesterPlatformUserId === request.user.platformUserId) {
      throw new IntegrationError(
        'A requester cannot approve their own high-risk change.',
        403,
      )
    }
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(
      request,
      actor,
      'integrations.change.approve',
    )
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = {
      change: await approveChangeRequest({
        actor,
        id: change.id,
        reason: request.body?.reason,
        requestId: request.id,
      }),
    }
    await completeIdempotency(actor, 'integrations.change.approve', idempotency.key, 200, body)
    sendJson(response, 200, body)
  }),
)

platformRouter.post(
  '/integrations/change-requests/:id/reject',
  requireCsrf,
  requireAnyPlatformPermission([
    'platform.integrations.manage',
    'platform.integrations.approve',
    'platform.ai.settings.manage',
    'platform.ai.prompts.manage',
    'platform.ai.approve',
  ]),
  route(async (request, response) => {
    const change = await loadChangeRequest(request.params.id)
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(
      request,
      actor,
      'integrations.change.reject',
    )
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = {
      change: await rejectChangeRequest({
        actor,
        id: change.id,
        reason: request.body?.reason,
        requestId: request.id,
      }),
    }
    await completeIdempotency(actor, 'integrations.change.reject', idempotency.key, 200, body)
    sendJson(response, 200, body)
  }),
)

platformRouter.post(
  '/integrations/change-requests/:id/activate',
  requireCsrf,
  requireAnyPlatformPermission([
    'platform.integrations.manage',
    'platform.ai.settings.manage',
    'platform.ai.prompts.manage',
  ]),
  route(async (request, response) => {
    const change = await loadChangeRequest(request.params.id)
    if (!(await requireChangePermission(request, response, change, 'activate'))) return
    if (change.environment === 'production' && !requireStepUp(request, response)) return
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(
      request,
      actor,
      'integrations.change.activate',
    )
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = {
      change: await activateChangeRequest({
        actor,
        id: change.id,
        requestId: request.id,
      }),
    }
    await completeIdempotency(actor, 'integrations.change.activate', idempotency.key, 200, body)
    sendJson(response, 200, body)
  }),
)

platformRouter.post(
  '/integrations',
  requireCsrf,
  integrationManager,
  route(async (request, response) => {
    if (
      request.body?.environment === 'production' &&
      !requireStepUp(request, response)
    ) {
      return
    }
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(
      request,
      actor,
      'integrations.connection.create',
    )
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = await createConnection({
      actor,
      input: request.body,
      requestId: request.id,
    })
    await completeIdempotency(actor, 'integrations.connection.create', idempotency.key, 201, body)
    sendJson(response, 201, body)
  }),
)

platformRouter.get(
  '/integrations/:id',
  integrationReader,
  route(async (request, response) => {
    const detail = await loadIntegration(request.params.id)
    if (detail.connection.secretConfigured) {
      await logSensitiveIntegrationRead({
        actor: await resolveActor(request),
        connection: detail.connection,
        requestId: request.id,
      })
    }
    sendJson(response, 200, detail)
  }),
)

platformRouter.patch(
  '/integrations/:id',
  requireCsrf,
  integrationManager,
  route(async (request, response) => {
    const current = await loadIntegration(request.params.id)
    if (
      current.connection.environment === 'production' &&
      !requireStepUp(request, response)
    ) {
      return
    }
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(
      request,
      actor,
      'integrations.connection.update',
    )
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = await updateConnection({
      actor,
      id: request.params.id,
      input: request.body,
      requestId: request.id,
    })
    await completeIdempotency(actor, 'integrations.connection.update', idempotency.key, 200, body)
    sendJson(response, 200, body)
  }),
)

platformRouter.post(
  '/integrations/:id/test',
  requireCsrf,
  integrationTester,
  route(async (request, response) => {
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(
      request,
      actor,
      'integrations.connection.test',
    )
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = await testConnection({
      actor,
      id: request.params.id,
      requestId: request.id,
    })
    await completeIdempotency(actor, 'integrations.connection.test', idempotency.key, 200, body)
    sendJson(response, 200, body)
  }),
)

platformRouter.post(
  '/integrations/:id/activate',
  requireCsrf,
  integrationManager,
  route(async (request, response) => {
    const current = await loadIntegration(request.params.id)
    if (
      current.connection.environment === 'production' &&
      !requireStepUp(request, response)
    ) {
      return
    }
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(
      request,
      actor,
      'integrations.connection.activate',
    )
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = await activateConnection({
      actor,
      id: request.params.id,
      reason: request.body?.reason,
      requestId: request.id,
    })
    await completeIdempotency(actor, 'integrations.connection.activate', idempotency.key, 200, body)
    sendJson(response, 200, body)
  }),
)

platformRouter.post(
  '/integrations/:id/rotate-secret',
  requireCsrf,
  integrationManager,
  route(async (request, response) => {
    const current = await loadIntegration(request.params.id)
    if (
      current.connection.environment === 'production' &&
      !requireStepUp(request, response)
    ) {
      return
    }
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(
      request,
      actor,
      'integrations.connection.rotate_secret',
    )
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = await rotateSecret({
      actor,
      id: request.params.id,
      input: request.body,
      requestId: request.id,
    })
    await completeIdempotency(actor, 'integrations.connection.rotate_secret', idempotency.key, 200, body)
    sendJson(response, 200, body)
  }),
)

platformRouter.post(
  '/integrations/:id/disable',
  requireCsrf,
  integrationManager,
  route(async (request, response) => {
    const current = await loadIntegration(request.params.id)
    if (
      current.connection.environment === 'production' &&
      !requireStepUp(request, response)
    ) {
      return
    }
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(
      request,
      actor,
      'integrations.connection.disable',
    )
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = await disableConnection({
      actor,
      id: request.params.id,
      reason: request.body?.reason,
      requestId: request.id,
    })
    await completeIdempotency(actor, 'integrations.connection.disable', idempotency.key, 200, body)
    sendJson(response, 200, body)
  }),
)

/* ------------------------------------------------------------------ */
/* AI governance                                                       */
/* ------------------------------------------------------------------ */

platformRouter.get(
  '/ai/state',
  aiReader,
  route(async (_request, response) => {
    sendJson(response, 200, await loadPlatformAiState())
  }),
)

platformRouter.get(
  '/ai/providers',
  aiReader,
  route(async (request, response) => {
    const environment =
      typeof request.query.environment === 'string'
        ? request.query.environment
        : ''
    sendJson(response, 200, await loadAiModels(environment))
  }),
)

platformRouter.post(
  '/ai/providers',
  requireCsrf,
  aiManager,
  route(async (request, response) => {
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(request, actor, 'ai.provider.register')
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = await registerAiModel({
      actor,
      input: request.body,
      requestId: request.id,
    })
    await completeIdempotency(actor, 'ai.provider.register', idempotency.key, 201, body)
    sendJson(response, 201, body)
  }),
)

platformRouter.get(
  '/ai/policies',
  aiReader,
  route(async (_request, response) => {
    sendJson(response, 200, await loadAiPolicies())
  }),
)

platformRouter.post(
  '/ai/policies',
  requireCsrf,
  aiManager,
  route(async (request, response) => {
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(request, actor, 'ai.policy.draft')
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = await draftAiPolicy({
      actor,
      input: request.body,
      requestId: request.id,
    })
    await completeIdempotency(actor, 'ai.policy.draft', idempotency.key, 201, body)
    sendJson(response, 201, body)
  }),
)

platformRouter.get(
  '/ai/prompts',
  aiReader,
  route(async (_request, response) => {
    sendJson(response, 200, await loadPromptTemplates())
  }),
)

platformRouter.post(
  '/ai/prompts',
  requireCsrf,
  aiPrompter,
  route(async (request, response) => {
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(request, actor, 'ai.prompt.draft')
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = await draftPromptTemplate({
      actor,
      input: request.body,
      requestId: request.id,
    })
    await completeIdempotency(actor, 'ai.prompt.draft', idempotency.key, 201, body)
    sendJson(response, 201, body)
  }),
)

platformRouter.get(
  '/ai/usage',
  aiReader,
  route(async (request, response) => {
    sendJson(
      response,
      200,
      await loadPlatformAiUsage({
        organizationId:
          typeof request.query.organizationId === 'string'
            ? request.query.organizationId
            : '',
        days: request.query.days,
      }),
    )
  }),
)

platformRouter.get(
  '/organizations/:id/ai-settings',
  aiReader,
  route(async (request, response) => {
    sendJson(
      response,
      200,
      await getOrganizationAiSettings(request.params.id),
    )
  }),
)

platformRouter.post(
  '/ai/global-disable',
  requireCsrf,
  aiDisable,
  route(async (request, response) => {
    if (!requireStepUp(request, response)) return
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(request, actor, 'ai.global_control')
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = await setGlobalAiDisabled({
      actor,
      input: request.body,
      requestId: request.id,
    })
    await completeIdempotency(actor, 'ai.global_control', idempotency.key, 200, body)
    sendJson(response, 200, body)
  }),
)

/* ------------------------------------------------------------------ */
/* Organization-owned AI settings (NGO workspace)                      */
/* ------------------------------------------------------------------ */

const organizationRouter = Router()

organizationRouter.get(
  '/organization/workspace',
  requireUser,
  route(async (request, response) => {
    const result = await loadOrganizationWorkspaces(
      actorFrom(request, request.user),
    )
    if (!result.workspaces.length) {
      throw new IntegrationError(
        'No NGO workspace is linked to this account. Contact your organization owner or platform administrator.',
        403,
      )
    }
    sendJson(response, 200, result)
  }),
)

organizationRouter.get(
  '/organization/workspace/:organizationId/logo',
  requireUser,
  route(async (request, response) => {
    const { organizationId } = request.params
    if (!uuidPattern.test(organizationId)) {
      response.status(404).end()
      return
    }

    const { rows } = await pool.query(
      `SELECT branding.logo_data AS "logoData",
          branding.logo_content_type AS "contentType",
          branding.logo_updated_at AS "updatedAt"
       FROM organization_branding branding
       JOIN organizations o ON o.id = branding.organization_id
       WHERE o.id = $1 AND branding.logo_data IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM organization_contacts contact
           WHERE contact.organization_id = o.id
             AND contact.contact_type IN ('owner', 'operational')
             AND LOWER(contact.email) = LOWER($2)
         )`,
      [organizationId, request.user.email],
    )
    const logo = rows[0]
    if (!logo) {
      response.status(404).end()
      return
    }

    response.setHeader('Content-Type', logo.contentType)
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Cache-Control', 'private, max-age=3600')
    if (logo.updatedAt) {
      response.setHeader('Last-Modified', new Date(logo.updatedAt).toUTCString())
    }
    response.send(logo.logoData)
  }),
)

organizationRouter.get(
  '/organization/ai-settings',
  requireUser,
  route(async (request, response) => {
    sendJson(
      response,
      200,
      await getOrganizationAiSettingsForOwner(
        actorFrom(request, request.user),
      ),
    )
  }),
)

organizationRouter.put(
  '/organization/ai-settings',
  requireCsrf,
  requireUser,
  route(async (request, response) => {
    const actor = actorFrom(request, request.user)
    const idempotency = await beginUserIdempotency(
      request,
      request.user.id,
      'organization.ai_settings.update',
    )
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = await updateOrganizationAiSetting({
      actor,
      input: request.body,
      requestId: request.id,
    })
    await completeUserIdempotency(
      request.user.id,
      'organization.ai_settings.update',
      idempotency.key,
      200,
      body,
    )
    sendJson(response, 200, body)
  }),
)

organizationRouter.post(
  '/organization/ai-inference',
  requireCsrf,
  requireUser,
  aiInferenceLimiter,
  route(async (request, response) => {
    sendJson(
      response,
      200,
      await runOrganizationAiTask({
        actor: actorFrom(request, request.user),
        input: request.body,
        requestId: request.id,
      }),
    )
  }),
)

organizationRouter.get(
  '/organization/ai-usage',
  requireUser,
  route(async (request, response) => {
    const organizationId =
      typeof request.query.organizationId === 'string'
        ? request.query.organizationId
        : ''
    sendJson(
      response,
      200,
      await getOrganizationAiUsage({
        actor: actorFrom(request, request.user),
        organizationId,
      }),
    )
  }),
)

export { organizationRouter }
export default platformRouter
