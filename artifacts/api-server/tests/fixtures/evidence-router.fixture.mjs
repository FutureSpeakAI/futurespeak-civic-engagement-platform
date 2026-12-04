/**
 * Actual Express routes and TCP HTTP, with explicit mocked identity/database/
 * storage collaborators. This is not a database integration or browser E2E test.
 */
import {test,before,beforeEach,after,mock} from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {Readable} from "node:stream";
import express from "express";
import {z} from "zod";

const sourceId="132d3a48-788b-4558-8f29-cd90eda90d0f";
const applicationId="830ba40c-b71b-45e4-a1df-b5d63bb57427";
const subjectId="synthetic-applicant";
const uploadBytes=Buffer.from("synthetic-image-bytes-storage-is-mocked");
const privateBytes=Buffer.from("SYNTHETIC-PRIVATE-EVIDENCE-PLAINTEXT-MUST-NOT-LEAK");
const path=`/api/eligibility/evidence/${sourceId}`;
const policy={version:7,rules:{participationRequired:true,residencyRequired:true}};
const future=()=>new Date(Date.now()+3600000).toISOString();
const past=()=>new Date(Date.now()-3600000).toISOString();
function source(overrides={}){
  return {id:sourceId,application_id:applicationId,user_id:subjectId,content_type:"image/png",size:uploadBytes.length,
    state:"pending",object_key:`eligibility/${sourceId}/sealed`,staging_key:`eligibility/${sourceId}/incoming`,
    expires_at:future(),upload_expires_at:future(),application_expires_at:future(),application_status:"draft",policy_version:7,...overrides};
}
function principal(overrides={}){
  return {id:subjectId,status:"active",emailVerified:true,twoFactorEnabled:false,mfaVerified:false,roles:["member"],...overrides};
}
let state;
function reset(){
  state={intakeAllowed:true,actor:principal(),afterBodyActor:undefined,source:source(),lockedSource:undefined,
    preview:false,failAudit:false,failCommit:false,failStorage:false,events:[],actorCalls:0,queryCalls:0,
    bodyListeners:0,storageReads:0,storageUploads:0,uploadedContext:null,uploadedBytes:null};
}
reset();
class HttpError extends Error{constructor(status,message){super(message);this.status=status;}}
function requireCondition(condition,status,message){if(!condition)throw new HttpError(status,message);}
const moduleURL=file=>new URL(`../../src/platform/${file}.ts`,import.meta.url).href;
mock.module(moduleURL("database"),{namedExports:{
  assert:requireCondition,HttpError,
  query:async(sql,_params,client)=>{
    state.queryCalls++;state.events.push("query");
    if(sql.includes("FROM development_preview_grants"))return state.preview?[{id:"synthetic-preview-grant"}]:[];
    if(sql.includes("SELECT id FROM eligibility_applications WHERE expires_at<=now()"))return [];
    if(sql.includes("WHERE s.state='deleted' OR s.upload_expires_at<now()"))return [];
    if(sql.includes("FROM eligibility_upload_cleanup j"))return [];
    if(sql.includes("FROM eligibility_sources s")&&sql.includes("JOIN eligibility_applications a")){
      const selected=client&&state.lockedSource!==undefined?state.lockedSource:state.source;
      return selected?[{...selected}]:[];
    }
    throw new Error("Unexpected database operation in mocked HTTP fixture.");
  },
  transaction:async fn=>{
    state.events.push("begin");
    try{
      const result=await fn({syntheticTransaction:true});
      if(state.failCommit)throw new HttpError(503,"Synthetic commit failure.");
      state.events.push("commit");return result;
    }catch(error){state.events.push("rollback");throw error;}
  },
  audit:async(_actor,action)=>{
    state.events.push(`audit:${action}`);
    if(state.failAudit)throw new HttpError(503,"Synthetic audit failure.");
  },
  uid:()=>"f6c2715b-d6b2-4cf4-ab87-7dfd9a88c868",throttle:async()=>{},
}});
mock.module(moduleURL("auth"),{namedExports:{
  actor:async()=>{
    state.actorCalls++;state.events.push("actor");
    return state.actorCalls>1&&state.afterBodyActor!==undefined?state.afterBodyActor:state.actor;
  },
  requireActor:who=>requireCondition(who,401,"Sign in to continue."),
  privileged:(who,...roles)=>{
    state.events.push("privileged");
    requireCondition(who,401,"Sign in to continue.");
    requireCondition(who.status==="active"&&who.roles.some(role=>roles.includes(role)),403,"Forbidden.");
    requireCondition(who.twoFactorEnabled&&who.mfaVerified,403,"Session MFA required.");
  },
}});
mock.module(moduleURL("eligibility-policy"),{namedExports:{currentEligibilityPolicy:async()=>policy,eligibilityRules:z.unknown()}});
mock.module(moduleURL("eligibility-storage"),{namedExports:{eligibilityStore:{
  upload:async(context,bytes)=>{
    state.storageUploads++;state.events.push("storage-upload");
    if(state.failStorage)throw new HttpError(503,"Synthetic storage outage.");
    state.uploadedContext=context;state.uploadedBytes=Buffer.from(bytes);
  },
  read:async()=>{
    state.storageReads++;state.events.push("storage-read");
    if(state.failStorage)throw new HttpError(503,"Synthetic storage outage.");
    return Buffer.from(privateBytes);
  },
  remove:async()=>{throw new Error("This fixture must not mutate storage during cleanup.");},
}}});

