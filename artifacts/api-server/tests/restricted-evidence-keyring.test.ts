import {test} from "node:test";
import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import {chmod,lstat,mkdir,mkdtemp,rm,symlink,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {readProtectedKeyring,newEvidenceKeyring,writeNewEvidenceKeyring,parseEvidenceKeyring} from "../src/platform/restricted-evidence-keyring";
import {createMaintenanceStore,parseMaintenanceConfiguration} from "../src/platform/restricted-evidence-configuration";
import {LocalRestrictedEvidenceStore} from "../src/platform/restricted-evidence-local";
async function fixture(fn:(dir:string,root:string,secret:string)=>Promise<void>){
  const dir=await mkdtemp(join(tmpdir(),"fs-keyring-")),root=join(dir,"objects"),secret=join(dir,"secrets");
  try{await mkdir(root,{mode:0o700});await mkdir(secret,{mode:0o700});await fn(dir,root,secret);}
  finally{await rm(dir,{recursive:true,force:true});}
}
const ref=()=>({tenantId:randomUUID(),caseId:randomUUID(),evidenceId:randomUUID()});
test("keyring provisioning is exclusive, protected and historical keys survive rotation",async()=>fixture(async(_dir,root,secret)=>{
  const a=join(secret,"first.json"),b=join(secret,"next.json"),initial=newEvidenceKeyring("old"),ns=randomUUID();
  await writeNewEvidenceKeyring(a,initial);
  assert.equal((await lstat(a)).mode&0o777,0o600);
  await assert.rejects(writeNewEvidenceKeyring(a,newEvidenceKeyring("different")),{code:"EEXIST"});
  const old=await readProtectedKeyring(a),first=new LocalRestrictedEvidenceStore(root,ns,old),id=ref();
  await first.seal(id,Buffer.from("synthetic"));
  const rotated=newEvidenceKeyring("next",old);await writeNewEvidenceKeyring(b,rotated);
  const second=new LocalRestrictedEvidenceStore(root,ns,await readProtectedKeyring(b));
  assert.deepEqual(await second.read(id),Buffer.from("synthetic"));
  const next=ref();assert.equal((await second.seal(next,Buffer.from("next"))).keyId,"next");
  await assert.rejects(first.read(next));
  assert.equal((await readProtectedKeyring(a)).activeKeyId,"old");
  assert.throws(()=>newEvidenceKeyring("old",old));
}));
test("keyring loading rejects symlinks, exposed permissions, malformed and repeated keys",async()=>fixture(async(_dir,_root,secret)=>{
  const path=join(secret,"key.json");
  await writeNewEvidenceKeyring(path,newEvidenceKeyring("old"));
  await chmod(path,0o644);await assert.rejects(readProtectedKeyring(path));
  await chmod(path,0o600);const alias=join(secret,"alias.json");await symlink(path,alias);await assert.rejects(readProtectedKeyring(alias));
  const key=randomBytes(32).toString("hex");
  for(const invalid of [{activeKeyId:"missing",keys:{old:key}},{activeKeyId:"old",keys:{old:key,other:key}},{activeKeyId:"old",keys:{old:"bad"}},{activeKeyId:"old",keys:{old:key},extra:true}]){
    assert.throws(()=>parseEvidenceKeyring(Buffer.from(JSON.stringify(invalid))));
  }
  await writeFile(path,Buffer.alloc(17000),{mode:0o600});await assert.rejects(readProtectedKeyring(path));
}));
test("maintenance storage cannot read or seal and rejects overlapping roots or absent target pin",async()=>fixture(async(dir,root,secret)=>{
  const keyring=join(secret,"key.json"),keys=newEvidenceKeyring("old"),namespace=randomUUID(),id=ref();
  await writeNewEvidenceKeyring(keyring,keys);
  const env={RESTRICTED_EVIDENCE_MODE:"maintenance-only",RESTRICTED_EVIDENCE_BACKEND:"local",RESTRICTED_EVIDENCE_NAMESPACE:namespace,
    RESTRICTED_EVIDENCE_ROOT:root,RESTRICTED_EVIDENCE_KEYRING_FILE:keyring,EXPECTED_DATABASE_FINGERPRINT:"a".repeat(32)};
  const store=new LocalRestrictedEvidenceStore(root,namespace,keys);
  await store.seal(id,Buffer.from("synthetic"));
  await assert.rejects(createMaintenanceStore(env,[dir]));
  assert.throws(()=>parseMaintenanceConfiguration({...env,EXPECTED_DATABASE_FINGERPRINT:""}));
  assert.throws(()=>parseMaintenanceConfiguration({...env,RESTRICTED_EVIDENCE_MODE:"enabled"}));
  assert.throws(()=>parseMaintenanceConfiguration({...env,RESTRICTED_EVIDENCE_ROOT:secret}));
  const maintenance=await createMaintenanceStore(env,[join(dir,"unrelated")]);
  assert.equal(maintenance.namespaceId,namespace);assert.equal(Object.hasOwn(maintenance,"seal"),false);assert.equal(Object.hasOwn(maintenance,"read"),false);
  await maintenance.remove(id);await assert.rejects(store.read(id),/deleted/);
  await assert.rejects(store.seal(id,Buffer.from("retry")),{code:"EEXIST"});
}));
test("S3 maintenance requires separate bucket/credentials and trusted HTTPS endpoint",()=>{
  const env={RESTRICTED_EVIDENCE_MODE:"maintenance-only",RESTRICTED_EVIDENCE_BACKEND:"s3",RESTRICTED_EVIDENCE_NAMESPACE:randomUUID(),
    EXPECTED_DATABASE_FINGERPRINT:"a".repeat(32),RESTRICTED_EVIDENCE_KEYRING_FILE:"/example-private/keys.json",
    RESTRICTED_EVIDENCE_S3_BUCKET:"fixture-dedicated",RESTRICTED_EVIDENCE_S3_REGION:"us-east-1",
    RESTRICTED_EVIDENCE_S3_ACCESS:"synthetic-access",RESTRICTED_EVIDENCE_S3_SECRET:"synthetic-secret",
    RESTRICTED_EVIDENCE_S3_ENDPOINT:"https://storage.example.invalid"};
  assert.equal(parseMaintenanceConfiguration(env).backend,"s3");
  for(const v of [{S3_BUCKET:"fixture-dedicated"},{AWS_ACCESS_KEY_ID:"synthetic-access"},{RESTRICTED_EVIDENCE_S3_SECRET:""},
    {RESTRICTED_EVIDENCE_S3_ENDPOINT:"http://storage.example.invalid"},{RESTRICTED_EVIDENCE_S3_ENDPOINT:"https://storage.example.invalid/path"},
    {RESTRICTED_EVIDENCE_S3_ENDPOINT:"https://user:pass@storage.example.invalid"}])assert.throws(()=>parseMaintenanceConfiguration({...env,...v}));
});
