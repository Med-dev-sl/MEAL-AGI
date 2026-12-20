import { useCallback, useEffect, useRef, useState } from 'react'
import SiteFooter from './SiteFooter.jsx'
import SiteHeader from './SiteHeader.jsx'

function PlatformInvitationNotice() {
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
  const startingRef = useRef(false)

  const startAcceptance = useCallback(async (invitationDetails) => {
    if (!invitationDetails || startingRef.current) return
    startingRef.current = true
    setStarting(true)
    setMessage('')
    setNotice('')
    try {
      const csrfResponse = await fetch('/api/auth/csrf', {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      const csrfResult = await csrfResponse.json()
      if (!csrfResponse.ok) throw new Error(csrfResult.error ?? 'Could not verify this invitation.')
      const response = await fetch('/api/platform-auth/invitations/start', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfResult.csrfToken,
        },
        body: JSON.stringify(invitationDetails),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not start invitation acceptance.')
      setCodeSent(true)
      setNotice(result.message)
    } catch (error) {
      setMessage(error.message || 'Could not start invitation acceptance.')
    } finally {
      startingRef.current = false
      setStarting(false)
    }
  }, [])

  async function verifyPassword(event) {
    event.preventDefault()
    const password = new FormData(event.currentTarget).get('password')
    setStarting(true)
    setMessage('')
    setNotice('')
    try {
      const csrfResponse = await fetch('/api/auth/csrf', {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      const csrfResult = await csrfResponse.json()
      if (!csrfResponse.ok) throw new Error(csrfResult.error ?? 'Could not verify this invitation.')
      const response = await fetch('/api/platform-auth/invitations/verify', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfResult.csrfToken,
        },
        body: JSON.stringify({ password }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not set the password.')
      window.location.assign(result.redirectTo)
    } catch (error) {
      setMessage(error.message || 'Could not set the password.')
    } finally {
      setStarting(false)
    }
  }

  useEffect(() => {
    window.history.replaceState(null, '', window.location.pathname)
  }, [])

  return (
    <>
      <SiteHeader />
      <main className="invitation-notice-page">
        <section aria-labelledby="invitation-notice-title">
          <p className="admin-eyebrow">MEAL AGI platform access</p>
          <h1 id="invitation-notice-title">
            {invitation ? 'Accept your platform invitation' : 'Platform access'}
          </h1>
          <p>Set a password to activate your invited platform account.</p>
          <p>The invitation is single use and expires after 72 hours.</p>
          {message && <p className="pum-error" role="alert">{message}</p>}
          {notice && <p className="pum-notice" role="status">{notice}</p>}
          {invitation && !codeSent ? (
            <button
              className="pum-primary-button"
              disabled={starting}
              onClick={() => startAcceptance(invitation)}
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
            <a className="pum-primary-button" href="/platform/login">
              Sign in with password
            </a>
          )}
          <a href="/">Return to MEAL AGI</a>
        </section>
      </main>
      <SiteFooter />
    </>
  )
}

export default PlatformInvitationNotice
