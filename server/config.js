import 'dotenv/config'

export const port = Number(process.env.PORT ?? 3001)
export const databaseUrl = process.env.DATABASE_URL
export const sessionSecret = process.env.SESSION_SECRET
export const isProduction = process.env.NODE_ENV === 'production'
export const appBaseUrl = process.env.APP_BASE_URL ?? 'http://localhost:5173'

if (!databaseUrl) {
  throw new Error('DATABASE_URL is required. Copy .env.example to .env.')
}

if (!sessionSecret || Buffer.byteLength(sessionSecret) < 32) {
  throw new Error('SESSION_SECRET must contain at least 32 bytes.')
}

const appUrl = new URL(appBaseUrl)
if (
  !['http:', 'https:'].includes(appUrl.protocol) ||
  (isProduction && appUrl.protocol !== 'https:')
) {
  throw new Error('APP_BASE_URL must be an HTTPS URL in production.')
}

