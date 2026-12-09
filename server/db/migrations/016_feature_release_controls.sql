-- Feature and release controls extend the existing feature flag source of truth.

INSERT INTO platform_roles (role_key, name, description, privilege_level, assignable)
VALUES
  ('release_manager', 'Release Manager',
   'Manage release metadata, feature rollouts, release notes, and compatibility notices.',
   70, TRUE),
  ('feature_owner', 'Feature Owner',
   'Draft feature definitions and review rollouts for owned capabilities.',
   60, TRUE)
ON CONFLICT (role_key) DO NOTHING;

INSERT INTO platform_permissions (permission_key, description)
VALUES
  ('platform.features.read', 'Read feature definitions and rollout state.'),
  ('platform.features.draft', 'Create feature definitions and draft feature rollouts.'),
  ('platform.features.activate', 'Activate or schedule approved feature rollouts.'),
  ('platform.features.pause', 'Pause optional feature rollouts.'),
  ('platform.features.rollback', 'Roll back feature rollouts to their prior state.'),
  ('platform.releases.manage', 'Create release metadata and manage compatibility notices.'),
  ('platform.releases.publish_notes', 'Publish audience-specific release notes.'),
  ('platform.releases.audit.read', 'Read feature and release change history.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO platform_role_permissions (role_key, permission_key)
VALUES
  ('platform_superadmin', 'platform.features.read'),
  ('platform_superadmin', 'platform.features.draft'),
  ('platform_superadmin', 'platform.features.activate'),
  ('platform_superadmin', 'platform.features.pause'),
  ('platform_superadmin', 'platform.features.rollback'),
  ('platform_superadmin', 'platform.releases.manage'),
  ('platform_superadmin', 'platform.releases.publish_notes'),
  ('platform_superadmin', 'platform.releases.audit.read'),
  ('release_manager', 'platform.features.read'),
  ('release_manager', 'platform.features.draft'),
  ('release_manager', 'platform.features.activate'),
  ('release_manager', 'platform.features.pause'),
  ('release_manager', 'platform.features.rollback'),
  ('release_manager', 'platform.releases.manage'),
  ('release_manager', 'platform.releases.publish_notes'),
  ('release_manager', 'platform.releases.audit.read'),
  ('release_manager', 'platform.features.manage'),
  ('feature_owner', 'platform.features.read'),
  ('feature_owner', 'platform.features.draft'),
  ('security_approver', 'platform.features.read'),
  ('security_approver', 'platform.releases.audit.read'),
  ('security_auditor', 'platform.features.read'),
  ('security_auditor', 'platform.releases.audit.read'),
  ('platform_read_only', 'platform.features.read'),
  ('platform_read_only', 'platform.releases.audit.read')
ON CONFLICT DO NOTHING;

ALTER TABLE feature_flags
  ADD COLUMN IF NOT EXISTS linked_reference TEXT,
  ADD COLUMN IF NOT EXISTS risk_level TEXT NOT NULL DEFAULT 'medium',
  ADD COLUMN IF NOT EXISTS supported_clients TEXT[] NOT NULL DEFAULT ARRAY['web']::TEXT[],
  ADD COLUMN IF NOT EXISTS required_entitlement TEXT,
  ADD COLUMN IF NOT EXISTS required_permission TEXT,
  ADD COLUMN IF NOT EXISTS default_states JSONB NOT NULL
    DEFAULT '{"development":false,"staging":false,"production":false}'::JSONB;

UPDATE feature_flags
SET default_states = jsonb_build_object(
  'development', status = 'active',
  'staging', status = 'active',
  'production', status = 'active'
)
WHERE default_states = '{"development":false,"staging":false,"production":false}'::JSONB
  AND status = 'active';

UPDATE feature_flags
SET status = 'active',
    default_states = '{"development":false,"staging":false,"production":false}'::JSONB,
    updated_at = NOW()
WHERE key = 'ai_assistant'
  AND status = 'paused';

ALTER TABLE feature_flags
  ADD CONSTRAINT feature_flags_risk_level_check
    CHECK (risk_level IN ('low', 'medium', 'high', 'critical')),
  ADD CONSTRAINT feature_flags_supported_clients_check
    CHECK (
      cardinality(supported_clients) > 0
      AND supported_clients <@ ARRAY['web', 'api', 'android', 'ios', 'worker']::TEXT[]
    ),
  ADD CONSTRAINT feature_flags_default_states_check
    CHECK (
      jsonb_typeof(default_states) = 'object'
      AND jsonb_typeof(default_states->'development') = 'boolean'
      AND jsonb_typeof(default_states->'staging') = 'boolean'
      AND jsonb_typeof(default_states->'production') = 'boolean'
    );

CREATE TABLE feature_dependencies (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  feature_key TEXT NOT NULL REFERENCES feature_flags (key) ON DELETE RESTRICT,
  dependency_key TEXT REFERENCES feature_flags (key) ON DELETE RESTRICT,
  required_entitlement TEXT,
  required_permission TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (num_nonnulls(dependency_key, required_entitlement, required_permission) = 1),
  UNIQUE (feature_key, dependency_key),
  UNIQUE (feature_key, required_entitlement),
  UNIQUE (feature_key, required_permission),
  CHECK (dependency_key IS NULL OR dependency_key <> feature_key)
);

CREATE TABLE feature_cohorts (
  cohort_key TEXT PRIMARY KEY CHECK (char_length(cohort_key) BETWEEN 1 AND 120),
  created_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO feature_cohorts (cohort_key)
SELECT DISTINCT cohort
FROM feature_rollouts
WHERE cohort IS NOT NULL AND char_length(cohort) BETWEEN 1 AND 120
ON CONFLICT DO NOTHING;

CREATE TABLE feature_cohort_memberships (
  cohort_key TEXT NOT NULL REFERENCES feature_cohorts (cohort_key) ON DELETE RESTRICT,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  created_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (cohort_key, organization_id)
);

CREATE INDEX feature_cohort_memberships_org_idx
  ON feature_cohort_memberships (organization_id, cohort_key);

CREATE TABLE platform_releases (
  id UUID PRIMARY KEY,
  version TEXT NOT NULL CHECK (char_length(version) BETWEEN 1 AND 80),
  build_ref TEXT CHECK (build_ref IS NULL OR char_length(build_ref) <= 200),
  client_types TEXT[] NOT NULL
    CHECK (
      cardinality(client_types) > 0
      AND client_types <@ ARRAY['web', 'api', 'android', 'ios', 'worker']::TEXT[]
    ),
  environment TEXT NOT NULL
    CHECK (environment IN ('development', 'staging', 'production')),
  owner_platform_user_id UUID NOT NULL REFERENCES platform_users (id) ON DELETE RESTRICT,
  deployment_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (deployment_status IN ('unknown', 'queued', 'in_progress', 'succeeded', 'failed')),
  deployed_at TIMESTAMPTZ,
  rollback_reference TEXT CHECK (rollback_reference IS NULL OR char_length(rollback_reference) <= 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (version, environment)
);

CREATE TABLE release_notes (
  id UUID PRIMARY KEY,
  release_id UUID NOT NULL REFERENCES platform_releases (id) ON DELETE RESTRICT,
  audience TEXT NOT NULL CHECK (audience IN ('internal', 'customer', 'mobile')),
  locale TEXT NOT NULL CHECK (locale ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  version INTEGER NOT NULL CHECK (version > 0),
  content TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 20000),
  status TEXT NOT NULL CHECK (status IN ('draft', 'published')),
  created_by_platform_user_id UUID NOT NULL REFERENCES platform_users (id) ON DELETE RESTRICT,
  published_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (release_id, audience, locale, version),
  CHECK (
    (status = 'draft' AND published_at IS NULL AND published_by_platform_user_id IS NULL)
    OR
    (status = 'published' AND published_at IS NOT NULL AND published_by_platform_user_id IS NOT NULL)
  )
);

CREATE INDEX release_notes_latest_idx
  ON release_notes (release_id, audience, locale, version DESC);

CREATE TABLE mobile_compatibility (
  platform TEXT PRIMARY KEY CHECK (platform IN ('android', 'ios')),
  latest_version TEXT NOT NULL CHECK (char_length(latest_version) BETWEEN 1 AND 40),
  minimum_version TEXT NOT NULL CHECK (char_length(minimum_version) BETWEEN 1 AND 40),
  enforcement_mode TEXT NOT NULL
    CHECK (enforcement_mode IN ('optional', 'notice', 'required')),
  effective_at TIMESTAMPTZ NOT NULL,
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 1000),
  updated_by_platform_user_id UUID NOT NULL REFERENCES platform_users (id) ON DELETE RESTRICT,
  approved_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE release_audit_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (char_length(action) BETWEEN 1 AND 100),
  target_type TEXT NOT NULL CHECK (target_type IN ('feature', 'cohort', 'release', 'release_note', 'mobile_compatibility')),
  target_id TEXT NOT NULL CHECK (char_length(target_id) BETWEEN 1 AND 200),
  before_json JSONB,
  after_json JSONB,
  reason TEXT,
  request_id UUID NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX release_audit_events_time_idx
  ON release_audit_events (occurred_at DESC, id DESC);
