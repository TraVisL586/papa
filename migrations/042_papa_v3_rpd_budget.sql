-- PAPA v3.5 OpenRouter 1,000 RPD Continuous Budget Tracking (PostgreSQL 17)
-- Tracks daily LLM request usage per owner, provider, and purpose so background
-- goal sweeps and 2-pass self-critic runs always reserve quota for interactive chat.

CREATE TABLE IF NOT EXISTS llm_rpd_usage (
  owner_id text NOT NULL,
  usage_date date NOT NULL,
  provider text NOT NULL,
  model_id text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('chat', 'triage_pass1', 'triage_critic', 'other')),
  requests_count integer NOT NULL DEFAULT 0 CHECK (requests_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, usage_date, provider, purpose)
);

CREATE INDEX IF NOT EXISTS llm_rpd_usage_owner_date_idx
  ON llm_rpd_usage (owner_id, usage_date DESC);
