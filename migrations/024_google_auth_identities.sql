CREATE TABLE app_google_identities (
  issuer text NOT NULL,
  subject text NOT NULL,
  account_id uuid NOT NULL REFERENCES app_accounts(id) ON DELETE CASCADE,
  email text NOT NULL CHECK (email = lower(email)),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issuer, subject),
  UNIQUE (account_id)
);

CREATE TABLE app_oauth_states (
  state_hash bytea PRIMARY KEY,
  binding_hash bytea NOT NULL,
  nonce_hash bytea NOT NULL,
  verifier text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('login', 'link')),
  account_id uuid REFERENCES app_accounts(id) ON DELETE CASCADE,
  return_to text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CHECK ((mode = 'login' AND account_id IS NULL) OR (mode = 'link' AND account_id IS NOT NULL))
);

CREATE INDEX app_oauth_states_expires ON app_oauth_states (expires_at);
