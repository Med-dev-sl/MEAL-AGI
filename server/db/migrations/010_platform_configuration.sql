-- Platform configuration, feature rollout, and propagation.
-- Configuration values are catalogue-driven and validated server-side.
-- Secrets are stored as references only; secret values never enter this schema.

INSERT INTO platform_roles (role_key, name, description, privilege_level, assignable)
VALUES
  ('configuration_administrator', 'Configuration Administrator',
   'Draft and validate platform defaults and controlled feature rollouts.',
   70, TRUE),
  ('security_approver', 'Security Approver',
   'Review and approve high-risk platform configuration changes.',
   80, TRUE)
ON CONFLICT (role_key) DO NOTHING;

INSERT INTO platform_permissions (permission_key, description)
VALUES
  ('platform.config.read', 'Read the platform configuration catalogue and effective values.'),
  ('platform.config.draft', 'Create and validate configuration change requests.'),
  ('platform.config.activate', 'Activate or schedule validated configuration changes.'),
  ('platform.config.rollback', 'Roll configuration back to a prior version.'),
  ('platform.config.approve', 'Approve high-risk configuration changes.'),
  ('platform.features.manage', 'Manage feature rollout targeting and kill switches.'),
  ('platform.config.audit.read', 'Read platform configuration change history.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO platform_role_permissions (role_key, permission_key)
VALUES
  ('platform_superadmin', 'platform.config.read'),
  ('platform_superadmin', 'platform.config.draft'),
  ('platform_superadmin', 'platform.config.activate'),
  ('platform_superadmin', 'platform.config.rollback'),
  ('platform_superadmin', 'platform.config.approve'),
  ('platform_superadmin', 'platform.features.manage'),
  ('platform_superadmin', 'platform.config.audit.read'),
  ('configuration_administrator', 'platform.config.read'),
  ('configuration_administrator', 'platform.config.draft'),
  ('configuration_administrator', 'platform.config.audit.read'),
  ('configuration_administrator', 'platform.features.manage'),
  ('security_approver', 'platform.config.read'),
  ('security_approver', 'platform.config.approve'),
  ('security_approver', 'platform.config.audit.read'),
  ('security_auditor', 'platform.config.read'),
  ('security_auditor', 'platform.config.audit.read'),
  ('platform_read_only', 'platform.config.read')
ON CONFLICT DO NOTHING;

CREATE TABLE config_definitions (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  owner_module TEXT NOT NULL,
  group_key TEXT NOT NULL
    CHECK (group_key IN ('product_defaults', 'technical_caps', 'delegated', 'secrets')),
  type TEXT NOT NULL
    CHECK (type IN ('boolean', 'integer', 'decimal', 'string', 'enum', 'json', 'secret_reference')),
  scope TEXT NOT NULL
    CHECK (scope IN ('platform-global', 'environment', 'organization-default')),
  default_json JSONB NOT NULL,
  validation_schema JSONB NOT NULL DEFAULT '{}'::JSONB,
  sensitivity TEXT NOT NULL DEFAULT 'internal'
    CHECK (sensitivity IN ('public', 'internal', 'sensitive', 'secret_reference')),
  risk_level TEXT NOT NULL DEFAULT 'low'
    CHECK (risk_level IN ('low', 'medium', 'high', 'critical')),
  editable BOOLEAN NOT NULL DEFAULT TRUE,
  editable_in_production BOOLEAN NOT NULL DEFAULT TRUE,
  delegate_route TEXT,
  precedence SMALLINT NOT NULL DEFAULT 4 CHECK (precedence BETWEEN 1 AND 5),
  display_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (editable OR delegate_route IS NOT NULL)
);

CREATE TABLE feature_flags (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  owner_module TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'paused', 'archived')),
  protected BOOLEAN NOT NULL DEFAULT FALSE,
  kill_switch_active BOOLEAN NOT NULL DEFAULT FALSE,
  kill_switch_reason TEXT,
  kill_switch_updated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (NOT protected OR NOT kill_switch_active)
);

