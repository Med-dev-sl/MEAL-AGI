export async function getOrganizationPlanAccess(client, organizationId) {
  const { rows } = await client.query(
    `SELECT p.name AS "planName", pv.id AS "planVersionId",
        pv.version AS "planVersion",
        COALESCE(pv.entitlements_json, '{}'::JSONB) AS entitlements,
        COALESCE(pv.limits_json, '{}'::JSONB) AS limits
     FROM organization_plan_assignments a
     JOIN plan_versions pv ON pv.id = a.plan_version_id
     JOIN plans p ON p.id = pv.plan_id
     WHERE a.organization_id = $1 AND a.status = 'active'
       AND a.effective_from <= CURRENT_DATE
       AND (a.effective_to IS NULL OR a.effective_to >= CURRENT_DATE)
     ORDER BY a.effective_from DESC, a.id DESC
     LIMIT 1`,
    [organizationId],
  )

  return rows[0] ?? {
    planName: null,
    planVersionId: null,
    planVersion: null,
    entitlements: {},
    limits: {},
  }
}
