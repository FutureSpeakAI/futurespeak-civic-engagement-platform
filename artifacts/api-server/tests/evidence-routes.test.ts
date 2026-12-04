import {test} from "node:test";
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";

const execute=promisify(execFile);

test("actual HTTP evidence router with mocked DB, identity and storage collaborators",{timeout:45000},async t=>{
  // Experimental module mocking is isolated to this child. No real credentials
  // or DATABASE_URL are inherited; the normal test command needs no new flags.
  const {stdout,stderr}=await execute(process.execPath,[
    "--experimental-test-module-mocks","--import","tsx","--test","--test-reporter=tap",
    fileURLToPath(new URL("./fixtures/evidence-router.fixture.mjs",import.meta.url)),
  ],{
    cwd:fileURLToPath(new URL("..",import.meta.url)),
    env:{PATH:process.env.PATH||"",NODE_ENV:"test",ALLOW_EXTERNAL_DELIVERY:"false",ALLOW_PAYMENTS:"false"},
    timeout:40000,maxBuffer:1024*1024,
  });
  const count=stdout.match(/^# tests (\d+)$/m);
  assert(count&&Number(count[1])>=20,"Mocked HTTP router fixture did not execute its expected assertions.\n"+stdout+stderr);
  assert.match(stdout,/^# fail 0$/m);
  t.diagnostic(`${count[1]} mocked HTTP route cases passed. No database, native authentication exchange, provider or real evidence was exercised.`);
});
