CREATE TABLE IF NOT EXISTS actionable_inbox (
  id uuid PRIMARY KEY, recipient uuid NOT NULL, title text NOT NULL, body text NOT NULL,
  path text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE actionable_inbox ADD COLUMN IF NOT EXISTS case_kind text;
ALTER TABLE actionable_inbox ADD COLUMN IF NOT EXISTS case_id uuid;
ALTER TABLE actionable_inbox ADD COLUMN IF NOT EXISTS dedupe_key text;
CREATE UNIQUE INDEX IF NOT EXISTS actionable_inbox_dedupe
  ON actionable_inbox (recipient, dedupe_key) WHERE dedupe_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS appointment_cases (
  id uuid PRIMARY KEY,
  recipient uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('google', 'sample')),
  event_ref text NOT NULL,
  event jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  origin jsonb,
  destination jsonb,
  plan jsonb,
  decision jsonb,
  remind_enabled boolean NOT NULL DEFAULT true,
  reminder_at timestamptz,
  reminded_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (recipient, source, event_ref)
);
CREATE INDEX IF NOT EXISTS appointment_cases_recipient ON appointment_cases (recipient, updated_at DESC);
CREATE INDEX IF NOT EXISTS appointment_cases_due ON appointment_cases (reminder_at) WHERE remind_enabled AND decision IS NULL;
ALTER TABLE appointment_cases ADD COLUMN IF NOT EXISTS urgent_at timestamptz;

ALTER TABLE appointment_calendar_connections ADD COLUMN IF NOT EXISTS synced_at timestamptz;
CREATE TABLE IF NOT EXISTS appointment_preferences (
  recipient uuid PRIMARY KEY,
  origin jsonb
);
ALTER TABLE appointment_preferences ALTER COLUMN origin DROP NOT NULL;
ALTER TABLE appointment_preferences ADD COLUMN IF NOT EXISTS voice_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE appointment_preferences ADD COLUMN IF NOT EXISTS last_voice_at timestamptz;

CREATE TABLE IF NOT EXISTS appointment_voice_quota (
  day date PRIMARY KEY,
  started integer NOT NULL CHECK (started >= 0)
);
