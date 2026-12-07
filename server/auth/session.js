import { pool } from '../db/pool.js'

export async function getSessionUser(request) {
  if (!request.session.userId) {
    return null
  }

  const { rows } = await pool.query(
    'SELECT id, email, role FROM users WHERE id = $1',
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
