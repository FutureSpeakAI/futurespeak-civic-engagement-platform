import {z} from "zod";

const label=z.string().trim().min(2).max(100);
const instructions=z.string().trim().min(10).max(1000);
const timestamp=z.string().datetime({offset:true}).nullable();
const eventId=z.string().min(1).max(64).regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/);
const legacyRules=z.object({
  years:z.array(z.number().int().min(1900).max(2200)).max(20),
  participationRequired:z.boolean(),residencyRequired:z.boolean(),
  municipality:label,party:label,
}).strict().refine(r=>!r.participationRequired||r.years.length>0,{
  message:"A participation policy requires at least one configured qualifying year.",path:["years"],
});

/** No default policy, inferred affiliation, executable rule, or admission switch. */
export const genericEligibilityRules=z.object({
  schemaVersion:z.literal(2),
  participationRequired:z.boolean(),residencyRequired:z.boolean(),
  groupLabel:label,residencyJurisdiction:label,
  participationInstructions:instructions,residencyInstructions:instructions,
  qualifyingEvents:z.array(z.object({id:eventId,label:z.string().trim().min(2).max(120),
    cycle:z.string().trim().min(1).max(80).nullable(),jurisdiction:label.nullable(),
  }).strict()).max(40),
  effectiveFrom:timestamp,effectiveUntil:timestamp,
  renewAfterDays:z.number().int().min(1).max(3660).nullable(),
}).strict().superRefine((r,ctx)=>{
  if(r.participationRequired&&!r.qualifyingEvents.length)
    ctx.addIssue({code:"custom",message:"Participation review needs at least one qualifying event.",path:["qualifyingEvents"]});
  if(new Set(r.qualifyingEvents.map(e=>e.id)).size!==r.qualifyingEvents.length)
    ctx.addIssue({code:"custom",message:"Qualifying event identifiers must be unique.",path:["qualifyingEvents"]});
  if(r.effectiveFrom&&r.effectiveUntil&&Date.parse(r.effectiveFrom)>=Date.parse(r.effectiveUntil))
    ctx.addIssue({code:"custom",message:"The policy must end after it takes effect.",path:["effectiveUntil"]});
});
// Strict alternatives: a malformed versioned policy cannot fall back to legacy.
export const eligibilityRules=z.union([genericEligibilityRules,legacyRules]);
export const eligibilityPolicyConfiguration=z.object({rules:eligibilityRules,reason:z.string().trim().min(10).max(300)}).strict();
export type GenericEligibilityRules=z.infer<typeof genericEligibilityRules>;
export type StoredEligibilityRules=z.infer<typeof eligibilityRules>;
export type QualifyingEvent=GenericEligibilityRules["qualifyingEvents"][number]&{
  legacyElection?:{year:number;type:"primary"|"runoff";party:string};
};
export type PolicyRules=Omit<GenericEligibilityRules,"qualifyingEvents">&{legacy:boolean;qualifyingEvents:QualifyingEvent[]};

/** Preserve legacy requirements exactly; historical rows are never rewritten. */
export function normalizeEligibilityRules(input:unknown):PolicyRules{
  const r=eligibilityRules.parse(input);
  if("schemaVersion" in r)return {...r,legacy:false};
  return {schemaVersion:2,legacy:true,participationRequired:r.participationRequired,residencyRequired:r.residencyRequired,
    groupLabel:r.party,residencyJurisdiction:r.municipality,
    participationInstructions:"Provide a minimal redacted official record of your own actual participation in one configured primary or runoff. Registration, requests, donations and support do not qualify. Never supply a voted ballot or candidate choice.",
    residencyInstructions:`Provide minimal redacted evidence of current residence within ${r.municipality} municipal city limits. A postal address alone is not enough.`,
    qualifyingEvents:[...new Set(r.years)].flatMap(year=>(["primary","runoff"] as const).map(type=>({
      id:`legacy-${year}-${type}`,label:`${r.party} ${type}`,cycle:String(year),jurisdiction:null,legacyElection:{year,type,party:r.party},
    }))),effectiveFrom:null,effectiveUntil:null,renewAfterDays:null};
}

export function policyIsEffective(rules:PolicyRules,now:Date|number=Date.now()){
  const time=Number(now);
  return Number.isFinite(time)&&(!rules.effectiveFrom||time>=Date.parse(rules.effectiveFrom))&&
    (!rules.effectiveUntil||time<Date.parse(rules.effectiveUntil));
}

