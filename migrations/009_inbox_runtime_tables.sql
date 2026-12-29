CREATE TABLE IF NOT EXISTS demo_cases (
  id uuid PRIMARY KEY,
  recipient uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS inbox_messages (
  case_id uuid PRIMARY KEY REFERENCES demo_cases(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS actionable_inbox_recipient
  ON actionable_inbox (recipient, created_at DESC);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint text PRIMARY KEY,
  recipient uuid NOT NULL,
  subscription jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS shopping_conversations (
  recipient uuid PRIMARY KEY,
  conversation jsonb NOT NULL
);
