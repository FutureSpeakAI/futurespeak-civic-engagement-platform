/** Real built offline CLI exercise in the owned, stopped membership CI fixture.
 * This cannot select an existing installation or an arbitrary database. */
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {createHash, randomBytes, randomUUID} from "node:crypto";
import {lstat, mkdir, readFile, readdir, realpath, writeFile} from "node:fs/promises";
import {networkInterfaces} from "node:os";
import {join, resolve} from "node:path";
import {promisify} from "node:util";
import pg from "pg";
import {LocalRestrictedEvidenceStore} from "../../src/platform/restricted-evidence-local.ts";

assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.equal(process.env.FS_OFFLINE_FIXTURE_SERVICES_STOPPED, "true");
assert.equal(process.env.RESTRICTED_EVIDENCE_BACKEND, "local");
assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.ELIGIBILITY_SYNTHETIC_FIXTURE, "disposable-unix");
assert.ok(process.getuid() !== 0);
assert.ok(Object.values(networkInterfaces()).flat().every(address => address?.internal));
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
assert.equal(process.env.MEDIA_DIR, join(dir, "media"));
assert.equal(process.env.PRIVATE_CONFIG_DIR, join(dir, "private"));
assert.ok(process.env.BETTER_AUTH_SECRET?.length >= 32);

const execute = promisify(execFile), cli = resolve(import.meta.dirname, "../../dist/evidence-recovery-cli.mjs");
const builtWeb = resolve(import.meta.dirname, "../../dist/index.mjs");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const fingerprint = name => createHash("md5").update(name + ":").digest("hex");
const json = (file, value) => writeFile(file, JSON.stringify(value) + "\n", {mode: 0o600, flag: "wx"});
const results = [];
const check = async (name, work) => { await work(); results.push({name, result: "passed"}); };
const connect = async name => {
  assert.ok(["eligibility", "operator_restore", "operator_failure", "operator_occupied", "operator_stale"].includes(name));
  const client = new pg.Client({host: join(dir, "socket"), port: 55432, user: "fixture", database: name, password: ""});
  await client.connect();
  const {rows: [identity]} = await client.query("SELECT current_database() AS name, inet_server_addr() IS NULL AS local, md5(current_database()||':'||coalesce(current_setting('neon.branch_id',true),'')) AS fingerprint");
  assert.equal(identity.name, name); assert.equal(identity.local, true); assert.equal(identity.fingerprint, fingerprint(name));
  return client;
};
const run = (command, file) => execute(process.execPath, [cli, command, file], {timeout: 90000, maxBuffer: 128 * 1024,
  env: {PATH: process.env.PATH, LANG: "C", TZ: "UTC", NODE_ENV: "test", DATABASE_URL: "invalid-do-not-use",
    PGHOST: "/unavailable-do-not-use", PGSERVICE: "untrusted-do-not-use"}});
