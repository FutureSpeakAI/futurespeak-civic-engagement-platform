import type { Request } from "express";
import { timingSafeEqual,createHash } from "node:crypto";
import { z } from "zod";
import {lockBlockPair} from "./member-blocking";
import {mediaAccessible,referencedMedia,discardUnusedUploads,assertGeneralMedia,assertImageMedia} from "./media-access";
import {queueSocial} from "./social-queue";
import {composerDestinations} from "./composer";
import { query, assert, uid, transaction, audit, throttle } from "./database";
import { requireActor, privileged, hasRole, award, type Actor } from "./auth";
import { clean, safeUrl, record, readable, serialize, manager, moderator, editor, scoped } from "./content";
import { defaults, integrations, origin,ownerSetupEnabled,privateConfig } from "./config";
import { organizing } from "./organizing";
import { checkout, billingPortal } from "./payments";
import {paymentOperation} from "./payment-operations";
import {newsletterAction} from "./newsletter";
import {newsletterCampaignAction} from "./newsletter-campaigns";
import { uploadUrl, confirmUpload } from "./media";
import {memberDraft,eventFollowup} from "./issues";
import {operationalHealth} from "./operations";
import {moduleDefaults} from "./modules";
import {politicalCapitalAction,recordHelpfulCommentCapital,reverseVotesForDeletedVoter,privateVoteHistory} from "./political-capital";
import {townhallAction} from "./townhall";
import {civicDeskAction} from "./civic-desk";
import {civicPreparation} from "./civic-preparation";
import {mailFeedbackStatus} from "./mail-feedback";

function restrictionState(subject:any,id:string){
  return createHash("sha256").update(JSON.stringify([id,subject.status,subject.reason||null,subject.restricted_until?new Date(subject.restricted_until).toISOString():null])).digest("hex");
}

async function sourceReviewEvidence(row:any,reviewer:string,client:import("pg").PoolClient){
  // The existing append-only revision store retains the exact text reviewed,
  // not whatever an author might subsequently put at the same comment ID.
  await query("INSERT INTO revisions(id,record_id,version,snapshot,actor) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",[uid(),row.id,row.version,JSON.stringify(row),reviewer],client);
  const [saved]=await query("SELECT id,version,snapshot FROM revisions WHERE record_id=$1 AND version=$2",[row.id,row.version],client);
  assert(saved&&saved.snapshot.body===row.body&&saved.snapshot.author_id===row.author_id&&saved.snapshot.parent===row.parent,409,"The saved review evidence differs from this contribution. Reload before reviewing.");
  return {id:saved.id,version:saved.version,hash:createHash("sha256").update(row.body).digest("hex")};
}

