import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {captureToolEnvironment, dumpPostgresSnapshot} from "../src/platform/evidence-pg-streams";
import type {CaptureConnection} from "../src/platform/evidence-recovery-inputs";

const connection: CaptureConnection = {format: "fcep-offline-postgresql/v1", transport: "unix", socketDirectory: "/synthetic/socket",
  port: 5432, database: "fixture_database", user: "fixture_user", password: "synthetic-password-never-in-argv"};
async function fixture(body: string, fn: (executable: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "fs-offline-child-")), executable = join(directory, "pg_dump");
  try {
    await writeFile(executable, "#!" + process.execPath + "\n" + body, {mode: 0o700});
    await fn(executable);
  } finally { await rm(directory, {recursive: true, force: true}); }
}
function options(executable: string) { return {executable, connection, snapshotId: "00000003-0000001B-1", maxSeconds: 10}; }

test("offline pg_dump uses the pinned connection and snapshot without inherited libpq settings or secret arguments", async () => {
  const previous = process.env.PGSERVICE;
  process.env.PGSERVICE = "must-not-reach-child";
  try {
    assert.equal(captureToolEnvironment(connection).PGSERVICE, undefined);
    assert.equal(captureToolEnvironment(connection).PGHOSTADDR, undefined);
    await fixture('process.stdout.write(JSON.stringify({host:process.env.PGHOST,database:process.env.PGDATABASE,user:process.env.PGUSER,service:process.env.PGSERVICE,argv:process.argv.slice(2)}));', async executable => {
      const chunks: Buffer[] = [];
      for await (const bytes of dumpPostgresSnapshot(options(executable))) chunks.push(bytes);
      const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      assert.equal(result.host, connection.socketDirectory);
      assert.equal(result.database, connection.database);
      assert.equal(result.user, connection.user);
      assert.equal(result.service, undefined);
      assert.ok(result.argv.includes("--snapshot=00000003-0000001B-1"));
      assert.ok(result.argv.includes("--no-password"));
      assert.equal(JSON.stringify(result).includes(connection.password), false);
    });
  } finally { if (previous === undefined) delete process.env.PGSERVICE; else process.env.PGSERVICE = previous; }
});
test("offline pg_dump rejects failure after stdout and suppresses raw child diagnostics", async () => {
  await fixture('process.stderr.write("synthetic-password-never-in-argv");process.stdout.write("synthetic bytes",()=>process.exit(9));', async executable => {
    let count = 0;
    await assert.rejects(async () => {
      for await (const bytes of dumpPostgresSnapshot(options(executable))) count += bytes.length;
    }, error => {
      assert.match(String(error), /PostgreSQL capture tool failed/);
      assert.equal(String(error).includes(connection.password), false);
      return true;
    });
    assert.ok(count > 0);
  });
});
test("offline pg_dump terminates a child ignoring SIGTERM after consumer cancellation", {timeout: 10000}, async () => {
  await fixture('process.on("SIGTERM",()=>{});process.stdout.write(String(process.pid));setInterval(()=>{},1000);', async executable => {
    let pid = 0;
    const start = Date.now();
    for await (const bytes of dumpPostgresSnapshot(options(executable))) { pid = Number(bytes.toString()); break; }
    assert.ok(pid > 0);
    assert.ok(Date.now() - start < 6500);
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
  });
});
test("offline pg_dump deadline covers a child that closes stdout and never exits", {timeout: 10000}, async () => {
  await fixture('process.on("SIGTERM",()=>{});process.stdout.end("partial");setInterval(()=>{},1000);', async executable => {
    const start = Date.now();
    await assert.rejects(async () => {
      for await (const _bytes of dumpPostgresSnapshot({...options(executable), maxSeconds: 1})) { /* consume */ }
    }, /timed out/);
    assert.ok(Date.now() - start < 6500);
  });
});

test("offline pg_dump obeys operator cancellation even after successful stdout closure", {timeout: 10000}, async () => {
  await fixture('process.on("SIGTERM",()=>{});process.stdout.end(String(process.pid));setInterval(()=>{},1000);', async executable => {
    const controller = new AbortController();
    let pid = 0;
    await assert.rejects(async () => {
      for await (const bytes of dumpPostgresSnapshot({...options(executable), signal: controller.signal})) {
        pid = Number(bytes.toString());
        controller.abort();
      }
    }, /interrupted|aborted/);
    assert.ok(pid > 0);
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
  });
});
