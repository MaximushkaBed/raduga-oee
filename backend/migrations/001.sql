CREATE TABLE IF NOT EXISTS members (
  username text PRIMARY KEY, password_hash text NOT NULL, organization_id text NOT NULL,
  display_name text NOT NULL, role text NOT NULL, machines text[] NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token text PRIMARY KEY, username text NOT NULL REFERENCES members, expires timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS batches (
  id uuid PRIMARY KEY, username text NOT NULL REFERENCES members, organization_id text NOT NULL,
  payload jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS shifts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, organization_id text NOT NULL,
  source text NOT NULL, machine text NOT NULL, code text NOT NULL, payload jsonb NOT NULL,
  UNIQUE (organization_id,source,machine,code)
);
CREATE TABLE IF NOT EXISTS assessments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, shift_id bigint NOT NULL REFERENCES shifts,
  event text NOT NULL, status text NOT NULL DEFAULT 'queued', result jsonb
);
CREATE TABLE IF NOT EXISTS decisions (
  shift_id bigint NOT NULL REFERENCES shifts, event text NOT NULL, revision integer NOT NULL,
  category text NOT NULL, comment text NOT NULL, author text NOT NULL REFERENCES members,
  created_at timestamptz NOT NULL DEFAULT now(), request_id uuid NOT NULL, expected_version integer NOT NULL,
  PRIMARY KEY(shift_id,event,revision), UNIQUE(author,request_id)
);
