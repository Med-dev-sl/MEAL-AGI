import { randomBytes, timingSafeEqual } from 'node:crypto'

export function issueCsrfToken(request, response) {
  request.session.csrfToken ??= randomBytes(32).toString('hex')
  response.setHeader('Cache-Control', 'no-store')
  response.json({ csrfToken: request.session.csrfToken })
}

export function requireCsrf(request, response, next) {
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
