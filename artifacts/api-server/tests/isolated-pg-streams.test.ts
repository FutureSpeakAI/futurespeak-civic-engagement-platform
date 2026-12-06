import {test} from "node:test";
import assert from "node:assert/strict";
import {access, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {dumpDatabase, restoreDatabase} from "./integration/isolated-pg-streams.mjs";

/** Stub executables exercise child/stream lifecycle only. No database process,
 * socket, connection, credentials or external request is created by these tests. */
async function fixture(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "fs-pg-child-"));
  const previous = Object.fromEntries(["PATH", "GITHUB_ACTIONS", "ELIGIBILITY_SYNTHETIC_FIXTURE", "FIXTURE", "PGHOST"].map(k => [k, process.env[k]]));
  Object.assign(process.env, {PATH: dir + ":" + process.env.PATH, GITHUB_ACTIONS: "true",
    ELIGIBILITY_SYNTHETIC_FIXTURE: "disposable-unix", FIXTURE: dir, PGHOST: join(dir, "socket")});
  try { await fn(dir); }
  finally {
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    await rm(dir, {recursive: true, force: true});
  }
}
test("isolated dump rejects nonzero exit even after stdout delivered bytes", async () => fixture(async dir => {
  await writeFile(join(dir, "pg_dump"), '#!/usr/bin/env node\nprocess.stdout.write("synthetic snapshot",()=>process.exit(9));\n', {mode: 0o700});
  let bytes = 0;
  await assert.rejects(async () => { for await (const chunk of dumpDatabase("eligibility", "0001-0002-1")) bytes += chunk.length; }, /PostgreSQL tool failed/);
  assert.ok(bytes > 0);
}));
test("isolated restore propagates child failure and terminates a child that ignores graceful cleanup", {timeout: 10000}, async () => fixture(async dir => {
  await writeFile(join(dir, "pg_restore"), '#!/usr/bin/env node\nprocess.exit(9);\n', {mode: 0o700});
  await assert.rejects(restoreDatabase("portable_restore", (async function* () { yield Buffer.from("synthetic snapshot"); })()));
  await writeFile(join(dir, "pg_restore"), '#!/usr/bin/env node\nprocess.on("SIGTERM",()=>{});require("node:fs").writeFileSync(process.env.PGHOST+".started","ready");setInterval(()=>{},1000);\n', {mode: 0o700});
  const started = Date.now();
  await assert.rejects(restoreDatabase("portable_restore", (async function* () {
    while (true) {
      try { await access(join(dir, "socket.started")); break; }
      catch { if (Date.now() - started > 2000) throw Error("Stub child did not start"); await delay(10); }
    }
    yield Buffer.from("synthetic partial snapshot");
    throw Error("synthetic producer failure");
  })()), /synthetic producer failure/);
  assert.ok(Date.now() - started < 6500, "cleanup must have a bounded termination fallback");
}));
