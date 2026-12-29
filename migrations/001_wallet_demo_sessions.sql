CREATE TABLE IF NOT EXISTS wallet_demo_sessions (
  recipient uuid PRIMARY KEY,
  revision integer NOT NULL CHECK (revision > 0),
  balance_vnd bigint CHECK (balance_vnd >= 0),
  balance_recorded_at timestamptz,
  bill jsonb NOT NULL
);
