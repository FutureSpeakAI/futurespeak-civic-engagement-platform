import {z} from "zod";
import type {PoolClient} from "pg";
import {query,transaction,assert,audit,uid} from "./database";
import {privileged,type Actor} from "./auth";

// Every decision uses current database context and wall-clock time, never a
// cached session role or a worker-updated "expired" flag. End bounds are exclusive.
const effective=`a.revoked_at IS NULL AND a.valid_from<=clock_timestamp() AND a.valid_until>clock_timestamp()
 AND ((a.affiliation IN ('office','staff') AND t.status='active' AND t.version=a.context_version
 AND t.office_id=a.office_id AND t.starts_at<=clock_timestamp() AND t.ends_at>clock_timestamp()
 AND (a.affiliation<>'office' OR t.holder_id=a.user_id))
 OR (a.affiliation='campaign' AND c.status='active' AND e.status='active' AND c.version=a.context_version AND e.version=a.election_version
 AND c.office_id=a.office_id AND c.starts_at<=clock_timestamp() AND c.ends_at>clock_timestamp()))`;
const joins=`FROM townhall_authorities a LEFT JOIN townhall_terms t ON t.id=a.term_id
 LEFT JOIN townhall_candidacies c ON c.id=a.candidacy_id LEFT JOIN townhall_elections e ON e.id=c.election_id`;
