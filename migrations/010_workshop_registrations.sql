CREATE TABLE IF NOT EXISTS workshop_registrations (
  id uuid PRIMARY KEY,
  recipient uuid NOT NULL,
  idempotency_key text,
  event_slug text NOT NULL,
  event_name text NOT NULL,
  event_location text,
  starts_at timestamptz,
  ends_at timestamptz,
  item_id integer,
  item_name text,
  amount_vnd bigint NOT NULL CHECK (amount_vnd >= 0),
  currency text NOT NULL DEFAULT 'VND' CHECK (currency = 'VND'),
  pretix_order_code text,
  pretix_order_secret text,
  pretix_status text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'expired', 'cancelled')),
  attendee_name text,
  attendee_email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS workshop_registrations_recipient_created_idx
  ON workshop_registrations (recipient, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS workshop_registrations_recipient_idempotency_idx
  ON workshop_registrations (recipient, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS workshop_registrations_event_order_idx
  ON workshop_registrations (event_slug, pretix_order_code)
  WHERE pretix_order_code IS NOT NULL;
