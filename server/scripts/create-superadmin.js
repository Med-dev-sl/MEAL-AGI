import { createInterface } from 'node:readline/promises'
import { migrate } from '../db/migrate.js'
import { pool } from '../db/pool.js'

async function ask(question) {
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  })
  return prompt.question(question).finally(() => prompt.close())
}

try {
  await migrate()

  const email = (await ask('Superadmin email: ')).trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new Error('Enter a valid email address.')
  }

  const { rows } = await pool.query(
    `INSERT INTO users (email, role)
     VALUES ($1, 'superadmin')
     ON CONFLICT (email) DO NOTHING
     RETURNING id`,
    [email],
  )

  if (rows.length === 0) {
    throw new Error('An account with that email already exists; no changes were made.')
  }

  process.stdout.write(
    `Superadmin account created for ${email}. Sign in using a verification code sent by Resend.\n`,
  )
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
} finally {
  await pool.end()
}
