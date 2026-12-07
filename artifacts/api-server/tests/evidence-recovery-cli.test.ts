import {test} from "node:test";
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {createHash, randomBytes, randomUUID} from "node:crypto";
import {chmod, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {promisify} from "node:util";
import type {PoolClient} from "pg";
import {LocalRestrictedEvidenceStore} from "../src/platform/restricted-evidence-local";
import {signEvidenceLedger} from "../src/platform/restricted-evidence-recovery";
import {captureBoundBackupFile, restoreBoundBackupFile, verifyBoundBackupFile} from "../src/platform/restricted-evidence-stream-backup";
import {runEvidenceRecoveryCommand} from "../src/platform/evidence-recovery-command";
import {publishProtectedJson, readProtectedBytes, type CapturePlan, type VerifyPlan} from "../src/platform/evidence-recovery-inputs";

const execute = promisify(execFile), codeRoot = resolve(import.meta.dirname, "../../.."),
  cli = resolve(import.meta.dirname, process.env.FCEP_TEST_BUILT_EVIDENCE_CLI === "1"
    ? "../dist/evidence-recovery-cli.mjs" : "../src/evidence-recovery-cli.ts");
async function json(file: string, value: unknown) { await writeFile(file, JSON.stringify(value) + "\n", {mode: 0o600}); }
async function fixture(fn: (f: any) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "fs-evidence-command-"));
  try {
    const dirs = Object.fromEntries(await Promise.all(["inputs", "keys", "authority", "source", "backup", "bundle", "excluded", "socket"].map(async name => {
      const path = join(directory, name); await mkdir(path, {mode: 0o700}); return [name, path];
    })));
    const sourceKey = randomBytes(32), backupKey = randomBytes(32), ledgerKey = randomBytes(32), databaseKey = randomBytes(32);
    const sourceId = randomUUID(), backupId = randomUUID(), expiresAt = Date.now() + 3600000;
    const source = new LocalRestrictedEvidenceStore(dirs.source, sourceId, {activeKeyId: "source", keys: new Map([["source", sourceKey]])});
    const backup = new LocalRestrictedEvidenceStore(dirs.backup, backupId, {activeKeyId: "backup", keys: new Map([["backup", backupKey]])});
    const ref = {tenantId: sourceId, caseId: randomUUID(), evidenceId: randomUUID()}, data = Buffer.from("synthetic restricted evidence"), sealed = await source.seal(ref, data);
    const entry = {ref, state: "ready" as const, expiresAt, bytes: sealed.bytes, sha256: sealed.sha256};
    const current = signEvidenceLedger({namespaceId: sourceId, revision: 2, entries: [entry]}, ledgerKey);
    const events: string[] = [];
    const client = {async query(sql: string) {
      events.push(sql);
      if (sql.startsWith("SELECT c.revision")) return {rows: [{revision: "2", evidence_id: ref.evidenceId, case_id: ref.caseId,
        state: "ready", expires_at: new Date(expiresAt), sealed_sha256: sealed.sha256, sealed_bytes: sealed.bytes}]};
      if (sql.startsWith("SELECT pg_export_snapshot")) return {rows: [{id: "00000003-0000001B-1", fingerprint: "a".repeat(32)}]};
      return {rows: []};
    }} as unknown as Pick<PoolClient, "query">;
    const encryptedDatabasePath = join(dirs.bundle, "database.enc");
    const captured = await captureBoundBackupFile({client, source, backup, ledgerKey, databaseKey, encryptedDatabasePath,
      expectedSourceDatabaseFingerprint: "a".repeat(32), dump: async function* () { yield Buffer.alloc(1024 * 1024 + 19, 0x73); }});
    await publishProtectedJson(join(dirs.bundle, "receipt.json"), captured.receipt);
    const plan: VerifyPlan = {format: "fcep-offline-database-verification/v1", backend: "local", bundleDirectory: dirs.bundle,
      currentCheckpointFile: join(dirs.authority, "current.json"), currentRevision: 2, expectedSourceNamespace: sourceId,
      expectedBackupNamespace: backupId, ledgerKeyFile: join(dirs.keys, "ledger.json"), databaseKeyFile: join(dirs.keys, "database.json"),
      custodyAcknowledgment: "CHECKPOINT AND REVISION COME FROM INDEPENDENT AUTHORITATIVE STATE"};
    await json(plan.currentCheckpointFile, current);
    await json(plan.ledgerKeyFile, {format: "fcep-offline-key/v1", purpose: "ledger", keyId: "ledger-one", keyHex: ledgerKey.toString("hex")});
    await json(plan.databaseKeyFile, {format: "fcep-offline-key/v1", purpose: "database", keyId: "database-one", keyHex: databaseKey.toString("hex")});
    const planFile = join(dirs.inputs, "verify.json"); await json(planFile, plan);
    const run = async (value = plan) => { await json(planFile, value); return runEvidenceRecoveryCommand(["verify-database", planFile], {codeRoot}); };
    await fn({directory, dirs, plan, planFile, run, current, captured, ledgerKey, databaseKey, sourceKey, backupKey,
      sourceId, backupId, source, backup, entry, ref, client, events, encryptedDatabasePath});
  } finally { await rm(directory, {recursive: true, force: true}); }
}

