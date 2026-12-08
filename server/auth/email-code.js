import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import { sessionSecret } from '../config.js'

export function generateEmailCode() {
  return String(randomInt(100000, 1000000))
}

export function hashEmailCode(challengeId, email, code) {
  return createHmac('sha256', sessionSecret)
    .update(`${challengeId}\0${email}\0${code}`)
    .digest('hex')
}

export function matchesEmailCode(challengeId, email, code, storedHash) {
  const expected = Buffer.from(storedHash, 'hex')
  const actual = Buffer.from(hashEmailCode(challengeId, email, code), 'hex')
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

export function matchesHash(value, storedHash) {
  const actual = Buffer.from(value, 'hex')
  const expected = Buffer.from(storedHash, 'hex')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}
