/** Offline, whole-installation state authentication. No runtime configuration,
 * server, credentials, application pool, or external delivery imports.
 * A current checkpoint must be refreshed and retained independently by the
 * operator. An HMAC authenticates supplied state; it cannot prove that an
 * external authority retained its newest observation. */
import {createHash, createHmac, timingSafeEqual} from "node:crypto";
import type {PoolClient} from "pg";
import {z} from "zod";
import {checkpointSchema} from "./evidence-recovery-inputs";
import {checkpointPortableLedger} from "./restricted-evidence-ledger";
import {verifyEvidenceLedger, type AuthenticatedLedger} from "./restricted-evidence-recovery";

const FORMAT = "fcep-installation-checkpoint/v1" as const;
const MAX_ROW_BYTES = 16 * 1024 * 1024;
const DEFAULT_STATE_BYTES = 16 * 1024 * 1024 * 1024;
const MAX_TABLES = 1024;
const MAX_ROWS = 10_000_000;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const fields = {
  format: z.literal(FORMAT),
  sourceDatabaseFingerprint: z.string().regex(/^[a-f0-9]{32}$/),
  evidence: checkpointSchema,
  databaseStateSha256: hash,
  filesStateSha256: hash,
  observedAt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
};
const snapshotSchema = z.object({...fields, purpose: z.literal("snapshot"),
  databaseReceiptMac: hash, filesManifestSha256: hash, mac: hash}).strict();
const currentSchema = z.object({...fields, purpose: z.literal("current"), mac: hash}).strict();
export const installationCheckpointSchema = z.discriminatedUnion("purpose", [snapshotSchema, currentSchema]);
export type InstallationCheckpoint = z.infer<typeof installationCheckpointSchema>;
type Client = Pick<PoolClient, "query">;
function refuse(): never { throw Error("Installation recovery checkpoint is unavailable, stale or inconsistent"); }
function identifier(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 63 || /[\x00-\x1f\x7f]/.test(value)) refuse();
  return '"' + value.replaceAll('"', '""') + '"';
}
function key(key: Buffer) { if (!Buffer.isBuffer(key) || key.length !== 32) refuse(); }
function payload(checkpoint: InstallationCheckpoint) {
  const c = installationCheckpointSchema.parse(checkpoint);
  return {format: c.format, purpose: c.purpose, sourceDatabaseFingerprint: c.sourceDatabaseFingerprint,
    evidence: c.evidence, databaseStateSha256: c.databaseStateSha256, filesStateSha256: c.filesStateSha256,
    observedAt: c.observedAt,
    ...(c.purpose === "snapshot" ? {databaseReceiptMac: c.databaseReceiptMac, filesManifestSha256: c.filesManifestSha256} : {})};
}
function signature(checkpoint: InstallationCheckpoint, ledgerKey: Buffer) {
  key(ledgerKey);
  return createHmac("sha256", ledgerKey).update(FORMAT + "\0").update(JSON.stringify(payload(checkpoint))).digest();
}
export function verifyInstallationCheckpoint(checkpoint: unknown, ledgerKey: Buffer): InstallationCheckpoint {
  const c = installationCheckpointSchema.parse(checkpoint);
  verifyEvidenceLedger(c.evidence as AuthenticatedLedger, ledgerKey);
  if (!timingSafeEqual(Buffer.from(c.mac, "hex"), signature(c, ledgerKey))) refuse();
  return c;
}
/** Conservatively refuse the entire snapshot after any observed unrelated
 * account/content/consent/media/configuration change. Never guess a deletion
 * replay or reactivate historical consent from an older database. */
