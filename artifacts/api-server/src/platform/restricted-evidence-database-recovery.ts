/**
 * Offline metadata reconciliation after authenticated DB/object restoration.
 * No HTTP or intake capability. The caller supplies a separate quarantined DB,
 * stopped services, and independent current-checkpoint custody. Any failure
 * quarantines the entire target, including object writes that cannot roll back.
 */
import {createHash} from "node:crypto";
import type {PoolClient} from "pg";
import type {RestrictedEvidenceStore} from "./restricted-evidence-core";
import {checkpointPortableLedger} from "./restricted-evidence-ledger";
import {verifyEvidenceLedger,signEvidenceLedger,type AuthenticatedLedger,type LedgerEntry} from "./restricted-evidence-recovery";
import {quarantineRestoredDatabase} from "./restored-database-quarantine";

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const incoming=(namespace:string,caseId:string,id:string)=>`portable/v2/${namespace}/${caseId}/${id}/incoming`;
const sealed=(key:string)=>key.replace(/\/incoming$/,"/sealed");
function refuse(message:string):never{throw Error(message);}
const milliseconds=(value:string|Date)=>new Date(value).getTime();

export type RecoverableSource={
  id:string;application_id:string;category:string;content_type:string;size:number;
  staging_key:string;object_key:string|null;upload_expires_at:string|Date;expires_at:string|Date;
  state:string;sealed_sha256:string|null;sealed_bytes:number|null;
};
type RebindOptions={
  snapshot:AuthenticatedLedger;current:AuthenticatedLedger;latestRevision:number;
  ledgerKey:Buffer;targetNamespace:string;sources:readonly RecoverableSource[];now:number;
};

/** Validate the complete graph before any DB mutation. A pending upload is
 * never resumed, and orphan tombstones survive even without a source/account. */
export function planEvidenceDatabaseRebind(options:RebindOptions){
  const snapshot=verifyEvidenceLedger(options.snapshot,options.ledgerKey);
  const current=verifyEvidenceLedger(options.current,options.ledgerKey);
  if(!Number.isSafeInteger(options.latestRevision)||options.latestRevision!==current.revision||
      options.current.mac!==options.snapshot.mac||JSON.stringify(current)!==JSON.stringify(snapshot))
    refuse("Database reconciliation refuses a stale or conflicting evidence checkpoint");
  if(!uuid.test(options.targetNamespace)||options.targetNamespace===snapshot.namespaceId||
      !Number.isSafeInteger(options.now)||options.now<0||options.sources.length>10000||
      snapshot.entries.some(e=>e.ref.tenantId!==snapshot.namespaceId))refuse("Invalid recovery namespace or inventory");
  const entries=new Map(snapshot.entries.map(e=>[e.ref.evidenceId,e]));
  if(entries.size!==snapshot.entries.length)refuse("Duplicate evidence identity in recovery ledger");
  const seen=new Set<string>();
  for(const row of options.sources){
    const entry=entries.get(row.id),stage=incoming(snapshot.namespaceId,row.application_id,row.id);
    if(!entry||seen.has(row.id)||row.application_id!==entry.ref.caseId||row.staging_key!==stage||
        row.state!==entry.state||milliseconds(row.expires_at)!==entry.expiresAt||
        !Number.isSafeInteger(milliseconds(row.upload_expires_at))||
        !["participation","residency"].includes(row.category)||
        !["image/png","image/jpeg","image/webp"].includes(row.content_type)||
        !Number.isSafeInteger(row.size)||row.size<1||row.size>3145728)
      refuse("Restored source metadata does not match authenticated evidence inventory");
    if(entry.state==="ready"?(row.object_key!==sealed(stage)||row.sealed_sha256!==entry.sha256||row.sealed_bytes!==entry.bytes):
        (row.object_key!==null||row.sealed_sha256!==null||row.sealed_bytes!==null))
      refuse("Restored source integrity metadata mismatch");
    seen.add(row.id);
  }
  for(const entry of snapshot.entries){
    if((entry.state==="ready"||entry.state==="pending")&&!seen.has(entry.ref.evidenceId))
      refuse("Restored database omitted active evidence source metadata");
  }
  const mapped:LedgerEntry[]=snapshot.entries.map(entry=>({
    ref:{...entry.ref,tenantId:options.targetNamespace},expiresAt:entry.expiresAt,
    ...(entry.state==="ready"&&entry.expiresAt>options.now?
      {state:"ready" as const,sha256:entry.sha256,bytes:entry.bytes}:{state:"deleted" as const})
  }));
  const mappedById=new Map(mapped.map(e=>[e.ref.evidenceId,e]));
  const sources=options.sources.map(row=>{
    const entry=mappedById.get(row.id)!,stage=incoming(options.targetNamespace,row.application_id,row.id);
    return {...row,staging_key:stage,object_key:entry.state==="ready"?sealed(stage):null,
      upload_expires_at:new Date(Math.min(milliseconds(row.upload_expires_at),options.now)),
      state:entry.state,sealed_sha256:entry.sha256??null,sealed_bytes:entry.bytes??null};
  });
  return {sourceNamespace:snapshot.namespaceId,targetNamespace:options.targetNamespace,sources,entries:mapped,
    orphanEntries:mapped.filter(entry=>!seen.has(entry.ref.evidenceId))};
}

