import {sampleTime,sampleAuthor,sampleRecord} from "./preview-samples";
export const sampleOccurrenceId="10000000-0000-4000-a000-000000000001";
export const sampleBodyId="10000000-0000-4000-a000-000000000002";
export const sampleTermId="10000000-0000-4000-a000-000000000003";
export const sampleElectionId="10000000-0000-4000-a000-000000000004";
export const sampleCandidacyId="10000000-0000-4000-a000-000000000005";
export const sampleMeeting={occurrenceId:sampleOccurrenceId,eventId:"preview-event",bodyId:sampleBodyId,officeId:"preview-office",
 title:"Synthetic: neighborhood meeting",sourceUrl:"https://example.invalid/fictional-calendar",sourceCheckedAt:sampleTime};
export const sampleWorksheet={key:"preview-civic-notes",kind:"civic",title:"Synthetic private meeting notes",version:1,updatedAt:sampleTime,
 body:JSON.stringify({type:"meeting-notes-follow-up",state:"draft",body:"Fictional notes from the same imaginary neighborhood meeting. These are private preparation, not official minutes or sent outreach.",
  fields:{sources:"https://example.invalid/fictional-agenda",request:"What is the fictional next step?"},context:{
   occurrenceId:sampleOccurrenceId,eventId:"preview-event",bodyId:sampleBodyId,officeId:"preview-office"},reportId:"preview-draft",questionId:"preview-question"})};
export const finishingRecords=[
 ...Array.from({length:25},(_,i)=>sampleRecord(`preview-social-${i+1}`,"social",`Synthetic social draft ${i+1}`,i===1?"needs_review":i===2?"failed":"draft",{
  platform:"Mastodon",accountRef:"configured-default",destinationVersion:"a".repeat(64),
  caption:`Fictional post ${i+1} about the same meeting explainer. No provider action occurred.`,
  articleId:"preview-published",recordId:"preview-published",
  scheduleAt:"2026-12-08T18:00:00-06:00"},{
   body:"Wholly fictional destination preview. Not a connected social account.",
   createdAt:new Date(Date.parse(sampleTime)-i*60000).toISOString()})),
 ...Array.from({length:25},(_,i)=>sampleRecord(`preview-ad-${i+1}`,"ad",`Synthetic placement ${i+1}`,i===1?"approved":i===2?"expired":"draft",{
  url:"https://example.invalid/fictional-sponsor",placement:"article",topics:["Local reporting"],
  startsAt:"2026-12-01T00:00:00Z",endsAt:"2026-12-31T00:00:00Z",imageAlt:"No actual sponsor artwork"
 },{body:"Fictional advertising form and status only. No purchase, delivery or real advertiser.",
  createdAt:new Date(Date.parse(sampleTime)-i*60000).toISOString()}))
];
export const sampleCampaigns=Array.from({length:25},(_,i)=>({
 id:`preview-newsletter-${i+1}`,subject:`Synthetic newsletter issue ${i+1}`,
 body:"A fictional issue about the same neighborhood meeting explainer. No message was sent. Review the article in My content or Publishing.",
 status:i===1?"review":i===2?"approved":i===3?"cancelled":"draft",version:1,
 created_by:sampleAuthor,created_at:new Date(Date.parse(sampleTime)-i*60000).toISOString(),updated_at:sampleTime,
 dispatch_status:null,dispatch_error:i===3?"Fictional cancellation; nothing was sent.":null,
 recipients:0,accepted:0,pending:0,failed:0,uncertain:0,cancelled:0,deliveryStatus:"not_queued"
}));
export const samplePayments=Array.from({length:25},(_,i)=>({
 id:`preview-payment-${i+1}`,amount:2500+i*100,currency:"usd",status:i===1?"refunded":i===2?"failed":"paid",
 recurring:false,has_subscription:false,subscription_status:null,receipt_url:null,
 created_at:new Date(Date.parse(sampleTime)-i*60000).toISOString(),updated_at:sampleTime,
 presentationOnly:true
}));
export const sampleTransactions=samplePayments.map((p,i)=>({
 id:`preview-transaction-${i+1}`,payment_id:p.id,processor_id:`fictional-transaction-${i+1}`,
 kind:i===1?"refund":"payment",type:i===1?"refund":"payment",amount:p.amount,currency:p.currency,status:p.status,
 created_at:p.created_at
}));
export const sampleGovernance={
 offices:[{id:"preview-office",status:"provisional",data:{office:"Fictional council seat",jurisdiction:"Fictional municipality"}}],
 bodies:[{id:sampleBodyId,name:"Fictional governing body",version:1}],
 terms:[{id:sampleTermId,officeId:"preview-office",holderId:"preview-official",label:"Fictional officeholder term",startsAt:"2026-12-01T00:00:00Z",endsAt:"2026-12-31T00:00:00Z",status:"active",version:1}],
 elections:[{id:sampleElectionId,label:"Fictional election context",electionDate:"2026-12-20",status:"active",version:1}],
 candidacies:[{id:sampleCandidacyId,officeId:"preview-office",electionId:sampleElectionId,userId:"preview-candidate",label:"Fictional candidacy context",startsAt:"2026-12-01T00:00:00Z",endsAt:"2026-12-31T00:00:00Z",status:"active",version:1}],
 authorities:[{id:"10000000-0000-4000-a000-000000000006",userId:"preview-official",officeId:"preview-office",affiliation:"office",termId:sampleTermId,
  validFrom:"2026-12-01T00:00:00Z",validUntil:"2026-12-31T00:00:00Z",verificationMethod:"Fictional independent identity review",
  verificationSource:"https://example.invalid/fictional-identity",effective:true,version:1}],
 history:[{id:"preview-governance-history",action:"townhall-governance-term",target:sampleTermId,createdAt:sampleTime,detail:{holderId:"preview-official",presentationOnly:true}}]
};
export const sampleMailFeedback={
 events:[{id:"preview-feedback",eventId:"fictional-complaint",type:"complaint",receivedAt:sampleTime,occurredAt:sampleTime,
  jobId:"preview-job",recipientMasked:"f***@e***",status:"processed"}],
 suppressions:[{id:"preview-suppression",recipientMasked:"f***@e***",reason:"complaint",createdAt:sampleTime,temporaryUntil:null}],
 total:1,pages:1,configuration:{contract:"Postmark Bounce/SpamComplaint and FutureSpeak authenticated relay v1",configured:false,postmarkConfigured:false,relayConfigured:false,externalDeliveryEnabled:false},
 coverage:"Fictional feedback and suppression examples only. No real recipient, transport or inbox delivery. Native Postmark and signed relay contracts are not configured or activated."
};
