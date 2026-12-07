/** CI-only real operator-command exercise after the synthetic web/worker stop.
 * No arbitrary target, live configuration, provider or production data input. */
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {createHash, randomBytes, randomUUID} from "node:crypto";
import {chmod, lstat, mkdir, readFile, readdir, realpath, writeFile} from "node:fs/promises";
import {networkInterfaces} from "node:os";
import {join, resolve} from "node:path";
import {promisify} from "node:util";
import pg from "pg";
import sharp from "sharp";
import {checkpointPortableLedger} from "../../src/platform/restricted-evidence-ledger.ts";
import {LocalRestrictedEvidenceStore} from "../../src/platform/restricted-evidence-local.ts";
import {readProtectedKeyring} from "../../src/platform/restricted-evidence-keyring.ts";

assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.equal(process.env.FS_OFFLINE_FIXTURE_SERVICES_STOPPED, "true");
assert.equal(process.env.RESTRICTED_EVIDENCE_BACKEND, "local");
assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.ELIGIBILITY_SYNTHETIC_FIXTURE, "disposable-unix");
assert.ok(process.getuid() !== 0);
assert.ok(Object.values(networkInterfaces()).flat().every(a => a?.internal));
assert.equal((await readFile("/proc/self/net/route", "utf8")).trim().split("\n").length, 1);
const dir = process.env.FIXTURE;
assert.ok(dir && /^\/tmp\/fs-elig-[A-Za-z0-9]+$/.test(dir));
const root = await lstat(dir);
assert.ok(root.isDirectory() && root.uid === process.getuid() && (root.mode & 0o777) === 0o700);
assert.equal(await realpath(dir), dir);
assert.equal(process.env.PGHOST, join(dir, "socket"));
assert.equal(process.env.PGDATABASE, "eligibility");
assert.equal(process.env.DATABASE_URL, "postgresql://fixture@localhost:55432/eligibility?host=" + dir + "/socket");
await assert.rejects(lstat("/proc/" + Number(process.env.FS_WEB_PID)), {code: "ENOENT"});
const socket = await lstat(join(dir, "socket", ".s.PGSQL.55432"));
assert.ok(socket.isSocket() && socket.uid === process.getuid());
const db = new pg.Client({host: join(dir, "socket"), port: 55432, user: "fixture", database: "eligibility", password: ""});
await db.connect();
const execute = promisify(execFile), cli = resolve(import.meta.dirname, "../../dist/evidence-recovery-cli.mjs");
const ledgerKey = randomBytes(32), databaseKey = randomBytes(32), backupKey = randomBytes(32);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const json = (file, value) => writeFile(file, JSON.stringify(value) + "\n", {mode: 0o600});
try {
  const {rows: [identity]} = await db.query("SELECT current_database() AS name, inet_server_addr() IS NULL AS local, md5(current_database()||':'||coalesce(current_setting('neon.branch_id',true),'')) AS fingerprint");
  assert.equal(identity.name, "eligibility"); assert.equal(identity.local, true);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'")).rows[0].n, 0);
  const dirs = {};
  for (const name of ["offline-inputs", "offline-keys", "offline-authority"]) {
    dirs[name] = join(dir, name); await mkdir(dirs[name], {mode: 0o700});
  }
  const sourceKeyringFile = join(dirs["offline-keys"], "source.json");
  await writeFile(sourceKeyringFile, await readFile(join(dir, "evidence-keys.json")), {mode: 0o600});
  const sourceKeys = await readProtectedKeyring(sourceKeyringFile);
  const sourceNamespace = process.env.RESTRICTED_EVIDENCE_NAMESPACE;
  const source = new LocalRestrictedEvidenceStore(join(dir, "restricted-evidence"), sourceNamespace, sourceKeys);
  // The preceding HTTP journey deleted its documents. Add one new fictional
  // ready object in this stopped, disposable DB to prove capture copies bytes.
  const {rows: [person]} = await db.query('SELECT id FROM "user" WHERE email LIKE $1 ORDER BY id LIMIT 1', ["%@example.invalid"]);
  assert.ok(person?.id);
  const {rows: [policy]} = await db.query("SELECT max(version)::int AS version FROM eligibility_policies");
  const caseId = randomUUID(), evidenceId = randomUUID(), ref = {tenantId: sourceNamespace, caseId, evidenceId};
  const data = await sharp({create: {width: 8, height: 8, channels: 3, background: "#345678"}}).png().toBuffer();
  const sealed = await source.seal(ref, data);
  const staging = `portable/v2/${sourceNamespace}/${caseId}/${evidenceId}/incoming`;
  await db.query("INSERT INTO eligibility_applications(id,user_id,policy_version,status) VALUES($1,$2,$3,'withdrawn')", [caseId, person.id, policy.version]);
  await db.query("INSERT INTO eligibility_sources(id,application_id,category,content_type,size,staging_key,object_key,upload_expires_at,expires_at,state,sealed_sha256,sealed_bytes) VALUES($1,$2,'residency','image/png',$3,$4,$5,now()+interval '5 minutes',now()+interval '1 hour','ready',$6,$7)",
    [evidenceId, caseId, data.length, staging, staging.replace(/incoming$/, "sealed"), sealed.sha256, sealed.bytes]);
  const current = await checkpointPortableLedger(db, sourceNamespace, ledgerKey);
  const backupNamespace = randomUUID();
  const plan = {format: "fcep-offline-capture/v1", backend: "local",
    source: {root: join(dir, "restricted-evidence"), namespaceId: sourceNamespace, keyringFile: sourceKeyringFile},
    backup: {root: join(dir, "offline-backup"), namespaceId: backupNamespace, keyringFile: join(dirs["offline-keys"], "backup.json")},
    bundleDirectory: join(dir, "offline-bundle"), connectionFile: join(dirs["offline-inputs"], "connection.json"),
    ledgerKeyFile: join(dirs["offline-keys"], "ledger.json"), databaseKeyFile: join(dirs["offline-keys"], "database.json"),
    pgDumpExecutable: await realpath(join(process.env.PG_BIN, "pg_dump")), expectedSourceDatabaseFingerprint: identity.fingerprint,
    stoppedServicesAcknowledgment: "SOURCE WEB AND WORKERS ARE STOPPED",
    excludedRoots: [join(dir, "media"), join(dir, "private")], maxDumpSeconds: 30, maxDatabaseBytes: 64 * 1024 * 1024};
  await json(plan.backup.keyringFile, {activeKeyId: "backup", keys: {backup: backupKey.toString("hex")}});
  await json(plan.ledgerKeyFile, {format: "fcep-offline-key/v1", purpose: "ledger", keyId: "fixture-ledger", keyHex: ledgerKey.toString("hex")});
  await json(plan.databaseKeyFile, {format: "fcep-offline-key/v1", purpose: "database", keyId: "fixture-database", keyHex: databaseKey.toString("hex")});
  await json(plan.connectionFile, {format: "fcep-offline-postgresql/v1", transport: "unix", socketDirectory: join(dir, "socket"),
    port: 55432, database: "eligibility", user: "fixture", password: ""});
  const captureFile = join(dirs["offline-inputs"], "capture.json"); await json(captureFile, plan);
  const run = (command, file) => execute(process.execPath, [cli, command, file], {timeout: 60000, maxBuffer: 128 * 1024,
    env: {PATH: process.env.PATH, LANG: "C", TZ: "UTC", NODE_ENV: "test", DATABASE_URL: "invalid-do-not-use",
      PGHOST: "/unavailable-do-not-use", PGSERVICE: "untrusted-do-not-use"}});
  const capture = await run("capture", captureFile);
  assert.equal(capture.stderr, "");
  const result = JSON.parse(capture.stdout);
  assert.equal(result.result, "encrypted-candidate-created");
  assert.equal(result.activationAllowed, false); assert.equal(result.wholeInstallationRecoveryVerified, false);
  assert.ok(result.databaseBytes > 0);
  assert.deepEqual((await readdir(plan.bundleDirectory)).sort(), ["database.enc", "receipt.json"]);
  const receipt = JSON.parse(await readFile(join(plan.bundleDirectory, "receipt.json"), "utf8"));
  assert.equal(receipt.snapshot.mac, current.mac);
  assert.equal(receipt.sourceDatabaseFingerprint, identity.fingerprint);
  const backup = new LocalRestrictedEvidenceStore(plan.backup.root, backupNamespace,
    {activeKeyId: "backup", keys: new Map([["backup", backupKey]])});
  const copied = await backup.read(ref);
  assert.equal(hash(copied), sealed.sha256); copied.fill(0);
  const verifyPlan = {format: "fcep-offline-database-verification/v1", backend: "local", bundleDirectory: plan.bundleDirectory,
    currentCheckpointFile: join(dirs["offline-authority"], "current.json"), currentRevision: current.ledger.revision,
    expectedSourceNamespace: sourceNamespace, expectedBackupNamespace: backupNamespace,
    ledgerKeyFile: plan.ledgerKeyFile, databaseKeyFile: plan.databaseKeyFile,
    custodyAcknowledgment: "CHECKPOINT AND REVISION COME FROM INDEPENDENT AUTHORITATIVE STATE"};
  await json(verifyPlan.currentCheckpointFile, current);
  const verifyFile = join(dirs["offline-inputs"], "verify.json"); await json(verifyFile, verifyPlan);
  const verified = await run("verify-database", verifyFile);
  assert.equal(verified.stderr, "");
  assert.equal(JSON.parse(verified.stdout).result, "database-authenticated-against-supplied-checkpoint");
  assert.equal(JSON.parse(verified.stdout).objectBytesVerified, false);
  const archive = join(plan.bundleDirectory, "database.enc"), before = await readFile(archive);
  await assert.rejects(run("capture", captureFile));
  assert.deepEqual(await readFile(archive), before);
  before[before.length - 1] ^= 1;
  await chmod(archive, 0o600); await writeFile(archive, before); await chmod(archive, 0o400);
  await assert.rejects(run("verify-database", verifyFile));
  assert.deepEqual(await readFile(archive), before);
  assert.equal((await db.query("SELECT state FROM eligibility_sources WHERE id=$1", [evidenceId])).rows[0].state, "ready");
  console.log("PASS offline operator capture: built CLI + real pg_dump, explicit Unix target pin, encrypted object parity, offline verification, no overwrite, damaged-file refusal; restore and activation remain unavailable");
} finally {
  ledgerKey.fill(0); databaseKey.fill(0); backupKey.fill(0);
  await db.end();
}
