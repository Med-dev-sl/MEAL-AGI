import { useState } from 'react'
import SiteFooter from './SiteFooter.jsx'
import SiteHeader from './SiteHeader.jsx'

function OrganizationInvitationAccept() {
  const [message, setMessage] = useState('')
  const [notice, setNotice] = useState('')
  const [starting, setStarting] = useState(false)
  const [invitationVerified, setInvitationVerified] = useState(false)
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
      setInvitationVerified(true)
      setNotice(result.message)
    } catch (error) {
      setMessage(error.message || 'Could not start invitation acceptance.')
    } finally {
      setStarting(false)
    }
  }

  async function completeAcceptance() {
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
        body: JSON.stringify({}),
      })
      const result = await response.json()
      if (!response.ok) {
        throw new Error(result.error ?? 'Could not activate this account.')
      }
      window.location.assign(result.redirectTo)
    } catch (error) {
      setMessage(error.message || 'Could not activate this account.')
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
          <p>
            Verify the invitation to activate your organization workspace
            account. You will create a new password on your first sign-in.
          </p>
          {message && <p className="pum-error" role="alert">{message}</p>}
          {notice && <p className="pum-notice" role="status">{notice}</p>}
          {invitation && !invitationVerified ? (
            <button
              className="pum-primary-button"
              disabled={starting}
              onClick={startAcceptance}
              type="button"
            >
              {starting ? 'Opening invitation…' : 'Continue'}
            </button>
          ) : invitation ? (
            <button
              className="pum-primary-button"
              disabled={starting}
              onClick={completeAcceptance}
              type="button"
            >
              {starting ? 'Activating account…' : 'Accept invitation'}
            </button>
          ) : (
            <a className="pum-primary-button" href="/login">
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

export default OrganizationInvitationAccept
