import { appBaseUrl, resendApiKey, resendFromEmail } from '../config.js'

export const resendConfigured = Boolean(
  resendApiKey?.trim() &&
    !/your_resend_api_key|replace-with/i.test(resendApiKey) &&
    resendFromEmail?.trim() &&
    !/@example\.com(?:>|$)/i.test(resendFromEmail.trim()),
)

const senderPattern =
  /^(?:[^<>]+<)?[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>?$/

function normalizedSender(value) {
  const sender = value.trim()
  if (!senderPattern.test(sender)) {
    throw new Error(
      'RESEND_FROM_EMAIL is invalid. Use a verified sender such as sender@example.com or MEAL AGI <sender@example.com>.'
    )
  }
  return sender
}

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

async function sendEmail({ idempotencyKey, to, subject, html, text, tags }) {
  if (!resendConfigured) {
    throw new Error('Resend is not configured. Set RESEND_API_KEY and RESEND_FROM_EMAIL.')
  }
  const sender = normalizedSender(resendFromEmail)
  if (!/^[A-Za-z0-9_-]+$/.test(idempotencyKey)) {
    throw new Error('Email delivery idempotency key is invalid.')
  }
  if (
    typeof to !== 'string' ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)
  ) {
    throw new Error('Recipient email address is invalid.')
  }

  const request = {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${resendApiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({
      from: sender,
      to: [to],
      subject,
      html,
      text,
      tags,
    }),
  }
  let response
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      response = await fetch('https://api.resend.com/emails', {
        ...request,
        signal: AbortSignal.timeout(30000),
      })
    } catch (error) {
      if (attempt === 1) {
        if (error.name === 'TimeoutError' || error.name === 'AbortError') {
          throw new Error(
            'Resend timed out after retry; email delivery could not be confirmed.',
            { cause: error },
          )
        }
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
      continue
    }

    if (response.ok || ![500, 502, 503, 504].includes(response.status) || attempt === 1) {
      break
    }
    await response.body?.cancel()
    await new Promise((resolve) => setTimeout(resolve, 500))
  }

  if (!response.ok) {
    let result
    try {
      result = await response.json()
    } catch {
      result = null
    }
    if (response.status === 429) {
      throw new Error('Resend rate limit reached. Try sending the email again later.')
    }
    const providerMessage =
      typeof result?.message === 'string'
        ? result.message
        : typeof result?.error === 'string'
          ? result.error
          : null
    throw new Error(
      providerMessage
        ? `Resend rejected the email (${response.status}): ${providerMessage}`
        : `Resend could not deliver this email (HTTP ${response.status}).`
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

export async function sendEmailCode({ challengeId, email, code }) {
  const safeCode = escapeHtml(code)
  return sendEmail({
    idempotencyKey: challengeId,
    to: email,
    subject: 'Your MEAL AGI sign-in code',
    html: `<p>Your MEAL AGI verification code is <strong>${safeCode}</strong>.</p>
      <p>It expires in 10 minutes and can be used once. If you did not request it, you can ignore this email.</p>`,
    text: `Your MEAL AGI verification code is ${code}.\n\nIt expires in 10 minutes and can be used once. If you did not request it, you can ignore this email.`,
    tags: [
      { name: 'category', value: 'email-verification-code' },
      { name: 'verification_id', value: challengeId },
    ],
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
  const invitationUrl = new URL(
    `/platform/invitations/accept#invitation=${encodeURIComponent(invitationId)}&token=${encodeURIComponent(token)}`,
    appBaseUrl,
  ).toString()
  const safeName = escapeHtml(displayName)
  const safeRole = escapeHtml(roleName)
  const safeLink = escapeHtml(invitationUrl)
  const expiryLabel = new Date(expiresAt).toUTCString()
  return sendEmail({
    idempotencyKey: invitationId,
    to: email,
    subject: 'MEAL AGI platform invitation',
    html: `<p>Hello ${safeName},</p>
      <p>You have been invited to the MEAL AGI platform as <strong>${safeRole}</strong>.</p>
      <p><a href="${safeLink}">Open the platform invitation</a>, then enter the one-time verification code sent to this email address. No password or identity provider is used.</p>
      <p>This invitation expires at ${escapeHtml(expiryLabel)}.</p>`,
    text: `Hello ${displayName},\n\nYou have been invited to the MEAL AGI platform as ${roleName}.\n\nOpen the platform invitation: ${invitationUrl}\nThen enter the one-time verification code sent to this email address. No password or identity provider is used.\n\nThis invitation expires at ${expiryLabel}.`,
    tags: [
      { name: 'category', value: 'platform-invitation' },
      { name: 'invitation_id', value: invitationId },
    ],
  })
}

export async function sendOrganizationInvitation({
  invitationId,
  token,
  email,
  displayName,
  organizationName,
  roleName,
  expiresAt,
}) {
  const invitationUrl = new URL(
    `/organization/invitations/accept#invitation=${encodeURIComponent(invitationId)}&token=${encodeURIComponent(token)}`,
    appBaseUrl,
  ).toString()
  const safeName = escapeHtml(displayName)
  const safeOrganizationName = escapeHtml(organizationName)
  const safeRole = escapeHtml(roleName)
  const safeLink = escapeHtml(invitationUrl)
  const expiryLabel = new Date(expiresAt).toUTCString()
  return sendEmail({
    idempotencyKey: invitationId,
    to: email,
    subject: 'MEAL AGI organization workspace invitation',
    html: `<p>Hello ${safeName},</p>
      <p>You have been invited to the <strong>${safeOrganizationName}</strong> MEAL AGI workspace as its ${safeRole}.</p>
      <p><a href="${safeLink}">Accept your workspace invitation</a>, then verify this email address with the one-time code we send you. No password is required.</p>
      <p>This invitation expires at ${escapeHtml(expiryLabel)}.</p>`,
    text: `Hello ${displayName},\n\nYou have been invited to the ${organizationName} MEAL AGI workspace as its ${roleName}.\n\nAccept your workspace invitation: ${invitationUrl}\nThen verify this email address with the one-time code we send you. No password is required.\n\nThis invitation expires at ${expiryLabel}.`,
    tags: [
      { name: 'category', value: 'organization-invitation' },
      { name: 'invitation_id', value: invitationId },
    ],
  })
}
