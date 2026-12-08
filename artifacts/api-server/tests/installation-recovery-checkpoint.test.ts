import {test} from "node:test";
import assert from "node:assert/strict";
import {randomBytes, randomUUID} from "node:crypto";
import type {PoolClient} from "pg";
import {assertCurrentInstallationCheckpoint, captureInstallationCheckpoint, fingerprintInstallationDatabase,
  verifyInstallationCheckpoint} from "../src/platform/installation-recovery-checkpoint";

/** This unit double exercises integrity/comparison boundaries. It deliberately
 * does not certify PostgreSQL definition rendering or pg_restore equivalence;
 * the separate disposable database fixture supplies that evidence. */
function database() {
  const namespaceId = randomUUID(), state = {
    isolation: "repeatable read", namespaces: ["public"], unsupported: false,
    sourceFingerprint: "a".repeat(32), revision: "1", evidenceState: "deleted",
    caseId: randomUUID(), evidenceId: randomUUID(), expiresAt: new Date("2030-01-01T00:00:00Z"),
    tables: {members: [{id: "person-1", email: "member@example.invalid", public: false}],
      newsletter: [{id: "subscriber-1", confirmed: false}]} as Record<string, Record<string, unknown>[]>,
    sequences: {members_sequence: {last_value: "17", is_called: true}} as Record<string, {last_value: string; is_called: boolean}>,
    columnCollation: "default", locale: "C", collationVersion: null as string | null, sequenceOwner: "id", customCollation: false,
    indexDefinition: "CREATE INDEX members_id_idx ON public.members USING btree (id)",
    relationOverrides: {} as Record<string, unknown>, nullRow: false, definitionOverflow: false,
    onFetch: undefined as (() => void) | undefined,
  };
  const queries: string[] = []; let cursor: (string | null)[] | undefined;
  const client = {async query(sql: string) {
    queries.push(sql);
    if (/^SELECT md5\(current_database\(\)/.test(sql)) return {rows: [{fingerprint: state.sourceFingerprint}]};
    if (sql.startsWith("SELECT c.revision")) return {rows: [{revision: state.revision, case_id: state.caseId,
      evidence_id: state.evidenceId, state: state.evidenceState, expires_at: state.expiresAt}]};
    if (sql.includes("current_setting('transaction_isolation')")) return {rows: [{isolation: state.isolation}]};
    if (/^SET LOCAL/.test(sql)) return {rows: []};
    if (sql.startsWith("SELECT nspname")) return {rows: state.namespaces.map(nspname => ({nspname}))};
    if (sql.includes("c.relname,c.relkind")) return {rows: [...Object.keys(state.tables).map(relname => ({relname, relkind: "r"})),
      ...Object.keys(state.sequences).map(relname => ({relname, relkind: "S"}))].sort((a, b) => a.relname < b.relname ? -1 : 1)
      .map(row => ({...row, relpersistence: "p", relispartition: false, relrowsecurity: false,
        relforcerowsecurity: false, relhasrules: false, ...state.relationOverrides}))};
    if (sql.includes("current_setting('server_encoding')")) return {rows: [{encoding: "UTF8", datcollate: state.locale,
      datctype: state.locale, datlocprovider: "c", datcollversion: state.collationVersion, locale: null}]};
    if (sql.includes("FROM pg_catalog.pg_attribute")) return {rows: state.definitionOverflow ? Array.from({length: 20001}, () => ({})) :
      [{relname: "members", position: 1, attname: "id", type: "text", attnotnull: true, attidentity: "", attgenerated: "",
        collation_schema: "pg_catalog", collation_name: state.columnCollation, default_expr: null}]};
    if (sql.includes("pg_get_constraintdef")) return {rows: [{relname: "members", conname: "members_pkey", definition: "PRIMARY KEY (id)"}]};
    if (sql.includes("pg_get_indexdef")) return {rows: [{relname: "members_id_idx", definition: state.indexDefinition}]};
    if (sql.includes("pg_get_functiondef")) return {rows: []};
    if (sql.includes("pg_get_triggerdef")) return {rows: []};
    if (sql.includes("FROM pg_catalog.pg_policies")) return {rows: []};
    if (sql.includes("FROM pg_catalog.pg_sequence")) return {rows: [{relname: "members_sequence", seqstart: "1", seqincrement: "1",
      seqmax: "9223372036854775807", seqmin: "1", seqcache: "1", seqcycle: false}]};
    if (sql.includes("FROM pg_catalog.pg_class seqrel")) return {rows: [{relname: "members_sequence", owned_schema: "public",
      owned_table: "members", owned_column: state.sequenceOwner, ownership_type: "a"}]};
    if (sql.includes("FROM pg_catalog.pg_type")) return {rows: [{found: state.unsupported || state.customCollation}]};
    if (/^SELECT last_value::text,is_called FROM public\./.test(sql)) {
      const name = sql.match(/public\."((?:[^"]|"")+)"$/)?.[1].replaceAll('""', '"');
      assert.ok(name && state.sequences[name]); return {rows: [{...state.sequences[name]}]};
    }
    if (/^DECLARE fcep_installation_state_cursor/.test(sql)) {
      assert.equal(cursor, undefined);
      const name = sql.match(/FROM public\."((?:[^"]|"")+)" t/)?.[1].replaceAll('""', '"');
      assert.ok(name && state.tables[name]);
      cursor = state.nullRow ? [null] : state.tables[name].map(row => JSON.stringify(row)).sort(); return {rows: []};
    }
    if (sql.startsWith("FETCH FORWARD")) {
      assert.ok(cursor); state.onFetch?.(); return {rows: cursor.splice(0, 8).map(recovery_row => ({recovery_row}))};
    }
    if (sql === "CLOSE fcep_installation_state_cursor") { assert.ok(cursor); cursor = undefined; return {rows: []}; }
    throw Error("Unit double encountered an unclassified checkpoint query");
  }} as unknown as Pick<PoolClient, "query">;
  return {client, state, queries, namespaceId};
}
async function fixture(fn: (f: any) => Promise<void>) {
  const db = database(), ledgerKey = randomBytes(32), filesStateSha256 = "b".repeat(64);
  try {
    const options = {client: db.client, namespaceId: db.namespaceId, ledgerKey, filesStateSha256};
    const snapshot = () => captureInstallationCheckpoint({...options, purpose: "snapshot",
      databaseReceiptMac: "c".repeat(64), filesManifestSha256: "d".repeat(64)});
    const current = (overrides: object = {}) => captureInstallationCheckpoint({...options, ...overrides, purpose: "current"});
    await fn({...db, ledgerKey, options, snapshot, current});
  } finally { ledgerKey.fill(0); }
}
async function atTime<T>(timestamp: number, fn: () => Promise<T>): Promise<T> {
  const original = Date.now; Date.now = () => timestamp;
  try { return await fn(); } finally { Date.now = original; }
}

