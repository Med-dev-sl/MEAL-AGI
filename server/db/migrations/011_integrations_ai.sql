-- Integrations and AI governance.
-- Credentials are stored as managed secret references only. Secret values never
-- enter this schema, the API response, or the audit log.

INSERT INTO platform_roles (role_key, name, description, privilege_level, assignable)
VALUES
  ('integration_administrator', 'Integration Administrator',
   'Configure approved provider connections, validate configuration, and rotate secret references.',
   70, TRUE),
  ('ai_administrator', 'AI Administrator',
   'Approve AI providers and models, manage AI policies and prompt versions, and disable AI features.',
   70, TRUE)
ON CONFLICT (role_key) DO NOTHING;

INSERT INTO platform_permissions (permission_key, description)
VALUES
  ('platform.integrations.read', 'Read integrations, connection status, and non-secret configuration.'),
  ('platform.integrations.manage', 'Create, configure, activate, rotate, and disable approved integrations.'),
  ('platform.integrations.test', 'Run a safe connection test without customer content.'),
  ('platform.integrations.approve', 'Approve high-risk integration changes.'),
  ('platform.ai.settings.read', 'Read AI provider, model, policy, prompt, and usage metadata.'),
  ('platform.ai.settings.manage', 'Manage AI providers, models, policies, and organization eligibility.'),
  ('platform.ai.approve', 'Approve high-risk AI provider, model, and policy changes.'),
  ('platform.ai.disable', 'Globally disable AI feature requests while leaving manual review available.'),
  ('platform.ai.prompts.manage', 'Draft and version AI prompt templates and output schemas.'),
  ('platform.ai.audit.read', 'Read integration and AI change history.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO platform_role_permissions (role_key, permission_key)
VALUES
  ('platform_superadmin', 'platform.integrations.read'),
  ('platform_superadmin', 'platform.integrations.manage'),
  ('platform_superadmin', 'platform.integrations.test'),
  ('platform_superadmin', 'platform.integrations.approve'),
  ('platform_superadmin', 'platform.ai.settings.read'),
  ('platform_superadmin', 'platform.ai.settings.manage'),
  ('platform_superadmin', 'platform.ai.approve'),
  ('platform_superadmin', 'platform.ai.disable'),
  ('platform_superadmin', 'platform.ai.prompts.manage'),
  ('platform_superadmin', 'platform.ai.audit.read'),
  ('integration_administrator', 'platform.integrations.read'),
  ('integration_administrator', 'platform.integrations.manage'),
  ('integration_administrator', 'platform.integrations.test'),
  ('integration_administrator', 'platform.ai.settings.read'),
  ('integration_administrator', 'platform.ai.audit.read'),
  ('ai_administrator', 'platform.integrations.read'),
  ('ai_administrator', 'platform.integrations.test'),
  ('ai_administrator', 'platform.ai.settings.read'),
  ('ai_administrator', 'platform.ai.settings.manage'),
  ('ai_administrator', 'platform.ai.disable'),
  ('ai_administrator', 'platform.ai.prompts.manage'),
  ('ai_administrator', 'platform.ai.audit.read'),
  ('security_approver', 'platform.integrations.read'),
  ('security_approver', 'platform.integrations.approve'),
  ('security_approver', 'platform.ai.settings.read'),
  ('security_approver', 'platform.ai.approve'),
  ('security_approver', 'platform.ai.audit.read'),
  ('security_auditor', 'platform.integrations.read'),
  ('security_auditor', 'platform.ai.settings.read'),
  ('security_auditor', 'platform.ai.audit.read'),
  ('platform_read_only', 'platform.integrations.read'),
  ('platform_read_only', 'platform.ai.settings.read')
ON CONFLICT DO NOTHING;

CREATE TABLE integration_providers (
  id UUID PRIMARY KEY,
  provider_key TEXT NOT NULL UNIQUE CHECK (provider_key ~ '^[a-z0-9_.-]{2,80}$'),
  name TEXT NOT NULL,
  service_type TEXT NOT NULL
    CHECK (service_type IN (
      'ai_inference', 'email', 'identity', 'object_storage', 'queue',
      'database', 'billing', 'survey_connector', 'ngo_data_connector'
    )),
  owner_module TEXT NOT NULL,
  description TEXT NOT NULL,
  manageable BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'approved'
    CHECK (status IN ('approved', 'draft', 'retired')),
  allowed_domains TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  allowed_scopes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  docs_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (manageable OR status = 'approved')
);

CREATE TABLE integration_connections (
  id UUID PRIMARY KEY,
  provider_id UUID NOT NULL REFERENCES integration_providers (id) ON DELETE RESTRICT,
  environment TEXT NOT NULL
    CHECK (environment IN ('development', 'staging', 'production')),
  display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 120),
  auth_method TEXT NOT NULL
    CHECK (auth_method IN ('api_key', 'oauth2_client', 'oidc', 'smtp', 'aws_iam', 'none')),
  endpoint_url TEXT,
  region TEXT,
  config_json JSONB NOT NULL DEFAULT '{}'::JSONB,
  secret_ref JSONB,
  scopes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  status TEXT NOT NULL DEFAULT 'not_configured'
    CHECK (status IN ('not_configured', 'draft', 'active', 'degraded', 'disabled', 'rotation_required')),
  last_tested_at TIMESTAMPTZ,
  last_test_result TEXT
    CHECK (last_test_result IS NULL OR last_test_result IN ('passed', 'failed', 'not_configured', 'unverified')),
  last_test_code TEXT,
  next_review_at DATE,
  activated_at TIMESTAMPTZ,
  disabled_at TIMESTAMPTZ,
  created_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  approved_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider_id, environment),
  CHECK (secret_ref IS NULL OR jsonb_typeof(secret_ref) = 'object')
);