CREATE TABLE config_change_requests (
  id UUID PRIMARY KEY,
  kind TEXT NOT NULL
    CHECK (kind IN ('setting', 'feature_rollout', 'kill_switch')),
  definition_key TEXT REFERENCES config_definitions (key) ON DELETE RESTRICT,
  feature_key TEXT REFERENCES feature_flags (key) ON DELETE RESTRICT,
  environment TEXT NOT NULL
    CHECK (environment IN ('development', 'staging', 'production')),
  proposed_value JSONB NOT NULL,
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 1000),
  impact_summary JSONB NOT NULL DEFAULT '{}'::JSONB,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'validated', 'pending_approval', 'scheduled',
      'active', 'rejected', 'rolled_back', 'expired')),
  risk_level TEXT NOT NULL DEFAULT 'low'
    CHECK (risk_level IN ('low', 'medium', 'high', 'critical')),
  requires_approval BOOLEAN NOT NULL DEFAULT FALSE,
  requester_platform_user_id UUID NOT NULL
    REFERENCES platform_users (id) ON DELETE RESTRICT,
  scheduled_at TIMESTAMPTZ,
  rollback_version_id UUID,
  resulting_version_id UUID,
  rejection_reason TEXT,
  validated_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  activated_at TIMESTAMPTZ,
  rejected_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (kind = 'setting' AND definition_key IS NOT NULL AND feature_key IS NULL)
    OR
    (kind IN ('feature_rollout', 'kill_switch')
      AND feature_key IS NOT NULL AND definition_key IS NULL)
  ),
  CHECK (scheduled_at IS NULL OR activated_at IS NULL OR scheduled_at <= activated_at),
  CHECK (status NOT IN ('rejected') OR rejected_at IS NOT NULL)
);

CREATE TABLE config_versions (
  id UUID PRIMARY KEY,
  definition_key TEXT NOT NULL REFERENCES config_definitions (key) ON DELETE RESTRICT,
  environment TEXT NOT NULL
    CHECK (environment IN ('development', 'staging', 'production')),
  value_json JSONB NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('scheduled', 'active', 'rolled_back', 'expired')),
  effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  effective_to TIMESTAMPTZ,
  change_request_id UUID REFERENCES config_change_requests (id) ON DELETE RESTRICT,
  created_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (definition_key, environment, version),
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);

ALTER TABLE config_change_requests
  ADD CONSTRAINT config_change_rollback_version_fk
    FOREIGN KEY (rollback_version_id) REFERENCES config_versions (id) ON DELETE RESTRICT,
  ADD CONSTRAINT config_change_resulting_version_fk
    FOREIGN KEY (resulting_version_id) REFERENCES config_versions (id) ON DELETE RESTRICT;

CREATE TABLE config_approvals (
  id UUID PRIMARY KEY,
  change_request_id UUID NOT NULL
    REFERENCES config_change_requests (id) ON DELETE RESTRICT,
  approver_platform_user_id UUID NOT NULL
    REFERENCES platform_users (id) ON DELETE RESTRICT,
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
  reason TEXT,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (change_request_id, approver_platform_user_id)
);

CREATE TABLE feature_rollouts (
  id UUID PRIMARY KEY,
  flag_key TEXT NOT NULL REFERENCES feature_flags (key) ON DELETE RESTRICT,
  environment TEXT NOT NULL
    CHECK (environment IN ('development', 'staging', 'production')),
  cohort TEXT,
  organization_allowlist UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  percentage SMALLINT NOT NULL DEFAULT 0 CHECK (percentage BETWEEN 0 AND 100),
  starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('scheduled', 'active', 'expired', 'cancelled')),
  change_request_id UUID REFERENCES config_change_requests (id) ON DELETE RESTRICT,
  created_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  approved_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (expires_at IS NULL OR expires_at > starts_at),
  CHECK (cohort IS NULL OR char_length(cohort) <= 120)
);