export async function reconcileRestoredEvidenceDatabase(options:Omit<RebindOptions,"sources"|"now"|"targetNamespace">&{
  client:Pick<PoolClient,"query">;target:RestrictedEvidenceStore;
  expectedDatabaseFingerprint:string;sourceDatabaseFingerprint:string;appUrl:string;revokedBackupCodes:string;
}){
  const {client,target,ledgerKey}=options;
  if(!/^[a-f0-9]{32}$/.test(options.expectedDatabaseFingerprint)||! /^[a-f0-9]{32}$/.test(options.sourceDatabaseFingerprint)||
      options.expectedDatabaseFingerprint===options.sourceDatabaseFingerprint)refuse("Pin a recovery database distinct from the authenticated source");
  // Verify signed inputs before opening a transaction or touching objects.
  verifyEvidenceLedger(options.snapshot,ledgerKey);
  verifyEvidenceLedger(options.current,ledgerKey);
  await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
  try{
    await client.query("SET LOCAL lock_timeout='5s'");
    const {rows:[identity]}=await client.query("SELECT md5(current_database()||':'||coalesce(current_setting('neon.branch_id',true),'')) AS fingerprint");
    if(identity?.fingerprint!==options.expectedDatabaseFingerprint)refuse("Recovery database fingerprint mismatch");
    await client.query("LOCK TABLE eligibility_sources, restricted_evidence_ledger, restricted_evidence_ledger_clock IN ACCESS EXCLUSIVE MODE");
    const existing=await checkpointPortableLedger(client,options.snapshot.ledger.namespaceId,ledgerKey);
    if(existing.mac!==options.snapshot.mac)refuse("Restored database ledger differs from bound snapshot");
    const {rows:[conflict]}=await client.query(`SELECT
      EXISTS(SELECT 1 FROM restricted_evidence_ledger_clock WHERE namespace_id=$1::uuid) AS used_target,
      EXISTS(SELECT 1 FROM restricted_evidence_ledger WHERE namespace_id<>$2::uuid AND state<>'deleted') AS other_active`,
      [target.namespaceId,options.snapshot.ledger.namespaceId]);
    if(conflict.used_target||conflict.other_active)refuse("Recovery namespace already used or other active namespace present");
    const {rows}=await client.query("SELECT id,application_id,category,content_type,size,staging_key,object_key,upload_expires_at::text,expires_at::text,state,sealed_sha256,sealed_bytes FROM eligibility_sources ORDER BY id LIMIT 10001");
    let plan=planEvidenceDatabaseRebind({...options,targetNamespace:target.namespaceId,sources:rows,now:Date.now()});
    // Authenticate all expected live target bytes before changing any metadata.
    for(const entry of plan.entries){
      if(entry.state!=="ready")continue;
      const data=await target.read(entry.ref);
      try{if(data.length!==entry.bytes||createHash("sha256").update(data).digest("hex")!==entry.sha256)
        refuse("Recovered evidence bytes do not match the authenticated inventory");}
      finally{data.fill(0);}
    }
    // A long object verification may cross a retention deadline. Recompute
    // once more immediately before DB writes and tombstone every inactive ID.
    plan=planEvidenceDatabaseRebind({...options,targetNamespace:target.namespaceId,sources:rows,now:Date.now()});
    for(const entry of plan.entries)if(entry.state!=="ready")await target.remove(entry.ref);
    await quarantineRestoredDatabase(client,{appUrl:options.appUrl,revokedBackupCodes:options.revokedBackupCodes});
    // Keep the original namespace's durable deletion record. Identity-changing
    // UPDATEs remain forbidden by the normal application trigger throughout.
    await client.query("UPDATE eligibility_sources SET state='deleted',object_key=NULL,sealed_sha256=NULL,sealed_bytes=NULL WHERE state<>'deleted'");
    await client.query("DELETE FROM eligibility_sources");
    await client.query("INSERT INTO restricted_evidence_ledger_clock(namespace_id,revision) VALUES($1::uuid,1)",[target.namespaceId]);
    for(const row of plan.sources){
      await client.query(`INSERT INTO eligibility_sources(id,application_id,category,content_type,size,staging_key,object_key,upload_expires_at,expires_at,state,sealed_sha256,sealed_bytes)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [row.id,row.application_id,row.category,row.content_type,row.size,row.staging_key,row.object_key,row.upload_expires_at,row.expires_at,row.state,row.sealed_sha256,row.sealed_bytes]);
    }
    for(const entry of plan.orphanEntries){
      await client.query("INSERT INTO restricted_evidence_ledger(namespace_id,case_id,evidence_id,state,expires_at) VALUES($1::uuid,$2::uuid,$3::uuid,'deleted',$4)",
        [target.namespaceId,entry.ref.caseId,entry.ref.evidenceId,new Date(entry.expiresAt)]);
    }
    if(plan.orphanEntries.length)await client.query("UPDATE restricted_evidence_ledger_clock SET revision=revision+$2 WHERE namespace_id=$1::uuid",[target.namespaceId,plan.orphanEntries.length]);
    const rebound=await checkpointPortableLedger(client,target.namespaceId,ledgerKey);
    const expected=signEvidenceLedger({namespaceId:target.namespaceId,revision:rebound.ledger.revision,entries:plan.entries},ledgerKey);
    if(expected.mac!==rebound.mac)refuse("Rebound evidence inventory did not verify");
    const {rows:[counts]}=await client.query("SELECT (SELECT count(*)::int FROM eligibility_sources) AS sources,(SELECT count(*)::int FROM restricted_evidence_ledger WHERE namespace_id=$1::uuid AND state<>'deleted') AS original_active",[plan.sourceNamespace]);
    if(counts.sources!==plan.sources.length||counts.original_active!==0)refuse("Evidence reconciliation count mismatch");
    await client.query("COMMIT");
    return {checkpoint:rebound,sourceRows:plan.sources.length,ledgerEntries:plan.entries.length,
      orphanTombstones:plan.orphanEntries.length,targetNamespace:target.namespaceId,activationAllowed:false as const};
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
}
