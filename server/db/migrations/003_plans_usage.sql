CREATE TABLE plans (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL UNIQUE CHECK (char_length(name) BETWEEN 1 AND 100),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'active', 'retired')),
  current_version_id UUID,
  created_by BIGINT NOT NULL REFERENCES users (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE plan_versions (
  id UUID PRIMARY KEY,
  plan_id UUID NOT NULL REFERENCES plans (id) ON DELETE RESTRICT,
  version INTEGER NOT NULL CHECK (version > 0),
  description TEXT NOT NULL DEFAULT '',
  internal_notes TEXT,
  effective_from DATE NOT NULL,
  effective_to DATE,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'active', 'retired')),
  entitlements_json JSONB NOT NULL DEFAULT '{}'::JSONB,
  limits_json JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_by BIGINT NOT NULL REFERENCES users (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  activated_at TIMESTAMPTZ,
  UNIQUE (plan_id, version),
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);

ALTER TABLE plans
  ADD CONSTRAINT plans_current_version_fk
  FOREIGN KEY (current_version_id) REFERENCES plan_versions (id)
  ON DELETE RESTRICT;

CREATE INDEX plan_versions_plan_idx
  ON plan_versions (plan_id, version DESC);

ALTER TABLE organization_plan_assignments
  DROP CONSTRAINT organization_plan_assignments_status_check;

ALTER TABLE organization_plan_assignments
  ADD CONSTRAINT organization_plan_assignments_status_check
  CHECK (status IN ('active', 'scheduled', 'ended'));

ALTER TABLE organization_plan_assignments
  ADD COLUMN plan_version_id UUID REFERENCES plan_versions (id) ON DELETE RESTRICT;

ALTER TABLE organization_plan_assignments
  ADD CONSTRAINT organization_plan_assignments_date_check
  CHECK (effective_to IS NULL OR effective_to >= effective_from);

CREATE UNIQUE INDEX organization_one_scheduled_plan_idx
  ON organization_plan_assignments (organization_id)
  WHERE status = 'scheduled';

CREATE TABLE usage_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  meter_key TEXT NOT NULL CHECK (meter_key IN (
    'active_seats',
    'active_projects',
    'accepted_submissions',
    'persistent_storage_bytes',
    'ai_jobs'
  )),
  quantity NUMERIC(20, 4) NOT NULL CHECK (quantity >= 0),
  source_id TEXT NOT NULL CHECK (char_length(source_id) BETWEEN 1 AND 200),
  idempotency_key TEXT NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 200),
  occurred_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, meter_key, idempotency_key)
);

CREATE INDEX usage_events_org_meter_time_idx
  ON usage_events (organization_id, meter_key, occurred_at DESC);

CREATE TABLE usage_aggregates (
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  meter_key TEXT NOT NULL CHECK (meter_key IN (
    'active_seats',
    'active_projects',
    'accepted_submissions',
    'persistent_storage_bytes',
    'ai_jobs'
  )),
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  quantity NUMERIC(20, 4) NOT NULL CHECK (quantity >= 0),
  measured_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (organization_id, meter_key, period_start),
  CHECK (period_end >= period_start)
);

CREATE TABLE usage_adjustments (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  meter_key TEXT NOT NULL CHECK (meter_key IN (
    'active_seats',
    'active_projects',
    'accepted_submissions',
    'persistent_storage_bytes',
    'ai_jobs'
  )),
  period_start DATE NOT NULL,
  delta NUMERIC(20, 4) NOT NULL,
  reason_code TEXT NOT NULL CHECK (char_length(reason_code) BETWEEN 1 AND 80),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 1000),
  effective_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ,
  actor_id BIGINT NOT NULL REFERENCES users (id),
  approved_by BIGINT NOT NULL REFERENCES users (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (expires_at IS NULL OR expires_at > effective_at)
);

CREATE TABLE tenant_overrides (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  feature_or_meter TEXT NOT NULL,
  override_value JSONB NOT NULL,
  reason_code TEXT NOT NULL CHECK (char_length(reason_code) BETWEEN 1 AND 80),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 1000),
  effective_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  approved_by BIGINT NOT NULL REFERENCES users (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (expires_at > effective_at)
);

CREATE TABLE usage_alerts (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  meter_key TEXT NOT NULL,
  threshold INTEGER NOT NULL CHECK (threshold IN (80, 100)),
  period_start DATE NOT NULL,
  sent_at TIMESTAMPTZ,
  delivery_status TEXT NOT NULL
    CHECK (delivery_status IN ('pending', 'sent', 'failed', 'not_configured')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, meter_key, threshold, period_start)
);

CREATE TABLE platform_idempotency_keys (
  actor_id BIGINT NOT NULL REFERENCES users (id),
  action TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json JSONB,
  response_status INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (actor_id, action, idempotency_key)
);

CREATE TABLE plan_change_events (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  old_plan_version_id UUID REFERENCES plan_versions (id) ON DELETE RESTRICT,
  new_plan_version_id UUID NOT NULL REFERENCES plan_versions (id) ON DELETE RESTRICT,
  effective_at TIMESTAMPTZ NOT NULL,
  actor_id BIGINT NOT NULL REFERENCES users (id),
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 1000),
  request_id UUID NOT NULL,
  notification_status TEXT NOT NULL DEFAULT 'not_configured'
    CHECK (notification_status IN ('not_configured', 'pending', 'sent', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX plan_change_events_org_idx
  ON plan_change_events (organization_id, effective_at DESC);

CREATE INDEX usage_aggregates_meter_period_idx
  ON usage_aggregates (meter_key, period_start DESC);
