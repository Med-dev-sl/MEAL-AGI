# Meal AGI

## Local development

Requirements: Node.js and Docker with the Compose plugin.

1. Copy `.env.example` to `.env`.
2. Set `SESSION_SECRET` in `.env` to a random value of at least 32 bytes (for
   example, generate one with `openssl rand -hex 32`).
3. Start the local PostgreSQL database:

   ```sh
   npm run db:up
   ```

4. Create the initial superadmin account:

   ```sh
   npm run admin:create-superadmin
   ```

   Enter the account email and a password of at least 12 characters when
   prompted. Password input is masked; only a bcrypt hash is stored. The
   bootstrap command will not overwrite an existing account.

5. In one terminal, start the API:

   ```sh
   npm run server:dev
   ```

6. In another terminal, start the frontend:

   ```sh
   npm run dev
   ```

The Express API listens on the port configured by `PORT` (default `3001`).
The Vite dev server proxies `/api` requests to that port. Visit `/login` to
sign in and `/dashboard` for the superadmin console. `GET /api/health` checks
the database connection.

Authentication uses PostgreSQL-backed sessions, HTTP-only `SameSite=Lax`
cookies, CSRF tokens, login rate limiting, Helmet security headers, and
parameterized database queries. Cookies are marked `Secure` when
`NODE_ENV=production`. Public account creation is disabled; provision accounts
through a trusted administrative process.

## Superadmin organization management

The **Organization management** sidebar module provides a protected directory
with search, status/country/plan filters, sorting, and pagination; account
profiles; and create/edit flows for organization details, owner and operational
contacts, and the initial plan. Tenant IDs are generated as UUIDs, and workspace
slugs are generated uniquely and remain immutable.

Each organization may have a PNG, JPEG, or WebP logo up to 2 MB, a primary
brand color, and an accent color. Logos are stored as binary organization
branding data in PostgreSQL, validated by their file signatures, and served
only through the superadmin-protected API. Organization changes and logo
changes are recorded in platform audit events.

The directory shows account metadata only; it does not expose project records,
form answers, feedback, or beneficiary information. New workspaces start in
`Pending setup`. Owner invitation delivery is not configured yet, so the
creation screen explicitly calls this out; invitations must use the approved
onboarding process until delivery is implemented. Lifecycle changes,
retention/closure workflows, and MFA enforcement are not part of this first
implementation.

## Superadmin Plans and Usage

The **Plans and usage** sidebar module provides a global plan catalog with
draft creation, version history, explicit activation, retirement, editable
feature entitlements, meter limits, warning thresholds, and per-meter handling
policy. Active plan changes are versioned; existing organization assignments
remain pinned to their selected version. Organization assignments record an
effective date, optional end date, change reason, actor, idempotency key, and
audit event. A future assignment is recorded as scheduled but is not activated
automatically yet.

Three tiered starter plans can be provisioned from the **Plans and usage**
module with the **Create level plans** action in the plan catalog header. The
same operation is available from the command line:

```sh
npm run db:seed-plans
```

This creates **Level 1 - Basic**, **Level 2 - Standard**, and **Level 3 -
Enterprise** as active plans (each with version 1, entitlements, and meter
limits). The seed is idempotent: plans with the same name are skipped, and
existing plans are never overwritten. Pass `-- --draft` to create them as
drafts for review, or `-- --email=<superadmin>` to choose the audit actor.

Usage events have an idempotent server-side recording helper at
`server/usage/record-event.js`, with aggregate, adjustment, override, and alert
storage added for the planned usage pipeline. The UI reports account-level
aggregates only and clearly indicates when none have been measured; project,
membership, submission, storage, and AI source systems plus aggregation and
reconciliation workers are not connected in this release. Limits and policies
are configuration metadata, not enforced by application services. Notifications,
the organization-owner view, MFA, approved usage-adjustment workflow, and
automated scheduled-plan activation remain future work. No payment pricing,
currency, or gateway assumptions are included.

## Platform staff directory and invitations

