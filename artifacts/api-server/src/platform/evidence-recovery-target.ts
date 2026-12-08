/** Offline recovery target checks. No application pool, configuration or HTTP. */
import type {PoolClient} from "pg";

type Client = Pick<PoolClient, "query">;
const fingerprint = /^[a-f0-9]{32}$/;
export const RECOVERY_GUARD_SCHEMA = "fcep_recovery_guard";
function refuse(): never { throw Error("Recovery requires a dedicated, owned, empty and inactive target database"); }

export async function assertRecoverySourceUnheld(client: Client) {
  const {rows: [row]} = await client.query("SELECT to_regnamespace('fcep_recovery_guard') IS NOT NULL AS held");
  if (!row || row.held !== false) throw Error("A held recovery database cannot be used as a capture source");
}

export async function assertNoOtherRecoveryConnections(client: Client) {
  const {rows: [row]} = await client.query("SELECT count(*)::int AS connections FROM pg_stat_activity WHERE datid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND pid<>pg_backend_pid()");
  if (!row || row.connections !== 0) refuse();
}

/** A database name/fingerprint alone is not an emptiness check. Count every
 * relation kind and non-system routine/type/schema, not just public tables.
 * A session advisory lock serializes this tool; stopped-service custody remains
 * an explicit operator requirement against other same-role clients. */
export async function prepareRecoveryTarget(client: Client, options: {
  database: string; expectedFingerprint: string; sourceFingerprint: string;
}) {
  if (!fingerprint.test(options.expectedFingerprint) || !fingerprint.test(options.sourceFingerprint) ||
      options.expectedFingerprint === options.sourceFingerprint) refuse();
  const {rows: [identity]} = await client.query(`SELECT current_database() AS name,
    md5(current_database()||':'||coalesce(current_setting('neon.branch_id',true),'')) AS fingerprint,
    current_setting('transaction_read_only') AS read_only,
    d.datdba=(SELECT oid FROM pg_roles WHERE rolname=current_user) AS owned,
    d.datistemplate AS template,d.datallowconn AS connectable
    FROM pg_database d WHERE d.datname=current_database()`);
  if (!identity || identity.name !== options.database || identity.fingerprint !== options.expectedFingerprint ||
      identity.read_only !== "off" || identity.owned !== true || identity.template !== false || identity.connectable !== true) refuse();
  const {rows: [lock]} = await client.query("SELECT pg_try_advisory_lock(1178813776,1) AS acquired");
  if (lock?.acquired !== true) refuse();
  await assertNoOtherRecoveryConnections(client);
  const {rows: [catalog]} = await client.query(`SELECT count(*)::int AS objects FROM (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname NOT IN('pg_catalog','information_schema','pg_toast') AND n.nspname !~ '^pg_(toast_)?temp_[0-9]+$'
    UNION ALL SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname NOT IN('pg_catalog','information_schema')
    UNION ALL SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
      WHERE n.nspname NOT IN('pg_catalog','information_schema','pg_toast') AND n.nspname !~ '^pg_(toast_)?temp_[0-9]+$'
    UNION ALL SELECT 1 FROM pg_namespace WHERE nspname NOT IN('public','pg_catalog','information_schema','pg_toast')
      AND nspname !~ '^pg_(toast_)?temp_[0-9]+$'
    UNION ALL SELECT 1 FROM pg_extension WHERE extname<>'plpgsql'
    UNION ALL SELECT 1 FROM pg_event_trigger
    UNION ALL SELECT 1 FROM pg_publication
    UNION ALL SELECT 1 FROM pg_foreign_server
    UNION ALL SELECT 1 FROM pg_subscription WHERE subdbid=(SELECT oid FROM pg_database WHERE datname=current_database())
  ) unsafe`);
  if (!catalog || catalog.objects !== 0) refuse();
  return {fingerprint: identity.fingerprint as string};
}

/** This sentinel lives outside the normal dump's public schema. The web and
 * worker startup checks refuse a held database, including after this process
 * crashes before quarantine finishes. Never remove it during failure cleanup. */
export async function holdRecoveryTarget(client: Client) {
  await client.query("BEGIN");
  try {
    await client.query("CREATE SCHEMA fcep_recovery_guard");
    await client.query("REVOKE ALL ON SCHEMA fcep_recovery_guard FROM PUBLIC");
    await client.query("CREATE TABLE fcep_recovery_guard.hold(id integer PRIMARY KEY CHECK(id=1),started_at timestamptz NOT NULL DEFAULT now())");
    await client.query("INSERT INTO fcep_recovery_guard.hold(id) VALUES(1)");
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK").catch(() => {}); throw error; }
}

export async function releaseRecoveryTarget(client: Client, expectedFingerprint: string) {
  await client.query("BEGIN");
  try {
    const {rows: [check]} = await client.query(`SELECT
      md5(current_database()||':'||coalesce(current_setting('neon.branch_id',true),'')) AS fingerprint,
      EXISTS(SELECT 1 FROM fcep_recovery_guard.hold WHERE id=1) AS held,
      EXISTS(SELECT 1 FROM installation WHERE id=1 AND data->'launch'->>'state'='closed') AS closed,
      (SELECT count(*)::int FROM "session") AS sessions,
      (SELECT count(*)::int FROM mfa_sessions) AS mfa_sessions`);
    if (!fingerprint.test(expectedFingerprint) || check?.fingerprint !== expectedFingerprint || check.held !== true ||
        check.closed !== true || check.sessions !== 0 || check.mfa_sessions !== 0) refuse();
    await assertNoOtherRecoveryConnections(client);
    await client.query("DROP TABLE fcep_recovery_guard.hold");
    // No CASCADE: unexpected objects indicate a conflicting target mutation.
    await client.query("DROP SCHEMA fcep_recovery_guard");
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK").catch(() => {}); throw error; }
}
