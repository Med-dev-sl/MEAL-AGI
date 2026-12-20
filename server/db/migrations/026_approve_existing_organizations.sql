ALTER TABLE organizations
  ALTER COLUMN status SET DEFAULT 'active';

WITH approved_organizations AS (
  UPDATE organizations
  SET status = 'active', updated_at = NOW()
  WHERE status = 'pending_setup'
  RETURNING id, display_name
),
platform_actor AS (
  SELECT id
  FROM users
  WHERE role = 'superadmin'
  ORDER BY id
  LIMIT 1
)
INSERT INTO platform_audit_events
  (actor_id, action, resource_type, resource_id, request_id,
   before_metadata, after_metadata)
SELECT platform_actor.id, 'organization.approved', 'organization',
    approved_organizations.id, gen_random_uuid(),
    jsonb_build_object(
      'displayName', approved_organizations.display_name,
      'status', 'pending_setup'
    ),
    jsonb_build_object(
      'displayName', approved_organizations.display_name,
      'status', 'active'
    )
FROM approved_organizations
CROSS JOIN platform_actor;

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
) memberships
ON CONFLICT (organization_id, user_id) DO NOTHING;
