DO $migration$
BEGIN
PERFORM pg_advisory_xact_lock(hashtextextended('migration:030-source-review-provider-correlation',0));
IF EXISTS(SELECT 1 FROM platform_migrations WHERE id='030-source-review-provider-correlation') THEN RETURN; END IF;
ALTER TABLE civic_bodies ADD COLUMN data jsonb NOT NULL DEFAULT '{}';
ALTER TABLE civic_sources ADD COLUMN review jsonb NOT NULL DEFAULT '{}';
ALTER TABLE mail_feedback_events ADD COLUMN provider_message_id text;
CREATE TABLE mail_provider_messages (
 provider_message_id text PRIMARY KEY,
 job_id text NOT NULL REFERENCES mail_dispatches(job_id) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mail_provider_messages_job ON mail_provider_messages(job_id);
CREATE TABLE civic_directory_revisions (
 directory_id text NOT NULL REFERENCES civic_directory(id),version integer NOT NULL,
 snapshot jsonb NOT NULL,recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(directory_id,version)
);
INSERT INTO platform_migrations(id) VALUES('030-source-review-provider-correlation') ON CONFLICT DO NOTHING;
END
$migration$;
