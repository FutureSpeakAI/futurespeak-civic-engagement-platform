/**
 * Experimental offline database/object backup primitive. Trusted caller must
 * freeze writers and provide a transaction-capable dedicated client, exact
 * pg_dump snapshot callback, independently protected current checkpoint,
 * and a new quarantined destination. Not an ordinary-runtime intake switch.
 */
import {createCipheriv,createDecipheriv,createHash,createHmac,randomBytes,timingSafeEqual} from "node:crypto";
import type {PoolClient} from "pg";
import {checkpointPortableLedger} from "./restricted-evidence-ledger";
import {captureEvidence,restoreEvidence,verifyEvidenceLedger,type AuthenticatedLedger} from "./restricted-evidence-recovery";
import type {EvidenceRef,RestrictedEvidenceStore} from "./restricted-evidence-core";
const MAX_DATABASE=64*1024*1024;
const FORMAT="fcep-bound-backup/v1";
const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function refuse(message:string):never{throw Error(message);}
function keys(ledgerKey:Buffer,databaseKey:Buffer){
  if(!Buffer.isBuffer(ledgerKey)||ledgerKey.length!==32||!Buffer.isBuffer(databaseKey)||databaseKey.length!==32||
      timingSafeEqual(ledgerKey,databaseKey))refuse("Independent backup and ledger keys required");
}
type Payload={format:typeof FORMAT;backupNamespace:string;snapshot:AuthenticatedLedger;databaseBytes:number;databaseSha256:string;ciphertextSha256:string};
export type BoundBackupReceipt=Payload&{mac:string};
function canonical(p:Payload,key:Buffer):Payload{
  const ledger=verifyEvidenceLedger(p.snapshot,key);
  if(p.format!==FORMAT||!uuid.test(p.backupNamespace)||p.backupNamespace===ledger.namespaceId||
    !Number.isSafeInteger(p.databaseBytes)||p.databaseBytes<1||p.databaseBytes>MAX_DATABASE||
    !/^[a-f0-9]{64}$/.test(p.databaseSha256)||!/^[a-f0-9]{64}$/.test(p.ciphertextSha256)||
    ledger.entries.some(e=>e.ref.tenantId!==ledger.namespaceId))refuse("Invalid bound backup receipt");
  return {format:FORMAT,backupNamespace:p.backupNamespace,snapshot:{ledger,mac:p.snapshot.mac},
    databaseBytes:p.databaseBytes,databaseSha256:p.databaseSha256,ciphertextSha256:p.ciphertextSha256};
}
function mac(p:Payload,key:Buffer){return createHmac("sha256",key).update(FORMAT+"\0").update(JSON.stringify(canonical(p,key))).digest();}
function aad(snapshot:AuthenticatedLedger,backupNamespace:string){
  return Buffer.from(JSON.stringify([FORMAT,snapshot.ledger.namespaceId,snapshot.ledger.revision,snapshot.mac,backupNamespace]));
}
function encryptDatabase(data:Buffer,key:Buffer,associated:Buffer){
  const iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",key,iv);
  cipher.setAAD(associated);
  return Buffer.concat([iv,cipher.update(data),cipher.final(),cipher.getAuthTag()]);
}
function decryptDatabase(data:Buffer,key:Buffer,associated:Buffer){
  if(data.length<29||data.length>MAX_DATABASE+28)refuse("Invalid encrypted DB size");
  const cipher=createDecipheriv("aes-256-gcm",key,data.subarray(0,12));
  cipher.setAAD(associated);cipher.setAuthTag(data.subarray(data.length-16));
  const pending=cipher.update(data.subarray(12,data.length-16));
  try{return Buffer.concat([pending,cipher.final()]);}finally{pending.fill(0);}
}
export async function captureBoundBackup(options:{
  client:Pick<PoolClient,"query">;source:RestrictedEvidenceStore;backup:RestrictedEvidenceStore;
  ledgerKey:Buffer;databaseKey:Buffer;dump:(snapshotId:string)=>Promise<Buffer>;
}){
  const {client,source,backup,ledgerKey,databaseKey}=options;keys(ledgerKey,databaseKey);
  let raw:Buffer|undefined;
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try{
    const snapshot=await checkpointPortableLedger(client,source.namespaceId,ledgerKey);
    if(snapshot.ledger.entries.some(e=>e.ref.tenantId!==source.namespaceId))refuse("Ledger tenant mismatch");
    const {rows:[r]}=await client.query("SELECT pg_export_snapshot() AS id");
    if(typeof r.id!=="string"||! /^[0-9A-Fa-f-]{1,128}$/.test(r.id))refuse("Invalid database snapshot");
    raw=await options.dump(r.id);
    if(!Buffer.isBuffer(raw)||raw.length<1||raw.length>MAX_DATABASE)refuse("Database exceeds experimental backup bound");
    await captureEvidence(snapshot,ledgerKey,source,backup);
    const encryptedDatabase=encryptDatabase(raw,databaseKey,aad(snapshot,backup.namespaceId));
    const payload:Payload={format:FORMAT,backupNamespace:backup.namespaceId,snapshot,
      databaseBytes:raw.length,databaseSha256:sha(raw),ciphertextSha256:sha(encryptedDatabase)};
    const receipt:BoundBackupReceipt={...canonical(payload,ledgerKey),mac:mac(payload,ledgerKey).toString("hex")};
    await client.query("COMMIT");
    return {receipt,encryptedDatabase};
  }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
  finally{raw?.fill(0);}
}
/** For whole-DB restoration, refuse any newer evidence checkpoint. Object-only
 * recovery may separately reconcile deletions using restoreEvidence. A newer
 * DB checkpoint/other data-erasure ledger is still needed for full operational
 * recovery; these primitives do not attest the freshness of unrelated rows.
 */
