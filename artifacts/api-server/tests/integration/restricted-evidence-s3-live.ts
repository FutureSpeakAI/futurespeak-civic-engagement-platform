/**
 * Explicit CI-only live service test. No configurable endpoint, bucket,
 * environment credentials, external network or destructive bucket cleanup.
 * The job supplies a freshly launched loopback-only SeaweedFS instance.
 */
import {test} from "node:test";
import assert from "node:assert/strict";
import {networkInterfaces} from "node:os";
import {readFile} from "node:fs/promises";
import {randomBytes,randomUUID,createHash} from "node:crypto";
import {CreateBucketCommand,HeadObjectCommand,PutBucketVersioningCommand,S3Client} from "@aws-sdk/client-s3";
import {S3RestrictedEvidenceStore} from "../../src/platform/restricted-evidence-s3";
import {captureEvidence,restoreEvidence,signEvidenceLedger} from "../../src/platform/restricted-evidence-recovery";
import type {EvidenceRef} from "../../src/platform/restricted-evidence-core";
const endpoint="http://127.0.0.1:8333";
const ref=():EvidenceRef=>({tenantId:randomUUID(),caseId:randomUUID(),evidenceId:randomUUID()});
const credentials={accessKeyId:process.env.FS_TEST_ACCESS||"",secretAccessKey:process.env.FS_TEST_SECRET||""};
const keyring=()=>({activeKeyId:"synthetic",keys:new Map([["synthetic",randomBytes(32)]])});
test("actual private S3 service conformance and encrypted recovery",{timeout:120000},async()=>{
  assert.equal(process.env.GITHUB_ACTIONS,"true");
  assert.ok(Object.values(networkInterfaces()).flat().every(a=>a?.internal));
  assert.equal((await readFile("/proc/self/net/route","utf8")).trim().split("\n").length,1);
  assert.match(credentials.accessKeyId,/^fixture-[a-f0-9]{24}$/);
  assert.match(credentials.secretAccessKey,/^[a-f0-9]{64}$/);
  const client=new S3Client({region:"us-east-1",endpoint,forcePathStyle:true,credentials,maxAttempts:1});
  try{
    const bucket="fixture-"+randomUUID(),namespace=randomUUID();
    await client.send(new CreateBucketCommand({Bucket:bucket}));
    const store=new S3RestrictedEvidenceStore(client,bucket,namespace,keyring());
    const id=ref(),bytes=Buffer.from("fictional service conformance");
    await store.seal(id,bytes);
    assert.deepEqual(await store.read(id),bytes);
    const key="restricted-evidence/v2/"+namespace+"/"+[id.tenantId,id.caseId,id.evidenceId].join("/")+".state";
    const unauth=await fetch(endpoint+"/"+bucket+"/"+key,{signal:AbortSignal.timeout(5000)});
    assert.ok([401,403].includes(unauth.status),"Anonymous evidence GET must fail");
    await unauth.body?.cancel();
    const original=await client.send(new HeadObjectCommand({Bucket:bucket,Key:key}));
    await assert.rejects(store.seal(id,bytes));
    await store.remove(id);await store.remove(id);
    await assert.rejects(store.read(id),/deleted/);
    await assert.rejects(store.seal(id,bytes));
    await assert.rejects(client.send(new HeadObjectCommand({Bucket:bucket,Key:key,IfMatch:original.ETag})));
    const race=ref();
    const writes=await Promise.allSettled(Array.from({length:12},(_,i)=>store.seal(race,Buffer.from(String(i)))));
    assert.equal(writes.filter(r=>r.status==="fulfilled").length,1);
    for(let i=0;i<10;i++){
      const r=ref(),results=await Promise.allSettled([store.seal(r,bytes),store.remove(r)]);
      assert.equal(results[1].status,"fulfilled");
      await assert.rejects(store.read(r),/deleted/);
      await assert.rejects(store.seal(r,bytes));
    }
    const large=ref(),max=Buffer.alloc(3*1024*1024,42);
    await store.seal(large,max);assert.deepEqual(await store.read(large),max);
    const keep=ref(),drop=ref();
    await store.seal(keep,bytes);await store.seal(drop,bytes);
    const entry=(ref:EvidenceRef)=>({ref,state:"ready" as const,expiresAt:Date.now()+3600000,sha256:createHash("sha256").update(bytes).digest("hex"),bytes:bytes.length});
    const a=entry(keep),b=entry(drop),ledgerKey=randomBytes(32);
    const backup=new S3RestrictedEvidenceStore(client,bucket,randomUUID(),keyring());
    const target=new S3RestrictedEvidenceStore(client,bucket,randomUUID(),keyring());
    const snapshot=signEvidenceLedger({namespaceId:namespace,revision:1,entries:[a,b]},ledgerKey);
    await captureEvidence(snapshot,ledgerKey,store,backup);
    await store.remove(drop);
    const current=signEvidenceLedger({namespaceId:namespace,revision:2,entries:[a,{ref:drop,state:"deleted",expiresAt:b.expiresAt}]},ledgerKey);
    assert.deepEqual(await restoreEvidence({snapshot,current,latestRevision:2,ledgerKey,backup,target}),{revision:2,restored:1,tombstones:1,activationAllowed:false});
    assert.deepEqual(await target.read(keep),bytes);
    await assert.rejects(target.read(drop),/deleted/);
    const versioned="fixture-"+randomUUID();
    await client.send(new CreateBucketCommand({Bucket:versioned}));
    await client.send(new PutBucketVersioningCommand({Bucket:versioned,VersioningConfiguration:{Status:"Enabled"}}));
    const unsafe=new S3RestrictedEvidenceStore(client,versioned,randomUUID(),keyring());
    await assert.rejects(unsafe.seal(ref(),bytes),/unavailable/);
    console.log("Actual S3: private reads, 12 concurrent seals, 10 seal/delete races, 3 MiB, current-ledger recovery, versioning rejection verified");
  }finally{client.destroy();}
});
