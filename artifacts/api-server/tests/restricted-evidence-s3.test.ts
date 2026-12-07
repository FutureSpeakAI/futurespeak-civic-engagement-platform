import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash, randomBytes, randomUUID} from "node:crypto";
import {Readable} from "node:stream";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {GetBucketVersioningCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, type S3Client} from "@aws-sdk/client-s3";
import {deletedRecord, MAX_RECORD, type EvidenceRef} from "../src/platform/restricted-evidence-core";
import {LocalRestrictedEvidenceStore} from "../src/platform/restricted-evidence-local";
import {S3RestrictedEvidenceStore} from "../src/platform/restricted-evidence-s3";

// Implements a strongly consistent conditional-write contract in memory.
// These tests exercise actual SDK command construction, not a real S3 provider.
const bucket="synthetic-evidence-fixture";
const ref=()=>({tenantId:randomUUID(),caseId:randomUUID(),evidenceId:randomUUID()});
const objectKey=(ns:string,id:EvidenceRef)=>`restricted-evidence/v2/${ns}/${id.tenantId}/${id.caseId}/${id.evidenceId}.state`;
const etag=(bytes:Buffer)=>'"'+createHash("sha256").update(bytes).digest("hex")+'"';
class FakeS3 {
  objects=new Map<string,Buffer>();
  versionStatus: "Enabled"|"Suspended"|undefined;
  outage=false;
  loseNextWriteResponse=false;
  overrideLength: number|undefined;
  overrideBody: Buffer|undefined;
  replaceBeforeHead=false;
  calls:string[]=[];
  asClient() { return this as unknown as S3Client; }
  async send(command: unknown, options?:{abortSignal?:AbortSignal}) {
    assert.ok(options?.abortSignal);
    assert.equal(options.abortSignal.aborted,false);
    this.calls.push((command as object).constructor.name);
    if(this.outage) throw Error("synthetic provider outage");
    if(command instanceof GetBucketVersioningCommand) {
      assert.equal(command.input.Bucket,bucket);
      return {Status:this.versionStatus};
    }
    if(command instanceof PutObjectCommand) {
      const v=command.input;
      assert.equal(v.Bucket,bucket); assert.equal(v.ContentType,"application/octet-stream");
      assert.equal(v.CacheControl,"no-store"); assert.equal(v.ACL,undefined);
      assert.ok(Buffer.isBuffer(v.Body)); assert.equal(v.ContentLength,v.Body.length);
      const key=v.Key!, data=Buffer.from(v.Body);
      if(v.IfNoneMatch==="*" && this.objects.has(key)) throw Error("precondition failed");
      if(v.IfNoneMatch!=="*") assert.deepEqual(data,deletedRecord());
      this.objects.set(key,data);
      if(this.loseNextWriteResponse){this.loseNextWriteResponse=false;throw Error("write outcome uncertain");}
      return {ETag:etag(data)};
    }
    if(command instanceof GetObjectCommand) {
      assert.equal(command.input.Bucket,bucket);
      const data=this.objects.get(command.input.Key!); if(!data) throw Error("missing object");
      return {Body:Readable.from([this.overrideBody??Buffer.from(data)]),ETag:etag(data),ContentLength:this.overrideLength??data.length};
    }
    if(command instanceof HeadObjectCommand) {
      assert.equal(command.input.Bucket,bucket); assert.ok(command.input.IfMatch);
      const key=command.input.Key!;
      if(this.replaceBeforeHead){this.replaceBeforeHead=false;this.objects.set(key,deletedRecord());}
      const data=this.objects.get(key); if(!data||etag(data)!==command.input.IfMatch) throw Error("precondition failed");
      return {ETag:etag(data),ContentLength:data.length};
    }
    throw Error("Unexpected S3 operation");
  }
}
function fixture(){
  const fake=new FakeS3(), namespace=randomUUID(), key=randomBytes(32);
  const keyring={activeKeyId:"old",keys:new Map([["old",key]])};
  return {fake,namespace,key,keyring,store:new S3RestrictedEvidenceStore(fake.asClient(),bucket,namespace,keyring)};
}

test("S3 conditional sealing, encrypted read and permanent deletion",async()=>{
  const {fake,namespace,store}=fixture(), id=ref(), bytes=Buffer.from("fictional specimen");
  const sealed=await store.seal(id,bytes), raw=fake.objects.get(objectKey(namespace,id))!;
  assert.equal(sealed.bytes,bytes.length); assert.equal(raw.includes(bytes),false);
  assert.deepEqual(await store.read(id),bytes);
  await assert.rejects(store.seal(id,Buffer.from("retry")),/precondition/);
  await store.remove(id); await store.remove(id);
  assert.deepEqual(fake.objects.get(objectKey(namespace,id)),deletedRecord());
  await assert.rejects(store.read(id),/deleted/);
  await assert.rejects(store.seal(id,bytes),/precondition/);
  assert.ok(!fake.calls.includes("DeleteObjectCommand"));
});

