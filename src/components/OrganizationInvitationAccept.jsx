import { useState } from 'react'
import SiteFooter from './SiteFooter.jsx'
import SiteHeader from './SiteHeader.jsx'

function OrganizationInvitationAccept() {
  const [message, setMessage] = useState('')
  const [notice, setNotice] = useState('')
  const [starting, setStarting] = useState(false)
  const [codeSent, setCodeSent] = useState(false)
  const [invitation] = useState(() => {
    const fragment = new URLSearchParams(window.location.hash.slice(1))
    const invitationId = fragment.get('invitation')
    const token = fragment.get('token')
    return invitationId && token ? { invitationId, token } : null
  })

  async function getCsrfToken() {
    const response = await fetch('/api/auth/csrf', {
      credentials: 'same-origin',
      cache: 'no-store',
    })
    const result = await response.json()
    if (!response.ok) {
      throw new Error(result.error ?? 'Could not verify this invitation.')
    }
    return result.csrfToken
  }

  async function startAcceptance() {
    if (!invitation) return
    setStarting(true)
    setMessage('')
    setNotice('')
    try {
      const csrfToken = await getCsrfToken()
      const response = await fetch('/api/organization-auth/invitations/start', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify(invitation),
      })
      const result = await response.json()
      if (!response.ok) {
        throw new Error(result.error ?? 'Could not start invitation acceptance.')
      }
      window.history.replaceState(null, '', window.location.pathname)
      setCodeSent(true)
      setNotice(result.message)
    } catch (error) {
      setMessage(error.message || 'Could not start invitation acceptance.')
    } finally {
      setStarting(false)
    }
  }

  async function verifyPassword(event) {
    event.preventDefault()
    const password = new FormData(event.currentTarget).get('password')
    setStarting(true)
    setMessage('')
    setNotice('')
    try {
      const csrfToken = await getCsrfToken()
      const response = await fetch('/api/organization-auth/invitations/verify', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ password }),
      })
      const result = await response.json()
      if (!response.ok) {
        throw new Error(result.error ?? 'Could not set the password.')
      }
      window.location.assign(result.redirectTo)
    } catch (error) {
      setMessage(error.message || 'Could not set the password.')
    } finally {
      setStarting(false)
    }
  }

  return (
    <>
      <SiteHeader />
      <main className="invitation-notice-page">
        <section aria-labelledby="organization-invitation-title">
          <p className="admin-eyebrow">MEAL AGI organization workspace</p>
          <h1 id="organization-invitation-title">
            {invitation ? 'Accept your workspace invitation' : 'Workspace invitation'}
          </h1>
          <p>Set a password to activate your invited organization workspace account.</p>
          {message && <p className="pum-error" role="alert">{message}</p>}
          {notice && <p className="pum-notice" role="status">{notice}</p>}
          {invitation && !codeSent ? (
            <button
              className="pum-primary-button"
              disabled={starting}
              onClick={startAcceptance}
              type="button"
            >
              {starting ? 'Opening invitation…' : 'Continue'}
            </button>
          ) : invitation ? (
            <form className="pum-invite-form" onSubmit={verifyPassword}>
              <label>
                Password
                <input
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                  name="password"
                  type="password"
                  required
                />
              </label>
              <button className="pum-primary-button" disabled={starting} type="submit">
                {starting ? 'Creating account…' : 'Set password and accept invitation'}
              </button>
            </form>
          ) : (
            <a className="pum-primary-button" href="/login">
              Sign in with email code
            </a>
          )}
          <a href="/">Return to MEAL AGI</a>
        </section>
      </main>
      <SiteFooter />
    </>
  )
}

export default OrganizationInvitationAccept
