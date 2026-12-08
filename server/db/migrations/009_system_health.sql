CREATE TABLE health_components (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  criticality TEXT NOT NULL
    CHECK (criticality IN ('critical', 'high', 'medium', 'low')),
  owner_team TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  display_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE health_checks (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  component_key TEXT NOT NULL REFERENCES health_components (key) ON DELETE RESTRICT,
  state TEXT NOT NULL
    CHECK (state IN ('healthy', 'degraded', 'unavailable', 'maintenance', 'unknown')),
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  latency_ms NUMERIC(10, 2),
  safe_detail_code TEXT NOT NULL,
  CHECK (latency_ms IS NULL OR latency_ms >= 0)
);

CREATE INDEX health_checks_component_time_idx
  ON health_checks (component_key, checked_at DESC);

CREATE TABLE metric_series (
  component_key TEXT NOT NULL REFERENCES health_components (key) ON DELETE RESTRICT,
  metric_key TEXT NOT NULL,
  period TEXT NOT NULL CHECK (period IN ('minute', 'hour', 'day')),
  period_start TIMESTAMPTZ NOT NULL,
  aggregate_value NUMERIC(20, 4) NOT NULL,
  unit TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (component_key, metric_key, period, period_start)
);

CREATE TABLE alert_rules (
  id UUID PRIMARY KEY,
  metric_key TEXT NOT NULL,
  component_key TEXT REFERENCES health_components (key) ON DELETE RESTRICT,
  comparator TEXT NOT NULL DEFAULT 'gt'
    CHECK (comparator IN ('gt', 'gte', 'lt', 'lte')),
  threshold NUMERIC(20, 4) NOT NULL,
  unit TEXT NOT NULL DEFAULT '',
  duration_seconds INTEGER NOT NULL DEFAULT 300
    CHECK (duration_seconds BETWEEN 60 AND 86400),
  severity TEXT NOT NULL
    CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by_user_id BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  updated_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  change_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (num_nonnulls(updated_by_user_id, updated_by_platform_user_id) <= 1)
);

CREATE TABLE alerts (
  id UUID PRIMARY KEY,
  rule_id UUID REFERENCES alert_rules (id) ON DELETE RESTRICT,
  component_key TEXT NOT NULL REFERENCES health_components (key) ON DELETE RESTRICT,
  state TEXT NOT NULL DEFAULT 'open'
    CHECK (state IN ('open', 'acknowledged', 'resolved')),
  severity TEXT NOT NULL
    CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  summary TEXT NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 500),
  tenant_impact_category TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  acknowledged_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  assignee_user_id BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  assignee_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (num_nonnulls(assignee_user_id, assignee_platform_user_id) <= 1),
  CHECK (resolved_at IS NULL OR resolved_at >= started_at)
);

CREATE INDEX alerts_state_time_idx ON alerts (state, started_at DESC);
CREATE INDEX alerts_component_time_idx ON alerts (component_key, started_at DESC);
CREATE UNIQUE INDEX one_open_rule_alert_idx
  ON alerts (rule_id, component_key)
  WHERE state IN ('open', 'acknowledged') AND rule_id IS NOT NULL;

CREATE TABLE incidents (
  id UUID PRIMARY KEY,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  severity TEXT NOT NULL
    CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  status TEXT NOT NULL DEFAULT 'investigating'
    CHECK (status IN ('investigating', 'identified', 'monitoring', 'resolved')),
  affected_components TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  impact_summary TEXT NOT NULL DEFAULT '' CHECK (char_length(impact_summary) <= 2000),
  internal_notes TEXT NOT NULL DEFAULT '' CHECK (char_length(internal_notes) <= 4000),
  owner_user_id BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  owner_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (num_nonnulls(owner_user_id, owner_platform_user_id) <= 1),
  CHECK (resolved_at IS NULL OR resolved_at >= started_at)
);

CREATE INDEX incidents_status_time_idx ON incidents (status, started_at DESC);

CREATE TABLE incident_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  incident_id UUID NOT NULL REFERENCES incidents (id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 80),
  actor_user_id BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  actor_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  summary TEXT NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 1000),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (num_nonnulls(actor_user_id, actor_platform_user_id) <= 1)
);

CREATE INDEX incident_events_incident_time_idx
  ON incident_events (incident_id, occurred_at DESC);

CREATE TABLE maintenance_windows (
  id UUID PRIMARY KEY,
  component_keys TEXT[] NOT NULL CHECK (cardinality(component_keys) > 0),
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  public_message TEXT NOT NULL CHECK (char_length(public_message) BETWEEN 1 AND 1000),
  internal_notes TEXT NOT NULL DEFAULT '' CHECK (char_length(internal_notes) <= 2000),
  notification_audience TEXT NOT NULL DEFAULT 'none'
    CHECK (notification_audience IN ('none', 'platform_staff', 'affected_organizations', 'all_organizations')),
  status TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'active', 'completed', 'cancelled')),
  created_by_user_id BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  created_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_at > starts_at),
  CHECK (num_nonnulls(created_by_user_id, created_by_platform_user_id) = 1)
);

CREATE INDEX maintenance_windows_time_idx ON maintenance_windows (starts_at, ends_at);

CREATE TABLE health_actions (
  id UUID PRIMARY KEY,
  action_type TEXT NOT NULL CHECK (char_length(action_type) BETWEEN 1 AND 80),
  target_type TEXT NOT NULL CHECK (char_length(target_type) BETWEEN 1 AND 80),
  target_id TEXT NOT NULL CHECK (char_length(target_id) BETWEEN 1 AND 200),
  actor_user_id BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  actor_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 1000),
  status TEXT NOT NULL DEFAULT 'succeeded'
    CHECK (status IN ('requested', 'succeeded', 'failed', 'rejected')),
  request_id UUID NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (num_nonnulls(actor_user_id, actor_platform_user_id) = 1)
);

