CREATE TABLE IF NOT EXISTS eligibility_policies (
  version integer PRIMARY KEY,
  rules jsonb NOT NULL,
  changed_by text,
  changed_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL
);
CREATE TABLE IF NOT EXISTS eligibility_applications (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  policy_version integer NOT NULL REFERENCES eligibility_policies(version),
  election_year integer,
  election_type text CHECK(election_type IN ('primary','runoff')),
  jurisdiction text NOT NULL DEFAULT '',
  consent_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','submitted','correction','accepted','denied','withdrawn','expired')),
  participation text NOT NULL DEFAULT 'pending',
  residency text NOT NULL DEFAULT 'pending',
  participation_reason text NOT NULL DEFAULT '',
  residency_reason text NOT NULL DEFAULT '',
  reviewer text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '30 days',
  revision integer NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS eligibility_applicant ON eligibility_applications(user_id,created_at DESC);
ALTER TABLE eligibility_applications ALTER COLUMN election_year DROP NOT NULL;
ALTER TABLE eligibility_applications ALTER COLUMN election_type DROP NOT NULL;
CREATE TABLE IF NOT EXISTS eligibility_sources (
  id text PRIMARY KEY,
  application_id text NOT NULL REFERENCES eligibility_applications(id) ON DELETE CASCADE,
  category text NOT NULL CHECK(category IN ('participation','residency')),
  content_type text NOT NULL,
  size integer NOT NULL CHECK(size>0 AND size<=3145728),
  staging_key text NOT NULL,
  object_key text,
  upload_expires_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','ready','deleted')),
  UNIQUE(application_id,category)
);
-- Survives account/application deletion so a still-valid PUT capability cannot
-- recreate a source after its FK-linked metadata disappeared.
CREATE TABLE IF NOT EXISTS eligibility_upload_cleanup (
  source_id text PRIMARY KEY,
  upload_expires_at timestamptz NOT NULL
);
