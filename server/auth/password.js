import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const scryptAsync = promisify(scrypt)

export function validatePassword(password) {
  return typeof password === 'string' &&
    password.length >= 12 &&
    password.length <= 128
}

export async function hashPassword(password) {
  if (!validatePassword(password)) {
    throw new Error('Password must be 12 to 128 characters.')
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
