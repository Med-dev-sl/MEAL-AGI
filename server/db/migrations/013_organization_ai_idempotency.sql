-- Idempotency for NGO-workspace requests that are authenticated with a legacy
-- user session rather than a platform staff identity.

CREATE TABLE organization_ai_idempotency_keys (
  actor_user_id BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_json JSONB,
  response_status INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (actor_user_id, action, idempotency_key)
);
