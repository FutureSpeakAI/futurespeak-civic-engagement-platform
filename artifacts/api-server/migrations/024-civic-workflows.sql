CREATE TABLE IF NOT EXISTS civic_sources (
 id text PRIMARY KEY, url text NOT NULL, label text NOT NULL,
 checked_at timestamptz NOT NULL, status text NOT NULL CHECK(status IN('ok','failed')),
 error text NOT NULL DEFAULT '', version integer NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS civic_occurrences (
 id uuid PRIMARY KEY, canonical_key text NOT NULL UNIQUE, data jsonb NOT NULL,
 version integer NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS civic_imports (
 id uuid PRIMARY KEY, source_id text NOT NULL REFERENCES civic_sources(id),
 imported_by text REFERENCES "user"(id) ON DELETE SET NULL,
 observed_at timestamptz NOT NULL, status text NOT NULL, details jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS civic_agendas (
 id uuid PRIMARY KEY, occurrence_id uuid NOT NULL REFERENCES civic_occurrences(id),
 document_url text NOT NULL, document_version text NOT NULL, summary text NOT NULL,
 status text NOT NULL CHECK(status IN('unverified','reviewed')),
 decision text NOT NULL DEFAULT '', version integer NOT NULL DEFAULT 1,
 reviewed_by text REFERENCES "user"(id) ON DELETE SET NULL, reviewed_at timestamptz
);
CREATE TABLE IF NOT EXISTS townhall_office_identities (
 user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
 office_id text NOT NULL REFERENCES civic_directory(id),
 affiliation text NOT NULL CHECK(affiliation IN('office','staff','campaign')),
 verification_method text NOT NULL, verification_source text NOT NULL,
 verified_by text REFERENCES "user"(id) ON DELETE SET NULL,
 verified_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS townhall_questions (
 id uuid PRIMARY KEY, author_id text REFERENCES "user"(id) ON DELETE SET NULL,
 request_key uuid NOT NULL, office_id text REFERENCES civic_directory(id),
 title text NOT NULL, body text NOT NULL, state text NOT NULL DEFAULT 'suggested'
 CHECK(state IN('suggested','ready-to-send','sent','unanswered','declined','answered','removed')),
 public boolean NOT NULL DEFAULT false,
 reply text NOT NULL DEFAULT '', attribution text NOT NULL DEFAULT 'No verified office reply',
 private_note text NOT NULL DEFAULT '', attachment_ids jsonb NOT NULL DEFAULT '[]',
 delivery_evidence jsonb NOT NULL DEFAULT '{}', response_due_at timestamptz,
 history jsonb NOT NULL DEFAULT '[]', version integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(author_id,request_key)
);
