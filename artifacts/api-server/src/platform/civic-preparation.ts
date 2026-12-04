import {z} from "zod";
import {query,transaction,assert,uid,audit,pool} from "./database";
import {type Actor} from "./auth";
import {readable,record,saveRecord} from "./content";
import {townhallAction} from "./townhall";
import type {PoolClient} from "pg";
import {isIP} from "node:net";

const contextSchema=z.object({occurrenceId:z.string().uuid().optional(),eventId:z.string().min(1).max(200).optional(),
 bodyId:z.string().uuid().optional(),officeId:z.string().min(1).max(200).optional(),title:z.string().max(200).optional()}).strict();
const types=["comment-prep","records-request-worksheet","petition-worksheet","meeting-notes-follow-up"] as const;
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>{
 const d=new Date(s+"T12:00:00Z");return Number.isFinite(+d)&&d.toISOString().slice(0,10)===s;
});
const fields=z.object({
 opening:z.string().max(12000).optional(),issue:z.string().max(12000).optional(),request:z.string().max(12000).optional(),
 sources:z.string().max(12000).optional(),custodian:z.string().max(2000).optional(),records:z.string().max(12000).optional(),
 dateFrom:date.optional().or(z.literal("")),dateTo:date.optional().or(z.literal("")),
 costPreference:z.string().max(2000).optional(),externalUrl:z.string().max(2000).optional(),followUpDate:date.optional().or(z.literal(""))
}).strict();
async function validateTracking(who:Actor,data:z.infer<typeof tracking>|undefined,reportId:string|undefined,client?:PoolClient){
 if(!data)return;
 if(["sent","receipt-recorded","response-received"].includes(data.stage))
  assert(data.sentAt&&Date.parse(data.sentAt)<=Date.now()&&(data.deliveryRoute||"").trim().length>=3,400,"Record when and by which route you actually sent it. This application sends nothing.");
 if(["receipt-recorded","response-received"].includes(data.stage))
  assert((data.receipt||"").trim().length>=5,400,"Record receipt evidence separately from sending.");
 if(data.stage==="response-received")assert((data.response||"").trim().length>=5,400,"Record the response separately from the receipt.");
 if(data.stage==="submitted-for-review"){
  assert(reportId,400,"Create and submit the sourced article through Authoring first.");
  const report=await record(reportId,client);
  const entered=["submitted","review","scheduled","published"].includes(report.status)||
   (await query("SELECT 1 FROM revisions WHERE record_id=$1 AND snapshot->>'status' IN('submitted','review','scheduled','published') LIMIT 1",[reportId],client)).length>0;
  assert(report.author_id===who.id&&entered,409,"The linked article has not entered the editorial review workflow.");
 }
}
const tracking=z.object({
 stage:z.enum(["draft","submitted-for-review","sent","receipt-recorded","response-received"]),
 sentAt:z.union([date,z.string().datetime({offset:true})]).optional().or(z.literal("")),deliveryRoute:z.string().max(2000).optional(),
 receipt:z.string().max(12000).optional(),response:z.string().max(20000).optional()
}).strict();
export async function resolvePreparationContext(who:Actor,raw:any={},client?:PoolClient){
 const context=contextSchema.parse(raw||{});
 if(!context.occurrenceId&&!context.eventId&&!context.officeId&&!context.bodyId)return {};
 let occurrence:any,event:any;
 if(context.eventId){
  event=await record(context.eventId,client);
  assert(event.kind==="event"&&readable(who,event),404,"Meeting event unavailable.");
 }
 if(context.occurrenceId){
  [occurrence]=await query("SELECT * FROM civic_occurrences WHERE id=$1",[context.occurrenceId],client);
  assert(occurrence,404,"Meeting occurrence unavailable.");
  if(event){
   const data=event.data||{};
   const sameDate=String(data.dateOnly||"")===String(occurrence.data.dateOnly||"")&&!!data.dateOnly;
   const sameInstant=!!data.startsAt&&!!occurrence.data.startsAt&&Date.parse(data.startsAt)===Date.parse(occurrence.data.startsAt);
   assert(data.civicOccurrenceId===occurrence.id||data.civicCanonicalKey===occurrence.canonical_key||
    (data.sourceLinks||[]).some((s:any)=>s.url===occurrence.data.sourceUrl)&&(sameDate||sameInstant),400,"The event and occurrence must identify the same meeting.");
  }
 }
 if(!occurrence&&event?.data.civicOccurrenceId){
  [occurrence]=await query("SELECT * FROM civic_occurrences WHERE id=$1",[event.data.civicOccurrenceId],client);
  assert(occurrence,404,"The event's linked meeting occurrence is unavailable.");
 }
 if(context.bodyId)assert(occurrence?.body_id===context.bodyId,400,"The governing body must come from this meeting's source context.");
 if(context.officeId)assert((await query("SELECT 1 FROM civic_directory WHERE id=$1",[context.officeId],client)).length,404,"Office context unavailable.");
 assert(!occurrence?.office_id||!context.officeId||context.officeId===occurrence.office_id,400,"Keep the meeting's reviewed office context.");
 return {...(occurrence?{occurrenceId:occurrence.id}:{}),...(event?{eventId:event.id}:{}),
  ...(occurrence||event?{title:occurrence?.data.title||event?.title}:{}),
  ...(occurrence?.body_id?{bodyId:occurrence.body_id}:{}),...(occurrence?.office_id||context.officeId?{officeId:occurrence?.office_id||context.officeId}:{})};
}
export async function normalizeCivicPreparation(who:Actor,body:string,client?:PoolClient,draftKey?:string){
 let raw:any;try{raw=JSON.parse(body);}catch{raw=undefined;}
 // Preserve old private plaintext notes. Never infer context, delivery, credit
 // or linked-content authority from unstructured text. Objects still undergo
 // the strict schema below; malformed structured claims do not get a bypass.
 if(!raw||typeof raw!=="object"||Array.isArray(raw))
  raw={type:"meeting-notes-follow-up",state:"draft",body,fields:{},context:{}};
 if(raw.state==="private"){
  // The original private tool stored exactly this four-field envelope. Accept
  // that format without accepting invented context, tracking or linked IDs.
  const legacy=z.object({type:z.enum(types),title:z.string().max(300).optional(),
   body:z.string().max(80000),state:z.literal("private")}).strict().parse(raw);
  raw={type:legacy.type,state:"draft",body:legacy.body,fields:{},context:{}};
 }
 const parsed=z.object({type:z.enum(types),state:z.literal("draft").default("draft"),body:z.string().max(80000).default(""),
  fields:fields.optional(),context:contextSchema.optional(),reportId:z.string().optional(),questionId:z.string().optional(),
  tracking:tracking.optional()}).strict().parse(raw);
 if(parsed.fields?.externalUrl){
  let url:URL;try{url=new URL(parsed.fields.externalUrl);}catch{assert(false,400,"Use a complete HTTPS organizer link.");}
  const hostname=url!.hostname.replace(/^\[|\]$/g,"");
  assert(url!.protocol==="https:"&&!url!.username&&!url!.password&&!isIP(hostname)&&hostname.includes(".")&&!/(^|\.)(localhost|local|internal|home)$/.test(hostname),400,"Use a public HTTPS organizer hostname without embedded credentials or a local/IP address.");
  // Stored as an outbound link only: never fetched, embedded or treated as endorsement.
 }
 if(parsed.fields?.dateFrom&&parsed.fields?.dateTo)assert(parsed.fields.dateFrom<=parsed.fields.dateTo,400,"The records end date must not precede its start date.");
 if(parsed.fields?.sources)for(const line of parsed.fields.sources.split(/\n/).map(s=>s.trim()).filter(Boolean)){
  let url:URL;try{url=new URL(line);}catch{assert(false,400,"Use one complete HTTPS source URL per line.");}
  assert(url!.protocol==="https:"&&!url!.username&&!url!.password,400,"Use HTTPS source links without embedded credentials.");
 }
 if(draftKey){
  const [link]=await query("SELECT report_id,question_id FROM civic_preparation_links WHERE user_id=$1 AND draft_key=$2",[who.id,draftKey],client);
  assert(!parsed.reportId||parsed.reportId===link?.report_id,400,"Keep the worksheet's own linked report.");
  assert(!parsed.questionId||parsed.questionId===link?.question_id,400,"Keep the worksheet's own linked question.");
  parsed.reportId=link?.report_id||undefined;parsed.questionId=link?.question_id||undefined;
 }
 await validateTracking(who,parsed.tracking,parsed.reportId,client);
 if(parsed.context)parsed.context=await resolvePreparationContext(who,parsed.context,client);
 return parsed;
}
export async function civicPreparation(who:Actor,action:string,key:string,value:any,ip:string){
 assert(who.status==="active"&&who.emailVerified&&who.approval==="approved",403,"Approved membership and a verified email are required for private preparation.");
 if(action==="civic-preparation-context"){
  const occurrences=await query("SELECT * FROM civic_occurrences ORDER BY coalesce(data->>'startsAt',data->>'dateOnly') DESC,id DESC LIMIT 500");
  const events=(await query("SELECT * FROM content WHERE kind='event' AND status='published' ORDER BY created_at DESC,id DESC LIMIT 500")).filter(r=>readable(who,r));
  const meetings=occurrences.map(o=>{
   const event=events.find(e=>e.data.civicOccurrenceId===o.id||e.data.civicCanonicalKey===o.canonical_key||
    (e.data.sourceLinks||[]).some((s:any)=>s.url===o.data.sourceUrl)&&
    (o.data.dateOnly&&o.data.dateOnly===e.data.dateOnly||o.data.startsAt&&e.data.startsAt&&Date.parse(o.data.startsAt)===Date.parse(e.data.startsAt)));
   return {occurrenceId:o.id,...(event?{eventId:event.id}:{}),...(o.body_id?{bodyId:o.body_id}:{}),...(o.office_id?{officeId:o.office_id}:{}),title:o.data.title,sourceUrl:o.data.sourceUrl,sourceCheckedAt:o.data.sourceCheckedAt};
  });
  for(const e of events)if(!meetings.some(m=>m.eventId===e.id))meetings.push({eventId:e.id,title:e.title} as any);
  const resolved=value.occurrenceId||value.eventId?await resolvePreparationContext(who,value):undefined;
  const context=resolved?{...meetings.find(m=>resolved.occurrenceId?m.occurrenceId===resolved.occurrenceId:m.eventId===resolved.eventId),...resolved}:undefined;
  return {ok:true,message:"Stable meeting references, not a submission or attendance claim.",data:{meetings,context}};
 }
 assert(key.length>0&&key.length<=200,400,"Choose a saved worksheet.");
 // Session advisory lock serializes promotion/retry, while native content save
 // retains its own permission, revision, throttle and editorial transaction.
 const client=await pool.connect();
 const lock=`${who.id}:civic-promotion:${key}`;
 try{
  await query("SELECT pg_advisory_lock(hashtextextended($1,0))",[lock],client);
  const [draft]=await query("SELECT * FROM member_drafts WHERE user_id=$1 AND draft_key=$2 AND kind='civic'",[who.id,key],client);
  assert(draft,404,"Private worksheet not found.");
  assert(value.version===draft.version,409,"The worksheet changed. Reopen its current version before continuing.");
  const body=await normalizeCivicPreparation(who,draft.body,client,key);
  const context=await resolvePreparationContext(who,body.context||{},client);
  const saveLink=async(extra:Record<string,unknown>)=>{
   const [saved]=await query(`UPDATE member_drafts SET body=$3,version=nextval('member_draft_versions'),updated_at=now()
    WHERE user_id=$1 AND draft_key=$2 AND version=$4 RETURNING version`,[who.id,key,JSON.stringify({...body,...extra}),draft.version],client);
   assert(saved,409,"The worksheet changed. Its linked item is retained; reopen before retrying.");
   return saved.version;
  };
  if(action==="civic-preparation-track"){
   const {version,...rest}=value;z.number().int().positive().parse(version);
   const data=tracking.parse(rest);
   await validateTracking(who,data,body.reportId,client);
   const updated=await saveLink({tracking:data});
   return {ok:true,message:"Private self-reported tracking saved. Nothing was sent; no attendance or reward was granted.",data:{envelope:{...body,tracking:data},version:updated}};
  }
  if(action==="civic-preparation-report"){
   assert(body.type==="meeting-notes-follow-up",400,"Create reporting from saved meeting notes.");
   assert(context.occurrenceId||context.eventId,400,"Link these notes to an existing meeting first.");
   const d=z.object({version:z.number().int().positive(),title:z.string().trim().min(5).max(240),body:z.string().trim().min(10).max(60000)}).strict().parse(value);
   const sources=(body.fields?.sources||"").split(/\n/).map(s=>s.trim()).filter(Boolean);
   assert(sources.length,400,"Add at least one sourced reporting link before creating an article draft.");
   let [report]=await query("SELECT * FROM content WHERE kind='article' AND author_id=$1 AND data->>'civicDraftKey'=$2 ORDER BY created_at,id LIMIT 1",[who.id,key],client);
    if(report)for(const field of ["occurrenceId","eventId","bodyId","officeId"])
     assert((report.data.civicContext?.[field]||null)===((context as any)[field]||null),409,"This draft identifier already belongs to reporting from a different meeting. Start a new worksheet.");
   if(!report)report=await saveRecord(who,"article",{title:d.title,body:d.body,status:"draft",data:{sourceLinks:sources,civicContext:context,civicDraftKey:key}} as any,ip);
   await query(`INSERT INTO civic_preparation_links(user_id,draft_key,report_id) VALUES($1,$2,$3)
    ON CONFLICT(user_id,draft_key) DO UPDATE SET report_id=excluded.report_id`,[who.id,key,report.id],client);
   const updated=await saveLink({reportId:report.id});
   await audit(who.id,action,report.id,{draftKey:key,context});
   return {ok:true,message:"Own article draft created in the normal editorial workflow. It has not been submitted or published.",data:{id:report.id,version:updated,status:report.status}};
  }
  if(action==="civic-preparation-question"){
   assert(context.officeId&&(context.occurrenceId||context.eventId),400,"Choose the meeting's office context before preparing a town-hall follow-up.");
   const d=z.object({version:z.number().int().positive(),title:z.string().trim().min(5).max(200),body:z.string().trim().min(10).max(12000),
    publicationConsent:z.boolean(),residentAttribution:z.enum(["anonymous","pseudonym"])}).strict().parse(value);
   const [linked]=await query("SELECT question_id FROM civic_preparation_links WHERE user_id=$1 AND draft_key=$2",[who.id,key],client);
   let questionId=linked?.question_id;
   if(!questionId){
    // A deterministic retry key also recovers a crash before the link was stored.
    const {createHash}=await import("node:crypto");
    const hex=createHash("sha256").update(`${who.id}:${key}`).digest("hex");
    const requestKey=`${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;
    const result=await townhallAction(who,"townhall-save","",{requestKey,title:d.title,body:d.body,officeId:context.officeId,privateNote:"Prepared from private meeting notes; nothing sent.",attachmentIds:[],publicationConsent:d.publicationConsent,residentAttribution:d.residentAttribution});
    questionId=result.data.id;
    await query("UPDATE townhall_questions SET civic_context=$2 WHERE id=$1 AND author_id=$3",[questionId,JSON.stringify(context),who.id],client);
    await query(`INSERT INTO civic_preparation_links(user_id,draft_key,question_id) VALUES($1,$2,$3)
     ON CONFLICT(user_id,draft_key) DO UPDATE SET question_id=excluded.question_id`,[who.id,key,questionId],client);
   }
   const updated=await saveLink({questionId});
   return {ok:true,message:"Related question saved privately for review. Nothing was sent and no ignored-response count was created.",data:{id:questionId,version:updated}};
  }
  assert(false,404,"Unknown civic preparation action.");
 }finally{
  try{await query("SELECT pg_advisory_unlock(hashtextextended($1,0))",[lock],client);}finally{client.release();}
 }
}
