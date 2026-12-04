import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {
  EVIDENCE_BACKUP_ENCODING, ENCRYPTED_BACKUP_FORMAT, parseEvidenceRecoveryManifest,
  verifyEvidenceBackupBytes, verifyEvidenceRecoveryReferences, evidenceRecoveryDisposition,
  type EvidenceRecoveryRow,
} from "../src/platform/restricted-evidence/recovery";
import {MAX_ENVELOPE_BYTES, MAX_EVIDENCE_BYTES} from "../src/platform/restricted-evidence/contracts";

// Pure recovery policy/manifest tests. No database, provider, installed service,
// private record, or crypto claim: vault tests establish envelope authenticity.
const sourceId="6db00ac3-f09b-4a6b-8b67-470680d2ee9b";
const applicationId="b2a7da14-cd37-4c64-bf86-2858b9b48854";
const subjectId="synthetic-applicant";
const objectKey=`eligibility/${sourceId}/sealed`;
const ciphertext=Buffer.from("bounded synthetic ciphertext stand-in for manifest validation only");
const digest=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
function fixture(){
  const context={sourceId,applicationId,subjectId,contentType:"image/png",expectedSize:27,expiresAt:"2099-04-30T00:00:00.000Z"};
  return {format:ENCRYPTED_BACKUP_FORMAT,eligibilityEncoding:EVIDENCE_BACKUP_ENCODING,
    createdAt:"2099-04-01T00:00:00.000Z",eligibilityNamespaceFingerprint:"a".repeat(64),
    eligibilitySources:[{id:sourceId,object_key:objectKey,content_type:context.contentType,expires_at:context.expiresAt,
      context,file:`${sourceId}.bin`,sha256:digest(ciphertext),bytes:ciphertext.length}]};
}
function row(changes:Partial<EvidenceRecoveryRow>={}):EvidenceRecoveryRow{
  return {id:sourceId,application_id:applicationId,user_id:subjectId,object_key:objectKey,
    content_type:"image/png",size:27,expires_at:"2099-04-30T00:00:00.000Z",state:"ready",...changes};
}

test("encrypted inventory retains the source identity and authenticated context",()=>{
  const manifest=fixture(),plan=parseEvidenceRecoveryManifest(manifest);
  assert.equal(plan.items[0].object_key,objectKey);
  assert.deepEqual(plan.items[0].context,manifest.eligibilitySources[0].context);
  assert.equal(plan.sourceNamespace,"a".repeat(64));
  verifyEvidenceBackupBytes(plan.items[0],ciphertext);
  verifyEvidenceRecoveryReferences(plan,[row()]);
});

test("legacy core-only bundles remain eligible for core recovery",()=>{
  const plan=parseEvidenceRecoveryManifest({format:"futurespeak-private-backup-1",createdAt:"2099-04-01T00:00:00.000Z",eligibilitySources:[]});
  assert.equal(plan.items.length,0);
  assert.equal(plan.sourceNamespace,null);
  assert.equal(evidenceRecoveryDisposition(plan,[]).status,"verified");
});

test("legacy plaintext evidence is refused even if a bundle claims new encryption",()=>{
  const manifest={...fixture(),format:"futurespeak-private-backup-1"};
  assert.throws(()=>parseEvidenceRecoveryManifest(manifest),/audited offline migration/);
});

test("missing or unknown evidence encoding cannot be labeled encrypted",()=>{
  const manifest:any=fixture();
  delete manifest.eligibilityEncoding;
  assert.throws(()=>parseEvidenceRecoveryManifest(manifest),/encryption format/);
  manifest.eligibilityEncoding="plaintext";
  assert.throws(()=>parseEvidenceRecoveryManifest(manifest),/encryption format/);
});

test("duplicate source identities cannot overwrite restored references",()=>{
  const manifest=fixture();
  manifest.eligibilitySources.push(structuredClone(manifest.eligibilitySources[0]));
  assert.throws(()=>parseEvidenceRecoveryManifest(manifest),/Duplicate/);
});

test("path traversal, incoming keys, and source substitutions are refused",()=>{
  for(const replacement of ["../../secret.bin","incoming.bin",`${applicationId}.bin`]){
    const manifest=fixture();manifest.eligibilitySources[0].file=replacement;
    assert.throws(()=>parseEvidenceRecoveryManifest(manifest),/identities/);
  }
  const manifest=fixture();manifest.eligibilitySources[0].object_key=objectKey.replace("sealed","incoming");
  assert.throws(()=>parseEvidenceRecoveryManifest(manifest),/identities/);
});

test("valid evidence requires an explicit source namespace, including metadata-only snapshots",()=>{
  const manifest:any=fixture();delete manifest.eligibilityNamespaceFingerprint;
  assert.throws(()=>parseEvidenceRecoveryManifest(manifest),/namespace/);
  const metadataOnly={...fixture(),eligibilitySources:[]};
  assert.equal(parseEvidenceRecoveryManifest(metadataOnly).sourceNamespace,"a".repeat(64));
  metadataOnly.eligibilityNamespaceFingerprint="source-private-bucket";
  assert.throws(()=>parseEvidenceRecoveryManifest(metadataOnly),/namespace/);
});

