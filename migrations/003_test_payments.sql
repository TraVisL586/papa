CREATE TABLE IF NOT EXISTS test_payments (
  id uuid PRIMARY KEY,
  recipient uuid NOT NULL,
  case_kind text NOT NULL,
  case_id text NOT NULL,
  description text NOT NULL,
  amount_vnd bigint NOT NULL CHECK (amount_vnd > 0),
  currency text NOT NULL DEFAULT 'vnd' CHECK (currency = 'vnd'),
  stripe_checkout_session_id text UNIQUE,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'cancelled', 'expired', 'mismatch')),
  wallet_transaction_id text,
  wallet_applied boolean,
  failure_reason text,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS test_payments_recipient_created_idx
  ON test_payments (recipient, created_at DESC);
