import { appBaseUrl, resendApiKey, resendFromEmail } from '../config.js'

export const resendConfigured = Boolean(resendApiKey && resendFromEmail)

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => {
    const entities = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }
    return entities[character]
  })
}

export async function sendPlatformInvitation({
  invitationId,
  token,
  email,
  displayName,
  roleName,
  expiresAt,
}) {
  if (!resendConfigured) {
    throw new Error('Resend is not configured. Set RESEND_API_KEY and RESEND_FROM_EMAIL.')
  }

  const invitationUrl = new URL(
    `/platform/invitations/accept#invitation=${encodeURIComponent(invitationId)}&token=${encodeURIComponent(token)}`,
    appBaseUrl,
  ).toString()
  const safeName = escapeHtml(displayName)
  const safeRole = escapeHtml(roleName)
  const safeLink = escapeHtml(invitationUrl)
  const expiryLabel = new Date(expiresAt).toUTCString()
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: `Bearer ${resendApiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': invitationId,
    },
    body: JSON.stringify({
      from: resendFromEmail,
      to: [email],
      subject: 'MEAL AGI platform invitation',
      html: `<p>Hello ${safeName},</p>
        <p>You have been invited to the MEAL AGI platform as <strong>${safeRole}</strong>.</p>
        <p>Continue using your organization identity provider to verify your work email. If your role is privileged, the provider must confirm MFA. This invitation does not create an application password.</p>
        <p><a href="${safeLink}">Open the platform invitation page</a></p>
        <p>This invitation expires at ${escapeHtml(expiryLabel)}. Contact the person who invited you if the identity-provider setup is not complete by then.</p>`,
      text: `Hello ${displayName},\n\nYou have been invited to the MEAL AGI platform as ${roleName}.\n\nContinue using your organization identity provider to verify your work email. If your role is privileged, the provider must confirm MFA. This invitation does not create an application password.\n\nOpen the platform invitation page: ${invitationUrl}\n\nThis invitation expires at ${expiryLabel}.`,
      tags: [
        { name: 'category', value: 'platform-invitation' },
        { name: 'invitation_id', value: invitationId },
      ],
    }),
  })

  if (!response.ok) {
    throw new Error(
      response.status === 429
        ? 'Resend rate limit reached. Try sending the invitation again later.'
        : `Resend could not deliver this invitation (HTTP ${response.status}).`,
    )
  }

  let result
  try {
    result = await response.json()
  } catch {
    throw new Error('Resend returned an unreadable delivery response.')
  }
  if (typeof result.id !== 'string' || !result.id) {
    throw new Error('Resend accepted the request without returning an email ID.')
  }
  return { emailId: result.id }
}
