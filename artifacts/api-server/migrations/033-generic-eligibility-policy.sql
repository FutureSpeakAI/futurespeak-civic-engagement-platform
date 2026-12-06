-- Additive only. Legacy policies and their original election fields stay intact.
-- New generic policies use a stable identifier from their versioned event list.
ALTER TABLE eligibility_applications ADD COLUMN IF NOT EXISTS qualifying_event_id text
  CHECK (qualifying_event_id IS NULL OR (length(qualifying_event_id)<=64 AND qualifying_event_id ~ '^[a-z0-9]+([-_][a-z0-9]+)*$'));
INSERT INTO platform_migrations(id) VALUES('033-generic-eligibility-policy') ON CONFLICT DO NOTHING;
