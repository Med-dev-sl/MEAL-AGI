import {
  ClientSecretBasic,
  allowInsecureRequests,
  authorizationCodeGrant,
  buildAuthorizationUrl,
  calculatePKCECodeChallenge,
  discovery,
  randomNonce,
  randomPKCECodeVerifier,
  randomState,
} from 'openid-client'
import {
  oidcClientId,
  oidcClientSecret,
  oidcIssuerUrl,
  oidcMfaAcrValues,
  oidcMfaAmrValues,
  oidcMaxAuthAgeSeconds,
  oidcRedirectUri,
  platformOidcConfigured,
} from '../config.js'

let configurationPromise

export async function getOidcConfiguration() {
  if (!platformOidcConfigured) {
    throw new Error('Platform OIDC is not configured.')
  }
  if (!configurationPromise) {
    configurationPromise = discovery(
      new URL(oidcIssuerUrl),
      oidcClientId,
      undefined,
      ClientSecretBasic(oidcClientSecret),
      new URL(oidcIssuerUrl).protocol === 'http:'
        ? { execute: [allowInsecureRequests] }
        : undefined,
    ).catch((error) => {
      configurationPromise = undefined
      throw error
    })
  }
  return configurationPromise
}

export async function createOidcAuthorizationUrl({
  invitationId = null,
  invitationTokenHash = null,
}) {
  const verifier = randomPKCECodeVerifier()
  const state = randomState()
  const nonce = randomNonce()
  const codeChallenge = await calculatePKCECodeChallenge(verifier)
  const configuration = await getOidcConfiguration()
  const parameters = {
    redirect_uri: oidcRedirectUri,
    scope: 'openid email profile',
    response_type: 'code',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
    nonce,
    max_age: String(oidcMaxAuthAgeSeconds),
  }
  if (oidcMfaAcrValues.length) {
    parameters.acr_values = oidcMfaAcrValues.join(' ')
  }

  return {
    url: buildAuthorizationUrl(configuration, parameters),
    transaction: {
      state,
      nonce,
      verifier,
      invitationId,
      invitationTokenHash,
    },
  }
}

export async function exchangeOidcCode(requestUrl, transaction) {
  const configuration = await getOidcConfiguration()
  const tokens = await authorizationCodeGrant(
    configuration,
    requestUrl,
    {
      expectedState: transaction.state,
      expectedNonce: transaction.nonce,
      pkceCodeVerifier: transaction.verifier,
      maxAge: oidcMaxAuthAgeSeconds,
    },
  )
  const claims = tokens.claims()
  if (!claims || typeof claims.sub !== 'string' || !claims.sub) {
    throw new Error('The identity provider did not return a valid subject.')
  }
  return claims
}

export function hasMfaEvidence(claims) {
  const amr = Array.isArray(claims.amr) ? claims.amr : []
  const acr = typeof claims.acr === 'string' ? claims.acr : ''
  return (
    oidcMfaAmrValues.some((value) => amr.includes(value)) ||
    oidcMfaAcrValues.includes(acr)
  )
}
