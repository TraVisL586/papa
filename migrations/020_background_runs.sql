CREATE TABLE app_background_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('shopping-stock', 'appointment-reminder', 'repayment-review', 'adaptive-review')),
  run_key text NOT NULL,
  resource_id uuid NOT NULL,
  queue_name text,
  queue_job_id uuid,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'completed', 'cancelled', 'failed')),
  notice_id uuid,
  reason text,
  scheduled_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, kind, run_key),
  CHECK ((queue_name IS NULL) = (queue_job_id IS NULL))
);

CREATE INDEX app_background_runs_owner_updated ON app_background_runs (owner_id, updated_at DESC);
CREATE INDEX app_background_runs_resource ON app_background_runs (owner_id, kind, resource_id, state);

ALTER TABLE appointment_cases ADD COLUMN plan_checked_at timestamptz;
