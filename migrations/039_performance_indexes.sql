-- Performance indexes for hot wallet, inbox, repayment, workshop, and demo queries.
-- All statements are idempotent so repeated runs remain safe.

CREATE INDEX IF NOT EXISTS wallet_demo_transactions_recipient_occurred_idx
  ON wallet_demo_transactions (recipient, occurred_at DESC, id);

CREATE INDEX IF NOT EXISTS actionable_inbox_recipient_case_idx
  ON actionable_inbox (recipient, case_kind, case_id);

CREATE INDEX IF NOT EXISTS finance_repayment_cases_active_idx
  ON finance_repayment_cases (recipient, status, review_at)
  WHERE archived_view IS NULL;

CREATE INDEX IF NOT EXISTS finance_repayment_cases_archived_ref_idx
  ON finance_repayment_cases (recipient, reference)
  WHERE archived_view IS NOT NULL AND reference IS NOT NULL;

CREATE INDEX IF NOT EXISTS demo_cases_recipient_idx
  ON demo_cases (recipient);

CREATE INDEX IF NOT EXISTS workshop_watches_state_recipient_idx
  ON workshop_watches (state, recipient);

CREATE INDEX IF NOT EXISTS workshop_conflict_alerts_unresolved_idx
  ON workshop_conflict_alerts (registration_id, created_at DESC)
  WHERE resolved_at IS NULL;
