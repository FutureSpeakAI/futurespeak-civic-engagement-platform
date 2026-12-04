import {Router,raw} from "express";
import {z} from "zod";
import type {PoolClient} from "pg";
import {actor,requireActor,privileged,type Actor} from "./auth";
import {query,transaction,assert,audit,uid,throttle} from "./database";
import {currentEligibilityPolicy,eligibilityRules} from "./eligibility-policy";
import {eligibilityStore} from "./eligibility-storage";
import {assertEligibilityIntake, isolatedEligibilityFixture, intakeUnavailable} from "./eligibility-intake";
import {GetEligibilityEvidenceParams} from "@workspace/api-zod";
import {evidenceContextFromRow,MAX_EVIDENCE_BYTES} from "./restricted-evidence/contracts";

const base="prelaunch-eligibility-";
const reasons={
  accepted:"The supplied evidence documents this requirement.",
  missing:"Required evidence is missing or unreadable.",
  participation:"The record does not document participation under the configured eligibility policy.",
  residency:"The record does not establish current residence within the municipal city limits.",
  mismatch:"The supplied records need clarification to establish that they concern the applicant.",
  redaction:"Please redact unrelated history, identifiers and sensitive details, then resubmit.",
  policy:"The policy changed. Review the new policy and submit a new application.",
};
export {reasons as eligibilityReasons};
const safeApplication=(a:any)=>a?{
  id:a.id,policyVersion:a.policy_version,electionYear:a.election_year,electionType:a.election_type,jurisdiction:a.jurisdiction,
  status:a.status,participation:a.participation,residency:a.residency,
  participationReason:a.participation_reason,residencyReason:a.residency_reason,
  reviewedAt:a.reviewed_at,expiresAt:a.expires_at,revision:a.revision,
}:null;
const mutable=(a:any)=>["draft","submitted"].includes(a.status);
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
/** Called inside a locked application transaction. Fail closed if storage deletion fails. */
async function erase(a:any,c:PoolClient){
  const rows=await query("SELECT * FROM eligibility_sources WHERE application_id=$1 FOR UPDATE",[a.id],c);
  for(const r of rows){
    // Deterministic final key also covers a storage write followed by a failed DB commit.
    await eligibilityStore.remove(r.object_key||`eligibility/${r.id}/sealed`);
    await eligibilityStore.remove(r.staging_key);
    // Keep only a short-lived cleanup tombstone for an upload URL still in flight.
    await query("UPDATE eligibility_sources SET state='deleted',object_key=NULL WHERE id=$1",[r.id],c);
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
    WHERE s.state='deleted' OR s.upload_expires_at<now() LIMIT 100`);
  for(const candidate of tombstones)await transaction(async c=>{
    await query("SELECT id FROM eligibility_applications WHERE id=$1 FOR UPDATE",[candidate.application_id],c);
    const [s]=await query("SELECT * FROM eligibility_sources WHERE id=$1 FOR UPDATE",[candidate.id],c);
    if(!s)return;
    const expired=new Date(s.upload_expires_at).getTime()<Date.now();
    if(s.state!=="deleted"&&!expired)return;
    await eligibilityStore.remove(s.staging_key);
    if(s.state==="pending"&&expired)await eligibilityStore.remove(`eligibility/${s.id}/sealed`);
    if(["deleted","pending"].includes(s.state)&&expired)
      await query("DELETE FROM eligibility_sources WHERE id=$1",[s.id],c);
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
  const retention={
    accessDays:30,
    text:"Ordinary application and source-evidence intake is closed. Only isolated disposable automated fixtures may exercise fictional evidence workflows. Source access expires within 30 days. Final decisions and withdrawal delete active source evidence before completion; expiration cleanup retries while awake and at startup. This does not guarantee physical deletion from all provider copies or backups during prolonged outages. Operational privacy and retention requirements remain unresolved.",
    syntheticOnly:process.env.NODE_ENV!=="production",
    intakeAvailable:await isolatedEligibilityFixture(),
    unavailableReason:intakeUnavailable,
  };
  if(operation==="policy")return {ok:true,data:{policy,retention,reasons}};
  requireActor(who);
  if(!["mine","withdraw"].includes(operation))assert(who.status==="active",403,"This account is restricted.");
  // Reject before parsing/storing applicant details, authorizing uploads or
  // running any source-storage operation. Withdrawal/cleanup are not intake.
  if(["start","upload","confirm","submit","review"].includes(operation))await assertEligibilityIntake();
  await expireEligibilitySources();
  if(operation==="mine"){
    const [a]=await query("SELECT * FROM eligibility_applications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1",[who.id]);
    return {ok:true,data:{policy,retention,reasons,emailVerified:who.emailVerified,application:safeApplication(a),sources:a?await sources(a.id):[]}};
  }
  if(operation==="start"){
    await applicant(who);
    const input=z.object({policyVersion:z.number().int(),electionYear:z.number().int().optional(),electionType:z.enum(["primary","runoff"]).optional(),
      party:z.string().trim().min(2).max(100).optional(),actualParticipation:z.literal(true).optional(),consent:z.literal(true),
      ownRecords:z.literal(true),redacted:z.literal(true),jurisdiction:z.string().trim().min(2).max(100).optional()}).strict().parse(value);
    assert(input.policyVersion===policy.version,409,"The eligibility policy changed. Read it before applying.");
    if(policy.rules.participationRequired){
      assert(input.electionYear&&policy.rules.years.includes(input.electionYear),400,"That election cycle does not qualify under this policy.");
      assert(input.electionType&&input.party===policy.rules.party&&input.actualParticipation&&input.jurisdiction,400,"Identify participation matching the configured policy and jurisdiction.");
    }
    await throttle(`eligibility-start:${who.id}`,8,86400);
    const applicationId=uid();
    await transaction(async c=>{
      const lockedPolicy=await currentEligibilityPolicy(c,true);
      assert(lockedPolicy.version===input.policyVersion,409,"Policy changed. Read the current requirements.");
      // A membership-row lock serializes starts, review, withdrawal and approval.
      await query("SELECT user_id FROM membership WHERE user_id=$1 FOR UPDATE",[who.id],c);
      const live=await query("SELECT id FROM eligibility_applications WHERE user_id=$1 AND status IN('draft','submitted')",[who.id],c);
      assert(!live.length,409,"An application is already active. Withdraw it before starting another.");
      await query(`INSERT INTO eligibility_applications(id,user_id,policy_version,election_year,election_type,jurisdiction)
        VALUES($1,$2,$3,$4,$5,$6)`,[applicationId,who.id,policy.version,policy.rules.participationRequired?input.electionYear:null,policy.rules.participationRequired?input.electionType:null,policy.rules.participationRequired?input.jurisdiction:""],c);
      await query("UPDATE membership SET access_approval='pending' WHERE user_id=$1",[who.id],c);
      await audit(who.id,"eligibility-consented",applicationId,{policyVersion:policy.version},c);
    });
    return {ok:true,message:"Private application started. Evidence and human review are still required.",data:{id:applicationId}};
  }
  if(operation==="upload"){
    await applicant(who);
    const v=z.object({category:z.enum(["participation","residency"]),contentType:z.enum(["image/png","image/jpeg","image/webp"]),size:z.number().int().min(1).max(3145728)}).strict().parse(value);
    const sourceId=uid(),key=`eligibility/${sourceId}/incoming`;
    await transaction(async c=>{
      const lockedPolicy=await currentEligibilityPolicy(c,true);
      const a=await application(id,c);assert(a.user_id===who.id,404,"Application not found.");
      assert(a.status==="draft"&&new Date(a.expires_at)>new Date(),409,"This application cannot receive evidence.");
      assert(a.policy_version===lockedPolicy.version,409,"The policy changed. Withdraw and apply under the current policy.");
      assert(v.category==="participation"?lockedPolicy.rules.participationRequired:lockedPolicy.rules.residencyRequired,400,"This policy does not require that evidence. Do not supply unnecessary records.");
      const old=await query("SELECT id FROM eligibility_sources WHERE application_id=$1 AND category=$2",[id,v.category],c);
      assert(!old.length,409,"Evidence already exists for this requirement. Withdraw and start a corrected application to replace it.");
      await query(`INSERT INTO eligibility_sources(id,application_id,category,content_type,size,staging_key,upload_expires_at,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,now()+interval '60 seconds',$7)`,[sourceId,id,v.category,v.contentType,v.size,key,a.expires_at],c);
      await query("INSERT INTO eligibility_upload_cleanup(source_id,upload_expires_at) VALUES($1,now()+interval '60 seconds')",[sourceId],c);
    });
    const uploadURL=await eligibilityStore.uploadUrl(key);
    return {ok:true,data:{sourceId,uploadURL}};
  }
  if(operation==="confirm"){
    await applicant(who);
    await transaction(async c=>{
      const lockedPolicy=await currentEligibilityPolicy(c,true);
      const a=await application(id,c);assert(a.user_id===who.id,404,"Application not found.");
      assert(a.status==="draft"&&new Date(a.expires_at)>new Date(),409,"This application cannot receive evidence.");
      assert(a.policy_version===lockedPolicy.version,409,"The policy changed. Withdraw and apply under the current policy.");
      const [s]=await query("SELECT * FROM eligibility_sources WHERE id=$1 AND application_id=$2 FOR UPDATE",[z.string().uuid().parse(value.sourceId),id],c);
      assert(s&&["pending","ready"].includes(s.state),409,"Pending evidence not found.");
      const key=`eligibility/${s.id}/sealed`;
      const receipt=await eligibilityStore.seal(s.staging_key,key,s.size,s.content_type,evidenceContextFromRow({...s,user_id:a.user_id}));
      await query("UPDATE eligibility_sources SET state='ready',object_key=$2 WHERE id=$1",[s.id,key],c);
      await audit(who.id,"eligibility-evidence-sealed",a.id,{sourceId:s.id,sha256:receipt.sha256,bytes:receipt.bytes,keyId:receipt.keyId},c);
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
        assert(a.status==="draft"&&a.policy_version===lockedPolicy.version&&new Date(a.expires_at)>new Date(),409,"Application is expired or the policy changed. Withdraw and apply under the current policy.");
        const files=await sources(id,c);
        for(const kind of ["participation","residency"] as const)
          if(kind==="participation"?policy.rules.participationRequired:policy.rules.residencyRequired)
            assert(files.some(s=>s.category===kind&&s.state==="ready"),409,`Redacted ${kind} evidence is required; a declaration alone is insufficient.`);
        await query("UPDATE eligibility_applications SET status='submitted',revision=revision+1 WHERE id=$1",[id],c);
      }
      await audit(who.id,`eligibility-${operation}`,id,{},c);
    });
    return {ok:true,message:operation==="withdraw"?"Application withdrawn and uploaded source evidence deleted.":"Submitted for private human review. Membership remains pending."};
  }
  privileged(who,"owner","administrator");
  if(operation==="queue"){
    // Only this dedicated eligibility workspace receives minimal outcomes.
    const items=await query(`SELECT a.* FROM eligibility_applications a
      WHERE NOT EXISTS(SELECT 1 FROM eligibility_applications newer WHERE newer.user_id=a.user_id AND newer.created_at>a.created_at)
      ORDER BY a.created_at DESC LIMIT 100`);
    return {ok:true,data:{policy,retention,reasons,items:items.map(a=>({...safeApplication(a),applicantId:a.user_id}))}};
  }
  if(operation==="inspect"){
    const [a]=await query("SELECT * FROM eligibility_applications WHERE id=$1",[id]);assert(a,404,"Application not found.");
    await audit(who.id,"eligibility-inspected",id);
    return {ok:true,data:{application:safeApplication(a),sources:await sources(id),policy,reasons}};
  }
  if(operation==="review"){
    const v=z.object({revision:z.number().int(),participation:z.enum(["accepted","denied","correction"]),residency:z.enum(["accepted","denied","correction"]),
      participationReason:z.enum(["accepted","missing","participation","mismatch","redaction","policy"]),residencyReason:z.enum(["accepted","missing","residency","mismatch","redaction","policy"])}).strict().parse(value);
    await transaction(async c=>{
      const lockedPolicy=await currentEligibilityPolicy(c,true);
      const [target]=await query("SELECT user_id FROM eligibility_applications WHERE id=$1",[id],c);
      assert(target&&target.user_id!==who.id,403,"Review another applicant's records; self-review is not allowed.");
      const [member]=await query('SELECT m.*,u."emailVerified" FROM membership m JOIN "user" u ON u.id=m.user_id WHERE m.user_id=$1 FOR UPDATE OF m',[target.user_id],c);
      const a=await application(id,c);
      assert(a.status==="submitted"&&a.revision===v.revision&&a.policy_version===lockedPolicy.version&&new Date(a.expires_at)>new Date(),409,"Application changed, expired or belongs to an earlier policy. Ask for a new application.");
      assert(member.emailVerified&&member.status==="active",409,"The applicant must have verified email and an unrestricted account.");
      const files=await sources(id,c);
      for(const kind of ["participation","residency"] as const){
        assert((v[kind]==="accepted")===(v[`${kind}Reason`]==="accepted"),400,"Choose a reason that matches each decision.");
        if(v[kind]==="accepted"&&(kind==="participation"?policy.rules.participationRequired:policy.rules.residencyRequired))
          assert(files.some(s=>s.category===kind&&s.state==="ready"),409,"Acceptance requires supplied evidence, not a declaration.");
      }
      const status=v.participation==="denied"||v.residency==="denied"?"denied":v.participation==="correction"||v.residency==="correction"?"correction":"accepted";
      await erase(a,c);
      await query(`UPDATE eligibility_applications SET status=$2,participation=$3,residency=$4,participation_reason=$5,
        residency_reason=$6,reviewer=$7,reviewed_at=now(),revision=revision+1 WHERE id=$1`,
      [id,status,v.participation,v.residency,reasons[v.participationReason],reasons[v.residencyReason],who.id],c);
      await query("UPDATE membership SET access_approval='pending' WHERE user_id=$1",[a.user_id],c);
      await audit(who.id,"eligibility-reviewed",id,{policyVersion:a.policy_version,participation:v.participation,residency:v.residency},c);
    });
    return {ok:true,message:"Separate decisions saved and source evidence deleted. Membership approval is a separate administrator action; the community stays closed."};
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
// Authenticate, check purpose/expiry and the hard intake lock BEFORE parsing bytes.
// No bearer upload token or transferable object URL is issued.
eligibilityRouter.put("/eligibility/evidence/:id/upload",async(req,res,next)=>{
  await assertEligibilityIntake();
  const who=await applicant(await actor(req));
  const id=z.string().uuid().parse(req.params.id);
  const [s]=await query(`SELECT s.*,a.user_id,a.status AS application_status,a.expires_at AS application_expires_at
    FROM eligibility_sources s JOIN eligibility_applications a ON a.id=s.application_id WHERE s.id=$1`,[id]);
  assert(s&&s.user_id===who.id,404,"Evidence upload not found.");
  assert(s.state==="pending"&&s.application_status==="draft"&&new Date(s.upload_expires_at)>new Date()&&
    new Date(s.expires_at)>new Date()&&new Date(s.application_expires_at)>new Date(),409,"This evidence upload has expired or is unavailable.");
  assert(req.get("content-type")===s.content_type&&!req.get("content-encoding"),400,"Use the declared evidence image type without transport compression.");
  const length=req.get("content-length");
  if(length!==undefined)assert(/^\d+$/.test(length)&&Number(length)===s.size,400,"Evidence size does not match its declaration.");
  res.locals.evidenceSourceId=id;
  next();
},raw({type:()=>true,limit:MAX_EVIDENCE_BYTES,inflate:false}),async(req,res)=>{
  // Recheck current actor and locked rows after the bounded body has arrived.
  await assertEligibilityIntake();
  const who=await applicant(await actor(req));
  await transaction(async c=>{
    const policy=await currentEligibilityPolicy(c,true);
    const [s]=await query(`SELECT s.*,a.user_id,a.status AS application_status,a.policy_version,a.expires_at AS application_expires_at
      FROM eligibility_sources s JOIN eligibility_applications a ON a.id=s.application_id WHERE s.id=$1 FOR UPDATE OF a,s`,[res.locals.evidenceSourceId],c);
    assert(s&&s.user_id===who.id,404,"Evidence upload not found.");
    assert(s.state==="pending"&&s.application_status==="draft"&&s.policy_version===policy.version&&
      new Date(s.upload_expires_at)>new Date()&&new Date(s.expires_at)>new Date()&&new Date(s.application_expires_at)>new Date(),409,"This evidence upload has expired or changed.");
    assert(req.get("content-type")===s.content_type&&Buffer.isBuffer(req.body)&&req.body.length===s.size,400,"Evidence does not match its declaration.");
    await eligibilityStore.upload(evidenceContextFromRow(s),req.body);
    await audit(who.id,"eligibility-evidence-uploaded",s.application_id,{sourceId:s.id},c);
  });
  res.status(204).end();
});
eligibilityRouter.get("/eligibility/evidence/:id",async(req,res)=>{
  const params=GetEligibilityEvidenceParams.parse(req.params);
  const who=await actor(req);requireActor(who);assert(who.status==="active",403,"This account is restricted.");
  await expireEligibilitySources();
  const payload=await transaction(async c=>{
    const [s]=await query(`SELECT s.*,a.user_id,a.status AS application_status,a.expires_at AS application_expires_at FROM eligibility_sources s
      JOIN eligibility_applications a ON a.id=s.application_id WHERE s.id=$1 FOR UPDATE OF a,s`,[params.id],c);
    assert(s&&s.state==="ready"&&s.object_key&&new Date(s.expires_at)>new Date()&&new Date(s.application_expires_at)>new Date()&&["draft","submitted"].includes(s.application_status),404,"Source evidence is unavailable or deleted.");
    if(s.user_id!==who.id)privileged(who,"owner","administrator");
    // Never redirect to a transferable signed download URL.
    const bytes=await eligibilityStore.read(s.object_key,evidenceContextFromRow(s));
    await audit(who.id,"eligibility-evidence-read",s.application_id,{},c);
    return {bytes,contentType:s.content_type};
  });
  // COMMIT (including the read audit) must succeed before any plaintext is sent.
  res.set({"Cache-Control":"private, no-store","Content-Disposition":'inline; filename="redacted-evidence"',
    "X-Robots-Tag":"noindex, nofollow, noarchive","Content-Security-Policy":"default-src 'none'; sandbox"});
  res.type(payload.contentType).send(payload.bytes);
});