The **Platform user management** module is a separate internal staff directory;
it does not read or manage NGO workspace memberships. Superadmins can search,
filter, sort, inspect role capabilities and audit history, and invite staff
using the predefined assignable roles. Superadmin role invitations are blocked
until an independent second-person approval workflow exists. Invitations have
expiring random tokens, and only the token hash is stored. The token cannot be
read or consumed until a user completes the OIDC acceptance flow. Resending
creates a replacement invitation and invalidates the prior one.
Invitation creation, delivery, resend, expiry, and cancellation events are
recorded in an append-only audit table.

To send mail, configure `RESEND_API_KEY` and `RESEND_FROM_EMAIL` in the local
server environment using a sender identity verified with Resend. Set
`APP_BASE_URL` to the frontend origin used by invitation links, then restart the
API. Never commit the `.env` file or put the Resend key in frontend code. The
directory reports whether Resend is configured and delivery errors are shown
to the operator.

OIDC acceptance and MFA enforcement use the OpenID Connect Authorization Code
flow with PKCE, state, nonce, issuer/signature validation, and verified-email matching.
Invitation tokens are exchanged only by the server; only their hash is held in
the server-side session while sign-in is in progress. A token is consumed once
after the matching OIDC identity is verified. Existing superadmin accounts are
provisioned as active `platform_superadmin` identities by the OIDC migration
and must bind to the same verified work email on first OIDC sign-in. When OIDC
is configured, local password sign-in is disabled for platform access.

Configure the OIDC application as a confidential web client with the
Authorization Code flow and PKCE (`S256`). Register
`APP_BASE_URL/api/platform-auth/callback` as the exact redirect URI; if
`OIDC_REDIRECT_URI` is set, it must use the same origin as `APP_BASE_URL`.
The provider must return verified `email` and stable `sub` claims. Configure
the provider to require MFA for privileged platform users and emit a fresh
MFA indication in `amr` or `acr`. By default, privileged roles require
`amr` to include `mfa`; set `OIDC_MFA_AMR_VALUES` to the provider's MFA
method identifiers, or configure `OIDC_MFA_ACR_VALUES` with the provider's
assurance-level values. If neither claim matches, sign-in fails closed.
`OIDC_MAX_AUTH_AGE_SECONDS` defaults to 300 and accepts 60–900 seconds; sign-in
requests a recent authentication and rejects a missing or stale `auth_time`.

Set `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, and `OIDC_CLIENT_SECRET` in `.env`.
The optional redirect URI defaults to
`APP_BASE_URL/api/platform-auth/callback`. Restart the API after configuring
OIDC. `GET /api/platform-auth/config` reports non-secret setup status.
Platform sessions are server-side, checked against current account status and
role assignments on each request, and expire after 30 minutes. Platform
superadmin API requests also require a recent OIDC MFA verification. The
`/platform/console` page shows a staff member's assigned capabilities without
exposing NGO workspace content. OIDC provider MFA policy and claim mapping must
be completed by the identity-provider administrator before enabling staff
invitations.

Account role changes, suspension, reactivation, deactivation, session
revocation, and second-person approval are still outside this first
directory/invitation release. Superadmin role invitations remain unavailable
unless separately approved through the planned governance workflow.

The OIDC callback and acceptance endpoints are under `/api/platform-auth`;
staff sign-in is at `/platform/login`, and invited staff start from
`/platform/invitations/accept`.

Protected endpoints include `GET /api/v1/platform/users`,
`GET /api/v1/platform/users/:id`, `GET /api/v1/platform/users/:id/audit`,
`GET /api/v1/platform/roles`, `POST /api/v1/platform/users/invitations`,
`POST /api/v1/platform/users/:id/resend-invitation`, and
`POST /api/v1/platform/users/:id/cancel-invitation`. API startup applies the
platform-user database migration.

Stop PostgreSQL with `npm run db:down`. The database data is stored in the
`postgres_data` Docker volume and is preserved when the container is stopped.
