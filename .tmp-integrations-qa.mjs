import { createHmac, randomUUID } from 'node:crypto'
import { pool } from './server/db/pool.js'
import { sessionSecret } from './server/config.js'
import { hashEmailCode } from './server/auth/email-code.js'
import { evaluateAiAccess } from './server/integrations/service.js'

const base = 'http://127.0.0.1:3002'
const stamp = Date.now()
const results = []
const failures = []

function check(name, condition, detail = '') {
  results.push({ name, ok: Boolean(condition), detail })
  if (!condition) failures.push(`${name}${detail ? ` — ${detail}` : ''}`)
}

function sign(sid) {
  const signature = createHmac('sha256', sessionSecret)
    .update(sid)
    .digest('base64')
    .replace(/=+$/, '')
  return `${sid}.${signature}`
}

async function createSession({ platformUserId, csrfToken }) {
  const sid = randomUUID()
  const sess = {
    cookie: {
      originalMaxAge: 8 * 60 * 60 * 1000,
      expires: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
      secure: false,
      httpOnly: true,
      path: '/',
      sameSite: 'lax',
    },
    ...(platformUserId ? { platformUserId } : {}),
    csrfToken,
  }
  await pool.query(
    `INSERT INTO user_sessions (sid, sess, expire)
     VALUES ($1, $2::JSON, $3)`,
    [sid, JSON.stringify(sess), new Date(Date.now() + 8 * 60 * 60 * 1000)],
  )
  return `meal.sid=${encodeURIComponent(`s:${sign(sid)}`)}`
}

async function call(cookie, method, path, { body, idempotency } = {}) {
  const headers = { cookie }
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (idempotency) headers['idempotency-key'] = idempotency
  if (method !== 'GET') {
    const csrfResponse = await fetch(`${base}/api/auth/csrf`, { headers: { cookie } })
    const csrf = await csrfResponse.json()
    headers['x-csrf-token'] = csrf.csrfToken
  }
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let json = null
  try {
    json = await response.json()
  } catch {
    json = null
  }
  return { status: response.status, body: json }
}

async function verifyStepUp(cookie, platformUserId, email) {
  const challengeId = randomUUID()
  const code = '246810'
  await pool.query(
    `INSERT INTO platform_step_up_challenges
      (id, platform_user_id, scope, email, code_hash, expires_at)
     VALUES ($1, $2, 'integrations', $3, $4, NOW() + INTERVAL '10 minutes')`,
    [challengeId, platformUserId, email, hashEmailCode(challengeId, email.toLowerCase(), code)],
  )
  const verified = await call(cookie, 'POST', '/api/v1/platform/integrations/step-up/verify', {
    body: { challengeId, code },
  })
  check('step-up verify succeeds', verified.status === 200 && verified.body?.verified === true, `${verified.status}`)
}

