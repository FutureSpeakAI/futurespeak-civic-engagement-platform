/**
 * Hosted CI fixture only: no arbitrary endpoint or existing-installation input.
 * Uses normal application registration/authentication APIs and synthetic data.
 * The test runner creates the process/DB namespace before invoking this file.
 */
import assert from "node:assert/strict";
import {randomBytes,randomUUID,createHmac,createHash} from "node:crypto";
import {networkInterfaces} from "node:os";
import {readFile,writeFile,lstat} from "node:fs/promises";
import {join} from "node:path";
import sharp from "sharp";
import pg from "pg";
import {checkpointPortableLedger} from "../../src/platform/restricted-evidence-ledger.ts";
import {verifyEvidenceLedger} from "../../src/platform/restricted-evidence-recovery.ts";
import {captureBoundBackupFile,restoreBoundBackupFile} from "../../src/platform/restricted-evidence-stream-backup.ts";
import {reconcileRestoredEvidenceDatabase} from "../../src/platform/restricted-evidence-database-recovery.ts";
import {symmetricEncrypt} from "better-auth/crypto";
import {LocalRestrictedEvidenceStore} from "../../src/platform/restricted-evidence-local.ts";
import {S3RestrictedEvidenceStore} from "../../src/platform/restricted-evidence-s3.ts";
import {readProtectedKeyring} from "../../src/platform/restricted-evidence-keyring.ts";
import {S3Client} from "@aws-sdk/client-s3";
import {mkdir} from "node:fs/promises";
import {dumpDatabase,restoreDatabase} from "./isolated-pg-streams.mjs";
import {ownsListener} from "../../../../scripts/check-selfhost.mjs";
assert.equal(process.env.GITHUB_ACTIONS,"true");
assert.ok(process.getuid()!==0);
assert.ok(Object.values(networkInterfaces()).flat().every(a=>a?.internal));
assert.equal((await readFile("/proc/self/net/route","utf8")).trim().split("\n").length,1);
const dir=process.env.FIXTURE;
assert.ok(dir&&/\/fs-elig-[A-Za-z0-9]+$/.test(dir));
const ds=await lstat(dir);assert.ok(ds.isDirectory()&&ds.uid===process.getuid()&&(ds.mode&0o777)===0o700);
const port=3000,origin="http://127.0.0.1:3000",pid=Number(process.env.FS_WEB_PID);
assert.equal(process.env.DATABASE_URL,"postgresql://fixture@localhost:55432/eligibility?host="+dir+"/socket");
assert.equal(process.env.ELIGIBILITY_SYNTHETIC_FIXTURE,"disposable-unix");
assert.equal(process.env.NODE_ENV,"test");
assert.ok(["local","s3"].includes(process.env.RESTRICTED_EVIDENCE_BACKEND));
const hash=data=>createHash("sha256").update(data).digest("hex");
class Browser {
  jar=new Map();
  constructor(cookies=[]){this.jar=new Map(cookies);}
  async request(path,{method="GET",body,raw,type="application/json",status=200,label=path}={}){
    assert.ok(path.startsWith("/")&&!path.startsWith("//"));
    await ownsListener(pid,port);
    const headers={origin};
    if(this.jar.size)headers.cookie=[...this.jar].map(([k,v])=>k+"="+v).join("; ");
    if(body!==undefined||raw!==undefined)headers["content-type"]=type;
    const send=()=>fetch(origin+path,{method,headers,body:raw??(body===undefined?undefined:JSON.stringify(body)),redirect:"error",signal:AbortSignal.timeout(10000)});
    let response=await send();
    // Fixture identities share one loopback IP. Honor the real limiter's
    // bounded cooldown once; never reset, bypass or relax server-side limits.
    if(response.status===429&&!(Array.isArray(status)?status:[status]).includes(429)){
      const seconds=Number(response.headers.get("retry-after")||"60");
      assert.ok(Number.isFinite(seconds)&&seconds>=0&&seconds<=120,"unexpected fixture cooldown");
      await response.body?.cancel();
      console.log("Synthetic request rate limit observed; honoring cooldown.");
      await new Promise(r=>setTimeout(r,Math.max(seconds+1,12)*1000));
      await ownsListener(pid,port);
      response=await send();
    }
    for(const line of response.headers.getSetCookie()){
      const first=line.split(";")[0],at=first.indexOf("=");
      if(at<1)continue;
      const k=first.slice(0,at),v=first.slice(at+1);
      if(!v||/max-age=0(?:;|$)/i.test(line))this.jar.delete(k);else this.jar.set(k,v);
    }
    const expected=Array.isArray(status)?status:[status];
    assert.ok(expected.includes(response.status),label+" returned "+response.status+", expected "+expected.join("/"));
    const bytes=Buffer.from(await response.arrayBuffer());
    if(response.headers.get("content-type")?.includes("application/json"))return JSON.parse(bytes.toString());
    return bytes;
  }
  action(action,value={},id,status=200){return this.request("/api/action",{method:"POST",body:{action,value,...(id?{id}:{})},status,label:action});}
  session(){return this.request("/api/session");}
}
function newIdentity(name){return {name,email:randomUUID()+"@example.invalid",password:"Synthetic-"+randomBytes(24).toString("hex")};}
function totp(uri){
  const key=new URL(uri).searchParams.get("secret");assert.ok(key);
  const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";let bits=0,acc=0,bytes=[];
  for(const c of key.toUpperCase().replace(/=+$/,"")){
    const v=alphabet.indexOf(c);assert.ok(v>=0);acc=(acc<<5)|v;bits+=5;
    if(bits>=8){bits-=8;bytes.push((acc>>bits)&255);}
  }
  const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const d=createHmac("sha1",Buffer.from(bytes)).update(counter).digest(),off=d[d.length-1]&15;
  return String((d.readUInt32BE(off)&0x7fffffff)%1000000).padStart(6,"0");
}
async function verifyMfa(browser,uri){
  if(Date.now()%30000>28000)await new Promise(r=>setTimeout(r,3000));
  await browser.request("/api/auth/two-factor/verify-totp",{method:"POST",body:{code:totp(uri)},label:"synthetic TOTP"});
  const s=await browser.session();assert.ok(s.authenticated&&s.twoFactorEnabled&&s.mfaVerified,"MFA session proof missing");
  return s;
}
async function register(browser,identity){
  await browser.request("/api/auth/sign-up/email",{method:"POST",body:identity,status:202,label:"registration"});
  await browser.request("/api/auth/sign-in/email",{method:"POST",body:{email:identity.email,password:identity.password},label:"sign-in"});
  const s=await browser.session();assert.ok(s.authenticated);assert.deepEqual(s.roles,["member"]);assert.ok(!s.mfaVerified);
  return s;
}

