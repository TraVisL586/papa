CREATE TABLE IF NOT EXISTS appointment_calendar_watch_channels (
  id uuid PRIMARY KEY,
  recipient uuid NOT NULL REFERENCES appointment_calendar_connections(recipient) ON DELETE CASCADE,
  calendar_epoch timestamptz NOT NULL,
  token_hash text NOT NULL,
  resource_id text,
  expires_at timestamptz NOT NULL,
  last_message bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS appointment_calendar_watch_recipient
  ON appointment_calendar_watch_channels(recipient, calendar_epoch, expires_at DESC);
