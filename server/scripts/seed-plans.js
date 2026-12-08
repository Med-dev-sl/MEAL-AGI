import { migrate } from '../db/migrate.js'
import { pool } from '../db/pool.js'
import { createLevelPlans } from '../plans/create-level-plans.js'

function actorEmailArgument() {
  const argument = process.argv.find((value) => value.startsWith('--email='))
  return argument ? argument.slice('--email='.length).trim().toLowerCase() : ''
}

async function findActor(client) {
  const email = actorEmailArgument()
  const { rows } = email
    ? await client.query(
        `SELECT id, email FROM users WHERE lower(email) = $1 AND role = 'superadmin'`,
        [email],
      )
    : await client.query(
        `SELECT id, email FROM users WHERE role = 'superadmin'
         ORDER BY (email LIKE '%@example.invalid') ASC, id ASC LIMIT 1`,
      )
  if (rows.length === 0) {
    throw new Error(
      email
        ? `No superadmin account found for ${email}.`
        : 'No superadmin account found. Run npm run admin:create-superadmin first, or pass --email=<address>.',
    )
  }
  return rows[0]
}

async function seed() {
  await migrate()
  const draft = process.argv.includes('--draft')
  const client = await pool.connect()

  try {
    await client.query('BEGIN')
    const actor = await findActor(client)
    const { created, skipped } = await createLevelPlans(client, actor.id, { draft })
    await client.query('COMMIT')

    process.stdout.write(`Seeded plans as superadmin ${actor.email}.\n`)
    for (const plan of created) {
      process.stdout.write(`  created: ${plan.name} (level ${plan.level}, ${plan.status})\n`)
    }
    for (const name of skipped) {
      process.stdout.write(`  skipped (already exists): ${name}\n`)
    }
    if (draft && created.length > 0) {
      process.stdout.write('Review and activate the drafts in the plan catalog.\n')
    }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

try {
  await seed()
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
} finally {
  await pool.end()
}
