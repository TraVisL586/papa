-- PAPA v3.7.1: align agent_conversational_memories field CHECK constraint with TASK_MEMORY_FIELDS
-- and add atomic 'executing' claim status to proactive_action_ledger.

DO $$
DECLARE
  r record;
BEGIN
  IF to_regclass('public.agent_conversational_memories') IS NOT NULL THEN
    FOR r IN
      SELECT c.conname
      FROM pg_constraint c
      WHERE c.conrelid = 'public.agent_conversational_memories'::regclass
        AND c.contype = 'c'
        AND pg_get_constraintdef(c.oid) LIKE '%field%'
        AND (
          pg_get_constraintdef(c.oid) LIKE '%shopping.allergy_diet%'
          OR pg_get_constraintdef(c.oid) LIKE '%IN (%'
          OR pg_get_constraintdef(c.oid) LIKE '%ANY (%'
        )
    LOOP
      EXECUTE format(
        'ALTER TABLE public.agent_conversational_memories DROP CONSTRAINT IF EXISTS %I',
        r.conname
      );
    END LOOP;

    ALTER TABLE public.agent_conversational_memories
      DROP CONSTRAINT IF EXISTS agent_conversational_memories_field_check;

    ALTER TABLE public.agent_conversational_memories
      ADD CONSTRAINT agent_conversational_memories_field_check CHECK (field IN (
        'shopping.allergy_diet',
        'shopping.taste',
        'shopping.equipment',
        'shopping.branch',
        'personal.transport',
        'personal.origin',
        'personal.communication_style',
        'personal.routine',
        'study.focus_hours',
        'study.courses',
        'finance.savings_goal',
        'workshop.interests',
        'workshop.schedule',
        'workshop.budget'
      ));
  END IF;
END $$;

DO $$
DECLARE
  r record;
BEGIN
  IF to_regclass('public.proactive_action_ledger') IS NOT NULL THEN
    FOR r IN
      SELECT c.conname
      FROM pg_constraint c
      WHERE c.conrelid = 'public.proactive_action_ledger'::regclass
        AND c.contype = 'c'
        AND pg_get_constraintdef(c.oid) LIKE '%status%'
        AND pg_get_constraintdef(c.oid) LIKE '%prepared%'
    LOOP
      EXECUTE format(
        'ALTER TABLE public.proactive_action_ledger DROP CONSTRAINT IF EXISTS %I',
        r.conname
      );
    END LOOP;

    ALTER TABLE public.proactive_action_ledger
      DROP CONSTRAINT IF EXISTS proactive_action_ledger_status_check;

    ALTER TABLE public.proactive_action_ledger
      ADD CONSTRAINT proactive_action_ledger_status_check CHECK (status IN (
        'prepared',
        'executing',
        'applied',
        'undone',
        'dismissed',
        'expired',
        'failed'
      ));
  END IF;
END $$;