export const authorityLock=(client:PoolClient)=>query("SELECT pg_advisory_xact_lock(hashtextextended('townhall-authority',0))",[],client);
export async function currentAuthority(userId:string,officeId:string,client?:PoolClient){
 const [row]=await query(`SELECT a.*,t.label AS term_label,c.label AS candidacy_label,e.label AS election_label,
 coalesce(t.starts_at,c.starts_at) AS context_starts_at,coalesce(t.ends_at,c.ends_at) AS context_ends_at
 ${joins} WHERE a.user_id=$1 AND a.office_id=$2 AND ${effective}
 ORDER BY a.verified_at DESC,a.id DESC LIMIT 1`,[userId,officeId],client);
 return row;
}
export async function effectiveIdentities(){
 return query(`SELECT a.user_id,a.office_id,a.affiliation,a.verified_at,u.name ${joins}
 JOIN "user" u ON u.id=a.user_id WHERE ${effective}`);
}
const date=z.string().datetime({offset:true});
const status=z.enum(["active","revoked"]);
const version=z.number().int().positive().optional();
const text=z.string().trim().min(3).max(300);
export async function townhallGovernance(who:Actor,action:string,id:string,value:any){
 privileged(who,"owner","administrator");
 if(action==="townhall-governance"){
  const [offices,bodies,terms,elections,candidacies,authorities,history]=await Promise.all([
   query("SELECT id,data,status FROM civic_directory ORDER BY data->>'office'"),
   query("SELECT * FROM civic_bodies ORDER BY name,id"),
   query(`SELECT id,office_id AS "officeId",holder_id AS "holderId",label,starts_at AS "startsAt",ends_at AS "endsAt",status,version FROM townhall_terms ORDER BY starts_at DESC,id`),
   query(`SELECT id,label,election_date::text AS "electionDate",status,version FROM townhall_elections ORDER BY election_date DESC,id`),
   query(`SELECT id,office_id AS "officeId",election_id AS "electionId",user_id AS "userId",label,starts_at AS "startsAt",ends_at AS "endsAt",status,version FROM townhall_candidacies ORDER BY starts_at DESC,id`),
   query(`SELECT a.id,a.user_id AS "userId",a.office_id AS "officeId",a.affiliation,a.term_id AS "termId",
    a.candidacy_id AS "candidacyId",a.valid_from AS "validFrom",a.valid_until AS "validUntil",
    a.revoked_at AS "revokedAt",a.reason,a.verification_method AS "verificationMethod",
    a.verification_source AS "verificationSource",a.version,(${effective}) AS effective,
    CASE WHEN a.revoked_at IS NOT NULL THEN 'Explicitly revoked or replaced; a fresh independent review is required.'
    WHEN clock_timestamp()<a.valid_from THEN 'The reviewed authority has not started.'
    WHEN clock_timestamp()>=a.valid_until THEN 'The reviewed authority reached its exclusive expiry.'
    WHEN NOT(${effective}) THEN 'The bound term, candidacy or election changed or ended; independent review is required.'
    ELSE 'Currently within the independently reviewed context and time bounds.' END AS "statusReason"
    ${joins} ORDER BY a.verified_at DESC,a.id`),
   query(`SELECT id,action,target,created_at AS "createdAt",detail FROM audit WHERE action LIKE 'townhall-governance%' OR action='townhall-office-verify' ORDER BY created_at DESC,id DESC LIMIT 100`)
  ]);
  return {ok:true,message:"Independently reviewed, time-bound reply authority. No outreach is enabled.",data:{offices,bodies,terms,elections,candidacies,authorities,history}};
 }
 return transaction(async client=>{
  await authorityLock(client);
  if(value.entity==="revoke-authority"){
   const d=z.object({entity:z.literal("revoke-authority"),authorityId:z.string().uuid(),reason:z.string().trim().min(10).max(1000),version:z.number().int().positive()}).strict().parse(value);
   const rows=await query("UPDATE townhall_authorities SET revoked_at=clock_timestamp(),reason=$2,version=version+1 WHERE id=$1 AND version=$3 AND revoked_at IS NULL RETURNING id",[d.authorityId,d.reason,d.version],client);
   assert(rows.length,409,"Authority changed or was already revoked. Reload its current status.");
   await audit(who.id,"townhall-governance-revoke",d.authorityId,{reason:d.reason},client);
   return {ok:true,message:"Reply authority revoked. Historical replies retain their original attribution."};
  }
  let table:string,columns:string[],values:any[],d:any;
  switch(value.entity){
   case "body":
    d=z.object({entity:z.literal("body"),name:text,version}).strict().parse(value);
    table="civic_bodies";columns=["name"];values=[d.name];break;
   case "term":
    d=z.object({entity:z.literal("term"),officeId:z.string().min(1).max(200),holderId:z.string().min(1),label:text,startsAt:date,endsAt:date,status,version}).strict().parse(value);
    assert(Date.parse(d.endsAt)>Date.parse(d.startsAt),400,"The term end must follow its start.");
    assert((await query('SELECT 1 FROM "user" WHERE id=$1',[d.holderId],client)).length,404,"Officeholder account not found.");
    table="townhall_terms";columns=["office_id","holder_id","label","starts_at","ends_at","status"];values=[d.officeId,d.holderId,d.label,d.startsAt,d.endsAt,d.status];break;
   case "election":
    d=z.object({entity:z.literal("election"),label:text,electionDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),status,version}).strict().parse(value);
    table="townhall_elections";columns=["label","election_date","status"];values=[d.label,d.electionDate,d.status];break;
   case "candidacy":
    d=z.object({entity:z.literal("candidacy"),officeId:z.string().min(1).max(200),electionId:z.string().uuid(),userId:z.string().min(1),label:text,startsAt:date,endsAt:date,status,version}).strict().parse(value);
    assert(Date.parse(d.endsAt)>Date.parse(d.startsAt),400,"The candidacy end must follow its start.");
    assert((await query('SELECT 1 FROM "user" WHERE id=$1',[d.userId],client)).length,404,"Candidate account not found.");
    assert((await query("SELECT 1 FROM townhall_elections WHERE id=$1",[d.electionId],client)).length,404,"Election not found.");
    table="townhall_candidacies";columns=["office_id","election_id","user_id","label","starts_at","ends_at","status"];values=[d.officeId,d.electionId,d.userId,d.label,d.startsAt,d.endsAt,d.status];break;
   default: assert(false,400,"Choose a supported governance record.");
  }
  if(d.officeId)assert((await query("SELECT 1 FROM civic_directory WHERE id=$1",[d.officeId],client)).length,404,"Office not found.");
  if(id)z.string().uuid().parse(id);
  const key=id||uid();
  let rows:any[];
  if(id){
   assert(d.version,400,"Supply the current record version.");
   // These table/column names come exclusively from the fixed switch above.
   rows=await query(`UPDATE ${table!} SET ${columns!.map((c,i)=>`${c}=$${i+2}`).join(",")},version=version+1 WHERE id=$1 AND version=$${values!.length+2} RETURNING id,version`,[key,...values!,d.version],client);
   assert(rows.length,409,"This governance record changed. Reload before editing.");
  }else{
   assert(!d.version,409,"A new governance record cannot have a saved version.");
   rows=await query(`INSERT INTO ${table!}(id,${columns!.join(",")}) VALUES(${[key,...values!].map((_,i)=>`$${i+1}`).join(",")}) RETURNING id,version`,[key,...values!],client);
  }
  await audit(who.id,`townhall-governance-${d.entity}`,key,{...d,version:rows[0].version},client);
  return {ok:true,message:"Governance context saved. Current reply permissions are recalculated immediately.",data:rows[0]};
 });
}
export async function verifyTownhallAuthority(who:Actor,value:any){
 privileged(who,"owner","administrator");
 const d=z.object({userId:z.string().min(1),officeId:z.string().min(1).max(200),affiliation:z.enum(["office","staff","campaign"]),
  method:z.string().trim().min(10).max(1000),source:z.string().url().refine(s=>s.startsWith("https://")),
  termId:z.string().uuid().optional(),candidacyId:z.string().uuid().optional(),validFrom:date.optional(),validUntil:date.optional()}).strict().parse(value);
 assert(d.userId!==who.id,403,"An independent authorized reviewer must verify an office identity.");
 assert(d.affiliation==="campaign"?!!d.candidacyId&&!d.termId:!!d.termId&&!d.candidacyId,400,"Bind campaign authority to a candidacy, or office/staff authority to an officeholder term.");
 return transaction(async client=>{
  await authorityLock(client);
  assert((await query('SELECT 1 FROM "user" WHERE id=$1',[d.userId],client)).length,404,"Identity account not found.");
  const [context]=d.affiliation==="campaign"?
   await query("SELECT c.*,e.version AS election_version FROM townhall_candidacies c JOIN townhall_elections e ON e.id=c.election_id WHERE c.id=$1 AND e.status='active'",[d.candidacyId],client):
   await query("SELECT * FROM townhall_terms WHERE id=$1",[d.termId],client);
  assert(context&&context.office_id===d.officeId&&context.status==="active",400,"Choose an active context for this office.");
  assert(d.affiliation!=="office"||context.holder_id===d.userId,400,"Official authority must belong to the term's reviewed officeholder.");
  const from=d.validFrom||new Date(context.starts_at).toISOString(),until=d.validUntil||new Date(context.ends_at).toISOString();
  assert(Date.parse(from)>=new Date(context.starts_at).getTime()&&Date.parse(until)<=new Date(context.ends_at).getTime()&&Date.parse(until)>Date.parse(from),400,"Authority dates must lie within the term or candidacy.");
  const key=uid();
  await query("UPDATE townhall_authorities SET revoked_at=clock_timestamp(),reason='Replaced by a new independently reviewed binding',version=version+1 WHERE user_id=$1 AND office_id=$2 AND revoked_at IS NULL",[d.userId,d.officeId],client);
  await query(`INSERT INTO townhall_authorities(id,user_id,office_id,affiliation,term_id,candidacy_id,valid_from,valid_until,verification_method,verification_source,verified_by,context_version,election_version)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,[key,d.userId,d.officeId,d.affiliation,d.termId||null,d.candidacyId||null,from,until,d.method,d.source,who.id,context.version,context.election_version||null],client);
  await query(`INSERT INTO townhall_office_identities(user_id,office_id,affiliation,verification_method,verification_source,verified_by)
   VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id) DO UPDATE SET office_id=excluded.office_id,affiliation=excluded.affiliation,
   verification_method=excluded.verification_method,verification_source=excluded.verification_source,verified_by=excluded.verified_by,verified_at=now()`,
   [d.userId,d.officeId,d.affiliation,d.method,d.source,who.id],client);
  await audit(who.id,"townhall-office-verify",d.userId,{authorityId:key,officeId:d.officeId,affiliation:d.affiliation,termId:d.termId,candidacyId:d.candidacyId,validFrom:from,validUntil:until},client);
  return {ok:true,message:"Time-bound identity review recorded. Staff and campaign attribution remain distinct.",data:{id:key}};
 });
}
