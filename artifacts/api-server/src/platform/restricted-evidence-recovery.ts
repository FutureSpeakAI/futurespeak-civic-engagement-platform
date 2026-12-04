/**
 * Offline, authenticated portable evidence inventory and recovery.
 * No HTTP routes, DB changes, real intake, or key export. The operator must
 * freeze writers and supply the latest independently protected ledger revision.
 * Successful object recovery is NOT authorization to activate an installation.
 */
import {createHash, createHmac, timingSafeEqual} from "node:crypto";
import {MAX_BYTES, parts, type EvidenceRef, type RestrictedEvidenceStore} from "./restricted-evidence-core";

export type LedgerEntry = {
  ref: EvidenceRef;
  state: "pending" | "ready" | "expired" | "deleted";
  expiresAt: number;
  sha256?: string;
  bytes?: number;
};
export type EvidenceLedger = {
  namespaceId: string;
  revision: number;
  entries: readonly LedgerEntry[];
};
export type AuthenticatedLedger = {ledger: EvidenceLedger; mac: string};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
const refKey=(ref:EvidenceRef)=>parts(ref).join("/");
function refuse(message:string):never {throw Error(message);}
function canonical(ledger:EvidenceLedger) {
  if(!UUID.test(ledger.namespaceId)||!Number.isSafeInteger(ledger.revision)||ledger.revision<1||
      !Array.isArray(ledger.entries)||ledger.entries.length>10000) refuse("Invalid evidence ledger");
  const seen=new Set<string>();
  const entries=ledger.entries.map(entry=>{
    const key=refKey(entry.ref);
    if(seen.has(key)||!["pending","ready","expired","deleted"].includes(entry.state)||
        !Number.isSafeInteger(entry.expiresAt)||entry.expiresAt<0) refuse("Invalid or duplicate evidence ledger entry");
    seen.add(key);
    if(entry.state==="ready"){
      if(typeof entry.sha256!=="string"||! /^[0-9a-f]{64}$/.test(entry.sha256)||
          !Number.isSafeInteger(entry.bytes)||entry.bytes!<1||entry.bytes!>MAX_BYTES) refuse("Invalid ready evidence metadata");
    }else if(entry.sha256!==undefined||entry.bytes!==undefined) refuse("Inactive evidence must not retain a content digest");
    return {ref:{tenantId:entry.ref.tenantId,caseId:entry.ref.caseId,evidenceId:entry.ref.evidenceId},
      state:entry.state,expiresAt:entry.expiresAt,...(entry.state==="ready"?{sha256:entry.sha256,bytes:entry.bytes}:{})};
  }).sort((a,b)=>refKey(a.ref)<refKey(b.ref)?-1:refKey(a.ref)>refKey(b.ref)?1:0);
  return {namespaceId:ledger.namespaceId,revision:ledger.revision,entries};
}
function authenticate(ledger:EvidenceLedger,key:Buffer){
  if(!Buffer.isBuffer(key)||key.length!==32) refuse("Invalid ledger authentication key");
  return createHmac("sha256",key).update("futurespeak/restricted-evidence-ledger/v1\0")
    .update(JSON.stringify(canonical(ledger))).digest();
}
export function signEvidenceLedger(ledger:EvidenceLedger,key:Buffer):AuthenticatedLedger{
  const normalized=canonical(ledger);
  return {ledger:normalized,mac:authenticate(normalized,key).toString("hex")};
}
export function verifyEvidenceLedger(signed:AuthenticatedLedger,key:Buffer):EvidenceLedger{
  const ledger=canonical(signed.ledger);
  if(typeof signed.mac!=="string"||! /^[0-9a-f]{64}$/.test(signed.mac)||
      !timingSafeEqual(Buffer.from(signed.mac,"hex"),authenticate(ledger,key))) refuse("Evidence ledger authentication failed");
  return ledger;
}
function assertDistinct(...stores:RestrictedEvidenceStore[]){
  const ids=stores.map(s=>s.namespaceId);
  if(ids.some(id=>!UUID.test(id))||new Set(ids).size!==ids.length) refuse("Recovery requires distinct storage namespaces");
}
function ready(entry:LedgerEntry,now:number){return entry.state==="ready"&&entry.expiresAt>now;}
function verifyBytes(entry:LedgerEntry,data:Buffer){
  if(data.length!==entry.bytes||digest(data)!==entry.sha256) refuse("Evidence content does not match authenticated ledger");
}
async function copy(entry:LedgerEntry,source:RestrictedEvidenceStore,target:RestrictedEvidenceStore){
  const data=await source.read(entry.ref);
  try{
    verifyBytes(entry,data);
    const saved=await target.seal(entry.ref,data);
    if(saved.sha256!==entry.sha256||saved.bytes!==entry.bytes) refuse("Evidence write receipt mismatch");
    const returned=await target.read(entry.ref);
    try{verifyBytes(entry,returned);}finally{returned.fill(0);}
  }finally{data.fill(0);}
}
/** Backup is a dedicated independently keyed store, never plaintext export.
 * A failed capture leaves an incomplete namespace; quarantine it. */
