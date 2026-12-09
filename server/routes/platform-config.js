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
  requireAnyPlatformPermission,
  requirePlatformPermission,
} from '../auth/session.js'
import { pool } from '../db/pool.js'
import { resendConfigured, sendEmailCode } from '../email/resend.js'
import {
  CONFIG_STEP_UP_MINUTES,
  ConfigError,
  activateChangeRequest,
  approveChangeRequest,
  createChangeRequest,
  loadCatalogue,
  loadChangeRequest,
  loadChangeRequests,
  loadConfigAudit,
  loadDefinition,
  loadFeatureFlags,
  logSensitiveConfigRead,
  rejectChangeRequest,
  rollbackSetting,
  setKillSwitch,
  updateFeatureRollout,
  validateChangeRequest,
} from '../config/service.js'

const router = Router()
const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const keyPattern = /^[a-z0-9_.]{3,120}$/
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

const configReader = requireAnyPlatformPermission([
  'platform.config.read',
  'platform.config.audit.read',
])
const featureReader = requireAnyPlatformPermission([
  'platform.features.read',
  'platform.config.read',
  'platform.config.audit.read',
])
const configDrafter = requirePlatformPermission('platform.config.draft')
const configActivator = requirePlatformPermission('platform.config.activate')
const configRollback = requirePlatformPermission('platform.config.rollback')
const configApprover = requirePlatformPermission('platform.config.approve')
const featureManager = requirePlatformPermission('platform.features.manage')
const auditReader = requirePlatformPermission('platform.config.audit.read')
const stepUpPermission = requireAnyPlatformPermission([
  'platform.config.activate',
  'platform.config.rollback',
  'platform.features.manage',
  'platform.features.activate',
  'platform.features.pause',
  'platform.features.rollback',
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
      if (error instanceof ConfigError) {
        const body = { error: error.message }
        if (error.code) body.code = error.code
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

async function resolveActor(request) {
  const user = request.user
  let platformUserId = user.platformUserId ?? null
  if (!platformUserId && user.id != null) {
    const { rows } = await pool.query(
      `SELECT id::TEXT AS id FROM platform_users
       WHERE legacy_user_id = $1 AND status = 'active'
       LIMIT 1`,
      [user.id],
    )
    platformUserId = rows[0]?.id ?? null
  }
  if (!platformUserId) {
    throw new ConfigError(
      'An active platform staff identity is required for configuration operations.',
      403,
    )
  }
  return {
    platformUserId,
    email: user.email,
    legacyUserId: user.id ?? null,
    requestId: request.id,
  }
}

function requestHash(request) {
  return createHash('sha256')
    .update(JSON.stringify(request.body ?? {}))
    .digest('hex')
}

async function beginIdempotency(request, actor, action) {
  const key = request.get('idempotency-key')
  if (typeof key !== 'string' || !idempotencyPattern.test(key)) {
    throw new ConfigError('A valid Idempotency-Key header is required.')
  }
  const hash = requestHash(request)
  await pool.query(
    `INSERT INTO config_idempotency_keys
      (actor_platform_user_id, action, idempotency_key, request_hash)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (actor_platform_user_id, action, idempotency_key) DO NOTHING`,
    [actor.platformUserId, action, key, hash],
  )
  const { rows } = await pool.query(
    `SELECT request_hash AS "requestHash", response_json AS "responseJson",
        response_status AS "responseStatus"
     FROM config_idempotency_keys
     WHERE actor_platform_user_id = $1 AND action = $2 AND idempotency_key = $3`,
    [actor.platformUserId, action, key],
  )
  const stored = rows[0]
  if (!stored || stored.requestHash !== hash) {
    throw new ConfigError(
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
    `UPDATE config_idempotency_keys
     SET response_json = $4, response_status = $5
     WHERE actor_platform_user_id = $1 AND action = $2 AND idempotency_key = $3`,
    [actor.platformUserId, action, key, body, status],
  )
}

function stepUpStatus(request) {
  const verifiedAt = request.session.configStepUpAt
  if (!Number.isFinite(verifiedAt)) return { verified: false, expiresAt: null }
  const expiresAt = verifiedAt + CONFIG_STEP_UP_MINUTES * 60 * 1000
  return {
    verified: Date.now() < expiresAt,
    expiresAt: new Date(expiresAt).toISOString(),
  }
}

function requireStepUp(request, response) {
  if (stepUpStatus(request).verified) return true
  sendJson(response, 403, {
    error: 'Fresh step-up verification is required before activating or rolling back configuration.',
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
    throw new ConfigError('Pagination values are invalid.')
  }
  return { page, pageSize }
}

router.get(
  '/config/step-up',
  configReader,
  route(async (request, response) => {
    sendJson(response, 200, {
      ...stepUpStatus(request),
      stepUpMinutes: CONFIG_STEP_UP_MINUTES,
    })
  }),
)

router.post(
  '/config/step-up/start',
  stepUpLimiter,
  requireCsrf,
  stepUpPermission,
  route(async (request, response) => {
    if (!resendConfigured) {
      throw new ConfigError(
        'Step-up email is not configured. Contact the platform administrator.',
        503,
      )
    }
    const actor = await resolveActor(request)
    const id = randomUUID()
    const code = generateEmailCode()
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000)
    await pool.query(
      `INSERT INTO config_step_up_challenges
        (id, platform_user_id, email, code_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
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
        'UPDATE config_step_up_challenges SET consumed_at = NOW() WHERE id = $1',
        [id],
      )
      throw new ConfigError(
        'The step-up verification email could not be delivered. Try again later.',
        503,
      )
    }
    sendJson(response, 201, {
      challengeId: id,
      expiresAt: expiresAt.toISOString(),
      destination: maskEmail(actor.email),
      stepUpMinutes: CONFIG_STEP_UP_MINUTES,
    })
  }),
)

router.post(
  '/config/step-up/verify',
  verifyLimiter,
  requireCsrf,
  stepUpPermission,
  route(async (request, response) => {
    const actor = await resolveActor(request)
    const challengeId =
      typeof request.body?.challengeId === 'string' ? request.body.challengeId : ''
    const code = typeof request.body?.code === 'string' ? request.body.code : ''
    if (!validUuid(challengeId) || !/^\d{6}$/.test(code)) {
      throw new ConfigError('Enter the six-digit verification code.')
    }
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const { rows } = await client.query(
        `SELECT id, email, code_hash AS "codeHash", attempts
         FROM config_step_up_challenges
         WHERE id = $1 AND platform_user_id = $2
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
            `UPDATE config_step_up_challenges
             SET attempts = attempts + 1,
                 consumed_at = CASE WHEN attempts >= 4 THEN NOW() ELSE consumed_at END
             WHERE id = $1`,
            [challenge.id],
          )
        }
        await client.query('COMMIT')
        throw new ConfigError('Verification code is invalid or expired.', 401)
      }
      await client.query(
        'UPDATE config_step_up_challenges SET consumed_at = NOW() WHERE id = $1',
        [challenge.id],
      )
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
    request.session.configStepUpAt = Date.now()
    await saveSession(request)
    sendJson(response, 200, {
      ...stepUpStatus(request),
      verified: true,
    })
  }),
)

router.get(
  '/config/catalogue',
  configReader,
  route(async (request, response) => {
    const environment =
      typeof request.query.environment === 'string'
        ? request.query.environment
        : 'production'
    sendJson(response, 200, await loadCatalogue(environment))
  }),
)

router.get(
  '/config/audit',
  auditReader,
  route(async (request, response) => {
    const q = typeof request.query.q === 'string' ? request.query.q.trim() : ''
    if (q.length > 200) throw new ConfigError('Search text must be 200 characters or fewer.')
    const page = parsePaging(request)
    sendJson(
      response,
      200,
      await loadConfigAudit({
        q,
        action:
          typeof request.query.action === 'string' ? request.query.action : '',
        environment:
          typeof request.query.environment === 'string'
            ? request.query.environment
            : '',
        key: typeof request.query.key === 'string' ? request.query.key : '',
        ...page,
      }),
    )
  }),
)

router.get(
  '/config/change-requests',
  configReader,
  route(async (request, response) => {
    const page = parsePaging(request)
    sendJson(
      response,
      200,
      await loadChangeRequests({
        status:
          typeof request.query.status === 'string' ? request.query.status : '',
        environment:
          typeof request.query.environment === 'string'
            ? request.query.environment
            : '',
        kind: typeof request.query.kind === 'string' ? request.query.kind : '',
        q: typeof request.query.q === 'string' ? request.query.q.trim() : '',
        ...page,
      }),
    )
  }),
)

router.get(
  '/config/change-requests/:id',
  configReader,
  route(async (request, response) => {
    if (!validUuid(request.params.id)) {
      throw new ConfigError('Change request identifier is invalid.')
    }
    sendJson(response, 200, { request: await loadChangeRequest(request.params.id) })
  }),
)

router.get(
  '/config/:key',
  configReader,
  route(async (request, response) => {
    if (!keyPattern.test(request.params.key)) {
      throw new ConfigError('Configuration setting key is invalid.')
    }
    const detail = await loadDefinition(request.params.key)
    if (['sensitive', 'secret_reference'].includes(detail.definition.sensitivity)) {
      const actor = await resolveActor(request)
      await logSensitiveConfigRead({
        actor,
        definition: detail.definition,
        requestId: request.id,
      })
    }
    sendJson(response, 200, detail)
  }),
)

router.post(
  '/config/change-requests',
  requireCsrf,
  configDrafter,
  route(async (request, response) => {
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(
      request,
      actor,
      'config.change_request.create',
    )
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const changeRequest = await createChangeRequest({
      actor,
      input: request.body,
    })
    const body = { request: changeRequest }
    await completeIdempotency(
      actor,
      'config.change_request.create',
      idempotency.key,
      201,
      body,
    )
    sendJson(response, 201, body)
  }),
)

router.post(
  '/config/change-requests/:id/validate',
  requireCsrf,
  configDrafter,
  route(async (request, response) => {
    if (!validUuid(request.params.id)) {
      throw new ConfigError('Change request identifier is invalid.')
    }
    const actor = await resolveActor(request)
    sendJson(response, 200, {
      request: await validateChangeRequest({ actor, id: request.params.id }),
    })
  }),
)

router.post(
  '/config/change-requests/:id/approve',
  requireCsrf,
  configApprover,
  route(async (request, response) => {
    if (!validUuid(request.params.id)) {
      throw new ConfigError('Change request identifier is invalid.')
    }
    const actor = await resolveActor(request)
    const reason =
      typeof request.body?.reason === 'string' ? request.body.reason.trim() : null
    sendJson(response, 200, {
      request: await approveChangeRequest({
        actor,
        id: request.params.id,
        reason,
      }),
    })
  }),
)

router.post(
  '/config/change-requests/:id/reject',
  requireCsrf,
  requireAnyPlatformPermission([
    'platform.config.draft',
    'platform.config.approve',
  ]),
  route(async (request, response) => {
    if (!validUuid(request.params.id)) {
      throw new ConfigError('Change request identifier is invalid.')
    }
    const actor = await resolveActor(request)
    sendJson(response, 200, {
      request: await rejectChangeRequest({
        actor,
        id: request.params.id,
        reason: request.body?.reason,
      }),
    })
  }),
)

router.post(
  '/config/change-requests/:id/activate',
  requireCsrf,
  configActivator,
  route(async (request, response) => {
    if (!validUuid(request.params.id)) {
      throw new ConfigError('Change request identifier is invalid.')
    }
    if (!requireStepUp(request, response)) return
    const actor = await resolveActor(request)
    sendJson(
      response,
      200,
      await activateChangeRequest({ actor, id: request.params.id }),
    )
  }),
)

router.post(
  '/config/:key/rollback',
  requireCsrf,
  configRollback,
  route(async (request, response) => {
    if (!keyPattern.test(request.params.key)) {
      throw new ConfigError('Configuration setting key is invalid.')
    }
    if (!requireStepUp(request, response)) return
    const actor = await resolveActor(request)
    const environment =
      typeof request.body?.environment === 'string' ? request.body.environment : ''
    const toVersionId =
      typeof request.body?.toVersionId === 'string' ? request.body.toVersionId : ''
    if (!validUuid(toVersionId)) {
      throw new ConfigError('Rollback target version is invalid.')
    }
    sendJson(
      response,
      200,
      await rollbackSetting({
        actor,
        key: request.params.key,
        environment,
        toVersionId,
        reason: request.body?.reason,
      }),
    )
  }),
)

router.get(
  '/features',
  featureReader,
  route(async (_request, response) => {
    sendJson(response, 200, await loadFeatureFlags())
  }),
)

router.put(
  '/features/:key/rollout',
  requireCsrf,
  featureManager,
  route(async (request, response) => {
    if (!keyPattern.test(request.params.key)) {
      throw new ConfigError('Feature flag key is invalid.')
    }
    const environment =
      typeof request.body?.environment === 'string' ? request.body.environment : ''
    if (environment === 'production' && !requireStepUp(request, response)) return
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(
      request,
      actor,
      'config.feature_rollout.update',
    )
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = await updateFeatureRollout({
      actor,
      key: request.params.key,
      input: request.body,
      changeRequestId:
        typeof request.body?.changeRequestId === 'string'
          ? request.body.changeRequestId
          : null,
    })
    await completeIdempotency(
      actor,
      'config.feature_rollout.update',
      idempotency.key,
      200,
      body,
    )
    sendJson(response, 200, body)
  }),
)

router.post(
  '/features/:key/kill-switch',
  requireCsrf,
  featureManager,
  route(async (request, response) => {
    if (!keyPattern.test(request.params.key)) {
      throw new ConfigError('Feature flag key is invalid.')
    }
    if (!requireStepUp(request, response)) return
    const actor = await resolveActor(request)
    const idempotency = await beginIdempotency(
      request,
      actor,
      'config.kill_switch.update',
    )
    if (idempotency.replay) {
      sendJson(response, idempotency.status, idempotency.body)
      return
    }
    const body = {
      flag: await setKillSwitch({
        actor,
        key: request.params.key,
        active: request.body?.active,
        reason: request.body?.reason,
        changeRequestId:
          typeof request.body?.changeRequestId === 'string'
            ? request.body.changeRequestId
            : null,
      }),
    }
    await completeIdempotency(
      actor,
      'config.kill_switch.update',
      idempotency.key,
      200,
      body,
    )
    sendJson(response, 200, body)
  }),
)

export default router
