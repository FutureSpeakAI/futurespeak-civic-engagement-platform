-- Separate access approval from authentication and moderation restrictions.
ALTER TABLE membership ADD COLUMN IF NOT EXISTS access_approval text NOT NULL DEFAULT 'pending'
  CHECK(access_approval IN('pending','approved','denied'));
CREATE TABLE IF NOT EXISTS prelaunch_pages(
  slug text PRIMARY KEY,title text NOT NULL,body text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK(status IN('draft','published')),
  version integer NOT NULL DEFAULT 1,updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS civic_directory(
  id text PRIMARY KEY,data jsonb NOT NULL,version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'provisional' CHECK(status IN('provisional','verified','needs_review')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS private_intake(
  id text PRIMARY KEY,user_id text REFERENCES "user"(id) ON DELETE SET NULL,
  request_hash text NOT NULL UNIQUE,receipt_hash text NOT NULL UNIQUE,
  type text NOT NULL,subject text NOT NULL,body text NOT NULL,email text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'received',reply text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1,created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS readiness_evidence(
  id text PRIMARY KEY,status text NOT NULL CHECK(status IN('verified','failing','blocked','not_tested')),
  evidence text NOT NULL,tested_version text NOT NULL,evidence_at timestamptz NOT NULL,
  next_action text NOT NULL,recorded_by text REFERENCES "user"(id) ON DELETE SET NULL
);