export async function captureEvidence(signed:AuthenticatedLedger,key:Buffer,source:RestrictedEvidenceStore,backup:RestrictedEvidenceStore){
  assertDistinct(source,backup);
  const ledger=verifyEvidenceLedger(signed,key);
  if(ledger.namespaceId!==source.namespaceId) refuse("Source namespace mismatch");
  const now=Date.now();
  let copied=0,tombstones=0;
  for(const entry of ledger.entries){
    if(ready(entry,now)){await copy(entry,source,backup);copied++;}
    else{await backup.tombstoneAbsent(entry.ref);tombstones++;}
  }
  return {revision:ledger.revision,copied,tombstones};
}
/** The latest ledger must come from an independently retained trusted
 * checkpoint, NOT the backup bundle. A missing/older entry is not approval.
 * Run offline with writers frozen, no admission or worker activation.
 * On any failure the entire target is quarantined; never activate a partial
 * restoration. A retry uses a new empty destination namespace.
 */
export async function restoreEvidence(options:{
  snapshot:AuthenticatedLedger;current:AuthenticatedLedger;latestRevision:number;ledgerKey:Buffer;
  backup:RestrictedEvidenceStore;target:RestrictedEvidenceStore;
}){
  const {backup,target,ledgerKey}=options;
  assertDistinct(backup,target);
  const snapshot=verifyEvidenceLedger(options.snapshot,ledgerKey);
  const current=verifyEvidenceLedger(options.current,ledgerKey);
  if(snapshot.namespaceId!==current.namespaceId||[backup.namespaceId,target.namespaceId].includes(current.namespaceId)||
      !Number.isSafeInteger(options.latestRevision)||current.revision!==options.latestRevision||
      current.revision<snapshot.revision) refuse("Missing current authoritative evidence checkpoint");
  if(current.revision===snapshot.revision&&JSON.stringify(current)!==JSON.stringify(snapshot)) refuse("Conflicting ledger at the same revision");
  const now=Date.now(), before=new Map(snapshot.entries.map(e=>[refKey(e.ref),e])),
    after=new Map(current.entries.map(e=>[refKey(e.ref),e]));
  // Validate the entire relationship graph before touching the destination.
  for(const [id,old] of before){
    const latest=after.get(id);
    if(!latest) refuse("Current ledger omitted an earlier evidence reference");
    if(latest.expiresAt>old.expiresAt) refuse("Current ledger extended evidence retention");
    if((old.state==="deleted"||old.state==="expired")&&latest.state!=="deleted"&&latest.state!=="expired")
      refuse("Current ledger attempted to resurrect inactive evidence");
  }
  for(const [id,entry] of after){
    if(!ready(entry,now))continue;
    const old=before.get(id);
    if(!old||!ready(old,now)||old.sha256!==entry.sha256||old.bytes!==entry.bytes)
      refuse("Backup lacks current unexpired evidence");
  }
  let restored=0,tombstones=0;
  // Write tombstones first, including items deleted since the snapshot.
  for(const entry of current.entries){
    if(!ready(entry,now)){await target.tombstoneAbsent(entry.ref);tombstones++;}
  }
  for(const entry of current.entries){
    if(ready(entry,now)){
      // Do not resurrect an object that expires during a long recovery.
      if(entry.expiresAt<=Date.now()){await target.tombstoneAbsent(entry.ref);tombstones++;continue;}
      await copy(entry,backup,target);
      if(entry.expiresAt<=Date.now()){await target.remove(entry.ref);tombstones++;}else restored++;
    }
  }
  return {revision:current.revision,restored,tombstones,activationAllowed:false as const};
}
