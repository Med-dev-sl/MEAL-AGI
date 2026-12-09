import { pool } from '../db/pool.js'

export async function loadOrganizationWorkspaces(actor) {
  if (
    !actor?.legacyUserId ||
    !actor.email ||
    actor.isSuperadmin ||
    actor.platformUserId
  ) {
    return { workspaces: [] }
  }

  const { rows } = await pool.query(
    `WITH workspace_access AS (
       SELECT DISTINCT ON (o.id)
           o.id, COALESCE(c.contact_type, 'member') AS "contactType",
           c.name AS "contactName", u.email AS "contactEmail",
           membership.role AS "workspaceRole"
       FROM users u
       JOIN organizations o
         ON EXISTS (
           SELECT 1 FROM organization_contacts contact
           WHERE contact.organization_id = o.id
             AND LOWER(contact.email) = LOWER(u.email)
             AND contact.contact_type IN ('owner', 'operational')
         )
         OR EXISTS (
           SELECT 1 FROM organization_workspace_members member
           WHERE member.organization_id = o.id AND member.user_id = u.id
             AND member.status = 'active'
         )
       LEFT JOIN organization_contacts c
         ON c.organization_id = o.id AND LOWER(c.email) = LOWER(u.email)
        AND c.contact_type IN ('owner', 'operational')
       LEFT JOIN organization_workspace_members membership
         ON membership.organization_id = o.id AND membership.user_id = u.id
        AND membership.status = 'active'
       WHERE u.id = $1 AND LOWER(u.email) = LOWER($2)
         AND u.role IN ('admin', 'member')
       ORDER BY o.id, (c.contact_type = 'owner') DESC,
         (membership.role = 'organization_admin') DESC
     )
     SELECT o.id::TEXT AS id, o.slug, o.display_name AS "displayName",
         o.legal_name AS "legalName", o.country, o.status,
         o.created_at AS "createdAt", o.updated_at AS "updatedAt",
         access."contactType", access."contactName", access."contactEmail",
         access."workspaceRole",
         owner.name AS "ownerName", owner.email AS "ownerEmail",
         operational.name AS "operationalContactName",
         operational.email AS "operationalContactEmail",
         COALESCE(branding.primary_color, '#43266B') AS "primaryColor",
         COALESCE(branding.accent_color, '#DF896C') AS "accentColor",
         branding.logo_updated_at AS "logoUpdatedAt",
         (branding.logo_data IS NOT NULL) AS "hasLogo",
         plan."planName", plan."planVersion", plan."planDescription",
         plan."planVersionId", plan."planStatus",
         plan."effectiveFrom", plan."effectiveTo",
         COALESCE(plan.entitlements, '{}'::JSONB) AS entitlements,
         COALESCE(plan.limits, '{}'::JSONB) AS limits,
         usage.metrics AS usage,
         COALESCE(ai.enabled, FALSE) AS "aiOptedIn",
         ai_usage."jobsLast30Days" AS "aiJobsLast30Days",
         ai_usage."latestJobAt" AS "latestAiJobAt"
     FROM workspace_access access
     JOIN organizations o ON o.id = access.id
     LEFT JOIN organization_contacts owner
       ON owner.organization_id = o.id AND owner.contact_type = 'owner'
     LEFT JOIN organization_contacts operational
       ON operational.organization_id = o.id AND operational.contact_type = 'operational'
     LEFT JOIN organization_branding branding ON branding.organization_id = o.id
     LEFT JOIN LATERAL (
       SELECT COALESCE(p.name, a.plan_name) AS "planName",
           pv.id::TEXT AS "planVersionId",
           pv.version AS "planVersion", pv.description AS "planDescription",
           a.status AS "planStatus", a.effective_from AS "effectiveFrom",
           a.effective_to AS "effectiveTo",
           pv.entitlements_json AS entitlements, pv.limits_json AS limits
       FROM organization_plan_assignments a
       LEFT JOIN plan_versions pv ON pv.id = a.plan_version_id
       LEFT JOIN plans p ON p.id = pv.plan_id
       WHERE a.organization_id = o.id AND a.status = 'active'
         AND a.effective_from <= CURRENT_DATE
         AND (a.effective_to IS NULL OR a.effective_to >= CURRENT_DATE)
       ORDER BY a.effective_from DESC, a.id DESC
       LIMIT 1
     ) plan ON TRUE
     LEFT JOIN LATERAL (
       SELECT jsonb_object_agg(
           latest.meter_key,
           jsonb_build_object(
             'quantity', latest.quantity,
             'periodStart', latest.period_start,
             'periodEnd', latest.period_end,
             'measuredAt', latest.measured_at
           )
         ) AS metrics
       FROM (
         SELECT DISTINCT ON (ua.meter_key) ua.meter_key, ua.quantity,
             ua.period_start, ua.period_end, ua.measured_at
         FROM usage_aggregates ua
         WHERE ua.organization_id = o.id
         ORDER BY ua.meter_key, ua.period_start DESC, ua.measured_at DESC
       ) latest
     ) usage ON TRUE
     LEFT JOIN ai_org_settings ai ON ai.organization_id = o.id
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::INT AS "jobsLast30Days", MAX(occurred_at) AS "latestJobAt"
       FROM ai_usage_events
       WHERE organization_id = o.id
         AND occurred_at >= NOW() - INTERVAL '30 days'
     ) ai_usage ON TRUE
     ORDER BY o.display_name, o.id`,
    [actor.legacyUserId, actor.email],
  )

  return {
    generatedAt: new Date().toISOString(),
    workspaces: rows,
  }
}
