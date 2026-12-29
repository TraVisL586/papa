CREATE TABLE app_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  verified_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app_login_links (
  token_hash bytea PRIMARY KEY,
  email text NOT NULL,
  ip_hash bytea NOT NULL,
  return_to text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

CREATE INDEX app_login_links_email_created ON app_login_links (email, created_at DESC);
CREATE INDEX app_login_links_ip_created ON app_login_links (ip_hash, created_at DESC);
CREATE INDEX app_login_links_expires ON app_login_links (expires_at);

CREATE TABLE app_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash bytea NOT NULL UNIQUE,
  account_id uuid NOT NULL REFERENCES app_accounts(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE INDEX app_sessions_expires ON app_sessions (expires_at);

ALTER TABLE push_subscriptions ADD COLUMN session_id uuid REFERENCES app_sessions(id) ON DELETE CASCADE;
CREATE INDEX push_subscriptions_session ON push_subscriptions (session_id) WHERE session_id IS NOT NULL;
