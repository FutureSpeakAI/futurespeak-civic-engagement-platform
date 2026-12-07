import { query,transaction,audit } from "./database";
import { publishSocial,ProviderError } from "./social";
import { deliverMail,queueMail } from "./mail";
import {registerMailDispatch,mailRecipientKey,mailRecipientLock,mailSuppression} from "./mail-feedback";
import {origin} from "./config";
import {providerObservation,providerFingerprint} from "./operations";
import { logger } from "../lib/logger";
import {dispatchNewsletter} from "./newsletter-campaigns";
import {deleteStoredImage} from "./media";
import {queueMediaDeletion,discardUnusedUploads} from "./media-access";
import {notificationRecipient} from "./notification-eligibility";
import {privateStaging} from "./external-effects";
import {expireEligibilitySources} from "./eligibility";
import {civicReminderEligible} from "./civic-reminders";

export async function tick(options:{jobId?:string,publisher?:typeof publishSocial,now?:Date}={}){
  if(!options.jobId){
  await expireEligibilitySources();
  await query("DELETE FROM throttle WHERE reset_at<now()-interval '1 day'");
  await transaction(async c=>{
    await discardUnusedUploads(null,c);
    const expired=await query("DELETE FROM media WHERE id IN(SELECT id FROM media WHERE status IN('pending','rejected') AND created_at<now()-interval '1 day' LIMIT 20 FOR UPDATE SKIP LOCKED) RETURNING id,storage_key",[],c);
    for(const image of expired)await queueMediaDeletion(image.storage_key,`expired:${image.id}`,c);
  });
   await transaction(async c=>{
     // Opening/reclosure takes the installation row exclusively. A sleeping or
     // contending worker must observe that committed state before publication.
     const [installation]=await query("SELECT data->'launch'->>'state' AS state FROM installation WHERE id=1 FOR SHARE",[],c);
     if(installation?.state==="open")await query("UPDATE content SET status='published',version=version+1,updated_at=now() WHERE kind='article' AND status='scheduled' AND data->>'scheduledAt'<>'' AND (data->>'scheduledAt')::timestamptz<=now()",[],c);
   });
  await query("UPDATE content SET status='expired',version=version+1,updated_at=now() WHERE kind='ad' AND status='approved' AND nullif(data->>'endsAt','')::timestamptz<=now()");
  // A worker lost during an external request may already have published. Never blindly retry it.
  // Dispatch is database-only and atomically commits its cursor/children, so it
  // can safely resume. Actual SMTP/provider requests cannot.
  await query("UPDATE jobs SET status='queued',updated_at=now() WHERE type IN('newsletter-dispatch','media-delete','notification-digest') AND status='publishing' AND locked_at<now()-interval '5 minutes'");
  await query("UPDATE jobs SET status='needs_review',last_error='Worker interrupted. Check provider before retrying.',updated_at=now() WHERE type NOT IN('newsletter-dispatch','media-delete','notification-digest') AND status='publishing' AND locked_at<now()-interval '5 minutes'");
  await query("UPDATE content SET status='needs_review',version=version+1,updated_at=now() WHERE kind='social' AND status='publishing' AND id IN(SELECT record_id FROM jobs WHERE status='needs_review')");
  }
  const job=await transaction(async c=>{
    const [row]=await query("SELECT * FROM jobs WHERE status='queued' AND run_at<=$2 AND ($1::text IS NULL OR id=$1) ORDER BY run_at FOR UPDATE SKIP LOCKED LIMIT 1",[options.jobId||null,options.now||new Date()],c);
    if(!row)return null;
    await query("UPDATE jobs SET status='publishing',attempts=attempts+1,locked_at=now(),updated_at=now() WHERE id=$1",[row.id],c);
    if(row.type==="social"){
      const snapshot=row.payload?.approvedRecord;
      const changed=snapshot?.id===row.record_id&&snapshot.kind==="social"&&Number.isFinite(Date.parse(snapshot.created_at))&&Number.isInteger(row.payload.queuedVersion)?await query("UPDATE content SET status='publishing',version=version+1,updated_at=now() WHERE id=$1 AND status='queued' AND version=$2 RETURNING id",[row.record_id,row.payload.queuedVersion],c):[];
      if(!changed.length){
        await query("UPDATE jobs SET status='needs_review',last_error='Approved snapshot or queued revision is missing or changed. Cancel and create a new approved draft.',updated_at=now() WHERE id=$1",[row.id],c);
        await query("UPDATE content SET status='needs_review',version=version+1,updated_at=now() WHERE id=$1 AND status='queued'",[row.record_id],c);
        return null;
      }
    }
    return {...row,attempts:row.attempts+1};
  });
  if(!job)return false;
  if(privateStaging()&&["mail","social","payment","payment-reconcile","refund"].includes(job.type)){
    await query("UPDATE jobs SET status='local_preview',last_error='Private staging: external effects suppressed before transport. Not delivered.',locked_at=NULL,updated_at=now() WHERE id=$1",[job.id]);
    if(job.type==="social")await query("UPDATE content SET status='needs_review',version=version+1,updated_at=now() WHERE id=$1 AND status='publishing'",[job.record_id]);
    return true;
  }
  let externalAttempted=false;let acceptedProviderId:string|undefined;
  try{
    const [installation]=await query("SELECT data->'modules' AS modules FROM installation WHERE id=1");
    if(installation.modules?.distribution===false&&(job.type==="social"||job.type==="newsletter-dispatch"||job.type==="mail"&&(job.payload.newsletterSubscriberId||String(job.payload.purpose||"").startsWith("newsletter")))){
      await query("UPDATE jobs SET status='cancelled',last_error='Distribution module disabled; nothing sent.',updated_at=now() WHERE id=$1",[job.id]);
      if(job.type==="social")await query("UPDATE content SET status='cancelled',version=version+1,updated_at=now() WHERE id=$1",[job.record_id]);
      return true;
    }
    if(job.type==="notification-digest"){
      await transaction(async c=>{
        const [claimed]=await query("SELECT status,attempts FROM jobs WHERE id=$1 FOR UPDATE",[job.id],c);
        if(claimed?.status!=="publishing"||claimed.attempts!==job.attempts)return;
        const recipient=await notificationRecipient(job.payload.userId,job.payload.cadence,"digest",undefined,undefined,c);
        if(recipient)await queueMail(recipient.email,"Your community activity update",`You have unread community activity. Sign in to review your current, private activity: ${origin}/account\nNo attendance, contact details or private discussion text is included.`,"notification",`digest:${job.id}`,c,{notificationUserId:job.payload.userId,notificationType:"digest",notificationCadence:job.payload.cadence});
        await query("UPDATE jobs SET status=$2,payload='{}',updated_at=now() WHERE id=$1",[job.id,recipient?"completed":"cancelled"],c);
      });return true;
    }
    if(job.type==="media-delete"){
      try{await deleteStoredImage(job.payload.storageKey);await query("UPDATE jobs SET status='completed',payload='{}',last_error=NULL,updated_at=now() WHERE id=$1",[job.id]);}
      catch{await query("UPDATE jobs SET status=$2,last_error='Stored image cleanup failed; retry is safe.',run_at=now()+interval '1 minute',updated_at=now() WHERE id=$1",[job.id,job.attempts<4?"queued":"failed"]);}
      return true;
    }
    if(job.type==="newsletter-dispatch"){await dispatchNewsletter(job);return true;}
    let providerId:string;
    if(job.type==="mail"){
      await transaction(async c=>{
        const memberNotification=job.payload.purpose==="notification"||job.payload.notificationUserId!==undefined;
        const key=mailRecipientKey(job.payload.to);
        await mailRecipientLock(key,c);
        // Cancellation can commit after the claim. Member-notification dispatch
        // locks its job before user/membership, matching account deletion.
        // Other mail keeps its existing lock order (campaign cancellation takes
        // campaign before jobs, so a new job-first lock would invert that order).
        const [claimed]=await query("SELECT status,attempts FROM jobs WHERE id=$1"+(memberNotification?" FOR UPDATE":""),[job.id],c);
        if(claimed?.status!=="publishing"||claimed.attempts!==job.attempts)return;
        await registerMailDispatch(job.id,job.payload.to,job.payload.purpose,c);
        const suppressed=await mailSuppression(key,c);
        if(suppressed){
          await query(`UPDATE jobs SET status=$2,run_at=CASE WHEN $2='queued' THEN greatest(run_at,$3::timestamptz) ELSE run_at END,
            payload=CASE WHEN $2='cancelled' THEN '{}'::jsonb ELSE payload END,
            last_error='Authenticated recipient feedback prevents this dispatch.',updated_at=now() WHERE id=$1`,
            [job.id,suppressed.reason==="temporary"?"queued":"cancelled",suppressed.temporary_until],c);
          return;
        }
        if(job.payload.civicReminderId&&!await civicReminderEligible(job.payload.civicReminderId,job.payload.to,job.payload.civicReminderVersion,c)){
          await query("UPDATE jobs SET status='cancelled',payload='{}',last_error='Reminder withdrawn, source changed, account restricted or delivery disabled; no message sent.',updated_at=now() WHERE id=$1",[job.id],c);return;
        }
        if(job.payload.newsletterSubscriberId){
          // Keep consent/campaign locks through SMTP acceptance. A queued
          // snapshot is never an authorization to ignore later withdrawal.
          const [eligible]=await query(`SELECT n.id FROM newsletter n JOIN newsletter_campaigns c ON c.id=$2
            WHERE n.id=$1 AND n.email=$3 AND n.consent=true AND n.confirmed=true AND c.status='delivering'
            FOR SHARE OF n,c`,[job.payload.newsletterSubscriberId,job.payload.newsletterCampaignId,job.payload.to],c);
          if(!eligible){await query("UPDATE jobs SET status='cancelled',payload='{}',last_error='Subscription consent or campaign changed; no message sent.',updated_at=now() WHERE id=$1",[job.id],c);return;}
        }
        if(memberNotification&&(typeof job.payload.notificationUserId!=="string"||!job.payload.notificationUserId||
          !await notificationRecipient(job.payload.notificationUserId,job.payload.notificationCadence||"immediate",job.payload.notificationType,job.payload.to,job.payload.notificationId,c))){
          await query("UPDATE jobs SET status='cancelled',payload='{}',last_error='Community closure, membership eligibility or notification consent prevents dispatch; no message sent.',updated_at=now() WHERE id=$1",[job.id],c);return;
        }
        providerId=await deliverMail({...job.payload,deliveryId:job.id},()=>{externalAttempted=true;});acceptedProviderId=providerId;
        await query("UPDATE jobs SET status='sent',provider_id=$2,payload='{}',updated_at=now() WHERE id=$1",[job.id,providerId],c);
        await query("UPDATE mail_dispatches SET provider_id=$2 WHERE job_id=$1",[job.id,providerId],c);
        await audit(null,"mail.provider_confirmed",job.record_id||job.id,{providerId},c);
      });
      return true;
    }
    else {
      if(!options.publisher&&job.payload.destinationVersion!==providerFingerprint(job.payload.approvedRecord?.data?.platform||""))throw new ProviderError("Destination configuration changed after approval. Reconnect, select the destination and approve again.",false);
      if(options.publisher){externalAttempted=true;providerId=await options.publisher(job.payload.approvedRecord,job.id);}
      else providerId=await publishSocial(job.payload.approvedRecord,job.id,fetch,()=>{externalAttempted=true;});
    }
    if(typeof providerId!=="string"||!providerId.trim())throw new ProviderError("Provider returned no confirmed identifier. Check the provider before retrying.",false,true);
    acceptedProviderId=providerId;
    await transaction(async c=>{
      await query("UPDATE jobs SET status=$2,provider_id=$3,updated_at=now() WHERE id=$1",[job.id,job.type==="mail"?"sent":"published",providerId],c);
      if(job.type==="mail")await query("UPDATE jobs SET payload='{}' WHERE id=$1",[job.id],c);
      if(job.type==="social")await query("UPDATE content SET status='published',data=data||$2,version=version+1,updated_at=now() WHERE id=$1",[job.record_id,JSON.stringify({providerId})],c);
      await audit(null,`${job.type}.provider_confirmed`,job.record_id||job.id,{providerId},c);
    });
    if(!options.publisher)await providerObservation(job.type==="mail"?"Email":job.payload.approvedRecord?.data?.platform,"verified",providerId).catch(()=>logger.warn("Provider health observation could not be recorded; delivery evidence remains on the job."));
  }catch(error:any){
    const preAcceptance=error.code==="EDNS"||error.code==="ECONNREFUSED"||error.syscall==="connect"||error.responseCode>=400&&error.responseCode<500;
    const mailRetry=job.type==="mail"&&preAcceptance&&job.attempts<4;
    const retry=(error instanceof ProviderError&&error.retryable&&job.attempts<4)||mailRetry;
    const mailAmbiguous=job.type==="mail"&&!preAcceptance&&["ESOCKET","ECONNECTION","ETIMEDOUT"].includes(error.code);
    const ambiguous=!!acceptedProviderId||error instanceof ProviderError&&error.ambiguous||mailAmbiguous||externalAttempted&&!preAcceptance&&!(error instanceof ProviderError)&&!error.responseCode&&!error.status;
    const authorizationRequired=[401,403].includes(error.status)||error.code==="EAUTH";
    const setupRequired=error.status===503&&!(error instanceof ProviderError);
    const state=ambiguous?"needs_review":retry?"queued":authorizationRequired?"authorization_required":setupRequired?"needs_setup":"failed";
    const message=acceptedProviderId?"Provider acceptance was received but local finalization failed. Reconcile the stored provider identifier; do not republish.":ambiguous?"Provider acceptance is uncertain. Check the provider before any retry.":error instanceof ProviderError||error.status?String(error.message).slice(0,300):"Background work failed. Check configuration; no success was recorded.";
    await transaction(async client=>{
      await query("SELECT id FROM jobs WHERE id=$1 FOR UPDATE",[job.id],client);
      await query("UPDATE jobs SET status=$2,last_error=$3,provider_id=coalesce($4,provider_id),run_at=now()+interval '5 minutes',updated_at=now() WHERE id=$1",[job.id,state,message,acceptedProviderId||null],client);
      if(job.type==="social"){
        const changed=await query("UPDATE content SET status=$2,data=data||$3,version=version+1,updated_at=now() WHERE id=$1 RETURNING version",[job.record_id,state,JSON.stringify({lastError:message})],client);
        if(changed[0])await query("UPDATE jobs SET payload=jsonb_set(payload,'{queuedVersion}',to_jsonb($2::int)) WHERE id=$1",[job.id,changed[0].version],client);
      }
    });
    logger.warn({jobId:job.id,type:job.type,state},"Background job did not complete");
    if(!options.publisher&&externalAttempted)await providerObservation(job.type==="mail"?"Email":job.payload.approvedRecord?.data?.platform,acceptedProviderId?"verified":"failing",acceptedProviderId).catch(()=>logger.warn("Provider observation could not be recorded."));
  }
  return true;
}
let running=false;
let workerInterval:ReturnType<typeof setInterval>|undefined;
const workerState={startedAt:null as string|null,lastTickAt:null as string|null,lastSuccessAt:null as string|null,lastErrorAt:null as string|null,inFlight:false};
export const workerStatus=()=>({...workerState,configured:process.env.WORKER_IN_WEB==="true",arrangement:"In-web polling while this process is awake; not an always-on scheduler guarantee."});
export function startWorker(){
  if(workerInterval)return workerInterval;
  workerState.startedAt=new Date().toISOString();
  const run=async()=>{if(running)return;running=true;workerState.inFlight=true;workerState.lastTickAt=new Date().toISOString();try{for(let count=0;count<5;count++){if(!await tick())break;}workerState.lastSuccessAt=new Date().toISOString();}catch{workerState.lastErrorAt=new Date().toISOString();logger.error("Background worker tick failed");}finally{running=false;workerState.inFlight=false;}};
  void run();workerInterval=setInterval(()=>void run(),5000);workerInterval.unref();return workerInterval;
}
if(process.argv[1]?.endsWith("/worker.ts")){
  const {verifyRuntimeDatabase}=await import("./runtime-readiness");
  await verifyRuntimeDatabase();
  startWorker();setInterval(()=>{},60000);logger.info("Durable job worker started");
}
