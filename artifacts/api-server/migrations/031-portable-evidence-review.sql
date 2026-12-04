-- Additive, default-deny scoped review and portable evidence metadata.
ALTER TABLE eligibility_sources ADD COLUMN IF NOT EXISTS sealed_sha256 text;
ALTER TABLE eligibility_sources ADD COLUMN IF NOT EXISTS sealed_bytes integer;
CREATE TABLE IF NOT EXISTS eligibility_review_assignments (
  application_id text NOT NULL REFERENCES eligibility_applications(id) ON DELETE CASCADE,
  reviewer_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  assigned_by text NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  PRIMARY KEY(application_id,reviewer_id)
);
CREATE TABLE IF NOT EXISTS eligibility_review_decisions (
  id text PRIMARY KEY,
  application_id text NOT NULL REFERENCES eligibility_applications(id) ON DELETE CASCADE,
  application_revision integer NOT NULL,
  policy_version integer NOT NULL REFERENCES eligibility_policies(version),
  reviewer_id text NOT NULL,
  decision text NOT NULL CHECK(decision IN ('accepted','denied','correction')),
  reason_codes jsonb NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(application_id,application_revision)
);
CREATE TABLE IF NOT EXISTS eligibility_review_appeals (
  id text PRIMARY KEY,
  decision_id text NOT NULL UNIQUE REFERENCES eligibility_review_decisions(id) ON DELETE CASCADE,
  application_id text NOT NULL REFERENCES eligibility_applications(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK(reason IN ('record-error','procedure','other')),
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','upheld','reopened')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  resolved_by text,
  resolved_at timestamptz
);
INSERT INTO platform_migrations(id) VALUES('031-portable-evidence-review') ON CONFLICT DO NOTHING;
