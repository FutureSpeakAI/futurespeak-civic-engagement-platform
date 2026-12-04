import {createHash,createHmac,timingSafeEqual} from "node:crypto";
import {z} from "zod";
import type {Request,Response,NextFunction} from "express";
import type {PoolClient} from "pg";
import {query,transaction,assert,uid,audit} from "./database";
import {privileged,type Actor} from "./auth";
import {externalDeliveryEnabled} from "./external-effects";

export const mailRecipientKey=(email:string)=>createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
export const maskedRecipient=(email:string)=>{
 const [local,domain]=email.trim().toLowerCase().split("@");
 return `${local?.slice(0,1)||"*"}***@${domain?.slice(0,1)||"*"}***`;
};
export const mailRecipientLock=(key:string,client:PoolClient)=>
 query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`mail-recipient:${key}`],client);
export async function registerMailDispatch(jobId:string,to:string,purpose:string,client:PoolClient){
 await query(`INSERT INTO mail_dispatches(job_id,recipient_key,recipient_masked,purpose) VALUES($1,$2,$3,$4)
  ON CONFLICT(job_id) DO NOTHING`,[jobId,mailRecipientKey(to),maskedRecipient(to),purpose||"unspecified"],client);
}
export async function mailSuppression(key:string,client?:PoolClient){
 const [row]=await query(`SELECT * FROM mail_suppressions WHERE recipient_key=$1
  AND (reason IN ('complaint','permanent') OR temporary_until>clock_timestamp())`,[key],client);
 return row;
}
const input=z.object({
 eventId:z.string().min(1).max(200),jobId:z.string().uuid(),
 type:z.enum(["temporary","permanent","complaint","delivered"]),
 occurredAt:z.string().datetime({offset:true})
}).strict();
export async function receiveMailFeedback(req:Request,res:Response,next:NextFunction){
 try{
  const secret=process.env.MAIL_FEEDBACK_SECRET;
  assert(!!secret&&secret.length>=32,503,"Authenticated relay feedback is not configured.");
  assert(Buffer.isBuffer(req.body)&&req.body.length<=16384,400,"A small raw JSON feedback envelope is required.");
  const stamp=req.get("x-futurespeak-timestamp")||"";
  const signature=req.get("x-futurespeak-signature")||"";
  assert(/^\d{10}$/.test(stamp)&&Math.abs(Date.now()/1000-Number(stamp))<=300,401,"Feedback authentication failed.");
  assert(/^v1=[a-f0-9]{64}$/.test(signature),401,"Feedback authentication failed.");
  const expected=createHmac("sha256",secret).update(stamp+".").update(req.body).digest();
  assert(timingSafeEqual(expected,Buffer.from(signature.slice(3),"hex")),401,"Feedback authentication failed.");
  let raw:any;try{raw=JSON.parse(req.body.toString("utf8"));}catch{assert(false,400,"Invalid feedback JSON.");}
   res.status(200).json({ok:true,...await processMailFeedback(raw)});
  }catch(error){next(error);}
}
export async function processMailFeedback(raw:unknown,recipient?:string,providerMessageId?:string){
   const d=input.parse(raw);
  const fingerprint=createHash("sha256").update(JSON.stringify(d)).digest("hex");
  assert(Date.parse(d.occurredAt)<=Date.now()+300000,400,"Feedback time is in the future.");
  const result=await transaction(async client=>{
   const [dispatch]=await query("SELECT * FROM mail_dispatches WHERE job_id=$1",[d.jobId],client);
   assert(dispatch,404,"Delivery reference not found.");
    if(recipient)assert(dispatch.recipient_key===mailRecipientKey(recipient),400,"Feedback recipient does not match its delivery reference.");
   assert(Date.parse(d.occurredAt)>=new Date(dispatch.created_at).getTime()-300000,400,"Feedback predates this delivery reference.");
   await mailRecipientLock(dispatch.recipient_key,client);
   // Different recipients can receive the same provider event concurrently.
   await query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`mail-feedback:${d.eventId}`],client);
   const [previous]=await query("SELECT fingerprint,provider_message_id FROM mail_feedback_events WHERE event_id=$1",[d.eventId],client);
   if(previous){assert(previous.fingerprint===fingerprint&&(!previous.provider_message_id||previous.provider_message_id===providerMessageId),409,"This event identifier was already used for different feedback.");return {duplicate:true};}
   if(providerMessageId){
    await query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`postmark-message:${providerMessageId}`],client);
    const [binding]=await query("SELECT job_id FROM mail_provider_messages WHERE provider_message_id=$1",[providerMessageId],client);
    assert(!binding||binding.job_id===d.jobId,400,"Provider message does not match its delivery reference.");
    await query("INSERT INTO mail_provider_messages(provider_message_id,job_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[providerMessageId,d.jobId],client);
   }
   if(d.type!=="delivered"){
    const until=d.type==="temporary"?new Date(Date.parse(d.occurredAt)+3600000):null;
    const [old]=await query("SELECT * FROM mail_suppressions WHERE recipient_key=$1 FOR UPDATE",[dispatch.recipient_key],client);
    const priority={temporary:1,permanent:2,complaint:3};
    if(!old||priority[d.type]>=priority[old.reason as keyof typeof priority]){
     await query(`INSERT INTO mail_suppressions(id,recipient_key,recipient_masked,reason,temporary_until)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(recipient_key) DO UPDATE SET
      reason=excluded.reason,temporary_until=CASE WHEN excluded.reason='temporary'
      THEN greatest(mail_suppressions.temporary_until,excluded.temporary_until) ELSE NULL END,updated_at=now()`,
      [uid(),dispatch.recipient_key,dispatch.recipient_masked,d.type,until],client);
    }
    const suppressed=await mailSuppression(dispatch.recipient_key,client);
    if(suppressed?.reason==="temporary"){
     await query(`UPDATE jobs SET run_at=greatest(run_at,$2::timestamptz),last_error='Temporary delivery deferral; not a complaint.',updated_at=now()
      WHERE type='mail' AND status='queued' AND id IN(SELECT job_id FROM mail_dispatches WHERE recipient_key=$1)`,
      [dispatch.recipient_key,suppressed.temporary_until],client);
    }else if(suppressed){
     await query(`UPDATE jobs SET status='cancelled',payload='{}',last_error='Recipient suppressed by authenticated delivery feedback; no further dispatch.',updated_at=now()
      WHERE type='mail' AND status IN ('queued','local_preview') AND id IN(SELECT job_id FROM mail_dispatches WHERE recipient_key=$1)`,
      [dispatch.recipient_key],client);
    }
   }
   await query(`INSERT INTO mail_feedback_events(id,event_id,fingerprint,job_id,type,occurred_at,status,provider_message_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[uid(),d.eventId,fingerprint,d.jobId,d.type,d.occurredAt,d.type==="delivered"?"provider-reported-delivery":"processed",providerMessageId||null],client);
   await audit(null,"mail.feedback",d.jobId,{type:d.type,eventId:d.eventId},client);
   return {duplicate:false};
  });
   return result;
}
export async function mailFeedbackStatus(who:Actor,value:any){
 privileged(who,"owner","administrator","editor");
 const d=z.object({page:z.coerce.number().int().min(1).max(100000).default(1),q:z.string().max(200).default(""),
  status:z.enum(["","temporary","permanent","complaint","delivered"]).default("")}).parse(value);
 const args=[d.q,d.status,(d.page-1)*20];
 const filter=`($1='' OR e.event_id ILIKE '%'||$1||'%' OR d.recipient_masked ILIKE '%'||$1||'%')
  AND ($2='' OR e.type=$2)`;
 const [events,[count],suppressions]=await Promise.all([
  query(`SELECT e.id,e.event_id AS "eventId",e.job_id AS "jobId",e.type,e.occurred_at AS "occurredAt",
   e.received_at AS "receivedAt",e.status,d.recipient_masked AS "recipientMasked"
   FROM mail_feedback_events e JOIN mail_dispatches d ON d.job_id=e.job_id WHERE ${filter}
   ORDER BY e.received_at DESC,e.id DESC LIMIT 20 OFFSET $3`,args),
  query(`SELECT count(*)::int AS total FROM mail_feedback_events e JOIN mail_dispatches d ON d.job_id=e.job_id WHERE ${filter}`,args.slice(0,2)),
  query(`SELECT id,recipient_masked AS "recipientMasked",reason,created_at AS "createdAt",temporary_until AS "temporaryUntil"
   FROM mail_suppressions WHERE ($1='' OR recipient_masked ILIKE '%'||$1||'%') AND ($2='' OR reason=$2)
   ORDER BY updated_at DESC,id DESC LIMIT 20 OFFSET $3`,args)
 ]);
 return {ok:true,message:"Masked authenticated feedback; SMTP acceptance alone does not prove inbox delivery.",
  data:{events,suppressions,total:count.total,pages:Math.max(1,Math.ceil(count.total/20)),configuration:{
    contract:"Postmark Bounce/SpamComplaint and FutureSpeak authenticated relay v1",
    configured:!!process.env.MAIL_FEEDBACK_SECRET&&process.env.MAIL_FEEDBACK_SECRET.length>=32||!!process.env.POSTMARK_WEBHOOK_SECRET&&process.env.POSTMARK_WEBHOOK_SECRET.length>=32,
    relayConfigured:!!process.env.MAIL_FEEDBACK_SECRET&&process.env.MAIL_FEEDBACK_SECRET.length>=32,
    postmarkConfigured:!!process.env.POSTMARK_WEBHOOK_SECRET&&process.env.POSTMARK_WEBHOOK_SECRET.length>=32,
    externalDeliveryEnabled:externalDeliveryEnabled()},coverage:"Current stored authenticated feedback only. Postmark uses HTTP Basic authentication and SMTP metadata correlation; other providers require the signed relay contract. No live provider connection or inbox reach is inferred."}};
}
