import { useEffect, useState } from 'react'

function PlatformStaffConsole() {
  const [user, setUser] = useState(null)
  const [error, setError] = useState('')
  const [signingOut, setSigningOut] = useState(false)

  useEffect(() => {
    let active = true
    async function loadUser() {
      try {
        const response = await fetch('/api/platform-auth/me', {
          credentials: 'same-origin',
          cache: 'no-store',
        })
        const result = await response.json()
        if (response.status === 401) {
          window.location.assign('/platform/login')
          return
        }
        if (!response.ok) throw new Error(result.error ?? 'Could not verify platform session.')
        if (active) setUser(result.user)
      } catch (loadError) {
        if (active) setError(loadError.message || 'Could not verify platform session.')
      }
    }
    loadUser()
    return () => {
      active = false
    }
  }, [])

  async function signOut() {
    setSigningOut(true)
    setError('')
    try {
      const csrfResponse = await fetch('/api/auth/csrf', {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      const csrfResult = await csrfResponse.json()
      if (!csrfResponse.ok) throw new Error('Could not start sign-out.')
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-CSRF-Token': csrfResult.csrfToken },
      })
      if (!response.ok) throw new Error('Could not sign out.')
      window.location.assign('/platform/login')
    } catch (requestError) {
      setError(requestError.message || 'Could not sign out.')
      setSigningOut(false)
    }
  }

  return (
    <main className="platform-access-page">
      <section aria-labelledby="platform-console-title">
        <p className="admin-eyebrow">Authenticated platform account</p>
        <h1 id="platform-console-title">Platform staff access</h1>
        {error && <p className="pum-error" role="alert">{error}</p>}
        {!user ? (
          <p role="status">Verifying platform session…</p>
        ) : (
          <>
            <p>{user.displayName} · {user.email}</p>
            <dl className="platform-console-details">
              <div>
                <dt>Account roles</dt>
                <dd>{user.roles.join(', ')}</dd>
              </div>
              <div>
                <dt>Sign-in method</dt>
                <dd>Email verification code</dd>
              </div>
            </dl>
            <section aria-labelledby="platform-capabilities-title">
              <h2 id="platform-capabilities-title">Granted capabilities</h2>
              {user.permissions.length ? (
                <ul>
                  {user.permissions.map((permission) => <li key={permission}>{permission}</li>)}
                </ul>
              ) : (
                <p>No active platform capabilities are assigned.</p>
              )}
            </section>
            {user.permissions.includes('platform.support_access.request') && (
              <p>
                <a className="pum-primary-button" href="/platform/support">
                  Open support access
                </a>
              </p>
            )}
            {user.permissions.some((permission) =>
              [
                'platform.config.read',
                'platform.config.draft',
                'platform.config.activate',
                'platform.config.rollback',
                'platform.config.approve',
                'platform.features.manage',
                'platform.config.audit.read',
              ].includes(permission),
            ) && (
              <p>
                <a className="pum-primary-button" href="/platform/configuration">
                  Open platform configuration
                </a>
              </p>
            )}
            {user.permissions.some((permission) =>
              [
                'platform.integrations.read',
                'platform.integrations.manage',
                'platform.ai.settings.read',
                'platform.ai.audit.read',
              ].includes(permission),
            ) && (
              <p>
                <a className="pum-primary-button" href="/platform/integrations">
                  Open integrations and AI settings
                </a>
              </p>
            )}
            {user.permissions.some((permission) =>
              [
                'platform.features.read',
                'platform.releases.manage',
                'platform.releases.audit.read',
              ].includes(permission),
            ) && (
              <p>
                <a className="pum-primary-button" href="/platform/releases">
                  Open feature and release controls
                </a>
              </p>
            )}
          </>
        )}
        <button
          className="pum-secondary-button"
          disabled={signingOut}
          onClick={signOut}
          type="button"
        >
          {signingOut ? 'Signing out…' : 'Sign out'}
        </button>
      </section>
    </main>
  )
}

export default PlatformStaffConsole
