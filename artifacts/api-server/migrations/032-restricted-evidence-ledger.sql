-- Portable evidence state survives application/account deletion. Contains only
-- opaque references, lifecycle status and active integrity metadata.
-- This is a DB-side invariant, not an independent anti-rollback checkpoint.
CREATE TABLE IF NOT EXISTS restricted_evidence_ledger_clock (
  namespace_id uuid PRIMARY KEY,
  revision bigint NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991)
);
CREATE TABLE IF NOT EXISTS restricted_evidence_ledger (
  namespace_id uuid NOT NULL REFERENCES restricted_evidence_ledger_clock(namespace_id),
  case_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  state text NOT NULL CHECK(state IN ('pending','ready','deleted')),
  expires_at timestamptz NOT NULL,
  sealed_sha256 text,
  sealed_bytes integer,
  PRIMARY KEY(namespace_id,evidence_id),
  CHECK((state='ready' AND sealed_sha256 IS NOT NULL AND sealed_sha256 ~ '^[a-f0-9]{64}$'
    AND sealed_bytes IS NOT NULL AND sealed_bytes BETWEEN 1 AND 3145728)
    OR (state<>'ready' AND sealed_sha256 IS NULL AND sealed_bytes IS NULL))
);
CREATE INDEX IF NOT EXISTS restricted_evidence_ledger_namespace ON restricted_evidence_ledger(namespace_id,case_id,evidence_id);

CREATE OR REPLACE FUNCTION record_portable_evidence_state() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  source_row eligibility_sources%ROWTYPE;
  bits text[];
  existing restricted_evidence_ledger%ROWTYPE;
  ns uuid;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.staging_key NOT LIKE 'portable/%' THEN RETURN OLD; END IF;
    IF OLD.state<>'deleted' THEN
      RAISE EXCEPTION 'Portable evidence must be tombstoned before source deletion' USING ERRCODE='23514';
    END IF;
    bits := string_to_array(OLD.staging_key,'/');
    IF NOT EXISTS(SELECT 1 FROM restricted_evidence_ledger
      WHERE namespace_id=bits[3]::uuid AND evidence_id=OLD.id::uuid
        AND case_id=OLD.application_id::uuid AND state='deleted') THEN
      RAISE EXCEPTION 'Portable evidence deletion ledger is missing' USING ERRCODE='23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' AND (OLD.staging_key LIKE 'portable/%' OR NEW.staging_key LIKE 'portable/%') THEN
    IF OLD.staging_key IS DISTINCT FROM NEW.staging_key OR OLD.id IS DISTINCT FROM NEW.id
      OR OLD.application_id IS DISTINCT FROM NEW.application_id OR NEW.expires_at>OLD.expires_at
      OR (OLD.state='deleted' AND NEW.state<>'deleted')
      OR (OLD.state='ready' AND NEW.state='pending')
      OR (OLD.state='ready' AND NEW.state='ready' AND
          (NEW.sealed_sha256 IS DISTINCT FROM OLD.sealed_sha256 OR NEW.sealed_bytes IS DISTINCT FROM OLD.sealed_bytes)) THEN
      RAISE EXCEPTION 'Portable evidence identity, retention and sealed state are immutable' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.staging_key NOT LIKE 'portable/%' THEN RETURN NEW; END IF;
  source_row := NEW;
  bits := string_to_array(source_row.staging_key,'/');
  IF array_length(bits,1) IS DISTINCT FROM 6 OR bits[1]<>'portable' OR bits[2]<>'v2' OR bits[6]<>'incoming'
    OR bits[3] !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
    OR bits[4] IS DISTINCT FROM source_row.application_id OR bits[5] IS DISTINCT FROM source_row.id
    OR bits[4] !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
    OR bits[5] !~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' THEN
    RAISE EXCEPTION 'Invalid portable evidence reference' USING ERRCODE='23514';
  END IF;
  IF (source_row.state='ready' AND source_row.object_key IS DISTINCT FROM
        regexp_replace(source_row.staging_key,'/incoming$','/sealed'))
    OR (source_row.state<>'ready' AND (source_row.object_key IS NOT NULL
        OR source_row.sealed_sha256 IS NOT NULL OR source_row.sealed_bytes IS NOT NULL)) THEN
    RAISE EXCEPTION 'Invalid portable evidence metadata' USING ERRCODE='23514';
  END IF;
  ns := bits[3]::uuid;
  -- Serialize revisions within a namespace. A committed checkpoint cannot
  -- miss a later-committing row with a lower sequence number.
  INSERT INTO restricted_evidence_ledger_clock(namespace_id,revision) VALUES(ns,1) ON CONFLICT DO NOTHING;
  PERFORM revision FROM restricted_evidence_ledger_clock WHERE namespace_id=ns FOR UPDATE;
  SELECT * INTO existing FROM restricted_evidence_ledger WHERE namespace_id=ns AND evidence_id=source_row.id::uuid;
  IF FOUND THEN
    IF TG_OP='INSERT' OR existing.case_id<>source_row.application_id::uuid
      OR (existing.state='deleted' AND source_row.state<>'deleted') THEN
      RAISE EXCEPTION 'Portable evidence reference has already been used' USING ERRCODE='23514';
    END IF;
    IF existing.state=source_row.state AND existing.expires_at=source_row.expires_at
      AND existing.sealed_sha256 IS NOT DISTINCT FROM source_row.sealed_sha256
      AND existing.sealed_bytes IS NOT DISTINCT FROM source_row.sealed_bytes THEN RETURN NEW; END IF;
    UPDATE restricted_evidence_ledger SET state=source_row.state,expires_at=source_row.expires_at,
      sealed_sha256=source_row.sealed_sha256,sealed_bytes=source_row.sealed_bytes
      WHERE namespace_id=ns AND evidence_id=source_row.id::uuid;
  ELSE
    INSERT INTO restricted_evidence_ledger(namespace_id,case_id,evidence_id,state,expires_at,sealed_sha256,sealed_bytes)
      VALUES(ns,source_row.application_id::uuid,source_row.id::uuid,source_row.state,source_row.expires_at,source_row.sealed_sha256,source_row.sealed_bytes);
  END IF;
  UPDATE restricted_evidence_ledger_clock SET revision=revision+1 WHERE namespace_id=ns;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS portable_evidence_state_ledger ON eligibility_sources;
CREATE TRIGGER portable_evidence_state_ledger AFTER INSERT OR UPDATE OR DELETE ON eligibility_sources
  FOR EACH ROW EXECUTE FUNCTION record_portable_evidence_state();

-- Idempotent backfill of existing portable rows, if any. This cannot recreate
-- references purged before this migration; old backups are not certified by it.
UPDATE eligibility_sources SET state=state WHERE staging_key LIKE 'portable/%';
INSERT INTO platform_migrations(id) VALUES('032-restricted-evidence-ledger') ON CONFLICT DO NOTHING;
