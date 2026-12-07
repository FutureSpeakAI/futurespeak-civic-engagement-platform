import type {Request} from "express";
import {z} from "zod";
import {createHash} from "node:crypto";
import {actor,hasRole,privileged,requireActor,type Actor} from "./auth";
import {query,transaction,assert,audit,throttle,uid} from "./database";
import {hash,newToken} from "./mail";
import {launchState,launchContext,fullAdministrator} from "./prelaunch-gate";
import {workerStatus} from "./worker";
import {externalDeliveryEnabled,externalPaymentsEnabled,privateStaging} from "./external-effects";
import {runtimeReadiness} from "./runtime-readiness";
import {eligibilityAction} from "./eligibility";
import {currentEligibilityPolicy,eligibilityAccepted} from "./eligibility-policy";
import type {PoolClient} from "pg";
import {configuredAppRevision,readinessChecks,readinessRecordInput,openingDateInput,missingReadiness,
  readinessSupportsOpening,READINESS_ATTESTATION,READINESS_ATTESTATION_TEXT} from "./prelaunch-readiness";

const success=(message:string,data:Record<string,any>={})=>({ok:true,message,data});
const pageView=(r:any)=>({slug:r.slug,title:r.title,body:r.body,status:r.status,version:r.version,updatedAt:r.updated_at,effectiveAt:r.status==="published"?r.updated_at:null,history:r.history||[]});
const directoryView=(r:any)=>({id:r.id,...r.data,status:r.status,version:r.version,updatedAt:r.updated_at});
const intakeView=(r:any)=>({id:r.id,type:r.type,subject:r.subject,body:r.body,status:r.status,reply:r.reply,version:r.version,createdAt:r.created_at});
const readinessView=(r:any)=>({id:r.id,status:r.status,evidence:r.evidence,reference:r.reference,evidenceAt:r.evidence_at,
  testedVersion:r.tested_version,nextAction:r.next_action,version:r.version,recordingKind:r.recording_kind,
  attestation:r.attestation,recordedAt:r.recorded_at,recordedBy:r.recorded_by});
