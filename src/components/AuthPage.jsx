import { useEffect, useState } from 'react'
import Brand from './Brand.jsx'

function AuthPage({ mode }) {
  const isSignup = mode === 'signup'
  const [notice, setNotice] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [oidcEnabled, setOidcEnabled] = useState(false)
  const [oidcChecked, setOidcChecked] = useState(false)
  const [oidcCheckFailed, setOidcCheckFailed] = useState(false)

  useEffect(() => {
    let active = true
    async function checkPlatformSignIn() {
      try {
        const response = await fetch('/api/platform-auth/config', {
          credentials: 'same-origin',
          cache: 'no-store',
        })
        const result = await response.json()
        if (!response.ok) throw new Error('Sign-in configuration request failed.')
        if (active && response.ok) setOidcEnabled(result.enabled)
      } catch {
        if (active) setOidcCheckFailed(true)
      } finally {
        if (active) setOidcChecked(true)
      }
    }
    checkPlatformSignIn()
    return () => {
      active = false
    }
  }, [])

  async function handleSubmit(event) {
    event.preventDefault()
    setNotice('')
    setSubmitting(true)

    const formData = new FormData(event.currentTarget)

    try {
      const csrfResponse = await fetch('/api/auth/csrf', {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      if (!csrfResponse.ok) {
        throw new Error('Could not start a secure sign-in session.')
      }

      const { csrfToken } = await csrfResponse.json()
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({
          email: formData.get('email'),
          password: formData.get('password'),
        }),
      })
      const result = await response.json()

      if (!response.ok) {
        setNotice(result.error ?? 'Unable to sign in. Please try again.')
        return
      }

      window.location.assign('/dashboard')
    } catch {
      setNotice('Unable to reach the sign-in service. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  function showPasswordResetNotice() {
    setNotice('Password reset is not available yet. Contact your platform administrator.')
  }

  return (
    <main className="auth-page">
      <section className="auth-story" aria-label="About MEAL AGI">
        <Brand />
        <div className="auth-story-content">
          <p className="auth-eyebrow">MEAL AGI · NGO project intelligence</p>
          <h1>
            Make your data work <em>for your mission.</em>
          </h1>
          <p className="auth-story-description">
            Bring projects, field data, and learning together—so your team can
            spend less time on manual reporting and more time making a
            difference.
          </p>
          <div className="auth-story-note">
            <span className="auth-note-mark" aria-hidden="true">
              M
            </span>
            <p>
              <strong>From the field to better decisions.</strong>
              <span>Built for MEAL teams and the communities they serve.</span>
            </p>
          </div>
        </div>
        <p className="auth-story-footer">
          Monitoring · Evaluation · Accountability · Learning
        </p>
      </section>

      <section className="auth-panel" aria-labelledby="auth-title">
        <div className="auth-card">
          <p className="auth-eyebrow auth-card-eyebrow">
            {isSignup ? 'Account access' : 'Welcome back'}
          </p>
          <h2 id="auth-title">
            {isSignup ? 'Request an account' : 'Sign in to your account'}
          </h2>
          <p className="auth-intro">
            {isSignup
              ? 'MEAL AGI accounts are created by a platform superadmin.'
              : 'Pick up where your organization left off.'}
          </p>

          {isSignup ? (
            <div className="auth-invite-only">
              <p>
                Contact your MEAL AGI superadmin to request access. Public
                account creation is disabled to keep organization data
                protected.
              </p>
              <a className="auth-submit auth-submit-link" href="/login">
                Go to sign in <span aria-hidden="true">→</span>
              </a>
            </div>
          ) : !oidcChecked ? (
            <p className="auth-status" role="status">Checking secure sign-in options…</p>
          ) : oidcCheckFailed ? (
            <p className="auth-status" role="alert">
              Could not check secure sign-in configuration. Reload this page before continuing.
            </p>
          ) : oidcEnabled ? (
            <div className="auth-invite-only">
              <p>
                Platform staff sign in through the configured organization identity
                provider. Privileged roles require MFA.
              </p>
              <a className="auth-submit auth-submit-link" href="/api/platform-auth/login">
                Continue with organization sign-in <span aria-hidden="true">→</span>
              </a>
            </div>
          ) : (
            <form className="auth-form" onSubmit={handleSubmit}>
              <label htmlFor="email">Work email</label>
              <input
                autoComplete="username"
                id="email"
                name="email"
                placeholder="you@organization.org"
                required
                type="email"
              />

              <div className="auth-password-label">
                <label htmlFor="password">Password</label>
                <button onClick={showPasswordResetNotice} type="button">
                  Forgot password?
                </button>
              </div>
              <input
                autoComplete="current-password"
                id="password"
                name="password"
                placeholder="Enter your password"
                required
                type="password"
              />

              <button
                className="auth-submit"
                disabled={submitting}
                type="submit"
              >
                {submitting ? 'Signing in…' : 'Sign in'}
                <span aria-hidden="true">→</span>
              </button>
              <p className="auth-status" aria-live="polite" role="status">
                {notice}
              </p>
            </form>
          )}

          {!isSignup && (
            <p className="auth-switch">
              Need an account? <a href="/signup">Request access</a>
            </p>
          )}
          <a className="auth-back" href="/">
            <span aria-hidden="true">←</span> Back to MEAL AGI
          </a>
        </div>
      </section>
    </main>
  )
}

export default AuthPage
