import {test} from "node:test";
import assert from "node:assert/strict";
import {randomBytes,randomUUID,createHash} from "node:crypto";
import {mkdir,mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {PoolClient} from "pg";
import {LocalRestrictedEvidenceStore} from "../src/platform/restricted-evidence-local";
import {captureBoundBackup,restoreBoundBackup,openBoundBackup} from "../src/platform/restricted-evidence-bound-backup";
import {signEvidenceLedger} from "../src/platform/restricted-evidence-recovery";
async function fixture(fn:(ctx:any)=>Promise<void>){
  const dir=await mkdtemp(join(tmpdir(),"fs-bound-"));
  try{
    const stores=await Promise.all(["source","backup","target"].map(async name=>{
      const root=join(dir,name);await mkdir(root,{mode:0o700});
      return new LocalRestrictedEvidenceStore(root,randomUUID(),{activeKeyId:name,keys:new Map([[name,randomBytes(32)]])});
    }));
    const [source,backup,target]=stores,ref={tenantId:source.namespaceId,caseId:randomUUID(),evidenceId:randomUUID()},
      ledgerKey=randomBytes(32),databaseKey=randomBytes(32),bytes=Buffer.from("synthetic object");
    const sealed=await source.seal(ref,bytes),expiresAt=Date.now()+3600000,events:string[]=[];
    const client={async query(sql:string){
      events.push(sql);
      if(sql.startsWith("SELECT c.revision"))return {rows:[{revision:"2",case_id:ref.caseId,evidence_id:ref.evidenceId,state:"ready",expires_at:new Date(expiresAt),sealed_sha256:sealed.sha256,sealed_bytes:sealed.bytes}]};
      if(sql.startsWith("SELECT pg_export_snapshot"))return {rows:[{id:"00000003-0000001B-1"}]};
      return {rows:[]};
    }} as unknown as Pick<PoolClient,"query">;
    const dump=Buffer.from("synthetic postgres snapshot");
    const result=await captureBoundBackup({client,source,backup,ledgerKey,databaseKey,dump:async id=>{assert.match(id,/^[0-9A-F-]+$/);return Buffer.from(dump);}});
    const current=signEvidenceLedger(result.receipt.snapshot.ledger,ledgerKey);
    await fn({source,backup,target,ref,ledgerKey,databaseKey,result,current,dump,bytes,events});
  }finally{await rm(dir,{recursive:true,force:true});}
}
test("bound encrypted DB/object snapshot restores only into a distinct remapped tenant",async()=>fixture(async f=>{
  const {result,current,ledgerKey,databaseKey,backup,target,dump,ref,bytes,events}=f;
  assert.equal(result.encryptedDatabase.includes(dump),false);
  let called=false;
  const done=await restoreBoundBackup({...result,current,latestRevision:2,ledgerKey,databaseKey,backup,target,
    restoreDatabase:async data=>{called=true;assert.deepEqual(data,dump);}});
  assert.ok(called);assert.equal(done.restored,1);assert.equal(done.activationAllowed,false);
  assert.deepEqual(await target.read({...ref,tenantId:target.namespaceId}),bytes);
  await assert.rejects(target.read(ref));
  assert.equal(events[0],"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");assert.equal(events.at(-1),"COMMIT");
}));
test("bound backup tampering, wrong DB key and stale current checkpoint fail before any target write",async()=>fixture(async f=>{
  const {result,current,ledgerKey,databaseKey,backup,target,ref}=f;
  const args={...result,current,latestRevision:2,ledgerKey,databaseKey,backup,target,restoreDatabase:async()=>assert.fail("DB restore must not start")};
  const altered=Buffer.from(result.encryptedDatabase);altered[13]^=1;
  await assert.rejects(restoreBoundBackup({...args,encryptedDatabase:altered}),/mismatch/);
  await assert.rejects(restoreBoundBackup({...args,databaseKey:randomBytes(32)}));
  const newer=signEvidenceLedger({...current.ledger,revision:3,entries:[{ref,state:"deleted",expiresAt:current.ledger.entries[0].expiresAt}]},ledgerKey);
  await assert.rejects(restoreBoundBackup({...args,current:newer,latestRevision:3}),/stale/);
  await assert.rejects(restoreBoundBackup({...args,receipt:{...result.receipt,databaseSha256:"a".repeat(64)}}),/authentication/);
  await assert.rejects(target.read({...ref,tenantId:target.namespaceId}));
}));
