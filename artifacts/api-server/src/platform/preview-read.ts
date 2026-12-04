import {ReadDevelopmentPreviewQueryParams} from "@workspace/api-zod";
import {civicMaintenanceRead} from "./civic-maintenance";
import {assert,query} from "./database";
import {sampleRecords,samplePeople,sampleSession,sampleFiles,samplePolicy,sampleRetention,sampleReasons,sampleApplication,sampleCivic,sampleAppeal,sampleTime,sampleAuthor,previewDocument,type SampleRecord} from "./preview-samples";
import {sampleWorksheet,sampleMeeting,sampleOccurrenceId,finishingRecords,sampleCampaigns,samplePayments,sampleTransactions,sampleGovernance,sampleMailFeedback} from "./preview-finishing-samples";
const records=[...sampleRecords.map(r=>r.id==="preview-draft"?{...r,data:{...r.data,civicDraftKey:sampleWorksheet.key,civicContext:{
 occurrenceId:sampleMeeting.occurrenceId,eventId:sampleMeeting.eventId,bodyId:sampleMeeting.bodyId,officeId:sampleMeeting.officeId,title:sampleMeeting.title}}}:r),...finishingRecords];

const paginate=(items:any[],pageValue:unknown)=>{
  const page=Math.max(1,Math.min(1000,Math.trunc(Number(pageValue)||1)));
  return {items:items.slice((page-1)*20,page*20),total:items.length,page,pages:Math.max(1,Math.ceil(items.length/20))};
};
const order=(items:SampleRecord[])=>[...items].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id));
const sample=(id:string)=>records.find(r=>r.id===id);
const ok=(data:Record<string,unknown>,message="Fictional read-only interface sample.")=>({ok:true,message,data});
const parseObject=(value:unknown)=>{
  if(value===undefined||value==="")return {};
  assert(typeof value==="string",400,"Expected encoded read parameters.");
  try{const parsed=JSON.parse(value);assert(parsed&&typeof parsed==="object"&&!Array.isArray(parsed),400,"Expected a parameter object.");return parsed as Record<string,any>;}
  catch{assert(false,400,"Invalid read parameters.");}
};
const workspace=()=>({
  saved:[],followed:[],drafts:[...sampleRecords.filter(r=>r.status==="draft"),sampleWorksheet],unreadCount:0,commitments:[],achievements:[],
  politicalCapital:{label:"Political capital",total:4,available:4,ledger:[]},civicReviews:{contributions:[sampleCivic],appeals:[sampleAppeal]},
  supportPayments:[],supportTransactions:[],notifications:[],ownershipOffers:[],preferences:{},interactions:[],
  counts:{},integrations:[],presentationOnly:true,
});

/**
 * A deliberately closed read adapter, not an API proxy. No actor impersonation,
 * dispatch to perform(), database writes, filesystem reads or external requests.
 * The separately labeled maintenance read is current nonpersonal private-review
 * material, explicitly authorized for this grant; it is not a synthetic sample.
 * "roles" in sampleSession are presentation-only inside the isolated UI frame.
 */