async function main() {
  const superadmin = (
    await pool.query(
      `SELECT id::TEXT AS id, work_email AS email, legacy_user_id FROM platform_users
       WHERE work_email = 'mohamedsallu.sl@gmail.com' LIMIT 1`,
    )
  ).rows[0]
  const approverId = randomUUID()
  const approverEmail = `qa-ai-approver-${stamp}@example.invalid`
  await pool.query(
    `INSERT INTO platform_users (id, work_email, display_name, status)
     VALUES ($1, $2, 'QA AI Approver', 'active')`,
    [approverId, approverEmail],
  )
  await pool.query(
    `INSERT INTO platform_user_roles (user_id, role_key, assigned_by)
     VALUES ($1, 'security_approver', $2)`,
    [approverId, superadmin.legacy_user_id],
  )

  const adminCookie = await createSession({
    platformUserId: superadmin.id,
    csrfToken: randomUUID().replace(/-/g, ''),
  })
  const approverCookie = await createSession({
    platformUserId: approverId,
    csrfToken: randomUUID().replace(/-/g, ''),
  })

  const access = await call(adminCookie, 'GET', '/api/v1/platform/integrations')
  check('integration list loads', access.status === 200, `${access.status}`)
  check(
    'seeded providers include AI and email',
    (access.body?.providers ?? []).some((p) => p.providerKey === 'openai') &&
      (access.body?.providers ?? []).some((p) => p.providerKey === 'resend'),
  )
  check(
    'read-only providers are marked non-manageable',
    (access.body?.providers ?? []).some((p) => p.providerKey === 'oidc' && !p.manageable),
  )

  const state = await call(adminCookie, 'GET', '/api/v1/platform/ai/state')
  check('AI state loads', state.status === 200 && state.body?.activePolicy?.version >= 1, `${state.status}`)

  // Read-only provider cannot be configured.
  const readOnly = await call(adminCookie, 'POST', '/api/v1/platform/integrations', {
    idempotency: `qa-readonly-${stamp}`,
    body: {
      providerKey: 'oidc',
      environment: 'staging',
      displayName: 'OIDC test',
      authMethod: 'oidc',
      endpointUrl: 'https://login.microsoftonline.com',
      region: 'global',
      scopes: ['openid'],
    },
  })
  check('read-only provider rejected', readOnly.status === 409, `${readOnly.status}`)

  // SSRF endpoint is rejected.
  const ssrf = await call(adminCookie, 'POST', '/api/v1/platform/integrations', {
    idempotency: `qa-ssrf-${stamp}`,
    body: {
      providerKey: 'openai',
      environment: 'staging',
      displayName: 'Evil endpoint',
      authMethod: 'api_key',
      endpointUrl: 'https://127.0.0.1/v1',
      region: 'us',
      secretRef: { provider: 'vault', secretId: 'qa/evil' },
      scopes: ['ai.inference'],
    },
  })
  check('arbitrary endpoint rejected', ssrf.status === 400, `${ssrf.status}`)

  // Create a staging connection with a secret reference.
  const created = await call(adminCookie, 'POST', '/api/v1/platform/integrations', {
    idempotency: `qa-create-${stamp}`,
    body: {
      providerKey: 'openai',
      environment: 'staging',
      displayName: 'OpenAI staging QA',
      authMethod: 'api_key',
      endpointUrl: 'https://api.openai.com/v1',
      region: 'us',
      config: { timeoutSeconds: 15, maxRetries: 1 },
      secretRef: { provider: 'vault', secretId: 'qa/openai/staging', version: '3' },
      scopes: ['ai.inference', 'ai.models.read'],
    },
  })
  check('draft connection created', created.status === 201, `${created.status} ${created.body?.error ?? ''}`)
  check('secret is reference-only', created.body?.connection?.secretRef?.secretId === 'qa/openai/staging' && !('secretValue' in (created.body?.connection ?? {})))
  const stagingId = created.body?.connection?.id

  const tested = await call(adminCookie, 'POST', `/api/v1/platform/integrations/${stagingId}/test`, {
    idempotency: `qa-test-${stamp}`,
  })
  check('preflight test passes', tested.status === 200 && tested.body?.test?.result === 'passed', `${tested.status} ${tested.body?.test?.code ?? ''}`)
  check('test is sanitized preflight', tested.body?.test?.mode === 'preflight' && !JSON.stringify(tested.body?.test ?? {}).includes('qa/openai/staging'))

  const activated = await call(adminCookie, 'POST', `/api/v1/platform/integrations/${stagingId}/activate`, {
    idempotency: `qa-activate-${stamp}`,
  })
  check('staging activation succeeds without approval', activated.status === 200 && activated.body?.connection?.status === 'active', `${activated.status} ${activated.body?.error ?? ''}`)

  await verifyStepUp(adminCookie, superadmin.id, superadmin.email)

  const prodList = (await call(adminCookie, 'GET', '/api/v1/platform/integrations?environment=production')).body
  const prodConnection = (prodList.providers ?? [])
    .find((p) => p.providerKey === 'openai')
    ?.connections.find((c) => c.environment === 'production')
  check('production seed connection found', Boolean(prodConnection?.id))

  const patched = await call(adminCookie, 'PATCH', `/api/v1/platform/integrations/${prodConnection.id}`, {
    idempotency: `qa-prod-patch-${stamp}`,
    body: {
      secretRef: { provider: 'aws_secrets_manager', secretId: 'qa/openai/prod', version: '7' },
      config: { timeoutSeconds: 20, maxRetries: 2 },
    },
  })
  check('production draft configured with step-up', patched.status === 200, `${patched.status} ${patched.body?.error ?? ''}`)

  const prodTest = await call(adminCookie, 'POST', `/api/v1/platform/integrations/${prodConnection.id}/test`, {
    idempotency: `qa-prod-test-${stamp}`,
  })
  check('production preflight passes', prodTest.status === 200 && prodTest.body?.test?.result === 'passed', `${prodTest.status}`)

  const prodActivate = await call(adminCookie, 'POST', `/api/v1/platform/integrations/${prodConnection.id}/activate`, {
    idempotency: `qa-prod-activate-${stamp}`,
    body: { reason: 'Activate the production AI inference connection after preflight review.' },
  })
  check('production activation requires approval', prodActivate.status === 200 && prodActivate.body?.approvalRequired === true, `${prodActivate.status} ${prodActivate.body?.error ?? ''}`)
  const connectionChangeId = prodActivate.body?.changeRequest?.id
  check('production activation creates a change request', Boolean(connectionChangeId))

  const selfApprove = await call(adminCookie, 'POST', `/api/v1/platform/integrations/change-requests/${connectionChangeId}/approve`, {
    idempotency: `qa-self-approve-${stamp}`,
    body: { reason: 'Attempted self approval for QA verification.' },
  })
  check('self approval rejected', selfApprove.status === 403, `${selfApprove.status}`)

  const approvedConnection = await call(approverCookie, 'POST', `/api/v1/platform/integrations/change-requests/${connectionChangeId}/approve`, {
    idempotency: `qa-approve-conn-${stamp}`,
    body: { reason: 'Independent security approval for QA verification.' },
  })
  check('second person approves production connection', approvedConnection.status === 200 && approvedConnection.body?.change?.status === 'validated', `${approvedConnection.status} ${approvedConnection.body?.error ?? ''}`)

  const activatedConnection = await call(adminCookie, 'POST', `/api/v1/platform/integrations/change-requests/${connectionChangeId}/activate`, {
    idempotency: `qa-activate-conn-${stamp}`,
  })
  check('approved production connection activates', activatedConnection.status === 200 && activatedConnection.body?.change?.status === 'active', `${activatedConnection.status} ${activatedConnection.body?.error ?? ''}`)

  // AI model registration and approval.
  const modelKey = `gpt-qa-${stamp}`
  const modelDraft = await call(adminCookie, 'POST', '/api/v1/platform/ai/providers', {
    idempotency: `qa-model-${stamp}`,
    body: {
      providerKey: 'openai',
      environment: 'production',
      modelKey,
      displayName: `GPT QA ${stamp}`,
      region: 'us',
      taskTypes: ['review_summary', 'draft_finding'],
      dataClasses: ['project_metadata', 'approved_narrative', 'indicator_values'],
      contextLimit: 128000,
      outputLimit: 4096,
      retentionProfile: 'no_training_no_retention',
      trainingTerms: 'no_training',
      reason: 'Register an approved model for QA verification of the AI registry.',
    },
  })
  check('model registration requires approval', modelDraft.status === 201 && modelDraft.body?.model?.status === 'pending_approval', `${modelDraft.status} ${modelDraft.body?.error ?? ''}`)
  const modelChangeId = modelDraft.body?.changeRequest?.id
  const modelId = modelDraft.body?.model?.id

  const trainingRejected = await call(adminCookie, 'POST', '/api/v1/platform/ai/providers', {
    idempotency: `qa-model-bad-${stamp}`,
    body: {
      providerKey: 'openai',
      environment: 'production',
      modelKey: `bad-${stamp}`,
      displayName: 'Bad model',
      region: 'us',
      taskTypes: ['review_summary'],
      dataClasses: ['project_metadata'],
      contextLimit: 128000,
      outputLimit: 4096,
      retentionProfile: 'no_training_no_retention',
      trainingTerms: 'opt_in_training',
      reason: 'QA verification that provider training is rejected.',
    },
  })
  check('provider training is rejected', trainingRejected.status === 400, `${trainingRejected.status}`)

  const modelApproved = await call(approverCookie, 'POST', `/api/v1/platform/integrations/change-requests/${modelChangeId}/approve`, {
    idempotency: `qa-model-approve-${stamp}`,
    body: { reason: 'Security review of provider terms and data classes complete.' },
  })
  check('AI approver can approve model', modelApproved.status === 200, `${modelApproved.status} ${modelApproved.body?.error ?? ''}`)
  const modelActivated = await call(adminCookie, 'POST', `/api/v1/platform/integrations/change-requests/${modelChangeId}/activate`, {
    idempotency: `qa-model-activate-${stamp}`,
  })
  check('model activates after approval', modelActivated.status === 200, `${modelActivated.status} ${modelActivated.body?.error ?? ''}`)

  // Policy draft, approval, activation.
  const policyDraft = await call(adminCookie, 'POST', '/api/v1/platform/ai/policies', {
    idempotency: `qa-policy-${stamp}`,
    body: {
      policy: {
        allowedDataClasses: ['project_metadata', 'approved_narrative', 'indicator_values'],
        excludedDataClasses: ['direct_identifiers', 'safeguarding', 'restricted_feedback', 'authentication_data'],
        allowedTaskTypes: ['review_summary', 'draft_finding'],
        trainingAllowed: false,
        requireHumanReview: true,
        defaultOrgOptIn: false,
        retentionProfile: 'no_training_no_retention',
        usageRateLimitPerOrganization: 150,
      },
      reason: 'Raise the per-organization AI request cap for QA verification.',
    },
  })
  check('AI policy draft created', policyDraft.status === 201 && policyDraft.body?.policy?.status === 'pending_approval', `${policyDraft.status} ${policyDraft.body?.error ?? ''}`)
  const policyChangeId = policyDraft.body?.changeRequest?.id
  await call(approverCookie, 'POST', `/api/v1/platform/integrations/change-requests/${policyChangeId}/approve`, {
    idempotency: `qa-policy-approve-${stamp}`,
    body: { reason: 'AI policy review complete for QA verification.' },
  })
  const policyActivated = await call(adminCookie, 'POST', `/api/v1/platform/integrations/change-requests/${policyChangeId}/activate`, {
    idempotency: `qa-policy-activate-${stamp}`,
  })
  check('AI policy activates after approval', policyActivated.status === 200, `${policyActivated.status} ${policyActivated.body?.error ?? ''}`)

  const badPolicy = await call(adminCookie, 'POST', '/api/v1/platform/ai/policies', {
    idempotency: `qa-policy-bad-${stamp}`,
    body: {
      policy: {
        allowedDataClasses: ['project_metadata', 'safeguarding'],
        excludedDataClasses: ['direct_identifiers', 'safeguarding', 'restricted_feedback', 'authentication_data'],
        allowedTaskTypes: ['review_summary'],
        trainingAllowed: false,
        requireHumanReview: true,
        defaultOrgOptIn: false,
        retentionProfile: 'no_training_no_retention',
        usageRateLimitPerOrganization: 100,
      },
      reason: 'QA verification that safeguarding cannot be allowed to AI.',
    },
  })
  check('safeguarding data cannot be allowed', badPolicy.status === 400, `${badPolicy.status}`)

  // Prompt draft, approval, activation.
  const promptDraft = await call(adminCookie, 'POST', '/api/v1/platform/ai/prompts', {
    idempotency: `qa-prompt-${stamp}`,
    body: {
      taskType: 'review_summary',
      templateRef: `prompt://review-summary/vqa-${stamp}`,
      outputSchema: {
        type: 'object',
        required: ['summary', 'sources'],
        properties: { summary: { type: 'string' }, sources: { type: 'array' } },
      },
      reason: 'Version the review summary prompt for QA verification.',
    },
  })
  check('prompt draft created', promptDraft.status === 201 && promptDraft.body?.prompt?.status === 'draft', `${promptDraft.status} ${promptDraft.body?.error ?? ''}`)
  const promptChangeId = promptDraft.body?.changeRequest?.id
  await call(approverCookie, 'POST', `/api/v1/platform/integrations/change-requests/${promptChangeId}/approve`, {
    idempotency: `qa-prompt-approve-${stamp}`,
    body: { reason: 'Prompt and output schema review complete for QA.' },
  })
  const promptActivated = await call(adminCookie, 'POST', `/api/v1/platform/integrations/change-requests/${promptChangeId}/activate`, {
    idempotency: `qa-prompt-activate-${stamp}`,
  })
  check('prompt activates after approval', promptActivated.status === 200, `${promptActivated.status} ${promptActivated.body?.error ?? ''}`)

  // Global AI disable.
  const disableNoStepUp = await call(approverCookie, 'POST', '/api/v1/platform/ai/global-disable', {
    idempotency: `qa-disable-nostep-${stamp}`,
    body: { disabled: true, reason: 'QA verification of step-up enforcement.', confirmation: 'DISABLE AI' },
  })
  check('global disable requires step-up', disableNoStepUp.status === 403, `${disableNoStepUp.status}`)

  const disabled = await call(adminCookie, 'POST', '/api/v1/platform/ai/global-disable', {
    idempotency: `qa-disable-${stamp}`,
    body: { disabled: true, reason: 'Temporary QA verification of the global AI kill switch.', confirmation: 'DISABLE AI' },
  })
  check('global AI disable succeeds', disabled.status === 200 && disabled.body?.platform?.disabled === true, `${disabled.status} ${disabled.body?.error ?? ''}`)
  const enabledAgain = await call(adminCookie, 'POST', '/api/v1/platform/ai/global-disable', {
    idempotency: `qa-enable-${stamp}`,
    body: { disabled: false, reason: 'Restore AI processing after QA verification.', confirmation: 'ENABLE AI' },
  })
  check('global AI re-enable succeeds', enabledAgain.status === 200 && enabledAgain.body?.platform?.disabled === false, `${enabledAgain.status}`)

  // Organization opt-in requires plan entitlement.
  const orgId = 'fc8bab54-11e9-45e0-a7e6-09a30373833a'
  const notEntitled = await call(adminCookie, 'PUT', '/api/v1/organization/ai-settings', {
    idempotency: `qa-org-noent-${stamp}`,
    body: {
      organizationId: orgId,
      enabled: true,
      reason: 'QA verification that plan entitlement gates organization AI.',
    },
  })
  check('organization AI requires plan entitlement', notEntitled.status === 409, `${notEntitled.status}`)

  const planRow = (
    await pool.query(
      `SELECT a.id, pv.id AS "versionId", pv.entitlements_json AS entitlements
       FROM organization_plan_assignments a
       JOIN plan_versions pv ON pv.id = a.plan_version_id
       WHERE a.organization_id = $1 AND a.status = 'active' LIMIT 1`,
      [orgId],
    )
  ).rows[0]
  const originalEntitlements = planRow.entitlements
  await pool.query(
    `UPDATE plan_versions SET entitlements_json = jsonb_set(entitlements_json, '{ai_assisted_draft_briefs}', 'true')
     WHERE id = $1`,
    [planRow.versionId],
  )
  const enabledOrg = await call(adminCookie, 'PUT', '/api/v1/organization/ai-settings', {
    idempotency: `qa-org-enable-${stamp}`,
    body: {
      organizationId: orgId,
      enabled: true,
      reason: 'Organization owner enables AI processing for QA verification.',
    },
  })
  check('organization opt-in succeeds when entitled', enabledOrg.status === 200 && enabledOrg.body?.settings?.settings?.enabled === true, `${enabledOrg.status} ${enabledOrg.body?.error ?? ''}`)

  const effective = await evaluateAiAccess({
    organizationId: orgId,
    userId: 2,
    taskType: 'review_summary',
    dataClasses: ['project_metadata', 'approved_narrative'],
  })
  check('effective AI access passes all gates', effective.allowed === true, JSON.stringify(effective.reasons))

  const orgSettings = await call(adminCookie, 'GET', `/api/v1/platform/organizations/${orgId}/ai-settings`)
  check('platform organization AI view loads', orgSettings.status === 200 && orgSettings.body?.settings?.enabled === true, `${orgSettings.status}`)
  check('organization view excludes project content', !JSON.stringify(orgSettings.body).includes('promptText'))

  await pool.query(
    `INSERT INTO ai_usage_events
      (organization_id, user_id, provider_model_id, task_type, prompt_version,
       source_refs, usage_count, outcome, request_id)
     VALUES ($1, 2, $2, 'review_summary', 2, '["source:qa"]'::JSONB, 12, 'success', $3),
            ($1, 2, $2, 'review_summary', 2, '[]'::JSONB, 0, 'blocked', $4)`,
    [orgId, modelId, randomUUID(), randomUUID()],
  )
  const platformUsage = await call(adminCookie, 'GET', '/api/v1/platform/ai/usage')
  check('platform AI usage aggregates', platformUsage.status === 200 && platformUsage.body?.totals?.requests >= 2, `${platformUsage.status}`)
  const ownUsage = await call(adminCookie, 'GET', `/api/v1/organization/ai-usage?organizationId=${orgId}`)
  check('organization usage is scoped to own organization', ownUsage.status === 200 && ownUsage.body?.organizationId === orgId, `${ownUsage.status}`)

  const disabledOrg = await call(adminCookie, 'PUT', '/api/v1/organization/ai-settings', {
    idempotency: `qa-org-disable-${stamp}`,
    body: { organizationId: orgId, enabled: false, reason: 'Organization owner disables AI after QA verification.' },
  })
  check('organization can disable AI immediately', disabledOrg.status === 200 && disabledOrg.body?.settings?.settings?.enabled === false, `${disabledOrg.status}`)

  await pool.query(
    `UPDATE plan_versions SET entitlements_json = $2::JSONB WHERE id = $1`,
    [planRow.versionId, JSON.stringify(originalEntitlements)],
  )

  // Audit trail and secret redaction.
  const audit = await call(adminCookie, 'GET', '/api/v1/platform/integrations/audit')
  check('integration audit loads', audit.status === 200 && audit.body?.events?.length > 0, `${audit.status}`)
  const auditText = JSON.stringify(audit.body)
  const auditLeaksValue = (value) => {
    if (Array.isArray(value)) return value.some(auditLeaksValue)
    if (value && typeof value === 'object') {
      return Object.entries(value).some(([key, item]) =>
        (key === 'secretValue' || key === 'value' || key === 'apiKey') || auditLeaksValue(item),
      )
    }
    return false
  }
  check('audit never exposes raw secret values', !auditText.includes('246810') && !auditLeaksValue(audit.body))

  // Verify secret rotation marks rotation required.
  const rotated = await call(adminCookie, 'POST', `/api/v1/platform/integrations/${prodConnection.id}/rotate-secret`, {
    idempotency: `qa-rotate-${stamp}`,
    body: {
      secretRef: { provider: 'aws_secrets_manager', secretId: 'qa/openai/prod-v2', version: '8' },
      reason: 'Rotate the production AI credential reference for QA verification.',
    },
  })
  check('secret rotation updates reference only', rotated.status === 200 && rotated.body?.connection?.status === 'rotation_required' && rotated.body?.connection?.secretRef?.secretId === 'qa/openai/prod-v2', `${rotated.status} ${rotated.body?.error ?? ''}`)

  const roundTrip = await call(adminCookie, 'GET', '/api/v1/platform/integrations?environment=production')
  const prodAfter = roundTrip.body.providers.find((p) => p.providerKey === 'openai').connections.find((c) => c.environment === 'production')
  check('connection list reflects rotation status', prodAfter.status === 'rotation_required')

  console.log(JSON.stringify({ results, failures, ids: { stagingId, prodConnectionId: prodConnection.id, modelId, approverId, approverEmail, adminPlatformUserId: superadmin.id } }, null, 2))
  if (failures.length) process.exitCode = 1
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await pool.end()
  })
