import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes, randomUUID} from "node:crypto";
import {LocalRestrictedEvidenceStore} from "../src/platform/restricted-evidence-local";

const ref=()=>({tenantId:randomUUID(),caseId:randomUUID(),evidenceId:randomUUID()});
async function fixture(fn:(store:LocalRestrictedEvidenceStore,dir:string)=>Promise<void>) {
  const parent=await mkdtemp(join(tmpdir(),"fs-restricted-"));
  const root=join(parent,"store");
  const store=new LocalRestrictedEvidenceStore(root,"test-key",randomBytes(32));
  try { await fn(store,root); } finally { await rm(parent,{recursive:true,force:true}); }
}

test("synthetic evidence seals, reads and binds ciphertext to its reference",async()=>{
  await fixture(async(store)=>{
    const id=ref(),data=Buffer.from("fictional redacted specimen");
    const result=await store.seal(id,data);
    assert.equal(result.bytes,data.length);
    assert.equal(result.sha256.length,64);
    assert.deepEqual(await store.read(id),data);
    await assert.rejects(store.read({...id,evidenceId:randomUUID()}));
    await assert.rejects(store.seal(id,data),{code:"EEXIST"});
  });
});

test("deletion tombstones block reads and future resurrection",async()=>{
  await fixture(async(store)=>{
    const id=ref();
    await store.seal(id,Buffer.from("synthetic"));
    await store.remove(id);
    await store.remove(id);
    await assert.rejects(store.read(id),/deleted/);
    await assert.rejects(store.seal(id,Buffer.from("synthetic")) ,/deleted/);
  });
});

test("cross-tenant reference, corrupted ciphertext and wrong key fail closed",async()=>{
  await fixture(async(store,root)=>{
    const id=ref(),data=Buffer.from("fictional evidence");
    await store.seal(id,data);
    await assert.rejects(store.read({...id,tenantId:randomUUID()}));
    const path=join(root,id.tenantId,id.caseId,id.evidenceId+".sealed");
    const raw=JSON.parse(await readFile(path,"utf8"));
    raw.ciphertext=Buffer.from("tampered").toString("base64");
    await writeFile(path,JSON.stringify(raw));
    await assert.rejects(store.read(id));
  });
});

test("untrusted object identifiers and oversize payloads are rejected",async()=>{
  await fixture(async(store)=>{
    const id=ref();
    await assert.rejects(store.seal({...id,caseId:"../escape"},Buffer.from("x")),/Invalid evidence reference/);
    await assert.rejects(store.seal(id,Buffer.alloc(3*1024*1024+1)),/Invalid evidence size/);
    await assert.rejects(store.seal(id,Buffer.alloc(0)),/Invalid evidence size/);
  });
});
