ALTER TABLE app_accounts
  DROP CONSTRAINT IF EXISTS app_accounts_email_check;

ALTER TABLE app_accounts
  ALTER COLUMN email DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS username text,
  ADD COLUMN IF NOT EXISTS password_hash text;

UPDATE app_accounts SET username = email WHERE username IS NULL;

ALTER TABLE app_accounts
  ALTER COLUMN username SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_accounts_username_key') THEN
    ALTER TABLE app_accounts ADD CONSTRAINT app_accounts_username_key UNIQUE (username);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_accounts_username_check') THEN
    ALTER TABLE app_accounts ADD CONSTRAINT app_accounts_username_check CHECK (username = lower(username));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_accounts_email_lower_check') THEN
    ALTER TABLE app_accounts ADD CONSTRAINT app_accounts_email_lower_check CHECK (email IS NULL OR email = lower(email));
  END IF;
END
$$;
