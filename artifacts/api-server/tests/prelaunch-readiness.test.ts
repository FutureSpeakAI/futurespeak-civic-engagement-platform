import {test} from "node:test";
import assert from "node:assert/strict";
import {configuredAppRevision,readinessChecks,readinessRecordInput,openingDateInput,readinessSupportsOpening,missingReadiness,
  READINESS_ATTESTATION,READINESS_FRESHNESS_MS,type ReadinessReceipt} from "../src/platform/prelaunch-readiness";

const revision="0123456789abcdef0123456789abcdef01234567";
const archive="sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const now=Date.parse("2030-04-12T12:00:00.000Z");
const observation={version:0,status:"verified" as const,evidence:"Synthetic unit observation documenting what was performed and its outcome.",
  reference:"synthetic-test:readiness-check",evidenceAt:new Date(now-1000).toISOString(),testedVersion:revision,nextAction:"",attestation:true as const};
const receipt:ReadinessReceipt={id:readinessChecks[0].id,...observation,recordingKind:"operator_recorded",attestation:READINESS_ATTESTATION,recordedBy:"fictional-owner"};

test("verified checks require a configured immutable source identity, with exact comparison",()=>{
  assert.equal(configuredAppRevision(revision),revision);
  assert.equal(configuredAppRevision(archive),archive);
  for(const invalid of [undefined,"","unrecorded","unknown","latest","v1.0.0","replace-me",revision.slice(0,8),"0".repeat(40),"sha256:"+"a".repeat(64)," "+revision])
    assert.equal(configuredAppRevision(invalid),null);
  assert.equal(readinessRecordInput(revision,now).safeParse(observation).success,true);
  assert.equal(readinessRecordInput(revision,now).safeParse({...observation,testedVersion:revision.toUpperCase()}).success,false);
  assert.equal(readinessRecordInput(archive,now).safeParse({...observation,testedVersion:archive}).success,true);
  assert.equal(readinessRecordInput(null,now).safeParse({...observation,testedVersion:"unrecorded"}).success,false);
});
test("actual observed times reject future, stale, impossible and ambiguous verified dates",()=>{
  const schema=readinessRecordInput(revision,now);
  for(const evidenceAt of [new Date(now+1).toISOString(),new Date(now-READINESS_FRESHNESS_MS).toISOString(),
    "2030-02-31T12:00:00Z","2030-04-12T11:00:00","not-a-time"])
    assert.equal(schema.safeParse({...observation,evidenceAt}).success,false,evidenceAt);
  assert.equal(schema.safeParse({...observation,evidenceAt:new Date(now).toISOString()}).success,true);
  assert.equal(schema.safeParse({...observation,evidenceAt:new Date(now-READINESS_FRESHNESS_MS+1).toISOString()}).success,true);
});
test("nonpassing notes stay recordable without a configured revision and with old observations",()=>{
  for(const status of ["failing","blocked","not_tested"] as const){
    const data={...observation,status,testedVersion:"unrecorded",evidenceAt:"2029-01-01T00:00:00Z",nextAction:"Perform the documented outstanding check."};
    assert.equal(readinessRecordInput(null,now).safeParse(data).success,true);
    assert.equal(readinessRecordInput(null,now).safeParse({...data,nextAction:""}).success,false);
    assert.equal(readinessRecordInput(null,now).safeParse({...data,evidenceAt:new Date(now+1).toISOString()}).success,false);
  }
});
test("every record needs an explicit attestation, substantive notes and a retrievable reference",()=>{
  const schema=readinessRecordInput(revision,now);
  for(const patch of [{attestation:false},{attestation:undefined},{evidence:"Passed"},{reference:"ok"},{version:-1},{state:"open"}])
    assert.equal(schema.safeParse({...observation,...patch}).success,false);
});
test("opening rechecks all six attested receipts for current source, provenance and time",()=>{
  const all=readinessChecks.map(check=>({...receipt,id:check.id}));
  assert.deepEqual(missingReadiness(all,revision,now),[]);
  assert.deepEqual(missingReadiness(all.slice(1),revision,now),[readinessChecks[0].id]);
  assert.deepEqual(missingReadiness([...all.slice(1),all[1]],revision,now),[readinessChecks[0].id]);
  assert.equal(missingReadiness(all,null,now).length,6);
  assert.equal(readinessSupportsOpening(receipt,revision,now),true);
  for(const patch of [{status:"failing"},{status:"blocked"},{status:"not_tested"},{testedVersion:archive},
    {recordingKind:"legacy_unattested"},{attestation:""},{recordedBy:null},{evidence:"yes"},{reference:""},
    {evidenceAt:null},{evidenceAt:"invalid"},{evidenceAt:new Date(now+1).toISOString()},
    {evidenceAt:new Date(now-READINESS_FRESHNESS_MS).toISOString()}])
    assert.equal(readinessSupportsOpening({...receipt,...patch},revision,now),false,JSON.stringify(patch));
});
test("earliest-opening input allows valid past or future dates, but cannot set state or omit a revision",()=>{
  const input={version:2,notBefore:"2030-01-01T03:00:00+03:00",reason:"Actual operator opening schedule reviewed."};
  assert.equal(openingDateInput.safeParse(input).success,true);
  for(const patch of [{notBefore:"2030-02-31T00:00:00Z"},{notBefore:"tomorrow"},{notBefore:"2030-01-01"},
    {notBefore:"2030-01-01T00:00:00"},{version:0},{version:undefined},{state:"open"},{reason:""}])
    assert.equal(openingDateInput.safeParse({...input,...patch}).success,false);
});
