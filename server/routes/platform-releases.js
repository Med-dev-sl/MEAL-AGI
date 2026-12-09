import { Router } from 'express'
import { requireCsrf } from '../auth/csrf.js'
import {
  requireAnyPlatformPermission,
  requirePlatformPermission,
} from '../auth/session.js'
import { pool } from '../db/pool.js'
import {
  createFeatureDefinition,
  createRelease,
  loadFeatureCohort,
  loadFeatureCohorts,
  loadMobileCompatibility,
  loadReleaseAudit,
  loadReleases,
  ReleaseError,
  saveMobileCompatibility,
  saveReleaseNote,
  updateFeatureCohort,
} from '../releases/service.js'

const router = Router()
const uuidPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i

const releaseReader = requireAnyPlatformPermission([
  'platform.features.read',
  'platform.releases.manage',
  'platform.releases.audit.read',
])
const featureDrafter = requirePlatformPermission('platform.features.draft')
const featureManager = requirePlatformPermission('platform.features.manage')
const releaseManager = requirePlatformPermission('platform.releases.manage')
const noteWriter = requireAnyPlatformPermission([
  'platform.releases.manage',
  'platform.releases.publish_notes',
])
const releaseAuditor = requirePlatformPermission('platform.releases.audit.read')

function sendJson(response, status, body) {
  response.setHeader('Cache-Control', 'no-store')
  response.status(status).json(body)
}

function route(handler) {
  return async (request, response, next) => {
    try {
      await handler(request, response)
    } catch (error) {
      if (error instanceof ReleaseError) {
        const body = { error: error.message }
        if (error.code) body.code = error.code
        sendJson(response, error.status, body)
        return
      }
      if (error.code === '23505') {
        sendJson(response, 409, {
          error: 'A record with the supplied identifier already exists.',
        })
        return
      }
      next(error)
    }
  }
}

async function resolveActor(request) {
  const user = request.user
  let platformUserId = user.platformUserId ?? null
  if (!platformUserId && user.id != null) {
    const { rows } = await pool.query(
      `SELECT id::TEXT AS id FROM platform_users
       WHERE legacy_user_id = $1 AND status = 'active' LIMIT 1`,
      [user.id],
    )
    platformUserId = rows[0]?.id ?? null
  }
  if (!platformUserId) {
    throw new ReleaseError('An active platform staff identity is required.', 403)
  }
  return { platformUserId }
}

router.post(
  '/features',
  requireCsrf,
  featureDrafter,
  route(async (request, response) => {
    const actor = await resolveActor(request)
    sendJson(
      response,
      201,
      await createFeatureDefinition({
        actor,
        input: request.body,
        requestId: request.id,
      }),
    )
  }),
)

router.get(
  '/features/cohorts',
  releaseReader,
  route(async (_request, response) => {
    sendJson(response, 200, await loadFeatureCohorts())
  }),
)

router.get(
  '/features/cohorts/:cohortKey',
  featureManager,
  route(async (request, response) => {
    sendJson(response, 200, await loadFeatureCohort(request.params.cohortKey))
  }),
)

router.put(
  '/features/cohorts/:cohortKey',
  requireCsrf,
  featureManager,
  route(async (request, response) => {
    const actor = await resolveActor(request)
    sendJson(
      response,
      200,
      await updateFeatureCohort({
        actor,
        cohortKey: request.params.cohortKey,
        input: request.body,
        requestId: request.id,
      }),
    )
  }),
)

router.get(
  '/releases',
  releaseReader,
  route(async (_request, response) => {
    sendJson(response, 200, await loadReleases())
  }),
)

router.post(
  '/releases',
  requireCsrf,
  releaseManager,
  route(async (request, response) => {
    const actor = await resolveActor(request)
    sendJson(
      response,
      201,
      await createRelease({
        actor,
        input: request.body,
        requestId: request.id,
      }),
    )
  }),
)

router.put(
  '/releases/:id/notes',
  requireCsrf,
  noteWriter,
  route(async (request, response) => {
    if (!uuidPattern.test(request.params.id)) {
      throw new ReleaseError('Release identifier is invalid.')
    }
    if (
      request.body?.status === 'published' &&
      request.user.role !== 'superadmin' &&
      !request.user.permissions?.includes('platform.releases.publish_notes')
    ) {
      sendJson(response, 403, {
        error: 'The platform.releases.publish_notes capability is required to publish notes.',
      })
      return
    }
    const actor = await resolveActor(request)
    sendJson(
      response,
      201,
      await saveReleaseNote({
        actor,
        releaseId: request.params.id,
        input: request.body,
        requestId: request.id,
      }),
    )
  }),
)

router.get(
  '/mobile-compatibility',
  releaseReader,
  route(async (_request, response) => {
    sendJson(response, 200, await loadMobileCompatibility())
  }),
)

router.put(
  '/mobile-compatibility',
  requireCsrf,
  releaseManager,
  route(async (request, response) => {
    const actor = await resolveActor(request)
    sendJson(
      response,
      200,
      await saveMobileCompatibility({
        actor,
        input: request.body,
        requestId: request.id,
      }),
    )
  }),
)

router.get(
  '/releases/audit',
  releaseAuditor,
  route(async (request, response) => {
    const page = Number.parseInt(request.query.page, 10) || 1
    const pageSize = Number.parseInt(request.query.pageSize, 10) || 25
    if (page < 1 || pageSize < 1 || pageSize > 100) {
      throw new ReleaseError('Pagination values are invalid.')
    }
    sendJson(response, 200, await loadReleaseAudit({ page, pageSize }))
  }),
)

export default router
