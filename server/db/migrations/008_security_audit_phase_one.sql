CREATE TABLE platform_security_events (
  id UUID PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'medium'
    CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  outcome TEXT NOT NULL
    CHECK (outcome IN ('success', 'denied', 'failed', 'pending')),
  actor_user_id BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  actor_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  target_type TEXT,
  target_id TEXT,
  organization_id UUID REFERENCES organizations (id) ON DELETE RESTRICT,
  reason_code TEXT,
  request_id UUID NOT NULL,
  source_ip TEXT,
  client TEXT,
  changes JSONB NOT NULL DEFAULT '{}'::JSONB,
  related_event_ids UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  schema_version SMALLINT NOT NULL DEFAULT 1 CHECK (schema_version = 1),
  CHECK (num_nonnulls(actor_user_id, actor_platform_user_id) <= 1)
);

CREATE INDEX platform_security_events_time_idx
  ON platform_security_events (occurred_at DESC);
CREATE INDEX platform_security_events_type_outcome_idx
  ON platform_security_events (event_type, outcome, occurred_at DESC);
CREATE INDEX platform_security_events_actor_idx
  ON platform_security_events (actor_platform_user_id, occurred_at DESC);
CREATE INDEX platform_security_events_org_idx
  ON platform_security_events (organization_id, occurred_at DESC);

INSERT INTO platform_permissions (permission_key, description)
VALUES
  ('platform.security.read', 'Read platform security events and security overview.'),
  ('platform.audit.export', 'Create time-bounded platform audit exports.'),
  ('platform.security.rules.manage', 'Manage platform security alert rules.'),
  ('platform.security.investigations.manage', 'Create and update security investigations.'),
  ('platform.audit.retention.manage', 'Manage platform audit retention settings.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO platform_role_permissions (role_key, permission_key)
VALUES
  ('platform_superadmin', 'platform.security.read'),
  ('platform_superadmin', 'platform.audit.export'),
  ('security_auditor', 'platform.security.read'),
  ('security_auditor', 'platform.audit.export')
ON CONFLICT DO NOTHING;

CREATE FUNCTION prevent_platform_security_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Platform security events are append-only';
END;
$$;

CREATE TRIGGER platform_security_events_append_only
BEFORE UPDATE OR DELETE ON platform_security_events
FOR EACH ROW EXECUTE FUNCTION prevent_platform_security_event_mutation();
