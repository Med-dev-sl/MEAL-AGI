-- Extend integration change requests to cover AI prompt activation and
-- tighten the change lifecycle for prompt governance.

ALTER TABLE integration_change_requests
  DROP CONSTRAINT integration_change_requests_resource_type_check;

ALTER TABLE integration_change_requests
  ADD CONSTRAINT integration_change_requests_resource_type_check
  CHECK (resource_type IN ('connection', 'ai_model', 'ai_policy', 'ai_prompt'));

ALTER TABLE integration_change_requests
  DROP CONSTRAINT integration_change_requests_action_check;

ALTER TABLE integration_change_requests
  ADD CONSTRAINT integration_change_requests_action_check
  CHECK (action IN (
    'activate_connection', 'register_ai_model', 'activate_ai_policy',
    'activate_ai_prompt'
  ));
