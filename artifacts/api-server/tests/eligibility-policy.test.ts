import {test} from "node:test";
import assert from "node:assert/strict";
import {eligibilityRules,normalizeEligibilityRules,qualifyingEventForClaim,applicationMeetsPolicy,
  policyIsEffective,eligibilityValidUntil,evidenceFreePolicy} from "../src/platform/eligibility-policy-rules";

const rules={schemaVersion:2,participationRequired:true,residencyRequired:true,
  groupLabel:"Fictional cooperative",residencyJurisdiction:"Fictional district",
  participationInstructions:"Provide a redacted attendance record for one configured orientation.",
  residencyInstructions:"Provide a redacted current residency record for the configured district.",
  qualifyingEvents:[{id:"orientation-winter",label:"Cooperative orientation",cycle:"Winter cycle",jurisdiction:"Fictional district"},
    {id:"orientation-spring",label:"Cooperative orientation",cycle:"Spring cycle",jurisdiction:null}],
  effectiveFrom:"2030-01-01T00:00:00.000Z",effectiveUntil:"2031-01-01T00:00:00.000Z",renewAfterDays:30};
const normalized=normalizeEligibilityRules(rules);
const reviewed={policy_version:5,status:"accepted",reviewer:"synthetic-reviewer",reviewed_at:"2030-02-01T00:00:00.000Z",
  participation:"accepted",residency:"accepted",election_year:null,election_type:null,qualifying_event_id:"orientation-spring"};
const now=Date.parse("2030-02-02T00:00:00.000Z");
const claim={qualifyingEventId:"orientation-spring",actualParticipation:true as const,jurisdiction:"Fictional association"};

