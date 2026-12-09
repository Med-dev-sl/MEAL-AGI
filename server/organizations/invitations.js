import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { resendConfigured, sendOrganizationInvitation } from '../email/resend.js'
import { pool } from '../db/pool.js'

const invitationLifetimeHours = 72

export class OrganizationInvitationError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

async function writeInvitationAudit(client, request, {
  organizationId,
  action,
  before = null,
  after = null,
  reason = null,
}) {
  await client.query(
    `INSERT INTO platform_audit_events
      (actor_id, action, resource_type, resource_id, request_id, before_metadata, after_metadata, reason)
     VALUES ($1, $2, 'organization', $3, $4, $5, $6, $7)`,
    [
      request.user.id,
      action,
      organizationId,
      request.id,
      before,
      after,
      reason,
    ],
  )
}

export async function inviteOrganizationContact({
  organizationId,
  contactType,
  request,
}) {
  const client = await pool.connect()
  let invitation
  let token
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT o.display_name AS "organizationName", o.status AS "organizationStatus",
          c.name AS "displayName", LOWER(c.email) AS email
       FROM organizations o
       JOIN organization_contacts c ON c.organization_id = o.id
       WHERE o.id = $1 AND c.contact_type = $2
       FOR UPDATE OF o`,
      [organizationId, contactType],
    )
    const contact = rows[0]
    if (!contact) {
      throw new OrganizationInvitationError('Organization contact was not found.', 404)
    }
    if (['suspended', 'closure_scheduled', 'closed'].includes(contact.organizationStatus)) {
      throw new OrganizationInvitationError(
        'Invitations cannot be sent while this organization is suspended or closed.',
        409,
      )
    }
    if (!resendConfigured) {
      await client.query('COMMIT')
      return { contactType, status: 'not_configured' }
    }

    const { rows: users } = await client.query(
      `SELECT role FROM users WHERE LOWER(email) = $1 ORDER BY id LIMIT 2`,
      [contact.email],
    )
    if (users.length > 1 || users.some((user) => user.role === 'superadmin')) {
      await client.query('COMMIT')
      return {
        contactType,
        status: 'account_conflict',
        message: 'This contact email is already assigned to a platform account. Review the contact email before inviting.',
      }
    }
    if (users.length === 1) {
      await client.query('COMMIT')
      return { contactType, status: 'already_registered' }
    }

    const { rows: platformUsers } = await client.query(
      `SELECT 1 FROM platform_users WHERE LOWER(work_email) = $1 LIMIT 1`,
      [contact.email],
    )
    if (platformUsers.length) {
      await client.query('COMMIT')
      return {
        contactType,
        status: 'account_conflict',
        message: 'This contact email is already assigned to a platform staff account. Use a separate NGO contact email.',
      }
    }

    if (contactType === 'operational') {
      const { rows: ownerRows } = await client.query(
        `SELECT 1 FROM organization_contacts
         WHERE organization_id = $1 AND contact_type = 'owner' AND LOWER(email) = $2`,
        [organizationId, contact.email],
      )
      if (ownerRows.length) {
        await client.query('COMMIT')
        return { contactType, status: 'same_as_owner' }
      }
    }

    await client.query(
      `UPDATE organization_invitations
       SET status = 'expired', updated_at = NOW()
       WHERE organization_id = $1 AND contact_type = $2
         AND status IN ('pending', 'sent', 'delivery_failed')
         AND expires_at <= NOW()`,
      [organizationId, contactType],
    )
    const { rows: previousInvitations } = await client.query(
      `UPDATE organization_invitations
       SET status = 'cancelled', updated_at = NOW()
       WHERE organization_id = $1 AND contact_type = $2
         AND status IN ('pending', 'sent', 'delivery_failed')
       RETURNING id, status`,
      [organizationId, contactType],
    )

    invitation = {
      id: randomUUID(),
      organizationId,
      contactType,
      email: contact.email,
      displayName: contact.displayName,
      organizationName: contact.organizationName,
      roleName: contactType === 'owner' ? 'workspace owner' : 'operational member',
      invitedBy: request.user.id,
      requestId: request.id,
      expiresAt: new Date(Date.now() + invitationLifetimeHours * 60 * 60 * 1000),
    }
    token = randomBytes(32).toString('base64url')

    await client.query(
      `INSERT INTO organization_invitations
        (id, organization_id, contact_type, email, token_hash, invited_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        invitation.id,
        organizationId,
        contactType,
        invitation.email,
        hashToken(token),
        request.user.id,
        invitation.expiresAt,
      ],
    )
    await writeInvitationAudit(client, request, {
      organizationId,
      action: 'organization.invitation.created',
      before: previousInvitations.length
        ? {
            invitations: previousInvitations.map((previous) => ({
              id: previous.id,
              status: previous.status,
            })),
          }
        : null,
      after: {
        invitationId: invitation.id,
        contactType,
        email: invitation.email,
        status: 'pending',
        expiresAt: invitation.expiresAt.toISOString(),
      },
    })
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }

  let delivery
  try {
    delivery = await sendOrganizationInvitation({
      invitationId: invitation.id,
      token,
      email: invitation.email,
      displayName: invitation.displayName,
      organizationName: invitation.organizationName,
      roleName: invitation.roleName,
      expiresAt: invitation.expiresAt,
    })
  } catch (error) {
    await pool.query(
      `UPDATE organization_invitations
       SET status = 'delivery_failed', updated_at = NOW()
       WHERE id = $1 AND status = 'pending'`,
      [invitation.id],
    )
    await pool.query(
      `INSERT INTO platform_audit_events
        (actor_id, action, resource_type, resource_id, request_id, reason, after_metadata)
       VALUES ($1, 'organization.invitation.delivery_failed', 'organization', $2, $3, $4, $5)`,
      [
        invitation.invitedBy,
        organizationId,
        invitation.requestId,
        error.message,
        { invitationId: invitation.id, contactType },
      ],
    )
    return {
      contactType,
      status: 'delivery_failed',
      message: error.message,
      invitationId: invitation.id,
    }
  }

  await pool.query(
    `UPDATE organization_invitations
     SET status = 'sent', sent_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND status = 'pending'`,
    [invitation.id],
  )
  await pool.query(
    `INSERT INTO platform_audit_events
      (actor_id, action, resource_type, resource_id, request_id, after_metadata)
     VALUES ($1, 'organization.invitation.sent', 'organization', $2, $3, $4)`,
    [
      invitation.invitedBy,
      organizationId,
      invitation.requestId,
      {
        invitationId: invitation.id,
        contactType,
        resendEmailId: delivery.emailId,
      },
    ],
  )

  return {
    contactType,
    status: 'sent',
    invitationId: invitation.id,
    expiresAt: invitation.expiresAt.toISOString(),
  }
}

