import {test} from "node:test";
import assert from "node:assert/strict";
import {chmod, copyFile, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes, randomUUID} from "node:crypto";
import {LocalRestrictedEvidenceStore, type EvidenceRef} from "../src/platform/restricted-evidence-local";

const ref=()=>({tenantId:randomUUID(),caseId:randomUUID(),evidenceId:randomUUID()});
const path=(root:string,id:EvidenceRef)=>join(root,id.tenantId,id.caseId,id.evidenceId+".state");
async function fixture(fn:(ctx:{store:LocalRestrictedEvidenceStore;root:string;namespace:string;key:Buffer;parent:string})=>Promise<void>) {
  const parent=await mkdtemp(join(tmpdir(),"fs-restricted-"));
  const root=join(parent,"store"), namespace=randomUUID(), key=randomBytes(32);
  await mkdir(root,{mode:0o700});
  const store=new LocalRestrictedEvidenceStore(root,namespace,{activeKeyId:"old",keys:new Map([["old",key]])});
  try { await fn({store,root,namespace,key,parent}); } finally { await rm(parent,{recursive:true,force:true}); }
}

test("roundtrip: authenticated envelope, bounded bytes, private mode and integrity digest",async()=>fixture(async({store,root})=>{
  const id=ref(), bytes=Buffer.from("fictional-redacted-specimen");
  const result=await store.seal(id,bytes);
  assert.equal(result.bytes,bytes.length);
  assert.match(result.sha256,/^[a-f0-9]{64}$/);
  assert.equal(result.keyId,"old");
  assert.deepEqual(await store.read(id),bytes);
  assert.equal((await lstat(path(root,id))).mode&0o777,0o600);
  const raw=await readFile(path(root,id),"utf8");
  assert.ok(!raw.includes(bytes.toString())&&!raw.includes(result.sha256));
  assert.equal(Buffer.from(JSON.parse(raw).wrapped.data,"base64").length,32);
}));

test("immutable publication: concurrent seals have exactly one winner",async()=>fixture(async({store})=>{
  const id=ref();
  const writes=await Promise.allSettled(Array.from({length:12},(_,i)=>store.seal(id,Buffer.from(String(i)))));
  assert.equal(writes.filter(r=>r.status==="fulfilled").length,1);
  const winner=writes.findIndex(r=>r.status==="fulfilled");
  assert.deepEqual(await store.read(id),Buffer.from(String(winner)));
  await assert.rejects(store.seal(id,Buffer.from("overwrite")),{code:"EEXIST"});
}));

test("deletion is idempotent and prevents future sealing, including unknown IDs",async()=>fixture(async({store})=>{
  for(const existing of [true,false]) {
    const id=ref();
    if(existing) await store.seal(id,Buffer.from("synthetic"));
    await store.remove(id); await store.remove(id);
    await assert.rejects(store.read(id),/deleted/);
    await assert.rejects(store.seal(id,Buffer.from("synthetic")),{code:"EEXIST"});
  }
}));

test("concurrent sealing and deletion cannot resurrect evidence",async()=>fixture(async({store})=>{
  for(let i=0;i<20;i++) {
    const id=ref();
    const results=await Promise.allSettled([store.seal(id,Buffer.from("synthetic")),store.remove(id)]);
    assert.equal(results[1].status,"fulfilled");
    await assert.rejects(store.read(id),/deleted/);
    await assert.rejects(store.seal(id,Buffer.from("retry")),{code:"EEXIST"});
  }
}));

test("copied ciphertext cannot be read under another tenant, case, ID or namespace",async()=>fixture(async({store,root,key})=>{
  const id=ref(); await store.seal(id,Buffer.from("fictional"));
  for(const target of [{...id,tenantId:randomUUID()},{...id,caseId:randomUUID()},{...id,evidenceId:randomUUID()}]) {
    await mkdir(join(root,target.tenantId,target.caseId),{recursive:true,mode:0o700});
    await copyFile(path(root,id),path(root,target));
    await assert.rejects(store.read(target));
  }
  const other=new LocalRestrictedEvidenceStore(root,randomUUID(),{activeKeyId:"old",keys:new Map([["old",key]])});
  await assert.rejects(other.read(id));
}));

