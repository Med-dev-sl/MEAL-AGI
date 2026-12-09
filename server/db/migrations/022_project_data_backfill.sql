UPDATE organization_workspace_records
SET details = details || jsonb_build_object(
  'allowNewSubmissions',
  COALESCE(
    (details->>'allowNewSubmissions')::BOOLEAN,
    status = 'active'
  )
)
WHERE resource_type = 'projects'
  AND NOT (details ? 'allowNewSubmissions');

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
  AND NULLIF(location.value->>'label', '') IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM organization_workspace_project_locations existing
    WHERE existing.organization_id = project.organization_id
      AND existing.project_id = project.id
      AND existing.status = 'active'
  );