test("declared plaintext and ciphertext sizes have separate strict bounds",()=>{
  const largePlaintext=fixture();largePlaintext.eligibilitySources[0].context.expectedSize=MAX_EVIDENCE_BYTES+1;
  assert.throws(()=>parseEvidenceRecoveryManifest(largePlaintext),/declared size/);
  const largeEnvelope=fixture();largeEnvelope.eligibilitySources[0].bytes=MAX_ENVELOPE_BYTES+1;
  assert.throws(()=>parseEvidenceRecoveryManifest(largeEnvelope),/size limit/);
  const envelopeOverhead=fixture();envelopeOverhead.eligibilitySources[0].bytes=MAX_EVIDENCE_BYTES+128;
  assert.equal(parseEvidenceRecoveryManifest(envelopeOverhead).items[0].bytes,MAX_EVIDENCE_BYTES+128);
});

test("unknown context fields and divergent expiry metadata fail closed",()=>{
  const extra:any=fixture();extra.eligibilitySources[0].context.reviewer="untrusted";
  assert.throws(()=>parseEvidenceRecoveryManifest(extra),/unexpected authorization/);
  const expiry=fixture();expiry.eligibilitySources[0].expires_at="2099-05-01T00:00:00.000Z";
  assert.throws(()=>parseEvidenceRecoveryManifest(expiry),/authenticated context/);
  const invalidDate=fixture();invalidDate.createdAt="not-a-date";
  assert.throws(()=>parseEvidenceRecoveryManifest(invalidDate),/capture time/);
});

test("altered, empty and truncated ciphertext fails checksum verification",()=>{
  const item=parseEvidenceRecoveryManifest(fixture()).items[0];
  const altered=Buffer.from(ciphertext);altered[0]^=1;
  for(const bytes of [altered,Buffer.alloc(0),ciphertext.subarray(1)]){
    assert.throws(()=>verifyEvidenceBackupBytes(item,bytes),/checksum/);
  }
});

test("database case, subject, type, size and expiry must match envelope metadata",()=>{
  const plan=parseEvidenceRecoveryManifest(fixture());
  for(const changes of [{application_id:sourceId},{user_id:"another-synthetic-applicant"},{content_type:"image/jpeg"},{size:28},{expires_at:"2099-05-01T00:00:00.000Z"}]){
    assert.throws(()=>verifyEvidenceRecoveryReferences(plan,[row(changes)]),/authorization metadata/);
  }
});

test("deleted, pending, missing or duplicate database references cannot restore ready evidence",()=>{
  const plan=parseEvidenceRecoveryManifest(fixture());
  for(const rows of [[],[row({state:"deleted"})],[row({state:"pending"})],[row({object_key:null})],[row(),row()]]){
    assert.throws(()=>verifyEvidenceRecoveryReferences(plan,rows));
  }
});

test("incomplete snapshot fails even when the missing object has expired since backup",()=>{
  const plan=parseEvidenceRecoveryManifest({...fixture(),eligibilitySources:[]});
  // Capture-time completeness is independent of the machine's present clock.
  assert.throws(()=>verifyEvidenceRecoveryReferences(plan,[row()]),/lacks sealed private evidence/);
  verifyEvidenceRecoveryReferences(plan,[row({expires_at:"2099-03-01T00:00:00.000Z"})]);
});

test("old backup readiness never authorizes active evidence recovery",()=>{
  const plan=parseEvidenceRecoveryManifest(fixture());
  const outcome=evidenceRecoveryDisposition(plan,[row()]);
  assert.equal(outcome.status,"needs_review");
  assert.equal(outcome.coreVerified,true);
  assert.equal(outcome.evidenceRecovery,"quarantined");
  assert.equal(outcome.activeEvidenceRestored,0);
  assert.equal(outcome.encryptedBackupObjectsRetained,1);
  assert.equal(outcome.deletionLedgerReconciled,false);
  assert.equal(outcome.requiresFreshEvidenceReview,true);
});

test("unfinished and expired evidence also remain quarantined without a ledger",()=>{
  const plan=parseEvidenceRecoveryManifest({...fixture(),eligibilitySources:[]});
  for(const candidate of [row({state:"pending"}),row({expires_at:"2099-03-01T00:00:00.000Z"})]){
    assert.equal(evidenceRecoveryDisposition(plan,[candidate]).evidenceRecovery,"quarantined");
    assert.equal(evidenceRecoveryDisposition(plan,[candidate]).activeEvidenceRestored,0);
  }
  assert.equal(evidenceRecoveryDisposition(plan,[row({state:"deleted"})]).evidenceRecovery,"not-applicable");
});
