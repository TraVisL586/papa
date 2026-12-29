ALTER TABLE workshop_registrations
  ADD COLUMN IF NOT EXISTS reconcile_state text NOT NULL DEFAULT 'synced'
    CHECK (reconcile_state IN ('synced', 'needs_reconcile')),
  ADD COLUMN IF NOT EXISTS reconcile_note text,
  ADD COLUMN IF NOT EXISTS last_reconciled_at timestamptz;