const refused = async (command, file, phase) => {
  await assert.rejects(run(command, file), error => error.code === 1 && error.stdout === "" &&
    error.stderr.includes("failed during " + phase + ".") && !error.stderr.includes(process.env.BETTER_AUTH_SECRET));
};
const assertAbsent = path => assert.rejects(lstat(path), {code: "ENOENT"});
const assertEmptyTarget = async name => {
  const client = await connect(name);
  try {
    assert.equal((await client.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n, 0);
    assert.equal((await client.query("SELECT to_regnamespace('fcep_recovery_guard') IS NOT NULL AS held")).rows[0].held, false);
  } finally { await client.end(); }
};
const dirs = {};
for (const name of ["installation-inputs", "installation-keys", "installation-authority"]) {
  dirs[name] = join(dir, name); await mkdir(dirs[name], {mode: 0o700});
}
const source = await connect("eligibility");
const sourceNamespace = process.env.RESTRICTED_EVIDENCE_NAMESPACE, backupNamespace = randomUUID();
const ledgerKey = randomBytes(32), databaseKey = randomBytes(32), filesKey = randomBytes(32), backupKey = randomBytes(32);
const keyFile = name => join(dirs["installation-keys"], name + ".json");
const inputFile = name => join(dirs["installation-inputs"], name + ".json");
const mediaId = randomUUID(), mediaKey = randomUUID(), pendingMedia = randomUUID(), articleId = randomUUID();
const newsletterId = randomUUID(), queueIds = [randomUUID(), randomUUID()];
const mediaBytes = Buffer.from("%PDF-1.4\n% Synthetic complete installation recovery\n%%EOF\n");
const configuration = Buffer.from(JSON.stringify({installation: {name: "Synthetic recovery fixture"}}) + "\n");
const prelaunch = Buffer.from(JSON.stringify({fixture: "synthetic prelaunch custody", introduction: "No real installation data"}) + "\n");
let capture, current, capturePlan;
try {
  await check("owned-stopped-source-and-synthetic-state", async () => {
    assert.equal((await source.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'")).rows[0].n, 0);
    for (const name of ["operator_restore", "operator_failure", "operator_occupied", "operator_stale"]) await assertEmptyTarget(name);
    const {rows: [person]} = await source.query('SELECT id FROM "user" WHERE email LIKE $1 ORDER BY id LIMIT 1', ["%@example.invalid"]);
    assert.ok(person?.id);
    assert.ok((await source.query('SELECT count(*)::int AS n FROM "twoFactor"')).rows[0].n > 0, "MFA fixture must exercise retained authentication key validation");
    assert.ok((await source.query('SELECT count(*)::int AS n FROM "session"')).rows[0].n > 0);
    assert.deepEqual(await readdir(join(dir, "private")), []);
    await writeFile(join(dir, "private", "installation.json"), configuration, {mode: 0o600, flag: "wx"});
    await writeFile(join(dir, "private", "prelaunch.json"), prelaunch, {mode: 0o600, flag: "wx"});
    await writeFile(join(dir, "media", mediaKey), mediaBytes, {mode: 0o600, flag: "wx"});
    await source.query("INSERT INTO media(id,owner_id,storage_key,content_type,size,alt,status) VALUES($1,$2,$3,'application/pdf',$4,'Synthetic complete recovery document','ready'),($5,$2,$6,'application/pdf',32,'Synthetic pending upload','pending')",
      [mediaId, person.id, "validated/" + mediaKey, mediaBytes.length, pendingMedia, "incoming/" + randomUUID()]);
    await source.query("INSERT INTO content(id,kind,title,body,status,author_id,author_name,data) VALUES($1,'article','Synthetic retained recovery article','Fixture content only.','draft',$2,'Synthetic member',$3)", [articleId, person.id, {image: "/api/media/" + mediaId}]);
    await source.query("INSERT INTO newsletter(id,email,consent,confirmed,token_hash,confirmed_at) VALUES($1,$2,true,true,$3,now())", [newsletterId, randomUUID() + "@example.invalid", hash(randomBytes(32))]);
    await source.query("INSERT INTO jobs(id,type,record_id,payload,status) VALUES($1,'mail',$1,'{}','queued'),($2,'social',$2,'{}','queued')", queueIds);
    await source.query("UPDATE installation SET data=jsonb_set(data,'{launch}','{\"state\":\"open\",\"version\":9,\"notBefore\":\"2020-01-01T00:00:00Z\"}'::jsonb) WHERE id=1");
    await writeFile(keyFile("source"), await readFile(join(dir, "evidence-keys.json")), {mode: 0o600, flag: "wx"});
    await json(keyFile("backup"), {activeKeyId: "backup", keys: {backup: backupKey.toString("hex")}});
    for (const [purpose, key] of [["ledger", ledgerKey], ["database", databaseKey], ["installation-files", filesKey]])
      await json(keyFile(purpose), {format: "fcep-offline-key/v1", purpose, keyId: "synthetic-" + purpose, keyHex: key.toString("hex")});
    await json(keyFile("authentication"), {format: "fcep-offline-authentication-key/v1", secret: process.env.BETTER_AUTH_SECRET});
    await json(inputFile("source-connection"), {format: "fcep-offline-postgresql/v1", transport: "unix", socketDirectory: join(dir, "socket"), port: 55432, database: "eligibility", user: "fixture", password: ""});
  });
  await check("capture-built-cli-bound-database-evidence-media-and-private-config", async () => {
    capturePlan = {format: "fcep-offline-installation-capture/v1", backend: "local",
      source: {root: join(dir, "restricted-evidence"), namespaceId: sourceNamespace, keyringFile: keyFile("source")},
      backup: {root: join(dir, "installation-backup-evidence"), namespaceId: backupNamespace, keyringFile: keyFile("backup")},
      bundleDirectory: join(dir, "installation-database-bundle"), connectionFile: inputFile("source-connection"),
      ledgerKeyFile: keyFile("ledger"), databaseKeyFile: keyFile("database"), pgDumpExecutable: await realpath(join(process.env.PG_BIN, "pg_dump")),
      expectedSourceDatabaseFingerprint: fingerprint("eligibility"), stoppedServicesAcknowledgment: "SOURCE WEB AND WORKERS ARE STOPPED",
      excludedRoots: [join(dir, "media"), join(dir, "private")], maxDumpSeconds: 45, maxDatabaseBytes: 64 * 1024 * 1024, maxStateBytes: 64 * 1024 * 1024,
      installation: {mediaRoot: join(dir, "media"), privateRoot: join(dir, "private"), bundleDirectory: join(dir, "installation-files-bundle"), filesKeyFile: keyFile("installation-files")}};
    await json(inputFile("capture"), capturePlan);
    const output = await run("capture-installation", inputFile("capture")); assert.equal(output.stderr, "");
    const result = JSON.parse(output.stdout); assert.equal(result.result, "encrypted-candidate-created");
    assert.equal(result.installationFilesCaptured, true); assert.equal(result.activationAllowed, false);
    capture = JSON.parse(await readFile(join(capturePlan.bundleDirectory, "installation-checkpoint.json"), "utf8"));
    assert.equal(capture.purpose, "snapshot");
    assert.deepEqual((await readdir(capturePlan.bundleDirectory)).sort(), ["database.enc", "installation-checkpoint.json", "receipt.json"]);
  });
  const checkpointPlan = outputFile => ({format: "fcep-offline-installation-checkpoint/v1", backend: "local", sourceNamespace,
    connectionFile: inputFile("source-connection"), expectedSourceDatabaseFingerprint: fingerprint("eligibility"), ledgerKeyFile: keyFile("ledger"),
    mediaRoot: join(dir, "media"), privateRoot: join(dir, "private"), outputFile,
    stoppedServicesAcknowledgment: "SOURCE WEB AND WORKERS ARE STOPPED",
    custodyAcknowledgment: "CHECKPOINT IS RETAINED IN INDEPENDENT AUTHORITATIVE STORAGE", maxStateBytes: 64 * 1024 * 1024});
  const currentFile = join(dirs["installation-authority"], "current.json");
  await check("fresh-whole-installation-checkpoint-matches-snapshot", async () => {
    await json(inputFile("checkpoint"), checkpointPlan(currentFile));
    const output = await run("checkpoint-installation", inputFile("checkpoint")); assert.equal(output.stderr, "");
    assert.equal(JSON.parse(output.stdout).result, "current-installation-checkpoint-created");
    current = JSON.parse(await readFile(currentFile, "utf8"));
    assert.equal(current.purpose, "current"); assert.ok(current.observedAt >= capture.observedAt);
    assert.equal(current.databaseStateSha256, capture.databaseStateSha256);
    assert.equal(current.filesStateSha256, capture.filesStateSha256); assert.equal(current.evidence.mac, capture.evidence.mac);
  });
  const makeRestore = async (name, extra = {}) => {
    const key = randomBytes(32), namespace = randomUUID();
    await json(keyFile(name), {activeKeyId: "target", keys: {target: key.toString("hex")}});
    await json(inputFile(name + "-connection"), {format: "fcep-offline-postgresql/v1", transport: "unix", socketDirectory: join(dir, "socket"), port: 55432, database: name, user: "fixture", password: ""});
    const plan = {format: "fcep-offline-restore/v1", backend: "local", bundleDirectory: capturePlan.bundleDirectory,
      currentCheckpointFile: currentFile, currentRevision: current.evidence.ledger.revision, expectedSourceNamespace: sourceNamespace,
      expectedBackupNamespace: backupNamespace, ledgerKeyFile: keyFile("ledger"), databaseKeyFile: keyFile("database"),
      custodyAcknowledgment: "CHECKPOINT AND REVISION COME FROM INDEPENDENT AUTHORITATIVE STATE", maxDatabaseBytes: 64 * 1024 * 1024,
      backup: capturePlan.backup, target: {root: join(dir, name + "-evidence"), namespaceId: namespace, keyringFile: keyFile(name)},
      targetConnectionFile: inputFile(name + "-connection"), expectedTargetDatabaseFingerprint: fingerprint(name),
      authenticationKeyFile: keyFile("authentication"), pgRestoreExecutable: await realpath(join(process.env.PG_BIN, "pg_restore")),
      receiptDirectory: join(dir, name + "-receipt"), appUrl: "http://127.0.0.1:3000",
      stoppedServicesAcknowledgment: "SOURCE AND TARGET WEB AND WORKERS ARE STOPPED", maxRestoreSeconds: 45, maxStateBytes: 64 * 1024 * 1024,
      installation: {bundleDirectory: capturePlan.installation.bundleDirectory, filesKeyFile: keyFile("installation-files"), mediaRoot: join(dir, name + "-media"), privateRoot: join(dir, name + "-private")}, ...extra};
    await json(inputFile(name), plan);
    return {plan, file: inputFile(name), key};
  };
  await check("occupied-database-refused-before-any-recovery-output", async () => {
    const target = await connect("operator_occupied");
    await target.query("CREATE TABLE fixture_sentinel(value text NOT NULL)"); await target.query("INSERT INTO fixture_sentinel VALUES('untouched')");
    await target.end();
    const {plan, file} = await makeRestore("operator_occupied");
    await refused("restore", file, "target-preflight");
    for (const path of [plan.target.root, plan.receiptDirectory, plan.installation.mediaRoot, plan.installation.privateRoot]) await assertAbsent(path);
    const check = await connect("operator_occupied");
    try {
      assert.deepEqual((await check.query("SELECT value FROM fixture_sentinel")).rows, [{value: "untouched"}]);
      assert.equal((await check.query("SELECT to_regnamespace('fcep_recovery_guard') IS NOT NULL AS held")).rows[0].held, false);
    } finally { await check.end(); }
  });
  await check("full-restore-with-closed-state-durable-files-and-rebound-evidence", async () => {
    const {plan, file, key} = await makeRestore("operator_restore");
    const output = await run("restore", file); assert.equal(output.stderr, "");
    const result = JSON.parse(output.stdout);
    assert.equal(result.result, "installation-restored-closed"); assert.equal(result.runtimeHoldReleaseConfirmed, true);
    assert.equal(result.wholeInstallationRecoveryVerified, true); assert.equal(result.activationAllowed, false);
    assert.equal(result.independentCheckpointCustodyEstablished, false);
    const target = await connect("operator_restore");
    try {
      assert.equal((await target.query("SELECT to_regnamespace('fcep_recovery_guard') IS NOT NULL AS held")).rows[0].held, false);
      assert.equal((await target.query("SELECT data->'launch'->>'state' AS state FROM installation WHERE id=1")).rows[0].state, "closed");
      for (const table of ['"session"', "mfa_sessions", "verification"])
        assert.equal((await target.query("SELECT count(*)::int AS n FROM " + table)).rows[0].n, 0);
      assert.equal((await target.query("SELECT count(*)::int AS n FROM development_preview_grants WHERE revoked_at IS NULL")).rows[0].n, 0);
      assert.equal((await target.query("SELECT count(*)::int AS n FROM newsletter WHERE confirmed")).rows[0].n, 0);
      assert.equal((await target.query("SELECT count(*)::int AS n FROM jobs WHERE id=ANY($1::text[]) AND status='needs_review'", [queueIds])).rows[0].n, 2);
      assert.equal((await target.query("SELECT status FROM media WHERE id=$1", [pendingMedia])).rows[0].status, "rejected");
      assert.equal((await target.query("SELECT data->>'image' AS image FROM content WHERE id=$1", [articleId])).rows[0].image, "/api/media/" + mediaId);
      assert.equal((await target.query("SELECT count(*)::int AS n FROM restricted_evidence_ledger WHERE namespace_id=$1::uuid AND state<>'deleted'", [sourceNamespace])).rows[0].n, 0);
      const rows = (await target.query("SELECT object_key,sealed_sha256 FROM eligibility_sources WHERE state='ready'")).rows;
      assert.ok(rows.length > 0);
      const store = new LocalRestrictedEvidenceStore(plan.target.root, plan.target.namespaceId, {activeKeyId: "target", keys: new Map([["target", key]])});
      for (const entry of current.evidence.ledger.entries) {
        const ref = {...entry.ref, tenantId: plan.target.namespaceId};
        if (entry.state === "ready" && entry.expiresAt > Date.now()) {
          const bytes = await store.read(ref); assert.equal(hash(bytes), entry.sha256); bytes.fill(0);
        } else await assert.rejects(store.read(ref));
      }
    } finally { await target.end(); key.fill(0); }
    assert.deepEqual(await readFile(join(plan.installation.mediaRoot, mediaKey)), mediaBytes);
    assert.deepEqual(await readFile(join(plan.installation.privateRoot, "installation.json")), configuration);
    assert.deepEqual(await readFile(join(plan.installation.privateRoot, "prelaunch.json")), prelaunch);
    assert.deepEqual((await readdir(plan.receiptDirectory)).sort(), ["checkpoint.json", "recovery.json"]);
    const receipt = JSON.parse(await readFile(join(plan.receiptDirectory, "recovery.json"), "utf8"));
    assert.equal(receipt.wholeInstallationRecoveryVerified, true); assert.equal(receipt.activationAllowed, false);
    assert.equal(receipt.runtimeHoldPresentAtPublication, true); assert.equal(receipt.runtimeHoldReleaseConfirmed, false);
    assert.ok(receipt.mfaKeyValidatedRecords > 0);
    // Repeating a restore never overwrites the successfully recovered target.
    await refused("restore", file, "inputs");
  });
  await check("wrong-authentication-key-keeps-durable-runtime-hold", async () => {
    await json(keyFile("wrong-authentication"), {format: "fcep-offline-authentication-key/v1", secret: randomBytes(32).toString("hex")});
    const {plan, file} = await makeRestore("operator_failure", {authenticationKeyFile: keyFile("wrong-authentication")});
    await refused("restore", file, "metadata-reconciliation");
    const target = await connect("operator_failure");
    try {
      assert.equal((await target.query("SELECT to_regnamespace('fcep_recovery_guard') IS NOT NULL AS held")).rows[0].held, true);
      assert.equal((await target.query("SELECT data->'launch'->>'state' AS state FROM installation WHERE id=1")).rows[0].state, "open");
    } finally { await target.end(); }
    await assertAbsent(join(plan.receiptDirectory, "recovery.json"));
    // No optional fingerprint is supplied: the real built web startup must
    // still reject a partially recovered database before listening.
    await assert.rejects(execute(process.execPath, [builtWeb], {timeout: 20000, maxBuffer: 128 * 1024,
      env: {PATH: process.env.PATH, LANG: "C", TZ: "UTC", NODE_ENV: "test", PORT: "3000", APP_URL: "http://127.0.0.1:3000", BASE_PATH: "/",
        WORKER_IN_WEB: "false", ALLOW_EXTERNAL_DELIVERY: "false", ALLOW_PAYMENTS: "false", REQUIRE_EMAIL_VERIFICATION: "false",
        BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET, DATABASE_URL: "postgresql://fixture@localhost:55432/operator_failure?host=" + dir + "/socket",
        MEDIA_DIR: join(dir, "media"), PRIVATE_CONFIG_DIR: join(dir, "private"), ELIGIBILITY_SYNTHETIC_FIXTURE: "disposable-unix"}}),
    error => error.code === 1 && /Database recovery is incomplete/.test(error.stderr) && !/Server listening/.test(error.stdout));
  });
  await check("unrelated-consent-withdrawal-refuses-older-database-before-target-mutation", async () => {
    await source.query("UPDATE newsletter SET consent=false,confirmed=false,unsubscribed_at=now() WHERE id=$1", [newsletterId]);
    const freshFile = join(dirs["installation-authority"], "withdrawn-current.json");
    await json(inputFile("withdrawn-checkpoint"), checkpointPlan(freshFile));
    await run("checkpoint-installation", inputFile("withdrawn-checkpoint"));
    const fresh = JSON.parse(await readFile(freshFile, "utf8"));
    assert.equal(fresh.evidence.mac, current.evidence.mac); assert.equal(fresh.filesStateSha256, current.filesStateSha256);
    assert.notEqual(fresh.databaseStateSha256, current.databaseStateSha256);
    const {plan, file} = await makeRestore("operator_stale", {currentCheckpointFile: freshFile});
    await refused("restore", file, "inputs"); await assertEmptyTarget("operator_stale");
    for (const path of [plan.target.root, plan.receiptDirectory, plan.installation.mediaRoot, plan.installation.privateRoot]) await assertAbsent(path);
  });
  process.stdout.write(JSON.stringify({suite: "offline-installation-recovery", passed: results.length, checks: results,
    scope: "synthetic isolated PostgreSQL and built CLI; current checkpoint custody remains an operator responsibility", activationAllowed: false}) + "\n");
} finally {
  await source.end();
  for (const key of [ledgerKey, databaseKey, filesKey, backupKey]) key.fill(0);
}