/** Explicit policy choice only; this never enables any source-evidence route. */
export function evidenceFreePolicy(rules:PolicyRules,now:Date|number=Date.now()){
  return rules.participationRequired===false&&rules.residencyRequired===false&&policyIsEffective(rules,now);
}

export function eligibilityValidUntil(rules:PolicyRules,reviewedAt:Date|string|null){
  const reviewed=reviewedAt===null?NaN:new Date(reviewedAt).getTime();
  if(!Number.isFinite(reviewed))return null;
  const limits=[rules.effectiveUntil?Date.parse(rules.effectiveUntil):Infinity,
    rules.renewAfterDays===null?Infinity:reviewed+rules.renewAfterDays*86400000];
  const limit=Math.min(...limits);
  return Number.isFinite(limit)?new Date(limit).toISOString():null;
}

export type ParticipationClaim={qualifyingEventId?:string;electionYear?:number;electionType?:"primary"|"runoff";
  party?:string;actualParticipation?:true;jurisdiction?:string};
/** Return the configured event, never a user-provided replacement requirement. */
export function qualifyingEventForClaim(rules:PolicyRules,claim:ParticipationClaim):QualifyingEvent|null{
  const legacyFields=claim.electionYear!==undefined||claim.electionType!==undefined||claim.party!==undefined;
  if(!rules.participationRequired){
    if(claim.qualifyingEventId!==undefined||legacyFields||claim.actualParticipation!==undefined||claim.jurisdiction!==undefined)
      throw Error("This policy does not require participation details. Do not provide unnecessary records.");
    return null;
  }
  if(!claim.actualParticipation||!claim.jurisdiction?.trim())throw Error("Confirm your own participation and identify the record's issuing jurisdiction or organization.");
  let event=rules.qualifyingEvents.find(e=>e.id===claim.qualifyingEventId);
  if(legacyFields){
    if(!rules.legacy)throw Error("Choose a configured qualifying event for this policy.");
    const old=rules.qualifyingEvents.find(e=>e.legacyElection?.year===claim.electionYear&&e.legacyElection?.type===claim.electionType&&e.legacyElection?.party===claim.party);
    if(!old||event&&event.id!==old.id||claim.qualifyingEventId!==undefined&&!event)throw Error("Participation does not match the configured policy.");
    event=old;
  }
  if(!event)throw Error("Choose one of the policy's configured qualifying events.");
  if(event.jurisdiction&&claim.jurisdiction.trim()!==event.jurisdiction)
    throw Error("The record's jurisdiction must match the configured event.");
  return event;
}

type ReviewedApplication={policy_version:number;status:string;reviewer:string|null;reviewed_at:Date|string|null;
  participation:string;residency:string;election_year:number|null;election_type:string|null;qualifying_event_id?:string|null};
/** Called for the latest application and latest policy, including every session read. */
export function applicationMeetsPolicy(a:ReviewedApplication,version:number,rules:PolicyRules,now:Date|number=Date.now()){
  const time=Number(now),reviewed=a.reviewed_at===null?NaN:new Date(a.reviewed_at).getTime();
  if(a.policy_version!==version||a.status!=="accepted"||!a.reviewer||!Number.isFinite(reviewed)||reviewed>time||!policyIsEffective(rules,time))return false;
  if(rules.effectiveFrom&&reviewed<Date.parse(rules.effectiveFrom))return false;
  const until=eligibilityValidUntil(rules,a.reviewed_at);
  if(until&&time>=Date.parse(until))return false;
  if(rules.residencyRequired&&a.residency!=="accepted")return false;
  if(rules.participationRequired){
    if(a.participation!=="accepted")return false;
    const event=a.qualifying_event_id?rules.qualifyingEvents.find(e=>e.id===a.qualifying_event_id):
      rules.legacy?rules.qualifyingEvents.find(e=>e.legacyElection?.year===a.election_year&&e.legacyElection?.type===a.election_type):undefined;
    if(!event)return false;
    if(event.legacyElection&&(a.election_year!==event.legacyElection.year||a.election_type!==event.legacyElection.type))return false;
    if(!rules.legacy&&(a.election_year!==null||a.election_type!==null))return false;
  }
  return true;
}
