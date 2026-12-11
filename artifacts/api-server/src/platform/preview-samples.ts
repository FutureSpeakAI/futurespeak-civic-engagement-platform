/**
 * Fictional presentation records, never installation rows or real membership
 * evidence. Stable IDs/times make pagination, refresh and comment context honest.
 * These records cannot be saved: the preview adapter never dispatches writes.
 */
export const sampleTime="2026-12-03T12:00:00.000Z";
export const sampleAuthor="preview-author";
export const demoFileUrl="/api/preview/demo-file.pdf";
export const sampleRoles=["member","editor","moderator","organizer","administrator","owner"];
export const sampleRules={schemaVersion:2,legacy:false,participationRequired:true,residencyRequired:true,
  groupLabel:"Fictional cooperative",residencyJurisdiction:"Fictional borough",
  participationInstructions:"Provide a minimal redacted record of attending one fictional orientation session.",
  residencyInstructions:"Provide a minimal redacted record of current residence in the fictional borough.",
  qualifyingEvents:[{id:"fictional-orientation",label:"Fictional orientation session",cycle:"2099",jurisdiction:null}],
  effectiveFrom:null,effectiveUntil:null,renewAfterDays:365};
export const samplePolicy={version:1,rules:sampleRules,active:true};
export const sampleRetention={accessDays:30,syntheticOnly:true,intakeAvailable:true,evidenceIntakeAvailable:true,
  text:"Fictional interface sample only; no real evidence or intake. Ordinary intake remains closed. Source access and retryable active-source cleanup do not certify erasure of every provider backup.",
  unavailableReason:"Ordinary evidence intake remains closed."};
export const sampleReasons={accepted:"Documented requirement accepted",missing:"Required source missing",participation:"Participation event not documented",residency:"Current municipal residency not documented",mismatch:"Record details do not match",redaction:"Provide only minimal redacted evidence",policy:"Policy no longer current"};
export type SampleRecord=Record<string,any>;
const body="This is a wholly fictional community platform interface example. It describes an imaginary neighborhood meeting and contains no real applicant, voter or resident information. The source document is a designated demonstration PDF. No external action or publication occurs in this read-only workspace.";
export function sampleRecord(id:string,kind:string,title:string,status="published",data:Record<string,any>={},extra:Record<string,any>={}):SampleRecord{
  return {id,kind,title,body,status,category:"Community",authorId:sampleAuthor,authorName:"Sample member",author_id:sampleAuthor,
    parent:null,version:3,createdAt:sampleTime,updatedAt:sampleTime,demonstration:true,replyCount:0,reactions:0,
    data:{...data},...extra};
}
const attachment={id:"preview-file-pdf",url:demoFileUrl,name:"fictional-meeting-notes.pdf",description:"Wholly fictional demonstration document",contentType:"application/pdf"};
export const sampleRecords:SampleRecord[]=[
  sampleRecord("preview-draft","article","Synthetic: a neighborhood meeting explainer","draft",{
    contentType:"member",excerpt:"Fictional draft returned for revision.",byline:"Sample member",tags:["synthetic","meeting"],
    attachments:[attachment],sourceLinks:["https://example.invalid/fictional-source"],
    reviewFeedback:"Fictional private editorial feedback: distinguish the agenda from the final decision and revise the explanation."}),
  sampleRecord("preview-submitted","article","Synthetic: submitted source notes","submitted",{contentType:"member",reviewFeedback:"Fictional private review: checking the cited source.",attachments:[attachment]}),
  sampleRecord("preview-reviewed","article","Synthetic: article in editorial review","review",{contentType:"member",reviewFeedback:"Fictional private reviewer feedback: clarify the source and add a correction note.",attachments:[attachment]}),
  sampleRecord("preview-published","article","Synthetic: public meeting source notes","published",{contentType:"member",excerpt:"A fictional published example.",attachments:[attachment],upvoteCount:4},{replyCount:3,reactions:2}),
  sampleRecord("preview-topic","topic","Synthetic: discussing the meeting agenda","published",{}, {replyCount:65}),
  sampleRecord("preview-report","report","Synthetic: reported discussion","open",{targetId:"preview-topic",reason:"Fictional moderation report for inspection."}),
  sampleRecord("preview-appeal","appeal","Synthetic: moderation appeal","open",{reason:"Fictional appeal asking for the context to be reviewed."},{parent:"preview-report"}),
  sampleRecord("preview-initiative","initiative","Synthetic: neighborhood information project","draft",{objective:"Inspect the actual organizing fields.",organizers:["preview-author"],relatedArticles:["preview-published"],resources:["Fictional reference notes"]}),
  sampleRecord("preview-event","event","Synthetic: neighborhood meeting","published",{timezone:"America/Chicago",startsAt:"2026-12-08T18:00:00-06:00",endsAt:"2026-12-08T19:00:00-06:00",venue:"Fictional public room",venueVisibility:"public",organizers:["preview-author"],capacity:20,accessibility:"Fictional step-free room."}),
  sampleRecord("preview-task","task","Synthetic: prepare meeting notes","published",{eventId:"preview-event",initiativeId:"preview-initiative",organizers:["preview-author"]}),
  sampleRecord("preview-issue","issue","Synthetic: meeting information","published",{status:"Awaiting fictional minutes",sourceLinks:[],openQuestions:["When will the fictional minutes appear?"]}),
  ...Array.from({length:65},(_,i)=>sampleRecord(`preview-post-${String(i+1).padStart(3,"0")}`,"topic",`Synthetic history post ${String(i+1).padStart(3,"0")}`,"published",{}, {createdAt:new Date(Date.parse(sampleTime)-i*60000).toISOString()})),
  ...Array.from({length:65},(_,i)=>sampleRecord(`preview-comment-${String(i+1).padStart(3,"0")}`,"comment","", "published",{},{
    parent:"preview-topic",parentTitle:"Synthetic: discussing the meeting agenda",body:`Fictional history comment ${String(i+1).padStart(3,"0")}. Context is the synthetic meeting discussion.`,
    createdAt:new Date(Date.parse(sampleTime)-i*60000).toISOString()})),
];
export const samplePeople=[
  sampleRecord(sampleAuthor,"person","Sample member","active",{roles:["member"],emailVerified:true,achievements:[],history:{visible:true,posts:67,comments:65}}, {body:"A fictional internal profile, not an actual resident.",authorName:"Sample member"}),
  sampleRecord("preview-editor","person","Sample reviewer","active",{roles:["member","editor"],emailVerified:true,achievements:[]},{authorId:"preview-editor",authorName:"Sample reviewer"}),
];
export const sampleSession={authenticated:true,id:sampleAuthor,name:"Sample member",email:"fictional@example.invalid",emailVerified:true,
  roles:sampleRoles,status:"active",approval:"approved",accessApproval:"approved",mfaVerified:true,twoFactorEnabled:true,
  profile:{publicHistory:true,publicBio:true,bio:"Fictional internal member profile"},preferences:{},presentationOnly:true,
  prelaunch:{closed:true,administratorAccess:true,identityState:"administrator",openingYear:2027}};
