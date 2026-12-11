ALTER TABLE organization_workspace_records
  DROP CONSTRAINT organization_workspace_records_status_check;

ALTER TABLE organization_workspace_records
  ADD CONSTRAINT organization_workspace_records_status_check
  CHECK (status IN (
    'draft',
    'active',
    'on_hold',
    'completed',
    'cancelled',
    'archived',
    'published',
    'submitted',
    'needs_review',
    'reviewed',
    'flagged',
    'accepted',
    'in_review',
    'approved',
    'returned',
    'rejected',
    'on_track',
    'at_risk',
    'off_track',
    'open',
    'resolved',
    'blocked',
    'in_progress',
    'planned',
    'inactive'
  ));

CREATE TABLE organization_workspace_form_versions (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL,
  form_id UUID NOT NULL,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  schema_json JSONB NOT NULL CHECK (jsonb_typeof(schema_json) = 'object'),
  status TEXT NOT NULL CHECK (status IN ('draft', 'published', 'retired')),
  change_summary TEXT,
  created_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  published_by BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, form_id, version_number),
  FOREIGN KEY (organization_id, form_id)
    REFERENCES organization_workspace_records (organization_id, id)
    ON DELETE RESTRICT,
  CHECK (
    (status = 'published' AND published_by IS NOT NULL AND published_at IS NOT NULL)
    OR status <> 'published'
  )
);

CREATE INDEX organization_workspace_form_versions_history_idx
  ON organization_workspace_form_versions
    (organization_id, form_id, version_number DESC);

CREATE FUNCTION prevent_published_form_version_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN ('published', 'retired') AND (
    NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.form_id IS DISTINCT FROM OLD.form_id
    OR NEW.version_number IS DISTINCT FROM OLD.version_number
    OR NEW.schema_json IS DISTINCT FROM OLD.schema_json
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.change_summary IS DISTINCT FROM OLD.change_summary
    OR NEW.published_by IS DISTINCT FROM OLD.published_by
    OR NEW.published_at IS DISTINCT FROM OLD.published_at
  ) THEN
    RAISE EXCEPTION 'Published form versions are immutable';
  END IF;
  IF OLD.status = 'published' AND NEW.status NOT IN ('published', 'retired') THEN
    RAISE EXCEPTION 'Published form versions cannot be reverted to a draft';
  END IF;
  IF OLD.status = 'retired' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'Retired form versions cannot be reactivated';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER organization_workspace_form_version_immutable
BEFORE UPDATE ON organization_workspace_form_versions
FOR EACH ROW EXECUTE FUNCTION prevent_published_form_version_mutation();

INSERT INTO organization_workspace_form_versions
  (id, organization_id, form_id, version_number, schema_json, status,
   change_summary, created_by, published_by, published_at, created_at)
SELECT gen_random_uuid(),
  form.organization_id,
  form.id,
  GREATEST(COALESCE(NULLIF(form.details->>'schemaVersion', '')::INTEGER, 1), 1),
  jsonb_build_object('title', form.title, 'details', form.details),
  CASE
    WHEN form.status = 'published' THEN 'published'
    WHEN form.status = 'archived' THEN 'retired'
    ELSE 'draft'
  END,
  'Initial version migrated from the workspace form record.',
  form.created_by,
  CASE WHEN form.status = 'published' THEN form.updated_by ELSE NULL END,
  CASE WHEN form.status = 'published' THEN form.updated_at ELSE NULL END,
  form.created_at
FROM organization_workspace_records form
WHERE form.resource_type = 'forms';

CREATE TABLE organization_workspace_form_assignments (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL,
  form_version_id UUID NOT NULL,
  project_id UUID NOT NULL,
  audience JSONB NOT NULL DEFAULT '{"roles":["project_manager","meal_admin","field_officer","reviewer"]}'::JSONB
    CHECK (jsonb_typeof(audience) = 'object'),
  available_from TIMESTAMPTZ,
  available_until TIMESTAMPTZ,
  offline_allowed BOOLEAN NOT NULL DEFAULT FALSE,
  allow_late_submissions BOOLEAN NOT NULL DEFAULT FALSE,
  review_required BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'revoked')),
  created_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, form_version_id)
    REFERENCES organization_workspace_form_versions (organization_id, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, project_id)
    REFERENCES organization_workspace_records (organization_id, id)
    ON DELETE RESTRICT,
  CHECK (
    available_from IS NULL OR available_until IS NULL
    OR available_until > available_from
  )
);

