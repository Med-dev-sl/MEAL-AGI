# Meal AGI

## Local development

Requirements: Node.js and Docker with the Compose plugin.

1. Copy `.env.example` to `.env`.
2. Set `SESSION_SECRET` in `.env` to a random value of at least 32 bytes (for
   example, generate one with `openssl rand -hex 32`).

## Run the full stack with Docker Compose

Start PostgreSQL, the API, and the Vite frontend together:

```sh
docker compose up --build -d
```

The API applies database migrations during startup. Open
<http://localhost:5174> for the frontend; the API health check is available at
<http://localhost:3002/api/health>. These host ports avoid conflicts with the
standard local Vite and API ports. Only the API container receives `.env`
values, and the API connects to the Compose database service.

Check service status and logs with:

```sh
docker compose ps
docker compose logs -f frontend api db
```

Stop the services with `docker compose down`. The `postgres_data` volume is
preserved. Rebuild the containers after changing source code with
`docker compose up --build -d`.

The following non-container workflow is also available for local development:

1. Start the local PostgreSQL database:

   ```sh
   npm run db:up
   ```

2. Create the initial superadmin account:

   ```sh
   npm run admin:create-superadmin
   ```

   Enter the superadmin email when prompted. The bootstrap command will not
   overwrite an existing account.

3. In one terminal, start the API:

   ```sh
   npm run server:dev
   ```

4. In another terminal, start the frontend:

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

All sign-ins use an email address and password. Passwords are hashed with
Node.js `scrypt` and are never stored in plaintext.
New NGO accounts receive a temporary password based on the first four
alphanumeric characters of the organization slug and the current year. They
must choose a different password before entering the workspace.

## Superadmin organization management

The **Organization management** sidebar module provides a protected directory
with search, status/country/plan filters, sorting, and pagination; account
profiles; and create/edit flows for organization details, owner and operational
contacts, and the initial plan. Tenant IDs are generated as UUIDs, and workspace
slugs are generated uniquely and remain immutable.

Each organization may have a PNG, JPEG, or WebP logo up to 2 MB, a primary
brand color, and an accent color. Logos are stored as binary organization
branding data in PostgreSQL, validated by their file signatures, and served
only through the superadmin-protected API. Organization changes, logo changes,
and owner/operational contact invitations are recorded in platform audit events.

The directory shows account metadata only; it does not expose project records,
form answers, feedback, or beneficiary information. New workspaces start in
`Pending setup`. When Resend is configured, creation sends separate invitations
to the owner and operational contact; each recipient verifies the invited email
with a single-use code before an `admin` or `member` account is provisioned.
Invitations expire after 72 hours and can be resent from the organization
profile. Delivery failures are shown to the superadmin and can be retried.
Existing NGO accounts can sign in directly; platform-staff or superadmin email
conflicts are rejected rather than promoted into an NGO account. Lifecycle
changes, retention/closure workflows, and MFA enforcement are not part of this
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
On the deployed platform, a superadmin can create the tiers from the catalog
header. Organization setup requires selecting an active plan version and pins
that version to the organization; subsequent plan changes go through
Organization assignments so they remain dated and audited. The AI assistant is
the only currently connected feature entitlement enforced by application
services. Other catalog entitlements do not enable modules that are not yet
connected, and usage limits remain configuration metadata rather than enforced
quotas. Legacy assignments without a plan version fail closed for entitlement
checks and should be reassigned from Organization assignments.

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

## Platform support access

The **Support access** module is a Phase 1, metadata-only support workflow for
superadmins and staff with `platform.support_access.request`. Every request
records a support ticket reference, organization, issue category, purpose,
requester identity, read-only metadata scope, and an automatic 30-minute
expiry. A requester can view their organization account status, plan, and
usage aggregates during that window, then close the request early. Searches,
metadata views, denied access, request creation, and closure are stored in a
separate append-only support access event log. Platform auditors with
`platform.audit.read` can read that log through the platform support API.

This phase does not access organization contacts, branding/logo data, forms,
submissions, beneficiary information, restricted feedback, files, or other
tenant content. NGO approval, grant/revocation workflows, active-session
banners, per-user NGO membership management, and resource-scoped content access
remain deferred. The NGO workspace dashboard uses the signed-in user's email
matched against that organization's owner or operational contact. The support
workflow is not impersonation and does not change the operator's tenant
identity.