export function invitationSummary(results, { workspaceCreated = false } = {}) {
  const prefix = workspaceCreated ? 'Workspace created. ' : ''
  const sent = results.filter((result) => result.status === 'sent').length
  const failed = results.filter((result) => result.status === 'delivery_failed').length
  const existing = results.filter((result) => result.status === 'already_registered').length
  const conflicts = results.filter((result) => result.status === 'account_conflict').length
  const unconfigured = results.filter((result) => result.status === 'not_configured').length
  if (failed) {
    const details = results
      .filter((result) => result.status === 'delivery_failed')
      .map((result) => result.message)
      .filter(Boolean)
      .join(' ')
    return `${prefix}Invitation delivery failed. Review the invitation status and retry. ${details}`.trim()
  }
  if (conflicts) return `${prefix}A contact email conflicts with another platform account. Review the contact details.`
  if (unconfigured) return `${prefix}Resend is not configured, so contact invitations could not be sent.`
  if (sent && existing) {
    return `${prefix}${sent === 1 ? 'An invitation was sent.' : 'Invitations were sent.'} Existing NGO accounts can sign in with their contact email.`
  }
  if (sent) {
    return `${prefix}${results.length === 1 ? 'Invitation sent.' : 'Contact invitations sent.'}`
  }
  if (existing) return `${prefix}This contact already has an account and can sign in with their contact email.`
  if (results.some((result) => result.status === 'same_as_owner')) {
    return `${prefix}The operational contact shares the owner email; one invitation is sufficient.`
  }
  return `${prefix}Review the contact invitation status.`
}
