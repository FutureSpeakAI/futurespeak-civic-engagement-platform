-- A request that proved an old factor must never re-authorize its session
-- after factor replacement/reset, even if its after-hook finishes late.
-- Sequence order, unlike wall-clock timestamps, cannot move backwards.
CREATE SEQUENCE IF NOT EXISTS mfa_proof_order AS bigint CACHE 1;
ALTER TABLE membership ADD COLUMN IF NOT EXISTS mfa_invalid_before bigint NOT NULL DEFAULT 0;
ALTER TABLE membership ADD COLUMN IF NOT EXISTS mfa_factor_hash text NOT NULL DEFAULT '';
ALTER TABLE mfa_sessions ADD COLUMN IF NOT EXISTS proof_order bigint NOT NULL DEFAULT nextval('mfa_proof_order');
ALTER TABLE mfa_sessions ADD COLUMN IF NOT EXISTS factor_hash text NOT NULL DEFAULT '';
ALTER TABLE mfa_sessions ADD COLUMN IF NOT EXISTS factor_cutoff bigint NOT NULL DEFAULT 0;
-- Existing sessions remain signed in but must prove their factor again.
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM platform_migrations WHERE id='015-mfa-revocation-order') THEN
    DELETE FROM mfa_sessions;
  END IF;
END; $$;
UPDATE membership m SET mfa_factor_hash=encode(sha256(convert_to(f.secret,'UTF8')),'hex')
  FROM "twoFactor" f WHERE f."userId"=m.user_id
    AND m.mfa_factor_hash IS DISTINCT FROM encode(sha256(convert_to(f.secret,'UTF8')),'hex');

CREATE OR REPLACE FUNCTION invalidate_factor_proofs(account_id text,new_factor_hash text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO membership(user_id,mfa_invalid_before,mfa_factor_hash)
    SELECT id,nextval('mfa_proof_order'),coalesce(new_factor_hash,'') FROM "user" WHERE id=account_id
    ON CONFLICT(user_id) DO UPDATE
      SET mfa_invalid_before=greatest(membership.mfa_invalid_before,EXCLUDED.mfa_invalid_before),
          mfa_factor_hash=coalesce(new_factor_hash,membership.mfa_factor_hash);
END;
$$;

CREATE OR REPLACE FUNCTION factor_material_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    PERFORM invalidate_factor_proofs(OLD."userId",'');
    RETURN OLD;
  ELSIF TG_OP='INSERT' THEN
    PERFORM invalidate_factor_proofs(NEW."userId",encode(sha256(convert_to(NEW.secret,'UTF8')),'hex'));
  ELSIF NEW.secret IS DISTINCT FROM OLD.secret OR NEW."userId" IS DISTINCT FROM OLD."userId" THEN
    PERFORM invalidate_factor_proofs(OLD."userId",CASE WHEN NEW."userId"=OLD."userId" THEN encode(sha256(convert_to(NEW.secret,'UTF8')),'hex') ELSE '' END);
    IF NEW."userId" IS DISTINCT FROM OLD."userId" THEN
      PERFORM invalidate_factor_proofs(NEW."userId",encode(sha256(convert_to(NEW.secret,'UTF8')),'hex'));
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS invalidate_factor_material_proofs ON "twoFactor";
CREATE TRIGGER invalidate_factor_material_proofs
  AFTER INSERT OR DELETE OR UPDATE OF secret,"userId" ON "twoFactor"
  FOR EACH ROW EXECUTE FUNCTION factor_material_changed();

CREATE OR REPLACE FUNCTION factor_disabled() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."twoFactorEnabled" IS TRUE AND NEW."twoFactorEnabled" IS NOT TRUE THEN
    PERFORM invalidate_factor_proofs(NEW.id,NULL);
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS invalidate_disabled_factor_proofs ON "user";
CREATE TRIGGER invalidate_disabled_factor_proofs
  AFTER UPDATE OF "twoFactorEnabled" ON "user"
  FOR EACH ROW EXECUTE FUNCTION factor_disabled();

INSERT INTO platform_migrations(id) VALUES('015-mfa-revocation-order') ON CONFLICT DO NOTHING;
