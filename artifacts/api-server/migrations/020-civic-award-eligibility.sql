ALTER TABLE civic_contributions ADD COLUMN IF NOT EXISTS badge_eligible boolean NOT NULL DEFAULT true;
ALTER TABLE civic_contributions ADD COLUMN IF NOT EXISTS participation_method text
  CHECK(participation_method IS NULL OR participation_method IN ('in-person','remote','recording','accessible-remote'));
ALTER TABLE civic_contributions ADD COLUMN IF NOT EXISTS subject_key text;
CREATE UNIQUE INDEX IF NOT EXISTS civic_followup_subject_once
  ON civic_contributions(user_id,subject_key)
  WHERE category='substantive-followup' AND subject_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS civic_event_action_once
  ON civic_contributions(user_id,category,event_id)
  WHERE event_id IS NOT NULL AND category IN ('follow-meeting','community-event');
INSERT INTO platform_migrations(id) VALUES('020-civic-award-eligibility') ON CONFLICT DO NOTHING;