## Platform staff directory and invitations

The **Platform user management** module is a separate internal staff directory;
it does not read or manage NGO workspace memberships. Superadmins can search,
filter, sort, inspect role capabilities and audit history, and invite staff
using the predefined assignable roles. Superadmin role invitations are blocked
until an independent second-person approval workflow exists. Invitations have
expiring random tokens, and only the token hash is stored. Invitees verify their
email with a one-time code to activate their account. Resending creates a
replacement invitation and invalidates the prior one.
Invitation creation, delivery, resend, expiry, and cancellation events are
recorded in an append-only audit table.

Set `APP_BASE_URL` to the frontend origin used by invitation links, then
restart the API. Never commit the `.env` file. Invitations are accepted through
a password setup link.

Platform sessions are server-side, checked against current account status and
role assignments on each request, and expire after 30 minutes. The
`/platform/console` page shows a staff member's assigned capabilities without
exposing NGO workspace content. Email verification is the only sign-in factor,
including for privileged roles.

Account role changes, suspension, reactivation, deactivation, session
revocation, and second-person approval are still outside this first
directory/invitation release. Superadmin role invitations remain unavailable
unless separately approved through the planned governance workflow.

Email-code sign-in is at `/login` (also available from `/platform/login`), and
invited staff start from `/platform/invitations/accept`.

Protected endpoints include `GET /api/v1/platform/users`,
`GET /api/v1/platform/users/:id`, `GET /api/v1/platform/users/:id/audit`,
`GET /api/v1/platform/roles`, `POST /api/v1/platform/users/invitations`,
`POST /api/v1/platform/users/:id/resend-invitation`, and
`POST /api/v1/platform/users/:id/cancel-invitation`. API startup applies the
platform-user database migration.

## System health

The **System health** module is the superadmin operations view for service
availability, latency, queues, integrations, incidents, and maintenance. It is
mounted at `/api/v1/platform/health` and is exposed in the dashboard under
**System health**.

Health data comes from live application checks wherever a source exists:

- Web/API state and rolling 15-minute latency percentiles and 5xx error rate
  from in-process request metrics.
- PostgreSQL connectivity, query latency, database size, and connection-pool
  saturation.
- Audit-pipeline write verification using a rolled-back probe event, plus the
  age of the latest audit event.
- Email/invitation provider configuration.
- Enabled component inventory, threshold rules, alerts, incidents, and
  maintenance windows from the `health_*`, `alerts`, `incidents`, and
  `maintenance_windows` tables.

Components without a connected telemetry source are reported as **Unknown**,
never as healthy. In the current release that includes background queues and
workers, submission processing, OIDC identity, object storage, backups, mobile
sync, and the AI provider. Unknown critical components raise a high-severity
telemetry-gap alert so the gap stays visible. Connect the corresponding
worker/queue, storage, OIDC, backup, mobile, and AI telemetry before treating
the platform as fully monitored.

Permissions are `platform.health.read`, `platform.health.diagnostics.read`,
`platform.alerts.manage`, `platform.incidents.manage`,
`platform.maintenance.manage`, and `platform.health.actions.execute`. The
`platform_superadmin` role receives all of them; security auditors and
read-only platform roles receive health read access.

Operators can search alerts, acknowledge or resolve them, assign them to
themselves, and link them to incidents. Incidents carry an owner, status,
affected components, customer impact summary, internal notes, and an append-only
timeline. Maintenance windows keep the customer-facing message separate from
internal notes and temporarily override affected component state.

Diagnostic exports contain aggregate metrics and sanitized operational metadata
only; request/response bodies, cookies, tokens, MFA values, form answers,
uploaded content, and incident internal notes are excluded. A correlation-ID
lookup returns audit metadata for one request. The export is stored for 24 hours
and the creation is audited.

This release deliberately does not expose arbitrary SQL, shell access, direct
database writes, unrestricted log downloads, tenant content, impersonation, or
bulk job replay. `POST /health/actions/:id/execute` rejects every action type
until allowlisted, idempotent remediation is reviewed and enabled.

Every alert acknowledgment, incident change, maintenance change, diagnostic
export, and rejected action writes an append-only platform security event, so
the changes also appear in **Security and audit**.

