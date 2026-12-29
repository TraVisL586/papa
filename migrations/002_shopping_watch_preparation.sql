CREATE TABLE IF NOT EXISTS shopping_watches (
  id uuid PRIMARY KEY, recipient uuid NOT NULL, scope text NOT NULL, source text NOT NULL,
  snapshot jsonb NOT NULL, confirmed jsonb NOT NULL, observation jsonb NOT NULL,
  step integer NOT NULL DEFAULT 0, checked_at timestamptz NOT NULL DEFAULT now(),
  stopped_at timestamptz, stop_reason text
);

CREATE UNIQUE INDEX IF NOT EXISTS shopping_watch_one_active
  ON shopping_watches (recipient) WHERE stopped_at IS NULL;

ALTER TABLE shopping_watches ADD COLUMN IF NOT EXISTS preparation jsonb;