// Exercise the real hard-closed guard for the rejection-order test. Positive
// route cases explicitly substitute the gate; they do not enable real intake.
const originalIntake=await import(moduleURL("eligibility-intake"));
mock.module(moduleURL("eligibility-intake"),{namedExports:{
  intakeUnavailable:originalIntake.intakeUnavailable,
  isolatedEligibilityFixture:async()=>false,
  assertEligibilityIntake:async()=>{
    state.events.push("intake");
    if(!state.intakeAllowed)await originalIntake.assertEligibilityIntake();
  },
}});
const {eligibilityRouter}=await import(moduleURL("eligibility"));
const app=express();
app.use((req,res,next)=>{
  req.on("newListener",event=>{if(event==="data"){state.bodyListeners++;state.events.push("body-parser");}});
  const originalSend=res.send.bind(res);
  res.send=body=>{
    if(Buffer.isBuffer(body)&&body.equals(privateBytes))state.events.push("plaintext-send");
    return originalSend(body);
  };
  next();
});
app.use("/api",eligibilityRouter);
app.use((error,_req,res,_next)=>{
  state.events.push("error-response");
  res.status(error.status||500).json({error:"Synthetic route rejected the operation."});
});
let server,base;
before(async()=>{
  server=app.listen(0,"127.0.0.1");await once(server,"listening");
  base=`http://127.0.0.1:${server.address().port}`;
});
beforeEach(reset);
after(async()=>{
  server.closeAllConnections();
  await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  mock.restoreAll();
});
async function put(options={}){
  const response=await fetch(base+path+"/upload",{method:"PUT",headers:{"content-type":"image/png",...(options.headers||{})},body:options.body||uploadBytes,...(options.duplex?{duplex:options.duplex}:{})});
  return {status:response.status,body:Buffer.from(await response.arrayBuffer()),headers:response.headers};
}
async function get(){
  const response=await fetch(base+path);
  return {status:response.status,body:Buffer.from(await response.arrayBuffer()),headers:response.headers};
}
function noUpload(){assert.equal(state.storageUploads,0);}
function noPlaintext(result){
  assert.equal(result.body.includes(privateBytes),false);
  assert.equal(state.events.includes("plaintext-send"),false);
}