CREATE INDEX integration_connections_provider_idx
  ON integration_connections (provider_id, environment);
CREATE INDEX integration_connections_status_idx
  ON integration_connections (status, environment);

CREATE TABLE integration_change_requests (
  id UUID PRIMARY KEY,
  resource_type TEXT NOT NULL
    CHECK (resource_type IN ('connection', 'ai_model', 'ai_policy')),
  resource_id UUID NOT NULL,
  action TEXT NOT NULL
    CHECK (action IN (
      'activate_connection', 'register_ai_model', 'activate_ai_policy'
    )),
  environment TEXT
    CHECK (environment IS NULL OR environment IN ('development', 'staging', 'production')),
  proposed_json JSONB NOT NULL,
  before_json JSONB,
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 1000),
  impact_summary JSONB NOT NULL DEFAULT '{}'::JSONB,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_approval', 'validated', 'active', 'rejected')),
  risk_level TEXT NOT NULL DEFAULT 'low'
    CHECK (risk_level IN ('low', 'medium', 'high', 'critical')),
  requires_approval BOOLEAN NOT NULL DEFAULT FALSE,
  requester_platform_user_id UUID NOT NULL
    REFERENCES platform_users (id) ON DELETE RESTRICT,
  approved_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  decided_at TIMESTAMPTZ,
  decision_reason TEXT,
  activated_at TIMESTAMPTZ,
  rejected_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (status <> 'rejected' OR rejected_at IS NOT NULL)
);

CREATE INDEX integration_change_requests_resource_idx
  ON integration_change_requests (resource_type, resource_id, created_at DESC);
CREATE INDEX integration_change_requests_status_idx
  ON integration_change_requests (status, created_at DESC);
CREATE UNIQUE INDEX integration_one_open_change_idx
  ON integration_change_requests (resource_type, resource_id)
  WHERE status IN ('pending_approval', 'validated');

CREATE TABLE integration_change_approvals (
  id UUID PRIMARY KEY,
  change_request_id UUID NOT NULL
    REFERENCES integration_change_requests (id) ON DELETE RESTRICT,
  approver_platform_user_id UUID NOT NULL
    REFERENCES platform_users (id) ON DELETE RESTRICT,
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
  reason TEXT,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (change_request_id, approver_platform_user_id)
);

CREATE UNIQUE INDEX integration_one_approved_approval_idx
  ON integration_change_approvals (change_request_id)
  WHERE decision = 'approved';

CREATE TABLE integration_scopes (
  connection_id UUID NOT NULL REFERENCES integration_connections (id) ON DELETE RESTRICT,
  scope_key TEXT NOT NULL CHECK (char_length(scope_key) BETWEEN 1 AND 120),
  approved_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ,
  PRIMARY KEY (connection_id, scope_key)
);

