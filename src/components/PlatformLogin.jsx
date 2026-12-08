import { useEffect, useState } from 'react'

const errorMessages = {
  oidc_not_configured: 'Platform sign-in is not configured. Contact the platform administrator.',
  invalid_transaction: 'This sign-in attempt expired or could not be verified. Start again.',
  verified_email_required: 'The identity provider must verify your work email address.',
  invitation_invalid: 'This invitation is invalid, expired, or already used.',
  account_not_activated: 'No active platform account matches this verified identity.',
  mfa_required: 'Fresh authentication and the required MFA claim were not confirmed. Check your identity-provider MFA policy and try again.',
  identity_already_linked: 'This identity is already linked to another platform account.',
  identity_provider_failed: 'The identity provider sign-in did not complete. Try again.',
}

function PlatformLogin() {
  const [enabled, setEnabled] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    async function loadConfig() {
      try {
        const response = await fetch('/api/platform-auth/config', {
          credentials: 'same-origin',
          cache: 'no-store',
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error ?? 'Could not load sign-in configuration.')
        if (active) setEnabled(result.enabled)
      } catch (loadError) {
        if (active) setError(loadError.message || 'Could not load sign-in configuration.')
      } finally {
        if (active) setLoading(false)
      }
    }
    loadConfig()
    return () => {
      active = false
    }
  }, [])

  const errorCode = new URLSearchParams(window.location.search).get('error')

  return (
    <main className="platform-access-page">
      <section aria-labelledby="platform-login-title">
        <p className="admin-eyebrow">MEAL AGI platform staff</p>
        <h1 id="platform-login-title">Secure platform sign-in</h1>
        <p>
          Sign in with your organization identity provider. Platform accounts do
          not use an application password. Privileged roles require a recent
          authentication carrying the configured MFA claim.
        </p>
        {(errorCode || error) && (
          <p className="pum-error" role="alert">
            {error || errorMessages[errorCode] || 'Sign-in could not be completed.'}
          </p>
        )}
        {loading ? (
          <p role="status">Checking identity-provider configuration…</p>
        ) : enabled ? (
          <a className="pum-primary-button" href="/api/platform-auth/login">
            Continue with organization sign-in
          </a>
        ) : (
          <p className="pum-info" role="status">
            OIDC is not configured. Contact the platform administrator.
          </p>
        )}
        <a className="platform-access-back" href="/">Return to MEAL AGI</a>
      </section>
    </main>
  )
}

export default PlatformLogin
