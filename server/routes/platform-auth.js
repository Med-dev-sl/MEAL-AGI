import { createHash, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import { hasMfaEvidence, createOidcAuthorizationUrl, exchangeOidcCode } from '../auth/platform-oidc.js'
import { getSessionUser } from '../auth/session.js'
import { requireCsrf } from '../auth/csrf.js'
import {
  appBaseUrl,
  oidcMfaAcrValues,
  oidcMfaAmrValues,
  oidcMaxAuthAgeSeconds,
  oidcRedirectUri,
  platformOidcConfigured,
} from '../config.js'
import { pool } from '../db/pool.js'

const router = Router()
const invitationPattern =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const tokenPattern = /^[A-Za-z0-9_-]{32,128}$/
const sensitivePermissions = [
  'platform.users.invite',
  'platform.users.suspend',
  'platform.roles.assign',
  'platform.roles.manage',
  'platform.organizations.manage',
  'platform.plans.manage',
  'platform.audit.read',
  'platform.support_access.request',
]
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many platform sign-in attempts. Try again later.' },
})

function hashToken(token) {
  return createHash('sha256').update(token).digest()
}

function matchesToken(token, storedHash) {
  const actual = hashToken(token)
  return matchesTokenHash(actual, storedHash)
}

function matchesTokenHash(tokenHash, storedHash) {
  const expected = Buffer.from(storedHash, 'hex')
  return (
    tokenHash.length === expected.length &&
    timingSafeEqual(tokenHash, expected)
  )
}

function saveSession(request) {
  return new Promise((resolve, reject) => {
    request.session.save((error) => (error ? reject(error) : resolve()))
  })
}

function regenerateSession(request) {
  return new Promise((resolve, reject) => {
    request.session.regenerate((error) => (error ? reject(error) : resolve()))
  })
}

function getRoleSummary(client, userId) {
  return client.query(
    `SELECT
        COALESCE(BOOL_OR(p.permission_key = ANY($2::TEXT[])), FALSE)
          AS "requiresMfa",
        COALESCE(BOOL_OR(r.role_key = 'platform_superadmin'), FALSE)
          AS "isSuperadmin",
        COALESCE(
          array_agg(DISTINCT r.role_key) FILTER (WHERE r.role_key IS NOT NULL),
          ARRAY[]::TEXT[]
        ) AS "platformRoles"
     FROM platform_user_roles ur
     JOIN platform_roles r ON r.role_key = ur.role_key AND r.status = 'active'
     LEFT JOIN platform_role_permissions rp ON rp.role_key = r.role_key
     LEFT JOIN platform_permissions p ON p.permission_key = rp.permission_key
     WHERE ur.user_id = $1 AND (ur.expires_at IS NULL OR ur.expires_at > NOW())`,
    [userId, sensitivePermissions],
  )
}

function hasRecentAuthentication(authTime) {
  return (
    typeof authTime === 'number' &&
    Number.isFinite(authTime) &&
    authTime <= Math.floor(Date.now() / 1000) + 60 &&
    Math.floor(Date.now() / 1000) - authTime <= oidcMaxAuthAgeSeconds
  )
}

router.get('/config', (_request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.json({
    enabled: platformOidcConfigured,
    redirectUri: platformOidcConfigured ? oidcRedirectUri : undefined,
    mfaAmrValues: oidcMfaAmrValues,
    mfaAcrValuesConfigured: oidcMfaAcrValues.length > 0,
    maxAuthenticationAgeSeconds: oidcMaxAuthAgeSeconds,
    acceptanceEnabled: platformOidcConfigured,
  })
})

