import { createInterface } from 'node:readline/promises'
import { hash } from 'bcryptjs'
import { migrate } from '../db/migrate.js'
import { pool } from '../db/pool.js'

function ask(question) {
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  })
  return prompt.question(question).finally(() => prompt.close())
}

function askForPassword(question) {
  return new Promise((resolve, reject) => {
    const input = process.stdin

    if (!input.isTTY) {
      reject(new Error('Run this command from an interactive terminal.'))
      return
    }

    let password = ''
    let settled = false
    process.stdout.write(question)
    input.setRawMode(true)
    input.resume()

    const finish = (error) => {
      if (settled) return
      settled = true
      input.setRawMode(false)
      input.pause()
      input.removeListener('data', onData)
      process.stdout.write('\n')
      if (error) reject(error)
      else resolve(password)
    }

    const onData = (chunk) => {
      for (const character of chunk.toString()) {
        if (character === '\u0003' || character === '\u0004') {
          finish(new Error('Password entry cancelled.'))
          return
        }
        if (character === '\r' || character === '\n') {
          finish()
          return
        }
        if (character === '\u007f' || character === '\b') {
          if (password.length > 0) {
            password = password.slice(0, -1)
            process.stdout.write('\b \b')
          }
          continue
        }
        if (character >= ' ') {
          password += character
          process.stdout.write('*')
        }
      }
    }

    input.on('data', onData)
  })
}

try {
  await migrate()

  const email = (await ask('Superadmin email: ')).trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new Error('Enter a valid email address.')
  }

  const password = await askForPassword('Password (minimum 12 characters): ')
  if (password.length < 12 || Buffer.byteLength(password) > 72) {
    throw new Error('Password must be at least 12 characters and at most 72 bytes.')
  }

  const confirmation = await askForPassword('Confirm password: ')
  if (password !== confirmation) {
    throw new Error('The passwords do not match.')
  }

  const passwordHash = await hash(password, 12)
  const { rows } = await pool.query(
    `INSERT INTO users (email, password_hash, role)
     VALUES ($1, $2, 'superadmin')
     ON CONFLICT (email) DO NOTHING
     RETURNING id`,
    [email, passwordHash],
  )

  if (rows.length === 0) {
    throw new Error('An account with that email already exists; no changes were made.')
  }

  process.stdout.write(`Superadmin account created for ${email}.\n`)
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
} finally {
  await pool.end()
}
