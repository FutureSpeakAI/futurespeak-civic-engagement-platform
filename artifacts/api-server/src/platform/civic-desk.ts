import {z} from "zod";
import {query,transaction,assert,audit,uid} from "./database";
import {privileged,hasRole,type Actor} from "./auth";
import {clean,readable} from "./content";
import {civicRemindersAvailable} from "./civic-reminders";
import {civicMaintenanceRead} from "./civic-maintenance";

const https=z.string().url().refine(s=>s.startsWith("https://"),"Use an HTTPS source.");
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>{
 const d=new Date(s+"T12:00:00Z");return Number.isFinite(+d)&&d.toISOString().slice(0,10)===s;
},"Use a real calendar date.");
const instant=z.string().datetime({offset:true});
const review=z.object({
 method:z.string().trim().min(3).max(500),evidenceReviewedAt:instant.nullable().optional(),evidenceReviewedDate:day.optional(),
 fetchedAt:instant.nullable().optional(),fetchStatus:z.string().max(500),
 limitations:z.string().max(10000).default(""),nextAction:z.string().min(3).max(3000),
 coverage:z.string().max(5000).default(""),bodyIds:z.array(z.string().uuid()).max(100).default([])
}).strict();
const participation=z.object({
 observeUrl:https.optional(),remoteSpeakingUrl:https.optional(),writtenCommentUrl:https.optional(),
 registrationUrl:https.optional(),deadline:instant.optional(),deadlineDate:day.optional(),
 deadlineLabel:z.string().max(300).optional(),callbackNote:z.string().max(3000).optional(),
 specialMeetingNote:z.string().max(3000).optional(),accommodationContact:z.string().max(500).optional(),
 preferredAccommodationDate:day.optional(),boundaryUrl:https.optional(),
}).strict();
const occurrence=z.object({
 bodyId:z.string().uuid().optional(),officeId:z.string().min(1).max(200).optional(),
 canonicalKey:z.string().trim().min(3).max(250),title:z.string().trim().min(3).max(200),
 type:z.enum(["government-meeting","club-social","community-event","training","deadline"]),
 dateOnly:day.optional(),startsAt:instant.optional(),endsAt:instant.optional(),
 timezone:z.string().default("America/Chicago").refine(s=>{try{new Intl.DateTimeFormat("en",{timeZone:s});return true;}catch{return false;}}),
 agendaState:z.enum(["published","pending","unverified"]).optional(),
 venue:z.string().max(1000).optional(),sourceNote:z.string().max(10000).optional(),
 reviewRequired:z.boolean().optional(),relatedBodyIds:z.array(z.string().uuid()).max(30).optional(),
 certainty:z.enum(["confirmed","provisional","canceled"]),bodyOrOrganizer:z.string().max(300),
 areaOrJurisdiction:z.string().max(300),sourceUrl:https,recurrence:z.string().max(300).optional(),
 supersedesDate:z.string().max(100).optional(),
 access:z.object({watch:z.boolean().nullable().optional(),speakRemotely:z.boolean().nullable().optional(),writtenComments:z.boolean().nullable().optional()}).strict().default({}),
 participation:participation.default({}),
}).strict().superRefine((r,c)=>{
 if(!r.dateOnly&&!r.startsAt)c.addIssue({code:"custom",message:"Provide a sourced start instant or a calendar-only date."});
 if(r.dateOnly&&r.startsAt)c.addIssue({code:"custom",message:"A date-only listing must not invent a start time."});
 if(r.endsAt&&(!r.startsAt||Date.parse(r.endsAt)<=Date.parse(r.startsAt)))c.addIssue({code:"custom",message:"An end must follow a sourced start."});
});
export {occurrence as civicOccurrenceSchema,review as civicSourceReviewSchema};
const ok=(message:string,data:any={})=>({ok:true,message,data});
const staff=(who:Actor|null)=>!!who&&hasRole(who,"owner","administrator","organizer")&&who.mfaVerified;
export function civicOccurrenceView(row:any){
 const d=row.data,stale=Date.parse(d.sourceCheckedAt)<Date.now()-31*86400000;
 const uncertaintyLabels:string[]=[];
 if(d.dateOnly)uncertaintyLabels.push("Date only; start time not confirmed");
 if(d.recurrence)uncertaintyLabels.push("Recurrence is descriptive; individual future occurrences are not inferred");
 if(stale)uncertaintyLabels.push("Source needs a fresh review");
 if(d.conflicted)uncertaintyLabels.push("Sources conflict; do not treat this occurrence as confirmed");
 if(d.certainty!=="confirmed")uncertaintyLabels.push(d.certainty);
 if(d.reviewRequired)uncertaintyLabels.push("Private source review; unresolved classification");
 const status=d.certainty==="canceled"?"Canceled":d.reviewRequired?"Private review":d.conflicted?"Conflicting sources":stale?"Needs source review":d.dateOnly?"Date only":d.certainty==="confirmed"?"Confirmed":"Provisional";
 return {id:row.id,version:row.version,canonicalKey:row.canonical_key,title:d.title,type:d.type,status,
  startsAt:d.startsAt||null,endsAt:d.endsAt||null,dateOnly:d.dateOnly||null,timezone:d.timezone,
  bodyOrOrganizer:d.bodyOrOrganizer,areaOrJurisdiction:d.areaOrJurisdiction,access:d.access,
  sourceLinks:d.observations.map((o:any)=>({label:o.label,url:o.url})),sourceCheckedAt:d.sourceCheckedAt,
  registrationDeadline:d.participation.deadline||null,registrationDeadlineDate:d.participation.deadlineDate||null,
  registrationDeadlineLabel:d.participation.deadlineLabel||"Registration deadline not listed",
  accessibilityStatus:d.participation.accommodationContact?"Contact the listed source about accommodations":"Accommodation details not listed",
  uncertaintyLabels,data:d,href:d.sourceUrl};
}
function escapeIcs(s:string){return s.replace(/\\/g,"\\\\").replace(/\n/g,"\\n").replace(/,/g,"\\,").replace(/;/g,"\\;").replace(/\r/g,"");}
export function civicCalendarIcs(rows:any[]){
 const lines=["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Civic Engagement Platform//Sourced civic calendar//EN","CALSCALE:GREGORIAN","METHOD:PUBLISH"];
 for(const row of rows){
  const d=row.data,view=civicOccurrenceView(row);
  const utc=(s:string)=>new Date(s).toISOString().replace(/[-:]/g,"").replace(/\.\d{3}Z$/,"Z");
  lines.push(d.dateOnly?"BEGIN:VTODO":"BEGIN:VEVENT",`UID:${row.id}@futurespeak.invalid`,`SEQUENCE:${row.version}`,`DTSTAMP:${utc(new Date(row.updated_at).toISOString())}`);
  if(d.dateOnly){
   // A DATE-valued VEVENT is an all-day event in calendar clients. A dated task
   // preserves the known day without fabricating an all-day meeting or midnight.
   lines.push(`DUE;VALUE=DATE:${d.dateOnly.replace(/-/g,"")}`);
  }
  else lines.push(`DTSTART:${utc(d.startsAt)}`);
  if(d.endsAt)lines.push(`DTEND:${utc(d.endsAt)}`);
  lines.push(`SUMMARY:${escapeIcs(d.title)}`,`URL:${escapeIcs(d.sourceUrl)}`,
   ...(d.venue?[`LOCATION:${escapeIcs(d.venue)}`]:[]),
   `DESCRIPTION:${escapeIcs([view.status,...view.uncertaintyLabels,
    `Body: ${d.bodyOrOrganizer}`,`Agenda: ${d.agendaState||"unverified"}`,
    d.sourceNote,...Object.entries(d.participation).map(([key,value])=>`${key}: ${value}`),
    ...Object.entries(d.access).map(([key,value])=>`${key}: ${value===true?"yes":value===false?"no":"not established"}`),
    `Source reviewed: ${d.sourceCheckedAt}`].filter(Boolean).join("; "))}`,
   `X-FUTURESPEAK-TIMEZONE:${escapeIcs(d.timezone)}`,
   ...(d.dateOnly?["X-FUTURESPEAK-TIME-UNKNOWN:TRUE"]:[]),
   `STATUS:${d.certainty==="canceled"?"CANCELLED":d.dateOnly?"NEEDS-ACTION":view.status==="Confirmed"?"CONFIRMED":"TENTATIVE"}`,d.dateOnly?"END:VTODO":"END:VEVENT");
 }
 return [...lines,"END:VCALENDAR",""].join("\r\n");
}
export async function civicDeskAction(who:Actor|null,action:string,id:string,value:any){
 if(action==="civic-maintenance-read"){
  privileged(who,"owner","administrator","organizer");
  return ok("Current private source and policy review; no activation.",await civicMaintenanceRead());
 }
 const [installation]=await query("SELECT data->'modules' AS modules FROM installation WHERE id=1");
 assert(installation?.modules?.organizing!==false,404,"The civic calendar is disabled for this installation.");
 if(action==="civic-desk"||action==="civic-calendar-export"){
  const rows=(await query("SELECT * FROM civic_occurrences ORDER BY coalesce(data->>'startsAt',data->>'dateOnly'),id")).filter(r=>!r.data.reviewRequired||staff(who));
  if(action==="civic-calendar-export")return ok("Sourced listings visible to you; private-review states are labeled. No RSVP or private participation is included.",{calendar:civicCalendarIcs(rows),filename:"civic-calendar.ics"});
   const sources=await query("SELECT s.*,(SELECT (i.details->>'records')::int FROM civic_imports i WHERE i.source_id=s.id ORDER BY i.observed_at DESC,i.id DESC LIMIT 1) AS latest_count FROM civic_sources s ORDER BY label");
  const agendas=(await query("SELECT * FROM civic_agendas WHERE status='reviewed' OR $1",[staff(who)])).filter(a=>rows.some(r=>r.id===a.occurrence_id));
  const published=await query("SELECT * FROM content WHERE kind='event' AND status='published' AND NOT demonstration");
  const canonical=new Map<string,string>(),dated=new Map<string,string>();
  const sourceKey=(value:any)=>{
   try{const u=new URL(value);u.hash="";return u.href;}catch{return "";}
  };
  for(const record of published.filter(r=>readable(who,r))){
   const d=record.data||{};
   if(d.civicCanonicalKey)canonical.set(String(d.civicCanonicalKey),record.id);
   const value=typeof d.startsAt==="string"?d.startsAt:"";
   const day=typeof d.dateOnly==="string"?d.dateOnly:/^\d{4}-\d{2}-\d{2}$/.test(value)?value:"";
   for(const raw of[d.sourceUrl,...(Array.isArray(d.sourceLinks)?d.sourceLinks.map((x:any)=>x.url):[])]){
    const url=sourceKey(raw);if(!url)continue;
    if(day)dated.set(`${url}|date:${day}`,record.id);
    else if(Number.isFinite(Date.parse(value)))dated.set(`${url}|instant:${Date.parse(value)}`,record.id);
   }
  }
  return ok("Sourced calendar; availability and review dates are explicit.",{
    remindersAvailable:await civicRemindersAvailable(),
    canRemind:!!who&&who.status==="active"&&who.emailVerified&&who.approval==="approved"&&!!who.eligibilityAccepted,
    reminders:who?(await query("SELECT occurrence_id AS \"occurrenceId\",enabled FROM civic_reminders WHERE user_id=$1",[who.id])):[],
    events:rows.map(r=>{
    const d=r.data,url=sourceKey(d.sourceUrl);
    const key=d.dateOnly?`${url}|date:${d.dateOnly}`:`${url}|instant:${Date.parse(d.startsAt)}`;
    return {...civicOccurrenceView(r),linkedPublishedRecordId:canonical.get(r.canonical_key)||dated.get(key)||null};
   }),canReview:staff(who),
    sources:sources.map(s=>({id:s.id,url:s.url,label:s.label,checkedAt:s.checked_at,status:s.status==="ok"&&s.latest_count===0?"ok-empty":s.status,error:s.error,version:s.version,...staff(who)?{review:s.review}:{}})),
   agendas:agendas.map(a=>({id:a.id,occurrenceId:a.occurrence_id,documentUrl:a.document_url,documentVersion:a.document_version,
    summary:a.summary,status:a.status,decision:a.decision,version:a.version})),
  });
 }
 privileged(who,"owner","administrator","organizer");
 if(action==="civic-import"){
  const d=z.object({sourceId:z.string().regex(/^[a-z0-9-]{3,100}$/),label:z.string().trim().min(3).max(200),url:https,
   observedAt:instant,records:z.array(occurrence).max(200),error:z.string().max(2000).optional(),review:review.optional()}).strict().parse(value);
  assert(Date.parse(d.observedAt)<=Date.now()+300000,400,"A source review cannot be recorded in the future.");
  assert(!d.error||d.records.length===0,400,"A failed source must not supply supposedly confirmed records.");
  return transaction(async c=>{
   await query("SELECT pg_advisory_xact_lock(hashtext($1))",["civic-import"],c);
   const [oldSource]=await query("SELECT review,version,status,error,checked_at FROM civic_sources WHERE id=$1 FOR UPDATE",[d.sourceId],c);
   await query(`INSERT INTO civic_sources(id,url,label,checked_at,status,error) VALUES($1,$2,$3,$4,$5,$6)
    ON CONFLICT(id) DO UPDATE SET url=excluded.url,label=excluded.label,checked_at=excluded.checked_at,
    status=excluded.status,error=excluded.error,version=civic_sources.version+1`,
    [d.sourceId,d.url,clean(d.label),d.observedAt,d.error?"failed":"ok",clean(d.error||"")],c);
   if(d.review){
    assert((!d.review.evidenceReviewedAt||Date.parse(d.review.evidenceReviewedAt)<=Date.now()+300000)&&(!d.review.fetchedAt||Date.parse(d.review.fetchedAt)<=Date.now()+300000),400,"Source dates cannot be in the future.");
    await query("UPDATE civic_sources SET review=$2 WHERE id=$1",[d.sourceId,JSON.stringify({...d.review,history:[...(oldSource?.review?.history||[]),...(oldSource?[{version:oldSource.version,at:oldSource.checked_at,status:oldSource.status,error:oldSource.error,review:{...oldSource.review,history:undefined}}]:[])]})],c);
   }
   const conflicts:string[]=[];
   for(const raw of d.records){
    const item={...raw,title:clean(raw.title),bodyOrOrganizer:clean(raw.bodyOrOrganizer),areaOrJurisdiction:clean(raw.areaOrJurisdiction)};
    const [prior]=await query("SELECT * FROM civic_occurrences WHERE canonical_key=$1 FOR UPDATE",[item.canonicalKey],c);
    if(item.bodyId)assert((await query("SELECT 1 FROM civic_bodies WHERE id=$1",[item.bodyId],c)).length,404,"Governing body context not found.");
    if(item.officeId)assert((await query("SELECT 1 FROM civic_directory WHERE id=$1",[item.officeId],c)).length,404,"Office context not found.");
    const observation={sourceId:d.sourceId,url:item.sourceUrl,label:d.label,at:d.observedAt,date:item.startsAt||item.dateOnly};
    const old=prior?.data;
    const changedTime=old&&(old.startsAt||old.dateOnly)!==(item.startsAt||item.dateOnly);
    const conflicted=!!(old?.conflicted||changedTime&&!item.supersedesDate);
    if(conflicted)conflicts.push(item.canonicalKey);
    const observations=[...(old?.observations||[]).filter((o:any)=>o.sourceId!==d.sourceId),observation];
    const history=old?.history||[];
    if(old&&JSON.stringify({...old,observations:undefined,history:undefined,sourceCheckedAt:undefined})!==JSON.stringify({...item,conflicted,observations:undefined,history:undefined,sourceCheckedAt:undefined}))
     history.push({version:prior.version,date:old.startsAt||old.dateOnly,certainty:old.certainty,sourceCheckedAt:old.sourceCheckedAt});
    const data={...item,sourceId:d.sourceId,conflicted,observations,history,sourceCheckedAt:d.observedAt};
    // A byte-identical repeat is a source observation, not a new event or award.
    if(prior&&JSON.stringify(prior.data)===JSON.stringify(data))continue;
    await query(`INSERT INTO civic_occurrences(id,canonical_key,data,body_id,office_id) VALUES($1,$2,$3,($3::jsonb->>'bodyId')::uuid,$3::jsonb->>'officeId')
     ON CONFLICT(canonical_key) DO UPDATE SET data=excluded.data,body_id=excluded.body_id,office_id=excluded.office_id,version=civic_occurrences.version+1,updated_at=now()`,
     [prior?.id||uid(),item.canonicalKey,JSON.stringify(data)],c);
    const material=(v:any)=>{const {observations,history,sourceCheckedAt,sourceId,...fields}=v;return fields;};
    if(prior&&JSON.stringify(material(old))!==JSON.stringify(material(data)))
     await query("UPDATE civic_agendas SET status='unverified',reviewed_by=NULL,reviewed_at=NULL,version=version+1 WHERE occurrence_id=$1 AND status='reviewed'",[prior.id],c);
   }
   await query("INSERT INTO civic_imports(id,source_id,imported_by,observed_at,status,details) VALUES($1,$2,$3,$4,$5,$6)",
    [uid(),d.sourceId,who.id,d.observedAt,d.error?"failed":conflicts.length?"conflict":"ok",JSON.stringify({records:d.records.length,conflicts,error:clean(d.error||"")})],c);
   await audit(who.id,action,d.sourceId,{records:d.records.length,conflicts:conflicts.length,status:d.error?"failed":"ok"},c);
   return ok(d.error?"Source failure recorded for review. Existing listings were not erased.":"Source observations stored without sending or awarding anything.",{records:d.records.length,conflicts});
  });
 }
 if(action==="civic-agenda-save"){
  const d=z.object({occurrenceId:z.string().uuid(),documentUrl:https,documentVersion:z.string().trim().min(1).max(200),
   summary:z.string().trim().min(10).max(12000),decision:z.string().max(4000).default(""),version:z.number().int().positive().optional()}).strict().parse(value);
  return transaction(async c=>{
   if(!id){
    id=uid();await query("INSERT INTO civic_agendas(id,occurrence_id,document_url,document_version,summary,status,decision) VALUES($1,$2,$3,$4,$5,'unverified',$6)",
     [id,d.occurrenceId,d.documentUrl,clean(d.documentVersion),clean(d.summary),clean(d.decision)],c);
   }else{
    const changed=await query(`UPDATE civic_agendas SET document_url=$2,document_version=$3,summary=$4,decision=$5,
     status='unverified',reviewed_by=NULL,reviewed_at=NULL,version=version+1
     WHERE id=$1 AND version=$6 AND occurrence_id=$7 RETURNING id`,
     [id,d.documentUrl,clean(d.documentVersion),clean(d.summary),clean(d.decision),d.version,d.occurrenceId],c);
    assert(changed.length,409,"The document changed. Reload before saving.");
   }
   await audit(who.id,action,id,{documentVersion:d.documentVersion},c);
   return ok("Saved as unverified extraction; human source review is required before public display.",{id});
  });
 }
 if(action==="civic-agenda-review"){
  const d=z.object({version:z.number().int().positive(),reason:z.string().trim().min(10).max(1000)}).strict().parse(value);
  return transaction(async c=>{
   const changed=await query("UPDATE civic_agendas SET status='reviewed',reviewed_by=$2,reviewed_at=now(),version=version+1 WHERE id=$1 AND version=$3 AND status='unverified' RETURNING id",[id,who.id,d.version],c);
   assert(changed.length,409,"The extraction changed or was already reviewed. Reload.");
   await audit(who.id,action,id,{reason:clean(d.reason),version:d.version+1},c);
   return ok("Current document version reviewed; a later edit requires a fresh review.");
  });
 }
 assert(false,404,"Unknown civic operation.");
}
