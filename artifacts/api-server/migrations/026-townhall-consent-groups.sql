ALTER TABLE townhall_questions
 ADD COLUMN IF NOT EXISTS publication_consent boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS resident_attribution text NOT NULL DEFAULT 'anonymous'
   CHECK(resident_attribution IN ('anonymous','pseudonym')),
 ADD COLUMN IF NOT EXISTS duplicate_of uuid REFERENCES townhall_questions(id) ON DELETE SET NULL;
ALTER TABLE media ADD COLUMN IF NOT EXISTS privacy_scope text NOT NULL DEFAULT 'general'
 CHECK(privacy_scope IN ('general','townhall'));
INSERT INTO platform_migrations(id) VALUES('026-townhall-consent-groups') ON CONFLICT DO NOTHING;