## Integrations and AI settings

The **Integrations and AI settings** module is permission-gated and available
from the superadmin dashboard and the platform staff console. It separates
provider configuration, AI model/policy/prompt governance, independent
high-risk change approval, aggregate usage, and change history. Stored
credentials are secret-manager references only; secret values are never
accepted by these APIs or returned to the browser. Provider endpoints are
restricted to seeded allowlisted domains, and connection scopes are checked
against the provider catalogue.

Development uses the host-installed Ollama service through
`http://host.docker.internal:11434`; migration `014_local_ollama_inference`
registers `qwen2.5:0.5b` as a development model. The Ollama connection check
requests only the local `/api/tags` endpoint. Other providers still use
configuration preflight because managed-secret resolution is not connected.

The organization-owner workflow at `/organization/ai-assistant` supports
summaries and draft findings from manually submitted approved narrative. Before
each inference, the API checks owner identity, workspace opt-in and current
consent, plan entitlement, active platform policy, approved model and active
provider connection. The API does not save submitted text or generated output;
it records usage metadata only. Owners must attest that text excludes direct
identifiers, safeguarding cases, restricted feedback, and authentication data.
This is an attestation, not automatic content classification. Results are
drafts and require human review. Organization owners can also open an AI drafts
section within a project profile to start with that project's purpose,
description, objectives, and expected outcomes. The narrative can be reviewed
and edited before submission; generated output is not saved to the project.
Local Ollama is development-only; production requires an approved production
model and connection.

Safeguarding, restricted feedback, direct identifiers, and authentication
data remain excluded; provider training on NGO data is prohibited; AI output
requires human review. Organization opt-in defaults off. High-risk production
changes require a second platform approver, with a time-limited email
re-verification for sensitive activation controls. This is not MFA. OIDC and
MFA configuration are not provided by this module.

## NGO workspace dashboard

Signing in with an NGO `admin` or `member` account redirects to `/workspace`.
Access is limited to organizations where the account's verified work email
matches an owner or operational contact. The dashboard can show organization
status, plan and entitlements, and the latest available usage aggregates. A
missing aggregate is shown as unmeasured rather than as zero. The organization
owner can open the existing AI-assisted narrative review workflow.
The workspace also displays the organization logo, display and legal names,
country, owner and operational contacts, and primary/accent colors configured
by the superadmin. Logo bytes are served through an authenticated endpoint
scoped to the signed-in contact's organization.

When a superadmin creates an organization, MEAL AGI immediately provisions
login accounts for its owner and operational contact. Temporary credentials are
shown once in a copyable superadmin modal; users must change the temporary
password before accessing the workspace. The organization is active immediately,
and its contacts are added as active workspace members so they can be assigned
to projects. Existing pending-setup organizations are activated by migration.
NGO access does not require invitation acceptance. Superadmins can archive an
organization from its profile; archival closes workspace access while retaining
organization data, audit history, and contact login accounts. Archived
organizations can be reopened, restoring their status from immediately before
archival. Superadmins can reset an organization's contact login password from
its profile; the one-time temporary password is shown for copying, and the
account holder must change it before workspace access.

Project management, form/submission processing, indicator reporting, and
feedback workflows are available in the NGO workspace and are stored as
organization-scoped records. The workspace includes project management; an
online form builder and submission review; indicator tracking; confidential
feedback; learning reviews and follow-up actions; people and partner
directories; count summaries and fixed CSV exports; organization profile and
brand-color settings; and audit history. The existing AI assistant remains
available to organization owners when enabled by the assigned plan, including
contextual summary and finding drafts in the project profile.

Workspace form authors can organize and reorder questions, configure field
validation and indicator links, and preview the collector form before saving.
The field app groups its server-assigned forms by project and remains
collection-only; it does not create or edit forms.

The assigned plan gates form creation/submissions, indicator dashboards, CSV
exports, and AI access through their respective entitlements. Workspace owners
can manage records, settings, people, audit history, and exports. Members can
submit published forms and see their own submissions and feedback; the People
directory, settings, audit history, and exports are owner-only. Organization
records and routes are tenant-scoped to the signed-in contact's organization.

