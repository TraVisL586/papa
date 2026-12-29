ALTER TABLE agent_private_skills DROP CONSTRAINT agent_private_skills_domain_check;
ALTER TABLE agent_private_skills ADD CONSTRAINT agent_private_skills_domain_check
  CHECK (domain IN ('shopping', 'finance'));
ALTER TABLE agent_private_skills
  ADD COLUMN basis_case_id uuid,
  ADD COLUMN basis_revision integer,
  ADD CONSTRAINT agent_private_skills_finance_basis
    CHECK ((domain = 'finance' AND basis_case_id IS NOT NULL AND basis_revision IS NOT NULL)
      OR (domain = 'shopping' AND basis_case_id IS NULL AND basis_revision IS NULL)),
  ADD CONSTRAINT agent_private_skills_decision_basis
    FOREIGN KEY (basis_case_id, basis_revision) REFERENCES finance_repayment_decisions(case_id, revision);