test("separate snapshot/current checkpoints verify the same full state and reject raw substitution", async () => fixture(async f => {
  const snapshot = await f.snapshot(), current = await f.current();
  assert.deepEqual(verifyInstallationCheckpoint(snapshot, f.ledgerKey), snapshot);
  const matched = assertCurrentInstallationCheckpoint(snapshot, current, f.ledgerKey);
  assert.equal(matched.snapshot.purpose, "snapshot"); assert.equal(matched.current.purpose, "current");
  assert.equal(snapshot.databaseStateSha256, current.databaseStateSha256);
  assert.notEqual(snapshot.mac, current.mac);
  assert.throws(() => assertCurrentInstallationCheckpoint(snapshot, snapshot, f.ledgerKey));
  assert.throws(() => assertCurrentInstallationCheckpoint(current, current, f.ledgerKey));
  const substituted: any = {...snapshot, purpose: "current"}; delete substituted.databaseReceiptMac; delete substituted.filesManifestSha256;
  assert.throws(() => verifyInstallationCheckpoint(substituted, f.ledgerKey));
}));

test("tampered digests, receipt bindings, evidence and keys cannot authenticate", async () => fixture(async f => {
  const snapshot = await f.snapshot();
  for (const field of ["databaseStateSha256", "filesStateSha256", "databaseReceiptMac", "filesManifestSha256", "mac"]) {
    assert.throws(() => verifyInstallationCheckpoint({...snapshot, [field]: "f".repeat(64)}, f.ledgerKey));
  }
  assert.throws(() => verifyInstallationCheckpoint({...snapshot, sourceDatabaseFingerprint: "f".repeat(32)}, f.ledgerKey));
  assert.throws(() => verifyInstallationCheckpoint({...snapshot, evidence: {...snapshot.evidence, mac: "f".repeat(64)}}, f.ledgerKey));
  assert.throws(() => verifyInstallationCheckpoint(snapshot, randomBytes(32)));
  assert.throws(() => verifyInstallationCheckpoint(snapshot, randomBytes(31)));
  assert.throws(() => verifyInstallationCheckpoint({...snapshot, unrecognized: true}, f.ledgerKey));
  await assert.rejects(f.current({databaseReceiptMac: "c".repeat(64)}));
  await assert.rejects(captureInstallationCheckpoint({...f.options, purpose: "snapshot"}));
}));

