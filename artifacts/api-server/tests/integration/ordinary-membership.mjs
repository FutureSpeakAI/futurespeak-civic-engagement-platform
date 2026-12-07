/** Genuine ordinary-runtime API checks on the existing isolated native CI DB. */
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {networkInterfaces} from "node:os";
import {readFile,lstat} from "node:fs/promises";
import pg from "pg";

export async function verifyOrdinaryMembership({dir,guest,ob,mb,saved,newBrowser}){
  assert.equal(process.env.GITHUB_ACTIONS,"true");
  assert.equal(process.env.NODE_ENV,"production");
  assert.equal(process.env.ELIGIBILITY_SYNTHETIC_FIXTURE,undefined);
  assert.equal(process.env.RESTRICTED_EVIDENCE_BACKEND,undefined);
  assert.equal(process.env.ALLOW_EXTERNAL_DELIVERY,"false");
  assert.equal(process.env.ALLOW_PAYMENTS,"false");
  assert.ok(process.getuid()!==0&&/\/fs-runtime-[A-Za-z0-9]+$/.test(dir));
  assert.ok(Object.values(networkInterfaces()).flat().every(a=>a?.internal));
  assert.equal((await readFile("/proc/self/net/route","utf8")).trim().split("\n").length,1);
  const st=await lstat(dir);assert.ok(st.isDirectory()&&st.uid===process.getuid()&&(st.mode&0o777)===0o700);
  assert.equal(process.env.DATABASE_URL,`postgresql://fixture@localhost:55432/future_fixture?host=${dir}/socket`);
  const db=new pg.Client({connectionString:process.env.DATABASE_URL});
  await db.connect();
  const action=(browser,name,value={},id,status=200)=>browser.action("prelaunch-eligibility-"+name,value,id,status);
  const sourceCount=async()=>(await db.query("SELECT count(*)::int AS n FROM eligibility_sources")).rows[0].n;
  let opened=false;
  try{
    const {rows:[target]}=await db.query("SELECT current_database() AS name,inet_server_addr() IS NULL AS local");
    assert.deepEqual(target,{name:"future_fixture",local:true});
    const current=(await action(guest,"policy")).data;
    assert.equal(current.policy.rules.participationRequired,false);
    assert.equal(current.policy.rules.residencyRequired,false);
    assert.equal(current.retention.intakeAvailable,true);
    assert.equal(current.retention.evidenceIntakeAvailable,false);
    assert.equal(current.retention.syntheticOnly,false);
    const consent={policyVersion:current.policy.version,consent:true};
    await action(mb,"start",consent,undefined,403);
    // Only the two newly registered fictional fixture identities are eligible
    // for this email prerequisite. This is not a live delivery claim or API.
    const verified=await db.query('UPDATE "user" SET "emailVerified"=true WHERE id=$1 AND email=$2 AND email LIKE $3',
      [saved.memberId,saved.member.email,"%@example.invalid"]);
    assert.equal(verified.rowCount,1);
    await action(mb,"start",{...consent,jurisdiction:"Unnecessary personal detail"},undefined,400);
    await action(mb,"start",{...consent,ownRecords:true,redacted:true},undefined,400);
    await action(mb,"start",{...consent,consent:false},undefined,400);
    const id=(await action(mb,"start",consent)).data.id;
    assert.equal(await sourceCount(),0);
    await ob.action("prelaunch-membership",{approval:"approved"},saved.memberId,409);
    await action(mb,"upload",{category:"residency",contentType:"image/png",size:10},id,503);
    await action(mb,"confirm",{sourceId:randomUUID()},id,503);
    await mb.request("/api/eligibility/evidence-upload/"+randomUUID(),{method:"PUT",raw:Buffer.from("fictional"),type:"image/png",status:503});
    await mb.request("/api/eligibility/evidence/"+randomUUID(),{status:503});
    await guest.request("/api/eligibility/evidence/"+randomUUID(),{status:503});
    await action(ob,"inspect",{},id,403);
    await action(mb,"assign",{reviewerId:saved.ownerId,assigned:true},id,403);
    await action(ob,"assign",{reviewerId:saved.memberId,assigned:true},id,403);
    const noMfa=newBrowser();
    const challenge=await noMfa.request("/api/auth/sign-in/email",{method:"POST",body:{email:saved.owner.email,password:saved.owner.password}});
    assert.equal(challenge.twoFactorRedirect,true);
    assert.equal((await noMfa.session()).authenticated,false);
    await action(noMfa,"assignments",{},undefined,401);
    await action(noMfa,"assign",{reviewerId:saved.ownerId,assigned:true},id,401);
    await action(ob,"assign",{reviewerId:saved.ownerId,assigned:true},id);
    assert.ok((await action(ob,"assignments")).data.items.some(a=>a.id===id));
    const draft=(await action(ob,"inspect",{},id)).data.application;
    const review=revision=>({revision,participation:"accepted",residency:"accepted",participationReason:"accepted",residencyReason:"accepted"});
    await action(ob,"review",review(draft.revision),id,409);
    await action(mb,"submit",{},id);
    await action(ob,"review",review(draft.revision),id,409);
    const submitted=(await action(ob,"inspect",{},id)).data.application;
    await action(ob,"review",review(submitted.revision),id);
    const decided=(await action(mb,"mine")).data.application;
    assert.equal(decided.eligibilityCurrent,true);
    assert.equal(decided.participationReason,"Not required by the reviewed policy.");
    assert.equal(decided.residencyReason,"Not required by the reviewed policy.");
    assert.equal((await db.query("SELECT access_approval FROM membership WHERE user_id=$1",[saved.memberId])).rows[0].access_approval,"pending");
    await mb.request("/api/records?kind=article",{status:403});
    await ob.action("prelaunch-membership",{approval:"approved"},saved.memberId);
    assert.equal((await mb.session()).eligibilityAccepted,true);
    assert.equal((await guest.request("/api/site")).prelaunch.closed,true);
    await mb.request("/api/records?kind=article",{status:403});
    // Opening is a separate operator gate. Model it only in this prevalidated
    // disposable database to prove actual member permissions after admission.
    const changed=await db.query(`UPDATE installation SET data=data||jsonb_build_object('launch',
      coalesce(data->'launch','{}'::jsonb)||'{"state":"open"}'::jsonb) WHERE id=1 RETURNING data->'launch'->>'state' AS state`);
    assert.equal(changed.rows[0].state,"open");opened=true;
    assert.equal((await guest.request("/api/site")).prelaunch.closed,false);
    await mb.request("/api/records/topic",{method:"POST",body:{title:"Synthetic ordinary membership",body:"A fictional contribution proves admission under an explicit document-free policy.",status:"published",data:{}},status:201});
    const generic={schemaVersion:2,participationRequired:false,residencyRequired:false,
      groupLabel:"Fictional cooperative",residencyJurisdiction:"Fictional district",
      participationInstructions:"No participation documents are required for this fixture.",
      residencyInstructions:"No residency documents are required for this fixture.",
      qualifyingEvents:[],effectiveFrom:null,effectiveUntil:null,renewAfterDays:null};
    async function policy(rules){
      const before=(await action(ob,"policy")).data.policy;
      await action(ob,"policy-update",{version:before.version,rules,reason:"Verify ordinary membership policy boundaries",acknowledgeInvalidation:true});
      return (await action(ob,"policy")).data.policy;
    }
    await policy({...generic,residencyRequired:true});
    assert.equal((await mb.session()).eligibilityAccepted,false);
    assert.equal((await action(guest,"policy")).data.retention.intakeAvailable,false);
    await action(mb,"start",{},undefined,503);
    await ob.action("prelaunch-membership",{approval:"approved"},saved.memberId,409);
    await mb.request("/api/records/topic",{method:"POST",body:{title:"Must be denied",body:"Policy invalidation must prevent this fictional contribution.",status:"published",data:{}},status:403});
    const newPolicy=await policy(generic);
    assert.equal((await mb.session()).eligibilityAccepted,false,"policy changes must not revive earlier acceptance");
    const next=(await action(mb,"start",{policyVersion:newPolicy.version,consent:true})).data.id;
    await action(ob,"assign",{reviewerId:saved.ownerId,assigned:true},next);
    const sourceId=randomUUID();
    // A source-linked case must never enter the document-free path, even if a
    // corrupted/imported row says its policy requires no documents. No object
    // is uploaded or read; remove only this injected row in the finally block.
    await db.query(`INSERT INTO eligibility_sources(id,application_id,category,content_type,size,staging_key,upload_expires_at,expires_at)
      VALUES($1,$2,'residency','image/png',10,$3,now()+interval '1 hour',now()+interval '1 day')`,[sourceId,next,`eligibility/${sourceId}/incoming`]);
    try{
      await action(mb,"submit",{},next,503);
      await action(ob,"assign",{reviewerId:saved.ownerId,assigned:true},next,503);
      await action(ob,"inspect",{},next,503);
      await action(ob,"review",review(1),next,503);
      assert.ok(!(await action(ob,"assignments")).data.items.some(a=>a.id===next));
      assert.ok(!(await action(ob,"queue")).data.items.some(a=>a.id===next));
    }finally{await db.query("DELETE FROM eligibility_sources WHERE id=$1 AND application_id=$2",[sourceId,next]);}
    await action(mb,"withdraw",{},next);
    await policy({...generic,effectiveFrom:new Date(Date.now()+86400000).toISOString()});
    assert.equal((await action(guest,"policy")).data.retention.intakeAvailable,false);
    await action(mb,"start",{},undefined,503);
    await policy(generic);
    assert.equal(await sourceCount(),0);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM jobs WHERE type IN('mail','social') AND status IN('sent','published')")).rows[0].n,0);
    console.log("PASS ordinary membership: production runtime without fixture flags, explicit document-free policy, verified-identity prerequisite, assigned current-session MFA review, separate approval, real member write, policy invalidation, source-linked case denial, uploads/reads locked, no external delivery");
  }finally{
    if(opened)await db.query(`UPDATE installation SET data=data||jsonb_build_object('launch',coalesce(data->'launch','{}'::jsonb)||'{"state":"closed"}'::jsonb) WHERE id=1`);
    await db.end();
  }
  assert.equal((await guest.request("/api/site")).prelaunch.closed,true);
}