const settingsSchema=z.object({
  name:z.string().min(2).max(100).optional(),tagline:z.string().max(200).optional(),
  supportPayee:z.string().max(200).optional(),supportWording:z.string().max(200).optional(),
  politicalCapitalLabel:z.string().trim().min(1).max(40).optional(),
  timezone:z.string().max(100).optional(),canonicalUrl:z.string().url().optional(),
  contactEmail:z.string().email().optional().or(z.literal("")),policyText:z.string().max(20000).optional(),
  primary:z.preprocess(v=>v===""?undefined:v,z.string().regex(/^#[0-9a-fA-F]{6}$/).optional()),
  accent:z.preprocess(v=>v===""?undefined:v,z.string().regex(/^#[0-9a-fA-F]{6}$/).optional()),
  logo:z.string().max(2000).optional(),sourceUrl:z.string().url().optional(),categories:z.array(z.string().min(1).max(100)).min(1).max(20).optional(),
  modules:z.object(Object.fromEntries(Object.keys(moduleDefaults).map(k=>[k,z.boolean().optional()]))).strict().optional(),
});
const profileSchema=z.object({name:z.string().min(2).max(80),bio:z.string().max(2000).optional(),locality:z.string().max(200).optional(),avatar:z.string().max(2000).optional(),publicBio:z.boolean().optional(),publicAvatar:z.boolean().optional(),publicLocality:z.boolean().optional(),publicHistory:z.boolean().optional(),publicAchievements:z.boolean().optional(),publicPoliticalCapital:z.boolean().optional(),publicPoliticalCapitalBadges:z.array(z.enum(["First Dispatch","Thread Builder","Following the Agenda","On the Record","Receipts Included","Follow Through","Make Room"])).max(7).optional()});
function sameSecret(a:string,b:string){const digest=(s:string)=>createHash("sha256").update(s).digest();return timingSafeEqual(digest(a),digest(b));}
export async function exportAccount(who: Actor) {
  const content=await query("SELECT id,kind,title,body,status,category,parent,data,created_at,updated_at FROM content WHERE author_id=$1",[who.id]);
  const commitments=await query("SELECT record_id,kind,status,consent,attendance,created_at FROM commitments WHERE user_id=$1",[who.id]);
  const payments=await query("SELECT id,amount,currency,status,receipt_url,recurring,created_at FROM payments WHERE user_id=$1",[who.id]);
  const paymentTransactions=await query("SELECT t.* FROM payment_transactions t JOIN payments p ON p.id=t.payment_id WHERE p.user_id=$1 ORDER BY t.created_at DESC",[who.id]);
  const consent=await query("SELECT purpose,granted,policy_version,created_at FROM consent_history WHERE subject_id=$1 OR($2=true AND subject_id IN(SELECT id FROM newsletter WHERE email=$3))",[who.id,who.emailVerified,who.email]);
  const newsletter=who.emailVerified?await query("SELECT email,consent,confirmed,created_at,confirmed_at,unsubscribed_at FROM newsletter WHERE email=$1",[who.email]):[];
  const newsletterIssues=await query("SELECT id,subject,body,status,created_at,updated_at FROM newsletter_campaigns WHERE created_by=$1",[who.id]);
  const newsletterDeliveries=who.emailVerified?await query("SELECT d.campaign_id,j.status,j.provider_id,j.updated_at FROM newsletter_deliveries d JOIN newsletter n ON n.id=d.subscriber_id JOIN jobs j ON j.id=d.job_id WHERE n.email=$1",[who.email]):[];
  const achievements=await query("SELECT a.id,a.revoked,r.title,e.event,e.evidence,v.version AS \"evidenceVersion\" FROM achievements a JOIN content r ON r.id=a.rule_id JOIN achievement_events e ON e.id=a.event_id LEFT JOIN revisions v ON v.id=e.evidence AND e.event='accepted-source' WHERE a.user_id=$1",[who.id]);
  const politicalCapital=await query("SELECT id,origin,amount,reason,base_amount AS \"baseAward\",evidence_label AS \"evidenceLabel\",activity_date::text AS date FROM political_capital_ledger WHERE user_id=$1 ORDER BY created_at DESC",[who.id]);
  const civicContributions=await query("SELECT id,category,evidence_key AS \"evidenceKey\",description,evidence_label AS \"evidenceLabel\",completion_state AS \"completionState\",status,awarded_amount AS \"awardedAmount\",base_amount AS \"baseAward\",activity_date::text AS date FROM civic_contributions WHERE user_id=$1 ORDER BY created_at DESC",[who.id]);
  const interactions=await query("SELECT record_id,type,created_at FROM interactions WHERE user_id=$1",[who.id]);
  const notifications=await query("SELECT record_id,type,created_at,read_at FROM notifications WHERE user_id=$1",[who.id]);
  const media=await query("SELECT id,content_type,size,alt,status,created_at FROM media WHERE owner_id=$1",[who.id]);
  const loginProviders=await query('SELECT "providerId","accountId","createdAt" FROM account WHERE "userId"=$1',[who.id]);
  const drafts=await query("SELECT draft_key,record_id,kind,body,title,version,updated_at FROM member_drafts WHERE user_id=$1",[who.id]);
  const privateVotes=await privateVoteHistory(who);
  const appeals=await query("SELECT id,ledger_id AS \"ledgerId\",contribution_id AS \"contributionId\",reason,status,response,version,created_at AS \"createdAt\" FROM political_capital_appeals WHERE user_id=$1 ORDER BY created_at DESC",[who.id]);
  const townhallQuestions=await query("SELECT id,title,body,state,public,reply,private_note AS \"privateNote\",history,version,created_at AS \"createdAt\" FROM townhall_questions WHERE author_id=$1",[who.id]);
  const [capitalConfig]=await query("SELECT coalesce(nullif(data->>'politicalCapitalLabel',''),'Political capital') AS label FROM installation WHERE id=1");
  const civicReminders=await query("SELECT occurrence_id AS \"occurrenceId\",enabled,created_at AS \"createdAt\",withdrawn_at AS \"withdrawnAt\" FROM civic_reminders WHERE user_id=$1",[who.id]);
  return {exportedAt:new Date().toISOString(),politicalCapitalLabel:capitalConfig.label,profile:{name:who.name,email:who.email,...who.profile},roles:who.roles,preferences:who.preferences,content,commitments,payments,paymentTransactions,consent,newsletter,newsletterIssues,newsletterDeliveries,achievements,politicalCapital,civicContributions,privateVotes,appeals,interactions,notifications,media,loginProviders,drafts,townhallQuestions,civicReminders};
}
import {prelaunchAction} from "./prelaunch-actions";
import {eraseEligibilityForAccount} from "./eligibility";
import {civicReminderAction} from "./civic-reminders";
import {contentFileAction} from "./creator";
export async function perform(who: Actor | null, input: any, req: Request): Promise<any> {
  const {action,id="",value={}}=input; await throttle(`action-ip:${req.ip||"unknown"}`,120,60);
  if(["content-file-update","content-file-delete"].includes(action))return contentFileAction(who,action,id,value);
  if(action.startsWith("prelaunch-"))return prelaunchAction(who,action,id,value,req);
  if(action==="civic-reminder")return civicReminderAction(who,id,value);
  const [features]=await query("SELECT data->'modules' AS modules FROM installation WHERE id=1");
  const feature=features.modules||{};
  if(action.startsWith("townhall-")){
    assert(feature.organizing!==false,409,"Civic organizing is switched off.");
    return townhallAction(who,action,id,value);
  }
  if(["civic-desk","civic-calendar-export","civic-maintenance-read","civic-import","civic-agenda-save","civic-agenda-review"].includes(action)){
    assert(feature.organizing!==false,409,"Civic organizing is switched off.");
    return civicDeskAction(who,action,id,value);
  }
  if(["rsvp","claim-task","assign-task"].includes(action))assert(feature.organizing!==false,409,"Organizing is switched off. Existing commitments can still be cancelled.");
  if(action==="checkout")assert(feature.support!==false,503,"Contributions are not open on this installation.");
  if(["queue-social","retry-social","newsletter","newsletter-campaign-queue"].includes(action))assert(feature.distribution!==false,503,"Distribution is switched off. Existing unsubscribe and cancellation controls remain available.");
  if(["rsvp","cancel-rsvp","claim-task","complete-task","confirm-task","attendance","roster","assign-task","release-task"].includes(action)) return organizing(who,action,id,value);
  if(action==="checkout")return checkout(who,value);
  if(action==="billing-portal")return billingPortal(who);
  if(action==="upload-url")return uploadUrl(who,value);
  if(action==="confirm-upload")return confirmUpload(who,value);
  if(["newsletter","newsletter-confirm","unsubscribe"].includes(action))return newsletterAction(action,value,req.ip||"unknown");
  if(action==="sponsor-inquiry"){
    await throttle(`inquiry:${req.ip}`,3,3600);
    const data=z.object({name:z.string().min(2).max(100),email:z.string().email(),message:z.string().min(10).max(5000)}).parse(value);
    assert(!value.website,400,"Unable to accept submission.");
    await query("INSERT INTO content(id,kind,title,body,status,data) VALUES($1,'inquiry',$2,$3,'open',$4)",[uid(),clean(data.name),clean(data.message),JSON.stringify(data)]);
    return {ok:true,message:"Your inquiry was saved for the owner. No email was sent."};
  }
  if(["ad-impression","ad-click"].includes(action)){
    const row=await record(id);assert(row.kind==="ad"&&readable(null,row),404,"Advertisement unavailable.");
    await throttle(`ad:${action}:${id}:${req.ip}`,10,3600);
    await query(`INSERT INTO ad_metrics(record_id,${action==="ad-click"?"clicks":"impressions"}) VALUES($1,1) ON CONFLICT(record_id,day) DO UPDATE SET ${action==="ad-click"?"clicks=ad_metrics.clicks+1":"impressions=ad_metrics.impressions+1"}`,[id]);
    return {ok:true,message:"Aggregate advertising event recorded.",...(action==="ad-click"?{url:safeUrl(row.data.url,false)}:{})};
  }
  requireActor(who);
  assert(who.status==="active"||["export-account","delete-account","appeal-political-capital"].includes(action),403,"This account is restricted. You may review notices and submit an appeal.");
  if(action==="mail-feedback-status")return mailFeedbackStatus(who,value);
  if(action.startsWith("civic-preparation-")){
    assert(feature.organizing!==false,409,"Civic organizing is switched off.");
    return civicPreparation(who,action,id,value,req.ip||"unknown");
  }
  if(["upvote","political-capital-summary","civic-contribution","review-political-capital-vote","review-civic-contribution","appeal-political-capital","review-political-capital-appeal"].includes(action))
    return politicalCapitalAction(who,action,id,value);
  if(["save-draft","delete-draft"].includes(action))return memberDraft(who,action,id,value);
  if(["prepare-event-followup","event-followups","cancel-event-followup"].includes(action))return eventFollowup(who,action,id,value);
  if(action==="operational-health"){privileged(who,"owner","administrator");return {ok:true,message:"Observed installation health; unknown states are not successful backups or deliveries.",data:await operationalHealth()};}
  if(action==="composer-destinations"){privileged(who,"owner","administrator");return {ok:true,message:"Configured destinations, not a claim of provider verification.",data:await composerDestinations()};}
  if(action==="read-all-notifications"){await query("UPDATE notifications SET read_at=coalesce(read_at,now()) WHERE user_id=$1",[who.id]);return {ok:true,message:"Your current notifications were marked read."};}
  if(action.startsWith("newsletter-campaign"))return newsletterCampaignAction(action,id,value,who);
  if(["bookmark","follow","mute","helpful","block"].includes(action)){
    assert(typeof value.enabled==="boolean",400,"Choose enabled or disabled.");
    if(action!=="block"){const row=await record(id);assert(readable(who,row),404,"Content unavailable.");if(action==="helpful")assert(["comment","topic"].includes(row.kind)&&row.author_id!==who.id,400,"Helpful reactions recognize another member's contribution.");}
    else {assert(id!==who.id,400,"You cannot block yourself.");const [user]=await query('SELECT id FROM "user" WHERE id=$1',[id]);assert(user,404,"Member not found.");}
    if(action==="block")await transaction(async client=>{
      await lockBlockPair(who.id,id,client);
      if(value.enabled)await query("INSERT INTO interactions(user_id,record_id,type) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[who.id,id,action],client);
      else await query("DELETE FROM interactions WHERE user_id=$1 AND record_id=$2 AND type=$3",[who.id,id,action],client);
    });
    else if(value.enabled)await query("INSERT INTO interactions(user_id,record_id,type) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[who.id,id,action]);else await query("DELETE FROM interactions WHERE user_id=$1 AND record_id=$2 AND type=$3",[who.id,id,action]);
    return {ok:true,message:value.enabled?"Preference saved.":"Preference removed."};
  }
  if(action==="profile"){
    const {name,...profile}=profileSchema.parse(value);
    if(profile.avatar){assert(/^\/api\/media\/[a-f0-9-]{36}$/.test(profile.avatar),400,"Upload an avatar using the media control.");for(const mediaId of referencedMedia(profile.avatar))assert(await mediaAccessible(who,mediaId,readable),403,"This avatar is private or unavailable.");}
    const bio=clean(profile.bio||"");
    await transaction(async c=>{
      if(profile.avatar){await assertGeneralMedia(referencedMedia(profile.avatar),c);await assertImageMedia(referencedMedia(profile.avatar),c);}
      await query('SELECT id FROM "user" WHERE id=$1 FOR UPDATE',[who.id],c);
      const [previous]=await query("SELECT profile FROM membership WHERE user_id=$1 FOR UPDATE",[who.id],c);
      const explicit=typeof profile.publicAchievements==="boolean";
      const wasPublic=previous.profile.publicAchievements===true&&!!previous.profile.achievementVisibilityConsentAt;
      if(explicit&&wasPublic!==profile.publicAchievements)await query("INSERT INTO consent_history(id,subject_id,purpose,granted,policy_version) VALUES($1,$2,'public-achievements',$3,'profile-visibility-1')",[uid(),who.id,profile.publicAchievements],c);
      const capitalExplicit=typeof profile.publicPoliticalCapital==="boolean";
      const capitalWasPublic=previous.profile.publicPoliticalCapital===true&&!!previous.profile.politicalCapitalVisibilityConsentAt;
      if(capitalExplicit&&capitalWasPublic!==profile.publicPoliticalCapital)await query("INSERT INTO consent_history(id,subject_id,purpose,granted,policy_version) VALUES($1,$2,'public-political-capital-total',$3,'profile-visibility-1')",[uid(),who.id,profile.publicPoliticalCapital],c);
      const badgesExplicit=Array.isArray(profile.publicPoliticalCapitalBadges);
      const previousBadges=Array.isArray(previous.profile.publicPoliticalCapitalBadges)?previous.profile.publicPoliticalCapitalBadges:[];
      const selectedCapitalBadges=profile.publicPoliticalCapitalBadges||[];
      const badgesChanged=badgesExplicit&&JSON.stringify([...previousBadges].sort())!==JSON.stringify([...selectedCapitalBadges].sort());
      if(badgesChanged)await query("INSERT INTO consent_history(id,subject_id,purpose,granted,policy_version) VALUES($1,$2,'public-political-capital-badges',$3,'profile-visibility-1')",[uid(),who.id,selectedCapitalBadges.length>0],c);
      await query('UPDATE "user" SET name=$2,"updatedAt"=now() WHERE id=$1',[who.id,clean(name)],c);
      await query("UPDATE membership SET profile=profile||$2 WHERE user_id=$1",[who.id,JSON.stringify({...profile,...(explicit?{achievementVisibilityConsentAt:profile.publicAchievements?new Date().toISOString():null}:{}),...(capitalExplicit?{politicalCapitalVisibilityConsentAt:profile.publicPoliticalCapital?new Date().toISOString():null}:{}),...(badgesChanged?{politicalCapitalBadgesVisibilityConsentAt:selectedCapitalBadges.length?new Date().toISOString():null}:{}),bio,locality:clean(profile.locality||"")})],c);
    });
    // Completing a profile is onboarding, not evidence of a useful contribution.
    // Existing onboarding history is retained privately; do not create public
    // reputation merely for filling in a field.
    return {ok:true,message:"Profile saved. Private fields remain private."};
  }
  if(action==="preferences") {
    const p=z.object({replies:z.boolean().optional(),events:z.boolean().optional(),newsletter:z.boolean().optional(),email:z.boolean().optional(),mentions:z.boolean().optional(),tasks:z.boolean().optional(),issues:z.boolean().optional(),politicalCapital:z.boolean().optional(),cadence:z.enum(["in_app","immediate","daily","weekly"]).optional()}).strict().parse(value);
    await query("UPDATE membership SET preferences=preferences||$2 WHERE user_id=$1",[who.id,JSON.stringify(p)]);return {ok:true,message:"Notification preferences saved. Delivery depends on configured providers."};
  }
  if(action==="read-notification"){
    const changed=await query("UPDATE notifications SET read_at=coalesce(read_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id",[id,who.id]);
    assert(changed.length,404,"Notification not found.");return {ok:true,message:"Notification marked as read."};
  }
  if(action==="setup"||action==="settings"){
    if(action==="setup"){
      await throttle(`owner-setup:${req.ip}`,5,3600);
      assert(ownerSetupEnabled(),503,"Owner activation is disabled. Configure a unique OWNER_SETUP_SECRET of at least 32 characters privately, restart the API, and return here.");
      assert(sameSecret(String(value.secret||""),process.env.OWNER_SETUP_SECRET!),403,"Owner activation secret was not accepted.");
      assert(who.twoFactorEnabled&&who.mfaVerified,403,"Set up and verify two-factor authentication in this session before owner activation.");
    }else privileged(who,"owner");
    const settings=settingsSchema.parse(value);
    if(settings.canonicalUrl)settings.canonicalUrl=safeUrl(settings.canonicalUrl,false);
    if(settings.sourceUrl)settings.sourceUrl=safeUrl(settings.sourceUrl,false);
    if(settings.logo){
      if(settings.logo==="/api/brand")assert(privateConfig().logo==="/api/brand",400,"No separate runtime brand asset is configured.");
      else{
        const mediaId=/^\/api\/media\/([a-zA-Z0-9-]+)$/.exec(settings.logo)?.[1];
        const media=mediaId?await query("SELECT id FROM media WHERE id=$1 AND status='ready' AND privacy_scope='general' AND content_type IN('image/png','image/jpeg','image/webp')",[mediaId]):[];
        assert(media.length,400,"Use an uploaded, validated logo.");
      }
    }
    if(settings.timezone)try{new Intl.DateTimeFormat("en",{timeZone:settings.timezone}).format();}catch{assert(false,400,"Use a valid IANA timezone.");}
    await transaction(async c=>{
      if(settings.logo&&settings.logo!=="/api/brand"){
        const ids=referencedMedia(settings.logo);
        await assertGeneralMedia(ids,c);await assertImageMedia(ids,c);
        const [ready]=await query("SELECT 1 FROM media WHERE id=$1 AND status='ready'",[ids[0]],c);
        assert(ready,400,"Use an uploaded, validated logo.");
      }
      const [current]=await query("SELECT owner_activated,data FROM installation WHERE id=1 FOR UPDATE",[],c);
      if(action==="setup"){assert(!current.owner_activated,409,"An owner has already activated this installation.");await query("UPDATE membership SET roles=ARRAY['owner','member'] WHERE user_id=$1",[who.id],c);}
      if(settings.politicalCapitalLabel&&settings.politicalCapitalLabel!==(current.data.politicalCapitalLabel||"Political capital")){
        const history=Array.isArray(current.data.politicalCapitalLabelHistory)?current.data.politicalCapitalLabelHistory:[];
        await query("UPDATE installation SET data=jsonb_set(data,'{politicalCapitalLabelHistory}',$1::jsonb) WHERE id=1",
          [JSON.stringify([...history,{version:history.length+1,previous:current.data.politicalCapitalLabel||"Political capital",label:settings.politicalCapitalLabel,changedAt:new Date().toISOString(),changedBy:who.id}])],c);
      }
      await query("UPDATE installation SET data=data||$1,owner_activated=owner_activated OR $2 WHERE id=1",[JSON.stringify(settings),action==="setup"],c);
      await audit(who.id,action,"installation",{fields:Object.keys(settings)},c);
    });return {ok:true,message:action==="setup"?"Owner activation completed.":"Installation settings saved."};
  }
  if(action==="export-account")return {ok:true,message:"Your account export is ready.",data:await exportAccount(who)};
  if(action==="content-delete"){
    const data=z.object({version:z.number().int().positive(),reason:z.string().trim().min(10).max(1000)}).strict().parse(value);
    return transaction(async c=>{
      const [row]=await query("SELECT * FROM content WHERE id=$1 FOR UPDATE",[id],c);
      assert(row&&["article","topic","comment"].includes(row.kind),404,"Contribution not found.");
      assert(row.author_id===who.id||(row.kind==="article"?editor(who):moderator(who)),403,"You cannot remove this contribution.");
      if(row.author_id!==who.id){
        if(row.kind==="article")privileged(who,"owner","administrator","editor");
        else privileged(who,"owner","administrator","moderator");
      }
      assert(row.version===data.version&&row.status!=="deleted",409,"The contribution changed or was already removed. Reload.");
      await query("UPDATE content SET status='deleted',version=version+1,updated_at=now() WHERE id=$1",[id],c);
      await audit(who.id,action,id,{reason:clean(data.reason),version:row.version+1},c);
      return {ok:true,message:"Removed from community views. Private moderation history and legitimate accounting are retained; this is not deletion from provider backups."};
    });
  }
  if(action==="delete-account"){
    assert(value.confirmation==="DELETE",400,"Type DELETE to confirm permanent account deletion.");
    const newsletterChoice=z.enum(["withdraw","retain"]).default("withdraw").parse(value.newsletter);
    assert(!hasRole(who,"owner"),409,"Transfer ownership before deleting the owner account.");
    if(hasRole(who,"administrator","editor","moderator","organizer"))privileged(who,"administrator","editor","moderator","organizer");
    await transaction(async c=>{
      await eraseEligibilityForAccount(who.id,c);
      await query(`UPDATE townhall_questions SET title='Removed for privacy',body='',reply='',private_note='',
        attachment_ids='[]',delivery_evidence='{}',history='[]',public=false,state='removed',author_id=NULL,
        attribution='Removed',version=version+1,updated_at=now() WHERE author_id=$1`,[who.id],c);
      await discardUnusedUploads(who.id,c);
      const events=await query("SELECT record_id FROM commitments WHERE user_id=$1 AND kind='event' AND status='going' ORDER BY record_id",[who.id],c);
      for(const e of events){await query("SELECT id FROM content WHERE id=$1 FOR UPDATE",[e.record_id],c);const [next]=await query("SELECT id FROM commitments WHERE record_id=$1 AND status='waitlisted' ORDER BY created_at LIMIT 1 FOR UPDATE",[e.record_id],c);if(next)await query("UPDATE commitments SET status='going' WHERE id=$1",[next.id],c);}
      await query("UPDATE content SET author_name='Deleted member' WHERE author_id=$1",[who.id],c);
      if(who.emailVerified&&newsletterChoice==="withdraw")await query("DELETE FROM newsletter WHERE email=$1",[who.email],c);
      await query(`UPDATE jobs SET payload='{}',status=CASE WHEN status='sent' THEN 'sent' ELSE 'cancelled' END
        WHERE type='mail' AND(payload->>'notificationUserId'=$2 OR(payload->>'to'=$1 AND(
          ($3=true AND NOT($4=true AND(payload?'newsletterSubscriberId' OR coalesce(payload->>'purpose','') LIKE 'newsletter%')))
          OR payload->>'purpose' IN('verification','password-reset'))))`,
        [who.email,who.id,who.emailVerified,newsletterChoice==="retain"],c);
      await reverseVotesForDeletedVoter(who.id,c);
      await query("DELETE FROM consent_history WHERE subject_id=$1",[who.id],c);
      await query('DELETE FROM "user" WHERE id=$1',[who.id],c);
      await audit(null,"account.deleted","redacted",{retention:"Published contributions are anonymized; financial and moderation audit evidence retained."},c);
    });return {ok:true,message:`Account deleted. Published contributions were anonymized; legally necessary payment and moderation records may be retained. ${!who.emailVerified?"Your login email was unverified; any separate newsletter subscription was left unchanged.":newsletterChoice==="retain"?"Your separate newsletter choice was retained.":"A newsletter subscription matching your verified login email was removed."}`};
  }
  if(action==="role"){
    privileged(who,"owner");assert(id!==who.id,409,"Owner self-demotion requires an explicit ownership transfer workflow.");
    const role=z.enum(["administrator","editor","moderator","organizer","member"]).parse(value.role);
    const changed=await query("UPDATE membership SET roles=$2 WHERE user_id=$1 AND NOT('owner'=ANY(roles)) RETURNING user_id",[id,role==="member"?["member"]:[role,"member"]]);assert(changed.length,409,"Member not found, or ownership must be transferred explicitly.");await audit(who.id,"role.changed",id,{role});
    return {ok:true,message:"Role updated. Existing sessions use the new permissions immediately."};
  }
  if(action==="offer-ownership"){
    privileged(who,"owner");assert(value.confirmation==="TRANSFER OWNERSHIP",400,"Confirm the ownership transfer explicitly.");
    const [target]=await query('SELECT m.user_id,u."twoFactorEnabled" FROM membership m JOIN "user" u ON u.id=m.user_id WHERE m.user_id=$1 AND m.status=$2',[id,"active"]);
    assert(target&&id!==who.id&&target.twoFactorEnabled,400,"Choose another active member with verified authenticator enrollment.");
    await transaction(async c=>{
      await query("SELECT id FROM installation WHERE id=1 FOR UPDATE",[],c);
      await query("UPDATE ownership_offers SET status='cancelled' WHERE from_user=$1 AND status='pending'",[who.id],c);
      await query("INSERT INTO ownership_offers(id,from_user,to_user) VALUES($1,$2,$3)",[uid(),who.id,id],c);
      await audit(who.id,action,id,{},c);
    });return {ok:true,message:"Ownership offered for 24 hours. The member must sign in, verify MFA and explicitly accept. No email was sent."};
  }
  if(action==="accept-ownership"||action==="cancel-ownership"){
    assert(who.twoFactorEnabled&&who.mfaVerified,403,"Verify an authenticator code in this session before changing ownership.");
    await transaction(async c=>{
      await query("SELECT id FROM installation WHERE id=1 FOR UPDATE",[],c);
      const [offer]=await query("SELECT * FROM ownership_offers WHERE id=$1 AND status='pending' AND expires_at>now() FOR UPDATE",[id],c);
      assert(offer&&(offer.to_user===who.id||action==="cancel-ownership"&&hasRole(who,"owner")),404,"Active ownership offer not found.");
      if(action==="cancel-ownership"){await query("UPDATE ownership_offers SET status='cancelled' WHERE id=$1",[id],c);return;}
      assert(value.confirmation==="ACCEPT OWNERSHIP",400,"Type ACCEPT OWNERSHIP to confirm this transfer.");
      const [owner]=await query("SELECT roles FROM membership WHERE user_id=$1 FOR UPDATE",[offer.from_user],c);
      assert(owner?.roles.includes("owner"),409,"The offering account is no longer the owner. Ask the current owner for a new offer.");
      await query("UPDATE membership SET roles=array_append(array_remove(roles,'owner'),'administrator') WHERE user_id=$1",[offer.from_user],c);
      await query("UPDATE membership SET roles=ARRAY['owner','member'] WHERE user_id=$1",[who.id],c);
      await query("UPDATE ownership_offers SET status=CASE WHEN id=$1 THEN 'accepted' ELSE 'cancelled' END WHERE status='pending'",[id],c);
      await audit(who.id,action,offer.from_user,{},c);
    });return {ok:true,message:action==="accept-ownership"?"Ownership transferred. The previous owner is now an administrator.":"Ownership offer cancelled."};
  }
  if(action==="restriction-context"||action==="restrict"){
    privileged(who,"owner","administrator","moderator");
    return transaction(async client=>{
    const [target]=await query(`SELECT roles,status,reason,restricted_until FROM membership WHERE user_id=$1${action==="restrict"?" FOR UPDATE":""}`,[id],client);
    assert(id!==who.id&&target&&!target.roles.includes("owner"),403,"This account cannot be restricted.");
    assert(hasRole(who,"owner","administrator")||target.roles.every((role:string)=>role==="member"),403,"Only an owner or administrator may restrict another staff account.");
    if(action==="restriction-context")return {ok:true,message:"Current account restriction loaded. No changes were made.",data:{restrictionState:restrictionState(target,id),restriction:{status:target.status,reason:target.reason,until:target.restricted_until}}};
    assert(typeof value.restrictionState==="string",400,"Load the current restriction before applying a decision.");
    assert(value.restrictionState===restrictionState(target,id),409,"Another review changed this account restriction. Your decision was not applied. Reload the current restriction and review again.");
    const status=z.enum(["active","timeout","banned"]).parse(value.status);assert(typeof value.reason==="string"&&value.reason.length>=5,400,"Provide a moderation reason.");
    if(status==="timeout")assert(value.until&&new Date(value.until)>new Date(),400,"A timeout needs a future end date.");
    if(restrictionState({status,reason:clean(value.reason),restricted_until:status==="timeout"?value.until:null},id)===value.restrictionState)return {ok:true,message:"This exact restriction is already current. No duplicate notice or decision was created."};
    await query("UPDATE membership SET status=$2,restricted_until=$3,reason=$4 WHERE user_id=$1",[id,status,status==="timeout"?value.until:null,clean(value.reason)],client);
    if(status!=="active")await query('DELETE FROM mfa_sessions WHERE session_id IN(SELECT id FROM "session" WHERE "userId"=$1)',[id],client);
    await query("INSERT INTO content(id,kind,title,body,status,data,author_id,author_name) VALUES($1,'report','Account moderation notice',$2,'resolved',$3,NULL,'Moderation team')",[uid(),clean(value.reason),JSON.stringify({subjectId:id,targetId:"account",decision:clean(value.reason),restriction:status})],client);
    await audit(who.id,"account.restricted",id,{status,reason:clean(value.reason)},client);
    return {ok:true,message:"Account restriction and member notice saved."};
    });
  }
  if(action==="moderation-context"){
    privileged(who,"owner","administrator","moderator");
    const row=await record(id);
    assert(["report","appeal","topic","comment","article","issue"].includes(row.kind),400,"Choose a moderation record.");
    let target=row.kind==="report"?row.data.targetId:row.kind==="appeal"?row.parent:row.id;
    if(row.kind==="appeal"&&target!=="account"){const parent=await record(target);if(parent.kind==="report")target=parent.data.targetId;}
    if(target==="account"){
      const [subject]=await query("SELECT roles,status,reason,restricted_until FROM membership WHERE user_id=$1",[row.author_id]);
      assert(subject&&(hasRole(who,"owner","administrator")||subject.roles.every((role:string)=>role==="member")),403,"Only an owner or administrator may review a staff account appeal.");
      return {ok:true,message:"Current restricted review context.",data:{reviewedVersion:row.version,restrictionState:restrictionState(subject,row.author_id),restriction:{status:subject.status,reason:subject.reason,until:subject.restricted_until}}};
    }
    assert(typeof target==="string"&&target.length>0,409,"This review has no available target.");
    const linked=await record(target);
    assert(["topic","comment","article","issue","event","initiative"].includes(linked.kind),400,"This target needs its own management workflow.");
    return {ok:true,message:"Current review context.",data:{reviewedVersion:row.version,target:{id:linked.id,kind:linked.kind,version:linked.version,status:linked.status}}};
  }
  if(action==="moderate-discussion"){
    privileged(who,"owner","administrator","moderator");
    return transaction(async client=>{
    const row=await record(id,client);
    assert(["article","topic","issue"].includes(row.kind)&&["published","locked"].includes(row.status),404,"Published discussion not found.");
    assert(typeof value.reason==="string"&&value.reason.length>=5,400,"Explain the human moderation decision.");
    assert(Number.isInteger(value.version)&&value.version>0,400,"Reload the discussion before reviewing it; a current version is required.");
      const changed=await query("UPDATE content SET status=$2,data=data||$3,version=version+1,updated_at=now() WHERE id=$1 AND version=$4 RETURNING id",[id,["article","issue"].includes(row.kind)?row.status:value.locked?"locked":"published",JSON.stringify({locked:!!value.locked,pinned:!!value.pinned,decision:clean(value.reason)}),value.version],client);
      assert(changed.length===1,409,"Another reviewer changed this discussion. Your settings were not applied. Reload before reviewing again.");
      if(row.author_id)await query("INSERT INTO content(id,kind,title,body,status,data,author_name) VALUES($1,'report','Discussion moderation notice',$2,'resolved',$3,'Moderation team')",[uid(),clean(value.reason),JSON.stringify({subjectId:row.author_id,targetId:id,decision:clean(value.reason)})],client);
      await audit(who.id,"discussion-moderated",id,{locked:!!value.locked,pinned:!!value.pinned,reason:clean(value.reason),reviewedVersion:value.version},client);
      return {ok:true,message:"Discussion settings saved. Article publication status was not changed."};
    });
  }
  if(action==="accept-source"){
    // Editorial source review is not general moderation. Keep the existing
    // reviewer roles and require the same current-session MFA for editors.
    privileged(who,"owner","administrator","editor","moderator");
    assert(Number.isSafeInteger(value?.version)&&value.version>0,400,"Reload the contribution and submit the version you actually reviewed.");
    return transaction(async client=>{
      const initial=await record(id,client);
      assert(initial.kind==="comment"&&initial.parent,400,"Choose a member source contribution.");
      // Match comment saves: parent first, then contribution. An unpublish
      // already holding the article lock must finish before review can commit.
      await query("SELECT id FROM content WHERE id=$1 FOR UPDATE",[initial.parent],client);
      await query("SELECT id FROM content WHERE id=$1 FOR UPDATE",[id],client);
      const row=await record(id,client);
      assert(row.parent===initial.parent,409,"This contribution moved. Reload its current discussion before reviewing.");
      assert(row.kind==="comment"&&row.author_id&&["published","locked"].includes(row.status),400,"Choose a visible member source contribution.");
      const parent=await record(row.parent,client);
      assert(parent.kind==="article"&&["published","locked"].includes(parent.status)&&readable(who,parent)&&readable(who,row),404,"The published reporting and source contribution are unavailable.");
      if(row.data.acceptedSource===true&&row.data.acceptedSourceEvidence){
        const [previous]=await query("SELECT version,snapshot FROM revisions WHERE id=$1 AND record_id=$2",[row.data.acceptedSourceEvidence,id],client);
        assert(previous&&previous.snapshot.body===row.body&&previous.version===row.data.acceptedSourceVersion&&row.data.acceptedSourceHash===createHash("sha256").update(row.body).digest("hex"),409,"The source changed. Reload and review the current contribution.");
        assert(value.version===previous.version,409,"This is not a retry of the reviewed version. Reload the contribution.");
        return {ok:true,message:"Source contribution was already accepted."};
      }
      assert(value.version===row.version,409,"The source changed after you viewed it. Reload and review the current contribution before accepting it.");
      const evidence=await sourceReviewEvidence(row,who.id,client);
      await award(row.author_id,"accepted-source",evidence.id,who.id,client);
      const [event]=await query("SELECT id FROM achievement_events WHERE user_id=$1 AND event='accepted-source' AND evidence=$2",[row.author_id,evidence.id],client);
      assert(event,409,"The reviewed contribution was not recorded.");
      // Legacy unversioned events remain intact. Only an explicit new review
      // can bind an existing, non-revoked badge to genuine fixed-version proof.
      const rebound=await query(`UPDATE achievements a SET event_id=$2 FROM achievement_events old
        WHERE a.user_id=$1 AND a.event_id=old.id AND old.event='accepted-source' AND NOT a.revoked
        AND NOT EXISTS(SELECT 1 FROM revisions v WHERE v.id=old.evidence)
        AND EXISTS(SELECT 1 FROM content r WHERE r.id=a.rule_id AND r.status='enabled' AND r.data->>'event'='accepted-source')
        RETURNING a.id`,[row.author_id,event.id],client);
      await query("UPDATE content SET data=data||$2::jsonb,version=version+1,updated_at=now() WHERE id=$1",[id,JSON.stringify({acceptedSource:true,acceptedSourceAt:new Date().toISOString(),acceptedSourceBy:who.id,acceptedSourceVersion:evidence.version,acceptedSourceEvidence:evidence.id,acceptedSourceHash:evidence.hash})],client);
      await audit(who.id,action,id,{reviewedVersion:evidence.version,evidenceRevisionId:evidence.id,reviewedHash:evidence.hash,legacyBadgeRebound:rebound.map(r=>r.id)},client);
      return {ok:true,message:"Source contribution accepted and eligible achievement evaluated."};
    });
  }
  if(action==="moderate"){
    privileged(who,"owner","administrator","moderator");
    return transaction(async client=>{
    const row=await record(id,client);
    const status=z.enum(["hidden","published","locked","resolved","dismissed","upheld","restored"]).parse(value.status);
    assert(["comment","topic","report","appeal"].includes(row.kind),403,"This record needs its own management workflow.");
    assert(typeof value.reason==="string"&&value.reason.length>=5,400,"Explain the human review decision.");
    if(["topic","comment"].includes(row.kind))assert(["hidden","published","locked"].includes(status),400,"Invalid content moderation status.");
    if(row.kind==="report")assert(["resolved","dismissed"].includes(status),400,"Reports can be resolved or dismissed.");
    if(row.kind==="appeal")assert(["upheld","restored"].includes(status),400,"Appeals can be upheld or restored.");
    let restoration:any=null;
    if(row.kind==="appeal"&&status==="restored"){
      let target=row.parent;if(target!=="account"){const parent=await record(target,client);if(parent.kind==="report")target=parent.data.targetId;}
      if(target==="account"){
        const [subject]=await query("SELECT roles,status,reason,restricted_until FROM membership WHERE user_id=$1 FOR UPDATE",[row.author_id],client);
        assert(subject&&(hasRole(who,"owner","administrator")||subject.roles.every((role:string)=>role==="member")),403,"Only an owner or administrator may restore a staff account.");
        assert(typeof value.restrictionState==="string",400,"Load the current account restriction before restoring it.");
        assert(value.restrictionState===restrictionState(subject,row.author_id),409,"The account restriction changed. No appeal decision or restoration was applied. Review the latest restriction.");
        assert(subject.status!=="active",409,"This account is already active. Review its current state before closing the appeal.");
        restoration={account:true};
      }else{
        const [linked]=await query("SELECT * FROM content WHERE id=$1 FOR UPDATE",[target],client);
        assert(linked&&linked.author_id===row.author_id&&["topic","comment","article","issue"].includes(linked.kind),409,"The original contribution is unavailable for restoration.");
        assert(Number.isInteger(value.targetVersion)&&value.targetVersion>0,400,"Load the current contribution before restoring it.");
        assert(linked.version===value.targetVersion,409,"The contribution changed. No appeal decision or restoration was applied. Review the latest contribution.");
        const alreadyUnhidden=linked.status==="published"&&linked.data.locked!==true;
        assert(alreadyUnhidden||["topic","comment"].includes(linked.kind)||linked.status==="published"&&linked.data.locked===true,409,"This contribution needs its publishing workflow; the appeal cannot publish a private draft.");
        restoration={id:linked.id,version:linked.version,alreadyUnhidden};
      }
    }
    assert(Number.isInteger(value.version)&&value.version>0,400,"Reload the content before reviewing it; a current version is required.");
    if(["report","appeal"].includes(row.kind))assert(row.status==="open",409,"This review is closed. Its decision was not changed; use an appeal where applicable.");
    const changed=await query("UPDATE content SET status=$2,data=data||$3,version=version+1,updated_at=now() WHERE id=$1 AND version=$4 RETURNING id",[id,status,JSON.stringify({decision:clean(value.reason),pinned:!!value.pinned}),value.version],client);
    assert(changed.length===1,409,"Another reviewer changed this record. Your decision was not applied. Reload the latest decision before reviewing again.");
    if(["topic","comment"].includes(row.kind)&&row.author_id&&["hidden","locked"].includes(status))await query("INSERT INTO content(id,kind,title,body,status,data,author_name) VALUES($1,'report','Contribution moderation notice',$2,'resolved',$3,'Moderation team')",[uid(),clean(value.reason),JSON.stringify({subjectId:row.author_id,targetId:id,decision:clean(value.reason)})],client);
    if(restoration?.account)await query("UPDATE membership SET status='active',restricted_until=NULL,reason=NULL WHERE user_id=$1",[row.author_id],client);
    else if(restoration&&!restoration.alreadyUnhidden){
      const restored=await query("UPDATE content SET status=CASE WHEN kind IN('topic','comment') THEN 'published' ELSE status END,data=jsonb_set(data,'{locked}','false'),updated_at=now(),version=version+1 WHERE id=$1 AND author_id=$2 AND version=$3 RETURNING id",[restoration.id,row.author_id,restoration.version],client);
      assert(restored.length===1,409,"The contribution could not be restored. The appeal decision was not applied.");
    }
    await audit(who.id,"moderation.decision",id,{status,reason:clean(value.reason),reviewedVersion:value.version,...(restoration?{restoration}: {})},client);
    return {ok:true,message:restoration?.alreadyUnhidden?"Appeal decision saved. No further target status change was needed; parent and privacy restrictions still apply.":"Human review decision saved. Reports do not automatically remove content."};
    });
  }
  if(action==="recognize-helpful"){
    privileged(who,"owner","administrator","moderator");const row=await record(id);assert(row.kind==="comment"&&row.author_id,400,"Choose a member answer.");
     await transaction(async client=>{
       await award(row.author_id,"helpful-answer",id,who.id,client);
       await recordHelpfulCommentCapital(row.author_id,id,who.id,client);
     });
     return {ok:true,message:"Helpful answer recognized with a separate civic award; upvote capital remains automatic and separate."};
  }
  if(["revisions","restore-revision"].includes(action)){
    const row=await record(id);privileged(who,"owner","administrator","editor");assert(row.kind==="article",400,"Revision history is available for articles.");
    if(action==="revisions"){
      const rows=await query("SELECT id,version,snapshot,created_at FROM revisions WHERE record_id=$1 ORDER BY version DESC",[id]);
      const revisions=rows.map(r=>({...r,title:r.snapshot.title||"Article revision",authorName:r.snapshot.author_name||r.snapshot.authorName||"",createdAt:new Date(r.created_at).toISOString()}));
      return {ok:true,message:"Saved article revisions.",data:{revisions}};
    }
    const [revision]=await query("SELECT snapshot FROM revisions WHERE id=$1 AND record_id=$2",[value.revisionId,id]);assert(revision,404,"Revision not found.");
    const {saveRecord}=await import("./content");const s=revision.snapshot;const restoredData={...s.data};delete restoredData.locked;delete restoredData.pinned;
    const restoredStatus=s.status==="scheduled"&&new Date(s.data.scheduledAt)<=new Date()?"draft":s.status;
    const data=await saveRecord(who,"article",{...s,status:restoredStatus,version:value.version,data:restoredData},req.ip||"unknown",id);
    return {ok:true,message:"Revision restored as a new version.",data};
  }
  if(action==="revoke-achievement"){
    privileged(who,"owner","administrator","moderator");assert(typeof value.reason==="string"&&clean(value.reason).length>=5,400,"Provide a reason for revocation.");const changed=await query("UPDATE achievements SET revoked=true WHERE id=$1 RETURNING id",[id]);assert(changed.length,404,"Achievement not found.");await audit(who.id,action,id,{reason:clean(value.reason)});return {ok:true,message:"Achievement revoked; evidence history retained."};
  }
  if(action==="queue-social"||action==="retry-social"){
    return queueSocial(who,id,action==="retry-social");
  }
  if(action==="remove-demo"){
    privileged(who,"owner");assert(value.confirmation==="REMOVE DEMO",400,"Type REMOVE DEMO to confirm.");
    await transaction(async client=>{
      await query("LOCK TABLE content,commitments IN EXCLUSIVE MODE",[],client);
      const [activity]=await query(`WITH demo AS(SELECT id FROM content WHERE demonstration=true)
        SELECT EXISTS(SELECT 1 FROM content c WHERE c.demonstration=false AND(c.parent IN(SELECT id FROM demo) OR EXISTS(SELECT 1 FROM demo d WHERE c.data::text LIKE '%'||d.id||'%')))
        OR EXISTS(SELECT 1 FROM commitments WHERE record_id IN(SELECT id FROM demo)) AS used`,[],client);
      assert(!activity.used,409,"Demonstration records have member activity or real linked records. Bulk removal was blocked to preserve them. Review those records individually first.");
      await query("DELETE FROM content WHERE demonstration=true",[],client);await audit(who.id,action,"demonstration",{},client);
    });return {ok:true,message:"Unused demonstration content removed. No member contributions or commitments were removed."};
  }
  if(action==="payments"){
    privileged(who,"owner","administrator");
    const page=Math.max(1,Math.min(10000,Math.trunc(Number(value.page)||1)));const offset=value.id?0:(page-1)*20;
    const params=[`%${String(value.q||"").slice(0,100)}%`,String(value.status||""),String(value.id||"").slice(0,200)];
    const where="(($3<>'' AND id=$3) OR ($3='' AND (id ILIKE $1 OR checkout_id ILIKE $1) AND($2='' OR status=$2)))";
    const [{total}]=await query(`SELECT count(*)::int AS total FROM payments WHERE ${where}`,params);
    const payments=await query(`SELECT id,amount,currency,status,recurring,subscription_id IS NOT NULL AS has_subscription,subscription_status,receipt_url,created_at,updated_at FROM payments WHERE ${where} ORDER BY created_at DESC,id LIMIT 20 OFFSET ${offset}`,params);
    const transactionWhere="(($3<>'' AND (t.id=$3 OR t.payment_id=$3)) OR ($3='' AND (t.processor_id ILIKE $1 OR t.payment_id ILIKE $1) AND($2='' OR t.status=$2)))";
    const [{total:transactionTotal}]=await query(`SELECT count(*)::int AS total FROM payment_transactions t WHERE ${transactionWhere}`,params);
    const transactions=await query(`SELECT t.id,t.payment_id,t.processor_id,t.kind,t.amount,t.currency,t.status,t.refunded_amount,t.refund_status,t.payment_intent_id IS NOT NULL AS refundable,t.receipt_url,t.created_at FROM payment_transactions t WHERE ${transactionWhere} ORDER BY t.created_at DESC,t.id LIMIT 20 OFFSET ${offset}`,params);
    return {ok:true,message:"Restricted processor records, not public fundraising totals.",data:{payments,transactions,total,pages:Math.max(1,Math.ceil(total/20)),transactionTotal,transactionPages:Math.max(1,Math.ceil(transactionTotal/20)),page}};
  }
  if(["reconcile-payment","refund-payment","cancel-subscription"].includes(action))return paymentOperation(who,action,id,value);
  if(action==="ad-metrics"){privileged(who,"owner","administrator");return {ok:true,message:"Aggregate counts only; no member targeting.",data:{metrics:await query("SELECT * FROM ad_metrics ORDER BY day DESC LIMIT 100")}};}
  if(action==="audit"){privileged(who,"owner","administrator");return {ok:true,message:"Administrative audit trail.",data:{events:await query("SELECT id,action,target,detail,created_at FROM audit ORDER BY created_at DESC LIMIT 100")}};}
  if(action==="jobs"){privileged(who,"owner","administrator");return {ok:true,message:"Durable background work.",data:{jobs:await query("SELECT id,type,record_id,status,attempts,run_at,last_error,provider_id,updated_at FROM jobs ORDER BY created_at DESC LIMIT 100")}};}
  if(action==="reconcile-job"){
    privileged(who,"owner","administrator");
    return transaction(async client=>{
      const [job]=await query("SELECT * FROM jobs WHERE id=$1 FOR UPDATE",[id],client);
      assert(job?.status==="needs_review"&&job.provider_id&&["mail","social"].includes(job.type),409,"This job has no stored provider-confirmed result to finalize.");
      if(job.type==="social"){
        await query("SELECT id FROM content WHERE id=$1 FOR UPDATE",[job.record_id],client);
        const current=await record(job.record_id,client);
        assert(current.version===job.payload.queuedVersion,409,"The local draft changed. Preserve it and reconcile the previous approved snapshot separately; do not republish.");
        await query("UPDATE content SET status='published',data=data||$2,version=version+1,updated_at=now() WHERE id=$1",[job.record_id,JSON.stringify({providerId:job.provider_id,lastError:null})],client);
      }
      await query("UPDATE jobs SET status=$2,last_error=NULL,payload=CASE WHEN type='mail' THEN '{}'::jsonb ELSE payload END,updated_at=now() WHERE id=$1",[id,job.type==="mail"?"sent":"published"],client);
      await audit(who.id,"job.provider_result_finalized",id,{providerId:job.provider_id,externalRequest:false},client);
      return {ok:true,message:"Stored provider-confirmed result finalized locally. Nothing was sent or published again."};
    });
  }
  if(action==="review-job"||action==="retry-job"){
    privileged(who,"owner","administrator");
    return transaction(async client=>{
    const [job]=await query("SELECT * FROM jobs WHERE id=$1 FOR UPDATE",[id],client);assert(job,404,"Job not found.");
    assert(!job.provider_id,409,"A provider-confirmed identifier already exists. Finalize that result locally; do not retry or claim non-delivery.");
    if(action==="review-job")assert(job.status==="needs_review"&&value.confirmedNotPublished===true&&["retry","cancel"].includes(value.decision),400,"Confirm that you checked the provider and that nothing was published before retrying or cancelling.");
    else assert(["failed","authorization_required"].includes(job.status)&&["mail","media-delete","newsletter-dispatch","notification-digest"].includes(job.type),409,"Only safely failed mail or idempotent maintenance work can be retried here after fixing its configuration.");
    const status=value.decision==="cancel"?"cancelled":"queued";
    await query("UPDATE jobs SET status=$2,run_at=now(),last_error=NULL,locked_at=NULL,updated_at=now() WHERE id=$1",[id,status],client);
    if(job.type==="social"){const changed=await query("UPDATE content SET status=$2,version=version+1,updated_at=now() WHERE id=$1 RETURNING version",[job.record_id,status],client);if(changed[0])await query("UPDATE jobs SET payload=jsonb_set(payload,'{queuedVersion}',to_jsonb($2::int)) WHERE id=$1",[id,changed[0].version],client);}
    await audit(who.id,action,id,{decision:status,confirmedNotPublished:!!value.confirmedNotPublished},client);
    return {ok:true,message:status==="queued"?"Job queued for a new attempt; no success has been claimed.":"Job cancelled."};
    });
  }
  assert(false,400,"Unknown action.");
}
