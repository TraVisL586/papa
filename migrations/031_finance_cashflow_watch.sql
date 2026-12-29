-- Persist opt-in and prepared evidence across restarts; existing inbox owns notice history.
CREATE TABLE finance_cashflow_watches (
  id uuid PRIMARY KEY,
  recipient uuid NOT NULL UNIQUE,
  enabled boolean NOT NULL DEFAULT false,
  days smallint NOT NULL DEFAULT 7 CHECK (days BETWEEN 1 AND 30),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  artifact jsonb,
  alert_signature text,
  checked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX finance_cashflow_watches_due ON finance_cashflow_watches (checked_at) WHERE enabled;
