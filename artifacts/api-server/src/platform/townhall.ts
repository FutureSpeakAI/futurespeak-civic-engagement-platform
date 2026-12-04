import {z} from "zod";
import {query,transaction,assert,audit,uid} from "./database";
import {requireActor,privileged,hasRole,type Actor} from "./auth";
import {clean} from "./content";
import {authorityLock,currentAuthority,effectiveIdentities,verifyTownhallAuthority,townhallGovernance} from "./townhall-authority";

const https=z.string().url().refine(s=>s.startsWith("https://"),"Use an HTTPS evidence source.");
const reviewer=(who:Actor|null)=>!!who&&who.status==="active"&&who.emailVerified&&hasRole(who,"owner","administrator","moderator","editor")&&who.mfaVerified;
const ok=(message:string,data:any={})=>({ok:true,message,data});
function view(row:any,privateAccess=false){
 const result:any={id:row.id,title:row.title,body:row.body,state:row.state,public:row.public,
  officeId:row.office_id,...(privateAccess&&row.state!=="removed"?{civicContext:row.civic_context}:{}),reply:row.reply,attribution:row.attribution,
  ...(row.state!=="removed"&&row.reply&&row.reply_identity?{replyIdentity:Object.fromEntries(["affiliation","displayName","termLabel","candidacyLabel","electionLabel","contextStartsAt","contextEndsAt","contextVersion","electionVersion"].filter(k=>row.reply_identity[k]!=null).map(k=>[k,row.reply_identity[k]]))}:{}),version:row.version,
  createdAt:row.created_at,updatedAt:row.updated_at,history:row.history};
 if(privateAccess)Object.assign(result,{privateNote:row.private_note,attachmentIds:row.attachment_ids,
   deliveryEvidence:row.delivery_evidence,responseDueAt:row.response_due_at,authorId:row.author_id,
   publicationConsent:row.publication_consent,residentAttribution:row.resident_attribution,
   ...(row.preparation_key?{preparationKey:row.preparation_key}:{})});
  if(row.resident_attribution==="pseudonym"&&row.author_name)result.authorName=row.author_name;
 return result;
}
export async function townhallAction(who:Actor|null,action:string,id:string,value:any){
 if(action==="townhall-desk"){
  const staff=reviewer(who);
   const rows=await query(`SELECT q.*,u.name AS author_name,
    (SELECT draft_key FROM civic_preparation_links l WHERE l.question_id=q.id AND l.user_id=$1 LIMIT 1) AS preparation_key
    FROM townhall_questions q LEFT JOIN "user" u ON u.id=q.author_id
    WHERE q.public=true OR q.author_id=$1 OR $2 ORDER BY q.updated_at DESC LIMIT 200`,[who?.id||null,staff]);
  const offices=await query("SELECT id,data,status FROM civic_directory ORDER BY data->>'office'");
  const identities=await effectiveIdentities();
  return ok("Questions and recorded office attribution. This service sends no messages.",{
   questions:rows.map(r=>({...view(r,staff||r.author_id===who?.id),
     ...(staff?{duplicateOf:r.duplicate_of}:{}),
     ...(r.duplicate_of&&rows.some(target=>target.id===r.duplicate_of&&(target.public||staff||target.author_id===who?.id))?{groupedWith:r.duplicate_of}:{}),
    canEdit:r.author_id===who?.id&&r.state!=="removed",
    canReply:r.public&&identities.some(i=>i.user_id===who?.id&&i.office_id===r.office_id)})),offices,
   identities:identities.map(r=>({officeId:r.office_id,affiliation:r.affiliation,verifiedAt:r.verified_at,name:r.name})),
   canReview:staff,canWrite:!!who&&who.status==="active"&&who.emailVerified});
 }
 requireActor(who);assert(who.status==="active"&&who.emailVerified,403,"An active verified account is required.");
 if(["townhall-governance","townhall-governance-save"].includes(action))return townhallGovernance(who,action,id,value);
  if(["townhall-reply","townhall-group","townhall-review"].includes(action)||action==="townhall-save"&&id)z.string().uuid().parse(id);
 if(action==="townhall-office-verify"){
  return verifyTownhallAuthority(who,value);
 }
 if(action==="townhall-save"){
  const d=z.object({requestKey:z.string().uuid(),title:z.string().trim().min(5).max(200),
    body:z.string().trim().min(10).max(12000),officeId:z.string().min(1).max(200).nullable().optional(),
   privateNote:z.string().max(4000).default(""),attachmentIds:z.array(z.string().uuid()).max(5).default([]),
    publicationConsent:z.boolean().default(false),residentAttribution:z.enum(["anonymous","pseudonym"]).default("anonymous"),
   version:z.number().int().positive().optional()}).strict().parse(value);
  return transaction(async c=>{
    if(d.officeId)assert((await query("SELECT 1 FROM civic_directory WHERE id=$1",[d.officeId],c)).length,404,"Office not found.");
    for(const mediaId of [...d.attachmentIds].sort()){
     assert((await query("SELECT 1 FROM media WHERE id=$1 AND owner_id=$2 AND status='ready' FOR UPDATE",[mediaId,who.id],c)).length,403,"Use only your own validated private attachment.");
     const shared=await query(`SELECT 1 WHERE EXISTS(SELECT 1 FROM media_references WHERE media_id=$1)
      OR EXISTS(SELECT 1 FROM membership WHERE profile::text LIKE '%'||$1||'%')
      OR EXISTS(SELECT 1 FROM installation WHERE data->>'logo' LIKE '%'||$1||'%')`,[mediaId],c);
     assert(shared.length===0,409,"Use a newly uploaded private attachment, not a file used in a profile or publication.");
     await query("UPDATE media SET privacy_scope='townhall' WHERE id=$1",[mediaId],c);
    }
   if(!id){
     const [row]=await query(`INSERT INTO townhall_questions(id,author_id,request_key,title,body,office_id,private_note,attachment_ids,publication_consent,resident_attribution)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(author_id,request_key) DO NOTHING RETURNING *`,
      [uid(),who.id,d.requestKey,clean(d.title),clean(d.body),d.officeId||null,clean(d.privateNote),JSON.stringify(d.attachmentIds),d.publicationConsent,d.residentAttribution],c);
    const saved=row||(await query("SELECT * FROM townhall_questions WHERE author_id=$1 AND request_key=$2",[who.id,d.requestKey],c))[0];
    assert(saved.title===clean(d.title)&&saved.body===clean(d.body),409,"This retry identifier belongs to different text.");
     assert(saved.publication_consent===d.publicationConsent&&saved.resident_attribution===d.residentAttribution,409,"Consent or attribution changed. Edit the saved question explicitly.");
     assert(saved.office_id===(d.officeId||null)&&saved.private_note===clean(d.privateNote)&&JSON.stringify(saved.attachment_ids)===JSON.stringify(d.attachmentIds),409,"Question details changed. Edit the saved question explicitly.");
    if(row)await audit(who.id,action,row.id,{version:1},c);
     return ok(row?"Question saved privately as suggested. Nothing was sent.":"Existing question returned with its current review state unchanged. This retry sent nothing.",view(saved,true));
   }
   const [row]=await query("SELECT * FROM townhall_questions WHERE id=$1 FOR UPDATE",[id],c);
   assert(row&&row.author_id===who.id,404,"Question not found.");
   assert(row.version===d.version&&row.state!=="removed",409,"The question changed. Reload before editing.");
   // Changed text must be reviewed again; the history never stores old text.
   const [saved]=await query(`UPDATE townhall_questions SET title=$2,body=$3,office_id=$4,private_note=$5,
     attachment_ids=$6,publication_consent=$8,resident_attribution=$9,duplicate_of=NULL,public=false,state='suggested',reply='',attribution='No verified office reply',
    delivery_evidence='{}',response_due_at=NULL,version=version+1,updated_at=now(),
    history=history||$7::jsonb WHERE id=$1 RETURNING *`,
    [id,clean(d.title),clean(d.body),d.officeId||null,clean(d.privateNote),JSON.stringify(d.attachmentIds),
      JSON.stringify([{version:row.version+1,action:"corrected; review required",at:new Date().toISOString()}]),d.publicationConsent,d.residentAttribution],c);
   await audit(who.id,action,id,{version:saved.version},c);return ok("Correction saved privately for fresh review.",view(saved,true));
  });
 }
 if(action==="townhall-reply"){
   const d=z.object({version:z.number().int().positive(),body:z.string().trim().min(10).max(12000),publicationConsent:z.literal(true)}).strict().parse(value);
  return transaction(async c=>{
    await authorityLock(c);
   const [q]=await query("SELECT * FROM townhall_questions WHERE id=$1 FOR UPDATE",[id],c);
   assert(q&&q.public,404,"Question not found.");assert(q.version===d.version,409,"Question changed. Reload.");
    const identity=await currentAuthority(who.id,q.office_id,c);
    assert(identity,403,"A currently effective, independently reviewed term or candidacy binding is required. Your account session does not extend expired authority.");
   const attribution=identity.affiliation==="office"?"Verified office reply":identity.affiliation==="staff"?"Verified office staff reply":"Verified campaign identity — not an office reply";
   const [saved]=await query(`UPDATE townhall_questions SET reply=$2,attribution=$3,
     state=CASE WHEN $4='campaign' THEN state ELSE 'answered' END,version=version+1,updated_at=now(),
      history=history||$5::jsonb,reply_identity=$6::jsonb
     WHERE id=$1 RETURNING *`,[id,clean(d.body),attribution,identity.affiliation,
       JSON.stringify([{version:q.version+1,action:q.reply?"office-attributed reply corrected":"office-attributed reply recorded",at:new Date().toISOString(),attribution,authorityId:identity.id,termId:identity.term_id,candidacyId:identity.candidacy_id}]),
       JSON.stringify({authorityId:identity.id,userId:who.id,displayName:who.name,affiliation:identity.affiliation,termId:identity.term_id,candidacyId:identity.candidacy_id,
        contextVersion:identity.context_version,electionVersion:identity.election_version,termLabel:identity.term_label,candidacyLabel:identity.candidacy_label,electionLabel:identity.election_label,
        contextStartsAt:identity.context_starts_at,contextEndsAt:identity.context_ends_at,validFrom:identity.valid_from,validUntil:identity.valid_until})],c);
   await audit(who.id,action,id,{affiliation:identity.affiliation,version:saved.version},c);
   return ok("Reply recorded with its reviewed attribution. No external message was sent.",view(saved));
  });
 }
  privileged(who,"owner","administrator","moderator","editor");
  if(action==="townhall-group"){
   const d=z.object({version:z.number().int().positive(),duplicateOf:z.string().uuid().nullable(),reason:z.string().trim().min(10).max(1000)}).strict().parse(value);
   return transaction(async c=>{
    await query("SELECT pg_advisory_xact_lock(hashtext('townhall-question-groups'))",[],c);
    const rows=await query("SELECT * FROM townhall_questions WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",[[id,...(d.duplicateOf?[d.duplicateOf]:[])]],c);
    const row=rows.find(r=>r.id===id);assert(row&&row.state!=="removed",404,"Question not found.");assert(row.version===d.version,409,"Question changed. Reload.");
    if(d.duplicateOf){
     assert(d.duplicateOf!==id&&rows.some(r=>r.id===d.duplicateOf&&r.state!=="removed"),409,"Choose another available question.");
     const chain=await query(`WITH RECURSIVE chain AS(
      SELECT id,duplicate_of,ARRAY[id] AS visited FROM townhall_questions WHERE id=$1
      UNION ALL SELECT q.id,q.duplicate_of,ch.visited||q.id FROM townhall_questions q JOIN chain ch ON q.id=ch.duplicate_of WHERE NOT q.id=ANY(ch.visited))
      SELECT id FROM chain WHERE id=$2`,[d.duplicateOf,id],c);
     assert(chain.length===0,409,"Question groups cannot contain a cycle.");
    }
    const [saved]=await query(`UPDATE townhall_questions SET duplicate_of=$2,version=version+1,updated_at=now(),
     history=history||$3::jsonb WHERE id=$1 RETURNING *`,[id,d.duplicateOf,JSON.stringify([{version:row.version+1,action:d.duplicateOf?"grouped with a related question":"question ungrouped",at:new Date().toISOString()}])],c);
    await audit(who.id,action,id,{duplicateOf:d.duplicateOf,reason:clean(d.reason),version:saved.version},c);
    return ok("Question grouping recorded. Attribution and publication consent remain separate.",view(saved,true));
   });
  }
 if(action==="townhall-review"){
  const d=z.object({version:z.number().int().positive(),state:z.enum(["ready-to-send","sent","unanswered","declined","answered","removed"]),
   public:z.boolean(),reason:z.string().trim().min(10).max(1000),receipt:z.string().max(2000).optional(),
    evidenceUrl:https.optional(),responseDueAt:z.string().datetime().optional(),reply:z.string().max(12000).optional(),
    replyPublicationBasis:z.enum(["public-source","explicit-permission"]).optional()}).strict().parse(value);
  return transaction(async c=>{
   const [row]=await query("SELECT * FROM townhall_questions WHERE id=$1 FOR UPDATE",[id],c);
   assert(row,404,"Question not found.");assert(row.version===d.version,409,"Question changed. Reload.");
   assert(row.state!=="removed",409,"Removed material cannot be restored from revision history.");
    assert(!d.public||d.state==="removed"||row.publication_consent,409,"The resident must explicitly consent to publication of this question.");
   const evidence={...row.delivery_evidence};
    const replyChanged=d.reply!==undefined&&clean(d.reply)!==row.reply;
    const publicationBasis=d.replyPublicationBasis||(!replyChanged?row.delivery_evidence?.response?.publicationBasis:undefined);
    const existingOnSiteReply=!replyChanged&&row.attribution.startsWith("Verified ");
   if(d.state==="sent"){
    assert(d.receipt&&d.evidenceUrl,409,"A reviewed delivery receipt and source are required; preparation is not sending.");
    evidence.sent={receipt:clean(d.receipt),source:d.evidenceUrl,reviewedBy:who.id,at:new Date().toISOString()};
   }
   if(d.state==="unanswered")assert(evidence.sent&&row.response_due_at&&new Date(row.response_due_at)<new Date(),409,"Recorded delivery and a passed response date are required.");
   if(["declined","answered"].includes(d.state)){
    assert(d.evidenceUrl&&d.receipt&&d.reply,409,"A reviewed response and its source evidence are required.");
     evidence.response={receipt:clean(d.receipt),source:d.evidenceUrl,reviewedBy:who.id,at:new Date().toISOString(),publicationBasis:publicationBasis||null};
   }
    if(d.public&&(d.reply||row.reply)&&!d.state.includes("removed"))assert(
     publicationBasis||existingOnSiteReply,
     409,"Record a public source or explicit permission before publishing independently received correspondence.");
   const removed=d.state==="removed";
   const [saved]=await query(`UPDATE townhall_questions SET state=$2,public=$3,delivery_evidence=$4,
    response_due_at=coalesce($5,response_due_at),reply=$6,attribution=$7,
    title=CASE WHEN $8 THEN 'Removed for privacy' ELSE title END,
    body=CASE WHEN $8 THEN '' ELSE body END,private_note=CASE WHEN $8 THEN '' ELSE private_note END,
     attachment_ids=CASE WHEN $8 THEN '[]'::jsonb ELSE attachment_ids END,
     publication_consent=CASE WHEN $8 THEN false ELSE publication_consent END,
     resident_attribution=CASE WHEN $8 THEN 'anonymous' ELSE resident_attribution END,
     duplicate_of=CASE WHEN $8 THEN NULL ELSE duplicate_of END,
    history=CASE WHEN $8 THEN $9::jsonb ELSE history||$9::jsonb END,version=version+1,updated_at=now()
    WHERE id=$1 RETURNING *`,
    [id,d.state,!removed&&d.public,JSON.stringify(removed?{}:evidence),d.responseDueAt||null,
     removed?"":clean(d.reply||row.reply),removed?"Removed":d.reply?"Reviewed independently received response":row.attribution,removed,
     JSON.stringify([{version:row.version+1,action:removed?"removed for privacy":d.state,at:new Date().toISOString()}])],c);
   await audit(who.id,action,id,{state:d.state,version:saved.version},c);
    return ok(removed?"Question and response removed from town hall views. Separately uploaded files remain private under their original permissions.":"Reviewed status saved. No message was sent.",view(saved,true));
  });
 }
 assert(false,404,"Unknown town hall operation.");
}
