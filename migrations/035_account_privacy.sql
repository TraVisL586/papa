ALTER TABLE app_accounts ADD COLUMN ai_memory_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE app_sessions ADD COLUMN authenticated_at timestamptz;
ALTER TABLE app_sessions ADD COLUMN last_seen_at timestamptz;
ALTER TABLE app_oauth_states ADD COLUMN session_id uuid REFERENCES app_sessions(id) ON DELETE CASCADE;
ALTER TABLE appointment_calendar_connections ADD COLUMN google_identity_hash bytea;

CREATE TABLE app_account_policy_events (
  id bigserial PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES app_accounts(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('terms', 'privacy', 'ai-memory', 'calendar-read', 'calendar-write')),
  version text NOT NULL,
  granted boolean NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX app_account_policy_events_latest ON app_account_policy_events (account_id, purpose, id DESC);

CREATE TABLE app_account_deletions (
  account_id uuid PRIMARY KEY,
  receipt_hash bytea NOT NULL UNIQUE,
  requested_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app_google_revocations (
  recipient uuid PRIMARY KEY,
  google_identity_hash bytea,
  token_ciphertext text,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'complete', 'needs-attention')),
  attempts integer NOT NULL DEFAULT 0,
  retry_at timestamptz NOT NULL DEFAULT now(),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX app_google_revocations_identity ON app_google_revocations (google_identity_hash) WHERE google_identity_hash IS NOT NULL;

CREATE FUNCTION block_deleted_account_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner uuid := (to_jsonb(NEW)->>TG_ARGV[0])::uuid;
BEGIN
  IF NOT pg_try_advisory_xact_lock_shared(hashtextextended(owner::text, 71)) THEN
    RAISE EXCEPTION 'Account deletion is in progress' USING ERRCODE = '23503';
  END IF;
  IF EXISTS (SELECT 1 FROM app_account_deletions WHERE account_id=owner) THEN
    RAISE EXCEPTION 'Account was deleted' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'agent_conversation_summaries', 'agent_chat_turns', 'appointment_preferences', 'appointment_cases',
    'appointment_calendar_authorizations', 'appointment_calendar_connections', 'personal_profiles',
    'actionable_inbox', 'push_subscriptions', 'shopping_watches', 'shopping_conversations', 'test_payments',
    'workshop_conflict_alerts', 'workshop_registrations', 'workshop_profiles', 'workshop_watches',
    'finance_cashflow_watches', 'finance_repayment_cases', 'wallet_demo_sessions', 'demo_cases'
  ] LOOP
    EXECUTE format('CREATE TRIGGER block_deleted_account_write BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION block_deleted_account_write(%L)', table_name, 'recipient');
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY[
    'agent_conversational_memories', 'agent_adaptive_preferences', 'agent_adaptive_evidence',
    'agent_private_skills', 'app_background_runs'
  ] LOOP
    EXECUTE format('CREATE TRIGGER block_deleted_account_write BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION block_deleted_account_write(%L)', table_name, 'owner_id');
  END LOOP;
END;
$$;
