import assert from 'node:assert/strict'
import test from 'node:test'
import {
  hashPassword,
  generateTemporaryPassword,
  organizationInitialPassword,
  validatePassword,
  verifyPassword,
} from './password.js'

test('organization temporary password uses the slug prefix and selected year', () => {
  assert.equal(organizationInitialPassword('code-for-good-12345678', 2027), 'CODE2027')
})

test('generated temporary passwords are strong and meet password requirements', () => {
  const first = generateTemporaryPassword()
  const second = generateTemporaryPassword()
  assert.equal(validatePassword(first), true)
  assert.notEqual(first, second)
})

test('password verification accepts the matching password and rejects another', async () => {
  const hash = await hashPassword('CODE2027')
  assert.equal(await verifyPassword('CODE2027', hash), true)
  assert.equal(await verifyPassword('OTHER2027', hash), false)
})

test('new passwords require 12 to 128 characters', () => {
  assert.equal(validatePassword('short'), false)
  assert.equal(validatePassword('a-secure-new-password'), true)
  assert.equal(validatePassword('a'.repeat(129)), false)
})
