import {Router} from "express";
import {z} from "zod";
import type {PoolClient} from "pg";
import {actor,requireActor,privileged,type Actor} from "./auth";
import {query,transaction,assert,audit,uid,throttle} from "./database";
import {currentEligibilityPolicy,eligibilityRules} from "./eligibility-policy";
import {qualifyingEventForClaim,applicationMeetsPolicy,eligibilityValidUntil,evidenceFreePolicy} from "./eligibility-policy-rules";
import {eligibilityStore} from "./eligibility-storage";
import {assertEligibilityIntake, isolatedEligibilityFixture, intakeUnavailable} from "./eligibility-intake";
import {prepareEvidenceResponse} from "./evidence-response";
import {GetEligibilityEvidenceParams} from "@workspace/api-zod";
import {portableConfigured,portableKey,portableSourceKey,sealedKey,portableStore,portableUploadUrl,cleanEvidenceImage,sealPortable,readPortable,removePortable} from "./eligibility-portable";
import type {Request} from "express";

const base="prelaunch-eligibility-";
const reasons={
  accepted:"The supplied evidence documents this requirement.",
  "not-required":"Not required by the reviewed policy.",
  missing:"Required evidence is missing or unreadable.",
  participation:"The record does not document participation under the configured eligibility policy.",
  residency:"The record does not establish current residence within the policy's configured jurisdiction.",
  mismatch:"The supplied records need clarification to establish that they concern the applicant.",
  redaction:"Please redact unrelated history, identifiers and sensitive details, then resubmit.",
  policy:"The policy changed. Review the new policy and submit a new application.",
};
export {reasons as eligibilityReasons};
const safeApplication=(a:any,policy?:Awaited<ReturnType<typeof currentEligibilityPolicy>>)=>a?{
  id:a.id,policyVersion:a.policy_version,electionYear:a.election_year,electionType:a.election_type,jurisdiction:a.jurisdiction,
  qualifyingEventId:a.qualifying_event_id??null,
  qualifyingEventLabel:policy&&policy.version===a.policy_version?policy.rules.qualifyingEvents.find(e=>e.id===a.qualifying_event_id)?.label??null:null,
  validUntil:policy&&policy.version===a.policy_version?eligibilityValidUntil(policy.rules,a.reviewed_at):null,
  eligibilityCurrent:!!policy&&applicationMeetsPolicy(a,policy.version,policy.rules,policy.checked_at),
  status:a.status,participation:a.participation,residency:a.residency,
  participationReason:a.participation_reason,residencyReason:a.residency_reason,
  reviewedAt:a.reviewed_at,expiresAt:a.expires_at,revision:a.revision,
}:null;
const mutable=(a:any)=>["draft","submitted"].includes(a.status);
function activePolicy(policy:Awaited<ReturnType<typeof currentEligibilityPolicy>>){
  assert(policy.active,409,"This eligibility policy is not currently effective. Intake and admission are unavailable.");
}
function assertEvidenceFreePolicy(policy:Awaited<ReturnType<typeof currentEligibilityPolicy>>){
  assert(evidenceFreePolicy(policy.rules,policy.checked_at),503,intakeUnavailable);
}
/** Use after locking the current policy and application, before any mutation. */
async function assertEvidenceFreeApplication(a:any,policy:Awaited<ReturnType<typeof currentEligibilityPolicy>>,c:PoolClient){
  assertEvidenceFreePolicy(policy);
  assert(a.policy_version===policy.version,409,"The policy changed. Withdraw and apply under the current policy.");
  assert(a.election_year===null&&a.election_type===null&&!a.qualifying_event_id&&!a.jurisdiction,
    503,"Applications containing source-record details remain unavailable for ordinary review.");
  const sourceRows=await query("SELECT 1 FROM eligibility_sources WHERE application_id=$1 LIMIT 1",[a.id],c);
  assert(!sourceRows.length,503,"Applications with source-evidence records remain unavailable for ordinary review.");
}
const evidenceFreeCaseSql=`a.election_year IS NULL AND a.election_type IS NULL AND a.qualifying_event_id IS NULL
  AND a.jurisdiction='' AND NOT EXISTS(SELECT 1 FROM eligibility_sources s WHERE s.application_id=a.id)`;
