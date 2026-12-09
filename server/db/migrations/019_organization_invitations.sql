CREATE TABLE organization_invitations (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  contact_type TEXT NOT NULL CHECK (contact_type IN ('owner', 'operational')),
  email TEXT NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
  token_hash TEXT NOT NULL,
  invited_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sent', 'delivery_failed', 'accepted', 'expired', 'cancelled')),
  expires_at TIMESTAMPTZ NOT NULL,
  sent_at TIMESTAMPTZ,
  accepted_at TIMESTAMPTZ,
  resend_count INTEGER NOT NULL DEFAULT 0 CHECK (resend_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX organization_one_open_invitation_per_contact_idx
  ON organization_invitations (organization_id, contact_type)
  WHERE status IN ('pending', 'sent', 'delivery_failed');

CREATE INDEX organization_invitations_org_history_idx
  ON organization_invitations (organization_id, created_at DESC);

ALTER TABLE email_auth_codes
  ADD COLUMN organization_invitation_id UUID
    REFERENCES organization_invitations (id) ON DELETE CASCADE;

ALTER TABLE email_auth_codes
  DROP CONSTRAINT email_auth_codes_purpose_check,
  DROP CONSTRAINT email_auth_codes_check;

ALTER TABLE email_auth_codes
  ADD CONSTRAINT email_auth_codes_purpose_check
    CHECK (purpose IN ('login', 'invitation', 'organization_invitation')),
  ADD CONSTRAINT email_auth_codes_reference_check
    CHECK (
      (
        purpose = 'login'
        AND num_nonnulls(user_id, platform_user_id) = 1
        AND invitation_id IS NULL
        AND organization_invitation_id IS NULL
        AND invitation_token_hash IS NULL
      )
      OR
      (
        purpose = 'invitation'
        AND user_id IS NULL
        AND platform_user_id IS NULL
        AND invitation_id IS NOT NULL
        AND organization_invitation_id IS NULL
        AND invitation_token_hash IS NOT NULL
      )
      OR
      (
        purpose = 'organization_invitation'
        AND user_id IS NULL
        AND platform_user_id IS NULL
        AND invitation_id IS NULL
        AND organization_invitation_id IS NOT NULL
        AND invitation_token_hash IS NOT NULL
      )
    );

CREATE INDEX email_auth_codes_organization_invitation_idx
  ON email_auth_codes (organization_invitation_id, created_at DESC)
  WHERE purpose = 'organization_invitation' AND consumed_at IS NULL;
