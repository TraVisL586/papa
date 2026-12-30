-- PAPA v3.7 Gemini Decision 2 Gate & Chat Pre-Router Usage Tracking (PostgreSQL 17)
-- Extends llm_rpd_usage.purpose CHECK constraint additively so Stage-1 Decision Gate
-- ('triage_gate') and Chat Pre-Router ('chat_router') calls are tracked separately from
-- chat-model RPD budgets under provider='google-decisions'.

ALTER TABLE llm_rpd_usage
  DROP CONSTRAINT IF EXISTS llm_rpd_usage_purpose_check;

ALTER TABLE llm_rpd_usage
  ADD CONSTRAINT llm_rpd_usage_purpose_check
  CHECK (purpose IN ('chat', 'triage_pass1', 'triage_critic', 'triage_gate', 'chat_router', 'other'));
