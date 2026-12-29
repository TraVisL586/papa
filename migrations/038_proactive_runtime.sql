-- PAPA Proactive AI-Native Runtime schema (PostgreSQL 17)
-- Transactional life signals, 4-tier autonomy policies, reversible action ledger,
-- living briefings, and attention budget / quiet-hours audit log.

CREATE TABLE IF NOT EXISTS life_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  domain text NOT NULL,
  signal_type text NOT NULL,
  entity_id text,
  severity text NOT NULL CHECK (severity IN ('calm', 'attention', 'urgent')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedupe_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  consumed_at timestamptz,
  UNIQUE (owner_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS life_signals_owner_created_idx
  ON life_signals (owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS autonomy_policies (
  owner_id text NOT NULL,
  action_class text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('observe', 'prepare', 'auto_with_undo')),
  constraints jsonb NOT NULL DEFAULT '{}'::jsonb,
  quiet_hours jsonb NOT NULL DEFAULT '{"enabled":true,"start":"22:00","end":"07:00","tz":"Asia/Ho_Chi_Minh"}'::jsonb,
  daily_push_cap integer NOT NULL DEFAULT 5 CHECK (daily_push_cap >= 0),
  consecutive_approved integer NOT NULL DEFAULT 0 CHECK (consecutive_approved >= 0),
  consecutive_reverted integer NOT NULL DEFAULT 0 CHECK (consecutive_reverted >= 0),
  promotion_offered_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, action_class)
);

CREATE TABLE IF NOT EXISTS proactive_action_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  signal_id uuid REFERENCES life_signals(id) ON DELETE SET NULL,
  action_class text NOT NULL,
  tier text NOT NULL CHECK (tier IN ('L0', 'L1', 'L2', 'L3')),
  status text NOT NULL CHECK (status IN ('prepared', 'applied', 'undone', 'dismissed', 'expired', 'failed')),
  risk_level text NOT NULL CHECK (risk_level IN ('low', 'medium', 'high')),
  title text NOT NULL,
  summary text NOT NULL,
  why_now text,
  source_label text NOT NULL DEFAULT 'Mô phỏng',
  target_route text,
  forward_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  undo_payload jsonb,
  undo_expires_at timestamptz,
  executed_at timestamptz,
  undone_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS proactive_action_ledger_owner_status_created_idx
  ON proactive_action_ledger (owner_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS proactive_action_ledger_owner_class_created_idx
  ON proactive_action_ledger (owner_id, action_class, created_at DESC);

CREATE TABLE IF NOT EXISTS proactive_briefings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  window_key text NOT NULL,
  summary text NOT NULL,
  ambient_state text NOT NULL CHECK (ambient_state IN ('calm', 'attention', 'urgent')),
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  pulse jsonb NOT NULL DEFAULT '{}'::jsonb,
  signal_ids uuid[] NOT NULL DEFAULT '{}',
  generated_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  UNIQUE (owner_id, window_key)
);

CREATE TABLE IF NOT EXISTS proactive_attention_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  signal_id uuid REFERENCES life_signals(id) ON DELETE SET NULL,
  signal_type text NOT NULL,
  domain text NOT NULL,
  decision text NOT NULL CHECK (decision IN (
    'notified',
    'silent',
    'deferred_quiet_hours',
    'deferred_meeting',
    'capped_daily_budget',
    'cooldown_briefing_only'
  )),
  reason text NOT NULL,
  title text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS proactive_attention_log_owner_created_idx
  ON proactive_attention_log (owner_id, created_at DESC);