export async function readPreview(input:unknown){
  const parsed=ReadDevelopmentPreviewQueryParams.parse(input);
  const value=parseObject(parsed.value);
  const filtered=(rows:any[],searchFields:string[],idKey="id")=>{
    const subset=parsed.sampleState==="empty"?[]:rows.filter(r=>value.id?r[idKey]===value.id:
      (!value.status||r.status===value.status)&&(!value.q||searchFields.some(k=>String(r[k]||"").toLowerCase().includes(String(value.q).toLowerCase()))));
    return paginate(subset,value.id?1:value.page);
  };
  if(parsed.sampleState==="error"&&["payments","newsletter-campaigns","composer-destinations","ad-metrics","mail-feedback-status"].includes(parsed.action||""))
    assert(false,503,"Synthetic unavailable-state example. No provider request was attempted. Select Populated to return.");
  if(parsed.action){
    const record=sample(parsed.id||"");
    switch(parsed.action){
      case "civic-maintenance-read":return ok(await civicMaintenanceRead(),"Current nonpersonal private review; no publication or activation.");
      case "revisions":
        assert(record?.kind==="article",404,"Fictional article not found.");
        return ok({revisions:[{id:"preview-revision-2",version:2,title:record.title,authorName:record.authorName,createdAt:sampleTime,created_at:sampleTime,snapshot:{...record,version:2,body:"An earlier wholly fictional draft. The current draft includes the requested explanation."}},{id:"preview-revision-1",version:1,title:record.title,authorName:record.authorName,createdAt:sampleTime,created_at:sampleTime,snapshot:{...record,version:1}}]});
      case "moderation-context":
        return ok({reviewedVersion:record?.version||3,target:{id:"preview-topic",kind:"topic",version:3,status:"published"}});
      case "restriction-context":
        return ok({restrictionState:"active:synthetic",restriction:{status:"active",reason:"",until:null}});
      case "roster":
        return ok({participants:[{userId:"preview-participant",name:"Sample consenting participant",status:"confirmed",consent:true}],candidates:[{userId:"preview-participant",name:"Sample consenting participant"}]});
      case "audit":
        return ok({events:[{id:"preview-audit",action:"synthetic-readonly-example",actor:"Fictional reviewer",target:"preview-draft",detail:{presentationOnly:true},created_at:sampleTime}]});
      case "jobs":
        return ok({jobs:[
          {id:"preview-job",type:"mail",record_id:"preview-unused-file",status:"needs_review",attempts:1,run_at:sampleTime,updated_at:sampleTime,last_error:"Fictional uncertain outcome for inspecting review controls. No message or provider action occurred.",provider_id:null},
          {id:"preview-cleanup",type:"media-delete",record_id:"preview-unused-file",status:"failed",attempts:1,run_at:sampleTime,updated_at:sampleTime,last_error:"Fictional retryable cleanup failure; no provider action occurred.",provider_id:null}]});
      case "operational-health":
        return ok({status:"synthetic",backup:{status:"unverified"},delivery:{enabled:false},payments:{enabled:false},notes:["Fictional interface data, not operational certification."]});
      case "composer-destinations":return ok({destinations:parsed.sampleState==="empty"?[]:[{
        platform:"Mastodon",accountRef:"configured-default",destinationVersion:"a".repeat(64),label:"Fictional destination — not connected",
        configured:false,status:"unconfigured",capabilities:{text:true,image:true,altText:true,scheduling:true,maxText:500},
        limitations:["Synthetic form example only. No provider has been activated or verified."]}]});
      case "payments":{
        const p=filtered(samplePayments,["id","status"]),t=filtered(sampleTransactions,["id","payment_id","processor_id"]);
        return ok({payments:p.items,total:p.total,pages:p.pages,transactions:t.items,transactionTotal:t.total,transactionPages:t.pages});
      }
      case "newsletter-campaigns":{
        const p=filtered(sampleCampaigns,["id","subject","body"]);
        return ok({campaigns:p.items,total:p.total,pages:p.pages,eligible:0,mail:"delivery_disabled"});
      }
      case "mail-feedback-status":return ok(parsed.sampleState==="empty"?{...sampleMailFeedback,events:[],suppressions:[],total:0}:sampleMailFeedback);
      case "townhall-governance":return ok(parsed.sampleState==="empty"?{offices:[],bodies:[],terms:[],elections:[],candidacies:[],authorities:[],history:[]}:sampleGovernance);
      case "civic-preparation-context":return ok({meetings:[sampleMeeting],context:sampleMeeting});
      case "prelaunch-eligibility-policy":return ok({policy:samplePolicy,retention:sampleRetention,reasons:sampleReasons});
      case "prelaunch-eligibility-queue":
        return ok({items:[sampleApplication],policy:samplePolicy,retention:sampleRetention,reasons:sampleReasons});
      case "prelaunch-eligibility-inspect":
        assert(parsed.id===sampleApplication.id,404,"Fictional application not found.");
        // No fabricated evidence image, evidence URL, real identity or source file.
        return ok({application:sampleApplication,sources:[],policy:samplePolicy,reasons:sampleReasons});
      case "prelaunch-eligibility-mine":
        return ok({application:null,sources:[],policy:samplePolicy,retention:sampleRetention,reasons:sampleReasons,emailVerified:true});
      case "prelaunch-admin":
        return ok({members:samplePeople.map(r=>({id:r.id,name:r.title,emailVerified:true,approval:"pending"})),newsletter:{pending:0,confirmed:0,withdrawn:0},policies:[],directory:{items:[]},research:[],intake:[],audit:[],readiness:[],eligibility:{policy:samplePolicy}});
      case "prelaunch-info":return ok({state:"closed",closed:true,administratorAccess:true,identityState:"administrator",pages:[],preferences:{email:false,recognition:false},independence:"An independent fictional interface example."});
      case "townhall-desk":
        return ok({questions:[{id:"preview-question",title:"Synthetic: question about meeting notes",body:"Fictional question for inspecting the real question and review fields.",state:"suggested",public:false,officeId:"preview-office",reply:null,version:1,history:[],createdAt:sampleTime,updatedAt:sampleTime,privateNote:"Fictional private review note; no source attachments.",attachmentIds:[],publicationConsent:true,residentAttribution:"pseudonym",authorId:sampleAuthor,authorName:"Sample contributor",canEdit:false,canReply:false,
          preparationKey:sampleWorksheet.key,civicContext:{occurrenceId:sampleOccurrenceId,eventId:sampleMeeting.eventId,bodyId:sampleMeeting.bodyId,officeId:sampleMeeting.officeId,title:sampleMeeting.title}}],
          offices:[{id:"preview-office",status:"provisional",data:{office:"Fictional council seat",jurisdiction:"Fictional municipality",occupant:"Sample officeholder"}}],identities:[],canReview:true,canWrite:true});
      case "reference-drafts":
        // This restores the grant's existing prepared-page reference reader,
        // not general access to real content, membership, evidence or history.
        return ok({pages:await query("SELECT slug,title,body,status,version FROM prelaunch_pages WHERE status='draft' ORDER BY slug"),
          eligibility:[
            {view:"Applicant",applicant:"Synthetic applicant A",status:"draft",participation:"not yet reviewed",residency:"not yet reviewed",evidence:"Never included in this preview",readOnly:true},
            {view:"Reviewer",applicant:"Synthetic applicant B",status:"submitted",participation:"pending human review",residency:"pending human review",evidence:"Never included in this preview",readOnly:true},
            {view:"Approved outcome",applicant:"Synthetic applicant C",status:"accepted; community remains closed",participation:"accepted",residency:"accepted",evidence:"Source evidence deleted after decision",readOnly:true}
          ]});
      case "civic-desk":
        return ok({directory:[],events:[{id:sampleOccurrenceId,...sampleMeeting,title:sampleMeeting.title,type:"government-meeting",dateOnly:"2026-12-08",timezone:"America/Chicago",status:"Date only",certainty:"confirmed",participation:{},version:1,uncertaintyLabels:["Fictional date-only source"],linkedPublishedRecordId:"preview-event"}],contributions:[sampleCivic],appeals:[sampleAppeal],sources:[{id:"preview-source",url:"https://example.invalid/fictional-calendar",label:"Fictional civic source",status:"unverified",version:1}],imports:[],tools:[],reminders:[],canReview:true,canRemind:true,remindersAvailable:false,
          agendas:[{id:"preview-agenda",occurrenceId:"preview-event",documentUrl:"",documentVersion:"Fictional document v1",summary:"A fictional agenda summary. No genuine source or delivery.",status:"pending-review",version:1}]});
      case "ad-metrics":return ok({metrics:parsed.sampleState==="empty"?[]:[{record_id:"preview-ad-2",impressions:7,clicks:2,day:"2026-12-03",title:"Synthetic placement 2"}]});
      default:assert(false,403,"This preview does not execute that action. Read-only samples only.");
    }
  }
  const requestPath=parsed.path||"";
  assert(requestPath.startsWith("/api/")&&!requestPath.startsWith("//"),404,"Unknown preview read.");
  const url=new URL(requestPath,"http://preview.invalid");
  assert(url.origin==="http://preview.invalid"&&!url.hash,404,"Unknown preview read.");
  const params={...Object.fromEntries(url.searchParams),...parseObject(parsed.params)};
  const path=url.pathname;
  if(path==="/api/session")return sampleSession;
  if(path==="/api/workspace")return workspace();
  if(path==="/api/creator/files")return {...sampleFiles,items:sampleFiles.items.map(f=>({...f,size:previewDocument().length}))};
  if(path==="/api/creator/workspace"){
    let items=sampleRecords.filter(r=>["article","topic","comment"].includes(r.kind));
    if(params.kind)items=items.filter(r=>r.kind===params.kind);
    if(params.status)items=items.filter(r=>r.status===params.status);
    return {...paginate(order(items),params.page),items:paginate(order(items),params.page).items.map(r=>({...r,metrics:r.status==="published"?{replies:r.id==="preview-published"?3:r.replyCount,reactions:r.reactions,activeVotes:r.data.upvoteCount||0}:null})),
      scope:params.scope||"mine",observedAt:sampleTime,coverage:"Synthetic example data for the preview. These are not real readers or counts.",
      measurementWindow:"Current state, not a date-range or lifetime measurement",views:null,uniqueReaders:null,shareActivations:null,downloads:null,trackedSince:null};
  }
  if(path==="/api/profiles/history"){
    assert(samplePeople.some(p=>p.id===params.profileId),404,"Fictional profile not found.");
    let items=sampleRecords.filter(r=>r.authorId===params.profileId&&r.status==="published"&&["article","topic","comment"].includes(r.kind));
    const posts=items.filter(r=>r.kind!=="comment").length,comments=items.filter(r=>r.kind==="comment").length;
    if(params.kind==="posts")items=items.filter(r=>r.kind!=="comment");
    if(params.kind==="comments")items=items.filter(r=>r.kind==="comment");
    return {...paginate(order(items).map(r=>({...r,excerpt:r.body.slice(0,280)})),params.page),posts,comments,historyVisible:true};
  }
  if(path==="/api/records"){
    let items=params.kind==="person"?samplePeople:records;
    if(parsed.sampleState==="error"&&["ad","social"].includes(String(params.kind)))assert(false,503,"Synthetic list error. Select Populated to return; no provider request occurred.");
    if(parsed.sampleState==="empty"&&["ad","social"].includes(String(params.kind)))items=[];
    if(params.kind)items=items.filter(r=>r.kind===params.kind);
    if(params.parent)items=items.filter(r=>r.parent===params.parent);
    if(params.status)items=items.filter(r=>String(params.status).split(",").includes(r.status));
    if(params.q)items=items.filter(r=>(r.title+" "+r.body).toLowerCase().includes(String(params.q).toLowerCase()));
    // Unlike the live content service these fixed samples have no private rows.
    const sorted=order(items);
    const target=params.kind==="comment"&&params.parent&&params.context?sorted.findIndex(r=>r.id===params.context):-1;
    return paginate(sorted,target>=0?Math.floor(target/20)+1:params.page);
  }
  const match=/^\/api\/records\/([^/]+)\/([^/]+)$/.exec(path);
  if(match){
    const [,kind,id]=match;
    const item=(kind==="person"?samplePeople:records).find(r=>r.id===decodeURIComponent(id)&&r.kind===kind);
    assert(item,404,"Fictional record not found.");
    return item;
  }
  assert(false,404,"That operational read has no designated preview sample.");
}