CREATE TABLE config_audit_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  action TEXT NOT NULL,
  definition_key TEXT,
  feature_key TEXT,
  environment TEXT,
  before_json JSONB,
  after_json JSONB,
  reason TEXT,
  request_id UUID NOT NULL,
  change_request_id UUID,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE config_step_up_challenges (
  id UUID PRIMARY KEY,
  platform_user_id UUID NOT NULL REFERENCES platform_users (id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE config_idempotency_keys (
  actor_platform_user_id UUID NOT NULL REFERENCES platform_users (id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json JSONB,
  response_status INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (actor_platform_user_id, action, idempotency_key)
);

CREATE UNIQUE INDEX one_active_config_version_idx
  ON config_versions (definition_key, environment)
  WHERE status = 'active';
CREATE INDEX config_versions_key_env_idx
  ON config_versions (definition_key, environment, version DESC);
CREATE INDEX config_change_requests_status_idx
  ON config_change_requests (status, scheduled_at);
CREATE INDEX config_change_requests_key_idx
  ON config_change_requests (definition_key, created_at DESC);
CREATE INDEX config_change_requests_feature_idx
  ON config_change_requests (feature_key, created_at DESC);
CREATE INDEX config_audit_events_time_idx
  ON config_audit_events (occurred_at DESC);
CREATE INDEX config_audit_events_key_idx
  ON config_audit_events (definition_key, occurred_at DESC);
CREATE UNIQUE INDEX one_approved_config_approval_idx
  ON config_approvals (change_request_id)
  WHERE decision = 'approved';
CREATE UNIQUE INDEX one_live_feature_rollout_idx
  ON feature_rollouts (flag_key, environment)
  WHERE status IN ('scheduled', 'active');
CREATE INDEX feature_rollouts_expiry_idx
  ON feature_rollouts (status, expires_at);
CREATE INDEX config_step_up_open_idx
  ON config_step_up_challenges (platform_user_id, created_at DESC)
  WHERE consumed_at IS NULL;

CREATE FUNCTION prevent_config_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Configuration audit events are append-only';
END;
$$;

CREATE TRIGGER config_audit_events_append_only
BEFORE UPDATE OR DELETE ON config_audit_events
FOR EACH ROW EXECUTE FUNCTION prevent_config_audit_mutation();

CREATE FUNCTION prevent_config_self_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  requester UUID;
BEGIN
  SELECT requester_platform_user_id INTO requester
  FROM config_change_requests
  WHERE id = NEW.change_request_id;

  IF requester IS NULL THEN
    RAISE EXCEPTION 'Configuration change request was not found';
  END IF;

  IF requester = NEW.approver_platform_user_id THEN
    RAISE EXCEPTION 'A requester cannot approve their own configuration change';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER config_approvals_separate_approver
BEFORE INSERT OR UPDATE ON config_approvals
FOR EACH ROW EXECUTE FUNCTION prevent_config_self_approval();

INSERT INTO config_definitions
  (key, name, description, owner_module, group_key, type, scope,
   default_json, validation_schema, sensitivity, risk_level, editable,
   editable_in_production, delegate_route, precedence, display_order)
VALUES
  ('product.name', 'Platform product name',
   'Display name applied to newly created workspaces and approved global surfaces.',
   'Product experience', 'product_defaults', 'string', 'platform-global',
   '"MEAL AGI"'::JSONB, '{"minLength":2,"maxLength":80}'::JSONB,
   'internal', 'low', TRUE, TRUE, NULL, 4, 10),
  ('product.default_language', 'Default language',
   'Default interface language for newly created workspaces.',
   'Product experience', 'product_defaults', 'enum', 'platform-global',
   '"en"'::JSONB,
   '{"enum":["en","fr","es","ar","pt","sw"]}'::JSONB,
   'public', 'low', TRUE, TRUE, NULL, 4, 20),
  ('product.enabled_languages', 'Enabled interface languages',
   'Languages platform staff may enable for workspaces.',
   'Product experience', 'product_defaults', 'json', 'platform-global',
   '["en"]'::JSONB,
   '{"type":"array","items":{"type":"string","enum":["en","fr","es","ar","pt","sw"]},"minItems":1,"maxItems":12,"uniqueItems":true}'::JSONB,
   'public', 'low', TRUE, TRUE, NULL, 4, 30),
  ('product.default_timezone', 'Default workspace time zone',
   'Time zone assigned to newly created workspaces when no organization preference exists.',
   'Product experience', 'product_defaults', 'string', 'platform-global',
   '"UTC"'::JSONB,
   '{"minLength":1,"maxLength":64,"pattern":"^[A-Za-z][A-Za-z0-9_+/-]{2,63}$"}'::JSONB,
   'public', 'low', TRUE, TRUE, NULL, 4, 40),
  ('product.support_contact_email', 'Customer support contact email',
   'Support contact shown in approved global surfaces.',
   'Product experience', 'product_defaults', 'string', 'platform-global',
   '"support@meal-agi.example"'::JSONB,
   '{"minLength":3,"maxLength":254,"pattern":"^[^@ ]+@[^@ ]+[.][^@ ]+$"}'::JSONB,
   'public', 'low', TRUE, TRUE, NULL, 4, 50),
  ('product.onboarding_help_url', 'Onboarding help URL',
   'Approved help link used by the default onboarding checklist.',
   'Product experience', 'product_defaults', 'string', 'platform-global',
   '"https://example.org/onboarding"'::JSONB,
   '{"minLength":9,"maxLength":500,"pattern":"^https://[^ ]+$"}'::JSONB,
   'public', 'low', TRUE, TRUE, NULL, 4, 60),
  ('limits.max_upload_mb', 'Maximum upload size (MB)',
   'Hard platform ceiling for a single uploaded file. Plans may set lower limits only.',
   'Platform safety', 'technical_caps', 'integer', 'platform-global',
   '50'::JSONB, '{"minimum":1,"maximum":500}'::JSONB,
   'internal', 'medium', TRUE, TRUE, NULL, 2, 10),
  ('limits.max_import_rows', 'Maximum import row count',
   'Hard platform ceiling for a single import. Plans may set lower limits only.',
   'Platform safety', 'technical_caps', 'integer', 'platform-global',
   '50000'::JSONB, '{"minimum":100,"maximum":1000000}'::JSONB,
   'internal', 'medium', TRUE, TRUE, NULL, 2, 20),
  ('limits.max_request_timeout_seconds', 'Maximum request timeout (seconds)',
   'Hard platform ceiling for synchronous request and job timeouts.',
   'Platform safety', 'technical_caps', 'integer', 'platform-global',
   '60'::JSONB, '{"minimum":5,"maximum":300}'::JSONB,
   'internal', 'medium', TRUE, TRUE, NULL, 2, 30),
  ('limits.allowed_import_file_types', 'Allowed import file types',
   'Approved import formats. Empty lists are rejected.',
   'Platform safety', 'technical_caps', 'json', 'platform-global',
   '["csv","xlsx"]'::JSONB,
   '{"type":"array","items":{"type":"string","enum":["csv","xlsx","json","ods"]},"minItems":1,"maxItems":4,"uniqueItems":true}'::JSONB,
   'internal', 'medium', TRUE, TRUE, NULL, 2, 40),
  ('notifications.email_provider_secret', 'Email provider credential reference',
   'Reference to the externally managed email provider credential. Only the secret identifier is stored.',
   'Integrations administration', 'secrets', 'secret_reference', 'platform-global',
   '{"secretId":"env:RESEND_API_KEY","provider":"environment"}'::JSONB,
   '{"required":["secretId","provider"],"providers":["environment","vault","aws_secrets_manager","azure_key_vault","gcp_secret_manager"]}'::JSONB,
   'secret_reference', 'high', TRUE, TRUE, NULL, 1, 10),
  ('delegated.invitation_expiry_hours', 'Invitation expiry',
   'Owned by Platform User Management. Shown here for visibility only.',
   'Platform User Management', 'delegated', 'integer', 'platform-global',
   '72'::JSONB, '{"minimum":24,"maximum":168}'::JSONB,
   'internal', 'low', FALSE, FALSE, '#users', 1, 10),
  ('delegated.audit_retention_days', 'Audit retention',
   'Owned by Security and Audit. Shown here for visibility only.',
   'Security and Audit', 'delegated', 'integer', 'platform-global',
   '365'::JSONB, '{"minimum":30,"maximum":3650}'::JSONB,
   'sensitive', 'low', FALSE, FALSE, '#security', 1, 20),
  ('delegated.support_access_duration_minutes', 'Support access duration',
   'Owned by Support Access. Shown here for visibility only.',
   'Support Access', 'delegated', 'integer', 'platform-global',
   '30'::JSONB, '{"minimum":5,"maximum":120}'::JSONB,
   'internal', 'low', FALSE, FALSE, '#support', 1, 30),
  ('delegated.health_alert_thresholds', 'Health alert thresholds',
   'Owned by System Health. Shown here for visibility only.',
   'System Health', 'delegated', 'json', 'platform-global',
   '{}'::JSONB, '{"type":"object"}'::JSONB,
   'internal', 'low', FALSE, FALSE, '#health', 2, 40),
  ('delegated.plan_overage_policy', 'Plan overage policy',
   'Owned by Plans and Usage. Shown here for visibility only.',
   'Plans and Usage', 'delegated', 'string', 'platform-global',
   '"plan_defined"'::JSONB, '{"minLength":1,"maxLength":120}'::JSONB,
   'internal', 'low', FALSE, FALSE, '#plans', 3, 50)
ON CONFLICT (key) DO NOTHING;

INSERT INTO feature_flags
  (key, name, description, owner_module, status, protected)
VALUES
  ('mobile_offline_sync', 'Mobile offline sync',
   'Allow mobile clients to queue field data while offline and sync later.',
   'Mobile', 'active', FALSE),
  ('ai_assistant', 'AI assistant',
   'Expose AI-assisted drafting and analysis where the organization plan permits it.',
   'AI and integrations', 'paused', FALSE),
  ('advanced_exports', 'Advanced exports',
   'Enable scheduled and multi-format exports for eligible organizations.',
   'Reporting', 'active', FALSE),
  ('multi_language_interface', 'Multi-language interface',
   'Expose additional interface languages to selected organizations.',
   'Product experience', 'active', FALSE),
  ('authentication_email_code', 'Email-code authentication',
   'Required sign-in safeguard. This flag cannot be disabled by a kill switch.',
   'Security and Audit', 'active', TRUE),
  ('tenant_isolation', 'Tenant isolation',
   'Required tenant boundary enforcement. This flag cannot be disabled by a kill switch.',
   'Security and Audit', 'active', TRUE),
  ('audit_logging', 'Audit logging',
   'Required audit capture. This flag cannot be disabled by a kill switch.',
   'Security and Audit', 'active', TRUE),
  ('data_export_deletion_controls', 'Data export and deletion controls',
   'Required data rights controls. This flag cannot be disabled by a kill switch.',
   'Security and Audit', 'active', TRUE)
ON CONFLICT (key) DO NOTHING;

INSERT INTO feature_rollouts
  (id, flag_key, environment, cohort, organization_allowlist, percentage,
   starts_at, expires_at, status)
VALUES
  ('5e7f8c1a-2c1f-4b1c-8e2a-7a4f2d6b9c11', 'multi_language_interface',
   'staging', 'internal-pilot', ARRAY[]::UUID[], 25,
   NOW(), NOW() + INTERVAL '30 days', 'active'),
  ('b6d1f0c4-9a53-4c7e-a1f6-2f0f7f8b3a22', 'mobile_offline_sync',
   'development', NULL, ARRAY[]::UUID[], 100,
   NOW(), NULL, 'active')
ON CONFLICT DO NOTHING;
