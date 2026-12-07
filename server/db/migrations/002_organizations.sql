CREATE TABLE organizations (
  id UUID PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 120),
  legal_name TEXT,
  country TEXT NOT NULL CHECK (char_length(country) BETWEEN 1 AND 100),
  status TEXT NOT NULL DEFAULT 'pending_setup'
    CHECK (status IN ('pending_setup', 'active', 'suspended', 'closure_scheduled', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX organizations_created_at_idx ON organizations (created_at DESC);
CREATE INDEX organizations_status_country_idx ON organizations (status, country);

CREATE TABLE organization_contacts (
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  contact_type TEXT NOT NULL
    CHECK (contact_type IN ('owner', 'operational')),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  email TEXT NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
  PRIMARY KEY (organization_id, contact_type)
);

CREATE TABLE organization_plan_assignments (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  plan_name TEXT NOT NULL CHECK (char_length(plan_name) BETWEEN 1 AND 80),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  effective_from DATE NOT NULL DEFAULT CURRENT_DATE,
  effective_to DATE,
  limits_json JSONB NOT NULL DEFAULT '{}'::JSONB,
  assigned_by BIGINT NOT NULL REFERENCES users (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);

CREATE UNIQUE INDEX organization_one_active_plan_idx
  ON organization_plan_assignments (organization_id)
  WHERE status = 'active';

CREATE TABLE organization_branding (
  organization_id UUID PRIMARY KEY REFERENCES organizations (id) ON DELETE RESTRICT,
  primary_color TEXT NOT NULL DEFAULT '#43266B'
    CHECK (primary_color ~ '^#[0-9A-Fa-f]{6}$'),
  accent_color TEXT NOT NULL DEFAULT '#DF896C'
    CHECK (accent_color ~ '^#[0-9A-Fa-f]{6}$'),
  logo_data BYTEA,
  logo_content_type TEXT
    CHECK (logo_content_type IS NULL OR logo_content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  logo_updated_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((logo_data IS NULL) = (logo_content_type IS NULL))
);

CREATE TABLE platform_audit_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id BIGINT NOT NULL REFERENCES users (id),
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id UUID NOT NULL,
  reason TEXT,
  request_id UUID NOT NULL,
  before_metadata JSONB,
  after_metadata JSONB,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX platform_audit_events_resource_idx
  ON platform_audit_events (resource_type, resource_id, occurred_at DESC);
