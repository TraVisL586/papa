CREATE TABLE IF NOT EXISTS agent_conversation_summaries (
  recipient uuid NOT NULL,
  conversation_id uuid NOT NULL,
  summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 600),
  covered_count integer NOT NULL DEFAULT 0 CHECK (covered_count >= 0),
  last_turn_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (recipient, conversation_id)
);

CREATE TABLE IF NOT EXISTS agent_conversational_memories (
  owner_id uuid NOT NULL,
  field text NOT NULL CHECK (field IN (
    'shopping.allergy_diet',
    'shopping.taste',
    'shopping.equipment',
    'shopping.branch',
    'personal.transport',
    'personal.origin',
    'workshop.interests',
    'workshop.schedule',
    'workshop.budget'
  )),
  version integer NOT NULL CHECK (version > 0),
  value text NOT NULL CHECK (length(value) BETWEEN 1 AND 160),
  evidence jsonb NOT NULL,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, field, version)
);

CREATE INDEX IF NOT EXISTS agent_conversational_memories_active
  ON agent_conversational_memories (owner_id, field, version DESC);
