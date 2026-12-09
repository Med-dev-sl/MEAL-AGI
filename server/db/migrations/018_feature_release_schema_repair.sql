-- Repair feature/release schema drift for environments where migration 016 or
-- 017 was recorded as applied without the accompanying columns/tables.
-- Every statement is idempotent so a healthy database is unchanged.

ALTER TABLE feature_flags
  ADD COLUMN IF NOT EXISTS linked_reference TEXT,
  ADD COLUMN IF NOT EXISTS risk_level TEXT NOT NULL DEFAULT 'medium',
  ADD COLUMN IF NOT EXISTS supported_clients TEXT[] NOT NULL DEFAULT ARRAY['web']::TEXT[],
  ADD COLUMN IF NOT EXISTS required_entitlement TEXT,
  ADD COLUMN IF NOT EXISTS required_permission TEXT,
  ADD COLUMN IF NOT EXISTS default_states JSONB NOT NULL
    DEFAULT '{"development":false,"staging":false,"production":false}'::JSONB,
  ADD COLUMN IF NOT EXISTS owner_platform_user_id UUID
    REFERENCES platform_users (id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS feature_flags_owner_platform_user_idx
  ON feature_flags (owner_platform_user_id)
  WHERE owner_platform_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS feature_dependencies (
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

CREATE TABLE IF NOT EXISTS feature_cohorts (
  cohort_key TEXT PRIMARY KEY CHECK (char_length(cohort_key) BETWEEN 1 AND 120),
  created_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS feature_cohort_memberships (
  cohort_key TEXT NOT NULL REFERENCES feature_cohorts (cohort_key) ON DELETE RESTRICT,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  created_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (cohort_key, organization_id)
);

CREATE INDEX IF NOT EXISTS feature_cohort_memberships_org_idx
  ON feature_cohort_memberships (organization_id, cohort_key);

CREATE TABLE IF NOT EXISTS platform_releases (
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

CREATE TABLE IF NOT EXISTS release_notes (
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

CREATE INDEX IF NOT EXISTS release_notes_latest_idx
  ON release_notes (release_id, audience, locale, version DESC);

CREATE TABLE IF NOT EXISTS mobile_compatibility (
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

CREATE TABLE IF NOT EXISTS release_audit_events (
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

CREATE INDEX IF NOT EXISTS release_audit_events_time_idx
  ON release_audit_events (occurred_at DESC, id DESC);