CREATE INDEX health_actions_target_time_idx
  ON health_actions (target_type, target_id, occurred_at DESC);

CREATE TABLE diagnostic_exports (
  id UUID PRIMARY KEY,
  component_key TEXT REFERENCES health_components (key) ON DELETE RESTRICT,
  requested_by_user_id BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  requested_by_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  scope JSONB NOT NULL,
  record_count INTEGER NOT NULL CHECK (record_count >= 0),
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  CHECK (num_nonnulls(requested_by_user_id, requested_by_platform_user_id) = 1)
);

INSERT INTO health_components
  (key, name, description, criticality, owner_team, display_order)
VALUES
  ('web_api', 'Web application and API', 'Public web application and Express API endpoints.', 'critical', 'Platform Reliability', 10),
  ('database', 'PostgreSQL database', 'Connectivity, pool saturation, query latency, and storage.', 'critical', 'Platform Reliability', 20),
  ('background_jobs', 'Background queue and workers', 'Queue depth, oldest message age, retries, and dead letters.', 'critical', 'Platform Reliability', 30),
  ('submission_processing', 'Submission processing', 'Accepted submission intake and downstream processing.', 'critical', 'Platform Reliability', 40),
  ('audit_pipeline', 'Audit event pipeline', 'Audit event ingestion and storage health.', 'high', 'Security Engineering', 50),
  ('identity_provider', 'Identity provider', 'OIDC availability and callback failures.', 'high', 'Security Engineering', 60),
  ('notifications', 'Email and invitation delivery', 'Transactional email and invitation provider state.', 'high', 'Platform Reliability', 70),
  ('object_storage', 'Object storage', 'File storage availability, error rates, and capacity.', 'high', 'Platform Reliability', 80),
  ('backups', 'Backups and restore tests', 'Backup freshness and restore validation.', 'high', 'Platform Reliability', 90),
  ('mobile_sync', 'Mobile synchronization', 'Field-app sync success, backlog, and pending-sync age.', 'high', 'Field Operations', 100),
  ('ai_provider', 'AI provider', 'AI request availability, latency, and failure rates.', 'medium', 'AI Platform', 110)
ON CONFLICT (key) DO NOTHING;

INSERT INTO alert_rules
  (id, metric_key, component_key, comparator, threshold, unit, duration_seconds, severity)
VALUES
  ('2b2b4e1a-2c39-4f0e-9a8f-1a1f5c6a7d01', 'api_p95_ms', 'web_api', 'gt', 1000, 'ms', 300, 'high'),
  ('2b2b4e1a-2c39-4f0e-9a8f-1a1f5c6a7d02', 'api_error_rate_pct', 'web_api', 'gt', 1, '%', 300, 'high'),
  ('2b2b4e1a-2c39-4f0e-9a8f-1a1f5c6a7d03', 'db_latency_ms', 'database', 'gt', 1000, 'ms', 300, 'high'),
  ('2b2b4e1a-2c39-4f0e-9a8f-1a1f5c6a7d04', 'audit_age_minutes', 'audit_pipeline', 'gt', 1440, 'minutes', 600, 'medium'),
  ('2b2b4e1a-2c39-4f0e-9a8f-1a1f5c6a7d05', 'backup_age_hours', 'backups', 'gt', 26, 'hours', 3600, 'high'),
  ('2b2b4e1a-2c39-4f0e-9a8f-1a1f5c6a7d06', 'queue_oldest_seconds', 'background_jobs', 'gt', 900, 'seconds', 300, 'high'),
  ('2b2b4e1a-2c39-4f0e-9a8f-1a1f5c6a7d07', 'mobile_pending_age_minutes', 'mobile_sync', 'gt', 720, 'minutes', 900, 'high')
ON CONFLICT (id) DO NOTHING;

INSERT INTO platform_permissions (permission_key, description)
VALUES
  ('platform.health.read', 'View platform health status and service-level metrics.'),
  ('platform.health.diagnostics.read', 'View sanitized operational diagnostics and traces.'),
  ('platform.alerts.manage', 'Acknowledge, assign, and resolve platform alerts and thresholds.'),
  ('platform.incidents.manage', 'Create and update platform incidents.'),
  ('platform.maintenance.manage', 'Schedule, update, and cancel maintenance windows.'),
  ('platform.health.actions.execute', 'Execute explicitly allowlisted platform health actions.')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO platform_role_permissions (role_key, permission_key)
VALUES
  ('platform_superadmin', 'platform.health.read'),
  ('platform_superadmin', 'platform.health.diagnostics.read'),
  ('platform_superadmin', 'platform.alerts.manage'),
  ('platform_superadmin', 'platform.incidents.manage'),
  ('platform_superadmin', 'platform.maintenance.manage'),
  ('platform_superadmin', 'platform.health.actions.execute'),
  ('security_auditor', 'platform.health.read'),
  ('security_auditor', 'platform.health.diagnostics.read'),
  ('platform_read_only', 'platform.health.read'),
  ('support_operator', 'platform.health.read')
ON CONFLICT DO NOTHING;

ALTER TABLE alerts
  ADD COLUMN incident_id UUID REFERENCES incidents (id) ON DELETE SET NULL;

CREATE INDEX alerts_incident_idx
  ON alerts (incident_id, started_at DESC)
  WHERE incident_id IS NOT NULL;

CREATE UNIQUE INDEX one_telemetry_gap_alert_idx
  ON alerts (component_key, summary)
  WHERE state IN ('open', 'acknowledged') AND rule_id IS NULL;
