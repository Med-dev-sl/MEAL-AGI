import { createHash } from 'node:crypto'
import { pool } from '../db/pool.js'

export async function getSessionUser(request) {
  const authorization = request.get?.('authorization') ?? request.headers?.authorization
  if (authorization !== undefined) {
    const match =
      typeof authorization === 'string'
        ? /^Bearer ([A-Za-z0-9_-]{43})$/.exec(authorization)
        : null
    if (!match) return null
    const tokenHash = createHash('sha256').update(match[1]).digest('hex')
    const { rows } = await pool.query(
      `SELECT session.id::TEXT AS "mobileSessionId",
          user_account.id, user_account.email, user_account.role
       FROM mobile_auth_sessions session
       JOIN users user_account ON user_account.id = session.user_id
       WHERE session.access_token_hash = $1
         AND session.access_expires_at > NOW()
         AND session.revoked_at IS NULL
         AND user_account.role IN ('admin', 'member')
         AND user_account.must_change_password = FALSE
       LIMIT 1`,
      [tokenHash],
    )
    if (!rows[0]) return null
    await pool.query(
      `UPDATE mobile_auth_sessions SET last_used_at = NOW()
       WHERE id = $1 AND revoked_at IS NULL`,
      [rows[0].mobileSessionId],
    )
    return { ...rows[0], isMobileAuth: true }
  }

  if (request.session.platformUserId) {
    const { rows } = await pool.query(
      `SELECT pu.id::TEXT AS "platformUserId",
          pu.legacy_user_id AS id, pu.work_email AS email,
          pu.display_name AS "displayName", pu.status,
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
    }
  }

  if (!request.session.userId) return null

  const { rows } = await pool.query(
    `SELECT id, email, role FROM users
     WHERE id = $1 AND must_change_password = FALSE`,
    [request.session.userId],
  )
  return rows[0] ?? null
}

export async function requireSuperadmin(request, response, next) {
  try {
    const user = await getSessionUser(request)
    if (!user || user.role !== 'superadmin') {
      response.status(403).json({ error: 'Superadmin access required.' })
      return
    }

    request.user = user
    next()
  } catch (error) {
    next(error)
  }
}

export function requirePlatformPermission(permission) {
  return requireAnyPlatformPermission([permission])
}

export function requireAnyPlatformPermission(permissions) {
  return async (request, response, next) => {
    try {
      const user = await getSessionUser(request)
      if (
        !user ||
        (user.role !== 'superadmin' &&
          !permissions.some((permission) => user.permissions?.includes(permission)))
      ) {
        response.status(403).json({ error: 'Platform permission required.' })
        return
      }

      request.user = user
      next()
    } catch (error) {
      next(error)
    }
  }
}