test("real ordinary intake lock rejects PUT before actor, database, body parser or storage",async()=>{
  state.intakeAllowed=false;
  const result=await put({headers:{"content-encoding":"gzip"}});
  assert.equal(result.status,503);assert.equal(state.actorCalls,0);assert.equal(state.queryCalls,0);
  assert.equal(state.bodyListeners,0);noUpload();
  assert.deepEqual(state.events,["intake","error-response"]);
});
test("anonymous applicant cannot start receiving evidence bytes",async()=>{
  state.actor=null;assert.equal((await put()).status,401);assert.equal(state.bodyListeners,0);noUpload();
});
test("restricted applicant is denied before the body parser",async()=>{
  state.actor=principal({status:"banned"});assert.equal((await put()).status,403);assert.equal(state.bodyListeners,0);noUpload();
});
test("unverified applicant is denied before the body parser",async()=>{
  state.actor=principal({emailVerified:false});assert.equal((await put()).status,403);assert.equal(state.bodyListeners,0);noUpload();
});
test("read-only preview applicant cannot upload evidence",async()=>{
  state.preview=true;assert.equal((await put()).status,403);assert.equal(state.bodyListeners,0);noUpload();
});
test("another applicant cannot guess an upload source",async()=>{
  state.source.user_id="different-synthetic-applicant";assert.equal((await put()).status,404);assert.equal(state.bodyListeners,0);noUpload();
});
for(const [label,changes] of [
  ["expired upload capability",()=>({upload_expires_at:past()})],
  ["expired source",()=>({expires_at:past()})],
  ["expired application",()=>({application_expires_at:past()})],
  ["already sealed source",()=>({state:"ready"})],
  ["submitted application",()=>({application_status:"submitted"})],
])test(`${label} rejects PUT before body parsing`,async()=>{
  Object.assign(state.source,changes());assert.equal((await put()).status,409);assert.equal(state.bodyListeners,0);noUpload();
});
test("superseded policy is rechecked under the transaction before storage",async()=>{
  state.lockedSource={...state.source,policy_version:6};
  assert.equal((await put()).status,409);assert(state.bodyListeners>0);noUpload();assert(state.events.includes("rollback"));
});
test("session revocation while receiving the body prevents storage",async()=>{
  state.afterBodyActor=null;assert.equal((await put()).status,401);assert.equal(state.actorCalls,2);noUpload();
});
test("restriction while receiving the body prevents storage",async()=>{
  state.afterBodyActor=principal({status:"banned"});assert.equal((await put()).status,403);noUpload();
});
test("source ownership is rechecked after body reception",async()=>{
  state.lockedSource={...state.source,user_id:"different-synthetic-applicant"};assert.equal((await put()).status,404);noUpload();
});
test("transport compression and wrong declared MIME type are refused before parsing",async()=>{
  assert.equal((await put({headers:{"content-encoding":"gzip"}})).status,400);
  assert.equal(state.bodyListeners,0);noUpload();
});
test("wrong declared MIME type cannot reach storage",async()=>{
  assert.equal((await put({headers:{"content-type":"application/octet-stream"}})).status,400);
  assert.equal(state.bodyListeners,0);noUpload();
});
test("chunked upload is bounded even without Content-Length",async()=>{
  const oversized=Readable.from([Buffer.alloc(3*1024*1024+1,0x61)]);
  const result=await put({body:oversized,duplex:"half"});
  assert.equal(result.status,413);noUpload();assert.equal(state.actorCalls,1);
});
test("authorized upload uses database context and responds only after audit commit",async()=>{
  assert.equal((await put()).status,204);assert.equal(state.storageUploads,1);assert.equal(state.actorCalls,2);
  assert.deepEqual(state.uploadedBytes,uploadBytes);
  assert.deepEqual(state.uploadedContext,{sourceId,applicationId,subjectId,contentType:"image/png",expectedSize:uploadBytes.length,expiresAt:state.source.expires_at});
  assert(state.events.indexOf("storage-upload")<state.events.indexOf("audit:eligibility-evidence-uploaded"));
  assert(state.events.indexOf("audit:eligibility-evidence-uploaded")<state.events.indexOf("commit"));
});
test("storage outage returns failure without recording successful upload audit",async()=>{
  state.failStorage=true;assert.equal((await put()).status,503);
  assert.equal(state.events.includes("audit:eligibility-evidence-uploaded"),false);assert(state.events.includes("rollback"));
});
test("anonymous readers receive no evidence",async()=>{
  state.source.state="ready";state.actor=null;const result=await get();assert.equal(result.status,401);noPlaintext(result);assert.equal(state.storageReads,0);
});
test("restricted reader receives no evidence",async()=>{
  state.source.state="ready";state.actor=principal({status:"banned"});const result=await get();assert.equal(result.status,403);noPlaintext(result);assert.equal(state.storageReads,0);
});
test("unrelated ordinary member cannot read evidence",async()=>{
  state.source.state="ready";state.actor=principal({id:"different-synthetic-applicant"});
  const result=await get();assert.equal(result.status,403);noPlaintext(result);assert.equal(state.storageReads,0);assert(state.events.includes("privileged"));
});
test("privileged reader without current-session MFA cannot read evidence",async()=>{
  state.source.state="ready";state.actor=principal({id:"synthetic-reviewer",roles:["administrator"],twoFactorEnabled:true,mfaVerified:false});
  const result=await get();assert.equal(result.status,403);noPlaintext(result);assert.equal(state.storageReads,0);
});
for(const [label,changes] of [
  ["deleted source",()=>({state:"deleted"})],
  ["expired source",()=>({expires_at:past()})],
  ["expired application with a later source expiry",()=>({application_expires_at:past()})],
  ["decided application",()=>({application_status:"accepted"})],
])test(`${label} cannot return evidence bytes`,async()=>{
  state.source={...state.source,state:"ready",...changes()};
  const result=await get();assert.equal(result.status,404);noPlaintext(result);assert.equal(state.storageReads,0);
});
test("audit failure emits no plaintext even after storage decrypts successfully",async()=>{
  state.source.state="ready";state.failAudit=true;
  const result=await get();assert.equal(result.status,503);assert.equal(state.storageReads,1);noPlaintext(result);assert(state.events.includes("rollback"));
});
test("COMMIT failure emits no plaintext even after audit insert succeeds",async()=>{
  state.source.state="ready";state.failCommit=true;
  const result=await get();assert.equal(result.status,503);assert.equal(state.storageReads,1);noPlaintext(result);
  assert(state.events.includes("audit:eligibility-evidence-read"));assert(state.events.includes("rollback"));
});
test("authorized applicant read emits plaintext after successful audit commit",async()=>{
  state.source.state="ready";const result=await get();assert.equal(result.status,200);assert.deepEqual(result.body,privateBytes);
  assert(state.events.indexOf("audit:eligibility-evidence-read")<state.events.indexOf("commit"));
  assert(state.events.indexOf("commit")<state.events.indexOf("plaintext-send"));
  assert.match(result.headers.get("cache-control"),/no-store/);assert.match(result.headers.get("content-security-policy"),/sandbox/);
  assert.match(result.headers.get("x-robots-tag"),/noindex/);assert.equal(result.headers.get("location"),null);
});
test("privileged read delegates session MFA and emits only after commit",async()=>{
  state.source.state="ready";state.actor=principal({id:"synthetic-reviewer",roles:["administrator"],twoFactorEnabled:true,mfaVerified:true});
  const result=await get();assert.equal(result.status,200);assert.deepEqual(result.body,privateBytes);assert(state.events.includes("privileged"));
  assert(state.events.indexOf("commit")<state.events.indexOf("plaintext-send"));
});