CREATE TABLE ai_provider_models (
  id UUID PRIMARY KEY,
  provider_id UUID NOT NULL REFERENCES integration_providers (id) ON DELETE RESTRICT,
  environment TEXT NOT NULL
    CHECK (environment IN ('development', 'staging', 'production')),
  model_key TEXT NOT NULL CHECK (model_key ~ '^[A-Za-z0-9_.:/-]{2,120}$'),
  display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 120),
  region TEXT NOT NULL CHECK (char_length(region) BETWEEN 2 AND 80),
  task_types TEXT[] NOT NULL,
  data_classes TEXT[] NOT NULL,
  context_limit INTEGER NOT NULL CHECK (context_limit BETWEEN 1000 AND 2000000),
  output_limit INTEGER NOT NULL CHECK (output_limit BETWEEN 100 AND 200000),
  retention_profile TEXT NOT NULL
    CHECK (retention_profile IN ('no_training_no_retention', 'no_training_30d', 'provider_defined')),
  training_terms TEXT NOT NULL
    CHECK (training_terms IN ('no_training', 'opt_in_training', 'provider_defined')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_approval', 'approved', 'retired', 'rejected')),
  review_date DATE,
  approved_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  activated_at TIMESTAMPTZ,
  created_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider_id, environment, model_key, region)
);

CREATE INDEX ai_provider_models_status_idx
  ON ai_provider_models (environment, status);

CREATE TABLE ai_policy_versions (
  id UUID PRIMARY KEY,
  version INTEGER NOT NULL UNIQUE CHECK (version > 0),
  policy_json JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_approval', 'active', 'retired', 'rejected')),
  requires_approval BOOLEAN NOT NULL DEFAULT TRUE,
  approved_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  effective_from TIMESTAMPTZ,
  created_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX one_active_ai_policy_idx
  ON ai_policy_versions (status)
  WHERE status = 'active';

CREATE TABLE ai_platform_settings (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  ai_platform_disabled BOOLEAN NOT NULL DEFAULT FALSE,
  ai_disabled_reason TEXT,
  ai_disabled_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  ai_disabled_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (NOT ai_platform_disabled OR ai_disabled_at IS NOT NULL)
);

CREATE TABLE ai_org_settings (
  organization_id UUID PRIMARY KEY REFERENCES organizations (id) ON DELETE RESTRICT,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  provider_model_id UUID REFERENCES ai_provider_models (id) ON DELETE RESTRICT,
  consent_policy_version INTEGER,
  enabled_by_user_id BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  enabled_at TIMESTAMPTZ,
  disabled_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (NOT enabled OR (consent_policy_version IS NOT NULL AND enabled_at IS NOT NULL))
);

CREATE INDEX ai_org_settings_enabled_idx
  ON ai_org_settings (enabled, updated_at DESC);

CREATE TABLE ai_prompt_templates (
  id UUID PRIMARY KEY,
  task_type TEXT NOT NULL CHECK (task_type ~ '^[a-z0-9_]{2,80}$'),
  version INTEGER NOT NULL CHECK (version > 0),
  template_ref TEXT NOT NULL CHECK (template_ref ~ '^[A-Za-z0-9_./:-]{3,200}$'),
  output_schema JSONB NOT NULL DEFAULT '{}'::JSONB,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'pending_approval', 'active', 'retired', 'rejected')),
  approved_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  created_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (task_type, version)
);

CREATE UNIQUE INDEX one_active_prompt_version_idx
  ON ai_prompt_templates (task_type)
  WHERE status = 'active';

CREATE TABLE ai_usage_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  user_id BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  provider_model_id UUID NOT NULL REFERENCES ai_provider_models (id) ON DELETE RESTRICT,
  task_type TEXT NOT NULL CHECK (char_length(task_type) BETWEEN 2 AND 80),
  prompt_version INTEGER,
  source_refs JSONB NOT NULL DEFAULT '[]'::JSONB,
  usage_count NUMERIC(20, 4) NOT NULL DEFAULT 0 CHECK (usage_count >= 0),
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'blocked', 'failed')),
  request_id UUID NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ai_usage_events_org_time_idx
  ON ai_usage_events (organization_id, occurred_at DESC);
CREATE INDEX ai_usage_events_model_time_idx
  ON ai_usage_events (provider_model_id, occurred_at DESC);

