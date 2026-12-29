CREATE TABLE agent_adaptive_evidence (
  owner_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  field text NOT NULL CHECK (field = 'shopping.branch'),
  value text NOT NULL CHECK (length(value) BETWEEN 1 AND 120),
  cart_revision integer NOT NULL CHECK (cart_revision > 0),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (owner_id, id),
  UNIQUE (owner_id, cart_revision)
);

CREATE INDEX agent_adaptive_evidence_recent
  ON agent_adaptive_evidence (owner_id, recorded_at DESC, id DESC);

CREATE TABLE agent_adaptive_preferences (
  owner_id uuid NOT NULL,
  field text NOT NULL CHECK (field = 'shopping.branch'),
  version integer NOT NULL CHECK (version > 0),
  value text NOT NULL,
  evidence_ids uuid[] NOT NULL CHECK (cardinality(evidence_ids) BETWEEN 2 AND 8),
  review_id uuid NOT NULL,
  PRIMARY KEY (owner_id, field, version),
  UNIQUE (owner_id, field, review_id)
);

CREATE TABLE agent_private_skills (
  owner_id uuid NOT NULL,
  domain text NOT NULL CHECK (domain = 'shopping'),
  version integer NOT NULL CHECK (version > 0),
  instructions text NOT NULL CHECK (length(instructions) BETWEEN 1 AND 1200),
  review_id uuid NOT NULL,
  PRIMARY KEY (owner_id, domain, version),
  UNIQUE (owner_id, domain, review_id)
);
