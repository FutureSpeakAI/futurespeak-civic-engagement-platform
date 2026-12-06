/** Invoked only by the isolated portable-membership fixture with its fictional actors. */
import assert from "node:assert/strict";
export async function verifyNeutralPolicy({db,ownerBrowser,reviewerBrowser,applicantBrowser,reviewerId,image,action}){
  assert.equal(process.env.GITHUB_ACTIONS,"true");
  assert.equal(process.env.NODE_ENV,"test");
  assert.equal(process.env.ELIGIBILITY_SYNTHETIC_FIXTURE,"disposable-unix");
  const {rows:[target]}=await db.query("SELECT current_database() AS name,inet_server_addr() IS NULL AS local");
  assert.equal(target.name,"eligibility");assert.equal(target.local,true);
  const applicant=await applicantBrowser.session();
  assert.ok(applicant.authenticated&&applicant.emailVerified&&applicant.roles.every(r=>r==="member"));
  assert.equal((await db.query("SELECT count(*)::int AS n FROM eligibility_applications WHERE user_id=$1",[applicant.id])).rows[0].n,0);
  const rules={schemaVersion:2,participationRequired:true,residencyRequired:false,
    groupLabel:"Fictional cooperative",residencyJurisdiction:"Fictional district",
    participationInstructions:"Provide a minimal redacted record of one fictional orientation attendance.",
    residencyInstructions:"Residency evidence is not required by this fictional demonstration policy.",
    qualifyingEvents:[{id:"fictional-orientation",label:"Fictional orientation",cycle:"Demonstration cycle",jurisdiction:"Fictional cooperative"}],
    effectiveFrom:null,effectiveUntil:null,renewAfterDays:30};
  let current=(await action(ownerBrowser,"policy")).data.policy;
  const configure=async next=>{
    await action(ownerBrowser,"policy-update",{version:current.version,rules:next,
      reason:"Synthetic neutral-policy lifecycle verification",acknowledgeInvalidation:true});
    current=(await action(ownerBrowser,"policy")).data.policy;
    assert.equal(current.rules.schemaVersion,2);assert.equal(current.rules.legacy,false);
  };
  const proposed={version:current.version,rules,reason:"Synthetic neutral-policy verification",acknowledgeInvalidation:true};
  await action(reviewerBrowser,"policy-update",proposed,undefined,403);
  await action(ownerBrowser,"policy-update",{...proposed,rules:{...rules,openIntake:true}},undefined,400);
  await configure(rules);
  if(process.env.RESTRICTED_EVIDENCE_BACKEND==="local"){
    const {withReviewBrowser}=await import("./review-browser.mjs");
    const previous=current.version;
    await withReviewBrowser(ownerBrowser.jar,"/admin/eligibility",async page=>{
      await page.getByTestId("input-policy-group").fill("Fictional cooperative");
      await page.getByTestId("input-policy-reason").fill("Synthetic owner policy editor verification");
      await page.getByTestId("checkbox-policy-ack").check();
      await page.getByTestId("button-policy-save").click();
      await page.getByTestId("input-confirm").fill("NEW POLICY");
      const saved=page.waitForResponse(response=>response.url().endsWith("/api/action")&&response.request().postDataJSON()?.action==="prelaunch-eligibility-policy-update");
      await page.getByTestId("button-confirm").click();
      assert.equal((await saved).status(),200);
    });
    current=(await action(ownerBrowser,"policy")).data.policy;
    assert.equal(current.version,previous+1);
    console.log("PASS browser: owner versions generic event policy through the authorized editor");
  }
  const claim={policyVersion:current.version,qualifyingEventId:"fictional-orientation",actualParticipation:true,
    jurisdiction:"Fictional cooperative",consent:true,ownRecords:true,redacted:true};
  await action(applicantBrowser,"start",{...claim,qualifyingEventId:"unconfigured"},undefined,400);
  await action(applicantBrowser,"start",{...claim,jurisdiction:"Different issuer"},undefined,400);
  await action(applicantBrowser,"start",{...claim,electionYear:2030,electionType:"primary",party:"Fictional cooperative"},undefined,400);
  let id;
  if(process.env.RESTRICTED_EVIDENCE_BACKEND==="local"){
    const {withReviewBrowser}=await import("./review-browser.mjs");
    await withReviewBrowser(applicantBrowser.jar,"/account/eligibility",async page=>{
      await page.getByTestId("select-qualifying-event").selectOption("fictional-orientation");
      for(const field of ["actualParticipation","ownRecords","redacted","consent"])await page.getByTestId("checkbox-"+field).check();
      const created=page.waitForResponse(response=>response.url().endsWith("/api/action")&&response.request().postDataJSON()?.action==="prelaunch-eligibility-start");
      await page.getByTestId("button-eligibility-start").click();
      const response=await created;assert.equal(response.status(),200);id=(await response.json()).data.id;
      await page.getByTestId("slot-participation").waitFor();
    });
    console.log("PASS browser: applicant selects a generic qualifying event through the real API");
  }else id=(await action(applicantBrowser,"start",claim)).data.id;
  const {rows:[stored]}=await db.query("SELECT election_year,election_type,qualifying_event_id FROM eligibility_applications WHERE id=$1 AND user_id=$2",[id,applicant.id]);
  assert.deepEqual(stored,{election_year:null,election_type:null,qualifying_event_id:"fictional-orientation"});
  await action(applicantBrowser,"upload",{category:"residency",contentType:"image/png",size:image.length},id,400);
  await action(applicantBrowser,"submit",{},id,409);
  const {data:{sourceId,uploadURL}}=await action(applicantBrowser,"upload",{category:"participation",contentType:"image/png",size:image.length},id);
  const url=new URL(uploadURL);assert.equal(url.origin,"http://127.0.0.1:3000");
  await applicantBrowser.request(url.pathname,{method:"PUT",raw:image,type:"image/png",status:204});
  await action(applicantBrowser,"confirm",{sourceId},id);
  await action(applicantBrowser,"submit",{},id);
  await action(ownerBrowser,"assign",{reviewerId,assigned:true},id);
  if(process.env.RESTRICTED_EVIDENCE_BACKEND==="local"){
    const {withReviewBrowser}=await import("./review-browser.mjs");
    await withReviewBrowser(reviewerBrowser.jar,"/admin/eligibility?id="+id,async page=>{
      const summary=page.getByTestId("text-eligibility-requirements");
      await summary.waitFor();
      assert.match(await summary.innerText(),/one fictional orientation attendance/);
      await page.getByTestId("review-residency-not-required").waitFor();
      assert.equal(await page.getByTestId("radio-residency-denied").count(),0);
      assert.equal(await page.getByTestId("radio-participation-accepted").count(),1);
    });
  }
  const inspected=(await action(reviewerBrowser,"inspect",{},id)).data.application;
  // A stale client cannot add a residency requirement that this policy disabled.
  await action(reviewerBrowser,"review",{revision:inspected.revision,participation:"accepted",residency:"denied",participationReason:"accepted",residencyReason:"missing"},id);
  const {rows:[outcome]}=await db.query("SELECT status,residency,residency_reason FROM eligibility_applications WHERE id=$1",[id]);
  assert.deepEqual(outcome,{status:"accepted",residency:"accepted",residency_reason:"Not required by the reviewed policy."});
  const {rows:[decision]}=await db.query("SELECT reason_codes FROM eligibility_review_decisions WHERE application_id=$1 ORDER BY application_revision DESC LIMIT 1",[id]);
  assert.equal(decision.reason_codes.residency,"not-required");
  assert.equal((await applicantBrowser.session()).eligibilityAccepted,true);
  await ownerBrowser.action("prelaunch-membership",{approval:"approved"},applicant.id);
  let session=await applicantBrowser.session();
  assert.equal(session.eligibilityAccepted,true);assert.equal(session.prelaunch.identityState,"approved_closed");
  const accepted=(await action(applicantBrowser,"mine")).data.application;
  assert.equal(accepted.eligibilityCurrent,true);assert.ok(accepted.validUntil);
  await applicantBrowser.request("/api/eligibility/evidence/"+sourceId,{status:404});

  // Age only this fixture's accepted review to exercise request-time renewal.
  // No clocks, workers, source expiry or production records are changed.
  await db.query("UPDATE eligibility_applications SET reviewed_at=now()-interval '31 days' WHERE id=$1 AND user_id=$2",[id,applicant.id]);
  session=await applicantBrowser.session();
  assert.equal(session.eligibilityAccepted,false);assert.equal(session.prelaunch.identityState,"awaiting_approval");
  await ownerBrowser.action("prelaunch-membership",{approval:"approved"},applicant.id,409);
  await db.query("UPDATE eligibility_applications SET reviewed_at=$3 WHERE id=$1 AND user_id=$2",[id,applicant.id,accepted.reviewedAt]);
  assert.equal((await applicantBrowser.session()).eligibilityAccepted,true);

  // A malformed stored policy fails closed even for an already approved account.
  const savedRules=(await db.query("SELECT rules FROM eligibility_policies WHERE version=$1",[current.version])).rows[0].rules;
  try{
    await db.query("UPDATE eligibility_policies SET rules=rules-'participationRequired' WHERE version=$1",[current.version]);
    assert.equal((await applicantBrowser.session()).eligibilityAccepted,false);
  }finally{await db.query("UPDATE eligibility_policies SET rules=$2 WHERE version=$1",[current.version,JSON.stringify(savedRules)]);}
  assert.equal((await applicantBrowser.session()).eligibilityAccepted,true);
  await configure(rules);
  assert.equal((await applicantBrowser.session()).eligibilityAccepted,false);
  await ownerBrowser.action("prelaunch-membership",{approval:"approved"},applicant.id,409);
  await action(applicantBrowser,"start",claim,undefined,409);
  await configure({...rules,effectiveFrom:new Date(Date.now()+86400000).toISOString()});
  assert.equal(current.active,false);
  await action(applicantBrowser,"start",{...claim,policyVersion:current.version},undefined,409);
  await configure({...rules,effectiveUntil:new Date(Date.now()-86400000).toISOString()});
  assert.equal(current.active,false);
  await action(applicantBrowser,"start",{...claim,policyVersion:current.version},undefined,409);
  await configure(rules);
  assert.equal((await applicantBrowser.request("/api/site")).prelaunch.closed,true);
  console.log("PASS neutral policy: generic event/issuer evidence, owner-only versioning, legacy-field rejection, live session renewal, corrupt-policy denial, policy invalidation and effective dates; community remains closed");
}
