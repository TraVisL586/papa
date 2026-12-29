ALTER TABLE workshop_registrations
  ADD COLUMN IF NOT EXISTS payment_id uuid,
  ADD COLUMN IF NOT EXISTS paid_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS calendar_synced_at timestamptz;

CREATE TABLE IF NOT EXISTS workshop_profiles (
  recipient uuid PRIMARY KEY,
  preferred_keywords jsonb NOT NULL DEFAULT '[]'::jsonb,
  max_budget_vnd bigint CHECK (max_budget_vnd IS NULL OR max_budget_vnd >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workshop_watches (
  id uuid PRIMARY KEY,
  recipient uuid NOT NULL,
  event_slug text NOT NULL,
  event_name text NOT NULL,
  event_location text,
  starts_at timestamptz,
  ends_at timestamptz,
  amount_vnd bigint CHECK (amount_vnd IS NULL OR amount_vnd >= 0),
  state text NOT NULL DEFAULT 'suggested'
    CHECK (state IN ('suggested', 'interested', 'dismissed', 'registered')),
  last_reason text,
  uj1_notified_at timestamptz,
  uj2_notified_at timestamptz,
  last_available_number integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (recipient, event_slug)
);

CREATE INDEX IF NOT EXISTS workshop_watches_recipient_updated_idx
  ON workshop_watches (recipient, updated_at DESC);

CREATE TABLE IF NOT EXISTS workshop_conflict_alerts (
  id uuid PRIMARY KEY,
  recipient uuid NOT NULL,
  registration_id uuid NOT NULL REFERENCES workshop_registrations(id) ON DELETE CASCADE,
  appointment_id uuid NOT NULL,
  appointment_version integer NOT NULL,
  appointment_title text NOT NULL,
  appointment_start_at timestamptz,
  appointment_end_at timestamptz,
  conflict_kind text NOT NULL CHECK (conflict_kind IN ('overlap', 'tight_transfer')),
  reason text NOT NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (registration_id, appointment_id, appointment_version)
);

CREATE INDEX IF NOT EXISTS workshop_conflict_alerts_reg_idx
  ON workshop_conflict_alerts (registration_id, created_at DESC);