export function openBoundBackup(options:{
  receipt:BoundBackupReceipt;encryptedDatabase:Buffer;current:AuthenticatedLedger;
  latestRevision:number;ledgerKey:Buffer;databaseKey:Buffer;backup:RestrictedEvidenceStore;
}):Buffer{
  const {receipt,encryptedDatabase,current,latestRevision,ledgerKey,databaseKey,backup}=options;
  keys(ledgerKey,databaseKey);
  const p=canonical(receipt,ledgerKey);
  if(!/^[a-f0-9]{64}$/.test(receipt.mac)||!timingSafeEqual(Buffer.from(receipt.mac,"hex"),mac(p,ledgerKey)))refuse("Bound backup authentication failed");
  const latest=verifyEvidenceLedger(current,ledgerKey);
  if(!Number.isSafeInteger(latestRevision)||latest.revision!==latestRevision||
     current.mac!==p.snapshot.mac||JSON.stringify(latest)!==JSON.stringify(p.snapshot.ledger))refuse("Whole database recovery refuses a stale or conflicting evidence checkpoint");
  if(backup.namespaceId!==p.backupNamespace||!Buffer.isBuffer(encryptedDatabase)||
     encryptedDatabase.length!==p.databaseBytes+28||sha(encryptedDatabase)!==p.ciphertextSha256)refuse("Encrypted database or backup namespace mismatch");
  const raw=decryptDatabase(encryptedDatabase,databaseKey,aad(p.snapshot,p.backupNamespace));
  if(raw.length!==p.databaseBytes||sha(raw)!==p.databaseSha256){raw.fill(0);refuse("Database snapshot checksum mismatch");}
  return raw;
}
export async function restoreBoundBackup(options:Parameters<typeof openBoundBackup>[0]&{
  target:RestrictedEvidenceStore;restoreDatabase:(bytes:Buffer)=>Promise<void>;
}){
  const raw=openBoundBackup(options);
  try{
    const target=options.target;
    const rebind=(ref:EvidenceRef)=>({...ref,tenantId:target.namespaceId});
    // Map the old logical tenant to the new installation's tenant when
    // resealing; the physical backup namespace remains independently bound.
    const mapped:RestrictedEvidenceStore={namespaceId:target.namespaceId,
      seal:(r,b)=>target.seal(rebind(r),b),read:r=>target.read(rebind(r)),
      remove:r=>target.remove(rebind(r)),tombstoneAbsent:r=>target.tombstoneAbsent(rebind(r))};
    const result=await restoreEvidence({snapshot:options.receipt.snapshot,current:options.current,
      latestRevision:options.latestRevision,ledgerKey:options.ledgerKey,backup:options.backup,target:mapped});
    // Trusted caller must verify the destination DB and rebind its application
    // references before ever starting services. Failure quarantines all output.
    await options.restoreDatabase(raw);
    return {...result,targetNamespace:target.namespaceId,activationAllowed:false as const};
  }finally{raw.fill(0);}
}
