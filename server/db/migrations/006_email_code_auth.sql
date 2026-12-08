ALTER TABLE users DROP COLUMN password_hash;

ALTER TABLE platform_users
  DROP COLUMN identity_subject,
  DROP COLUMN mfa_state,
  DROP COLUMN mfa_verified_at;

CREATE TABLE email_auth_codes (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('login', 'invitation')),
  code_hash TEXT NOT NULL,
  user_id BIGINT REFERENCES users (id) ON DELETE CASCADE,
  platform_user_id UUID REFERENCES platform_users (id) ON DELETE CASCADE,
  invitation_id UUID REFERENCES platform_invitations (id) ON DELETE CASCADE,
  invitation_token_hash TEXT,
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (purpose = 'login'
      AND num_nonnulls(user_id, platform_user_id) = 1
      AND invitation_id IS NULL
      AND invitation_token_hash IS NULL)
    OR
    (purpose = 'invitation'
      AND user_id IS NULL
      AND platform_user_id IS NULL
      AND invitation_id IS NOT NULL
      AND invitation_token_hash IS NOT NULL)
  )
);

CREATE INDEX email_auth_codes_lookup_idx
  ON email_auth_codes (purpose, LOWER(email), created_at DESC)
  WHERE consumed_at IS NULL;