router.post('/invitations/start', loginLimiter, requireCsrf, async (request, response) => {
  if (!platformOidcConfigured) {
    response.status(503).json({ error: 'Platform OIDC is not configured.' })
    return
  }
  const { invitationId, token } = request.body ?? {}
  if (
    typeof invitationId !== 'string' ||
    !invitationPattern.test(invitationId) ||
    typeof token !== 'string' ||
    !tokenPattern.test(token)
  ) {
    response.status(400).json({ error: 'Invitation link is invalid or incomplete.' })
    return
  }

  const { rows } = await pool.query(
    `SELECT i.token_hash AS "tokenHash", i.status, i.expires_at AS "expiresAt",
        pu.status AS "userStatus"
     FROM platform_invitations i
     JOIN platform_users pu ON pu.id = i.user_id
     WHERE i.id = $1`,
    [invitationId],
  )
  const invitation = rows[0]
  if (
    !invitation ||
    invitation.status !== 'sent' ||
    invitation.userStatus !== 'invited' ||
    new Date(invitation.expiresAt) <= new Date() ||
    !matchesToken(token, invitation.tokenHash)
  ) {
    response.status(400).json({ error: 'Invitation is invalid, expired, or already used. Contact the person who invited you.' })
    return
  }

  request.session.pendingPlatformInvitation = {
    invitationId,
    tokenHash: hashToken(token).toString('hex'),
  }
  await saveSession(request)
  response.setHeader('Cache-Control', 'no-store')
  response.json({ signInUrl: '/api/platform-auth/login' })
})

router.get('/login', loginLimiter, async (request, response) => {
  if (!platformOidcConfigured) {
    response.redirect(new URL('/platform/login?error=oidc_not_configured', appBaseUrl).toString())
    return
  }
  try {
    const pending = request.session.pendingPlatformInvitation
    const { url, transaction } = await createOidcAuthorizationUrl({
      invitationId: pending?.invitationId ?? null,
      invitationTokenHash: pending?.tokenHash ?? null,
    })
    request.session.platformOidcTransaction = transaction
    await saveSession(request)
    response.redirect(url.toString())
  } catch (error) {
    console.error('Platform OIDC authorization request failed.', {
      requestId: request.id,
      errorCode: error.code ?? 'oidc_authorization_failed',
    })
    response.redirect(new URL('/platform/login?error=identity_provider_failed', appBaseUrl).toString())
  }
})

