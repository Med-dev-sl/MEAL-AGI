import { Router } from 'express'
import { pool } from '../db/pool.js'

const router = Router()

router.get('/health', async (_request, response) => {
  try {
    const { rows } = await pool.query('SELECT NOW() AS database_time')
    response.json({
      status: 'ok',
      database: 'connected',
      databaseTime: rows[0].database_time,
    })
  } catch (error) {
    console.error('Database health check failed:', error)
    response.status(503).json({ status: 'error', database: 'disconnected' })
  }
})

export default router
