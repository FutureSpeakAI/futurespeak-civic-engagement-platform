-- Empty operational structures only. No real identities, terms or recipients are seeded.
-- The existing migrator replays ordered SQL files. This entire revision is one
-- atomic, serialized, repeat-safe operation, including its completion marker.
DO $migration$
BEGIN
PERFORM pg_advisory_xact_lock(hashtextextended('migration:029-private-finishing-stage',0));
IF EXISTS(SELECT 1 FROM platform_migrations WHERE id='029-private-finishing-stage') THEN RETURN; END IF;
CREATE TABLE civic_bodies (
 id uuid PRIMARY KEY, name text NOT NULL, version integer NOT NULL DEFAULT 1
);
ALTER TABLE civic_occurrences
 ADD COLUMN body_id uuid REFERENCES civic_bodies(id),
 ADD COLUMN office_id text REFERENCES civic_directory(id);
CREATE TABLE townhall_terms (
 id uuid PRIMARY KEY, office_id text NOT NULL REFERENCES civic_directory(id),
 holder_id text REFERENCES "user"(id) ON DELETE SET NULL, label text NOT NULL,
 starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
 status text NOT NULL CHECK(status IN ('active','revoked')),
 version integer NOT NULL DEFAULT 1, CHECK(ends_at>starts_at)
);
CREATE TABLE townhall_elections (
 id uuid PRIMARY KEY, label text NOT NULL, election_date date NOT NULL,
 status text NOT NULL CHECK(status IN ('active','revoked')), version integer NOT NULL DEFAULT 1
);
CREATE TABLE townhall_candidacies (
 id uuid PRIMARY KEY, office_id text NOT NULL REFERENCES civic_directory(id),
 election_id uuid NOT NULL REFERENCES townhall_elections(id),
 user_id text REFERENCES "user"(id) ON DELETE SET NULL, label text NOT NULL,
 starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
 status text NOT NULL CHECK(status IN ('active','revoked')),
 version integer NOT NULL DEFAULT 1, CHECK(ends_at>starts_at)
);
CREATE TABLE townhall_authorities (
 id uuid PRIMARY KEY, user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 office_id text NOT NULL REFERENCES civic_directory(id),
 affiliation text NOT NULL CHECK(affiliation IN ('office','staff','campaign')),
 term_id uuid REFERENCES townhall_terms(id), candidacy_id uuid REFERENCES townhall_candidacies(id),
 context_version integer NOT NULL, election_version integer,
 valid_from timestamptz NOT NULL, valid_until timestamptz NOT NULL,
 verification_method text NOT NULL, verification_source text NOT NULL,
 verified_by text REFERENCES "user"(id) ON DELETE SET NULL, verified_at timestamptz NOT NULL DEFAULT now(),
 revoked_at timestamptz, reason text NOT NULL DEFAULT '', version integer NOT NULL DEFAULT 1,
 CHECK(valid_until>valid_from),
 CHECK((affiliation='campaign' AND candidacy_id IS NOT NULL AND term_id IS NULL)
    OR (affiliation IN ('office','staff') AND term_id IS NOT NULL AND candidacy_id IS NULL))
);
CREATE INDEX townhall_authorities_subject ON townhall_authorities(user_id,office_id);
ALTER TABLE townhall_questions
 ADD COLUMN civic_context jsonb NOT NULL DEFAULT '{}',
 ADD COLUMN reply_identity jsonb NOT NULL DEFAULT '{}';
CREATE TABLE civic_preparation_links (
 user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE, draft_key text NOT NULL,
 report_id text REFERENCES content(id) ON DELETE SET NULL,
 question_id uuid REFERENCES townhall_questions(id) ON DELETE SET NULL,
 PRIMARY KEY(user_id,draft_key)
);
-- Recipient identity is keyed, not exposed through an unauthenticated endpoint.
CREATE TABLE mail_dispatches (
 job_id text PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 recipient_key text NOT NULL, recipient_masked text NOT NULL, purpose text NOT NULL,
 provider_id text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE mail_feedback_events (
 id uuid PRIMARY KEY, event_id text NOT NULL UNIQUE, fingerprint text NOT NULL,
 job_id text NOT NULL REFERENCES mail_dispatches(job_id) ON DELETE CASCADE,
 type text NOT NULL CHECK(type IN ('temporary','permanent','complaint','delivered')),
 occurred_at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
 status text NOT NULL
);
CREATE TABLE mail_suppressions (
 id uuid PRIMARY KEY, recipient_key text NOT NULL UNIQUE, recipient_masked text NOT NULL,
 reason text NOT NULL CHECK(reason IN ('temporary','permanent','complaint')),
 temporary_until timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform_migrations(id) VALUES('029-private-finishing-stage') ON CONFLICT DO NOTHING;
END
$migration$;
