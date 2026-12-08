import { pool } from '../db/pool.js'
import { platformOidcConfigured } from '../config.js'

export async function getSessionUser(request) {
  if (request.session.platformUserId) {
    if (!platformOidcConfigured) return null
    const { rows } = await pool.query(
      `SELECT pu.id::TEXT AS "platformUserId",
          pu.legacy_user_id AS id, pu.work_email AS email,
          pu.display_name AS "displayName", pu.status,
          pu.mfa_state AS "mfaState", pu.mfa_verified_at AS "mfaVerifiedAt",
          COALESCE(BOOL_OR(r.role_key = 'platform_superadmin'), FALSE) AS "isSuperadmin",
          COALESCE(
            array_agg(DISTINCT r.role_key) FILTER (WHERE r.role_key IS NOT NULL),
            ARRAY[]::TEXT[]
          ) AS "platformRoles",
          COALESCE(
            array_agg(DISTINCT rp.permission_key)
              FILTER (WHERE rp.permission_key IS NOT NULL),
            ARRAY[]::TEXT[]
          ) AS permissions
       FROM platform_users pu
       LEFT JOIN platform_user_roles ur
         ON ur.user_id = pu.id AND (ur.expires_at IS NULL OR ur.expires_at > NOW())
       LEFT JOIN platform_roles r ON r.role_key = ur.role_key AND r.status = 'active'
       LEFT JOIN platform_role_permissions rp ON rp.role_key = r.role_key
       WHERE pu.id = $1 AND pu.status = 'active'
       GROUP BY pu.id`,
      [request.session.platformUserId],
    )
    const user = rows[0]
    if (!user || !user.platformRoles.length) return null

    return {
      ...user,
      role: user.isSuperadmin ? 'superadmin' : 'platform_staff',
      authType: 'oidc',
      mfaVerifiedAt: request.session.mfaVerifiedAt ?? null,
    }
  }

  if (platformOidcConfigured || !request.session.userId) return null

  const { rows } = await pool.query(
    'SELECT id, email, role FROM users WHERE id = $1',
    [request.session.userId],
  )
  return rows[0] ?? null
}

export async function requireSuperadmin(request, response, next) {
  try {
    const user = await getSessionUser(request)

    const mfaIsCurrent =
      user?.authType === 'oidc' &&
      user.mfaVerifiedAt &&
      Date.now() - new Date(user.mfaVerifiedAt).getTime() <=
        30 * 60 * 1000
    const authenticatedWithRequiredMfa =
      user?.authType !== 'oidc' ||
      !user.permissions.some((permission) =>
        [
          'platform.organizations.manage',
          'platform.plans.manage',
          'platform.users.invite',
          'platform.users.suspend',
          'platform.roles.assign',
          'platform.roles.manage',
          'platform.support_access.request',
          'platform.audit.read',
        ].includes(permission),
      ) ||
      mfaIsCurrent

    if (!user || user.role !== 'superadmin' || !authenticatedWithRequiredMfa) {
      response.status(403).json({ error: 'Superadmin access required.' })
      return
    }

    request.user = user
    next()
  } catch (error) {
    next(error)
  }
}
