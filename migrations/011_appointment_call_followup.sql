ALTER TABLE appointment_cases
  ADD COLUMN IF NOT EXISTS call_status text CHECK (call_status IN ('answered', 'declined', 'missed')),
  ADD COLUMN IF NOT EXISTS call_status_at timestamptz,
  ADD COLUMN IF NOT EXISTS departure_notice_at timestamptz;
