ALTER TABLE platform_users
  ADD COLUMN legacy_user_id BIGINT UNIQUE REFERENCES users (id) ON DELETE RESTRICT,
  ADD COLUMN mfa_verified_at TIMESTAMPTZ;

ALTER TABLE platform_user_audit_events
  ALTER COLUMN actor_id DROP NOT NULL,
  ADD COLUMN actor_platform_user_id UUID
    REFERENCES platform_users (id) ON DELETE RESTRICT,
  ADD CONSTRAINT platform_user_audit_actor_required
    CHECK ((actor_id IS NULL) <> (actor_platform_user_id IS NULL));

INSERT INTO platform_users (
  id,
  work_email,
  display_name,
  status,
  mfa_state,
  invited_at,
  created_at,
  legacy_user_id
)
SELECT gen_random_uuid(),
  legacy.email,
  legacy.email,
  'active',
  'required',
  legacy.created_at,
  legacy.created_at,
  legacy.id
FROM users legacy
WHERE legacy.role = 'superadmin'
ON CONFLICT DO NOTHING;

INSERT INTO platform_user_roles (user_id, role_key, assigned_by)
SELECT platform_user.id, 'platform_superadmin', platform_user.legacy_user_id
FROM platform_users platform_user
WHERE platform_user.legacy_user_id IS NOT NULL
ON CONFLICT (user_id, role_key) DO NOTHING;

CREATE INDEX platform_user_roles_active_user_idx
  ON platform_user_roles (user_id, expires_at);