async function application(id:string,c?:PoolClient){
  const [a]=await query("SELECT * FROM eligibility_applications WHERE id=$1 FOR UPDATE",[id],c);
  assert(a,404,"Application not found.");return a;
}
async function applicant(who:Actor|null){
  requireActor(who);assert(who.status==="active",403,"This account is restricted.");
  assert(who.emailVerified,403,"Verify your email before providing eligibility evidence.");
  // Preview subjects cannot apply even through direct calls to this service.
  const [grant]=await query("SELECT id FROM development_preview_grants WHERE user_id=$1",[who.id]);
  assert(!grant,403,"The read-only preview cannot apply for membership.");
  return who;
}
async function sources(id:string,c?:PoolClient){
  return query("SELECT id,category,content_type AS \"contentType\",state,expires_at AS \"expiresAt\" FROM eligibility_sources WHERE application_id=$1 AND state<>'deleted'",[id],c);
}
async function removeSource(key:string){
  if(portableKey(key))await removePortable(key);else await eligibilityStore.remove(key);
}
async function readSource(row:any){
  return portableKey(row.object_key)?readPortable(row.object_key,row.sealed_sha256,row.sealed_bytes):eligibilityStore.read(row.object_key);
}
async function assigned(who:Actor,id:string,c?:PoolClient){
  privileged(who,"owner","administrator");
  const [grant]=await query("SELECT 1 FROM eligibility_review_assignments WHERE application_id=$1 AND reviewer_id=$2 AND revoked_at IS NULL"+(c?" FOR SHARE":""),[id,who.id],c);
  assert(grant,403,"This case has not been assigned to this reviewer.");
}
/** Called inside a locked application transaction. Fail closed if storage deletion fails. */
async function erase(a:any,c:PoolClient){
  const rows=await query("SELECT * FROM eligibility_sources WHERE application_id=$1 FOR UPDATE",[a.id],c);
  for(const r of rows){
    // Deterministic final key also covers a storage write followed by a failed DB commit.
    await removeSource(r.object_key||sealedKey(r.staging_key));
    await removeSource(r.staging_key);
    // Keep only a short-lived cleanup tombstone for an upload URL still in flight.
    await query("UPDATE eligibility_sources SET state='deleted',object_key=NULL,sealed_sha256=NULL,sealed_bytes=NULL WHERE id=$1",[r.id],c);
  }
  await query("UPDATE eligibility_applications SET jurisdiction='' WHERE id=$1",[a.id],c);
}
export async function eraseEligibilityForAccount(userId:string,c:PoolClient){
  const rows=await query("SELECT * FROM eligibility_applications WHERE user_id=$1 FOR UPDATE",[userId],c);
  for(const a of rows)await erase(a,c);
}
export async function expireEligibilitySources(){
  // Every application/evidence read also invokes this. The worker retries deletion
  // on failure; expired files are denied even before physical deletion succeeds.
  const rows=await query(`SELECT id FROM eligibility_applications WHERE expires_at<=now()
    AND status IN('draft','submitted') ORDER BY expires_at LIMIT 50`);
  for(const r of rows)await transaction(async c=>{
    const a=await application(r.id,c);
    if(!mutable(a))return;
    await erase(a,c);
    await query("UPDATE eligibility_applications SET status='expired',revision=revision+1 WHERE id=$1",[a.id],c);
    await audit(null,"eligibility-expired",a.id,{},c);
  });
  const tombstones=await query(`SELECT s.* FROM eligibility_sources s JOIN eligibility_applications a ON a.id=s.application_id
    WHERE s.state='deleted' OR (s.upload_expires_at<now() AND (s.state='pending' OR s.staging_key NOT LIKE 'portable/%'))
    ORDER BY CASE WHEN s.state IN ('pending','deleted') THEN 0 ELSE 1 END,s.upload_expires_at,s.id LIMIT 100`);
  for(const candidate of tombstones)await transaction(async c=>{
    await query("SELECT id FROM eligibility_applications WHERE id=$1 FOR UPDATE",[candidate.application_id],c);
    const [s]=await query("SELECT * FROM eligibility_sources WHERE id=$1 FOR UPDATE",[candidate.id],c);
    if(!s)return;
    const expired=new Date(s.upload_expires_at).getTime()<Date.now();
    if(s.state!=="deleted"&&!expired)return;
    await removeSource(s.staging_key);
    if(s.state==="pending"&&expired)await removeSource(sealedKey(s.staging_key));
    if(["deleted","pending"].includes(s.state)&&expired){
      // Storage deletion succeeded first. Retain a durable portable tombstone
      // through the DB trigger before removing the transient upload row.
      if(s.state==="pending"&&portableKey(s.staging_key))
        await query("UPDATE eligibility_sources SET state='deleted',object_key=NULL,sealed_sha256=NULL,sealed_bytes=NULL WHERE id=$1",[s.id],c);
      await query("DELETE FROM eligibility_sources WHERE id=$1",[s.id],c);
    }
  });
  const detached=await query(`SELECT j.source_id,j.upload_expires_at,s.state,s.application_id
    FROM eligibility_upload_cleanup j LEFT JOIN eligibility_sources s ON s.id=j.source_id
    WHERE j.upload_expires_at<now() ORDER BY j.upload_expires_at LIMIT 100`);
  for(const j of detached){
    // Wait out the signed PUT window before the final sweep. Native signed
    // uploads are short-lived; a safety margin covers requests finishing late.
    await eligibilityStore.remove(`eligibility/${j.source_id}/incoming`);
    if(!j.state||j.state==="deleted")await eligibilityStore.remove(`eligibility/${j.source_id}/sealed`);
    if(new Date(j.upload_expires_at).getTime()+120000<Date.now())
      await query("DELETE FROM eligibility_upload_cleanup WHERE source_id=$1",[j.source_id]);
  }
}
export async function eligibilityAction(who:Actor|null,action:string,id:string,value:any){
  if(!action.startsWith(base))return null;
  const operation=action.slice(base.length);
  const policy=await currentEligibilityPolicy();
  const fixture=await isolatedEligibilityFixture(),noEvidence=evidenceFreePolicy(policy.rules,policy.checked_at);
  const retention={
    accessDays:30,
    text:noEvidence&&!fixture?"This policy requires no source documents. The application records your consent and review outcome only. A verified email, assigned human review and separate administrator approval remain required. Draft applications expire after 30 days; withdrawal ends eligibility and returns membership to pending. Source-document uploads and reads remain unavailable.":"Ordinary source-evidence intake is closed. Only isolated disposable automated fixtures may exercise fictional evidence workflows. Source access expires within 30 days. Final decisions and withdrawal delete active source evidence before completion; expiration cleanup retries while awake and at startup. This does not guarantee physical deletion from all provider copies or backups during prolonged outages. Operational privacy and retention requirements remain unresolved.",
    syntheticOnly:fixture,
    intakeAvailable:fixture||noEvidence,
    evidenceIntakeAvailable:fixture,
    unavailableReason:intakeUnavailable,
  };
  if(operation==="policy")return {ok:true,data:{policy,retention,reasons}};
  requireActor(who);
  if(!["mine","withdraw"].includes(operation))assert(who.status==="active",403,"This account is restricted.");
  // Reject before parsing/storing applicant details, authorizing uploads or
  // running any source-storage operation. Withdrawal/cleanup are not intake.
  if(["upload","confirm"].includes(operation))await assertEligibilityIntake();
  if(!fixture&&["start","submit","review","assign","appeal","appeal-review"].includes(operation))assertEvidenceFreePolicy(policy);
  await expireEligibilitySources();
  if(operation==="mine"){
    const [a]=await query("SELECT * FROM eligibility_applications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1",[who.id]);
    return {ok:true,data:{policy,retention,reasons,emailVerified:who.emailVerified,application:safeApplication(a,policy),sources:a?await sources(a.id):[],
      appeals:a?await query("SELECT id,reason,state,requested_at,resolved_at FROM eligibility_review_appeals WHERE application_id=$1",[a.id]):[]}};
  }
  if(operation==="start"){
    await applicant(who);
    const input=z.object({policyVersion:z.number().int(),qualifyingEventId:z.string().min(1).max(64).optional(),electionYear:z.number().int().optional(),electionType:z.enum(["primary","runoff"]).optional(),
      party:z.string().trim().min(2).max(100).optional(),actualParticipation:z.literal(true).optional(),consent:z.literal(true),
      ownRecords:z.literal(true).optional(),redacted:z.literal(true).optional(),jurisdiction:z.string().trim().min(2).max(100).optional()}).strict().parse(value);
    assert(input.policyVersion===policy.version,409,"The eligibility policy changed. Read it before applying.");
    activePolicy(policy);
    if(policy.rules.participationRequired||policy.rules.residencyRequired)
      assert(input.ownRecords&&input.redacted,400,"Confirm ownership and redaction of the required records.");
    else if(!fixture)assert(input.ownRecords===undefined&&input.redacted===undefined,400,"This policy requires no records. Submit only membership-review consent.");
    let event:ReturnType<typeof qualifyingEventForClaim>=null;
    try{event=qualifyingEventForClaim(policy.rules,input);}catch(error){assert(false,400,(error as Error).message);}
    await throttle(`eligibility-start:${who.id}`,8,86400);
    const applicationId=uid();
    await transaction(async c=>{
      const lockedPolicy=await currentEligibilityPolicy(c,true);
      assert(lockedPolicy.version===input.policyVersion,409,"Policy changed. Read the current requirements.");
      activePolicy(lockedPolicy);
      if(!fixture)assertEvidenceFreePolicy(lockedPolicy);
      // A membership-row lock serializes starts, review, withdrawal and approval.
      await query("SELECT user_id FROM membership WHERE user_id=$1 FOR UPDATE",[who.id],c);
      const live=await query("SELECT id FROM eligibility_applications WHERE user_id=$1 AND status IN('draft','submitted')",[who.id],c);
      assert(!live.length,409,"An application is already active. Withdraw it before starting another.");
      await query(`INSERT INTO eligibility_applications(id,user_id,policy_version,election_year,election_type,jurisdiction,qualifying_event_id)
        VALUES($1,$2,$3,$4,$5,$6,$7)`,[applicationId,who.id,policy.version,event?.legacyElection?.year??null,event?.legacyElection?.type??null,event?input.jurisdiction:"",event?.id??null],c);
      await query("UPDATE membership SET access_approval='pending' WHERE user_id=$1",[who.id],c);
      await audit(who.id,"eligibility-consented",applicationId,{policyVersion:policy.version},c);
    });
    return {ok:true,message:noEvidence?"Membership application started without source documents. Assigned human review and separate administrator approval are still required.":"Private application started. Evidence and human review are still required.",data:{id:applicationId}};
  }
  if(operation==="upload"){
    await applicant(who);
    const v=z.object({category:z.enum(["participation","residency"]),contentType:z.enum(["image/png","image/jpeg","image/webp"]),size:z.number().int().min(1).max(3145728)}).strict().parse(value);
    const sourceId=uid(),portable=portableConfigured();
    const key=portable?portableSourceKey(id,sourceId):`eligibility/${sourceId}/incoming`;
    if(portable)await portableStore();
    await transaction(async c=>{
      const lockedPolicy=await currentEligibilityPolicy(c,true);
      activePolicy(lockedPolicy);
      const a=await application(id,c);assert(a.user_id===who.id,404,"Application not found.");
      assert(a.status==="draft"&&new Date(a.expires_at)>new Date(),409,"This application cannot receive evidence.");
      assert(a.policy_version===lockedPolicy.version,409,"The policy changed. Withdraw and apply under the current policy.");
      assert(v.category==="participation"?lockedPolicy.rules.participationRequired:lockedPolicy.rules.residencyRequired,400,"This policy does not require that evidence. Do not supply unnecessary records.");
      const old=await query("SELECT id FROM eligibility_sources WHERE application_id=$1 AND category=$2",[id,v.category],c);
      assert(!old.length,409,"Evidence already exists for this requirement. Withdraw and start a corrected application to replace it.");
      await query(`INSERT INTO eligibility_sources(id,application_id,category,content_type,size,staging_key,upload_expires_at,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,now()+interval '60 seconds',$7)`,[sourceId,id,v.category,v.contentType,v.size,key,a.expires_at],c);
      if(!portable)await query("INSERT INTO eligibility_upload_cleanup(source_id,upload_expires_at) VALUES($1,now()+interval '60 seconds')",[sourceId],c);
    });
    const uploadURL=portable?await portableUploadUrl(key):await eligibilityStore.uploadUrl(key);
    return {ok:true,data:{sourceId,uploadURL}};
  }
  if(operation==="confirm"){
    await applicant(who);
    await transaction(async c=>{
      const a=await application(id,c);assert(a.user_id===who.id,404,"Application not found.");
      assert(a.status==="draft"&&new Date(a.expires_at)>new Date(),409,"This application cannot receive evidence.");
      const [s]=await query("SELECT * FROM eligibility_sources WHERE id=$1 AND application_id=$2 FOR UPDATE",[z.string().uuid().parse(value.sourceId),id],c);
      assert(s,409,"Pending evidence not found.");
      const lockedPolicy=await currentEligibilityPolicy(c,true);
      activePolicy(lockedPolicy);
      assert(a.policy_version===lockedPolicy.version,409,"The policy changed. Withdraw and apply again.");
      if(portableKey(s.staging_key)){
        assert(s.state==="ready"&&s.object_key===sealedKey(s.staging_key),409,"Complete the authenticated upload first.");
        const data=await readSource(s);data.fill(0);
        return;
      }
      assert(s.state==="pending",409,"Pending evidence not found.");
      const key=sealedKey(s.staging_key);
      await eligibilityStore.seal(s.staging_key,key,s.size,s.content_type);
      await query("UPDATE eligibility_sources SET state='ready',object_key=$2 WHERE id=$1",[s.id,key],c);
    });
    return {ok:true,message:"Redacted evidence stored privately. No membership approval was granted."};
  }
  if(operation==="submit"||operation==="withdraw"){
    if(operation==="submit")await applicant(who);
    await transaction(async c=>{
      const lockedPolicy=await currentEligibilityPolicy(c,true);
      await query("SELECT user_id FROM membership WHERE user_id=$1 FOR UPDATE",[who.id],c);
      const a=await application(id,c);assert(a.user_id===who.id,404,"Application not found.");
      if(operation==="withdraw"){
        assert(a.status!=="withdrawn",409,"This application was already withdrawn.");
        await erase(a,c);
        await query("UPDATE eligibility_applications SET status='withdrawn',revision=revision+1 WHERE id=$1",[id],c);
        await query("UPDATE membership SET access_approval='pending' WHERE user_id=$1",[who.id],c);
      }else{
        if(!fixture)await assertEvidenceFreeApplication(a,lockedPolicy,c);
        activePolicy(lockedPolicy);
        assert(a.status==="draft"&&a.policy_version===lockedPolicy.version&&new Date(a.expires_at)>new Date(),409,"Application is expired or the policy changed. Withdraw and apply under the current policy.");
        const files=await sources(id,c);
        for(const kind of ["participation","residency"] as const)
          if(kind==="participation"?lockedPolicy.rules.participationRequired:lockedPolicy.rules.residencyRequired)
            assert(files.some(s=>s.category===kind&&s.state==="ready"),409,`Redacted ${kind} evidence is required; a declaration alone is insufficient.`);
        await query("UPDATE eligibility_applications SET status='submitted',revision=revision+1 WHERE id=$1",[id],c);
      }
      await audit(who.id,`eligibility-${operation}`,id,{},c);
    });
    return {ok:true,message:operation==="withdraw"?"Application withdrawn and uploaded source evidence deleted.":"Submitted for private human review. Membership remains pending."};
  }
  if(operation==="appeal"){
    await applicant(who);
    const v=z.object({reason:z.enum(["record-error","procedure","other"])}).strict().parse(value);
    await transaction(async c=>{
      const lockedPolicy=await currentEligibilityPolicy(c,true);
      const a=await application(id,c);assert(a.user_id===who.id,404,"Application not found.");
      if(!fixture)await assertEvidenceFreeApplication(a,lockedPolicy,c);
      assert(a.status==="denied",409,"Only a denied decision can be appealed.");
      const [decision]=await query("SELECT id FROM eligibility_review_decisions WHERE application_id=$1 AND decision='denied' ORDER BY application_revision DESC LIMIT 1",[id],c);
      assert(decision,409,"A recorded decision is required.");
      const inserted=await query("INSERT INTO eligibility_review_appeals(id,decision_id,application_id,reason) VALUES($1,$2,$3,$4) ON CONFLICT(decision_id) DO NOTHING RETURNING id",[uid(),decision.id,id,v.reason],c);
      assert(inserted.length,409,"An appeal already exists for this decision.");
      await audit(who.id,"eligibility-appealed",id,{},c);
    });
    return {ok:true,message:"Appeal recorded. No eligibility or membership approval was granted."};
  }
  privileged(who,"owner","administrator");
  if(operation==="assignments"){
    privileged(who,"owner");
    return transaction(async c=>{
    const lockedPolicy=await currentEligibilityPolicy(c,true);
    if(!fixture)assertEvidenceFreePolicy(lockedPolicy);
    const items=await query(`SELECT a.id,a.status,coalesce((SELECT jsonb_agg(r.reviewer_id ORDER BY r.reviewer_id)
      FROM eligibility_review_assignments r WHERE r.application_id=a.id AND r.revoked_at IS NULL),'[]'::jsonb) AS reviewers
      FROM eligibility_applications a
      WHERE (a.status IN('draft','submitted','denied') OR EXISTS(SELECT 1 FROM eligibility_review_assignments r WHERE r.application_id=a.id AND r.revoked_at IS NULL))
      AND ($1::boolean OR (a.policy_version=$2 AND ${evidenceFreeCaseSql}))
      ORDER BY a.created_at DESC LIMIT 100`,[fixture,lockedPolicy.version],c);
    const reviewers=await query('SELECT u.id,u.name FROM membership m JOIN "user" u ON u.id=m.user_id WHERE m.status=\'active\' AND u."twoFactorEnabled" IS TRUE AND m.roles && ARRAY[\'owner\',\'administrator\']::text[] ORDER BY u.name,u.id LIMIT 100',[],c);
    return {ok:true,data:{items,reviewers}};
    });
  }
  if(operation==="assign"){
    privileged(who,"owner");
    const v=z.object({reviewerId:z.string().min(1).max(128),assigned:z.boolean()}).strict().parse(value);
    await transaction(async c=>{
      const lockedPolicy=await currentEligibilityPolicy(c,true);
      const a=await application(id,c);
      if(!fixture)await assertEvidenceFreeApplication(a,lockedPolicy,c);
      assert(a.user_id!==v.reviewerId,403,"Self-review is not allowed.");
      if(v.assigned){
        const [target]=await query('SELECT m.roles,m.status,u."twoFactorEnabled" FROM membership m JOIN "user" u ON u.id=m.user_id WHERE m.user_id=$1',[v.reviewerId],c);
        assert(target&&target.status==="active"&&target.twoFactorEnabled&&target.roles.some((role:string)=>["owner","administrator"].includes(role)),403,"Assign an active MFA-enrolled reviewer.");
        await query(`INSERT INTO eligibility_review_assignments(application_id,reviewer_id,assigned_by)
          VALUES($1,$2,$3) ON CONFLICT(application_id,reviewer_id) DO UPDATE SET assigned_by=$3,assigned_at=now(),revoked_at=NULL`,[id,v.reviewerId,who.id],c);
      }else{
        await query("UPDATE eligibility_review_assignments SET revoked_at=coalesce(revoked_at,now()) WHERE application_id=$1 AND reviewer_id=$2",[id,v.reviewerId],c);
      }
      await audit(who.id,v.assigned?"eligibility-reviewer-assigned":"eligibility-reviewer-revoked",id,{reviewerId:v.reviewerId},c);
    });
    return {ok:true,message:"Case assignment updated. No evidence or admission permission was otherwise granted."};
  }
  if(operation==="appeal-review"){
    const v=z.object({resolution:z.enum(["upheld","reopened"])}).strict().parse(value);
    await transaction(async c=>{
      const lockedPolicy=await currentEligibilityPolicy(c,true);
      const a=await application(id,c);await assigned(who,id,c);
      if(!fixture)await assertEvidenceFreeApplication(a,lockedPolicy,c);
      const [appeal]=await query(`SELECT r.*,d.reviewer_id AS original_reviewer FROM eligibility_review_appeals r
        JOIN eligibility_review_decisions d ON d.id=r.decision_id WHERE r.application_id=$1 AND r.state='pending' FOR UPDATE OF r`,[id],c);
      assert(appeal&&a.status==="denied"&&a.user_id!==who.id&&appeal.original_reviewer!==who.id,403,"An independent assigned reviewer must resolve a pending appeal.");
      await query("UPDATE eligibility_review_appeals SET state=$2,resolved_by=$3,resolved_at=now() WHERE id=$1",[appeal.id,v.resolution,who.id],c);
      if(v.resolution==="reopened")await query("UPDATE eligibility_applications SET status='correction',revision=revision+1 WHERE id=$1",[id],c);
      await audit(who.id,"eligibility-appeal-resolved",id,{resolution:v.resolution},c);
    });
    return {ok:true,message:"Appeal resolved. A reopened application requires new review; deleted evidence stays deleted."};
  }
  if(operation==="queue"){
    // Only this dedicated eligibility workspace receives minimal outcomes.
    const items=await query(`SELECT a.* FROM eligibility_applications a
      WHERE EXISTS(SELECT 1 FROM eligibility_review_assignments r WHERE r.application_id=a.id AND r.reviewer_id=$1 AND r.revoked_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM eligibility_applications newer WHERE newer.user_id=a.user_id AND newer.created_at>a.created_at)
      AND ($2::boolean OR ($3::boolean AND a.policy_version=$4 AND ${evidenceFreeCaseSql}))
      ORDER BY a.created_at DESC LIMIT 100`,[who.id,fixture,noEvidence,policy.version]);
    return {ok:true,data:{policy,retention,reasons,items:items.map(a=>({...safeApplication(a,policy),applicantId:a.user_id}))}};
  }
  if(operation==="inspect"){
    return transaction(async c=>{
      const lockedPolicy=await currentEligibilityPolicy(c,true);
      const a=await application(id,c);await assigned(who,id,c);
      if(!fixture)await assertEvidenceFreeApplication(a,lockedPolicy,c);
      const appeals=await query(`SELECT r.id,r.reason,r.state,r.requested_at,r.resolved_at,
        (r.state='pending' AND d.reviewer_id<>$2 AND a.user_id<>$2 AND a.status='denied') AS "canResolve"
        FROM eligibility_review_appeals r JOIN eligibility_review_decisions d ON d.id=r.decision_id
        JOIN eligibility_applications a ON a.id=r.application_id WHERE r.application_id=$1`,[id,who.id],c);
      await audit(who.id,"eligibility-inspected",id,{},c);
      return {ok:true,data:{application:safeApplication(a,policy),sources:await sources(id,c),appeals,policy,reasons}};
    });
  }
  if(operation==="review"){
    const v=z.object({revision:z.number().int(),participation:z.enum(["accepted","denied","correction"]),residency:z.enum(["accepted","denied","correction"]),
      participationReason:z.enum(["accepted","missing","participation","mismatch","redaction","policy"]),residencyReason:z.enum(["accepted","missing","residency","mismatch","redaction","policy"])}).strict().parse(value);
    await transaction(async c=>{
      const lockedPolicy=await currentEligibilityPolicy(c,true);
      activePolicy(lockedPolicy);
      const [target]=await query("SELECT user_id FROM eligibility_applications WHERE id=$1",[id],c);
      assert(target&&target.user_id!==who.id,403,"Review another applicant's records; self-review is not allowed.");
      const [member]=await query('SELECT m.*,u."emailVerified" FROM membership m JOIN "user" u ON u.id=m.user_id WHERE m.user_id=$1 FOR UPDATE OF m',[target.user_id],c);
      const a=await application(id,c);await assigned(who,id,c);
      if(!fixture)await assertEvidenceFreeApplication(a,lockedPolicy,c);
      assert(a.status==="submitted"&&a.revision===v.revision&&a.policy_version===lockedPolicy.version&&new Date(a.expires_at)>new Date(),409,"Application changed, expired or belongs to an earlier policy. Ask for a new application.");
      assert(member.emailVerified&&member.status==="active",409,"The applicant must have verified email and an unrestricted account.");
      const files=await sources(id,c);
      // A reviewer cannot invent a requirement disabled by this exact policy
      // version. Preserve the request shape for older clients, but record an
      // explicit not-required reason instead of claiming nonexistent evidence.
      const outcomes={
        participation:lockedPolicy.rules.participationRequired?v.participation:"accepted" as const,
        participationReason:lockedPolicy.rules.participationRequired?v.participationReason:"not-required" as const,
        residency:lockedPolicy.rules.residencyRequired?v.residency:"accepted" as const,
        residencyReason:lockedPolicy.rules.residencyRequired?v.residencyReason:"not-required" as const,
      };
      for(const kind of ["participation","residency"] as const){
        const required=kind==="participation"?lockedPolicy.rules.participationRequired:lockedPolicy.rules.residencyRequired;
        if(!required)continue;
        assert((outcomes[kind]==="accepted")===(outcomes[`${kind}Reason`]==="accepted"),400,"Choose a reason that matches each decision.");
        if(outcomes[kind]==="accepted")
          assert(files.some(s=>s.category===kind&&s.state==="ready"),409,"Acceptance requires supplied evidence, not a declaration.");
      }
      const status=outcomes.participation==="denied"||outcomes.residency==="denied"?"denied":outcomes.participation==="correction"||outcomes.residency==="correction"?"correction":"accepted";
      if(status==="accepted")assert(applicationMeetsPolicy({...a,status,reviewer:who.id,reviewed_at:lockedPolicy.checked_at,
        participation:outcomes.participation,residency:outcomes.residency},lockedPolicy.version,lockedPolicy.rules,lockedPolicy.checked_at),
        409,"The application's qualifying event or current policy requirements are not satisfied.");
      await erase(a,c);
      await query("INSERT INTO eligibility_review_decisions(id,application_id,application_revision,policy_version,reviewer_id,decision,reason_codes) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [uid(),id,a.revision,a.policy_version,who.id,status,JSON.stringify({participation:outcomes.participationReason,residency:outcomes.residencyReason})],c);
      await query(`UPDATE eligibility_applications SET status=$2,participation=$3,residency=$4,participation_reason=$5,
        residency_reason=$6,reviewer=$7,reviewed_at=now(),revision=revision+1 WHERE id=$1`,
      [id,status,outcomes.participation,outcomes.residency,reasons[outcomes.participationReason],reasons[outcomes.residencyReason],who.id],c);
      await query("UPDATE membership SET access_approval='pending' WHERE user_id=$1",[a.user_id],c);
      await audit(who.id,"eligibility-reviewed",id,{policyVersion:a.policy_version,participation:outcomes.participation,residency:outcomes.residency},c);
    });
    return {ok:true,message:noEvidence?"Human review saved. No source documents were collected. Membership approval is a separate administrator action; the community stays closed.":"Human review saved and source evidence deleted. Membership approval is a separate administrator action; the community stays closed."};
  }
  if(operation==="policy-update"){
    privileged(who,"owner");
    const v=z.object({version:z.number().int(),rules:eligibilityRules,reason:z.string().trim().min(10).max(300),acknowledgeInvalidation:z.literal(true)}).strict().parse(value);
    await transaction(async c=>{
      await query("LOCK TABLE eligibility_policies IN EXCLUSIVE MODE",[],c);
      const current=await currentEligibilityPolicy(c);
      assert(current.version===v.version,409,"Policy changed. Reload before saving.");
      await query("INSERT INTO eligibility_policies(version,rules,changed_by,reason) VALUES($1,$2,$3,$4)",[current.version+1,JSON.stringify(v.rules),who.id,v.reason],c);
      await audit(who.id,"eligibility-policy-changed",String(current.version+1),{previousVersion:current.version},c);
    });
    return {ok:true,message:"New policy version saved. Earlier applications and approvals do not establish eligibility under it. The community remains closed."};
  }
  assert(false,400,"Unknown eligibility action.");
}
export const eligibilityRouter=Router();
eligibilityRouter.put("/eligibility/evidence-upload/:id",async(req,res)=>{
  await assertEligibilityIntake();
  const who=await applicant(await actor(req));
  const sourceId=z.string().uuid().parse(req.params.id);
  const [initial]=await query(`SELECT s.*,a.user_id,a.status AS application_status FROM eligibility_sources s JOIN eligibility_applications a ON a.id=s.application_id WHERE s.id=$1`,[sourceId]);
  assert(initial&&initial.user_id===who.id&&portableKey(initial.staging_key),404,"Upload not found.");
  assert(initial.application_status==="draft"&&["pending","ready"].includes(initial.state)&&new Date(initial.expires_at)>new Date()&&new Date(initial.upload_expires_at)>new Date(),409,"Upload is no longer available.");
  assert(req.get("content-type")===initial.content_type,400,"Evidence content type does not match.");
  const chunks:Buffer[]=[];let size=0;
  const timer=setTimeout(()=>req.destroy(),15000);
  try{
    for await(const chunk of req){size+=chunk.length;assert(size<=initial.size&&size<=3145728,413,"Evidence exceeds the safe size limit.");chunks.push(Buffer.from(chunk));}
  }finally{clearTimeout(timer);}
  const raw=Buffer.concat(chunks,size);
  let cleaned:Buffer|undefined;
  try{
    cleaned=await cleanEvidenceImage(raw,initial.size,initial.content_type);
    const current=await applicant(await actor(req));assert(current.id===who.id,403,"The upload session changed.");
    await transaction(async c=>{
      const policy=await currentEligibilityPolicy(c,true),a=await application(initial.application_id,c);
      activePolicy(policy);
      assert(a.user_id===current.id&&a.status==="draft"&&a.policy_version===policy.version&&new Date(a.expires_at)>new Date(),409,"This application cannot receive evidence.");
      const [s]=await query("SELECT * FROM eligibility_sources WHERE id=$1 AND application_id=$2 FOR UPDATE",[sourceId,a.id],c);
      assert(s&&s.staging_key===initial.staging_key&&["pending","ready"].includes(s.state)&&new Date(s.upload_expires_at)>new Date(),409,"Upload is no longer available.");
      const key=sealedKey(s.staging_key),saved=await sealPortable(key,cleaned!);
      if(s.state==="ready")assert(s.object_key===key&&s.sealed_sha256===saved.sha256&&s.sealed_bytes===saved.bytes,409,"Sealed evidence cannot be replaced.");
      else{
        await query("UPDATE eligibility_sources SET state='ready',object_key=$2,sealed_sha256=$3,sealed_bytes=$4 WHERE id=$1",[s.id,key,saved.sha256,saved.bytes],c);
        await audit(current.id,"eligibility-evidence-sealed",a.id,{},c);
      }
    });
  }finally{raw.fill(0);cleaned?.fill(0);}
  res.status(204).end();
});
eligibilityRouter.get("/eligibility/evidence/:id",async(req,res)=>{
  await assertEligibilityIntake();
  const params=GetEligibilityEvidenceParams.parse(req.params);
  const who=await actor(req);requireActor(who);assert(who.status==="active",403,"This account is restricted.");
  await expireEligibilitySources();
  let retained:Buffer|undefined;
  try{
  const result=await transaction(async c=>{
    const [s]=await query(`SELECT s.*,a.user_id,a.status AS application_status,a.expires_at AS application_expires_at FROM eligibility_sources s
      JOIN eligibility_applications a ON a.id=s.application_id WHERE s.id=$1 FOR UPDATE OF a,s`,[params.id],c);
    assert(s&&s.state==="ready"&&s.object_key&&new Date(s.expires_at)>new Date()&&new Date(s.application_expires_at)>new Date()&&["draft","submitted"].includes(s.application_status),404,"Source evidence is unavailable or deleted.");
    if(s.user_id!==who.id)await assigned(who,s.application_id,c);else await applicant(who);
    // Never redirect to a transferable signed download URL.
    const bytes=await readSource(s);retained=bytes;
    try{
      const expiresAt=Math.min(new Date(s.expires_at).getTime(),new Date(s.application_expires_at).getTime());
      assert(expiresAt>Date.now(),404,"Source evidence is unavailable or deleted.");
      await audit(who.id,"eligibility-evidence-read",s.application_id,{},c);
      return {bytes,contentType:s.content_type,expiresAt};
    }catch(error){bytes.fill(0);throw error;}
  });
  // Commit the authorization/audit transaction before releasing the response.
  // A failed audit commit must never send evidence to the client.
  // Storage or commit latency must not extend the retention deadline.
  assert(result.expiresAt>Date.now(),404,"Source evidence is unavailable or deleted.");
  if(!prepareEvidenceResponse(res,result.bytes))return;
  res.set({"Cache-Control":"private, no-store","Content-Disposition":'inline; filename="redacted-evidence"',
    "X-Robots-Tag":"noindex, nofollow, noarchive","Content-Security-Policy":"default-src 'none'; sandbox"});
  res.type(result.contentType).send(result.bytes);
  }catch(error){retained?.fill(0);throw error;}
});
