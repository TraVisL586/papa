CREATE TABLE IF NOT EXISTS shopping_stock_fixtures (
  recipient uuid NOT NULL,
  product_id integer NOT NULL,
  branch text NOT NULL,
  quantity integer,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (recipient, product_id, branch)
);

CREATE TRIGGER block_deleted_account_write
  BEFORE INSERT ON shopping_stock_fixtures
  FOR EACH ROW EXECUTE FUNCTION block_deleted_account_write('recipient');
