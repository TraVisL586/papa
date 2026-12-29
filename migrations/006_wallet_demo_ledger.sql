ALTER TABLE wallet_demo_sessions
  ADD COLUMN IF NOT EXISTS balance_revision integer NOT NULL DEFAULT 0,
  DROP CONSTRAINT IF EXISTS wallet_demo_sessions_balance_vnd_check;

CREATE TABLE IF NOT EXISTS wallet_demo_transactions (
  recipient uuid NOT NULL REFERENCES wallet_demo_sessions(recipient) ON DELETE CASCADE,
  id text NOT NULL,
  label text NOT NULL,
  amount_vnd bigint NOT NULL CHECK (amount_vnd <> 0),
  occurred_at timestamptz NOT NULL,
  posted_revision integer CHECK (posted_revision > 0),
  reference text,
  sender_id text,
  memo text,
  PRIMARY KEY (recipient, id)
);