router.get('/callback', async (request, response, next) => {
  const transaction = request.session.platformOidcTransaction
  if (!transaction || !platformOidcConfigured) {
    response.redirect(new URL('/platform/login?error=invalid_transaction', appBaseUrl).toString())
    return
  }

  request.session.platformOidcTransaction = null
  try {
    await saveSession(request)
    let claims
    try {
      claims = await exchangeOidcCode(
        new URL(request.originalUrl, appBaseUrl),
        transaction,
      )
    } catch (error) {
      console.error('Platform OIDC assertion validation failed.', {
        requestId: request.id,
        errorCode: error.code ?? 'oidc_validation_failed',
      })
      response.redirect(new URL('/platform/login?error=identity_provider_failed', appBaseUrl).toString())
      return
    }
    if (
      typeof claims.email !== 'string' ||
      claims.email_verified !== true ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claims.email)
    ) {
      response.redirect(new URL('/platform/login?error=verified_email_required', appBaseUrl).toString())
      return
    }

    const normalizedEmail = claims.email.trim().toLowerCase()
    const mfaEvidence = hasMfaEvidence(claims)
    const authTimeIsRecent = hasRecentAuthentication(claims.auth_time)
    const client = await pool.connect()
    let account
    let roles
    let verificationTime
    try {
      await client.query('BEGIN')
      if (transaction.invitationId) {
        const invitationResult = await client.query(
          `SELECT i.id, i.user_id AS "userId", i.token_hash AS "tokenHash",
              i.status, i.expires_at AS "expiresAt",
              i.invited_by AS "invitedBy", pu.work_email AS "workEmail",
              pu.identity_subject AS "identitySubject", pu.status AS "userStatus"
           FROM platform_invitations i
           JOIN platform_users pu ON pu.id = i.user_id
           WHERE i.id = $1 FOR UPDATE OF i, pu`,
          [transaction.invitationId],
        )
        const invitation = invitationResult.rows[0]
        if (
          !invitation ||
          invitation.status !== 'sent' ||
          invitation.userStatus !== 'invited' ||
          new Date(invitation.expiresAt) <= new Date() ||
          !transaction.invitationTokenHash ||
          !matchesTokenHash(
            Buffer.from(transaction.invitationTokenHash, 'hex'),
            invitation.tokenHash,
          ) ||
          invitation.workEmail.toLowerCase() !== normalizedEmail ||
          (invitation.identitySubject && invitation.identitySubject !== claims.sub)
        ) {
          await client.query('ROLLBACK')
          response.redirect(new URL('/platform/login?error=invitation_invalid', appBaseUrl).toString())
          return
        }
        account = { id: invitation.userId, invitedBy: invitation.invitedBy }
      } else {
        const accountResult = await client.query(
          `SELECT id, work_email AS "workEmail",
              identity_subject AS "identitySubject", status
           FROM platform_users
           WHERE identity_subject = $1 OR LOWER(work_email) = $2
           ORDER BY (identity_subject = $1) DESC NULLS LAST
           LIMIT 1 FOR UPDATE`,
          [claims.sub, normalizedEmail],
        )
        account = accountResult.rows[0]
        if (
          !account ||
          account.status !== 'active' ||
          account.workEmail.toLowerCase() !== normalizedEmail ||
          (account.identitySubject && account.identitySubject !== claims.sub)
        ) {
          await client.query('ROLLBACK')
          response.redirect(new URL('/platform/login?error=account_not_activated', appBaseUrl).toString())
          return
        }
      }

      const roleResult = await getRoleSummary(client, account.id)
      roles = roleResult.rows[0]
      if (!roles.platformRoles.length || (roles.requiresMfa && !mfaEvidence) || !authTimeIsRecent) {
        await client.query('ROLLBACK')
        response.redirect(new URL('/platform/login?error=mfa_required', appBaseUrl).toString())
        return
      }

      const mfaState = roles.requiresMfa ? 'enrolled' : mfaEvidence ? 'enrolled' : 'not_available'
      verificationTime = mfaEvidence ? new Date() : null
      await client.query(
        `UPDATE platform_users
         SET identity_subject = $2, status = 'active', mfa_state = $3,
             mfa_verified_at = $4, last_sign_in_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [account.id, claims.sub, mfaState, verificationTime],
      )

      if (transaction.invitationId) {
        await client.query(
          `UPDATE platform_invitations
           SET status = 'accepted', accepted_at = NOW()
           WHERE id = $1`,
          [transaction.invitationId],
        )
        await client.query(
          `INSERT INTO platform_user_audit_events
            (actor_platform_user_id, target_user_id, action, after_json, request_id)
           VALUES ($1, $2, 'invitation.accepted', $3, $4)`,
          [
            account.id,
            account.id,
            { invitationId: transaction.invitationId, identitySubject: claims.sub },
            request.id,
          ],
        )
      }
      await client.query(
        `INSERT INTO platform_user_audit_events
          (actor_platform_user_id, target_user_id, action, after_json, request_id)
         VALUES ($1, $2, 'authentication.oidc_success', $3, $4)`,
        [
          account.id,
          account.id,
          {
            mfaVerified: mfaEvidence,
            authenticationTime: claims.auth_time,
            acr: typeof claims.acr === 'string' ? claims.acr : null,
            amr: Array.isArray(claims.amr) ? claims.amr : [],
          },
          request.id,
        ],
      )
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      if (error.code === '23505') {
        response.redirect(new URL('/platform/login?error=identity_already_linked', appBaseUrl).toString())
        return
      }
      next(error)
      return
    } finally {
      client.release()
    }

    await regenerateSession(request)
    request.session.platformUserId = account.id
    request.session.mfaVerifiedAt = verificationTime?.toISOString() ?? null
    request.session.platformOidcAuthenticatedAt = new Date().toISOString()
    request.session.pendingPlatformInvitation = null
    request.session.cookie.maxAge = 30 * 60 * 1000
    await saveSession(request)
    response.redirect(
      new URL(roles.isSuperadmin ? '/dashboard' : '/platform/console', appBaseUrl).toString(),
    )
  } catch (error) {
    next(error)
  }
})

router.get('/me', async (request, response) => {
  const user = await getSessionUser(request)
  if (!user || user.authType !== 'oidc') {
    response.status(401).json({ error: 'Platform sign-in required.' })
    return
  }
  response.setHeader('Cache-Control', 'no-store')
  response.json({
    user: {
      id: user.platformUserId,
      email: user.email,
      displayName: user.displayName,
      role: user.role,
      roles: user.platformRoles,
      permissions: user.permissions,
      mfaState: user.mfaState,
      mfaVerifiedAt: user.mfaVerifiedAt,
    },
  })
})

export default router
