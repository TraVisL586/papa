-- Source clock and user choices belong to the same wallet aggregate/revision.
ALTER TABLE wallet_demo_sessions ADD COLUMN finance_studio jsonb NOT NULL DEFAULT '{}';
