/** Representative distinct-role workflows in the disposable isolated fixture. */
import assert from "node:assert/strict";

export async function verifyDistinctRoles({db,ownerBrowser,reviewerBrowser,reviewerId,memberBrowser,newBrowser,verifiedIdentity,verifyMfa,reuseActors={}}){
  assert.equal(process.env.GITHUB_ACTIONS,"true");
  assert.equal(process.env.ELIGIBILITY_SYNTHETIC_FIXTURE,"disposable-unix");
  assert.equal(process.env.ALLOW_EXTERNAL_DELIVERY,"false");
  const {rows:[target]}=await db.query("SELECT current_database() AS name,inet_server_addr() IS NULL AS local");
  assert.deepEqual(target,{name:"eligibility",local:true});
  const action=(browser,name,value={},id,status=200)=>browser.action("prelaunch-eligibility-"+name,value,id,status);
  const before=(await action(ownerBrowser,"policy")).data.policy;
  const rules={schemaVersion:2,participationRequired:false,residencyRequired:false,
    groupLabel:"Fictional community",residencyJurisdiction:"Fictional district",
    participationInstructions:"No participation evidence is required in this disposable role fixture.",
    residencyInstructions:"No residence evidence is required in this disposable role fixture.",
    qualifyingEvents:[],effectiveFrom:null,effectiveUntil:null,renewAfterDays:null};
  await action(ownerBrowser,"policy-update",{version:before.version,rules,reason:"Synthetic distinct-role workflow verification",acknowledgeInvalidation:true});
  const policy=(await action(ownerBrowser,"policy")).data.policy;
  async function approve(browser){
    const user=await browser.session();
    const id=(await action(browser,"start",{policyVersion:policy.version,consent:true,ownRecords:true,redacted:true})).data.id;
    await action(browser,"submit",{},id);
    await action(ownerBrowser,"assign",{reviewerId,assigned:true},id);
    const inspected=(await action(reviewerBrowser,"inspect",{},id)).data.application;
    await action(reviewerBrowser,"review",{revision:inspected.revision,participation:"accepted",residency:"accepted",participationReason:"accepted",residencyReason:"accepted"},id);
    await ownerBrowser.action("prelaunch-membership",{approval:"approved"},user.id);
    assert.equal((await browser.session()).eligibilityAccepted,true);
    return user;
  }
  const member=await approve(memberBrowser),people={};
  for(const role of ["editor","moderator","organizer"]){
    const existing=reuseActors[role];
    const browser=existing?.browser??newBrowser(),person=existing?.person??await verifiedIdentity(browser,"Synthetic "+role);
    // Ordinary membership approval intentionally refuses administrator targets.
    // Reused reviewers return to member through the real owner action first.
    if(existing){
      const prior=await browser.session();
      if(prior.roles.includes("administrator")){
        await ownerBrowser.action("prelaunch-membership",{approval:"approved"},person.id,403);
      }
      await ownerBrowser.action("role",{role:"member"},person.id);
      assert.deepEqual((await browser.session()).roles,["member"]);
    }
    await approve(browser);
    await ownerBrowser.action("role",{role},person.id);
    const session=await browser.session();
    assert.deepEqual(session.roles,[role,"member"]);
    if(!existing)assert.equal(session.mfaVerified,false);
    people[role]={browser,person,needsMfa:!session.twoFactorEnabled};
  }
  await people.moderator.browser.action("prelaunch-membership",{approval:"pending"},member.id,403);
  const guest=newBrowser();
  // Operational readiness and real launch approval are separate gates. This
  // deliberate SQL prerequisite opens only the network-isolated test DB; every
  // role grant, membership review and content action above/below uses real APIs.
  // jsonb_set does not create a missing intermediate object. Fresh installs
  // can legitimately omit launch entirely and use the closed default.
  const {rows:[opened]}=await db.query("UPDATE installation SET data=jsonb_set(data,'{launch}',coalesce(data->'launch','{}'::jsonb)||'{\"state\":\"open\"}'::jsonb) WHERE id=1 RETURNING data->'launch'->>'state' AS state");
  assert.equal(opened?.state,"open");
  try{
    assert.equal((await guest.request("/api/site")).prelaunch.closed,false);
    const articleBody={title:"Synthetic editorial submission",body:"A fictional contribution used to verify independent editorial review.",status:"submitted",category:"News and Accountability",data:{}};
    const article=await memberBrowser.request("/api/records/article",{method:"POST",body:articleBody,status:201});
    const published={...articleBody,status:"published",version:article.version,data:{reviewFeedback:"Synthetic review completed."}};
    await memberBrowser.request("/api/records/article/"+article.id,{method:"PATCH",body:published,status:403});
    // The editor is the fresh fifth identity; the previously verified reviewer
    // is reused as moderator. Role changes do not revoke an existing MFA proof.
    // Assert the negative case explicitly rather than assuming every actor is
    // unverified or skipping it when the fixture actor mapping changes.
    const unverifiedEditor=await people.editor.browser.session();
    assert.equal(unverifiedEditor.twoFactorEnabled,false);
    assert.equal(unverifiedEditor.mfaVerified,false);
    await people.editor.browser.request("/api/records/article/"+article.id,{method:"PATCH",body:published,status:403,label:"new editor cannot publish before MFA enrollment and proof"});
    for(const {browser,person,needsMfa} of Object.values(people)){
      if(!needsMfa){assert.equal((await browser.session()).mfaVerified,true);continue;}
      const factor=await browser.request("/api/auth/two-factor/enable",{method:"POST",body:{password:person.identity.password}});
      await verifyMfa(browser,factor.totpURI);
    }
    const editor=people.editor.browser,moderator=people.moderator.browser,organizer=people.organizer.browser;
    const reviewed=await editor.request("/api/records/article/"+article.id,{method:"PATCH",body:published});
    assert.equal(reviewed.status,"published");assert.equal(reviewed.authorId,member.id);
    await editor.request("/api/records/article/"+article.id,{method:"PATCH",body:published,status:409,label:"stale editorial revision"});
    const publicArticle=await guest.request("/api/records/article/"+article.id);
    assert.equal(publicArticle.data.reviewFeedback,undefined);
    const draft=await memberBrowser.request("/api/records/article",{method:"POST",body:{...articleBody,title:"Synthetic private draft",status:"draft"},status:201});
    await moderator.request("/api/records/article/"+draft.id,{status:404});
    await organizer.request("/api/records/article/"+draft.id,{status:404});
    assert.equal((await editor.request("/api/records/article/"+draft.id)).status,"draft");
    await moderator.action("role",{role:"administrator"},member.id,403);
    await organizer.request("/api/records/article/"+draft.id,{method:"PATCH",body:{...articleBody,status:"published",version:draft.version},status:403});

    const topic=await memberBrowser.request("/api/records/topic",{method:"POST",body:{title:"Synthetic moderation topic",body:"A fictional discussion for scoped moderation checks.",status:"published",data:{}},status:201});
    const hide={status:"hidden",version:topic.version,reason:"Synthetic human moderation decision."};
    await editor.action("moderate",hide,topic.id,403);
    await organizer.action("moderate",hide,topic.id,403);
    await moderator.action("moderate",hide,topic.id);
    await guest.request("/api/records/topic/"+topic.id,{status:404});
    const hidden=await memberBrowser.request("/api/records/topic/"+topic.id);assert.equal(hidden.status,"hidden");
    await moderator.action("moderate",hide,topic.id,409);
    const appeal=await memberBrowser.request("/api/records/appeal",{method:"POST",body:{title:"Synthetic moderation appeal",body:"Please review the fictional moderation decision.",status:"open",parent:topic.id,data:{reason:"Please review the fictional moderation decision."}},status:201});
    await editor.request("/api/records/appeal/"+appeal.id,{status:404});
    const context=(await moderator.action("moderation-context",{},appeal.id)).data;
    await moderator.action("moderate",{status:"restored",reason:"Synthetic appeal reviewed and restored.",version:context.reviewedVersion,targetVersion:context.target.version},appeal.id);
    assert.equal((await guest.request("/api/records/topic/"+topic.id)).status,"published");

    const eventBody={title:"Synthetic community event",body:"Fictional event for roster and consent verification.",status:"published",data:{startsAt:new Date(Date.now()+86400000).toISOString(),timezone:"UTC",venue:"Synthetic participant-only location",venueVisibility:"participants",capacity:1}};
    await editor.request("/api/records/event",{method:"POST",body:eventBody,status:403});
    const event=await organizer.request("/api/records/event",{method:"POST",body:eventBody,status:201});
    assert.equal((await guest.request("/api/records/event/"+event.id)).data.venue,"");
    await memberBrowser.action("roster",{},event.id,403);
    await moderator.action("roster",{},event.id,403);
    assert.equal((await memberBrowser.action("rsvp",{consent:false},event.id)).data.status,"going");
    assert.equal((await memberBrowser.request("/api/records/event/"+event.id)).data.venue,eventBody.data.venue);
    let roster=(await organizer.action("roster",{},event.id)).data.participants;
    assert.equal(roster.find(p=>p.userId===member.id).email,null);
    assert.equal((await editor.action("rsvp",{consent:true},event.id)).data.status,"waitlisted");
    await memberBrowser.action("cancel-rsvp",{},event.id);
    roster=(await organizer.action("roster",{},event.id)).data.participants;
    assert.equal(roster.find(p=>p.userId===people.editor.person.id).status,"going");
    assert.equal(roster.find(p=>p.userId===people.editor.person.id).email,people.editor.person.identity.email);
    assert.equal(roster.find(p=>p.userId===member.id).status,"cancelled");
    assert.equal((await memberBrowser.request("/api/records/event/"+event.id)).data.venue,"");
    const task=await organizer.request("/api/records/task",{method:"POST",body:{title:"Synthetic volunteer task",body:"A fictional task requiring explicit organizer confirmation.",status:"published",data:{eventId:event.id}},status:201});
    await memberBrowser.action("claim-task",{consent:false},task.id);
    await memberBrowser.action("complete-task",{},task.id);
    await memberBrowser.action("confirm-task",{userId:member.id},task.id,403);
    await organizer.action("confirm-task",{userId:member.id},task.id);
    const tasks=(await organizer.action("roster",{},task.id)).data.participants;
    assert.equal(tasks.find(p=>p.userId===member.id).status,"confirmed");
    assert.equal(tasks.find(p=>p.userId===member.id).email,null);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM jobs WHERE type IN('mail','social') AND status IN('sent','published')")).rows[0].n,0);
    console.log("PASS distinct roles: native MFA, contributor/editor publication and stale revisions, moderator-only hide/appeal, organizer-only events/rosters, capacity and consent, volunteer confirmation, no external delivery");
  }finally{
    await db.query("UPDATE installation SET data=jsonb_set(data,'{launch}',coalesce(data->'launch','{}'::jsonb)||'{\"state\":\"closed\"}'::jsonb) WHERE id=1");
  }
  assert.equal((await guest.request("/api/site")).prelaunch.closed,true);
  await memberBrowser.request("/api/records?kind=article",{status:403,label:"closed membership after role fixture"});
}