async function currentOwnerLaunch(who:Actor,req:Request,c:PoolClient){
  // Every owner receipt, schedule and access mutation takes this same lock.
  const[row]=await query("SELECT id FROM installation WHERE id=1 FOR UPDATE",[],c);
  assert(row,409,"Installation configuration is unavailable.");
  const[current]=await query("SELECT roles,status FROM membership WHERE user_id=$1 FOR SHARE",[who.id],c);
  assert(current?.status==="active"&&current.roles.includes("owner"),403,"Current ownership is required.");
  const fresh=await actor(req);privileged(fresh,"owner");
  assert(fresh.id===who.id,403,"The authenticated owner changed. Sign in again.");
  return launchState(c);
}
const slug=z.string().regex(/^[a-z][a-z0-9-]{1,70}$/);
const publicPolicySlugs=new Set(["about","independence","editorial-standards","guidelines","privacy","terms","accessibility","contact","membership","contribute","support-policy"]);
// Refinements also run on a failed union branch. Never throw on an optional
// empty URL; return a validation error and let the explicit empty branch match.
const https=z.string().url().refine(s=>/^https:\/\//i.test(s),"Use an official HTTPS source.");
async function preferences(who:Actor|null){
  if(!who)return {};
  const[sub]=await query("SELECT consent,confirmed,unsubscribed_at FROM newsletter WHERE lower(email)=lower($1)",[who.email]);
  return {preferences:{email:!!who.preferences.email,recognition:who.profile.recognition!==false},
    newsletter:{status:sub?.consent?(sub.confirmed?"confirmed":"pending confirmation"):sub?"withdrawn":"not subscribed"}};
}
export async function prelaunchAction(who:Actor|null,action:string,id:string,value:any,req:Request){
  if(action.startsWith("prelaunch-eligibility-"))return eligibilityAction(who,action,id,value);
  if(action==="prelaunch-info"){
    const context=await launchContext(who),pages=await query("SELECT * FROM prelaunch_pages ORDER BY title");
    const history=await query("SELECT slug,version,title,body,status,effective_at AS \"effectiveAt\" FROM prelaunch_page_revisions WHERE status='published' OR $1 ORDER BY version DESC",[fullAdministrator(who)]);
    // Private editorial drafts and readiness notes are not public policy copy.
    return success("Installation access information.",{...context,pages:pages.filter(p=>fullAdministrator(who)||(p.status==="published"&&(!context.closed||publicPolicySlugs.has(p.slug)))).map(p=>pageView({...p,history:history.filter(h=>h.slug===p.slug)})),...await preferences(who)});
  }
  if(action==="prelaunch-preferences"){
    requireActor(who);const data=z.object({email:z.boolean(),recognition:z.boolean()}).strict().parse(value);
    await query("UPDATE membership SET preferences=preferences||$2::jsonb,profile=profile||$3::jsonb WHERE user_id=$1",[who.id,JSON.stringify({email:data.email}),JSON.stringify({recognition:data.recognition})]);
    await audit(who.id,"limited-preferences",who.id,data);return success("Preferences saved. Newsletter consent is separate.");
  }
  if(action==="prelaunch-newsletter-withdraw"){
    requireActor(who);assert(who.emailVerified,403,"Verify your email identity before changing its newsletter subscription.");
    await transaction(async c=>{
      const updated=await query("UPDATE newsletter SET consent=false,unsubscribed_at=now() WHERE lower(email)=lower($1) AND consent=true RETURNING id",[who.email],c);
      for(const subscription of updated)await query("INSERT INTO consent_history(id,subject_id,purpose,granted) VALUES($1,$2,'newsletter',false)",[uid(),subscription.id],c);
      await audit(who.id,"newsletter-withdrawn",who.id,{},c);
    });return success("Newsletter consent withdrawn. Queued delivery checks current consent; membership is unchanged.");
  }
  if(action==="prelaunch-intake"){
    await throttle(`private-intake:${req.ip}`,5,3600);
    const data=z.object({type:z.enum(["tip","correction","accessibility","contact","appeal"]),subject:z.string().trim().min(3).max(200),body:z.string().trim().min(10).max(15000),email:z.union([z.string().email(),z.literal("")]).optional(),website:z.literal("").optional(),idempotencyKey:z.string().uuid()}).strict().parse(value);
    const requestHash=hash(`${who?.id||req.ip}:${data.idempotencyKey}`);
    // A deterministic capability survives a lost response without revealing raw request keys.
    const receipt=createHash("sha256").update(`${process.env.SESSION_SECRET||process.env.BETTER_AUTH_SECRET}:intake:${requestHash}`).digest("hex");
    const result=await transaction(async c=>{
      const [row]=await query("INSERT INTO private_intake(id,user_id,request_hash,receipt_hash,type,subject,body,email) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(request_hash) DO NOTHING RETURNING *",[uid(),who?.id||null,requestHash,hash(receipt),data.type,data.subject,data.body,data.email||""],c);
      const existing=row||(await query("SELECT * FROM private_intake WHERE request_hash=$1",[requestHash],c))[0];
      assert(existing.subject===data.subject&&existing.body===data.body&&existing.type===data.type,409,"This retry identifier belongs to a different submission.");
      if(row)await audit(who?.id||null,"private-intake-received",row.id,{type:data.type},c);
      return existing;
    });
    return success("Stored in the private review queue. No email was sent. Save your receipt to check its status.",{receiptToken:receipt,status:result.status});
  }
  if(action==="prelaunch-intake-status"){
    await throttle(`intake-status:${req.ip}`,30,3600);
    const token=z.string().min(40).max(200).parse(value.receiptToken);
    const[row]=await query("SELECT status,reply,updated_at FROM private_intake WHERE receipt_hash=$1",[hash(token)]);
    assert(row,404,"Receipt not found.");return success("Private receipt status.",{status:row.status,reply:row.reply,updatedAt:row.updated_at});
  }
  if(action==="prelaunch-directory"){
    const closed=(await launchState()).state==="closed";
    if(closed)privileged(who,"owner","administrator");
    const rows=await query("SELECT * FROM civic_directory WHERE $1::boolean OR(status='verified' AND (data->>'lastVerifiedAt')::timestamptz>now()-interval '31 days') ORDER BY data->>'jurisdiction',data->>'office'",[fullAdministrator(who)]);
    return success("Office directory. Applicability and source dates matter.",{items:rows.map(directoryView)});
  }
  if(action==="prelaunch-launch"&&!hasRole(who,"owner")){
    await audit(who?.id||null,"prelaunch-open-denied","installation",{requiredRole:"owner",stateRequested:value?.state==="closed"?"closed":"open"});
  }
  privileged(who,"owner","administrator");
  if(action==="prelaunch-admin"){
    const members=await query('SELECT m.user_id AS id,u.name,u."emailVerified",m.access_approval AS approval FROM membership m JOIN "user" u ON u.id=m.user_id ORDER BY m.created_at');
    const[n]=await query("SELECT count(*) FILTER(WHERE consent AND NOT confirmed)::int AS pending,count(*) FILTER(WHERE consent AND confirmed)::int AS confirmed,count(*) FILTER(WHERE NOT consent)::int AS withdrawn FROM newsletter");
    const evidence=await query("SELECT * FROM readiness_evidence ORDER BY id");
    const appRevision=configuredAppRevision(process.env.APP_REVISION);
    const readiness:any[]=readinessChecks.map(check=>{
      const row=evidence.find(e=>e.id===check.id),receipt=row?readinessView(row):null;
      return receipt?{...receipt,title:check.title,required:true,currentForOpening:readinessSupportsOpening(receipt,appRevision)}:
        {...check,status:"not_tested",evidenceAt:null,testedVersion:null,evidence:"No recorded verification.",reference:"",version:0,recordingKind:"unrecorded",required:true,currentForOpening:false};
    });
    readiness.push({id:"external-delivery",title:"External effects",status:privateStaging()?"blocked":"not_tested",evidenceAt:new Date().toISOString(),testedVersion:process.env.APP_REVISION||"unrecorded",nextAction:"Private staging intentionally suppresses external transports; genuine provider verification remains separate.",evidence:`mail/social enabled=${externalDeliveryEnabled()}; payments enabled=${externalPaymentsEnabled()}`});
    readiness.push({id:"media-persistence",title:"General media persistence",status:"not_tested",evidenceAt:null,testedVersion:process.env.APP_REVISION||"unrecorded",nextAction:privateStaging()&&!process.env.S3_BUCKET?"General uploads are disabled. Configure and genuinely test persistent media storage before enabling them.":"Verify upload, immutable finalization and restart recovery against the configured storage.",evidence:"Pinned installation artwork verification is separate from general media."});
    return success("Private owner readiness.",{members,newsletter:n,policies:(await query("SELECT * FROM prelaunch_pages ORDER BY title")).map(pageView),
      directory:{items:(await query("SELECT * FROM civic_directory")).map(directoryView)},readiness,
      research:(await query("SELECT id,status,version,data,updated_at FROM prelaunch_research ORDER BY id")).map(r=>({...r,updatedAt:r.updated_at})),
      intake:(await query("SELECT * FROM private_intake ORDER BY created_at DESC LIMIT 100")).map(intakeView),
      audit:(await query("SELECT action,actor,created_at FROM audit WHERE action LIKE 'prelaunch-%' OR action LIKE 'private-intake-%' ORDER BY created_at DESC LIMIT 100")).map(r=>({...r,createdAt:r.created_at})),
      launch:await launchState(),appRevision,readinessAttestation:READINESS_ATTESTATION_TEXT,worker:workerStatus(),runtime:runtimeReadiness()});
  }
  if(action==="prelaunch-policy-save"){
    slug.parse(id);const data=z.object({title:z.string().trim().min(3).max(150),body:z.string().trim().min(100).max(50000),version:z.number().int().positive(),status:z.enum(["draft","published"]).optional()}).strict().parse(value);
    await transaction(async c=>{
      const [old]=await query("SELECT * FROM prelaunch_pages WHERE slug=$1 FOR UPDATE",[id],c);
      assert(old&&old.version===data.version,409,"Policy changed in another session. Reload before saving.");
      await query(`INSERT INTO prelaunch_page_revisions(slug,version,title,body,status,effective_at)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[id,old.version,old.title,old.body,old.status,old.updated_at],c);
      const [saved]=await query("UPDATE prelaunch_pages SET title=$2,body=$3,status=coalesce($4,status),version=version+1,updated_at=now() WHERE slug=$1 RETURNING *",[id,data.title,data.body,data.status||null],c);
      await query("INSERT INTO prelaunch_page_revisions(slug,version,title,body,status,effective_at,actor) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [id,saved.version,saved.title,saved.body,saved.status,saved.updated_at,who.id],c);
      await audit(who.id,"prelaunch-policy-saved",id,{version:saved.version},c);
    });return success("Policy and version history saved.");
  }
  if(action==="prelaunch-membership-bulk"){
    const data=z.object({ids:z.array(z.string().min(1)).min(1).max(50)}).strict().parse(value);
    const ids=[...new Set(data.ids)].sort();
    await transaction(async c=>{
      await currentEligibilityPolicy(c,true);
      const members=await query('SELECT m.*,u."emailVerified" FROM membership m JOIN "user" u ON u.id=m.user_id WHERE user_id=ANY($1::text[]) ORDER BY user_id FOR UPDATE OF m',[ids],c);
      assert(members.length===ids.length,404,"One or more selected accounts no longer exist.");
      for(const row of members)assert(row.roles.every((r:string)=>r==="member")&&row.emailVerified&&row.status==="active"&&await eligibilityAccepted(row.user_id,c),
        409,"No accounts changed. Every selection needs verified email, active status and accepted participation and residency under the current policy; staff roles are separate.");
      for(const row of members){
        await query("UPDATE membership SET access_approval='approved' WHERE user_id=$1",[row.user_id],c);
        await audit(who.id,"prelaunch-membership",row.user_id,{from:row.access_approval,to:"approved",bulk:true},c);
      }
    });return success("Selected eligible members approved. The community remains closed.",{count:ids.length});
  }
  if(action==="prelaunch-membership"){
    const approval=z.enum(["approved","pending","denied"]).parse(value.approval);
    await transaction(async c=>{
      if(approval==="approved")await currentEligibilityPolicy(c,true);
      const[row]=await query('SELECT m.*,u."emailVerified" FROM membership m JOIN "user" u ON u.id=m.user_id WHERE user_id=$1 FOR UPDATE OF m',[id],c);
      assert(row,404,"Account not found.");assert(!row.roles.some((r:string)=>["owner","administrator"].includes(r)),403,"Staff access is controlled separately.");
      assert(approval!=="approved"||row.emailVerified,409,"Identity must be genuinely verified before membership approval.");
      assert(approval!=="approved"||row.status==="active"&&await eligibilityAccepted(id,c),409,"Current-policy participation and residency evidence must be accepted by an authorized reviewer before Member approved.");
      await query("UPDATE membership SET access_approval=$2 WHERE user_id=$1",[id,approval],c);
      await audit(who.id,"prelaunch-membership",id,{from:row.access_approval,to:approval},c);
    });return success("Access approval saved. Verification, roles and site closure are unchanged.");
  }
  if(action==="prelaunch-intake-update"){
    const data=z.object({status:z.enum(["received","reviewing","resolved"]),reply:z.string().max(10000),version:z.number().int().positive()}).strict().parse(value);
    const rows=await query("UPDATE private_intake SET status=$2,reply=$3,version=version+1,updated_at=now() WHERE id=$1 AND version=$4 RETURNING id",[id,data.status,data.reply,data.version]);
    assert(rows.length,409,"Receipt changed. Reload before updating.");await audit(who.id,"private-intake-updated",id,{status:data.status,version:data.version+1});return success("Review status saved. No email was sent.");
  }
  if(action==="prelaunch-directory-save"){
    const data=z.object({office:z.string().min(2).max(200),jurisdiction:z.string().min(2).max(200),category:z.enum(["elected","court","appointed"]),responsibilities:z.string().min(20).max(10000),
      occupant:z.string().max(200),status:z.enum(["provisional","verified","needs_review"]),officialUrl:https,contact:z.string().max(3000),serviceUrl:z.union([https,z.literal("")]),meetingUrl:z.union([https,z.literal("")]),
      sources:z.array(https).min(1).max(20),lastVerifiedAt:z.string().optional(),version:z.number().int().nonnegative(),
      occupancyStatus:z.string().max(200).optional(),asOf:z.string().max(100).optional(),sourceSnapshotDate:z.string().max(100).optional(),applicability:z.string().max(3000).optional(),termEnds:z.string().max(100).optional()}).strict().parse(value);
    if(data.status==="verified")assert(data.lastVerifiedAt&&Date.parse(data.lastVerifiedAt)<=Date.now()&&Date.parse(data.lastVerifiedAt)>Date.now()-31*86400000,400,"A recent actual source-verification date is required.");
    const key=id||uid();
    await transaction(async c=>{
      if(data.version===0){await query("INSERT INTO civic_directory(id,data,status) VALUES($1,$2,$3)",[key,JSON.stringify(data),data.status],c);}
      else{
        const[old]=await query("SELECT data,version FROM civic_directory WHERE id=$1 FOR UPDATE",[key],c);
        assert(old&&old.version===data.version,409,"Directory entry changed. Reload before saving.");
        await query("INSERT INTO civic_directory_revisions(directory_id,version,snapshot) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[key,old.version,JSON.stringify(old.data)],c);
        const history=[...(old.data.history||[]),{at:new Date().toISOString(),action:"Office record revised",note:`Revision ${data.version+1}; source status ${data.status}.`,actor:who.id}];
        await query("UPDATE civic_directory SET data=$2,status=$3,version=version+1,updated_at=now() WHERE id=$1",[key,JSON.stringify({...old.data,...data,history}),data.status],c);
      }
      await audit(who.id,"prelaunch-directory-updated",key,{...data,version:data.version+1},c);
    });return success("Directory revision saved.",{id:key});
  }
  if(action==="prelaunch-readiness-save"){
    privileged(who,"owner");
    assert(readinessChecks.some(check=>check.id===id),400,"Choose one of the six required readiness checks.");
    const saved=await transaction(async c=>{
      const launch=await currentOwnerLaunch(who,req,c);
      assert(launch.state==="closed",409,"Reclose the community before changing readiness records.");
      const data=readinessRecordInput(configuredAppRevision(process.env.APP_REVISION)).parse(value);
      const[old]=await query("SELECT * FROM readiness_evidence WHERE id=$1 FOR UPDATE",[id],c);
      assert((old?.version||0)===data.version,409,"This readiness record changed in another session. Reload before saving.");
      const[next]=await query(`INSERT INTO readiness_evidence(id,status,evidence,tested_version,evidence_at,next_action,recorded_by,version,reference,recording_kind,attestation,recorded_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,1,$8,'operator_recorded',$9,clock_timestamp())
        ON CONFLICT(id) DO UPDATE SET status=EXCLUDED.status,evidence=EXCLUDED.evidence,tested_version=EXCLUDED.tested_version,
          evidence_at=EXCLUDED.evidence_at,next_action=EXCLUDED.next_action,recorded_by=EXCLUDED.recorded_by,
          version=readiness_evidence.version+1,reference=EXCLUDED.reference,recording_kind=EXCLUDED.recording_kind,
          attestation=EXCLUDED.attestation,recorded_at=EXCLUDED.recorded_at RETURNING *`,
        [id,data.status,data.evidence,data.testedVersion,data.evidenceAt,data.nextAction,who.id,data.reference,READINESS_ATTESTATION],c);
      await audit(who.id,"prelaunch-readiness-recorded",id,{previous:old?readinessView(old):null,recorded:readinessView(next),attestation:READINESS_ATTESTATION_TEXT},c);
      return readinessView(next);
    });return success("Operator readiness record saved. This is not independent certification. The community remains closed.",{receipt:saved});
  }
  if(action==="prelaunch-opening-date"){
    privileged(who,"owner");const data=openingDateInput.parse(value);
    const saved=await transaction(async c=>{
      const launch=await currentOwnerLaunch(who,req,c);
      assert(launch.state==="closed",409,"Reclose the community before changing its earliest opening date.");
      assert(launch.version===data.version,409,"Access configuration changed. Refresh before retrying.");
      const next={...launch,notBefore:new Date(data.notBefore).toISOString(),version:launch.version+1,changedAt:new Date().toISOString(),changedBy:who.id};
      await query("UPDATE installation SET data=jsonb_set(data,'{launch}',$1::jsonb) WHERE id=1",[JSON.stringify(next)],c);
      await audit(who.id,"prelaunch-opening-date","installation",{from:launch.notBefore,to:next.notBefore,version:next.version,reason:data.reason},c);
      return next;
    });return success("Earliest opening date saved. The community remains closed until the owner deliberately opens it.",{launch:saved});
  }
  if(action==="prelaunch-access"){
    privileged(who,"owner");
    const data=z.object({state:z.enum(["open","closed"]),version:z.number().int().positive(),confirmation:z.string()}).strict().parse(value);
    assert(data.confirmation===(data.state==="open"?"OPEN COMMUNITY":"RECLOSE COMMUNITY"),400,"Type the exact access confirmation.");
    await transaction(async c=>{
      const launch=await currentOwnerLaunch(who,req,c);assert(launch.version===data.version,409,"Access state changed. Refresh before retrying.");
      if(data.state==="open"){
        const appRevision=configuredAppRevision(process.env.APP_REVISION);
        assert(appRevision,409,"Configure APP_REVISION with the deployed Git commit SHA or sha256: source-manifest digest before opening.");
        assert(Date.now()>=Date.parse(launch.notBefore),409,"The community must remain closed through the preparation period. There is no automatic opening.");
        const evidence=await query("SELECT * FROM readiness_evidence ORDER BY id",[],c);
        assert(missingReadiness(evidence.map(readinessView),appRevision).length===0,409,"Required readiness records are incomplete, stale or for another source revision. Review all six owner attestations.");
      }
      const next={...launch,state:data.state,version:launch.version+1,changedAt:new Date().toISOString(),changedBy:who.id};
      await query("UPDATE installation SET data=jsonb_set(data,'{launch}',$1::jsonb) WHERE id=1",[JSON.stringify(next)],c);
      await audit(who.id,"prelaunch-access","installation",{from:launch.state,to:data.state,version:next.version},c);
    });return success("Access state updated. Subsequent requests, including existing sessions, use the new state.");
  }
  assert(false,404,"Prelaunch action not found.");
}
