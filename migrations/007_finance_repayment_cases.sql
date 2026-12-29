CREATE TABLE IF NOT EXISTS finance_repayment_cases (
  id uuid PRIMARY KEY,
  recipient uuid NOT NULL,
  scenario text CHECK (scenario IN ('group', 'group-paid', 'memo', 'rental')),
  config jsonb,
  advance_id text NOT NULL,
  reference text,
  evidence jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'missing', 'settled')),
  revision integer NOT NULL DEFAULT 0,
  review_at timestamptz NOT NULL,
  reviewed_milestone timestamptz,
  clock_offset_ms bigint NOT NULL DEFAULT 0,
  fixture_ids text[] NOT NULL DEFAULT '{}',
  archived_view jsonb,
  UNIQUE (recipient, advance_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS finance_repayment_active_fixture
  ON finance_repayment_cases (recipient)
  WHERE scenario IS NOT NULL AND archived_view IS NULL;

DROP INDEX IF EXISTS finance_repayment_reference;
CREATE INDEX IF NOT EXISTS finance_repayment_reference_lookup
  ON finance_repayment_cases (recipient, reference)
  WHERE reference IS NOT NULL;

CREATE INDEX IF NOT EXISTS finance_repayment_reviewer
  ON finance_repayment_cases (recipient, review_at)
  WHERE archived_view IS NULL AND status <> 'settled';

CREATE TABLE IF NOT EXISTS finance_repayment_decisions (
  case_id uuid NOT NULL REFERENCES finance_repayment_cases(id),
  revision integer NOT NULL,
  action text NOT NULL CHECK (action IN ('missing', 'settled', 'later')),
  decided_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (case_id, revision)
);
