CREATE TABLE IF NOT EXISTS appointment_calendar_connections (
  recipient uuid PRIMARY KEY,
  refresh_token_ciphertext text NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS appointment_calendar_authorizations (
  recipient uuid PRIMARY KEY,
  state_hash text NOT NULL,
  verifier text NOT NULL,
  expires_at timestamptz NOT NULL
);
