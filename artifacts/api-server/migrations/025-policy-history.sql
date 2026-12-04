CREATE TABLE IF NOT EXISTS prelaunch_page_revisions (
 slug text NOT NULL REFERENCES prelaunch_pages(slug) ON DELETE CASCADE,
 version integer NOT NULL, title text NOT NULL, body text NOT NULL,
 status text NOT NULL CHECK(status IN('draft','published')),
 effective_at timestamptz NOT NULL DEFAULT now(),
 actor text REFERENCES "user"(id) ON DELETE SET NULL,
 PRIMARY KEY(slug,version)
);
