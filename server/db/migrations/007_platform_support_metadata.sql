CREATE TABLE platform_support_requests (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  external_ticket_ref TEXT NOT NULL
    CHECK (char_length(external_ticket_ref) BETWEEN 1 AND 160),
  category TEXT NOT NULL CHECK (category IN (
    'account_access',
    'billing_or_plan',
    'integration',
    'data_import',
    'system_issue',
    'other'
  )),
  purpose TEXT NOT NULL CHECK (char_length(purpose) BETWEEN 1 AND 1000),
  scope_json JSONB NOT NULL
    DEFAULT '{"resourceType":"organization_metadata","actions":["read"]}'::JSONB,
  requester_user_id BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  requester_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 minutes'),
  closed_at TIMESTAMPTZ,
  idempotency_key TEXT NOT NULL UNIQUE,
  request_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (num_nonnulls(requester_user_id, requester_platform_user_id) = 1),
  CHECK ((status = 'open' AND closed_at IS NULL) OR (status = 'closed' AND closed_at IS NOT NULL))
);

CREATE INDEX platform_support_requests_org_idx
  ON platform_support_requests (organization_id, created_at DESC);
CREATE INDEX platform_support_requests_requester_idx
  ON platform_support_requests (requester_platform_user_id, created_at DESC);
CREATE INDEX platform_support_requests_user_idx
  ON platform_support_requests (requester_user_id, created_at DESC);

CREATE TABLE platform_support_access_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  support_request_id UUID REFERENCES platform_support_requests (id) ON DELETE RESTRICT,
  organization_id UUID REFERENCES organizations (id) ON DELETE RESTRICT,
  operator_user_id BIGINT REFERENCES users (id) ON DELETE RESTRICT,
  operator_platform_user_id UUID REFERENCES platform_users (id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'organization.search',
    'request.created',
    'request.listed',
    'organization.metadata_viewed',
    'access.denied',
    'request.closed'
  )),
  resource_type TEXT NOT NULL,
  resource_id UUID,
  action TEXT NOT NULL,
  request_id UUID NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::JSONB,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (num_nonnulls(operator_user_id, operator_platform_user_id) = 1)
);

CREATE INDEX platform_support_access_events_request_idx
  ON platform_support_access_events (support_request_id, occurred_at DESC);
CREATE INDEX platform_support_access_events_org_idx
  ON platform_support_access_events (organization_id, occurred_at DESC);

CREATE FUNCTION prevent_platform_support_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Platform support access events are append-only';
END;
$$;

CREATE TRIGGER platform_support_access_events_append_only
BEFORE UPDATE OR DELETE ON platform_support_access_events
FOR EACH ROW EXECUTE FUNCTION prevent_platform_support_event_mutation();