test("S3 concurrent writes and tombstones obey the conditional-write contract",async()=>{
  const {store}=fixture(), id=ref();
  const attempts=await Promise.allSettled(Array.from({length:12},(_,i)=>store.seal(id,Buffer.from(String(i)))));
  assert.equal(attempts.filter(x=>x.status==="fulfilled").length,1);
  for(let i=0;i<20;i++) {
    const r=ref(); const outcomes=await Promise.allSettled([store.seal(r,Buffer.from("synthetic")),store.remove(r)]);
    assert.equal(outcomes[1].status,"fulfilled"); await assert.rejects(store.read(r),/deleted/);
    await assert.rejects(store.seal(r,Buffer.from("retry")),/precondition/);
  }
});

test("S3 ETag state check denies plaintext after concurrent deletion",async()=>{
  const {fake,store}=fixture(), id=ref(); await store.seal(id,Buffer.from("synthetic"));
  fake.replaceBeforeHead=true; await assert.rejects(store.read(id),/precondition/);
  await assert.rejects(store.read(id),/deleted/);
});

test("S3 rejects substituted ciphertext, tampering and wrong or missing keys",async()=>{
  const {fake,namespace,key,store}=fixture(), id=ref(), data=Buffer.from("synthetic");
  await store.seal(id,data); const raw=fake.objects.get(objectKey(namespace,id))!;
  for(const target of [{...id,tenantId:randomUUID()},{...id,caseId:randomUUID()},{...id,evidenceId:randomUUID()}]){
    fake.objects.set(objectKey(namespace,target),raw); await assert.rejects(store.read(target));
  }
  const otherNamespace=randomUUID(); fake.objects.set(objectKey(otherNamespace,id),raw);
  const other=new S3RestrictedEvidenceStore(fake.asClient(),bucket,otherNamespace,{activeKeyId:"old",keys:new Map([["old",key]])});
  await assert.rejects(other.read(id));
  const wrong=new S3RestrictedEvidenceStore(fake.asClient(),bucket,namespace,{activeKeyId:"old",keys:new Map([["old",randomBytes(32)]])});
  await assert.rejects(wrong.read(id));
  const record=JSON.parse(raw.toString("utf8")); record.payload.tag=Buffer.alloc(16).toString("base64");
  fake.objects.set(objectKey(namespace,id),Buffer.from(JSON.stringify(record))); await assert.rejects(store.read(id));
});

test("S3 provider outage and uncertain commit never fall back or overwrite",async()=>{
  const {fake,store}=fixture(), id=ref(), bytes=Buffer.from("synthetic");
  fake.outage=true; await assert.rejects(store.seal(id,bytes),/outage/);
  await assert.rejects(store.read(id),/outage/); await assert.rejects(store.remove(id),/outage/);
  fake.outage=false; fake.loseNextWriteResponse=true;
  await assert.rejects(store.seal(id,bytes),/uncertain/);
  assert.deepEqual(await store.read(id),bytes);
  await assert.rejects(store.seal(id,Buffer.from("different")),/precondition/);
});

test("S3 refuses enabled and suspended versioning, even on deletion",async()=>{
  const {fake,store}=fixture(), id=ref(); await store.seal(id,Buffer.from("synthetic"));
  for(const status of ["Enabled","Suspended"] as const){
    fake.versionStatus=status; const count=fake.calls.length;
    await assert.rejects(store.read(id)); await assert.rejects(store.seal(ref(),Buffer.from("x"))); await assert.rejects(store.remove(id));
    assert.deepEqual(fake.calls.slice(count),Array(3).fill("GetBucketVersioningCommand"));
  }
});

test("S3 bounds malformed streams and refuses untrusted refs before I/O",async()=>{
  const {fake,store}=fixture(), id=ref(); await store.seal(id,Buffer.from("synthetic"));
  fake.overrideLength=MAX_RECORD+1; await assert.rejects(store.read(id));
  fake.overrideLength=1; await assert.rejects(store.read(id));
  fake.overrideLength=undefined; fake.overrideBody=Buffer.from("x"); await assert.rejects(store.read(id));
  const count=fake.calls.length;
  await assert.rejects(store.seal({...id,tenantId:"../escape"},Buffer.from("x")),/Invalid evidence reference/);
  await assert.rejects(store.seal(id,Buffer.alloc(3*1024*1024+1)),/Invalid evidence size/);
  assert.equal(fake.calls.length,count);
});

test("local and S3 share one envelope format without treating ciphertext as portable authorization",async()=>{
  const {fake,namespace,keyring,store}=fixture(), id=ref(), data=Buffer.from("synthetic");
  const parent=await mkdtemp(join(tmpdir(),"fs-envelope-parity-")), root=join(parent,"local");
  try {
    await mkdir(root,{mode:0o700});
    const local=new LocalRestrictedEvidenceStore(root,namespace,keyring);
    await local.seal(id,data); const localPath=join(root,id.tenantId,id.caseId,id.evidenceId+".state");
    fake.objects.set(objectKey(namespace,id),await readFile(localPath));
    assert.deepEqual(await store.read(id),data);
    const next=ref(); await store.seal(next,data);
    await mkdir(join(root,next.tenantId,next.caseId),{recursive:true,mode:0o700});
    await writeFile(join(root,next.tenantId,next.caseId,next.evidenceId+".state"),fake.objects.get(objectKey(namespace,next))!,{mode:0o600});
    assert.deepEqual(await local.read(next),data);
  } finally {await rm(parent,{recursive:true,force:true});}
});
