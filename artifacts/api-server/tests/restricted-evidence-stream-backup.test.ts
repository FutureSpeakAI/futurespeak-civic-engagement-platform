import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash, randomBytes, randomUUID} from "node:crypto";
import {access, chmod, link, mkdir, mkdtemp, open, readFile, readdir, rm, stat, symlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {PoolClient} from "pg";
import type {RestrictedEvidenceStore} from "../src/platform/restricted-evidence-core";
import {LocalRestrictedEvidenceStore} from "../src/platform/restricted-evidence-local";
import {signEvidenceLedger} from "../src/platform/restricted-evidence-recovery";
import {captureBoundBackupFile, restoreBoundBackupFile, verifyBoundBackupFile, DATABASE_BACKUP_CHUNK_BYTES} from "../src/platform/restricted-evidence-stream-backup";

async function fixture(fn: (f: any) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "fs-bound-stream-"));
  try {
    const [source, backup, target] = await Promise.all(["source", "backup", "target"].map(async name => {
      const root = join(dir, name);
      await mkdir(root, {mode: 0o700});
      return new LocalRestrictedEvidenceStore(root, randomUUID(), {activeKeyId: name, keys: new Map([[name, randomBytes(32)]])});
    }));
    const ledgerKey = randomBytes(32), databaseKey = randomBytes(32), events: string[] = [],
      ref = {tenantId: source.namespaceId, caseId: randomUUID(), evidenceId: randomUUID()},
      evidence = Buffer.from("synthetic restricted object"), sealed = await source.seal(ref, evidence),
      encryptedDatabasePath = join(dir, "snapshot.encrypted"), expiresAt = Date.now() + 3600000;
    const client = {async query(sql: string) {
      events.push(sql);
      if (sql.startsWith("SELECT c.revision")) return {rows: [{revision: "2", case_id: ref.caseId, evidence_id: ref.evidenceId,
        state: "ready", expires_at: new Date(expiresAt), sealed_sha256: sealed.sha256, sealed_bytes: sealed.bytes}]};
      if (sql.startsWith("SELECT pg_export_snapshot")) return {rows: [{id: "00000003-0000001B-1", fingerprint: "a".repeat(32)}]};
      return {rows: []};
    }} as unknown as Pick<PoolClient, "query">;
    const options = {client, source, backup, ledgerKey, databaseKey, encryptedDatabasePath};
    const capture = async (bytes = DATABASE_BACKUP_CHUNK_BYTES * 2 + 73) => {
      const expected = createHash("sha256");
      const result = await captureBoundBackupFile({...options, dump: async function* (id) {
        assert.match(id, /^[0-9A-F-]+$/);
        let remaining = bytes;
        // Awkward upstream chunk sizes exercise reassembly without retaining
        // a whole dump, including across the old 64 MiB memory ceiling.
        while (remaining) {
          const chunk = Buffer.alloc(Math.min(65521, remaining), 0x73);
          expected.update(chunk);
          remaining -= chunk.length;
          yield chunk;
        }
      }});
      const current = signEvidenceLedger(result.receipt.snapshot.ledger, ledgerKey);
      return {...result, expectedHash: expected.digest("hex"), args: {...result, current, latestRevision: 2, ledgerKey, databaseKey, backup, target,
        targetDatabaseFingerprint: "b".repeat(32)}};
    };
    await fn({dir, options, source, backup, target, ref, evidence, ledgerKey, databaseKey, events, capture});
  } finally { await rm(dir, {recursive: true, force: true}); }
}