test("offline verification CLI authenticates a real encrypted archive without loading pg/app config or using database settings", async () => fixture(async f => {
  const guard = join(f.dirs.inputs, "guard.mjs");
  await writeFile(guard, 'import {registerHooks} from "node:module";registerHooks({resolve(specifier,context,next){if(specifier==="pg"||/platform\\/(database|config)(\\.|$)/.test(specifier))throw Error("Verification attempted application/DB import");return next(specifier,context);}});\n', {mode: 0o600});
  const before = createHash("sha256").update(await readFile(f.encryptedDatabasePath)).digest("hex");
  const {stdout, stderr} = await execute(process.execPath, ["--import", guard, "--import", "tsx", cli, "verify-database", f.planFile], {
    cwd: resolve(import.meta.dirname, ".."), maxBuffer: 128 * 1024,
    env: {...process.env, DATABASE_URL: "invalid-synthetic-secret", PGHOST: "/unavailable", PGSERVICE: "untrusted-service",
      NODE_ENV: "production", EXPECTED_DATABASE_FINGERPRINT: "invalid", SESSION_SECRET: "invalid"},
  });
  assert.equal(stderr, "");
  const result = JSON.parse(stdout);
  assert.equal(result.result, "database-authenticated-against-supplied-checkpoint");
  assert.equal(result.databaseBytes, 1024 * 1024 + 19);
  assert.equal(result.objectBytesVerified, false);
  assert.equal(result.independentCheckpointCustodyEstablished, false);
  assert.equal(result.wholeInstallationRecoveryVerified, false);
  assert.equal(result.activationAllowed, false);
  assert.equal(createHash("sha256").update(await readFile(f.encryptedDatabasePath)).digest("hex"), before);
  assert.deepEqual((await readdir(f.dirs.bundle)).sort(), ["database.enc", "receipt.json"]);
}));
test("offline verifier rejects stale/conflicting authority, changed ciphertext and the wrong key without mutations", async () => fixture(async f => {
  for (const revision of [1, 3]) {
    await json(f.plan.currentCheckpointFile, signEvidenceLedger({...f.current.ledger, revision}, f.ledgerKey));
    await assert.rejects(f.run({...f.plan, currentRevision: revision}));
  }
  await json(f.plan.currentCheckpointFile, signEvidenceLedger({...f.current.ledger, entries: [{ref: f.ref, state: "deleted", expiresAt: f.entry.expiresAt}]}, f.ledgerKey));
  await assert.rejects(f.run());
  await json(f.plan.currentCheckpointFile, f.current);
  await assert.rejects(f.run({...f.plan, currentRevision: 3}));
  await assert.rejects(f.run({...f.plan, maxDatabaseBytes: 100}));
  await json(f.plan.databaseKeyFile, {format: "fcep-offline-key/v1", purpose: "database", keyId: "wrong", keyHex: randomBytes(32).toString("hex")});
  await assert.rejects(f.run());
  await json(f.plan.databaseKeyFile, {format: "fcep-offline-key/v1", purpose: "database", keyId: "right", keyHex: f.databaseKey.toString("hex")});
  const bytes = await readFile(f.encryptedDatabasePath); bytes[bytes.length - 1] ^= 1;
  await chmod(f.encryptedDatabasePath, 0o600); await writeFile(f.encryptedDatabasePath, bytes);
  await assert.rejects(f.run());
  assert.deepEqual(await readFile(f.encryptedDatabasePath), bytes);
  assert.deepEqual((await readdir(f.dirs.bundle)).sort(), ["database.enc", "receipt.json"]);
}));
test("offline verifier requires strict external inputs and rejects links, shared permissions and bundled authority", async () => fixture(async f => {
  await assert.rejects(f.run({...f.plan, currentCheckpointFile: join(f.dirs.bundle, "receipt.json")}));
  await assert.rejects(f.run({...f.plan, expectedBackupNamespace: f.sourceId}));
  await assert.rejects(f.run({...f.plan, custodyAcknowledgment: undefined}));
  await assert.rejects(f.run({...f.plan, unsupportedOption: true}));
  await assert.rejects(f.run({...f.plan, backend: "s3"}));
  const linkFile = join(f.dirs.authority, "link.json");
  await symlink(f.plan.currentCheckpointFile, linkFile);
  await assert.rejects(f.run({...f.plan, currentCheckpointFile: linkFile}));
  await rm(linkFile); await link(f.plan.currentCheckpointFile, linkFile);
  await assert.rejects(f.run());
  await rm(linkFile); await chmod(f.plan.currentCheckpointFile, 0o644);
  await assert.rejects(f.run());
  await chmod(f.plan.currentCheckpointFile, 0o600);
  await json(f.plan.databaseKeyFile, {format: "fcep-offline-key/v1", purpose: "ledger", keyId: "wrong-purpose", keyHex: f.databaseKey.toString("hex")});
  await assert.rejects(f.run());
  await json(f.plan.databaseKeyFile, {format: "fcep-offline-key/v1", purpose: "database", keyId: "same-key", keyHex: f.ledgerKey.toString("hex")});
  await assert.rejects(f.run());
}));
test("offline command diagnostics never echo malformed private inputs or accept a restore entry point", async () => fixture(async f => {
  const marker = "SYNTHETIC-PRIVATE-INPUT-DO-NOT-ECHO";
  await json(f.planFile, {...f.plan, unexpected: marker});
  for (const command of ["verify-database", "restore"]) {
    await assert.rejects(execute(process.execPath, ["--import", "tsx", cli, command, f.planFile], {
      cwd: resolve(import.meta.dirname, ".."), maxBuffer: 128 * 1024,
    }), (error: any) => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, "");
      assert.match(error.stderr, /failed during inputs/);
      assert.equal(error.stderr.includes(marker), false);
      assert.equal(error.stderr.includes(f.directory), false);
      return true;
    });
  }
}));
test("capture preflight rejects reused paths, key reuse and overlapping roots before any database connection", async () => fixture(async f => {
  const sourceKeyring = join(f.dirs.keys, "source.json"), backupKeyring = join(f.dirs.keys, "backup.json"),
    connectionFile = join(f.dirs.inputs, "connection.json"), executable = join(f.dirs.inputs, "pg_dump");
  await json(sourceKeyring, {activeKeyId: "source", keys: {source: f.sourceKey.toString("hex")}});
  await json(backupKeyring, {activeKeyId: "backup", keys: {backup: f.backupKey.toString("hex")}});
  await json(connectionFile, {format: "fcep-offline-postgresql/v1", transport: "unix", socketDirectory: f.dirs.socket,
    port: 5432, database: "synthetic_database", user: "synthetic_user", password: ""});
  await writeFile(executable, "#!" + process.execPath + '\nprocess.exit(1);\n', {mode: 0o700});
  const capturePlan: CapturePlan = {format: "fcep-offline-capture/v1", backend: "local",
    source: {root: f.dirs.source, namespaceId: f.sourceId, keyringFile: sourceKeyring},
    backup: {root: join(f.directory, "new-backup"), namespaceId: randomUUID(), keyringFile: backupKeyring},
    bundleDirectory: join(f.directory, "new-bundle"), connectionFile, ledgerKeyFile: f.plan.ledgerKeyFile,
    databaseKeyFile: f.plan.databaseKeyFile, pgDumpExecutable: executable, expectedSourceDatabaseFingerprint: "a".repeat(32),
    stoppedServicesAcknowledgment: "SOURCE WEB AND WORKERS ARE STOPPED", excludedRoots: [f.dirs.excluded], maxDumpSeconds: 10};
  const run = async (value: unknown) => {
    await json(f.planFile, value);
    const phases: string[] = [];
    await assert.rejects(runEvidenceRecoveryCommand(["capture", f.planFile], {codeRoot, phase: p => phases.push(p)}));
    assert.equal(phases.includes("source-connection"), false);
  };
  await run({...capturePlan, bundleDirectory: f.dirs.bundle});
  await run({...capturePlan, backup: {...capturePlan.backup, root: join(f.dirs.source, "nested")}});
  await run({...capturePlan, backup: {...capturePlan.backup, namespaceId: f.sourceId}});
  await run({...capturePlan, excludedRoots: [f.directory]});
  await run({...capturePlan, stoppedServicesAcknowledgment: undefined});
  await json(backupKeyring, {activeKeyId: "same", keys: {same: f.sourceKey.toString("hex")}});
  await run(capturePlan);
  await assert.rejects(stat(capturePlan.bundleDirectory), {code: "ENOENT"});
  await assert.rejects(stat(capturePlan.backup.root), {code: "ENOENT"});
}));
test("a mismatched pinned source aborts inside the snapshot before dumping or copying evidence", async () => fixture(async f => {
  let dumps = 0, writes = 0;
  const target = {namespaceId: randomUUID(), read: async () => Buffer.alloc(0),
    seal: async () => { writes++; throw Error("Unexpected object mutation"); },
    remove: async () => { writes++; }, tombstoneAbsent: async () => { writes++; }};
  const output = join(f.directory, "wrong-source.enc");
  await assert.rejects(captureBoundBackupFile({client: f.client, source: f.source, backup: target,
    ledgerKey: f.ledgerKey, databaseKey: f.databaseKey, encryptedDatabasePath: output,
    expectedSourceDatabaseFingerprint: "b".repeat(32), dump: async function* () { dumps++; yield Buffer.from("unexpected"); }}), /pinned capture target/);
  assert.equal(dumps, 0); assert.equal(writes, 0);
  assert.equal(f.events.at(-1), "ROLLBACK");
  await assert.rejects(stat(output), {code: "ENOENT"});
}));
test("receipt completion is protected and atomic without replacing an existing record", async () => fixture(async f => {
  const file = join(f.dirs.authority, "receipt-candidate.json");
  await publishProtectedJson(file, {result: "first"});
  assert.equal((await stat(file)).mode & 0o777, 0o400);
  assert.equal((await stat(file)).nlink, 1);
  await assert.rejects(publishProtectedJson(file, {result: "replacement"}), {code: "EEXIST"});
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {result: "first"});
  assert.equal((await readdir(f.dirs.authority)).some((name: string) => name.startsWith(".receipt-pending-")), false);
  await assert.rejects(readProtectedBytes(file, 2));
}));

