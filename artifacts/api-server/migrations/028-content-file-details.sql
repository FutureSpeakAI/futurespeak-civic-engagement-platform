-- General publication assets only. No eligibility-source tables or data are changed.
ALTER TABLE media ADD COLUMN IF NOT EXISTS filename text NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
