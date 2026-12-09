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
  ));

UPDATE organization_workspace_records project
SET details = project.details || jsonb_build_object(
  'code', COALESCE(
    NULLIF(project.details->>'code', ''),
    'PRJ-' || UPPER(SUBSTRING(REPLACE(project.id::TEXT, '-', '') FROM 1 FOR 8))
  ),
  'summary', COALESCE(
    NULLIF(project.details->>'summary', ''),
    NULLIF(project.details->>'description', ''),
    project.title
  ),
  'country', COALESCE(
    NULLIF(project.details->>'country', ''),
    organization.country
  ),
  'accountableManager', COALESCE(
    NULLIF(project.details->>'accountableManager', ''),
    NULLIF(project.details->>'lead', ''),
    owner.name,
    owner.email
  ),
  'startDate', COALESCE(
    NULLIF(project.details->>'startDate', ''),
    TO_CHAR(project.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')
  ),
  'locationToBeConfirmed', COALESCE(
    (project.details->>'locationToBeConfirmed')::BOOLEAN,
    NULLIF(project.details->>'location', '') IS NULL
  ),
  'allowNewSubmissions', COALESCE(
    (project.details->>'allowNewSubmissions')::BOOLEAN,
    project.status = 'active'
  ),
  'locations', COALESCE(
    project.details->'locations',
    CASE
      WHEN NULLIF(project.details->>'location', '') IS NULL THEN '[]'::JSONB
      ELSE jsonb_build_array(jsonb_build_object(
        'label', project.details->>'location',
        'country', COALESCE(NULLIF(project.details->>'country', ''), organization.country),
        'adminHierarchy', '[]'::JSONB,
        'latitude', NULL,
        'longitude', NULL,
        'precision', 'approximate',
        'sourceProvider', 'manual',
        'isPrimary', TRUE
      ))
    END
  )
)
FROM organizations organization
LEFT JOIN organization_contacts owner
  ON owner.organization_id = organization.id AND owner.contact_type = 'owner'
WHERE project.organization_id = organization.id
  AND project.resource_type = 'projects';

CREATE UNIQUE INDEX organization_workspace_project_code_idx
  ON organization_workspace_records
    (organization_id, UPPER(details->>'code'))
  WHERE resource_type = 'projects' AND details ? 'code';

CREATE TABLE organization_workspace_members (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  user_id BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN (
    'organization_admin',
    'meal_admin',
    'project_manager',
    'field_officer',
    'reviewer',
    'read_only_viewer'
  )),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended', 'revoked')),
  created_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  updated_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, user_id)
);

CREATE INDEX organization_workspace_members_user_idx
  ON organization_workspace_members (user_id, organization_id)
  WHERE status = 'active';

INSERT INTO organization_workspace_members
  (id, organization_id, user_id, role, created_by, updated_by)
SELECT gen_random_uuid(), organization_id, user_id, role, user_id, user_id
FROM (
  SELECT DISTINCT ON (contact.organization_id, account.id)
      contact.organization_id,
      account.id AS user_id,
      CASE
        WHEN contact.contact_type = 'owner' THEN 'organization_admin'
        ELSE 'field_officer'
      END AS role
  FROM organization_contacts contact
  JOIN users account
    ON LOWER(account.email) = LOWER(contact.email)
   AND account.role IN ('admin', 'member')
  ORDER BY contact.organization_id, account.id,
    (contact.contact_type = 'owner') DESC
) memberships;

