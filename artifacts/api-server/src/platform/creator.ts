import {Router} from "express";
import {actor,requireActor,privileged,type Actor} from "./auth";
import {query,assert,transaction,audit} from "./database";
import {serialize,readable,visibilitySql} from "./content";
import {queueMediaDeletion,referencedMedia} from "./media-access";
import {privateConfig} from "./config";

const pageNumber=(value:unknown)=>Math.floor(Math.min(100000,Math.max(1,Number(value)||1)));
const joins=`FROM content c LEFT JOIN content p ON p.id=c.parent LEFT JOIN "user" u ON u.id=c.author_id`;
const selection=`c.*,p.kind AS parent_kind,p.status AS parent_status,p.author_id AS parent_author_id,p.data AS parent_data,coalesce(u.name,c.author_name) AS public_name`;
export async function profileHistory(who:Actor|null,id:string,kind="overview",page=1){
  const [person]=await query("SELECT profile FROM membership WHERE user_id=$1",[id]);assert(person,404,"Profile not found.");
  if(!person.profile.publicHistory)return {items:[],total:0,posts:0,comments:0,page:1,pages:1,historyVisible:false};
  const values:any[]=[id];
  const visibility=visibilitySql(who,values,true);
  // Apply the viewer's existing mute/block choices to both rows and counts,
  // including a comment's parent. Ownership never bypasses profile visibility.
  let suppression="";
  if(who){
    values.push(who.id);
    suppression=` AND NOT EXISTS(SELECT 1 FROM interactions i WHERE i.user_id=$${values.length}
      AND ((i.type='mute' AND i.record_id IN(c.id,c.parent))
        OR(i.type='block' AND i.record_id IN(c.author_id,p.author_id))))`;
  }
  // Parent publication and viewer/module rules also apply to comments. Neither
  // author ownership nor a staff role makes private records profile history.
  const where=`c.author_id=$1 AND c.kind IN('article','topic','comment') AND c.status='published' AND ${visibility}${suppression}`;
  const [counts]=await query(`SELECT count(*) FILTER(WHERE c.kind<>'comment')::int AS posts,count(*) FILTER(WHERE c.kind='comment')::int AS comments ${joins} WHERE ${where}`,values);
  const filter=kind==="posts"?" AND c.kind<>'comment'":kind==="comments"?" AND c.kind='comment'":"";
  const total=kind==="posts"?counts.posts:kind==="comments"?counts.comments:counts.posts+counts.comments;
  const rows=await query(`SELECT ${selection},p.title AS parent_title ${joins} WHERE ${where}${filter} ORDER BY c.created_at DESC,c.id DESC LIMIT 20 OFFSET ${(page-1)*20}`,values);
  const items=await Promise.all(rows.filter(r=>readable(who,r)).map(async r=>({...await serialize(r,who),parentTitle:r.parent_title||"",excerpt:r.body.slice(0,280)})));
  return {items,total,...counts,page,pages:Math.max(1,Math.ceil(total/20)),historyVisible:true};
}
export const creatorRouter=Router();
creatorRouter.get("/profiles/history",async(req,res)=>{
  res.json(await profileHistory(await actor(req),String(req.query.profileId||""),String(req.query.kind||"overview"),pageNumber(req.query.page)));
});
creatorRouter.get("/creator/workspace",async(req,res)=>{
  const who=await actor(req);requireActor(who);
  const administration=req.query.scope==="administration";
  if(administration)privileged(who,"owner","administrator");
  const page=pageNumber(req.query.page),values:any[]=administration?[]:[who.id];
  let where=`${administration?"":"c.author_id=$1 AND "}c.kind IN('article','topic','comment') AND ${visibilitySql(who,values)}`;
  if(["article","topic","comment"].includes(String(req.query.kind))){values.push(req.query.kind);where+=` AND c.kind=$${values.length}`;}
  if(req.query.status){values.push(String(req.query.status));where+=` AND c.status=$${values.length}`;}
  const [{total}]=await query(`SELECT count(*)::int AS total ${joins} WHERE ${where}`,values);
  const rows=await query(`SELECT ${selection},p.title AS parent_title ${joins} WHERE ${where} ORDER BY c.updated_at DESC,c.id DESC LIMIT 20 OFFSET ${(page-1)*20}`,values);
  const items=await Promise.all(rows.filter(r=>readable(who,r)).map(async r=>{
    const item=await serialize(r,who);
    // Existing records only: current active interactions, not lifetime reach.
    // Private/unpublished items deliberately have no audience metrics.
    const currentPublished=r.status==="published"&&!r.demonstration&&readable(null,r);
    const replies=r.kind==="comment"?(await query("SELECT count(*)::int AS total FROM content WHERE kind='comment' AND status='published' AND data->>'replyTo'=$1",[r.id]))[0].total:item.replyCount||0;
    return {...item,parentTitle:r.parent_title||"",metrics:currentPublished?{
      replies,reactions:item.reactions||0,activeVotes:item.data?.upvoteCount||0
    }:null};
  }));
  res.json({items,total,page,pages:Math.max(1,Math.ceil(total/20)),scope:administration?"administration":"mine",observedAt:new Date().toISOString(),
    coverage:"Current stored published content and active interactions at observation time, including existing records. Deleted interactions are not lifetime totals. Demonstration records and unpublished work have no audience metrics.",
    measurementWindow:"Current state, not a date-range or lifetime measurement",
    views:null,uniqueReaders:null,shareActivations:null,downloads:null,trackedSince:null});
});
creatorRouter.get("/creator/files",async(req,res)=>{
  const who=await actor(req);requireActor(who);
  const administration=req.query.scope==="administration";
  if(administration)privileged(who,"owner","administrator");
  const page=pageNumber(req.query.page),values=administration?[]:[who.id];
  const where=`m.privacy_scope='general'${administration?"":" AND m.owner_id=$1"}`;
  const [{total}]=await query(`SELECT count(*)::int AS total FROM media m WHERE ${where}`,values);
  const rows=await query(`SELECT m.id,m.owner_id,m.filename,m.description,m.alt,m.content_type,m.size,m.status,m.created_at FROM media m WHERE ${where} ORDER BY m.created_at DESC,m.id DESC LIMIT 20 OFFSET ${(page-1)*20}`,values);
  const items=await Promise.all(rows.map(async row=>{
    const uses=await query(`SELECT ${selection},r.is_current ${joins} JOIN media_references r ON r.record_id=c.id WHERE r.media_id=$1 ORDER BY c.updated_at DESC,c.id`,[row.id]);
    const visible=uses.filter(r=>readable(who,r));
    const [avatar]=await query("SELECT 1 FROM membership WHERE user_id=$1 AND profile->>'avatar'=$2",[row.owner_id,`/api/media/${row.id}`]);
    const [brand]=await query("SELECT 1 FROM installation WHERE data->>'logo'=$1",[`/api/media/${row.id}`]);
    const used=uses.length>0||!!avatar||!!brand||privateConfig().logo===`/api/media/${row.id}`;
    return {id:row.id,filename:row.filename||row.alt||"Content file",description:row.description||row.alt,contentType:row.content_type,size:row.size,status:row.status,createdAt:row.created_at,url:`/api/media/${row.id}`,owned:row.owner_id===who.id,
      canDelete:row.owner_id===who.id&&!used,usageRestricted:visible.length<uses.length,
      deletionReason:used?"Used by current content, retained version history, a profile or branding. Referenced originals cannot be destructively removed.":null,
      uses:visible.map(r=>({id:r.id,kind:r.kind,title:r.title,parent:r.parent,status:r.status,current:r.is_current}))};
  }));
  res.json({items,total,page,pages:Math.max(1,Math.ceil(total/20)),supportedTypes:["image/png","image/jpeg","image/webp","application/pdf"],maxBytes:5*1024*1024,
    privacy:"Unattached originals stay private. References follow current content visibility; retained revisions do not make private files public. An unused owned general asset may be reclassified for confidential town-hall use, after which general libraries, article and branding reuse are denied. Eligibility evidence is separate and ordinary intake remains closed. Unused-file removal revokes access and queues retryable storage cleanup, not certified physical erasure of all provider backups."});
});
export async function contentFileAction(who:Actor|null,action:string,id:string|undefined,value:any){
  requireActor(who);assert(who.status==="active",403,"Restricted accounts cannot manage files.");
  return transaction(async c=>{
    const [file]=await query("SELECT * FROM media WHERE id=$1 AND owner_id=$2 AND privacy_scope='general' FOR UPDATE",[id,who.id],c);
    assert(file,404,"Owned content file not found.");
    if(action==="content-file-update"){
      assert(typeof value?.description==="string"&&value.description.trim().length>0&&value.description.length<=500,400,"Provide a description of 1–500 characters.");
      await query("UPDATE media SET description=$2,alt=$2 WHERE id=$1",[id,value.description.trim()],c);
      await audit(who.id,action,file.id,{},c);return {ok:true,message:"Description saved."};
    }
    const [use]=await query("SELECT 1 FROM media_references WHERE media_id=$1 LIMIT 1",[id],c);
    const [avatar]=await query("SELECT 1 FROM membership WHERE user_id=$1 AND profile->>'avatar'=$2",[who.id,`/api/media/${id}`],c);
    const [brand]=await query("SELECT 1 FROM installation WHERE data->>'logo'=$1",[`/api/media/${id}`],c);
    assert(!use&&!avatar&&!brand&&!referencedMedia(privateConfig().logo).includes(file.id),409,"This file is used by content, retained history, a profile or branding. It cannot be removed.");
    // Revoke serving immediately; durable deletion uses the existing retrying worker.
    await query("DELETE FROM media WHERE id=$1",[id],c);await queueMediaDeletion(file.storage_key,`owned-removal:${file.id}`,c,file.status==="ready"?0:660);
    await audit(who.id,action,file.id,{},c);return {ok:true,message:"File access removed. Stored bytes are queued for retryable cleanup; provider backups are not certified deleted."};
  });
}
