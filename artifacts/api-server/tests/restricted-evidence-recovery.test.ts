import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash,randomBytes,randomUUID} from "node:crypto";
import {mkdir,mkdtemp,rm,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {LocalRestrictedEvidenceStore} from "../src/platform/restricted-evidence-local";
import {captureEvidence,restoreEvidence,signEvidenceLedger,type EvidenceLedger,type LedgerEntry} from "../src/platform/restricted-evidence-recovery";
import type {EvidenceRef} from "../src/platform/restricted-evidence-core";
const ref=():EvidenceRef=>({tenantId:randomUUID(),caseId:randomUUID(),evidenceId:randomUUID()});
const data=Buffer.from("fictional sanitized specimen");
const ready=(r:EvidenceRef,expiresAt=Date.now()+3600000):LedgerEntry=>({ref:r,state:"ready",expiresAt,bytes:data.length,sha256:createHash("sha256").update(data).digest("hex")});
async function fixture(fn:(f:{source:LocalRestrictedEvidenceStore;backup:LocalRestrictedEvidenceStore;target:LocalRestrictedEvidenceStore;key:Buffer;parent:string})=>Promise<void>){
  const parent=await mkdtemp(join(tmpdir(),"fs-recovery-"));
  try{
    const stores=await Promise.all(["source","backup","target"].map(async name=>{
      const root=join(parent,name);await mkdir(root,{mode:0o700});
      return new LocalRestrictedEvidenceStore(root,randomUUID(),{activeKeyId:name,keys:new Map([[name,randomBytes(32)]])});
    }));
    await fn({source:stores[0],backup:stores[1],target:stores[2],key:randomBytes(32),parent});
  }finally{await rm(parent,{recursive:true,force:true});}
}
const ledger=(source:LocalRestrictedEvidenceStore,revision:number,entries:LedgerEntry[]):EvidenceLedger=>({namespaceId:source.namespaceId,revision,entries});
test("encrypted independent backup and cross-namespace recovery honor post-backup deletion and expiry",async()=>fixture(async({source,backup,target,key,parent})=>{
  const keep=ready(ref()),deleted=ready(ref()),expired=ready(ref(),Date.now()-1),pending:LedgerEntry={ref:ref(),state:"pending",expiresAt:Date.now()+60000};
  await source.seal(keep.ref,data);await source.seal(deleted.ref,data);
  const snapshot=signEvidenceLedger(ledger(source,1,[keep,deleted,expired,pending]),key);
  assert.deepEqual(await captureEvidence(snapshot,key,source,backup),{revision:1,copied:2,tombstones:2});
  const raw=await readFile(join(parent,"backup",keep.ref.tenantId,keep.ref.caseId,keep.ref.evidenceId+".state"));
  assert.equal(raw.includes(data),false);
  await source.remove(deleted.ref);
  const current=signEvidenceLedger(ledger(source,2,[keep,{ref:deleted.ref,state:"deleted",expiresAt:deleted.expiresAt},expired,pending]),key);
  const result=await restoreEvidence({snapshot,current,latestRevision:2,ledgerKey:key,backup,target});
  assert.deepEqual(result,{revision:2,restored:1,tombstones:3,activationAllowed:false});
  assert.deepEqual(await target.read(keep.ref),data);
  for(const entry of [deleted,expired,pending]){
    await assert.rejects(target.read(entry.ref),/deleted/);
    await assert.rejects(target.seal(entry.ref,data),{code:"EEXIST"});
  }
}));
test("tampered inventory, wrong authentication key and stale checkpoint fail before writes",async()=>fixture(async({source,backup,target,key})=>{
  const e=ready(ref()); await source.seal(e.ref,data);
  const snapshot=signEvidenceLedger(ledger(source,1,[e]),key);
  await captureEvidence(snapshot,key,source,backup);
  const current=signEvidenceLedger(ledger(source,2,[e]),key);
  await assert.rejects(restoreEvidence({snapshot,current,latestRevision:3,ledgerKey:key,backup,target}),/checkpoint/);
  await assert.rejects(restoreEvidence({snapshot,current,latestRevision:2,ledgerKey:randomBytes(32),backup,target}),/authentication/);
  const tampered={...current,ledger:{...current.ledger,entries:[]}};
  await assert.rejects(restoreEvidence({snapshot,current:tampered,latestRevision:2,ledgerKey:key,backup,target}),/authentication/);
  await assert.rejects(target.read(e.ref));
}));
test("missing current rows, new ready objects, changed digests and resurrection are refused",async()=>fixture(async({source,backup,target,key})=>{
  const e=ready(ref()),gone:LedgerEntry={ref:ref(),state:"deleted",expiresAt:0};
  await source.seal(e.ref,data);
  const snapshot=signEvidenceLedger(ledger(source,1,[e,gone]),key);
  await captureEvidence(snapshot,key,source,backup);
  for(const entries of [[e],[e,gone,ready(ref())],[{...e,sha256:"a".repeat(64)},gone],[e,ready(gone.ref)]]){
    const current=signEvidenceLedger(ledger(source,2,entries),key);
    await assert.rejects(restoreEvidence({snapshot,current,latestRevision:2,ledgerKey:key,backup,target}));
    await assert.rejects(target.read(e.ref));
  }
}));
test("missing backup object and incorrect bytes cannot become a successful recovery",async()=>fixture(async({source,backup,target,key})=>{
  const e=ready(ref()),snapshot=signEvidenceLedger(ledger(source,1,[e]),key);
  await assert.rejects(restoreEvidence({snapshot,current:snapshot,latestRevision:1,ledgerKey:key,backup,target}));
  await backup.seal(e.ref,Buffer.from("different synthetic bytes"));
  await assert.rejects(restoreEvidence({snapshot,current:snapshot,latestRevision:1,ledgerKey:key,backup,target}),/authenticated ledger/);
  await assert.rejects(target.read(e.ref));
}));
test("same namespace and preexisting destination cannot be overwritten",async()=>fixture(async({source,backup,target,key})=>{
  const e=ready(ref());await source.seal(e.ref,data);
  const snapshot=signEvidenceLedger(ledger(source,1,[e]),key);
  await assert.rejects(captureEvidence(snapshot,key,source,source),/distinct/);
  await captureEvidence(snapshot,key,source,backup);
  await assert.rejects(restoreEvidence({snapshot,current:snapshot,latestRevision:1,ledgerKey:key,backup,target:source}),/checkpoint/);
  await target.seal(e.ref,Buffer.from("existing"));
  await assert.rejects(restoreEvidence({snapshot,current:snapshot,latestRevision:1,ledgerKey:key,backup,target}),{code:"EEXIST"});
  assert.deepEqual(await target.read(e.ref),Buffer.from("existing"));
}));
test("duplicate references and inactive sensitive digests are rejected",()=>{
  const e=ready(ref()),key=randomBytes(32),namespaceId=randomUUID();
  assert.throws(()=>signEvidenceLedger({namespaceId,revision:1,entries:[e,e]},key),/duplicate/);
  assert.throws(()=>signEvidenceLedger({namespaceId,revision:1,entries:[{...e,state:"deleted"}]},key),/Inactive/);
});

test("restoring an inactive entry refuses to overwrite a preexisting destination object",async()=>fixture(async({source,backup,target,key})=>{
  const gone:LedgerEntry={ref:ref(),state:"deleted",expiresAt:0};
  const snapshot=signEvidenceLedger(ledger(source,1,[gone]),key);
  await captureEvidence(snapshot,key,source,backup);
  await target.seal(gone.ref,Buffer.from("existing destination"));
  await assert.rejects(restoreEvidence({snapshot,current:snapshot,latestRevision:1,ledgerKey:key,backup,target}),{code:"EEXIST"});
  assert.deepEqual(await target.read(gone.ref),Buffer.from("existing destination"));
}));
