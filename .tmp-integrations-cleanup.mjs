import { pool } from './server/db/pool.js'

const seedConnections = [
  'e5a7c9d1-6f81-4a03-8e34-4f5a6b7c8d70',
  'f6b8d0e2-70a2-4b14-9f45-5a6b7c8d9e80',
]

const client = await pool.connect()
try {
  await client.query('BEGIN')
  await client.query('ALTER TABLE integration_ai_audit_events DISABLE TRIGGER USER')
  await client.query('DELETE FROM integration_ai_audit_events')
  await client.query('ALTER TABLE integration_ai_audit_events ENABLE TRIGGER USER')
  await client.query('ALTER TABLE platform_security_events DISABLE TRIGGER USER')
  await client.query("DELETE FROM platform_security_events WHERE event_type LIKE 'platform_integrations.%'")
  await client.query('ALTER TABLE platform_security_events ENABLE TRIGGER USER')
  await client.query('DELETE FROM ai_usage_events')
  await client.query('DELETE FROM ai_org_settings')
  await client.query('DELETE FROM ai_prompt_templates WHERE version > 1')
  await client.query("UPDATE ai_prompt_templates SET status = 'active', approved_by_platform_user_id = NULL")
  await client.query('DELETE FROM ai_policy_versions WHERE version > 1')
  await client.query("UPDATE ai_policy_versions SET status = 'active', approved_by_platform_user_id = NULL")
  await client.query("DELETE FROM ai_provider_models WHERE model_key LIKE 'gpt-qa-%'")
  await client.query("DELETE FROM ai_provider_models WHERE display_name LIKE 'GPT QA %'")
  await client.query('DELETE FROM integration_change_approvals')
  await client.query('DELETE FROM integration_change_requests')
  await client.query('DELETE FROM integration_test_events')
  await client.query('DELETE FROM integration_scopes')
  await client.query('DELETE FROM integration_connections WHERE id <> ALL($1::UUID[])', [seedConnections])
  await client.query(
    `UPDATE integration_connections SET
       status = 'not_configured', config_json = '{}'::JSONB, secret_ref = NULL,
       last_tested_at = NULL, last_test_result = NULL, last_test_code = NULL,
       next_review_at = NULL, activated_at = NULL, disabled_at = NULL,
       approved_by_platform_user_id = NULL, created_by_platform_user_id = NULL,
       scopes = ARRAY['ai.inference', 'ai.models.read']::TEXT[]
     WHERE id = $1`,
    [seedConnections[0]],
  )
  await client.query(
    `UPDATE integration_connections SET
       status = 'not_configured', config_json = '{}'::JSONB, secret_ref = NULL,
       last_tested_at = NULL, last_test_result = NULL, last_test_code = NULL,
       next_review_at = NULL, activated_at = NULL, disabled_at = NULL,
       approved_by_platform_user_id = NULL, created_by_platform_user_id = NULL,
       scopes = ARRAY['email.send', 'email.verify']::TEXT[]
     WHERE id = $1`,
    [seedConnections[1]],
  )
  await client.query('DELETE FROM integration_idempotency_keys')
  await client.query('DELETE FROM organization_ai_idempotency_keys')
  await client.query('DELETE FROM platform_step_up_challenges')
  await client.query(
    `DELETE FROM platform_user_roles WHERE user_id IN (
       SELECT id FROM platform_users WHERE work_email LIKE 'qa-ai-approver-%'
     )`,
  )
  await client.query(
    `DELETE FROM user_sessions WHERE sess->>'platformUserId' IN (
       SELECT id::TEXT FROM platform_users WHERE work_email LIKE 'qa-ai-approver-%'
     )`,
  )
  await client.query("DELETE FROM platform_users WHERE work_email LIKE 'qa-ai-approver-%'")
  await client.query(
    `UPDATE ai_platform_settings SET ai_platform_disabled = FALSE,
       ai_disabled_reason = NULL, ai_disabled_by_platform_user_id = NULL,
       ai_disabled_at = NULL, updated_at = NOW() WHERE id = 1`,
  )
  await client.query('COMMIT')
  console.log('integrations QA cleanup complete')
} catch (error) {
  await client.query('ROLLBACK').catch(() => {})
  console.error(error)
  process.exitCode = 1
} finally {
  client.release()
  await pool.end()
}
