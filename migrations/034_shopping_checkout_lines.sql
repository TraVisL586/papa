ALTER TABLE test_payments
  ADD COLUMN IF NOT EXISTS shopping_checkout_lines jsonb;
