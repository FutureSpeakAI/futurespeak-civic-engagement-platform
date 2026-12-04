import {createHash,timingSafeEqual} from "node:crypto";
import type {Request,Response,NextFunction} from "express";
import {z} from "zod";
import {assert,query} from "./database";
import {processMailFeedback} from "./mail-feedback";

// Postmark's documented webhook contract does not use HMAC. Its Basic-auth
// password is deliberately separate from login, SMTP and relay credentials.
const payload=z.object({
 RecordType:z.enum(["Bounce","SpamComplaint"]),ID:z.number().int().positive().safe(),
 ServerID:z.number().int().nonnegative().safe().optional(),MessageID:z.string().min(1).max(200),
 Type:z.string().min(1).max(100),Inactive:z.boolean(),Email:z.string().email().max(320),
 BouncedAt:z.string().datetime({offset:true}),
 Metadata:z.object({fsDeliveryId:z.string().uuid()})
});
const digest=(s:string)=>createHash("sha256").update(s).digest();
export async function receivePostmarkFeedback(req:Request,res:Response,next:NextFunction){
 try{
  const secret=process.env.POSTMARK_WEBHOOK_SECRET;
  assert(secret&&secret.length>=32,503,"Postmark webhook authentication is not configured.");
  const disposable=process.env.NODE_ENV==="test"&&/^\/tmp\/fs-(ui|elig)-/.test(new URL(process.env.DATABASE_URL!).searchParams.get("host")||"");
  assert(req.secure||disposable,400,"Postmark feedback requires HTTPS.");
  const supplied=req.get("authorization")||"";
  assert(supplied.length<=512&&timingSafeEqual(digest(supplied),digest("Basic "+Buffer.from("futurespeak:"+secret).toString("base64"))),401,"Feedback authentication failed.");
  assert(Buffer.isBuffer(req.body)&&req.body.length<=16384,400,"A small JSON feedback payload is required.");
  let raw:unknown;try{raw=JSON.parse(req.body.toString("utf8"));}catch{assert(false,400,"Invalid feedback JSON.");}
  // Unknown vendor fields (including a content dump) are not persisted.
  assert(raw&&typeof raw==="object"&&!Array.isArray(raw),400,"A feedback object is required.");
  const envelope=raw as Record<string,any>;
  // Verification and unrelated event types must acknowledge without creating a
  // recipient or suppression. Authentication still applies independently of login.
  if(!["Bounce","SpamComplaint"].includes(envelope.RecordType)||
    !envelope.Metadata?.fsDeliveryId){
   res.status(200).json({ok:true,ignored:true,reason:"No application-correlated suppression event."});return;
  }
  const d=payload.parse(raw);
  const [binding]=await query("SELECT job_id FROM mail_provider_messages WHERE provider_message_id=$1",[d.MessageID]);
  assert(!binding||binding.job_id===d.Metadata.fsDeliveryId,400,"Provider message does not match its delivery reference.");
  const [dispatch]=await query("SELECT job_id FROM mail_dispatches WHERE job_id=$1",[d.Metadata.fsDeliveryId]);
  if(!dispatch){res.status(200).json({ok:true,ignored:true,reason:"Unrelated delivery reference; no suppression."});return;}
  const type=d.RecordType==="SpamComplaint"||d.Type==="SpamComplaint"?"complaint":
   d.Inactive||["HardBounce","BadEmailAddress","ManuallyDeactivated"].includes(d.Type)?"permanent":"temporary";
  const result=await processMailFeedback({
   eventId:`postmark:${d.ServerID||0}:${d.RecordType}:${d.ID}`,
   jobId:d.Metadata.fsDeliveryId,type,occurredAt:d.BouncedAt
  },d.Email,d.MessageID);
  res.status(200).json({ok:true,...result});
 }catch(error){next(error);}
}