test("an unrelated account deletion or newsletter withdrawal invalidates an older whole snapshot", async () => fixture(async f => {
  const snapshot = await f.snapshot();
  f.state.tables.members = [];
  const deleted = await f.current();
  assert.equal(snapshot.evidence.mac, deleted.evidence.mac);
  assert.notEqual(snapshot.databaseStateSha256, deleted.databaseStateSha256);
  assert.throws(() => assertCurrentInstallationCheckpoint(snapshot, deleted, f.ledgerKey));
  f.state.tables.members = [{id: "person-1", email: "member@example.invalid", public: false}];
  f.state.tables.newsletter = [];
  const withdrawn = await f.current();
  assert.throws(() => assertCurrentInstallationCheckpoint(snapshot, withdrawn, f.ledgerKey));
}));

test("changed private files, source identity or evidence revision invalidate the checkpoint pair", async () => fixture(async f => {
  const snapshot = await f.snapshot();
  const changedFiles = await f.current({filesStateSha256: "e".repeat(64)});
  assert.equal(snapshot.databaseStateSha256, changedFiles.databaseStateSha256);
  assert.throws(() => assertCurrentInstallationCheckpoint(snapshot, changedFiles, f.ledgerKey));
  f.state.sourceFingerprint = "e".repeat(32);
  const changedSource = await f.current();
  assert.throws(() => assertCurrentInstallationCheckpoint(snapshot, changedSource, f.ledgerKey));
  f.state.sourceFingerprint = "a".repeat(32); f.state.revision = "2";
  const changedEvidence = await f.current();
  assert.throws(() => assertCurrentInstallationCheckpoint(snapshot, changedEvidence, f.ledgerKey));
}));

test("a current observation cannot predate the snapshot or come from the future", async () => fixture(async f => {
  const now = Date.now();
  const olderCurrent = await atTime(now - 2000, () => f.current());
  const snapshot = await atTime(now - 1000, () => f.snapshot());
  assert.throws(() => assertCurrentInstallationCheckpoint(snapshot, olderCurrent, f.ledgerKey));
  const future = await atTime(now + 120000, () => f.current());
  assert.throws(() => assertCurrentInstallationCheckpoint(snapshot, future, f.ledgerKey));
  const futureSnapshot = await atTime(now + 120000, () => f.snapshot());
  assert.throws(() => assertCurrentInstallationCheckpoint(futureSnapshot, future, f.ledgerKey));
  const current = await f.current(); assertCurrentInstallationCheckpoint(snapshot, current, f.ledgerKey);
}));

