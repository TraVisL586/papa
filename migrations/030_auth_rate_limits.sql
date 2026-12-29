CREATE TABLE IF NOT EXISTS app_auth_attempts (
  id bigserial PRIMARY KEY,
  action text NOT NULL CHECK (action IN ('login', 'register')),
  account_key text NOT NULL,
  ip_hash bytea NOT NULL,
  succeeded boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS app_auth_attempts_account_created
  ON app_auth_attempts (action, account_key, created_at DESC);

CREATE INDEX IF NOT EXISTS app_auth_attempts_ip_created
  ON app_auth_attempts (action, ip_hash, created_at DESC);

CREATE INDEX IF NOT EXISTS app_auth_attempts_created
  ON app_auth_attempts (created_at);
