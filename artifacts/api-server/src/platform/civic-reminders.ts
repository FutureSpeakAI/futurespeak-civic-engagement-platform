import {query,transaction,assert,uid} from "./database";
import type {PoolClient} from "pg";
import {requireActor,type Actor} from "./auth";
import {queueMail} from "./mail";
import {privateStaging,externalDeliveryEnabled} from "./external-effects";
import {eligibilityAccepted} from "./eligibility-policy";
import {providerFingerprint} from "./operations";

export async function civicRemindersAvailable(client?:PoolClient){
 const [provider]=await query("SELECT status FROM operation_evidence WHERE operation='provider' AND evidence->>'name'='Email' AND evidence->>'source'='provider' AND evidence->>'configurationFingerprint'=$1 ORDER BY observed_at DESC LIMIT 1",[providerFingerprint("Email")],client);
 return provider?.status==="verified"&&!!process.env.SMTP_URL&&!!process.env.MAIL_FROM&&!privateStaging()&&externalDeliveryEnabled();
}
export async function civicReminderAction(who:Actor|null,id:string,value:any){
 requireActor(who);
 assert(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id),400,"Choose a valid sourced occurrence.");
 assert(value&&typeof value.enabled==="boolean"&&Object.keys(value).every(k=>k==="enabled"),400,"Choose whether to receive this reminder.");
 return transaction(async c=>{
  await query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`civic-reminder:${who.id}:${id}`],c);
  if(!value.enabled){
   const [row]=await query("UPDATE civic_reminders SET enabled=false,withdrawn_at=now() WHERE user_id=$1 AND occurrence_id=$2 RETURNING id",[who.id,id],c);
   if(row)await query("UPDATE jobs SET status='cancelled',payload='{}',updated_at=now() WHERE type='mail' AND payload->>'civicReminderId'=$1 AND status IN('queued','local_preview','failed','needs_review')",[row.id],c);
   return {ok:true,message:"Reminder withdrawn. A message already accepted by a provider cannot be recalled."};
  }
  assert(who.status==="active"&&who.emailVerified&&who.approval==="approved"&&who.eligibilityAccepted,403,"Approved membership and verified email are required.");
  assert(await civicRemindersAvailable(c),503,"Reminders are disabled until a delivery provider has been verified. Nothing was sent.");
  const [event]=await query("SELECT * FROM civic_occurrences WHERE id=$1 FOR SHARE",[id],c);
  assert(event&&event.data.certainty==="confirmed"&&!event.data.conflicted&&event.data.startsAt&&Date.parse(event.data.startsAt)>Date.now(),409,"A confirmed future time and resolved source are required. Date-only, disputed and canceled listings cannot schedule reminders.");
  const [old]=await query("SELECT * FROM civic_reminders WHERE user_id=$1 AND occurrence_id=$2 FOR UPDATE",[who.id,id],c);
  if(old?.enabled&&old.occurrence_version===event.version)return {ok:true,message:"Your existing reminder is unchanged.",data:{id:old.id,enabled:true}};
  const reminderId=old?.id||uid(),version=old?old.version+1:1;
  await query(`INSERT INTO civic_reminders(id,user_id,occurrence_id,occurrence_version,version) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(user_id,occurrence_id) DO UPDATE SET enabled=true,withdrawn_at=NULL,occurrence_version=excluded.occurrence_version,version=excluded.version`,[reminderId,who.id,id,event.version,version],c);
  const job=await queueMail(who.email,"Civic calendar reminder",`${event.data.title}\nSource: ${event.data.sourceUrl}\nTime: ${event.data.startsAt}\nCheck the official source for changes. This reminder does not register you to attend or speak.`,"civic-reminder",`civic-reminder:${reminderId}:${version}`,c,{civicReminderId:reminderId,civicReminderVersion:version});
  await query("UPDATE jobs SET run_at=greatest(now(),$2::timestamptz-interval '1 hour') WHERE id=$1",[job,event.data.startsAt],c);
  return {ok:true,message:"Reminder scheduled, not sent. You can withdraw it here.",data:{id:reminderId,enabled:true}};
 });
}
export async function civicReminderEligible(id:string,to:string,version:number,client?:PoolClient){
 const [r]=await query(`SELECT r.*,u.email,u."emailVerified",m.status,m.access_approval,o.version AS event_version,o.data
   FROM civic_reminders r JOIN "user" u ON u.id=r.user_id JOIN membership m ON m.user_id=r.user_id
   JOIN civic_occurrences o ON o.id=r.occurrence_id WHERE r.id=$1${client?" FOR SHARE OF r,u,m,o":""}`,[id],client);
 const [launch]=await query(`SELECT data->'launch'->>'state' AS state FROM installation WHERE id=1${client?" FOR SHARE":""}`,[],client);
 return !!r&&r.version===version&&launch?.state==="open"&&await civicRemindersAvailable(client)&&r.enabled&&r.email===to&&r.emailVerified&&r.status==="active"&&r.access_approval==="approved"
  &&await eligibilityAccepted(r.user_id,client)&&r.event_version===r.occurrence_version&&r.data.certainty==="confirmed"&&!r.data.conflicted&&Date.parse(r.data.startsAt)>Date.now();
}
