-- Existing notes remain unconfirmed historical records. No approval is seeded.
ALTER TABLE readiness_evidence ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1 CHECK(version>0);
ALTER TABLE readiness_evidence ADD COLUMN IF NOT EXISTS reference text NOT NULL DEFAULT '';
ALTER TABLE readiness_evidence ADD COLUMN IF NOT EXISTS recording_kind text NOT NULL DEFAULT 'legacy_unattested'
  CHECK(recording_kind IN('legacy_unattested','operator_recorded'));
ALTER TABLE readiness_evidence ADD COLUMN IF NOT EXISTS attestation text NOT NULL DEFAULT '';
ALTER TABLE readiness_evidence ADD COLUMN IF NOT EXISTS recorded_at timestamptz NOT NULL DEFAULT now();
INSERT INTO platform_migrations(id) VALUES('034-operator-readiness') ON CONFLICT DO NOTHING;