The web workspace collects submissions online. The Expo field app in
`apps/field` supports email-code sign-in, assigned forms, encrypted local
drafts for assignments explicitly enabled for offline use, and idempotent
receipt-based sync. Offline caching is limited to standard-sensitivity forms.
The field app requires an iOS or Android native development/production build
with SQLCipher enabled; Expo Go is not supported.
NGO narrative reports are created in the web workspace Reports module described
below, not in the field app.
People and partners are directory records, not account invitations. Logo
changes and contact management remain with the platform administrator. The
organization contact-email check remains an entry point; active workspace
memberships also permit access for accounts assigned to that organization.

The Projects module provides a searchable, paginated portfolio; draft project
setup with unique project codes and required manager/date/country/location
checks; profile summaries; team and partner assignments; linked module counts;
status transitions with reasons, impact warnings, and audit history; and
manual location labels/coordinates with exact or approximate precision.
Project users see assigned projects and project-linked records, while
organization administrators can manage the full portfolio. MEAL administrators
can work across projects. Project codes are locked after activation except for
an audited correction.

Project team assignments can currently be made only to existing NGO workspace
accounts. This release does not provide project-user invitation delivery or
partner-user login accounts; partners are organization directory records
assigned to projects. The interactive map and place search are deferred until
an approved commercial or self-hosted OSM-derived provider is configured.
Location data can be entered manually; no location query is sent to a third
party. The status confirmation asks users to check for unsynchronized
field-device data; managers must verify field-app queues before closing a
project.

Run the mobile field app from its package directory:

```sh
cd apps/field
npm install
EXPO_PUBLIC_API_URL=https://meal-agi-api.onrender.com npm run ios
```

Use `npm run android` for Android. The first run builds the native app and
requires the platform toolchain (Xcode for iOS, Android Studio/SDK for Android).
`npm start` serves JavaScript to the installed development client. Do not use
Expo Go: it does not include this app's SQLCipher-enabled SQLite build.
Before release, apply database migration 023 and validate encrypted storage,
offline capture, and sync receipts on physical iOS and Android devices.

### NGO reports module

The Reports module in the NGO workspace provides a searchable report library,
role-based review, versioned templates, background exports, and optional
AI-assisted drafting. Workspace owners (organization and MEAL administrators),
project managers, report authors, reviewers, and read-only viewers see reports
for projects they are authorized to access.

Built-in starter templates cover monthly learning briefs, project progress
reports, and indicator summaries. Workspace owners can copy a starter template
and customize its sections, permitted evidence source types, and ordering.
Template changes save a new version; existing reports keep the template version
recorded when they were created. Reports capture the selected evidence snapshot
and its source update dates, and flag stale source records.

Reports follow a `draft → in review → approved` lifecycle, with `returned` and
`archived` states. A reviewer other than the author records a review decision
and comments. Editing an approved report creates a new draft version instead of
overwriting the approved version, so approved exports remain reproducible. All
report creation, submission, review decisions, approvals, archiving, template
customization, and export events are written to workspace audit history.

When the assigned plan includes `advanced_exports`, the Export center generates
approved report snapshots as PDF, editable DOCX, or CSV, and indicator tables
or other authorized workspace record tables as CSV or XLSX. Exports run as
background jobs with progress, failure, and retry states, expire after 24
hours, and recheck workspace permissions and plan entitlement when downloaded.
The preview lists included fields and warnings before queueing. Allowed fields
are whitelisted per table; restricted feedback narratives, safeguarding
details, direct identifiers, raw submission answers, internal review comments,
and small-cell aggregations are excluded. Data table exports are capped at
10,000 rows per selection and record requester, scope, format, timestamp, job
status, and download events. Migration `028_ngo_report_exports` adds the export
job store; migration `027_ngo_reporting` adds report templates, reports,
immutable versions, and reviews.

Optional AI drafting is available inside the report editor when the workspace
plan includes AI-assisted draft briefs and the existing organization AI policy,
opt-in, provider, and owner checks pass. The author confirms the section
contains only approved narrative and aggregate evidence; the AI produces a
labeled draft with source notes that the author can edit, insert, or discard.
AI drafting cannot submit, approve, publish, or send a report, and manual
reporting works when AI is disabled or unavailable.

### Python analytics API (standalone)