test("generic policy accepts one named non-election event and constrains its issuer when specified",()=>{
  assert.equal(qualifyingEventForClaim(normalized,claim)?.id,"orientation-spring");
  assert.equal(applicationMeetsPolicy(reviewed,5,normalized,now),true);
  assert.throws(()=>qualifyingEventForClaim(normalized,{...claim,qualifyingEventId:"orientation-winter"}),/jurisdiction/);
  assert.equal(qualifyingEventForClaim(normalized,{...claim,qualifyingEventId:"orientation-winter",jurisdiction:"Fictional district"})?.id,"orientation-winter");
});
test("new policy cannot be downgraded to legacy shape or omit requirements",()=>{
  for(const malformed of [{...rules,schemaVersion:3},{...rules,participationRequired:undefined},
    {...rules,qualifyingEvents:[]},{...rules,years:[2030]},{...rules,openIntake:true},
    {...rules,qualifyingEvents:[rules.qualifyingEvents[0],rules.qualifyingEvents[0]]}]){
    assert.equal(eligibilityRules.safeParse(malformed).success,false);
    assert.throws(()=>normalizeEligibilityRules(malformed));
  }
});
test("unknown event, missing attestation and legacy submission fields cannot bypass generic requirements",()=>{
  assert.throws(()=>qualifyingEventForClaim(normalized,{...claim,qualifyingEventId:"not-listed"}));
  assert.throws(()=>qualifyingEventForClaim(normalized,{...claim,actualParticipation:undefined}));
  assert.throws(()=>qualifyingEventForClaim(normalized,{...claim,electionYear:2030,electionType:"primary",party:"Fictional cooperative"}));
  assert.equal(applicationMeetsPolicy({...reviewed,qualifying_event_id:null},5,normalized,now),false);
  assert.equal(applicationMeetsPolicy({...reviewed,election_year:2030,election_type:"primary"},5,normalized,now),false);
});
test("effective dates use inclusive start and exclusive end, with renewal capped by policy end",()=>{
  const start=Date.parse(rules.effectiveFrom),end=Date.parse(rules.effectiveUntil);
  assert.equal(policyIsEffective(normalized,start-1),false);
  assert.equal(policyIsEffective(normalized,start),true);
  assert.equal(policyIsEffective(normalized,end-1),true);
  assert.equal(policyIsEffective(normalized,end),false);
  assert.equal(eligibilityValidUntil(normalized,"2030-12-20T00:00:00.000Z"),rules.effectiveUntil);
  assert.equal(eligibilityRules.safeParse({...rules,effectiveUntil:rules.effectiveFrom}).success,false);
  assert.equal(eligibilityRules.safeParse({...rules,effectiveFrom:"2030-02-31T00:00:00Z"}).success,false);
});
test("a previously accepted account loses eligibility at renewal without waiting for a worker",()=>{
  const renewal=Date.parse("2030-03-03T00:00:00.000Z");
  assert.equal(eligibilityValidUntil(normalized,reviewed.reviewed_at),new Date(renewal).toISOString());
  assert.equal(applicationMeetsPolicy(reviewed,5,normalized,renewal-1),true);
  assert.equal(applicationMeetsPolicy(reviewed,5,normalized,renewal),false);
  assert.equal(applicationMeetsPolicy(reviewed,5,normalized,renewal+1),false);
});
test("current policy, both required outcomes and actual review remain necessary",()=>{
  assert.equal(applicationMeetsPolicy(reviewed,6,normalized,now),false);
  for(const change of [{status:"submitted"},{status:"withdrawn"},{reviewer:null},{reviewed_at:null},
    {reviewed_at:"2030-02-03T00:00:00.000Z"},{reviewed_at:"2029-12-31T00:00:00.000Z"},
    {participation:"denied"},{residency:"correction"},{qualifying_event_id:"not-listed"}])
    assert.equal(applicationMeetsPolicy({...reviewed,...change},5,normalized,now),false);
});
test("no-evidence policy still needs human review, and rejects unnecessary participation data",()=>{
  const optional=normalizeEligibilityRules({...rules,participationRequired:false,residencyRequired:false,qualifyingEvents:[]});
  assert.equal(qualifyingEventForClaim(optional,{}),null);
  assert.throws(()=>qualifyingEventForClaim(optional,claim),/unnecessary/);
  assert.equal(applicationMeetsPolicy({...reviewed,qualifying_event_id:null},5,optional,now),true);
  assert.equal(applicationMeetsPolicy({...reviewed,qualifying_event_id:null,reviewer:null},5,optional,now),false);
});
test("ordinary document-free applications require both explicit opt-outs and an effective policy",()=>{
  const optional=normalizeEligibilityRules({...rules,participationRequired:false,residencyRequired:false,qualifyingEvents:[]});
  assert.equal(evidenceFreePolicy(optional,now),true);
  assert.equal(evidenceFreePolicy(optional,Date.parse(rules.effectiveFrom)-1),false);
  assert.equal(evidenceFreePolicy(optional,Date.parse(rules.effectiveUntil)),false);
  assert.equal(evidenceFreePolicy({...optional,residencyRequired:true},now),false);
  assert.equal(evidenceFreePolicy({...optional,participationRequired:true},now),false);
  assert.equal(evidenceFreePolicy({...optional,residencyRequired:undefined} as any,now),false);
  assert.equal(applicationMeetsPolicy({...reviewed,qualifying_event_id:null},6,optional,now),false);
  assert.equal(applicationMeetsPolicy({...reviewed,qualifying_event_id:null,status:"submitted"},5,optional,now),false);
});
test("legacy rules retain every configured year, primary/runoff semantics and residency boundary",()=>{
  const legacy=normalizeEligibilityRules({years:[2020,2022],participationRequired:true,residencyRequired:true,
    municipality:"Fictional borough",party:"Fictional association"});
  assert.equal(legacy.legacy,true);
  assert.match(legacy.residencyInstructions,/municipal city limits/);
  assert.equal(legacy.qualifyingEvents.length,4);
  const oldClaim={electionYear:2020,electionType:"runoff" as const,party:"Fictional association",actualParticipation:true as const,jurisdiction:"Fictional county"};
  assert.equal(qualifyingEventForClaim(legacy,oldClaim)?.id,"legacy-2020-runoff");
  assert.equal(qualifyingEventForClaim(legacy,{...claim,qualifyingEventId:"legacy-2022-primary"})?.id,"legacy-2022-primary");
  assert.throws(()=>qualifyingEventForClaim(legacy,{...oldClaim,electionYear:2021}));
  assert.throws(()=>qualifyingEventForClaim(legacy,{...oldClaim,party:"Different association"}));
  assert.throws(()=>qualifyingEventForClaim(legacy,{...oldClaim,qualifyingEventId:"legacy-2022-primary"}));
  const old={...reviewed,election_year:2020,election_type:"runoff",qualifying_event_id:null};
  assert.equal(applicationMeetsPolicy(old,5,legacy,now),true);
  assert.equal(applicationMeetsPolicy({...old,election_type:"general"},5,legacy,now),false);
  assert.equal(applicationMeetsPolicy({...old,election_year:2021},5,legacy,now),false);
  assert.equal(applicationMeetsPolicy({...old,residency:"denied"},5,legacy,now),false);
  assert.equal(legacy.renewAfterDays,null);
});