CREATE TABLE integration_test_events (
  id UUID PRIMARY KEY,
  connection_id UUID NOT NULL REFERENCES integration_connections (id) ON DELETE RESTRICT,
  actor_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  result TEXT NOT NULL CHECK (result IN ('passed', 'failed', 'not_configured', 'unverified')),
  safe_error_code TEXT,
  request_id UUID NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX integration_test_events_connection_idx
  ON integration_test_events (connection_id, occurred_at DESC);

CREATE TABLE integration_ai_audit_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  environment TEXT,
  organization_id UUID REFERENCES organizations (id) ON DELETE RESTRICT,
  before_json JSONB,
  after_json JSONB,
  reason TEXT,
  request_id UUID NOT NULL,
  change_request_id UUID,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX integration_ai_audit_time_idx
  ON integration_ai_audit_events (occurred_at DESC);
CREATE INDEX integration_ai_audit_resource_idx
  ON integration_ai_audit_events (resource_type, resource_id, occurred_at DESC);

CREATE TABLE integration_idempotency_keys (
  actor_platform_user_id UUID NOT NULL REFERENCES platform_users (id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json JSONB,
  response_status INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (actor_platform_user_id, action, idempotency_key)
);

CREATE TABLE platform_step_up_challenges (
  id UUID PRIMARY KEY,
  platform_user_id UUID NOT NULL REFERENCES platform_users (id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('integrations')),
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX platform_step_up_open_idx
  ON platform_step_up_challenges (platform_user_id, scope, created_at DESC)
  WHERE consumed_at IS NULL;

CREATE FUNCTION prevent_integration_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Integration and AI audit events are append-only';
END;
$$;

CREATE TRIGGER integration_ai_audit_append_only
BEFORE UPDATE OR DELETE ON integration_ai_audit_events
FOR EACH ROW EXECUTE FUNCTION prevent_integration_audit_mutation();

CREATE FUNCTION prevent_integration_self_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  requester UUID;
BEGIN
  SELECT requester_platform_user_id INTO requester
  FROM integration_change_requests
  WHERE id = NEW.change_request_id;

  IF requester IS NULL THEN
    RAISE EXCEPTION 'Integration change request was not found';
  END IF;

  IF requester = NEW.approver_platform_user_id THEN
    RAISE EXCEPTION 'A requester cannot approve their own integration change';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER integration_approvals_separate_approver
BEFORE INSERT OR UPDATE ON integration_change_approvals
FOR EACH ROW EXECUTE FUNCTION prevent_integration_self_approval();

INSERT INTO integration_providers
  (id, provider_key, name, service_type, owner_module, description,
   manageable, status, allowed_domains, allowed_scopes)
VALUES
  ('2f0d6f8e-4f1a-4c2b-9a51-1c0f5b7d3e10', 'openai', 'OpenAI',
   'ai_inference', 'AI and integrations',
   'Approved AI inference provider for review summaries and draft findings.',
   TRUE, 'approved', ARRAY['api.openai.com']::TEXT[],
   ARRAY['ai.inference', 'ai.models.read']::TEXT[]),
  ('6c7b0e2a-9d43-4b8e-bf61-8a2d4e6f1c20', 'resend', 'Resend',
   'email', 'Email delivery',
   'Transactional email provider for verification and operational notifications.',
   TRUE, 'approved', ARRAY['api.resend.com']::TEXT[],
   ARRAY['email.send', 'email.verify']::TEXT[]),
  ('a1c3e5f7-2b4d-4e6f-8a90-0b1c2d3e4f30', 'oidc', 'OIDC identity provider',
   'identity', 'Platform User Management',
   'Identity connection status is displayed here. Identity configuration is owned by Platform User Management.',
   FALSE, 'approved', ARRAY['login.microsoftonline.com', 'accounts.google.com']::TEXT[],
   ARRAY['openid', 'email', 'profile']::TEXT[]),
  ('b2d4f6a8-3c5e-4f70-9b01-1c2d3e4f5a40', 's3', 'Object storage',
   'object_storage', 'Deployment and operations',
   'Storage availability is monitored by System Health; infrastructure configuration remains with operations.',
   FALSE, 'approved', ARRAY['s3.amazonaws.com']::TEXT[],
   ARRAY['storage.read', 'storage.write']::TEXT[]),
  ('c3e5a7b9-4d6f-4081-8c12-2d3e4f5a6b50', 'redis', 'Queue and cache',
   'queue', 'Deployment and operations',
   'Queue health is monitored by System Health; production queue configuration remains with operations.',
   FALSE, 'approved', ARRAY[]::TEXT[],
   ARRAY[]::TEXT[]),
  ('d4f6b8c0-5e70-4192-9d23-3e4f5a6b7c60', 'postgres', 'Primary database',
   'database', 'Deployment and operations',
   'Database health is monitored by System Health; connection management remains with operations.',
   FALSE, 'approved', ARRAY[]::TEXT[],
   ARRAY[]::TEXT[])
ON CONFLICT (provider_key) DO NOTHING;

INSERT INTO integration_connections
  (id, provider_id, environment, display_name, auth_method, endpoint_url,
   region, config_json, secret_ref, scopes, status)
SELECT
  'e5a7c9d1-6f81-4a03-8e34-4f5a6b7c8d70'::UUID,
  p.id, 'production', 'OpenAI inference', 'api_key',
  'https://api.openai.com/v1', 'us', '{}'::JSONB, NULL,
  ARRAY['ai.inference', 'ai.models.read']::TEXT[], 'not_configured'
FROM integration_providers p WHERE p.provider_key = 'openai'
ON CONFLICT (provider_id, environment) DO NOTHING;

INSERT INTO integration_connections
  (id, provider_id, environment, display_name, auth_method, endpoint_url,
   region, config_json, secret_ref, scopes, status)
SELECT
  'f6b8d0e2-70a2-4b14-9f45-5a6b7c8d9e80'::UUID,
  p.id, 'production', 'Resend email', 'api_key',
  'https://api.resend.com', 'global', '{}'::JSONB, NULL,
  ARRAY['email.send', 'email.verify']::TEXT[], 'not_configured'
FROM integration_providers p WHERE p.provider_key = 'resend'
ON CONFLICT (provider_id, environment) DO NOTHING;

INSERT INTO ai_provider_models
  (id, provider_id, environment, model_key, display_name, region, task_types,
   data_classes, context_limit, output_limit, retention_profile, training_terms,
   status, review_date)
SELECT
  '0a1b2c3d-4e5f-4061-8a72-3c4d5e6f7a90'::UUID,
  p.id, 'production', 'gpt-4.1-mini', 'GPT-4.1 mini', 'us',
  ARRAY['review_summary', 'draft_finding']::TEXT[],
  ARRAY['project_metadata', 'approved_narrative', 'indicator_values']::TEXT[],
  128000, 4096, 'no_training_no_retention', 'no_training',
  'approved', CURRENT_DATE + 180
FROM integration_providers p WHERE p.provider_key = 'openai'
ON CONFLICT (provider_id, environment, model_key, region) DO NOTHING;

INSERT INTO ai_prompt_templates
  (id, task_type, version, template_ref, output_schema, status)
VALUES
  ('1a2b3c4d-5e6f-4071-8b83-4d5e6f7a8b01', 'review_summary', 1,
   'prompt://review-summary/v1',
   '{"type":"object","required":["summary","sources"],"properties":{"summary":{"type":"string"},"sources":{"type":"array"}}}'::JSONB,
   'active'),
  ('2b3c4d5e-6f70-4182-9c94-5e6f7a8b9c02', 'draft_finding', 1,
   'prompt://draft-finding/v1',
   '{"type":"object","required":["finding","sources","requiresReview"],"properties":{"finding":{"type":"string"},"sources":{"type":"array"},"requiresReview":{"type":"boolean"}}}'::JSONB,
   'active')
ON CONFLICT (task_type, version) DO NOTHING;

INSERT INTO ai_policy_versions
  (id, version, policy_json, status, requires_approval, effective_from)
VALUES
  ('3c4d5e6f-7a80-4293-8d05-6f7a8b9c0d03', 1,
   '{"allowedDataClasses":["project_metadata","approved_narrative","indicator_values"],"excludedDataClasses":["direct_identifiers","safeguarding","restricted_feedback","authentication_data"],"allowedTaskTypes":["review_summary","draft_finding"],"trainingAllowed":false,"requireHumanReview":true,"defaultOrgOptIn":false,"retentionProfile":"no_training_no_retention","usageRateLimitPerOrganization":200}'::JSONB,
   'active', TRUE, NOW())
ON CONFLICT (version) DO NOTHING;

INSERT INTO ai_platform_settings (id) VALUES (1)
ON CONFLICT (id) DO NOTHING;