export function assertCurrentInstallationCheckpoint(snapshot: unknown, current: unknown, ledgerKey: Buffer) {
  const s = verifyInstallationCheckpoint(snapshot, ledgerKey), c = verifyInstallationCheckpoint(current, ledgerKey);
  if (s.purpose !== "snapshot" || c.purpose !== "current" || c.observedAt < s.observedAt ||
      c.observedAt > Date.now() + 60_000 || s.observedAt > Date.now() + 60_000 ||
      s.sourceDatabaseFingerprint !== c.sourceDatabaseFingerprint || s.evidence.mac !== c.evidence.mac ||
      JSON.stringify(s.evidence) !== JSON.stringify(c.evidence) ||
      s.databaseStateSha256 !== c.databaseStateSha256 || s.filesStateSha256 !== c.filesStateSha256) refuse();
  return {snapshot: s, current: c};
}

/** Fingerprint the supported public application/auth schema and all its rows
 * in an existing repeatable-read transaction. Bounded cursors avoid loading a
 * database into memory. The supplied client must be dedicated to this command.
 * A guarded restored target may be inspected before quarantine changes it. */
export async function fingerprintInstallationDatabase(client: Client, options: {
  signal?: AbortSignal; maxStateBytes?: number; allowRecoveryGuard?: boolean;
} = {}) {
  const limit = options.maxStateBytes ?? DEFAULT_STATE_BYTES;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1024 ** 4) refuse();
  options.signal?.throwIfAborted();
  const state = await client.query("SELECT current_setting('transaction_isolation') AS isolation");
  if (!["repeatable read", "serializable"].includes(state.rows[0]?.isolation)) refuse();
  await client.query("SET LOCAL timezone='UTC'");
  await client.query("SET LOCAL datestyle='ISO, YMD'");
  await client.query("SET LOCAL extra_float_digits=3");
  await client.query("SET LOCAL bytea_output='hex'");
  await client.query("SET LOCAL row_security=off");
  await client.query("SET LOCAL search_path='pg_catalog'");
  const namespaces = await client.query("SELECT nspname FROM pg_catalog.pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' ORDER BY nspname COLLATE \"C\"");
  if (namespaces.rows.some(r => r.nspname !== "public" && !(options.allowRecoveryGuard && r.nspname === "fcep_recovery_guard"))) refuse();
  const relations = await client.query(`SELECT c.relname,c.relkind,c.relpersistence,c.relispartition,c.relrowsecurity,c.relforcerowsecurity,c.relhasrules
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind NOT IN ('i','I') ORDER BY c.relname COLLATE "C" LIMIT 1025`);
  if (relations.rows.length > MAX_TABLES || relations.rows.some(r => !["r", "S"].includes(r.relkind) || r.relispartition || r.relhasrules)) refuse();
  const digest = createHash("sha256").update("fcep-logical-installation-state/v1\0");
  let bytes = 0, rows = 0, tables = 0;
  function add(value: unknown) {
    options.signal?.throwIfAborted();
    const text = typeof value === "string" ? value : JSON.stringify(value);
    const size = Buffer.byteLength(text, "utf8");
    if (size > MAX_ROW_BYTES || bytes + size > limit) refuse();
    bytes += size;
    digest.update(String(size) + ":").update(text).update("\0");
  }
  add(relations.rows);
  const locale = await client.query(`SELECT current_setting('server_encoding') AS encoding,d.datcollate,d.datctype,d.datlocprovider,d.datcollversion,
    coalesce(to_jsonb(d)->>'datlocale',to_jsonb(d)->>'daticulocale') AS locale
    FROM pg_catalog.pg_database d WHERE d.datname=current_database()`);
  if (locale.rows.length !== 1) refuse();
  add(locale.rows[0]);
  // Definitions omit owner/OIDs, which necessarily differ on a new target.
  // Default expressions, constraints, indexes, policies, functions and trigger
  // behavior remain part of the authenticated supported schema.
  const definitions = [
    `SELECT c.relname,(row_number() OVER(PARTITION BY c.oid ORDER BY a.attnum))::int AS position,a.attname,
       pg_catalog.format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull,a.attidentity,a.attgenerated,
       cn.nspname AS collation_schema,co.collname AS collation_name,pg_catalog.pg_get_expr(d.adbin,d.adrelid) AS default_expr
       FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
       LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
       LEFT JOIN pg_catalog.pg_collation co ON co.oid=a.attcollation LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid=co.collnamespace
       WHERE n.nspname='public' AND c.relkind IN ('r','S') AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname COLLATE "C",a.attnum`,
    `SELECT c.relname,k.conname,pg_catalog.pg_get_constraintdef(k.oid,true) AS definition FROM pg_catalog.pg_constraint k
       JOIN pg_catalog.pg_class c ON c.oid=k.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='public' ORDER BY c.relname COLLATE "C",k.conname COLLATE "C"`,
    `SELECT c.relname,pg_catalog.pg_get_indexdef(c.oid) AS definition FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='public' AND c.relkind='i' ORDER BY c.relname COLLATE "C"`,
    `SELECT p.proname,pg_catalog.pg_get_function_identity_arguments(p.oid) AS arguments,pg_catalog.pg_get_functiondef(p.oid) AS definition
       FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prokind IN ('f','p')
       ORDER BY p.proname COLLATE "C",pg_catalog.pg_get_function_identity_arguments(p.oid) COLLATE "C"`,
    `SELECT c.relname,t.tgname,t.tgenabled,pg_catalog.pg_get_triggerdef(t.oid,true) AS definition FROM pg_catalog.pg_trigger t
       JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='public' AND NOT t.tgisinternal ORDER BY c.relname COLLATE "C",t.tgname COLLATE "C"`,
    `SELECT tablename,policyname,permissive,roles,cmd,qual,with_check FROM pg_catalog.pg_policies WHERE schemaname='public'
       ORDER BY tablename COLLATE "C",policyname COLLATE "C"`,
    `SELECT c.relname,s.seqstart::text,s.seqincrement::text,s.seqmax::text,s.seqmin::text,s.seqcache::text,s.seqcycle
       FROM pg_catalog.pg_sequence s JOIN pg_catalog.pg_class c ON c.oid=s.seqrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='public' ORDER BY c.relname COLLATE "C"`,
    `SELECT seqrel.relname,owner_namespace.nspname AS owned_schema,owner_table.relname AS owned_table,
       column_definition.attname AS owned_column,dependency.deptype AS ownership_type
       FROM pg_catalog.pg_class seqrel JOIN pg_catalog.pg_namespace n ON n.oid=seqrel.relnamespace
       LEFT JOIN pg_catalog.pg_depend dependency ON dependency.classid='pg_catalog.pg_class'::regclass
         AND dependency.objid=seqrel.oid AND dependency.objsubid=0
         AND dependency.refclassid='pg_catalog.pg_class'::regclass AND dependency.deptype IN ('a','i')
       LEFT JOIN pg_catalog.pg_class owner_table ON owner_table.oid=dependency.refobjid
       LEFT JOIN pg_catalog.pg_namespace owner_namespace ON owner_namespace.oid=owner_table.relnamespace
       LEFT JOIN pg_catalog.pg_attribute column_definition ON column_definition.attrelid=dependency.refobjid
         AND column_definition.attnum=dependency.refobjsubid
       WHERE n.nspname='public' AND seqrel.relkind='S'
       ORDER BY seqrel.relname COLLATE "C",owner_namespace.nspname COLLATE "C",owner_table.relname COLLATE "C",column_definition.attname COLLATE "C"`,
  ];
  for (let i = 0; i < definitions.length; i++) {
    options.signal?.throwIfAborted();
    const result = await client.query(definitions[i]);
    if (result.rows.length > 20000) refuse();
    add(["definitions", i]);
    for (const row of result.rows) add(row);
  }
  // Unsupported custom types/routines are refused rather than silently omitted.
  const unsupported = await client.query(`SELECT
    EXISTS(SELECT 1 FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace
      WHERE n.nspname='public' AND t.typrelid=0 AND t.typelem=0) OR
    EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.prokind NOT IN ('f','p')) OR
    EXISTS(SELECT 1 FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class c ON c.oid=i.inhrelid
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public') OR
    EXISTS(SELECT 1 FROM pg_catalog.pg_largeobject_metadata) OR
    EXISTS(SELECT 1 FROM pg_catalog.pg_collation c JOIN pg_catalog.pg_namespace n ON n.oid=c.collnamespace WHERE n.nspname='public') OR
    EXISTS(SELECT 1 FROM pg_catalog.pg_extension WHERE extname<>'plpgsql') AS found`);
  if (unsupported.rows[0]?.found !== false) refuse();
  for (const relation of relations.rows) {
    options.signal?.throwIfAborted();
    const name = identifier(relation.relname);
    add(["relation", relation.relname]);
    if (relation.relkind === "S") {
      const sequence = await client.query(`SELECT last_value::text,is_called FROM public.${name}`);
      if (sequence.rows.length !== 1) refuse();
      add(sequence.rows[0]);
      continue;
    }
    tables++;
    await client.query(`DECLARE fcep_installation_state_cursor NO SCROLL CURSOR FOR
      SELECT CASE WHEN octet_length(row_to_json(t)::text)<=${MAX_ROW_BYTES} THEN row_to_json(t)::text ELSE NULL END AS recovery_row
      FROM public.${name} t ORDER BY row_to_json(t)::text COLLATE "C"`);
    try {
      while (true) {
        options.signal?.throwIfAborted();
        const chunk = await client.query("FETCH FORWARD 8 FROM fcep_installation_state_cursor");
        if (!chunk.rows.length) break;
        for (const row of chunk.rows) {
          if (typeof row.recovery_row !== "string" || ++rows > MAX_ROWS) refuse();
          add(row.recovery_row);
        }
      }
    } finally { await client.query("CLOSE fcep_installation_state_cursor"); }
    add(["end", relation.relname]);
  }
  return {sha256: digest.digest("hex"), tables, rows};
}

