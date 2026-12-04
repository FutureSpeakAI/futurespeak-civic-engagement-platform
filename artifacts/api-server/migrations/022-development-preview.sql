-- Development-only grants are provisioned explicitly, never during server startup.
CREATE TABLE IF NOT EXISTS development_preview_grants (
  id text PRIMARY KEY,
  subject text NOT NULL,
  user_id text UNIQUE REFERENCES "user"(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  enrolled_at timestamptz,
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '7 days')
);
