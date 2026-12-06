/** Real database/worker checks in the existing network-isolated fictional fixture.
 * Positive access uses a transaction-local open state that is always rolled back:
 * the web process and supervised worker never observe an open community here.
 */
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import pg from "pg";
import {notificationRecipient} from "../../src/platform/notification-eligibility.ts";
import {notify} from "../../src/platform/notifications.ts";
import {tick} from "../../src/platform/worker.ts";

export async function verifyNotificationDispatch({db,ownerBrowser,reviewerBrowser,applicantBrowser,reviewerId,action}){
  assert.equal(process.env.GITHUB_ACTIONS,"true");
  assert.equal(process.env.NODE_ENV,"test");
  assert.equal(process.env.ELIGIBILITY_SYNTHETIC_FIXTURE,"disposable-unix");
  assert.equal(process.env.ALLOW_EXTERNAL_DELIVERY,"false");
  assert.equal(process.env.ALLOW_PAYMENTS,"false");
  assert.ok(!process.env.SMTP_URL);
  const {rows:[target]}=await db.query("SELECT current_database() AS name,inet_server_addr() IS NULL AS local");
  assert.equal(target.name,"eligibility");assert.equal(target.local,true);
  const applicant=await applicantBrowser.session();
  assert.ok(applicant.authenticated&&applicant.email.endsWith("@example.invalid"));
  const prior=(await action(ownerBrowser,"policy")).data.policy;
  const rules={schemaVersion:2,participationRequired:false,residencyRequired:false,
    groupLabel:"Fictional notification fixture",residencyJurisdiction:"Fictional district",
    participationInstructions:"No participation evidence is required by this isolated policy fixture.",
    residencyInstructions:"No residency evidence is required by this isolated policy fixture.",
    qualifyingEvents:[],effectiveFrom:null,effectiveUntil:null,renewAfterDays:30};
  await action(ownerBrowser,"policy-update",{version:prior.version,rules,
    reason:"Synthetic queued notification access verification",acknowledgeInvalidation:true});
  const policy=(await action(ownerBrowser,"policy")).data.policy;
  const id=(await action(applicantBrowser,"start",{policyVersion:policy.version,consent:true,ownRecords:true,redacted:true})).data.id;
  await action(applicantBrowser,"submit",{},id);
  await action(ownerBrowser,"assign",{reviewerId,assigned:true},id);
  const inspected=(await action(reviewerBrowser,"inspect",{},id)).data.application;
  await action(reviewerBrowser,"review",{revision:inspected.revision,participation:"accepted",residency:"accepted",participationReason:"accepted",residencyReason:"accepted"},id);
  await ownerBrowser.action("prelaunch-membership",{approval:"approved"},applicant.id);
  await applicantBrowser.action("preferences",{email:true,replies:true,cadence:"immediate"});
  assert.equal((await applicantBrowser.session()).eligibilityAccepted,true);

  const article=await ownerBrowser.request("/api/records/article",{method:"POST",status:201,body:{
    title:"Synthetic notification access fixture",body:"Fictional notification access verification; no real audience or outbound delivery.",
    status:"published",category:"News and Accountability",data:{contentType:"editorial"}}});
  const comment=await ownerBrowser.request("/api/records/comment",{method:"POST",status:201,body:{
    title:"",body:"Fictional notification comment "+randomUUID(),status:"published",parent:article.id,data:{}}});
  await notify([applicant.id],"replies",comment.id,"notification-fixture:"+randomUUID(),db);
  const {rows:[notification]}=await db.query("SELECT id FROM notifications WHERE user_id=$1 AND record_id=$2",[applicant.id,comment.id]);
  assert.ok(notification);
  const eligible=(c=db,options={})=>notificationRecipient(applicant.id,options.cadence??"immediate",options.type??"replies",
    options.email??applicant.email,options.type==="digest"?undefined:options.notificationId??notification.id,c);
  async function withOpen(fn){
    await db.query("BEGIN");
    try{
      await db.query("UPDATE installation SET data=jsonb_set(data,'{launch}',coalesce(data->'launch','{}'::jsonb)||'{\"state\":\"open\"}'::jsonb) WHERE id=1");
      return await fn();
    }finally{await db.query("ROLLBACK");}
  }
  assert.equal(await eligible(),null,"closed community must suppress member notifications");
  await withOpen(async()=>{
    assert.equal((await applicantBrowser.request("/api/site")).prelaunch.closed,true,"test-only open state leaked outside its transaction");
    assert.deepEqual(await eligible(),{email:applicant.email});
    assert.equal(await eligible(db,{email:"different@example.invalid"}),null);
    assert.equal(await eligible(db,{cadence:"daily"}),null);
    assert.equal(await eligible(db,{notificationId:randomUUID()}),null);
    await db.query("UPDATE content SET status='draft' WHERE id=$1",[article.id]);
    assert.equal(await eligible(),null,"a notification must not authorize a now-private parent");
  });
  await withOpen(async()=>{
    assert.deepEqual(await eligible(),{email:applicant.email});
    const probe=new pg.Client({connectionString:process.env.DATABASE_URL});await probe.connect();
    async function blocked(sql,values){
      await probe.query("BEGIN");
      try{
        await probe.query("SET LOCAL lock_timeout='100ms'");
        await assert.rejects(probe.query(sql,values),{code:"55P03"});
      }finally{await probe.query("ROLLBACK");}
    }
    try{
      // A new row, not merely UPDATE of the currently locked policy: proves
      // that future version insertion cannot invalidate an in-flight dispatch.
      await blocked("INSERT INTO eligibility_policies(version,rules,reason) VALUES($1,$2,$3)",[policy.version+1,JSON.stringify(rules),"Synthetic lock probe; rolled back"]);
      await blocked("UPDATE membership SET access_approval='pending' WHERE user_id=$1",[applicant.id]);
      await blocked('UPDATE "user" SET email=$2 WHERE id=$1',[applicant.id,"different@example.invalid"]);
    }finally{await probe.end();}
  });
  await ownerBrowser.action("prelaunch-membership",{approval:"pending"},applicant.id);
  await withOpen(async()=>assert.equal(await eligible(),null,"revoked approval must suppress existing notifications"));
  await ownerBrowser.action("prelaunch-membership",{approval:"approved"},applicant.id);
  await applicantBrowser.action("preferences",{email:false,replies:true,cadence:"immediate"});
  await withOpen(async()=>assert.equal(await eligible(),null,"withdrawn email consent must suppress dispatch"));
  await applicantBrowser.action("preferences",{email:true,replies:false,cadence:"immediate"});
  await withOpen(async()=>assert.equal(await eligible(),null,"withdrawn category consent must suppress dispatch"));
  await applicantBrowser.action("preferences",{email:true,replies:true,cadence:"immediate"});
  await withOpen(async()=>{
    await db.query("UPDATE eligibility_applications SET reviewed_at=now()-interval '31 days' WHERE id=$1 AND user_id=$2",[id,applicant.id]);
    assert.equal(await eligible(),null,"expired review must suppress dispatch even while access_approval remains approved");
  });
  await withOpen(async()=>{
    await db.query("INSERT INTO eligibility_policies(version,rules,reason) VALUES($1,$2,$3)",[policy.version+1,JSON.stringify(rules),"Synthetic later policy; rolled back"]);
    assert.equal(await eligible(),null,"a superseded review must suppress dispatch");
  });
  await withOpen(async()=>{
    await db.query("UPDATE membership SET preferences=preferences||'{\"cadence\":\"daily\"}'::jsonb WHERE user_id=$1",[applicant.id]);
    assert.deepEqual(await eligible(db,{type:"digest",cadence:"daily"}),{email:applicant.email});
    await db.query("UPDATE notifications SET read_at=now() WHERE id=$1",[notification.id]);
    assert.equal(await eligible(db,{type:"digest",cadence:"daily"}),null,"digest must have currently unread eligible activity");
  });
  // Exercise the real worker with future-dated synthetic jobs. Its supervised
  // sibling cannot claim them; the explicit tick owns these IDs. Delivery stays
  // disabled, no transport mock or real SMTP endpoint is configured.
  const runAt=new Date(Date.now()+86400000),clock=new Date(Date.now()+2*86400000);
  async function job(type,payload){
    const jobId=randomUUID();
    await db.query("INSERT INTO jobs(id,type,record_id,payload,run_at) VALUES($1,$2,$1,$3,$4)",[jobId,type,JSON.stringify(payload),runAt]);
    assert.equal(await tick({jobId,now:clock}),true);
    return (await db.query("SELECT status,payload FROM jobs WHERE id=$1",[jobId])).rows[0];
  }
  const mail=await job("mail",{to:applicant.email,subject:"Synthetic member notification",text:"Fictional notice only",purpose:"notification",
    notificationUserId:applicant.id,notificationId:notification.id,notificationType:"replies",notificationCadence:"immediate"});
  assert.deepEqual(mail,{status:"cancelled",payload:{}});
  const digest=await job("notification-digest",{userId:applicant.id,cadence:"daily"});
  assert.deepEqual(digest,{status:"cancelled",payload:{}});
  const unbound=await job("mail",{to:applicant.email,subject:"Synthetic legacy notification",text:"No bound recipient identity",purpose:"notification"});
  assert.deepEqual(unbound,{status:"cancelled",payload:{}});
  for(const purpose of ["verification","newsletter"]){
    const direct=await job("mail",{to:applicant.email,subject:"Synthetic direct transaction",text:"No real token or delivery",purpose});
    assert.equal(direct.status,"needs_setup","direct auth/newsletter mail must remain governed by its own delivery gate");
  }
  assert.equal((await applicantBrowser.request("/api/site")).prelaunch.closed,true);
  console.log("PASS notification dispatch: approval/current-policy/renewal/closure and consent checked at dispatch, named recipient and content visibility preserved, policy-insert/member/email changes serialized, closed mail/digest cancelled, auth/newsletter delivery gates unchanged; no transport enabled");
}
