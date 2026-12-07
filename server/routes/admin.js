import { Router } from 'express'
import { requireSuperadmin } from '../auth/session.js'
import { pool } from '../db/pool.js'

const router = Router()

router.get('/overview', requireSuperadmin, async (_request, response) => {
  const { rows } = await pool.query('SELECT COUNT(*)::INTEGER AS user_count FROM users')

  response.setHeader('Cache-Control', 'no-store')
  response.json({
    status: 'ok',
    database: 'connected',
    userCount: rows[0].user_count,
  })
})

export default router