const db=new pg.Client({connectionString:process.env.DATABASE_URL});
await db.connect();
try{
  const {rows:[target]}=await db.query("SELECT current_database() AS name, inet_server_addr() IS NULL AS local");
  assert.equal(target.name,"eligibility");assert.equal(target.local,true);
  // Email delivery stays disabled. Mark only newly registered fictional
  // identities verified in this disposable DB; never elevate roles via SQL.
  async function verifiedIdentity(browser,name){
    const identity=newIdentity(name),s=await register(browser,identity);
    const result=await db.query('UPDATE "user" SET "emailVerified"=true WHERE id=$1 AND email=$2 AND email LIKE $3',[s.id,identity.email,"%@example.invalid"]);
    assert.equal(result.rowCount,1);return {identity,id:s.id};
  }
  const guest=new Browser(),ob=new Browser(),rb=new Browser(),ab=new Browser(),other=new Browser();
  assert.equal((await guest.request("/api/site")).prelaunch.closed,true);
  const policy=await guest.action("prelaunch-eligibility-policy");
  assert.equal(policy.data.retention.intakeAvailable,true);
  assert.equal(policy.data.policy.rules.residencyRequired,true);
  const owner=await verifiedIdentity(ob,"Synthetic owner");
  const oe=await ob.request("/api/auth/two-factor/enable",{method:"POST",body:{password:owner.identity.password}});
  await verifyMfa(ob,oe.totpURI);await ob.action("setup",{secret:process.env.OWNER_SETUP_SECRET});
  const reviewer=await verifiedIdentity(rb,"Synthetic reviewer");
  const re=await rb.request("/api/auth/two-factor/enable",{method:"POST",body:{password:reviewer.identity.password}});
  await verifyMfa(rb,re.totpURI);await ob.action("role",{role:"administrator"},reviewer.id);
  assert.ok((await rb.session()).roles.includes("administrator"));
  const applicant=await verifiedIdentity(ab,"Synthetic applicant");await verifiedIdentity(other,"Synthetic unrelated member");
  const action=(b,name,v={},id,status=200)=>b.action("prelaunch-eligibility-"+name,v,id,status);
  const assign=(id,reviewerId,assigned=true)=>action(ob,"assign",{reviewerId,assigned},id);
  const image=await sharp({create:{width:8,height:8,channels:3,background:"#234567"}}).png().toBuffer();
  const evidencePath=id=>"/api/eligibility/evidence/"+id;
  const begin=async()=>{
    const {data:{id}}=await action(ab,"start",{policyVersion:policy.data.policy.version,consent:true,ownRecords:true,redacted:true});
    await action(ab,"submit",{},id,409);
    const {data:{sourceId,uploadURL}}=await action(ab,"upload",{category:"residency",contentType:"image/png",size:image.length},id);
    const u=new URL(uploadURL);assert.equal(u.origin,origin);
    await action(ab,"confirm",{sourceId},id,409);
    await guest.request(u.pathname,{method:"PUT",raw:image,type:"image/png",status:[401,403]});
    await other.request(u.pathname,{method:"PUT",raw:image,type:"image/png",status:404});
    await ab.request(u.pathname,{method:"PUT",raw:image,type:"text/plain",status:400});
    await ab.request(u.pathname,{method:"PUT",raw:image,type:"image/png",status:204});
    await ab.request(u.pathname,{method:"PUT",raw:image,type:"image/png",status:204,label:"identical immutable retry"});
    await action(ab,"confirm",{sourceId},id);await action(ab,"confirm",{sourceId},id);
    const read=await ab.request(evidencePath(sourceId));assert.ok(Buffer.isBuffer(read));
    const {rows:[sealed]}=await db.query("SELECT sealed_sha256,sealed_bytes,state FROM eligibility_sources WHERE id=$1",[sourceId]);
    assert.equal(sealed.state,"ready");assert.equal(sealed.sealed_bytes,read.length);assert.equal(sealed.sealed_sha256,hash(read));
    await other.request(evidencePath(sourceId),{status:403});
    await action(ab,"submit",{},id);
    return {id,sourceId,digest:hash(read)};
  };
  const first=await begin();
  const ledgerKey=randomBytes(32),namespace=process.env.RESTRICTED_EVIDENCE_NAMESPACE;
  const beforeReview=await checkpointPortableLedger(db,namespace,ledgerKey);
  // Same exported transaction snapshot and encrypted object backup, inside
  // the already proven disposable Unix-socket DB / network namespace.
  const ring=await readProtectedKeyring(join(dir,"evidence-keys.json"));
  let sdk;
  const sourceStore=process.env.RESTRICTED_EVIDENCE_BACKEND==="local"?
    new LocalRestrictedEvidenceStore(join(dir,"restricted-evidence"),namespace,ring):
    new S3RestrictedEvidenceStore(sdk=new S3Client({endpoint:"http://127.0.0.1:8333",region:"us-east-1",forcePathStyle:true,maxAttempts:1,credentials:{
      accessKeyId:process.env.RESTRICTED_EVIDENCE_S3_ACCESS,secretAccessKey:process.env.RESTRICTED_EVIDENCE_S3_SECRET}}),
      process.env.RESTRICTED_EVIDENCE_S3_BUCKET,namespace,ring);
  const freshStore=async name=>{const root=join(dir,name);await mkdir(root,{mode:0o700});return new LocalRestrictedEvidenceStore(root,randomUUID(),{activeKeyId:name,keys:new Map([[name,randomBytes(32)]])});};
  const backupStore=await freshStore("bound-backup"),targetStore=await freshStore("bound-target"),databaseKey=randomBytes(32);
  assert.equal(process.env.PGHOST,dir+"/socket");assert.equal(process.env.PGDATABASE,"eligibility");
  const bound=await captureBoundBackupFile({client:db,source:sourceStore,backup:backupStore,ledgerKey,databaseKey,
    encryptedDatabasePath:join(dir,"database.encrypted"),dump:snapshotId=>dumpDatabase("eligibility",snapshotId)});
  sdk?.destroy();
  const restoreURL=new URL(process.env.DATABASE_URL);assert.equal(restoreURL.pathname,"/eligibility");restoreURL.pathname="/portable_restore";
  const restoredDB=new pg.Client({connectionString:restoreURL.toString()});await restoredDB.connect();
  try{
    const {rows:[empty]}=await restoredDB.query("SELECT current_database() AS name,inet_server_addr() IS NULL AS local,(SELECT count(*)::int FROM pg_tables WHERE schemaname='public') AS tables");
    assert.deepEqual(empty,{name:"portable_restore",local:true,tables:0});
    const {rows:[identity]}=await restoredDB.query("SELECT md5(current_database()||':'||coalesce(current_setting('neon.branch_id',true),'')) AS fingerprint");
    const done=await restoreBoundBackupFile({...bound,current:beforeReview,latestRevision:beforeReview.ledger.revision,ledgerKey,databaseKey,backup:backupStore,target:targetStore,
      targetDatabaseFingerprint:identity.fingerprint,restoreDatabase:stream=>restoreDatabase("portable_restore",stream)});
    assert.equal(done.activationAllowed,false);assert.equal(done.restored,1);
    const saved=await checkpointPortableLedger(restoredDB,namespace,ledgerKey);assert.equal(saved.mac,bound.receipt.snapshot.mac);
    const {rows:[row]}=await restoredDB.query("SELECT * FROM eligibility_sources WHERE id=$1",[first.sourceId]);assert.equal(row.state,"ready");
    assert.equal(row.sealed_sha256,first.digest);
    const ref={tenantId:targetStore.namespaceId,caseId:first.id,evidenceId:first.sourceId};
    const data=await targetStore.read(ref);assert.equal(hash(data),row.sealed_sha256);data.fill(0);
    const revokedBackupCodes=await symmetricEncrypt({key:process.env.BETTER_AUTH_SECRET,data:"[]"});
    const reconciled=await reconcileRestoredEvidenceDatabase({client:restoredDB,target:targetStore,
      snapshot:bound.receipt.snapshot,current:beforeReview,latestRevision:beforeReview.ledger.revision,ledgerKey,
      expectedDatabaseFingerprint:identity.fingerprint,sourceDatabaseFingerprint:bound.receipt.sourceDatabaseFingerprint,appUrl:origin,revokedBackupCodes});
    assert.equal(reconciled.activationAllowed,false);assert.equal(reconciled.sourceRows,1);
    const rebound=reconciled.checkpoint;
    assert.equal(rebound.ledger.entries[0].ref.tenantId,targetStore.namespaceId);assert.equal(rebound.ledger.entries[0].sha256,first.digest);
    assert.equal((await restoredDB.query('SELECT count(*)::int AS n FROM "session"')).rows[0].n,0);
    console.log("PASS streaming bound backup: real pg_dump snapshot encrypted, authenticated stream to isolated pg_restore, metadata rebind, sessions revoked; activation prohibited");
    const {verifyCompleteDatabaseRecovery}=await import("./complete-evidence-recovery.mjs");
    await verifyCompleteDatabaseRecovery({db:restoredDB,source:targetStore,freshStore,ledgerKey,databaseKey,ownerId:owner.id,
      policyVersion:policy.data.policy.version,revokedBackupCodes,dir,origin,firstSourceId:first.sourceId});
  }finally{await restoredDB.end();}
  assert.equal(verifyEvidenceLedger(beforeReview,ledgerKey).entries.find(e=>e.ref.evidenceId===first.sourceId).state,"ready");
  await assert.rejects(db.query("DELETE FROM eligibility_sources WHERE id=$1",[first.sourceId]),{code:"23514"});
  await assert.rejects(db.query("UPDATE eligibility_sources SET expires_at=expires_at+interval '1 day' WHERE id=$1",[first.sourceId]),{code:"23514"});
  await assert.rejects(db.query("UPDATE eligibility_sources SET sealed_sha256=repeat('a',64) WHERE id=$1",[first.sourceId]),{code:"23514"});
  await ob.action("prelaunch-membership",{approval:"approved"},applicant.id,409);
  assert.equal((await action(rb,"queue")).data.items.length,0);
  await action(rb,"inspect",{},first.id,403);
  await rb.request(evidencePath(first.sourceId),{status:403});await ob.request(evidencePath(first.sourceId),{status:403});
  if(process.env.RESTRICTED_EVIDENCE_BACKEND==="local"){
    const {withReviewBrowser}=await import("./review-browser.mjs");
    await withReviewBrowser(ob.jar,"/admin/eligibility",async page=>{
      await page.getByTestId("assignment-case").selectOption(first.id);
      await page.getByTestId("assignment-reviewer").selectOption(reviewer.id);
      await page.getByTestId("assignment-add").click();
      await page.getByText("Reviewer assigned.",{exact:true}).waitFor();
    });
    console.log("PASS browser: owner case assignment via real authorized fixture API");
  }else await assign(first.id,reviewer.id);
  assert.equal((await action(rb,"queue")).data.items[0].id,first.id);
  assert.equal(hash(await rb.request(evidencePath(first.sourceId))),first.digest);
  await assign(first.id,reviewer.id,false);
  await rb.request(evidencePath(first.sourceId),{status:403});await action(rb,"inspect",{},first.id,403);
  await assign(first.id,reviewer.id);
  const details=await action(rb,"inspect",{},first.id);
  await action(rb,"review",{revision:details.data.application.revision,participation:"accepted",residency:"denied",participationReason:"accepted",residencyReason:"residency"},first.id);
  await rb.request(evidencePath(first.sourceId),{status:404});await ab.request(evidencePath(first.sourceId),{status:404});
  assert.equal((await action(ab,"mine")).data.application.status,"denied");
  if(process.env.RESTRICTED_EVIDENCE_BACKEND==="local"){
    const {withReviewBrowser}=await import("./review-browser.mjs");
    await withReviewBrowser(ab.jar,"/account/eligibility",async page=>{
      await page.getByTestId("appeal-submit").click();
      await page.getByTestId("appeal-status").filter({hasText:"pending"}).waitFor();
    });
    console.log("PASS browser: applicant submitted a structured appeal through the real API");
  }else await action(ab,"appeal",{reason:"procedure"},first.id);
  await action(ab,"appeal",{reason:"procedure"},first.id,409);
  await action(rb,"appeal-review",{resolution:"reopened"},first.id,403);
  await assign(first.id,owner.id);
  if(process.env.RESTRICTED_EVIDENCE_BACKEND==="local"){
    const {withReviewBrowser}=await import("./review-browser.mjs");
    await withReviewBrowser(ob.jar,"/admin/eligibility?id="+first.id,async page=>{
      await page.getByTestId("appeal-reopen").click();
      await page.getByRole("button",{name:"Resolve appeal",exact:true}).click();
      await page.getByText("reopened",{exact:true}).waitFor();
    });
    console.log("PASS browser: independent assigned reviewer resolved appeal through real API");
  }else await action(ob,"appeal-review",{resolution:"reopened"},first.id);
  const after=await action(ab,"mine");assert.equal(after.data.application.status,"correction");assert.equal(after.data.appeals[0].state,"reopened");
  const afterReview=await checkpointPortableLedger(db,namespace,ledgerKey);
  const rejectedTarget=await freshStore("bound-rejected");
  await assert.rejects(restoreBoundBackupFile({...bound,current:afterReview,latestRevision:afterReview.ledger.revision,ledgerKey,databaseKey,backup:backupStore,target:rejectedTarget,
    targetDatabaseFingerprint:"0".repeat(32),restoreDatabase:async()=>assert.fail("stale DB restore must not run")}),/stale/);
  await assert.rejects(rejectedTarget.read({tenantId:rejectedTarget.namespaceId,caseId:first.id,evidenceId:first.sourceId}));
  databaseKey.fill(0);
  assert.ok(afterReview.ledger.revision>beforeReview.ledger.revision);
  const removed=afterReview.ledger.entries.find(e=>e.ref.evidenceId===first.sourceId);
  assert.equal(removed.state,"deleted");assert.equal(removed.sha256,undefined);assert.equal(removed.bytes,undefined);
  await assert.rejects(db.query("UPDATE eligibility_sources SET state='pending' WHERE id=$1",[first.sourceId]),{code:"23514"});
  const second=await begin();await assign(second.id,reviewer.id);
  const next=await action(rb,"inspect",{},second.id);
  await action(rb,"review",{revision:next.data.application.revision,participation:"accepted",residency:"accepted",participationReason:"accepted",residencyReason:"accepted"},second.id);
  assert.equal((await action(ab,"mine")).data.application.status,"accepted");
  await rb.request(evidencePath(second.sourceId),{status:404});await ab.request(evidencePath(second.sourceId),{status:404});
  assert.equal((await db.query("SELECT access_approval FROM membership WHERE user_id=$1",[applicant.id])).rows[0].access_approval,"pending");
  await ob.action("prelaunch-membership",{approval:"approved"},applicant.id);
  assert.equal((await db.query("SELECT access_approval FROM membership WHERE user_id=$1",[applicant.id])).rows[0].access_approval,"approved");
  assert.equal((await guest.request("/api/site")).prelaunch.closed,true);
  const {rows:decisions}=await db.query("SELECT decision FROM eligibility_review_decisions WHERE application_id IN ($1,$2) ORDER BY decided_at",[first.id,second.id]);
  assert.deepEqual(decisions.map(d=>d.decision),["denied","accepted"]);
  const {rows:remaining}=await db.query("SELECT state,sealed_sha256,sealed_bytes,object_key FROM eligibility_sources WHERE id IN ($1,$2)",[first.sourceId,second.sourceId]);
  assert.ok(remaining.every(r=>r.state==="deleted"&&!r.sealed_sha256&&!r.sealed_bytes&&!r.object_key));
  // Expire only freshly-created synthetic records in this proven disposable DB.
  const third=await begin();
  // Exercise the real HTTP response boundary with a disposable, deferred audit
  // trigger. The sequence survives rollback, proving the COMMIT hook ran. This
  // schema and trigger must be removed before the later offline capture suite.
  assert.match(third.id,/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
  await db.query("CREATE SCHEMA fixture_evidence_response");
  try{
    await db.query("CREATE SEQUENCE fixture_evidence_response.hits");
    await db.query(`CREATE FUNCTION fixture_evidence_response.audit_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE deadline timestamptz;
      BEGIN
        PERFORM nextval('fixture_evidence_response.hits');
        IF TG_ARGV[0]='fail' THEN
          RAISE EXCEPTION 'Synthetic evidence audit COMMIT failure' USING ERRCODE='23514';
        END IF;
        SELECT expires_at INTO STRICT deadline FROM public.eligibility_applications WHERE id=NEW.target;
        IF deadline<=clock_timestamp() OR deadline>clock_timestamp()+interval '6 seconds' THEN
          RAISE EXCEPTION 'Synthetic evidence deadline missed its bounded window';
        END IF;
        PERFORM pg_sleep_until(deadline+interval '250 milliseconds');
        RETURN NULL;
      END $$`);
    const installCommitTrigger=async mode=>{
      assert.ok(["fail","deadline"].includes(mode));
      await db.query(`CREATE CONSTRAINT TRIGGER fixture_evidence_response_commit AFTER INSERT ON public.audit
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
        WHEN (NEW.action='eligibility-evidence-read' AND NEW.target='${third.id}')
        EXECUTE FUNCTION fixture_evidence_response.audit_commit('${mode}')`);
      assert.deepEqual((await db.query("SELECT tgdeferrable,tginitdeferred FROM pg_trigger WHERE tgrelid='public.audit'::regclass AND tgname='fixture_evidence_response_commit'")).rows,
        [{tgdeferrable:true,tginitdeferred:true}]);
    };
    const readAudits=async()=>(await db.query("SELECT count(*)::int AS n FROM audit WHERE action='eligibility-evidence-read' AND target=$1",[third.id])).rows[0].n;
    const beforeFailure=await readAudits();
    await installCommitTrigger("fail");
    const failed=await ab.request(evidencePath(third.sourceId),{status:500,label:"evidence withheld on audit COMMIT failure"});
    assert.deepEqual(failed,{error:"Unable to complete this request. Please retry; your unsaved input has not been discarded."});
    assert.deepEqual((await db.query("SELECT last_value::int AS hits,is_called FROM fixture_evidence_response.hits")).rows,[{hits:1,is_called:true}]);
    assert.equal(await readAudits(),beforeFailure,"failed COMMIT must roll back the read audit");
    await db.query("DROP TRIGGER fixture_evidence_response_commit ON public.audit");
    assert.equal(hash(await ab.request(evidencePath(third.sourceId))),third.digest,"the same source is still readable after removing the failing hook");
    const beforeDeadline=await readAudits();
    await installCommitTrigger("deadline");
    // Only the application deadline changes. The retained source remains valid
    // through storage access; the deferred audit hook waits across COMMIT.
    await db.query("UPDATE eligibility_applications SET expires_at=clock_timestamp()+interval '5 seconds' WHERE id=$1",[third.id]);
    const expired=await ab.request(evidencePath(third.sourceId),{status:404,label:"evidence withheld when retention expires during COMMIT"});
    assert.deepEqual(expired,{error:"Source evidence is unavailable or deleted."});
    assert.deepEqual((await db.query("SELECT last_value::int AS hits,is_called FROM fixture_evidence_response.hits")).rows,[{hits:2,is_called:true}]);
    assert.equal(await readAudits(),beforeDeadline+1,"deadline case must reach and commit the read audit before refusing the body");
  }finally{
    await db.query("DROP TRIGGER IF EXISTS fixture_evidence_response_commit ON public.audit");
    await db.query("DROP SCHEMA fixture_evidence_response CASCADE");
  }
  assert.equal((await db.query("SELECT to_regnamespace('fixture_evidence_response') IS NULL AS removed")).rows[0].removed,true);
  console.log("PASS evidence response: failed audit COMMIT and expiry during COMMIT both withhold image bytes; temporary hooks removed");
  await db.query("UPDATE eligibility_sources SET expires_at=now()-interval '1 second' WHERE id=$1",[third.sourceId]);
  await db.query("UPDATE eligibility_applications SET expires_at=now()-interval '1 second' WHERE id=$1",[third.id]);
  await action(ab,"mine");
  await ab.request(evidencePath(third.sourceId),{status:404});
  const fourth=(await action(ab,"start",{policyVersion:policy.data.policy.version,consent:true,ownRecords:true,redacted:true})).data.id;
  const pending=(await action(ab,"upload",{category:"residency",contentType:"image/png",size:image.length},fourth)).data.sourceId;
  await db.query("UPDATE eligibility_sources SET upload_expires_at=now()-interval '1 second' WHERE id=$1",[pending]);
  await action(ab,"mine");
  assert.equal((await db.query("SELECT count(*)::int AS n FROM eligibility_sources WHERE id=$1",[pending])).rows[0].n,0);
  // Reuse the distinct registered identities for role checks before deleting
  // the original applicant. Registration permits only five accounts per hour
  // per IP; the fixture must respect that limit without resetting its counters.
  await action(ab,"withdraw",{},fourth);
  const {verifyNeutralPolicy}=await import("./neutral-policy.mjs");
  await verifyNeutralPolicy({db,ownerBrowser:ob,reviewerBrowser:rb,applicantBrowser:other,reviewerId:reviewer.id,image,action});
  const {verifyNotificationDispatch}=await import("./notification-dispatch.mjs");
  await verifyNotificationDispatch({db,ownerBrowser:ob,reviewerBrowser:rb,applicantBrowser:other,reviewerId:reviewer.id,action});
  const {verifyDistinctRoles}=await import("./roles-workflows.mjs");
  await verifyDistinctRoles({db,ownerBrowser:ob,reviewerBrowser:ob,reviewerId:owner.id,memberBrowser:other,
    newBrowser:()=>new Browser(),verifiedIdentity,verifyMfa,
    reuseActors:{moderator:{browser:rb,person:reviewer},organizer:{browser:ab,person:applicant}}});
  const beforeDelete=await checkpointPortableLedger(db,namespace,ledgerKey);
  await ab.action("delete-account",{confirmation:"DELETE",newsletter:"withdraw"});
  const afterDelete=await checkpointPortableLedger(db,namespace,ledgerKey);
  const final=verifyEvidenceLedger(afterDelete,ledgerKey);
  assert.equal(final.entries.length,beforeDelete.ledger.entries.length);
  const originalSources=new Set([first.sourceId,second.sourceId,third.sourceId,pending]);
  assert.equal(final.entries.filter(e=>originalSources.has(e.ref.evidenceId)).length,4);
  assert.ok(final.entries.every(e=>e.state==="deleted"&&e.bytes===undefined&&e.sha256===undefined));
  assert.ok(afterDelete.ledger.revision>=beforeDelete.ledger.revision);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM eligibility_applications WHERE user_id=$1",[applicant.id])).rows[0].n,0);
  console.log("PASS durable ledger: immutable refs/digests, shortening only, expiry, pending cleanup, account deletion and signed checkpoint retention");
  console.log("PASS "+process.env.RESTRICTED_EVIDENCE_BACKEND+": real HTTP + PostgreSQL membership lifecycle, scoped assignment/revocation, immutable retries, source digest, denied/accepted decisions, independent appeal, evidence deletion, explicit approval and continued community closure");
}finally{await db.end();}
