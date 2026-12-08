import { randomUUID } from 'node:crypto'
import { planTiers } from './plan-tiers.js'

// Creates the three level plans for the given superadmin. Plans whose names
// already exist are skipped, so this is safe to run repeatedly.
export async function createLevelPlans(client, actorId, { draft = false } = {}) {
  const status = draft ? 'draft' : 'active'
  const created = []
  const skipped = []

  for (const tier of planTiers) {
    const planId = randomUUID()
    const versionId = randomUUID()
    const planResult = await client.query(
      `INSERT INTO plans (id, name, status, created_by)
       VALUES ($1, $2, 'draft', $3)
       ON CONFLICT (name) DO NOTHING
       RETURNING id`,
      [planId, tier.name, actorId],
    )
    if (planResult.rowCount === 0) {
      skipped.push(tier.name)
      continue
    }

    await client.query(
      `INSERT INTO plan_versions
         (id, plan_id, version, description, internal_notes, effective_from,
          status, entitlements_json, limits_json, created_by, activated_at)
       VALUES ($1, $2, 1, $3, $4, CURRENT_DATE, $5, $6::JSONB, $7::JSONB, $8, $9)`,
      [
        versionId,
        planId,
        tier.description,
        `Seeded level ${tier.level} starter tier.`,
        status,
        JSON.stringify(tier.entitlements),
        JSON.stringify(tier.limits),
        actorId,
        draft ? null : new Date(),
      ],
    )
    await client.query(
      `UPDATE plans
       SET status = $2, current_version_id = $3, updated_at = NOW()
       WHERE id = $1`,
      [planId, status, draft ? null : versionId],
    )
    await client.query(
      `INSERT INTO platform_audit_events
         (actor_id, action, resource_type, resource_id, request_id, after_metadata)
       VALUES ($1, 'plan.seeded', 'plan', $2, $3, $4)`,
      [
        actorId,
        planId,
        randomUUID(),
        { level: tier.level, name: tier.name, version: 1, status },
      ],
    )
    created.push({ id: planId, versionId, name: tier.name, level: tier.level, status })
  }

  return { created, skipped }
}
