CREATE TABLE ngo_report_templates (
  id UUID PRIMARY KEY,
  organization_id UUID REFERENCES organizations (id) ON DELETE RESTRICT,
  template_key TEXT NOT NULL,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  report_type TEXT NOT NULL CHECK (
    report_type IN ('project_progress', 'monthly_learning', 'indicator_summary')
  ),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  sections_json JSONB NOT NULL CHECK (jsonb_typeof(sections_json) = 'array'),
  source_types JSONB NOT NULL DEFAULT '[]'::JSONB
    CHECK (jsonb_typeof(source_types) = 'array'),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, template_key, version)
);

CREATE UNIQUE INDEX ngo_report_templates_builtin_idx
  ON ngo_report_templates (template_key, version)
  WHERE organization_id IS NULL;

INSERT INTO ngo_report_templates
  (id, template_key, name, report_type, sections_json, source_types)
VALUES
  (
    'a1000000-0000-4000-8000-000000000001',
    'monthly_learning_brief',
    'Monthly learning brief',
    'monthly_learning',
    '[
      {"id":"highlights","title":"Progress highlights","required":true,"kind":"narrative"},
      {"id":"indicator_progress","title":"Indicator progress","required":true,"kind":"evidence","sourceTypes":["indicators","submissions"]},
      {"id":"learning","title":"What we learned","required":true,"kind":"narrative"},
      {"id":"actions","title":"Follow-up actions","required":false,"kind":"evidence","sourceTypes":["actions"]},
      {"id":"limitations","title":"Limitations and data caveats","required":true,"kind":"narrative"}
    ]'::JSONB,
    '["indicators","learning_reviews","actions"]'::JSONB
  ),
  (
    'a1000000-0000-4000-8000-000000000002',
    'project_progress_report',
    'Project progress report',
    'project_progress',
    '[
      {"id":"progress","title":"Progress against the plan","required":true,"kind":"narrative"},
      {"id":"results","title":"Results and indicator evidence","required":true,"kind":"evidence","sourceTypes":["indicators","submissions","learning_reviews","actions"]},
      {"id":"risks","title":"Challenges and risks","required":true,"kind":"narrative"},
      {"id":"next_steps","title":"Next steps","required":true,"kind":"narrative"},
      {"id":"caveats","title":"Data sources and caveats","required":true,"kind":"narrative"}
    ]'::JSONB,
    '["indicators","submissions","learning_reviews","actions"]'::JSONB
  ),
  (
    'a1000000-0000-4000-8000-000000000003',
    'indicator_summary',
    'Indicator summary',
    'indicator_summary',
    '[
      {"id":"performance","title":"Indicator performance","required":true,"kind":"evidence","sourceTypes":["indicators","submissions"]},
      {"id":"interpretation","title":"Interpretation","required":true,"kind":"narrative"},
      {"id":"data_quality","title":"Data quality and limitations","required":true,"kind":"narrative"},
      {"id":"recommendations","title":"Recommendations","required":true,"kind":"narrative"}
    ]'::JSONB,
    '["indicators","submissions"]'::JSONB
  );

CREATE TABLE ngo_reports (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  project_id UUID NOT NULL,
  template_id UUID NOT NULL REFERENCES ngo_report_templates (id) ON DELETE RESTRICT,
  template_version INTEGER NOT NULL,
  report_type TEXT NOT NULL CHECK (
    report_type IN ('project_progress', 'monthly_learning', 'indicator_summary')
  ),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'in_review', 'approved', 'returned', 'archived')),
  current_version INTEGER NOT NULL DEFAULT 1 CHECK (current_version > 0),
  created_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  updated_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (period_end >= period_start),
  FOREIGN KEY (organization_id, project_id)
    REFERENCES organization_workspace_records (organization_id, id)
    ON DELETE RESTRICT,
  UNIQUE (organization_id, id)
);

CREATE INDEX ngo_reports_library_idx
  ON ngo_reports (organization_id, updated_at DESC, id);

CREATE INDEX ngo_reports_project_period_idx
  ON ngo_reports (organization_id, project_id, period_start, period_end);

CREATE TABLE ngo_report_versions (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL,
  report_id UUID NOT NULL,
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'in_review', 'approved', 'returned')),
  content_json JSONB NOT NULL DEFAULT '{}'::JSONB
    CHECK (jsonb_typeof(content_json) = 'object'),
  evidence_snapshot JSONB NOT NULL DEFAULT '[]'::JSONB
    CHECK (jsonb_typeof(evidence_snapshot) = 'array'),
  created_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  approved_by BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  submitted_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (organization_id, report_id)
    REFERENCES ngo_reports (organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, report_id, version_number),
  UNIQUE (organization_id, report_id, id)
);

CREATE TABLE ngo_report_reviews (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id UUID NOT NULL,
  report_id UUID NOT NULL,
  report_version_id UUID NOT NULL,
  reviewer_id BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'returned')),
  comments TEXT NOT NULL CHECK (char_length(comments) BETWEEN 1 AND 4000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (organization_id, report_id, report_version_id)
    REFERENCES ngo_report_versions (organization_id, report_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX ngo_report_reviews_version_idx
  ON ngo_report_reviews (organization_id, report_version_id, created_at DESC);

CREATE FUNCTION prevent_approved_report_version_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'approved' THEN
    RAISE EXCEPTION 'Approved report versions are immutable';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER ngo_report_version_immutable
BEFORE UPDATE OR DELETE ON ngo_report_versions
FOR EACH ROW EXECUTE FUNCTION prevent_approved_report_version_mutation();

CREATE FUNCTION prevent_ngo_report_review_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Report review history is append-only';
END;
$$;

CREATE TRIGGER ngo_report_review_immutable
BEFORE UPDATE OR DELETE ON ngo_report_reviews
FOR EACH ROW EXECUTE FUNCTION prevent_ngo_report_review_mutation();
