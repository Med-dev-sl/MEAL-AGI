import { randomBytes, timingSafeEqual } from 'node:crypto'
import { getSessionUser } from './session.js'

export function issueCsrfToken(request, response) {
  request.session.csrfToken ??= randomBytes(32).toString('hex')
  response.setHeader('Cache-Control', 'no-store')
  response.json({ csrfToken: request.session.csrfToken })
}

export async function requireCsrf(request, response, next) {
  const authorization = request.get('authorization')
  if (authorization?.startsWith('Bearer ')) {
    try {
      const user = await getSessionUser(request)
      if (user?.isMobileAuth) {
        request.mobileAuthUser = user
        next()
        return
      }
    } catch (error) {
      next(error)
      return
    }
  }

  const token = request.get('x-csrf-token')
  const expected = request.session.csrfToken

  if (
    typeof token !== 'string' ||
    typeof expected !== 'string' ||
    token.length !== expected.length ||
    !timingSafeEqual(Buffer.from(token), Buffer.from(expected))
  ) {
    response.status(403).json({ error: 'Request could not be verified.' })
    return
  }

  next()
}
