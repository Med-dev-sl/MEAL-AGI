import { useState } from 'react'
import Brand from './Brand.jsx'

function ChangePasswordPage() {
  const [notice, setNotice] = useState('')
  const [submitting, setSubmitting] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    setNotice('')
    const formData = new FormData(event.currentTarget)
    const password = formData.get('password')
    if (password !== formData.get('confirmPassword')) {
      setNotice('The passwords do not match.')
      return
    }

    setSubmitting(true)
    try {
      const csrfResponse = await fetch('/api/auth/csrf', {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      const csrfResult = await csrfResponse.json()
      if (!csrfResponse.ok) {
        throw new Error(csrfResult.error ?? 'Could not start a secure password change.')
      }

      const response = await fetch('/api/auth/change-password', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfResult.csrfToken,
        },
        body: JSON.stringify({ password }),
      })
      const result = await response.json()
      if (!response.ok) {
        setNotice(result.error ?? 'Unable to change your password.')
        return
      }
      window.location.assign(result.redirectTo)
    } catch (error) {
      setNotice(error.message || 'Unable to reach the password service.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-story" aria-label="About MEAL AGI">
        <Brand />
        <div className="auth-story-content">
          <p className="auth-eyebrow">MEAL AGI · NGO project intelligence</p>
          <h1>One quick step to secure your account.</h1>
          <p className="auth-story-description">
            Choose a new password before continuing to your organization workspace.
          </p>
        </div>
      </section>
      <section className="auth-panel" aria-labelledby="change-password-title">
        <div className="auth-card">
          <p className="auth-eyebrow auth-card-eyebrow">First sign-in</p>
          <h2 id="change-password-title">Create a new password</h2>
          <p className="auth-intro">
            Use 12 to 128 characters. Your new password must be different from
            the temporary password.
          </p>
          <form className="auth-form" onSubmit={handleSubmit}>
            <label htmlFor="password">New password</label>
            <input
              autoComplete="new-password"
              id="password"
              maxLength={128}
              minLength={12}
              name="password"
              required
              type="password"
            />
            <label htmlFor="confirm-password">Confirm new password</label>
            <input
              autoComplete="new-password"
              id="confirm-password"
              maxLength={128}
              minLength={12}
              name="confirmPassword"
              required
              type="password"
            />
            <button className="auth-submit" disabled={submitting} type="submit">
              {submitting ? 'Updating password…' : 'Save new password'}
              <span aria-hidden="true">→</span>
            </button>
            <p className="auth-status" aria-live="polite" role="status">
              {notice}
            </p>
          </form>
        </div>
      </section>
    </main>
  )
}

export default ChangePasswordPage
