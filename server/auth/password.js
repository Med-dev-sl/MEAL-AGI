import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const scryptAsync = promisify(scrypt)

export function validatePassword(password) {
  return typeof password === 'string' &&
    password.length >= 12 &&
    password.length <= 128
}

export function generateTemporaryPassword() {
  return randomBytes(18).toString('base64url')
}

export function organizationInitialPassword(slug, year = new Date().getFullYear()) {
  const prefix = slug.replace(/[^a-z0-9]/gi, '').slice(0, 4).toUpperCase()
  if (!prefix || !Number.isInteger(year) || year < 1000 || year > 9999) {
    throw new Error('Organization slug or password year is invalid.')
  }
  return `${prefix}${year}`
}

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length === 0 || password.length > 128) {
    throw new Error('Password must be 1 to 128 characters.')
  }
  const salt = randomBytes(16).toString('hex')
  const derived = await scryptAsync(password, salt, 64)
  return `scrypt$16384$8$1$${salt}$${derived.toString('hex')}`
}

export async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') {
    return false
  }
  const parts = storedHash.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false
  }
  const [, cost, blockSize, parallelization, salt, hashHex] = parts
  if (!/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{128}$/.test(hashHex)) {
    return false
  }
  const derived = await scryptAsync(
    password,
    salt,
    64,
    { N: Number(cost), r: Number(blockSize), p: Number(parallelization) },
  )
  const stored = Buffer.from(hashHex, 'hex')
  return timingSafeEqual(derived, stored)
}
