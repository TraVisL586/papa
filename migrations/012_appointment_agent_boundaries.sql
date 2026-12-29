ALTER TABLE appointment_calendar_connections
  ADD COLUMN IF NOT EXISTS snapshot_attempt_at timestamptz;

ALTER TABLE appointment_cases
  ADD COLUMN IF NOT EXISTS voice_confirmation_id uuid,
  ADD COLUMN IF NOT EXISTS voice_confirmation_version integer,
  ADD COLUMN IF NOT EXISTS voice_confirmation_expires_at timestamptz;

ALTER TABLE actionable_inbox
  ADD COLUMN IF NOT EXISTS expires_at timestamptz;
