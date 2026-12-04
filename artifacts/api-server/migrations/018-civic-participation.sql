CREATE TABLE IF NOT EXISTS political_capital_votes (
  id text PRIMARY KEY,
  voter_id text REFERENCES "user"(id) ON DELETE SET NULL,
  author_id text REFERENCES "user"(id) ON DELETE SET NULL,
  record_id text REFERENCES content(id) ON DELETE SET NULL,
  canonical_id text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  review_state text NOT NULL DEFAULT 'clear'
    CHECK (review_state IN ('clear','held','invalidated','reversed')),
  effective boolean NOT NULL DEFAULT false,
  reason text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS political_capital_votes_identity
  ON political_capital_votes(voter_id,canonical_id) WHERE voter_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS political_capital_votes_author
  ON political_capital_votes(author_id,record_id) WHERE effective;

CREATE TABLE IF NOT EXISTS political_capital_ledger (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  origin text NOT NULL CHECK (origin IN ('community-recognition','civic-contribution')),
  amount integer NOT NULL CHECK (amount <> 0),
  source_key text NOT NULL UNIQUE,
  evidence_key text,
  evidence_label text,
  reason text NOT NULL,
  base_amount integer,
  activity_date date NOT NULL DEFAULT current_date,
  rule_version text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS political_capital_ledger_user
  ON political_capital_ledger(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS political_capital_ledger_civic_period
  ON political_capital_ledger(user_id,activity_date) WHERE origin='civic-contribution';

CREATE TABLE IF NOT EXISTS civic_contributions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN (
    'publish-blog','helpful-comment','follow-meeting','community-event',
    'meeting-notes','public-comment','petition-action','public-record-request',
    'substantive-followup','accessibility-contribution','civic-record-correction'
  )),
  evidence_key text NOT NULL,
  event_id text REFERENCES content(id) ON DELETE SET NULL,
  petition_key text,
  description text NOT NULL,
  evidence_label text NOT NULL CHECK (evidence_label IN ('recorded-by-site','self-reported','corroborated')),
  completion_state text NOT NULL CHECK (completion_state IN ('prepared','submitted','delivered','reviewed')),
  status text NOT NULL CHECK (status IN ('pending-review','awarded','declined','reversed')),
  base_amount integer NOT NULL DEFAULT 0,
  awarded_amount integer NOT NULL DEFAULT 0,
  activity_date date NOT NULL,
  period_week date NOT NULL,
  period_month date NOT NULL,
  rule_version text NOT NULL,
  reviewed_by text REFERENCES "user"(id) ON DELETE SET NULL,
  review_reason text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,evidence_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS civic_petition_action_once
  ON civic_contributions(user_id,petition_key)
  WHERE category='petition-action' AND petition_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS civic_contributions_user_period
  ON civic_contributions(user_id,period_week,period_month,category);

CREATE TABLE IF NOT EXISTS political_capital_appeals (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  ledger_id text REFERENCES political_capital_ledger(id) ON DELETE SET NULL,
  contribution_id text REFERENCES civic_contributions(id) ON DELETE SET NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewing','resolved','dismissed')),
  response text,
  reviewed_by text REFERENCES "user"(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(ledger_id,contribution_id)=1)
);

INSERT INTO platform_migrations(id) VALUES('018-civic-participation') ON CONFLICT DO NOTHING;
