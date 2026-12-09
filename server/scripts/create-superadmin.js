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

async function resolveEmail() {
  const fromArgument = process.argv
    .slice(2)
    .find((value) => !value.startsWith('-'))
  const fromEnvironment = process.env.SUPERADMIN_EMAIL

  if (fromEnvironment || fromArgument) {
    return (fromEnvironment ?? fromArgument).trim().toLowerCase()
  }

  if (!process.stdin.isTTY) {
    throw new Error(
      'Set SUPERADMIN_EMAIL or pass the email address as an argument when running without an interactive terminal.',
    )
  }

  return (await ask('Superadmin email: ')).trim().toLowerCase()
}

try {
  await migrate()

  const email = await resolveEmail()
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
    process.stdout.write(
      `A superadmin account already exists for ${email}. Sign in using a verification code sent by Resend.\n`,
    )
  } else {
    process.stdout.write(
      `Superadmin account created for ${email}. Sign in using a verification code sent by Resend.\n`,
    )
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
} finally {
  await pool.end()
}
