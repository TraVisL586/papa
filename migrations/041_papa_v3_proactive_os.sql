-- PAPA v3 Unified Proactive Personal Assistant OS schema (PostgreSQL 17)
-- Adds persistent standing_goals with self-scheduled wait_until rechecks,
-- encrypted outbound_channels (Telegram Bot API & HTTPS Webhook),
-- and privacy-redacted os_notification_events from local OS Companion.
-- All tables enforce owner_id text isolation (matching 038 & 040).

-- 1. Standing Goals (persistent goals -> cross-source synthesis -> worth_acting_on)
CREATE TABLE IF NOT EXISTS standing_goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  domain text NOT NULL DEFAULT 'personal',
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed')),
  linked_sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  next_check_at timestamptz,
  last_evaluated_at timestamptz,
  last_decision text CHECK (last_decision IS NULL OR last_decision IN ('act', 'silent', 'wait_until')),
  last_reason text,
  last_evidence_hash text,
  context_notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS standing_goals_owner_status_next_idx
  ON standing_goals (owner_id, status, next_check_at);

-- 2. Encrypted Outbound Push Channels (Telegram Bot API / HTTPS Webhook)
CREATE TABLE IF NOT EXISTS outbound_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('telegram', 'webhook')),
  label text NOT NULL,
  target_id text,
  endpoint_url text,
  secret_ciphertext text,
  secret_hint text,
  enabled boolean NOT NULL DEFAULT true,
  min_severity text NOT NULL DEFAULT 'attention'
    CHECK (min_severity IN ('calm', 'attention', 'urgent')),
  last_sent_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS outbound_channels_owner_enabled_idx
  ON outbound_channels (owner_id, enabled);

-- 3. Privacy-Redacted OS Notification Events (on-device filtered before ingest)
CREATE TABLE IF NOT EXISTS os_notification_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  app_name text NOT NULL,
  group_label text,
  title text NOT NULL,
  body_preview text NOT NULL DEFAULT '',
  received_at timestamptz NOT NULL,
  dedupe_key text NOT NULL,
  processed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS os_notification_events_owner_processed_idx
  ON os_notification_events (owner_id, processed, received_at DESC);
