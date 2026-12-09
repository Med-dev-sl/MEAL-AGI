INSERT INTO integration_providers
  (id, provider_key, name, service_type, owner_module, description,
   manageable, status, allowed_domains, allowed_scopes)
VALUES
  ('e5f7a9c1-3d5b-4f70-8a12-1c2d3e4f5a60', 'ollama', 'Ollama (local)',
   'ai_inference', 'AI and integrations',
   'Local development inference through the host-installed Ollama service.',
   TRUE, 'approved', ARRAY['host.docker.internal']::TEXT[],
   ARRAY['ai.inference', 'ai.models.read']::TEXT[])
ON CONFLICT (provider_key) DO NOTHING;

INSERT INTO integration_connections
  (id, provider_id, environment, display_name, auth_method, endpoint_url,
   region, config_json, secret_ref, scopes, status, last_test_result,
   last_test_code)
SELECT
  'f7a9c1d3-5b7e-4082-9c34-5e6f7a8b9c01'::UUID,
  p.id, 'development', 'Local Ollama', 'none',
  'http://host.docker.internal:11434', 'local', '{}'::JSONB, NULL,
  ARRAY['ai.inference', 'ai.models.read']::TEXT[], 'active', 'unverified',
  'local_ollama_seed'
FROM integration_providers p
WHERE p.provider_key = 'ollama'
ON CONFLICT (provider_id, environment) DO NOTHING;

INSERT INTO ai_provider_models
  (id, provider_id, environment, model_key, display_name, region, task_types,
   data_classes, context_limit, output_limit, retention_profile, training_terms,
   status, review_date, activated_at)
SELECT
  'a9c1d3e5-7b9f-4204-8d56-7a8b9c0d1e23'::UUID,
  p.id, 'development', 'qwen2.5:0.5b', 'Qwen 2.5 0.5B (local Ollama)', 'local',
  ARRAY['review_summary', 'draft_finding']::TEXT[],
  ARRAY['approved_narrative']::TEXT[],
  8192, 1024, 'no_training_no_retention', 'no_training',
  'approved', CURRENT_DATE + 180, NOW()
FROM integration_providers p
WHERE p.provider_key = 'ollama'
ON CONFLICT (provider_id, environment, model_key, region) DO NOTHING;

UPDATE ai_prompt_templates
SET output_schema =
  '{"type":"object","required":["summary","keyPoints","caveats"],"properties":{"summary":{"type":"string"},"keyPoints":{"type":"array","items":{"type":"string"}},"caveats":{"type":"array","items":{"type":"string"}}}}'::JSONB
WHERE task_type = 'review_summary'
  AND template_ref = 'prompt://review-summary/v1';

UPDATE ai_prompt_templates
SET output_schema =
  '{"type":"object","required":["finding","evidence","recommendation","caveats"],"properties":{"finding":{"type":"string"},"evidence":{"type":"array","items":{"type":"string"}},"recommendation":{"type":"string"},"caveats":{"type":"array","items":{"type":"string"}}}}'::JSONB
WHERE task_type = 'draft_finding'
  AND template_ref = 'prompt://draft-finding/v1';