test("streaming recovery cancellation stops between authenticated frames and never returns success", async () => fixture(async f => {
  const controller = new AbortController(), reason = Error("Synthetic operator cancellation");
  const targetRoot = join(f.directory, "cancelled-target");
  await mkdir(targetRoot, {mode: 0o700});
  const target = new LocalRestrictedEvidenceStore(targetRoot, randomUUID(), {
    activeKeyId: "cancelled", keys: new Map([["cancelled", randomBytes(32)]])});
  const args = {...f.captured, current: f.current, latestRevision: 2, ledgerKey: f.ledgerKey,
    databaseKey: f.databaseKey, backup: f.backup, signal: controller.signal};
  let bytes = 0;
  await assert.rejects(restoreBoundBackupFile({...args, target, targetDatabaseFingerprint: "b".repeat(32),
    restoreDatabase: async chunks => {
      for await (const chunk of chunks) {
        bytes += chunk.length;
        chunk.fill(0);
        controller.abort(reason);
      }
    }}), error => error === reason);
  assert.equal(bytes, 1024 * 1024);
  await assert.rejects(verifyBoundBackupFile(args), error => error === reason);
  await assert.rejects(runEvidenceRecoveryCommand(["verify-database", f.planFile], {
    codeRoot, signal: controller.signal}), error => error === reason);
}));

test("cancelled capture rolls back and cannot publish a completed archive", async () => fixture(async f => {
  const controller = new AbortController(), reason = Error("Synthetic capture cancellation");
  const output = join(f.dirs.bundle, "cancelled.enc");
  await assert.rejects(captureBoundBackupFile({client: f.client, source: f.source, backup: f.backup,
    ledgerKey: f.ledgerKey, databaseKey: f.databaseKey, encryptedDatabasePath: output,
    signal: controller.signal, dump: async function* () {
      yield Buffer.alloc(1024 * 1024, 0x73);
      controller.abort(reason);
      yield Buffer.from("must not publish");
    }}), error => error === reason);
  assert.equal(f.events.at(-1), "ROLLBACK");
  await assert.rejects(stat(output), {code: "ENOENT"});
  assert.deepEqual((await readdir(f.dirs.bundle)).sort(), ["database.enc", "receipt.json"]);
}));
