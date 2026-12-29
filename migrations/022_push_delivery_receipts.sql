CREATE TABLE push_delivery_receipts (
  message_id uuid NOT NULL,
  recipient uuid NOT NULL,
  endpoint text NOT NULL REFERENCES push_subscriptions(endpoint) ON DELETE CASCADE,
  result text NOT NULL CHECK (result IN ('sent', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, recipient, endpoint)
);

CREATE INDEX push_delivery_receipts_endpoint ON push_delivery_receipts (endpoint);
CREATE INDEX push_delivery_receipts_created_at ON push_delivery_receipts (created_at);
