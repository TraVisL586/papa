ALTER TABLE agent_chat_turns
  ADD COLUMN conversation_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000';

ALTER TABLE agent_chat_turns DROP CONSTRAINT agent_chat_turns_pkey,
  ADD PRIMARY KEY (recipient, conversation_id, id);

CREATE INDEX agent_chat_turns_conversation_recent
  ON agent_chat_turns (recipient, conversation_id, created_at DESC, id DESC);
