UPDATE ai_prompt_templates
SET status = 'retired', updated_at = NOW()
WHERE task_type = 'review_summary'
  AND status = 'active';

INSERT INTO ai_prompt_templates
  (id, task_type, version, template_ref, output_schema, status)
SELECT
  'c1d3e5f7-9b0d-4213-8e65-7a9b0c1d2e34'::UUID,
  'review_summary',
  COALESCE(MAX(version), 0) + 1,
  'prompt://review-summary/v2',
  '{"type":"object","required":["summary","keyPoints","caveats"],"properties":{"summary":{"type":"string"},"keyPoints":{"type":"array","items":{"type":"string"}},"caveats":{"type":"array","items":{"type":"string"}}}}'::JSONB,
  'active'
FROM ai_prompt_templates
WHERE task_type = 'review_summary';

UPDATE ai_prompt_templates
SET output_schema =
  '{"type":"object","required":["finding","sources","requiresReview"],"properties":{"finding":{"type":"string"},"sources":{"type":"array","items":{"type":"string"}},"requiresReview":{"type":"boolean"}}}'::JSONB,
    updated_at = NOW()
WHERE task_type = 'draft_finding'
  AND template_ref = 'prompt://draft-finding/v1'
  AND status = 'active';