test("fingerprinting is stable for row order and changes with sequences, locale, collation or definitions", async () => {
  const f = database(); f.state.tables.members.push({id: "person-2", email: "second@example.invalid", public: false});
  const initial = await fingerprintInstallationDatabase(f.client);
  assert.equal(initial.tables, 2); assert.equal(initial.rows, 3);
  f.state.tables.members.reverse(); assert.deepEqual(await fingerprintInstallationDatabase(f.client), initial);
  f.state.isolation = "serializable"; assert.deepEqual(await fingerprintInstallationDatabase(f.client), initial);
  for (const change of [() => { f.state.sequences.members_sequence.last_value = "18"; },
    () => { f.state.locale = "en_US.UTF-8"; }, () => { f.state.columnCollation = "C"; },
    () => { f.state.collationVersion = "2.42"; }, () => { f.state.sequenceOwner = "alternate_id"; },
    () => { f.state.indexDefinition = "CREATE UNIQUE INDEX members_id_idx ON public.members USING btree (id)"; }]) {
    const before = (await fingerprintInstallationDatabase(f.client)).sha256; change();
    assert.notEqual((await fingerprintInstallationDatabase(f.client)).sha256, before);
  }
  assert.ok(f.queries.some(q => q === "SET LOCAL row_security=off"));
  assert.ok(f.queries.some(q => q === "SET LOCAL search_path='pg_catalog'"));
  assert.ok(f.queries.every(q => !/^\s*(?:INSERT|UPDATE|DELETE|ALTER|DROP|CREATE)\b/.test(q)));
});

test("read committed, unsupported schemas/relations and unsupported database objects fail closed", async () => {
  const f = database(); f.state.isolation = "read committed";
  await assert.rejects(fingerprintInstallationDatabase(f.client));
  f.state.isolation = "repeatable read";
  f.state.namespaces.push("pgx_private"); await assert.rejects(fingerprintInstallationDatabase(f.client));
  assert.ok(f.queries.some(q => q.includes("nspname !~ '^pg_'")));
  f.state.namespaces = ["public", "fcep_recovery_guard"];
  await assert.rejects(fingerprintInstallationDatabase(f.client));
  await fingerprintInstallationDatabase(f.client, {allowRecoveryGuard: true});
  f.state.namespaces = ["public"];
  for (const value of [{relkind: "v"}, {relispartition: true}, {relhasrules: true}]) {
    f.state.relationOverrides = value; await assert.rejects(fingerprintInstallationDatabase(f.client));
  }
  f.state.relationOverrides = {}; f.state.unsupported = true;
  await assert.rejects(fingerprintInstallationDatabase(f.client));
  f.state.unsupported = false; f.state.customCollation = true;
  await assert.rejects(fingerprintInstallationDatabase(f.client));
  assert.ok(f.queries.some(q => q.includes("FROM pg_catalog.pg_collation c")));
});

test("state bounds, oversized rows and cancellation close active cursors without producing a fingerprint", async () => {
  const f = database();
  for (const value of [0, -1, 1.5, 1024 ** 4 + 1, Number.NaN]) {
    await assert.rejects(fingerprintInstallationDatabase(f.client, {maxStateBytes: value}));
  }
  await assert.rejects(fingerprintInstallationDatabase(f.client, {maxStateBytes: 1}));
  f.state.definitionOverflow = true; await assert.rejects(fingerprintInstallationDatabase(f.client));
  f.state.definitionOverflow = false; f.state.nullRow = true;
  await assert.rejects(fingerprintInstallationDatabase(f.client));
  assert.equal(f.queries.at(-1), "CLOSE fcep_installation_state_cursor");
  f.state.nullRow = false;
  const abort = new AbortController(); f.state.onFetch = () => abort.abort();
  await assert.rejects(fingerprintInstallationDatabase(f.client, {signal: abort.signal}));
  assert.equal(f.queries.at(-1), "CLOSE fcep_installation_state_cursor");
  const before = f.queries.length;
  await assert.rejects(fingerprintInstallationDatabase(f.client, {signal: abort.signal}));
  assert.equal(f.queries.length, before);
});
