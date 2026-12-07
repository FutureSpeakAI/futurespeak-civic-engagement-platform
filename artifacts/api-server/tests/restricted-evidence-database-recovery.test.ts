import {test} from "node:test";
import assert from "node:assert/strict";
import {randomBytes,randomUUID,createHash} from "node:crypto";
import {planEvidenceDatabaseRebind,type RecoverableSource} from "../src/platform/restricted-evidence-database-recovery";
import {signEvidenceLedger,type LedgerEntry} from "../src/platform/restricted-evidence-recovery";

function fixture(){
  const namespaceId=randomUUID(),targetNamespace=randomUUID(),ledgerKey=randomBytes(32),now=Date.now();
  const entries:LedgerEntry[]=[],sources:RecoverableSource[]=[];
  for(const kind of ["live","expired","pending","deleted","orphan"]){
    const ref={tenantId:namespaceId,caseId:randomUUID(),evidenceId:randomUUID()},state=kind==="live"||kind==="expired"?"ready":kind==="pending"?"pending":"deleted";
    const entry:LedgerEntry={ref,state,expiresAt:now+(kind==="expired"?-1000:3600000),
      ...(state==="ready"?{sha256:createHash("sha256").update(kind).digest("hex"),bytes:kind.length}:{})};
    entries.push(entry);
    if(kind==="orphan")continue;
    const staging_key=`portable/v2/${namespaceId}/${ref.caseId}/${ref.evidenceId}/incoming`;
    sources.push({id:ref.evidenceId,application_id:ref.caseId,category:"residency",content_type:"image/png",size:10,
      staging_key,object_key:state==="ready"?staging_key.replace(/incoming$/,"sealed"):null,
      upload_expires_at:new Date(now+60000),expires_at:new Date(entry.expiresAt),state,
      sealed_sha256:entry.sha256??null,sealed_bytes:entry.bytes??null});
  }
  const snapshot=signEvidenceLedger({namespaceId,revision:10,entries},ledgerKey);
  return {snapshot,current:snapshot,latestRevision:10,ledgerKey,targetNamespace,sources,now};
}
test("complete rebind preserves live bytes and all tombstones while cancelling unfinished uploads",()=>{
  const f=fixture(),before=JSON.stringify(f),p=planEvidenceDatabaseRebind(f);
  assert.equal(p.entries.length,5);assert.equal(p.sources.length,4);assert.equal(p.orphanEntries.length,1);
  assert.equal(p.entries.filter(e=>e.state==="ready").length,1);
  assert.ok(p.entries.every(e=>e.ref.tenantId===f.targetNamespace));
  assert.ok(p.entries.filter(e=>e.state==="deleted").every(e=>e.sha256===undefined&&e.bytes===undefined));
  assert.ok(p.sources.every(s=>new Date(s.upload_expires_at).getTime()<=f.now));
  assert.ok(p.sources.every(s=>s.staging_key.startsWith(`portable/v2/${f.targetNamespace}/`)));
  assert.equal(p.sources[0].sealed_sha256,f.sources[0].sealed_sha256);
  assert.ok(p.sources.slice(1).every(s=>s.state==="deleted"&&s.object_key===null&&s.sealed_sha256===null&&s.sealed_bytes===null));
  assert.equal(JSON.stringify(f),before,"planning does not mutate the authenticated input");
});
test("rebind refuses stale, conflicting, forged or self-targeted recovery authority",()=>{
  const f=fixture();
  assert.throws(()=>planEvidenceDatabaseRebind({...f,latestRevision:11}),/stale/);
  const newer=signEvidenceLedger({...f.current.ledger,revision:11},f.ledgerKey);
  assert.throws(()=>planEvidenceDatabaseRebind({...f,current:newer,latestRevision:11}),/stale/);
  const conflict=signEvidenceLedger({...f.current.ledger,entries:[]},f.ledgerKey);
  assert.throws(()=>planEvidenceDatabaseRebind({...f,current:conflict}),/stale/);
  assert.throws(()=>planEvidenceDatabaseRebind({...f,ledgerKey:randomBytes(32)}),/authentication/);
  assert.throws(()=>planEvidenceDatabaseRebind({...f,targetNamespace:f.snapshot.ledger.namespaceId}),/namespace/);
});
test("rebind refuses missing, extra, duplicate and cross-case source metadata",()=>{
  const f=fixture();
  assert.throws(()=>planEvidenceDatabaseRebind({...f,sources:f.sources.slice(1)}),/omitted active/);
  assert.throws(()=>planEvidenceDatabaseRebind({...f,sources:[...f.sources,f.sources[0]]}),/metadata/);
  for(const patch of [{id:randomUUID()},{application_id:randomUUID()},{staging_key:"eligibility/legacy/incoming"},
    {expires_at:new Date(f.now+7200000)},{sealed_sha256:"a".repeat(64)},{sealed_bytes:100},{object_key:null},
    {category:"unknown"},{content_type:"application/pdf"},{size:0}]){
    assert.throws(()=>planEvidenceDatabaseRebind({...f,sources:[{...f.sources[0],...patch},...f.sources.slice(1)]}));
  }
  const pending=f.sources[2];
  assert.throws(()=>planEvidenceDatabaseRebind({...f,sources:f.sources.map(s=>s===pending?{...s,object_key:"unexpected"}:s)}),/integrity/);
});
test("retention deadlines are applied again when a recovery plan is rebuilt",()=>{
  const f=fixture(),p=planEvidenceDatabaseRebind({...f,now:f.now+3600001});
  assert.ok(p.entries.every(e=>e.state==="deleted"));
  assert.ok(p.sources.every(s=>s.object_key===null&&s.sealed_sha256===null));
  assert.deepEqual(p.entries.map(e=>e.expiresAt),f.snapshot.ledger.entries.map(e=>e.expiresAt));
});