CREATE UNIQUE INDEX organization_workspace_form_assignment_active_idx
  ON organization_workspace_form_assignments
    (organization_id, form_version_id, project_id)
  WHERE status = 'active';

CREATE INDEX organization_workspace_form_assignments_project_idx
  ON organization_workspace_form_assignments
    (organization_id, project_id, status, available_from, available_until);

INSERT INTO organization_workspace_form_assignments
  (id, organization_id, form_version_id, project_id, created_by)
SELECT gen_random_uuid(),
  form.organization_id,
  version.id,
  (form.details->>'projectId')::UUID,
  form.created_by
FROM organization_workspace_records form
JOIN organization_workspace_form_versions version
  ON version.organization_id = form.organization_id
 AND version.form_id = form.id
 AND version.version_number =
   GREATEST(COALESCE(NULLIF(form.details->>'schemaVersion', '')::INTEGER, 1), 1)
WHERE form.resource_type = 'forms'
  AND form.status = 'published'
  AND NULLIF(form.details->>'projectId', '') IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM organization_workspace_records project
    WHERE project.organization_id = form.organization_id
      AND project.id = (form.details->>'projectId')::UUID
      AND project.resource_type = 'projects'
  );

ALTER TABLE organization_workspace_records
  ADD COLUMN form_version_id UUID,
  ADD COLUMN client_submission_id UUID,
  ADD COLUMN reporting_period TEXT,
  ADD COLUMN submission_payload_hash TEXT
    CHECK (submission_payload_hash IS NULL OR submission_payload_hash ~ '^[0-9a-f]{64}$');

UPDATE organization_workspace_records submission
SET form_version_id = version.id
FROM organization_workspace_form_versions version
WHERE submission.resource_type = 'submissions'
  AND version.organization_id = submission.organization_id
  AND version.form_id::TEXT = submission.details->>'formId'
  AND version.version_number =
    GREATEST(COALESCE(NULLIF(submission.details->>'formVersion', '')::INTEGER, 1), 1);

ALTER TABLE organization_workspace_records
  ADD CONSTRAINT organization_workspace_submission_version_fk
  FOREIGN KEY (organization_id, form_version_id)
  REFERENCES organization_workspace_form_versions (organization_id, id)
  ON DELETE RESTRICT;

CREATE UNIQUE INDEX organization_workspace_submission_client_id_idx
  ON organization_workspace_records (organization_id, client_submission_id)
  WHERE resource_type = 'submissions' AND client_submission_id IS NOT NULL;

CREATE TABLE organization_workspace_submission_reviews (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id UUID NOT NULL,
  submission_id UUID NOT NULL,
  reviewer_id BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'returned', 'rejected', 'flagged', 'corrected')),
  reason TEXT,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (organization_id, submission_id)
    REFERENCES organization_workspace_records (organization_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX organization_workspace_submission_reviews_history_idx
  ON organization_workspace_submission_reviews
    (organization_id, submission_id, occurred_at DESC, id DESC);

CREATE FUNCTION prevent_submission_review_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Submission review history is append-only';
  RETURN OLD;
END;
$$;

CREATE TRIGGER organization_workspace_submission_review_immutable
BEFORE UPDATE OR DELETE ON organization_workspace_submission_reviews
FOR EACH ROW EXECUTE FUNCTION prevent_submission_review_mutation();

CREATE TABLE mobile_auth_sessions (
  id UUID PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  access_token_hash TEXT NOT NULL UNIQUE,
  access_expires_at TIMESTAMPTZ NOT NULL,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  previous_refresh_token_hash TEXT UNIQUE,
  refresh_expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ,
  CHECK (refresh_expires_at > access_expires_at)
);

CREATE INDEX mobile_auth_sessions_user_idx
  ON mobile_auth_sessions (user_id, created_at DESC)
  WHERE revoked_at IS NULL;

CREATE INDEX mobile_auth_sessions_refresh_lookup_idx
  ON mobile_auth_sessions (refresh_token_hash)
  WHERE revoked_at IS NULL;
