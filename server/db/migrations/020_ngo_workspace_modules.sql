CREATE TABLE organization_workspace_records (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  resource_type TEXT NOT NULL CHECK (resource_type IN (
    'projects',
    'forms',
    'submissions',
    'indicators',
    'feedback',
    'learning_reviews',
    'actions',
    'people',
    'partners'
  )),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  status TEXT NOT NULL CHECK (status IN (
    'draft',
    'active',
    'on_hold',
    'completed',
    'archived',
    'published',
    'submitted',
    'needs_review',
    'reviewed',
    'flagged',
    'on_track',
    'at_risk',
    'off_track',
    'open',
    'in_review',
    'resolved',
    'blocked',
    'in_progress',
    'planned',
    'inactive'
  )),
  details JSONB NOT NULL DEFAULT '{}'::JSONB
    CHECK (jsonb_typeof(details) = 'object'),
  created_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  updated_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id)
);

CREATE INDEX organization_workspace_records_list_idx
  ON organization_workspace_records
    (organization_id, resource_type, updated_at DESC, id);

CREATE TABLE organization_workspace_audit_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  actor_id BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  actor_email TEXT NOT NULL,
  action TEXT NOT NULL CHECK (char_length(action) BETWEEN 1 AND 80),
  resource_type TEXT NOT NULL CHECK (char_length(resource_type) BETWEEN 1 AND 40),
  resource_id UUID,
  summary TEXT NOT NULL CHECK (char_length(summary) BETWEEN 1 AND 200),
  request_id UUID NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX organization_workspace_audit_idx
  ON organization_workspace_audit_events
    (organization_id, occurred_at DESC, id DESC);