`analytics-api/` contains a standalone Python/FastAPI analytics service backed
by Ollama. It analyzes project-scoped statistical and qualitative data,
maintains per-project analysis memory (change detection, not fine-tuning),
runs pure-numpy predictive forecasting and ML (backtested time-series and
indicator forecasts, qualitative volume/sentiment/theme trend forecasts,
TF-IDF category prediction and k-means clustering), returns
KPI/chart/table dashboard specifications, and renders a standalone offline
interactive HTML dashboard. AI-assisted themes/briefs and forecast/ML outputs
are reviewable estimates; restricted/confidential qualitative records and direct
identifier patterns are filtered before analysis, AI calls, or ML features.

It is not wired into the Node/React app yet. See `analytics-api/README.md` for
local setup, environment variables, endpoints, privacy controls, Docker, and
future integration guidance. Keep its internal API key server-side only.

## Deployment: Vercel frontend + Render API

The frontend is a static Vite build, and the API is a Node/Express service with
PostgreSQL. The recommended split deployment keeps browser requests same-origin:
Vercel serves the frontend and proxies `/api/*` to Render. This avoids CORS and
third-party-cookie problems with the session and CSRF cookies.

### 1. Deploy the API and database on Render

The repository includes `render.yaml`, which defines a Node web service and a
PostgreSQL database. In Render, choose **New → Blueprint**, select the
repository, and apply the blueprint. If you prefer manual setup, create a
PostgreSQL instance and a Web Service with:

- Runtime: Node (Node 22; see `.nvmrc`)
- Build command: `npm ci --omit=dev`
- Start command: `npm start`
- Health check path: `/api/health`

Set these environment variables on the web service:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `DATABASE_URL` | Render PostgreSQL **internal** connection string |
| `SESSION_SECRET` | At least 32 random bytes, e.g. `openssl rand -hex 32` |
| `APP_BASE_URL` | The Vercel production URL, e.g. `https://meal-agi.vercel.app` |
| `BOOTSTRAP_SUPERADMIN_EMAIL` | Email for the first superadmin; created once on startup when no superadmin exists |

Database migrations run automatically when the service starts. Set
`BOOTSTRAP_SUPERADMIN_EMAIL` to the sign-in address before the first deploy, or
open the Render **Shell** and create the first superadmin manually:

```sh
npm run admin:create-superadmin
# or without an interactive terminal:
SUPERADMIN_EMAIL=you@example.org npm run admin:create-superadmin
```

Sign-in codes are only sent for addresses that already exist in `users` or
`platform_users`; an unknown address returns the same generic message without
sending an email. If a known address receives nothing, confirm the Resend domain
is verified and check Resend → Emails for a bounce or suppression.

Optionally seed the three level plans:

```sh
npm run db:seed-plans
```

Confirm the API is healthy at `https://<service>.onrender.com/api/health`.

### 2. Deploy the frontend on Vercel

1. Import the repository in Vercel.
2. Framework preset: **Vite**; build command `npm run build`; output directory
   `dist`.
3. Edit `vercel.json` and replace
   `REPLACE-WITH-YOUR-RENDER-SERVICE.onrender.com` with the real Render host
   from step 1.
4. Deploy.

`vercel.json` contains two rewrites:

- `/api/:path*` → the Render API, so the browser keeps talking to the Vercel
  origin and cookies remain first-party.
- `/(.*)` → `/index.html`, so client-side routes such as `/login` and
  `/dashboard` load correctly.

No CORS configuration or frontend API URL environment variable is required.
After Vercel assigns the final domain, set `APP_BASE_URL` on Render to that exact
HTTPS origin and redeploy the API so invitation links and email flows point to
the frontend.

### Production notes

- Render free web services spin down when idle, so the first request after idle
  may be slow. Use a paid instance for production.
- Render’s free PostgreSQL plan is time-limited. Use a paid database for
  production data.
- Keep `DATABASE_URL` and `SESSION_SECRET` only in Render’s
  environment settings. Never expose them through Vite variables.
- The API listens on `0.0.0.0` and trusts one reverse-proxy hop in production so
  secure cookies and rate limiting work behind Render/Vercel.

Stop PostgreSQL with `npm run db:down`. The database data is stored in the
`postgres_data` Docker volume and is preserved when the container is stopped.