export async function captureInstallationCheckpoint(options: {
  client: Client; namespaceId: string; ledgerKey: Buffer; filesStateSha256: string;
  purpose: "snapshot" | "current"; databaseReceiptMac?: string; filesManifestSha256?: string;
  signal?: AbortSignal; maxStateBytes?: number;
}): Promise<InstallationCheckpoint> {
  key(options.ledgerKey);
  hash.parse(options.filesStateSha256);
  if (options.purpose === "snapshot") {
    hash.parse(options.databaseReceiptMac); hash.parse(options.filesManifestSha256);
  } else if (options.databaseReceiptMac !== undefined || options.filesManifestSha256 !== undefined) refuse();
  const {rows: [identity]} = await options.client.query("SELECT md5(current_database()||':'||coalesce(current_setting('neon.branch_id',true),'')) AS fingerprint");
  if (!/^[a-f0-9]{32}$/.test(identity?.fingerprint)) refuse();
  const evidence = await checkpointPortableLedger(options.client, options.namespaceId, options.ledgerKey);
  const state = await fingerprintInstallationDatabase(options.client, options);
  const unsigned = {format: FORMAT, purpose: options.purpose, sourceDatabaseFingerprint: identity.fingerprint,
    evidence, databaseStateSha256: state.sha256, filesStateSha256: options.filesStateSha256, observedAt: Date.now(),
    ...(options.purpose === "snapshot" ? {databaseReceiptMac: options.databaseReceiptMac, filesManifestSha256: options.filesManifestSha256} : {}),
    mac: "0".repeat(64)} as InstallationCheckpoint;
  const signed = {...unsigned, mac: signature(unsigned, options.ledgerKey).toString("hex")};
  return verifyInstallationCheckpoint(signed, options.ledgerKey);
}
