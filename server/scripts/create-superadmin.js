import { createInterface } from 'node:readline/promises'
import { migrate } from '../db/migrate.js'
import { pool } from '../db/pool.js'
import { hashPassword, validatePassword } from '../auth/password.js'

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

  let password
  if (process.env.SUPERADMIN_PASSWORD) {
    password = process.env.SUPERADMIN_PASSWORD
  } else if (process.stdin.isTTY) {
    password = await ask('Superadmin password: ')
  } else {
    throw new Error('Set SUPERADMIN_PASSWORD or run interactively to create a superadmin password.')
  }
  if (!validatePassword(password)) {
    throw new Error('Password must be 12 to 128 characters.')
  }
  const passwordHash = await hashPassword(password)
  const { rows } = await pool.query(
    `INSERT INTO users (email, role, password_hash, must_change_password)
     VALUES ($1, 'superadmin', $2, FALSE)
     ON CONFLICT (email) DO UPDATE
     SET role = 'superadmin', password_hash = EXCLUDED.password_hash,
         must_change_password = FALSE
     RETURNING id`,
    [email, passwordHash],
  )

  if (rows.length === 0) {
    process.stdout.write(
      `Superadmin account already exists for ${email}. Password updated.\n`,
    )
  } else {
    process.stdout.write(
      `Superadmin account created for ${email}. Sign in with the configured password.\n`,
    )
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
} finally {
  await pool.end()
}
