-- PAPA v2 Practical Personal Assistant OS core schema (PostgreSQL 17)
-- Adds BYOK encrypted provider vault, Dynamic Custom MCP Hub + tool cache/policies,
-- Study Moodle/UIT .ics sync & deadlines, real Personal Expenses / Recurring Bills / Budgets,
-- and User-Defined Proactive Watchers.
-- All tables enforce owner_id text isolation (matching 038_proactive_runtime.sql).

-- 1. BYOK AI Provider Vault
CREATE TABLE IF NOT EXISTS owner_ai_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  provider text NOT NULL CHECK (provider IN (
    'google',
    'openai',
    'anthropic',
    'openrouter',
    'ollama',
    'openai_compatible'
  )),
  label text NOT NULL,
  base_url text,
  api_key_ciphertext text,
  key_hint text,
  default_model text NOT NULL,
  fast_model text,
  is_primary boolean NOT NULL DEFAULT false,
  is_fallback boolean NOT NULL DEFAULT false,
  last_verified_at timestamptz,
  last_latency_ms integer,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS owner_ai_providers_owner_primary_idx
  ON owner_ai_providers (owner_id, is_primary DESC, updated_at DESC);

-- 2. Dynamic Custom MCP Hub
CREATE TABLE IF NOT EXISTS mcp_servers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  slug text NOT NULL,
  name text NOT NULL,
  preset_id text,
  transport text NOT NULL CHECK (transport IN ('streamable_http', 'sse', 'stdio')),
  endpoint_url text,
  command text,
  args jsonb NOT NULL DEFAULT '[]'::jsonb,
  headers_ciphertext text,
  env_ciphertext text,
  enabled boolean NOT NULL DEFAULT true,
  risk_acknowledged boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'disconnected'
    CHECK (status IN ('disconnected', 'connected', 'error')),
  last_synced_at timestamptz,
  last_error text,
  tool_count integer NOT NULL DEFAULT 0 CHECK (tool_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, slug)
);

CREATE INDEX IF NOT EXISTS mcp_servers_owner_enabled_idx
  ON mcp_servers (owner_id, enabled, updated_at DESC);

CREATE TABLE IF NOT EXISTS mcp_tool_cache (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  server_id uuid NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  tool_name text NOT NULL,
  title text,
  description text NOT NULL DEFAULT '',
  input_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  default_tier text NOT NULL CHECK (default_tier IN ('L0', 'L1', 'L2', 'L3')),
  hard_locked_l3 boolean NOT NULL DEFAULT false,
  tags text[] NOT NULL DEFAULT '{}',
  synced_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (server_id, tool_name)
);

CREATE INDEX IF NOT EXISTS mcp_tool_cache_owner_server_idx
  ON mcp_tool_cache (owner_id, server_id);

CREATE TABLE IF NOT EXISTS mcp_tool_policies (
  owner_id text NOT NULL,
  server_id uuid NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
  tool_name text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('observe', 'prepare', 'auto_with_undo', 'disabled')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, server_id, tool_name)
);

-- 3. Built-in Courses UIT / Moodle .ics Calendar Sync
CREATE TABLE IF NOT EXISTS study_ics_feeds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  label text NOT NULL,
  feed_url text,
  source_kind text NOT NULL DEFAULT 'url' CHECK (source_kind IN ('url', 'uploaded_ics')),
  sync_interval_minutes integer NOT NULL DEFAULT 60
    CHECK (sync_interval_minutes BETWEEN 15 AND 1440),
  enabled boolean NOT NULL DEFAULT true,
  last_synced_at timestamptz,
  last_error text,
  event_count integer NOT NULL DEFAULT 0 CHECK (event_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS study_ics_feeds_owner_enabled_idx
  ON study_ics_feeds (owner_id, enabled, last_synced_at ASC NULLS FIRST);

CREATE TABLE IF NOT EXISTS study_deadlines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  feed_id uuid REFERENCES study_ics_feeds(id) ON DELETE CASCADE,
  external_uid text NOT NULL,
  course_name text NOT NULL DEFAULT 'General',
  title text NOT NULL,
  description text,
  due_at timestamptz NOT NULL,
  starts_at timestamptz,
  status text NOT NULL DEFAULT 'upcoming'
    CHECK (status IN ('upcoming', 'completed', 'dismissed')),
  source_label text NOT NULL DEFAULT 'Thật',
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, external_uid)
);

CREATE INDEX IF NOT EXISTS study_deadlines_owner_due_idx
  ON study_deadlines (owner_id, status, due_at ASC);

-- 4. Real Personal Expenses, Recurring Bills & Monthly Budgets
CREATE TABLE IF NOT EXISTS expense_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  kind text NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense', 'income')),
  category text NOT NULL,
  note text NOT NULL DEFAULT '',
  occurred_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'manual',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS expense_entries_owner_occurred_idx
  ON expense_entries (owner_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS recurring_bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  label text NOT NULL,
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  category text NOT NULL DEFAULT 'bills',
  due_day integer NOT NULL CHECK (due_day BETWEEN 1 AND 31),
  next_due_date date NOT NULL,
  active boolean NOT NULL DEFAULT true,
  last_paid_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS recurring_bills_owner_due_idx
  ON recurring_bills (owner_id, active, next_due_date ASC);

CREATE TABLE IF NOT EXISTS monthly_budgets (
  owner_id text NOT NULL,
  month_key text NOT NULL,
  category text NOT NULL DEFAULT '__total__',
  limit_vnd bigint NOT NULL CHECK (limit_vnd > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, month_key, category)
);

-- 5. User-Defined Proactive Watchers
CREATE TABLE IF NOT EXISTS proactive_watchers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  source_kind text NOT NULL CHECK (source_kind IN ('study_ics', 'expenses', 'calendar', 'mcp_tool')),
  server_id uuid REFERENCES mcp_servers(id) ON DELETE CASCADE,
  tool_name text,
  tool_args jsonb NOT NULL DEFAULT '{}'::jsonb,
  condition_spec jsonb NOT NULL DEFAULT '{}'::jsonb,
  interval_minutes integer NOT NULL DEFAULT 60
    CHECK (interval_minutes BETWEEN 5 AND 10080),
  action_class text NOT NULL DEFAULT 'watcher_alert',
  tier text NOT NULL DEFAULT 'L1' CHECK (tier IN ('L0', 'L1', 'L2', 'L3')),
  enabled boolean NOT NULL DEFAULT true,
  last_run_at timestamptz,
  last_triggered_at timestamptz,
  last_hash text,
  last_summary text,
  run_count integer NOT NULL DEFAULT 0 CHECK (run_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS proactive_watchers_owner_enabled_idx
  ON proactive_watchers (owner_id, enabled, last_run_at ASC NULLS FIRST);
