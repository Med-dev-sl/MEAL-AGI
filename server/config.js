import 'dotenv/config'

export const port = Number(process.env.PORT ?? 3001)
export const databaseUrl = process.env.DATABASE_URL
export const sessionSecret = process.env.SESSION_SECRET
export const isProduction = process.env.NODE_ENV === 'production'
export const resendApiKey = process.env.RESEND_API_KEY
export const resendFromEmail = process.env.RESEND_FROM_EMAIL
export const appBaseUrl = process.env.APP_BASE_URL ?? 'http://localhost:5173'
export const oidcIssuerUrl = process.env.OIDC_ISSUER_URL
export const oidcClientId = process.env.OIDC_CLIENT_ID
export const oidcClientSecret = process.env.OIDC_CLIENT_SECRET
export const oidcRedirectUri =
  process.env.OIDC_REDIRECT_URI ||
  new URL('/api/platform-auth/callback', appBaseUrl).toString()
export const oidcMfaAmrValues = (process.env.OIDC_MFA_AMR_VALUES ?? 'mfa')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean)
export const oidcMfaAcrValues = (process.env.OIDC_MFA_ACR_VALUES ?? '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean)
export const oidcMaxAuthAgeSeconds = Number(
  process.env.OIDC_MAX_AUTH_AGE_SECONDS ?? 300,
)
export const platformOidcConfigured = Boolean(
  oidcIssuerUrl && oidcClientId && oidcClientSecret,
)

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

if (
  [oidcIssuerUrl, oidcClientId, oidcClientSecret].some(Boolean) &&
  !platformOidcConfigured
) {
  throw new Error(
    'OIDC_ISSUER_URL, OIDC_CLIENT_ID, and OIDC_CLIENT_SECRET must all be configured.',
  )
}

if (isProduction && !platformOidcConfigured) {
  throw new Error('Production platform authentication requires OIDC configuration.')
}

if (platformOidcConfigured) {
  const issuerUrl = new URL(oidcIssuerUrl)
  const redirectUrl = new URL(oidcRedirectUri)
  const expectedRedirectUrl = new URL('/api/platform-auth/callback', appUrl)
  if (
    !['http:', 'https:'].includes(issuerUrl.protocol) ||
    (isProduction && issuerUrl.protocol !== 'https:') ||
    (issuerUrl.protocol === 'http:' &&
      !['localhost', '127.0.0.1', '[::1]', '::1'].includes(issuerUrl.hostname)) ||
    issuerUrl.username ||
    issuerUrl.password ||
    issuerUrl.search ||
    issuerUrl.hash ||
    !['http:', 'https:'].includes(redirectUrl.protocol) ||
    (isProduction && redirectUrl.protocol !== 'https:') ||
    redirectUrl.href !== expectedRedirectUrl.href
  ) {
    throw new Error(
      'OIDC must use HTTPS in production, a loopback issuer in development, and the registered callback path.',
    )
  }
  if (!oidcMfaAmrValues.length && !oidcMfaAcrValues.length) {
    throw new Error(
      'Configure at least one OIDC_MFA_AMR_VALUES or OIDC_MFA_ACR_VALUES claim value.',
    )
  }
}

if (
  !Number.isInteger(oidcMaxAuthAgeSeconds) ||
  oidcMaxAuthAgeSeconds < 60 ||
  oidcMaxAuthAgeSeconds > 900
) {
  throw new Error('OIDC_MAX_AUTH_AGE_SECONDS must be between 60 and 900.')
}
