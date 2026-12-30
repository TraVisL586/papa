-- PAPA AI Usage & Budget (Free Requests + Paid Spend/Tokens + Local Unlimited)
-- Extends llm_rpd_usage additively with token counts and estimated USD cost, and adds
-- per-owner budget configuration so Paid BYOK APIs, Free tiers, and Local models
-- share one honest, provider-agnostic usage & background-sweep guard.

ALTER TABLE llm_rpd_usage
  ADD COLUMN IF NOT EXISTS prompt_tokens bigint NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  ADD COLUMN IF NOT EXISTS completion_tokens bigint NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  ADD COLUMN IF NOT EXISTS estimated_cost_usd numeric(12, 6) NOT NULL DEFAULT 0 CHECK (estimated_cost_usd >= 0);

CREATE TABLE IF NOT EXISTS owner_ai_usage_budgets (
  owner_id text PRIMARY KEY,
  budget_mode text NOT NULL DEFAULT 'auto'
    CHECK (budget_mode IN ('auto', 'requests', 'spend_usd', 'tokens', 'unlimited')),
  daily_request_limit integer NOT NULL DEFAULT 900
    CHECK (daily_request_limit >= 10 AND daily_request_limit <= 100000),
  daily_spend_limit_usd numeric(10, 4) NOT NULL DEFAULT 1.0000
    CHECK (daily_spend_limit_usd >= 0.01 AND daily_spend_limit_usd <= 1000),
  daily_token_limit bigint NOT NULL DEFAULT 2000000
    CHECK (daily_token_limit >= 10000 AND daily_token_limit <= 1000000000),
  chat_reserve_pct integer NOT NULL DEFAULT 15
    CHECK (chat_reserve_pct >= 0 AND chat_reserve_pct <= 90),
  updated_at timestamptz NOT NULL DEFAULT now()
);
