CREATE TABLE ngo_report_exports (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  export_kind TEXT NOT NULL CHECK (export_kind IN ('report', 'dataset')),
  report_id UUID,
  report_version_id UUID,
  resource_type TEXT CHECK (resource_type IN (
    'projects',
    'submissions',
    'indicators',
    'feedback',
    'learning_reviews',
    'actions'
  )),
  format TEXT NOT NULL CHECK (format IN ('pdf', 'docx', 'csv', 'xlsx')),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'completed', 'failed', 'expired')),
  progress INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  scope_json JSONB NOT NULL DEFAULT '{}'::JSONB
    CHECK (jsonb_typeof(scope_json) = 'object'),
  fields_json JSONB NOT NULL DEFAULT '[]'::JSONB
    CHECK (jsonb_typeof(fields_json) = 'array'),
  file_name TEXT,
  content_type TEXT,
  file_size INTEGER CHECK (file_size IS NULL OR file_size >= 0),
  file_data BYTEA,
  error_message TEXT CHECK (error_message IS NULL OR char_length(error_message) <= 200),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  request_id UUID NOT NULL,
  requested_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (
      export_kind = 'report'
      AND report_id IS NOT NULL
      AND report_version_id IS NOT NULL
      AND resource_type IS NULL
      AND format IN ('pdf', 'docx', 'csv')
    )
    OR (
      export_kind = 'dataset'
      AND report_id IS NULL
      AND report_version_id IS NULL
      AND resource_type IS NOT NULL
      AND format IN ('csv', 'xlsx')
    )
  ),
  FOREIGN KEY (organization_id, report_id)
    REFERENCES ngo_reports (organization_id, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, report_id, report_version_id)
    REFERENCES ngo_report_versions (organization_id, report_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX ngo_report_exports_org_requested_idx
  ON ngo_report_exports (organization_id, requested_at DESC, id);

CREATE INDEX ngo_report_exports_pending_idx
  ON ngo_report_exports (status, requested_at)
  WHERE status IN ('queued', 'processing');

CREATE INDEX ngo_report_exports_expiry_idx
  ON ngo_report_exports (status, expires_at)
  WHERE status = 'completed';
