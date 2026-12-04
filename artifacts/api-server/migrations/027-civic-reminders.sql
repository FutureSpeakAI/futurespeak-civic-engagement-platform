CREATE TABLE IF NOT EXISTS civic_reminders (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  occurrence_id uuid NOT NULL REFERENCES civic_occurrences(id) ON DELETE CASCADE,
  occurrence_version integer NOT NULL,
  version integer NOT NULL DEFAULT 1,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  UNIQUE(user_id,occurrence_id)
);
INSERT INTO platform_migrations(id) VALUES('027-civic-reminders') ON CONFLICT DO NOTHING;
