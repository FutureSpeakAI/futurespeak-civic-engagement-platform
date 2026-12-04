-- Versioned, owner-only research handoffs stay separate from published civic records.
CREATE TABLE IF NOT EXISTS prelaunch_research(
  id text PRIMARY KEY,
  data jsonb NOT NULL,
  status text NOT NULL DEFAULT 'private_review_draft'
    CHECK(status IN('private_review_draft','integrated','approved')),
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
