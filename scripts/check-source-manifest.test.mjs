import {test} from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {collectPublicSource,manifestName} from "./source-manifest.mjs";
const root=resolve(import.meta.dirname,"..");
test("sealed manifest exactly represents the allowed current source",async()=>{
  const saved=await readFile(resolve(root,manifestName),"utf8");
  assert.equal(saved,JSON.stringify(await collectPublicSource(root),null,2)+"\n");
});
test("inventory is deterministic, unique, complete and self-excluding",async()=>{
  const a=await collectPublicSource(root),b=await collectPublicSource(root);
  assert.deepEqual(a,b);
  assert.equal(new Set(a.files.map(f=>f.path)).size,a.files.length);
  assert(!a.files.some(f=>f.path===manifestName));
  for(const f of a.files){assert.equal(f.mode,"100644");assert.match(f.sha256,/^[a-f0-9]{64}$/);}
  assert(a.files.some(f=>f.path==="scripts/check-selfhost.mjs"));
  assert(!a.files.some(f=>/^scripts\/verify-(selfhost|upgrade-recovery|release-workflows|portable-browser)\.mjs$/.test(f.path)));
});
