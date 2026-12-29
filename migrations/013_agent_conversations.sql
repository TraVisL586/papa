CREATE TABLE IF NOT EXISTS agent_chat_turns (
  recipient uuid NOT NULL,
  id uuid NOT NULL,
  message text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (recipient, id)
);

CREATE INDEX IF NOT EXISTS agent_chat_turns_recent
  ON agent_chat_turns (recipient, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS personal_profiles (
  recipient uuid PRIMARY KEY,
  display_name text NOT NULL,
  phone text NOT NULL
);
