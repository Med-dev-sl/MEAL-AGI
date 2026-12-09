ALTER TABLE feature_flags
  ADD COLUMN owner_platform_user_id UUID
    REFERENCES platform_users (id) ON DELETE RESTRICT;

CREATE INDEX feature_flags_owner_platform_user_idx
  ON feature_flags (owner_platform_user_id)
  WHERE owner_platform_user_id IS NOT NULL;