CREATE TABLE organization_workspace_project_memberships (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL,
  project_id UUID NOT NULL,
  member_id UUID NOT NULL,
  project_role TEXT NOT NULL CHECK (project_role IN (
    'project_manager',
    'meal_admin',
    'field_officer',
    'reviewer',
    'read_only_viewer'
  )),
  scope JSONB NOT NULL DEFAULT '{}'::JSONB
    CHECK (jsonb_typeof(scope) = 'object'),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'revoked')),
  assigned_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, project_id)
    REFERENCES organization_workspace_records (organization_id, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, member_id)
    REFERENCES organization_workspace_members (organization_id, id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX organization_workspace_project_member_active_idx
  ON organization_workspace_project_memberships
    (organization_id, project_id, member_id)
  WHERE status = 'active';

CREATE INDEX organization_workspace_project_members_project_idx
  ON organization_workspace_project_memberships
    (organization_id, project_id, status);

INSERT INTO organization_workspace_project_memberships
  (id, organization_id, project_id, member_id, project_role, assigned_by)
SELECT gen_random_uuid(), project.organization_id, project.id,
  member.id, 'project_manager', project.created_by
FROM organization_workspace_records project
JOIN organization_workspace_members member
  ON member.organization_id = project.organization_id
 AND member.user_id = project.created_by
WHERE project.resource_type = 'projects'
  AND member.status = 'active';

CREATE TABLE organization_workspace_project_partners (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL,
  project_id UUID NOT NULL,
  partner_record_id UUID NOT NULL,
  scope JSONB NOT NULL DEFAULT '{}'::JSONB
    CHECK (jsonb_typeof(scope) = 'object'),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'revoked')),
  assigned_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, project_id)
    REFERENCES organization_workspace_records (organization_id, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, partner_record_id)
    REFERENCES organization_workspace_records (organization_id, id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX organization_workspace_project_partner_active_idx
  ON organization_workspace_project_partners
    (organization_id, project_id, partner_record_id)
  WHERE status = 'active';

CREATE TABLE organization_workspace_project_status_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id UUID NOT NULL,
  project_id UUID NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  reason TEXT,
  actor_id BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (organization_id, project_id)
    REFERENCES organization_workspace_records (organization_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX organization_workspace_project_status_history_idx
  ON organization_workspace_project_status_events
    (organization_id, project_id, occurred_at DESC, id DESC);

CREATE TABLE organization_workspace_project_locations (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL,
  project_id UUID NOT NULL,
  label TEXT NOT NULL CHECK (char_length(label) BETWEEN 1 AND 200),
  country TEXT NOT NULL CHECK (char_length(country) BETWEEN 1 AND 100),
  admin_hierarchy JSONB NOT NULL DEFAULT '[]'::JSONB
    CHECK (jsonb_typeof(admin_hierarchy) = 'array'),
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  precision TEXT NOT NULL CHECK (precision IN ('exact', 'approximate')),
  source_provider TEXT NOT NULL DEFAULT 'manual',
  source_reference TEXT,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  created_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  updated_by BIGINT NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((latitude IS NULL) = (longitude IS NULL)),
  CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
  CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180),
  CHECK (precision <> 'exact' OR latitude IS NOT NULL),
  FOREIGN KEY (organization_id, project_id)
    REFERENCES organization_workspace_records (organization_id, id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX organization_workspace_project_location_primary_idx
  ON organization_workspace_project_locations (organization_id, project_id)
  WHERE status = 'active' AND is_primary;

CREATE INDEX organization_workspace_project_locations_list_idx
  ON organization_workspace_project_locations (organization_id, project_id, status);

INSERT INTO organization_workspace_project_locations
  (id, organization_id, project_id, label, country, admin_hierarchy,
   latitude, longitude, precision, source_provider, is_primary,
   created_by, updated_by)
SELECT gen_random_uuid(),
  project.organization_id,
  project.id,
  location.value->>'label',
  COALESCE(NULLIF(location.value->>'country', ''), project.details->>'country'),
  COALESCE(location.value->'adminHierarchy', '[]'::JSONB),
  NULLIF(location.value->>'latitude', '')::DOUBLE PRECISION,
  NULLIF(location.value->>'longitude', '')::DOUBLE PRECISION,
  COALESCE(NULLIF(location.value->>'precision', ''), 'approximate'),
  COALESCE(NULLIF(location.value->>'sourceProvider', ''), 'manual'),
  COALESCE(
    (location.value->>'isPrimary')::BOOLEAN,
    location.ordinality = 1
  ),
  project.created_by,
  project.updated_by
FROM organization_workspace_records project
CROSS JOIN LATERAL jsonb_array_elements(
  CASE
    WHEN jsonb_typeof(project.details->'locations') = 'array'
      THEN project.details->'locations'
    ELSE '[]'::JSONB
  END
) WITH ORDINALITY AS location(value, ordinality)
WHERE project.resource_type = 'projects'
  AND location.value ? 'label'
  AND NULLIF(location.value->>'label', '') IS NOT NULL;
