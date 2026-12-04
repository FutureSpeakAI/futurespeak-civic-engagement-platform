ALTER TABLE member_drafts DROP CONSTRAINT IF EXISTS member_drafts_kind_check;
ALTER TABLE member_drafts ADD CONSTRAINT member_drafts_kind_check
  CHECK(kind IN ('comment','article','civic'));
INSERT INTO platform_migrations(id) VALUES('019-private-civic-drafts') ON CONFLICT DO NOTHING;