test("key rotation retains historical readability; wrong and absent keys fail",async()=>fixture(async({store,root,key,namespace})=>{
  const id=ref(), next=ref(); await store.seal(id,Buffer.from("old"));
  const fresh=randomBytes(32);
  const rotated=new LocalRestrictedEvidenceStore(root,namespace,{activeKeyId:"new",keys:new Map([["old",key],["new",fresh]])});
  assert.deepEqual(await rotated.read(id),Buffer.from("old"));
  assert.equal((await rotated.seal(next,Buffer.from("new"))).keyId,"new");
  assert.deepEqual(await rotated.read(next),Buffer.from("new"));
  await assert.rejects(store.read(next));
  const wrong=new LocalRestrictedEvidenceStore(root,namespace,{activeKeyId:"old",keys:new Map([["old",fresh]])});
  await assert.rejects(wrong.read(id));
  const recovered=new LocalRestrictedEvidenceStore(root,namespace,{activeKeyId:"new",keys:new Map([["new",fresh]])});
  await assert.rejects(recovered.read(id));
}));

test("tampered wrapped key and payload are independently rejected",async()=>fixture(async({store,root})=>{
  const id=ref(); await store.seal(id,Buffer.from("fictional"));
  const p=path(root,id),original=await readFile(p,"utf8");
  for(const field of ["wrapped","payload"]) {
    const record=JSON.parse(original), bytes=Buffer.from(record[field].data,"base64"); bytes[0]^=1;
    record[field].data=bytes.toString("base64"); await writeFile(p,JSON.stringify(record));
    await assert.rejects(store.read(id));
  }
}));

test("path traversal, invalid configuration, empty and oversized payloads fail",async()=>fixture(async({store,key,namespace})=>{
  const id=ref();
  await assert.rejects(store.seal({...id,caseId:"../escape"},Buffer.from("x")),/Invalid evidence reference/);
  await assert.rejects(store.seal(id,Buffer.alloc(0)),/Invalid evidence size/);
  await assert.rejects(store.seal(id,Buffer.alloc(3*1024*1024+1)),/Invalid evidence size/);
  assert.throws(()=>new LocalRestrictedEvidenceStore("relative",namespace,{activeKeyId:"old",keys:new Map([["old",key]])}));
}));

test("maximum-size evidence roundtrip and bounded malformed read",async()=>fixture(async({store,root})=>{
  const id=ref(), data=Buffer.alloc(3*1024*1024,42);
  await store.seal(id,data); assert.deepEqual(await store.read(id),data);
  await writeFile(path(root,id),Buffer.alloc(5*1024*1024));
  await assert.rejects(store.read(id));
}));

test("insecure permissions and symlink paths fail closed without writing outside root",async()=>fixture(async({store,root,parent})=>{
  const id=ref(); await chmod(root,0o755);
  await assert.rejects(store.seal(id,Buffer.from("x")));
  await chmod(root,0o700);
  const outside=join(parent,"outside"); await mkdir(outside,{mode:0o700});
  await symlink(outside,join(root,id.tenantId));
  await assert.rejects(store.seal(id,Buffer.from("x")));
  await assert.rejects(lstat(join(outside,id.caseId)),{code:"ENOENT"});
  const valid=ref(); await store.seal(valid,Buffer.from("x"));
  await chmod(path(root,valid),0o644); await assert.rejects(store.read(valid));
  await chmod(path(root,valid),0o600);
  const victim=ref(); await symlink(path(root,valid),path(root,{...valid,evidenceId:victim.evidenceId}));
  await assert.rejects(store.read({...valid,evidenceId:victim.evidenceId}));
  assert.deepEqual(await store.read(valid),Buffer.from("x"));
}));
