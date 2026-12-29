ALTER TABLE appointment_calendar_authorizations ADD COLUMN IF NOT EXISTS return_to text;

CREATE INDEX IF NOT EXISTS appointment_calendar_connections_sync_due
  ON appointment_calendar_connections (synced_at NULLS FIRST, snapshot_attempt_at NULLS FIRST);

CREATE INDEX IF NOT EXISTS appointment_cases_pending_plan_start
  ON appointment_cases ((event->>'startAt') COLLATE "C")
  WHERE decision IS NULL AND event->>'status' IN ('online', 'in-person', 'missing-location')
    AND (plan IS NULL OR plan->>'kind' = 'route-unavailable');