export const sampleApplication={id:"preview-eligibility",applicantId:"preview-applicant",policyVersion:1,electionYear:null,electionType:null,
  qualifyingEventId:"fictional-orientation",qualifyingEventLabel:"Fictional orientation session",validUntil:null,eligibilityCurrent:false,
  jurisdiction:"Fictional previous jurisdiction; current Fictional borough resident",status:"submitted",participation:"pending",residency:"pending",
  participationReason:null,residencyReason:null,reviewedAt:null,expiresAt:"2026-12-20T00:00:00.000Z",revision:2};
export const sampleCivic={id:"preview-civic",userId:"preview-applicant",memberName:"Sample contributor",kind:"meeting-notes",category:"meeting-notes",completionState:"reviewed",evidenceLabel:"self-reported",date:sampleTime,description:"Fictional meeting source notes",evidenceUrl:"",status:"pending-review",version:1,createdAt:sampleTime};
export const sampleAppeal={id:"preview-civic-appeal",userId:"preview-applicant",memberName:"Sample contributor",category:"civic-contribution",description:"Fictional meeting notes",reason:"Fictional appeal requesting explanation.",contributionId:sampleCivic.id,contributionStatus:"pending-review",status:"open",version:1};
export const sampleFiles={items:[{id:"preview-file-pdf",filename:"fictional-meeting-notes.pdf",description:attachment.description,contentType:"application/pdf",size:0,status:"ready",createdAt:sampleTime,
  url:demoFileUrl,owned:true,canDelete:false,uses:[{id:"preview-draft",kind:"article",title:"Synthetic: a neighborhood meeting explainer",status:"draft",current:true}],
  deletionReason:"Used by current content and retained history; removal is unavailable. This fixed demo file is not an owned upload."}],
  total:1,page:1,pages:1,supportedTypes:["image/png","image/jpeg","image/webp","application/pdf"],maxBytes:5242880,
  privacy:"Fictional demonstration only. Actual ordinary-member unavailability follows community closure; this preview is independently read-only. Unused-file removal revokes access and queues cleanup, not certified erasure of backups. Unused owned general assets can be reclassified into confidential town-hall use; then excluded from general libraries and reuse. Eligibility evidence is separate."};

/** A complete fixed one-page PDF, constructed in memory, never a stored upload. */
export function previewDocument():Buffer{
  const stream="BT /F1 12 Tf 40 740 Td (Wholly fictional community platform preview document.) Tj 0 -20 Td (No real applicant, voter or resident information.) Tj ET\n";
  const objects=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`];
  let pdf="%PDF-1.4\n";const offsets=[0];
  objects.forEach((o,i)=>{offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${o}\nendobj\n`;});
  const xref=Buffer.byteLength(pdf);pdf+=`xref\n0 6\n0000000000 65535 f \n`;
  for(const offset of offsets.slice(1))pdf+=`${String(offset).padStart(10,"0")} 00000 n \n`;
  pdf+=`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}