test("streaming bound backup restores a database larger than 64 MiB with bounded authenticated chunks", async () => fixture(async f => {
  const bytes = 65 * 1024 * 1024 + 19, result = await f.capture(bytes), hash = createHash("sha256");
  let received = 0, largest = 0;
  const done = await restoreBoundBackupFile({...result.args, restoreDatabase: async chunks => {
    for await (const chunk of chunks) {
      assert.ok(Buffer.isBuffer(chunk));
      assert.ok(chunk.length > 0 && chunk.length <= DATABASE_BACKUP_CHUNK_BYTES);
      hash.update(chunk);
      received += chunk.length;
      largest = Math.max(largest, chunk.length);
      chunk.fill(0);
    }
  }});
  assert.equal(received, bytes);
  assert.equal(largest, DATABASE_BACKUP_CHUNK_BYTES);
  assert.equal(hash.digest("hex"), result.expectedHash);
  assert.equal(result.receipt.databaseSha256, result.expectedHash);
  assert.equal(done.activationAllowed, false);
  assert.equal(done.restored, 1);
  assert.equal(done.targetNamespace, f.target.namespaceId);
  assert.deepEqual(await f.target.read({...f.ref, tenantId: f.target.namespaceId}), f.evidence);
  await assert.rejects(f.target.read(f.ref));
  assert.equal((await stat(result.encryptedDatabasePath)).mode & 0o777, 0o400);
  const h = await open(result.encryptedDatabasePath, "r"), first = Buffer.alloc(256);
  try { await h.read(first, 0, first.length, 0); } finally { await h.close(); }
  assert.equal(first.includes(Buffer.alloc(32, 0x73)), false);
  assert.equal(f.events[0], "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  assert.equal(f.events.at(-1), "COMMIT");
}));

test("full preflight rejects damaged, reordered, truncated or appended frames before every destination write", async () => fixture(async f => {
  const result = await f.capture(), original = await readFile(result.encryptedDatabasePath);
  let mutations = 0, restores = 0;
  const forbidden = async () => { mutations++; assert.fail("No destination mutation before full preflight"); };
  const target: RestrictedEvidenceStore = {namespaceId: f.target.namespaceId, seal: forbidden, remove: forbidden,
    tombstoneAbsent: forbidden, read: async () => { assert.fail("No destination reads before full preflight"); }};
  const args = {...result.args, target, restoreDatabase: async () => { restores++; assert.fail("No DB restore before full preflight"); }};
  const first = Buffer.from(original), last = Buffer.from(original), length = Buffer.from(original), reordered = Buffer.from(original);
  first[61] ^= 1;
  last[last.length - 1] ^= 1;
  length.writeUInt32BE(0xffffffff, 40);
  const frameLength = DATABASE_BACKUP_CHUNK_BYTES + 20;
  original.copy(reordered, 40, 40 + frameLength, 40 + frameLength * 2);
  original.copy(reordered, 40 + frameLength, 40, 40 + frameLength);
  for (const altered of [first, last, length, reordered, original.subarray(0, original.length - 21), Buffer.concat([original, Buffer.from("extra")])]) {
    await chmod(result.encryptedDatabasePath, 0o600);
    await writeFile(result.encryptedDatabasePath, altered);
    await chmod(result.encryptedDatabasePath, 0o400);
    await assert.rejects(restoreBoundBackupFile(args));
  }
  await chmod(result.encryptedDatabasePath, 0o600);
  await writeFile(result.encryptedDatabasePath, original);
  await chmod(result.encryptedDatabasePath, 0o400);
  await assert.rejects(restoreBoundBackupFile({...args, databaseKey: randomBytes(32)}), /authentication/);
  await assert.rejects(restoreBoundBackupFile({...args, receipt: {...result.receipt, databaseSha256: "a".repeat(64)}}), /authentication/);
  await assert.rejects(restoreBoundBackupFile({...args, receipt: {...result.receipt, sourceDatabaseFingerprint: "c".repeat(32)}}), /authentication/);
  await assert.rejects(restoreBoundBackupFile({...args, maxDatabaseBytes: result.receipt.databaseBytes - 1}), /size limit/);
  assert.equal(mutations, 0);
  assert.equal(restores, 0);
}));

test("streaming whole-database recovery rejects stale checkpoints and foreign namespaces", async () => fixture(async f => {
  const result = await f.capture(41), args = {...result.args, restoreDatabase: async () => assert.fail("Must not restore")};
  const newer = signEvidenceLedger({...result.args.current.ledger, revision: 3, entries: [{ref: f.ref, state: "deleted",
    expiresAt: result.args.current.ledger.entries[0].expiresAt}]}, f.ledgerKey);
  await assert.rejects(restoreBoundBackupFile({...args, current: newer, latestRevision: 3}), /stale/);
  await assert.rejects(restoreBoundBackupFile({...args, latestRevision: 1}), /stale/);
  await assert.rejects(restoreBoundBackupFile({...args, targetDatabaseFingerprint: result.receipt.sourceDatabaseFingerprint}), /distinct from the source/);
  await assert.rejects(restoreBoundBackupFile({...args, targetDatabaseFingerprint: "unverified"}), /pinned database/);
  await assert.rejects(restoreBoundBackupFile({...args, target: f.source}), /distinct/);
  await assert.rejects(restoreBoundBackupFile({...args, backup: f.target}), /namespace/);
  await assert.rejects(f.target.read({...f.ref, tenantId: f.target.namespaceId}));
}));

test("capture failures roll back and remove incomplete files without overwriting a completed archive", async () => fixture(async f => {
  const checkAbsent = async () => {
    await assert.rejects(access(f.options.encryptedDatabasePath), {code: "ENOENT"});
    assert.equal((await readdir(f.dir)).some(name => name.startsWith(".bound-backup-pending-")), false);
    assert.equal(f.events.at(-1), "ROLLBACK");
  };
  await assert.rejects(captureBoundBackupFile({...f.options, dump: async function* () {
    yield Buffer.from("partial snapshot");
    throw Error("synthetic pg_dump exit failure");
  }}), /pg_dump exit failure/);
  await checkAbsent();
  await assert.rejects(captureBoundBackupFile({...f.options, maxDatabaseBytes: 128,
    dump: async function* () { yield Buffer.alloc(129); }}), /size limit/);
  await checkAbsent();
  await assert.rejects(captureBoundBackupFile({...f.options, dump: async function* () { yield Buffer.alloc(0); }}), /empty/);
  await checkAbsent();
  const result = await f.capture(43), before = await readFile(result.encryptedDatabasePath);
  await assert.rejects(f.capture(44), /already exists/);
  assert.deepEqual(await readFile(result.encryptedDatabasePath), before);
  await verifyBoundBackupFile(result.args);
}));

test("backup verification rejects symlinks, hardlinks and shared permissions", async () => fixture(async f => {
  const result = await f.capture(23), alias = join(f.dir, "alias.encrypted");
  await symlink(result.encryptedDatabasePath, alias);
  await assert.rejects(verifyBoundBackupFile({...result.args, encryptedDatabasePath: alias}));
  await rm(alias);
  await link(result.encryptedDatabasePath, alias);
  await assert.rejects(verifyBoundBackupFile(result.args));
  await rm(alias);
  await chmod(result.encryptedDatabasePath, 0o644);
  await assert.rejects(verifyBoundBackupFile(result.args), /Protected/);
  await chmod(result.encryptedDatabasePath, 0o400);
  await chmod(f.dir, 0o755);
  await assert.rejects(verifyBoundBackupFile(result.args), /Protected/);
  await chmod(f.dir, 0o700);
  const verified = await verifyBoundBackupFile(result.args);
  assert.equal(verified.databaseBytes, 23);
}));

test("restore consumer cannot return early or conceal a restore process failure", async () => fixture(async f => {
  const result = await f.capture(121);
  await assert.rejects(restoreBoundBackupFile({...result.args, restoreDatabase: async () => {}}), /complete authenticated snapshot/);
  // An already written destination is quarantined; retry requires a fresh one.
  const secondRoot = join(f.dir, "second-target");
  await mkdir(secondRoot, {mode: 0o700});
  const target = new LocalRestrictedEvidenceStore(secondRoot, randomUUID(), {activeKeyId: "second", keys: new Map([["second", randomBytes(32)]])});
  await assert.rejects(restoreBoundBackupFile({...result.args, target, restoreDatabase: async chunks => {
    for await (const chunk of chunks) chunk.fill(0);
    throw Error("synthetic pg_restore exit failure");
  }}), /pg_restore exit failure/);
}));

test("second-pass frame authentication refuses changed bytes without delivering unauthenticated plaintext", async () => fixture(async f => {
  const result = await f.capture(DATABASE_BACKUP_CHUNK_BYTES * 2 + 1);
  let received = 0;
  await assert.rejects(restoreBoundBackupFile({...result.args, restoreDatabase: async chunks => {
    // Deliberately simulate a trusted-UID writer racing recovery after the full
    // preflight. Every frame is reauthenticated; activation still cannot pass.
    await chmod(result.encryptedDatabasePath, 0o600);
    const handle = await open(result.encryptedDatabasePath, "r+");
    try {
      const position = 40 + DATABASE_BACKUP_CHUNK_BYTES + 20 + 12, byte = Buffer.alloc(1);
      await handle.read(byte, 0, 1, position);
      byte[0] ^= 1;
      await handle.write(byte, 0, 1, position);
    } finally { await handle.close(); }
    await chmod(result.encryptedDatabasePath, 0o400);
    for await (const chunk of chunks) {
      assert.ok(chunk.every(b => b === 0x73));
      received += chunk.length;
      chunk.fill(0);
    }
  }}), /authentication/);
  assert.equal(received, DATABASE_BACKUP_CHUNK_BYTES);
}));
