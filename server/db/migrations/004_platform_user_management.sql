CREATE TABLE platform_roles (
  role_key TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  privilege_level SMALLINT NOT NULL CHECK (privilege_level BETWEEN 1 AND 100),
  assignable BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired'))
);

CREATE TABLE platform_permissions (
  permission_key TEXT PRIMARY KEY,
  description TEXT NOT NULL
);

CREATE TABLE platform_role_permissions (
  role_key TEXT NOT NULL REFERENCES platform_roles (role_key) ON DELETE RESTRICT,
  permission_key TEXT NOT NULL REFERENCES platform_permissions (permission_key) ON DELETE RESTRICT,
  PRIMARY KEY (role_key, permission_key)
);

INSERT INTO platform_roles (role_key, name, description, privilege_level, assignable)
VALUES
  ('platform_superadmin', 'Platform Superadmin', 'Full platform administration; grants require separate approval.', 100, FALSE),
  ('support_operator', 'Support Operator', 'View account metadata and manage support requests; no customer content access.', 40, TRUE),
  ('billing_operations', 'Billing / Operations Administrator', 'View plans, usage, and operational account metadata.', 50, TRUE),
  ('security_auditor', 'Security Auditor', 'Read security and administrative audit records.', 30, TRUE),
  ('platform_read_only', 'Platform Read-only', 'View explicitly permitted non-sensitive platform status.', 10, TRUE)
ON CONFLICT (role_key) DO NOTHING;

INSERT INTO platform_permissions (permission_key, description)
VALUES
  ('platform.users.read', 'Read platform staff directory and profiles.'),
  ('platform.users.invite', 'Invite eligible platform staff.'),
  ('platform.users.suspend', 'Suspend or reactivate platform staff.'),
  ('platform.roles.assign', 'Assign eligible predefined platform roles.'),
  ('platform.roles.manage', 'Manage platform role definitions.'),
  ('platform.organizations.manage', 'Manage organization account metadata.'),
  ('platform.plans.manage', 'Manage plans and usage settings.'),
  ('platform.audit.read', 'Read platform administrative audit events.'),
  ('platform.support_access.request', 'Request scoped temporary support access.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO platform_role_permissions (role_key, permission_key)
VALUES
  ('platform_superadmin', 'platform.users.read'),
  ('platform_superadmin', 'platform.users.invite'),
  ('platform_superadmin', 'platform.users.suspend'),
  ('platform_superadmin', 'platform.roles.assign'),
  ('platform_superadmin', 'platform.roles.manage'),
  ('platform_superadmin', 'platform.organizations.manage'),
  ('platform_superadmin', 'platform.plans.manage'),
  ('platform_superadmin', 'platform.audit.read'),
  ('platform_superadmin', 'platform.support_access.request'),
  ('support_operator', 'platform.users.read'),
  ('support_operator', 'platform.support_access.request'),
  ('billing_operations', 'platform.users.read'),
  ('billing_operations', 'platform.plans.manage'),
  ('security_auditor', 'platform.users.read'),
  ('security_auditor', 'platform.audit.read'),
  ('platform_read_only', 'platform.users.read')
ON CONFLICT DO NOTHING;

CREATE TABLE platform_users (
  id UUID PRIMARY KEY,
  identity_subject TEXT UNIQUE,
  work_email TEXT NOT NULL,
  display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 120),
  status TEXT NOT NULL DEFAULT 'invited'
    CHECK (status IN ('invited', 'active', 'suspended', 'deactivated')),
  mfa_state TEXT NOT NULL DEFAULT 'not_available'
    CHECK (mfa_state IN ('required', 'enrolled', 'incomplete', 'not_available')),
  invited_at TIMESTAMPTZ,
  last_sign_in_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX platform_users_work_email_unique
  ON platform_users (LOWER(work_email));

CREATE TABLE platform_user_roles (
  user_id UUID NOT NULL REFERENCES platform_users (id) ON DELETE RESTRICT,
  role_key TEXT NOT NULL REFERENCES platform_roles (role_key) ON DELETE RESTRICT,
  assigned_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, role_key),
  CHECK (expires_at IS NULL OR expires_at > assigned_at)
);

CREATE INDEX platform_user_roles_role_idx ON platform_user_roles (role_key, user_id);

CREATE TABLE platform_invitations (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES platform_users (id) ON DELETE RESTRICT,
  token_hash TEXT NOT NULL UNIQUE,
  invited_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  expires_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sent', 'delivery_failed', 'accepted', 'expired', 'cancelled')),
  resend_count INTEGER NOT NULL DEFAULT 0 CHECK (resend_count >= 0),
  sent_at TIMESTAMPTZ,
  accepted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (expires_at > created_at)
);

CREATE UNIQUE INDEX platform_one_open_invitation_idx
  ON platform_invitations (user_id)
  WHERE status IN ('pending', 'sent', 'delivery_failed');

CREATE TABLE platform_access_approvals (
  id UUID PRIMARY KEY,
  requester_id BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  approver_id BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  target_user_id UUID NOT NULL REFERENCES platform_users (id) ON DELETE RESTRICT,
  requested_role TEXT NOT NULL REFERENCES platform_roles (role_key) ON DELETE RESTRICT,
  decision TEXT NOT NULL DEFAULT 'pending'
    CHECK (decision IN ('pending', 'approved', 'denied')),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 1000),
  decided_at TIMESTAMPTZ,
  request_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (approver_id IS NULL OR approver_id <> requester_id)
);

CREATE TABLE platform_user_audit_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  target_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  action TEXT NOT NULL,
  before_json JSONB,
  after_json JSONB,
  reason TEXT,
  request_id UUID NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX platform_user_audit_target_idx
  ON platform_user_audit_events (target_user_id, occurred_at DESC);
CREATE INDEX platform_users_status_created_idx
  ON platform_users (status, created_at DESC);

CREATE FUNCTION prevent_platform_user_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Platform user audit events are append-only';
END;
$$;

CREATE TRIGGER platform_user_audit_events_append_only
BEFORE UPDATE OR DELETE ON platform_user_audit_events
FOR EACH ROW EXECUTE FUNCTION prevent_platform_user_audit_mutation();
