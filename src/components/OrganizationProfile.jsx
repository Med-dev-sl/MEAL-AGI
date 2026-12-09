import AdminIcon from './AdminIcon.jsx'

const statusLabels = {
  pending_setup: 'Pending setup',
  active: 'Active',
  suspended: 'Suspended',
  closure_scheduled: 'Closure scheduled',
  closed: 'Closed',
}

const actionLabels = {
  'organization.created': 'Organization workspace created',
  'organization.updated': 'Organization details updated',
  'organization.logo_updated': 'Organization logo updated',
  'organization.logo_removed': 'Organization logo removed',
}

function OrganizationProfile({
  activity,
  invitingContact,
  invitations = [],
  onBack,
  onEdit,
  onSendInvitation,
  organization,
}) {
  const owner = organization.contacts.find((contact) => contact.type === 'owner')
  const operationalContact = organization.contacts.find(
    (contact) => contact.type === 'operational',
  )
  const invitationsByType = Object.fromEntries(
    invitations.map((invitation) => [invitation.contactType, invitation]),
  )
  const logoUrl = organization.hasLogo
    ? `/api/v1/platform/organizations/${organization.id}/logo?v=${encodeURIComponent(organization.logoUpdatedAt ?? '')}`
    : ''

  return (
    <div className="org-profile">
      <div className="org-profile-actions">
        <button className="org-back-button" onClick={onBack} type="button">
          <AdminIcon name="chevron" size={16} />
          All organizations
        </button>
        <button className="org-primary-button" onClick={onEdit} type="button">
          <AdminIcon name="edit" size={15} />
          Edit organization
        </button>
      </div>

      <section
        aria-labelledby="org-profile-title"
        className="org-profile-hero"
        style={{
          '--org-primary': organization.primaryColor,
          '--org-accent': organization.accentColor,
        }}
      >
        <div className="org-profile-logo">
          {logoUrl ? (
            <img alt={`${organization.displayName} logo`} src={logoUrl} />
          ) : (
            <span>{organization.displayName.charAt(0).toUpperCase()}</span>
          )}
        </div>
        <div className="org-profile-title">
          <span className={`org-status org-status-${organization.status}`}>
            {statusLabels[organization.status] ?? organization.status}
          </span>
          <h2 id="org-profile-title">{organization.displayName}</h2>
          <p>
            {organization.legalName
              ? `${organization.legalName} · `
              : ''}
            {organization.country}
          </p>
        </div>
        <div className="org-profile-tenant">
          <span>Workspace slug</span>
          <strong>{organization.slug}</strong>
          <span>Tenant ID</span>
          <code>{organization.id}</code>
        </div>
      </section>

      <div className="org-profile-grid">
        <section aria-labelledby="org-profile-plan" className="org-profile-card">
          <div className="org-profile-card-heading">
            <span className="org-profile-card-icon"><AdminIcon name="plans" /></span>
            <div>
              <p>Current assignment</p>
              <h3 id="org-profile-plan">Plan and status</h3>
            </div>
          </div>
          <dl className="org-detail-list">
            <div>
              <dt>Plan</dt>
              <dd>{organization.planName ?? 'Unassigned'}</dd>
            </div>
            <div>
              <dt>Plan effective from</dt>
              <dd>
                {organization.planEffectiveFrom
                  ? new Date(`${organization.planEffectiveFrom}T00:00:00`).toLocaleDateString()
                  : '—'}
              </dd>
            </div>
            <div>
              <dt>Created</dt>
              <dd>{new Date(organization.createdAt).toLocaleDateString()}</dd>
            </div>
            <div>
              <dt>Last updated</dt>
              <dd>{new Date(organization.updatedAt).toLocaleDateString()}</dd>
            </div>
          </dl>
        </section>

        <section aria-labelledby="org-profile-brand" className="org-profile-card">
          <div className="org-profile-card-heading">
            <span className="org-profile-card-icon org-brand-icon">
              <AdminIcon name="organization" />
            </span>
            <div>
              <p>Workspace appearance</p>
              <h3 id="org-profile-brand">Brand identity</h3>
            </div>
          </div>
          <div className="org-profile-colors">
            <div>
              <span style={{ backgroundColor: organization.primaryColor }} />
              <span>Primary</span>
              <code>{organization.primaryColor}</code>
            </div>
            <div>
              <span style={{ backgroundColor: organization.accentColor }} />
              <span>Accent</span>
              <code>{organization.accentColor}</code>
            </div>
          </div>
          <p className="org-profile-brand-note">
            {organization.hasLogo
              ? 'Organization logo uploaded'
              : 'No organization logo uploaded'}
          </p>
        </section>

        <section aria-labelledby="org-profile-contacts" className="org-profile-card">
          <div className="org-profile-card-heading">
            <span className="org-profile-card-icon org-contact-icon">
              <AdminIcon name="users" />
            </span>
            <div>
              <p>Account contacts</p>
              <h3 id="org-profile-contacts">Contacts</h3>
            </div>
          </div>
          <div className="org-profile-contact-list">
            <Contact
              contact={owner}
              invitation={invitationsByType.owner}
              inviting={invitingContact === 'owner'}
              label="Workspace owner"
              onSendInvitation={() => onSendInvitation('owner')}
            />
            <Contact
              contact={operationalContact}
              invitation={invitationsByType.operational}
              inviting={invitingContact === 'operational'}
              label="Operational contact"
              onSendInvitation={() => onSendInvitation('operational')}
              sharedWithOwner={
                owner?.email?.toLowerCase() === operationalContact?.email?.toLowerCase()
              }
            />
          </div>
        </section>

        <section aria-labelledby="org-profile-activity" className="org-profile-card org-activity-card">
          <div className="org-profile-card-heading">
            <span className="org-profile-card-icon org-activity-icon">
              <AdminIcon name="audit" />
            </span>
            <div>
              <p>Auditable account events</p>
              <h3 id="org-profile-activity">Recent activity</h3>
            </div>
          </div>
          {activity.length === 0 ? (
            <p className="org-profile-brand-note">No administrative activity recorded.</p>
          ) : (
            <ol className="org-activity-list">
              {activity.map((event) => (
                <li key={`${event.requestId}-${event.action}`}>
                  <span className="org-activity-mark" />
                  <div>
                    <strong>{actionLabels[event.action] ?? event.action}</strong>
                    <time dateTime={event.occurredAt}>
                      {new Date(event.occurredAt).toLocaleString()}
                    </time>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      <p className="org-data-note">
        This profile contains platform account metadata only; it does not expose
        project records, form answers, feedback, or beneficiary information.
      </p>
    </div>
  )
}

function Contact({
  contact,
  invitation,
  inviting,
  label,
  onSendInvitation,
  sharedWithOwner = false,
}) {
  const currentInvitation =
    invitation?.email?.toLowerCase() === contact?.email?.toLowerCase()
      ? invitation
      : null
  const invitationLabels = {
    pending: 'Invitation pending',
    sent: 'Invitation sent',
    delivery_failed: 'Delivery failed',
    accepted: 'Invitation accepted',
    expired: 'Invitation expired',
    cancelled: 'Invitation cancelled',
  }
  const canInvite =
    contact?.email &&
    !contact.hasWorkspaceAccount &&
    !contact.hasPlatformAccount &&
    !sharedWithOwner &&
    currentInvitation?.status !== 'accepted'

  return (
    <div className="org-profile-contact">
      <span>{label}</span>
      <strong>{contact?.name ?? 'Not provided'}</strong>
      {contact?.email ? (
        <a href={`mailto:${contact.email}`}>{contact.email}</a>
      ) : (
        <span>No email provided</span>
      )}
      {contact?.hasWorkspaceAccount && (
        <span className="org-contact-account-status">Workspace account ready</span>
      )}
      {contact?.hasPlatformAccount && !contact?.hasWorkspaceAccount && (
        <span className="org-contact-account-status">
          Email is already assigned to a platform staff account
        </span>
      )}
      {sharedWithOwner && !contact?.hasWorkspaceAccount && (
        <span className="org-contact-account-status">
          Uses the owner email; one invitation is sufficient
        </span>
      )}
      {currentInvitation && !contact?.hasWorkspaceAccount && (
        <span className={`org-invitation-status org-invitation-${currentInvitation.status}`}>
          {invitationLabels[currentInvitation.status] ?? currentInvitation.status}
          {currentInvitation.expiresAt &&
            currentInvitation.status === 'sent' &&
            ` · expires ${new Date(currentInvitation.expiresAt).toLocaleDateString()}`}
        </span>
      )}
      {canInvite && (
        <button
          className="org-contact-invite-button"
          disabled={inviting}
          onClick={onSendInvitation}
          type="button"
        >
          {inviting
            ? 'Sending…'
            : currentInvitation?.status === 'sent'
              ? 'Resend invitation'
              : currentInvitation?.status === 'delivery_failed'
                ? 'Retry invitation'
                : 'Send invitation'}
        </button>
      )}
    </div>
  )
}

export default OrganizationProfile
