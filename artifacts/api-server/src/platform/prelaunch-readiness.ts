import {z} from "zod";

export const readinessChecks=[
  {id:"candidate-security",title:"Current candidate MFA, roles and immutable uploads",nextAction:"Run and inspect the security regressions for the deployed candidate."},
  {id:"prelaunch-acceptance",title:"Prelaunch bypasses, consent and open/reclose",nextAction:"Perform the focused acceptance checks in an isolated environment."},
  {id:"directory-freshness",title:"Directory sources and term transitions",nextAction:"Review actual official sources and upcoming term transitions before opening."},
  {id:"human-accessibility",title:"Human assistive-technology pilot",nextAction:"Complete the manual assistive-technology pilot and record its findings."},
  {id:"operator-facts",title:"Operator, publisher and contact facts",nextAction:"Supply and review the actual operator, publisher and contact facts."},
  {id:"private-deployment",title:"Deployment and persistence verification",nextAction:"Verify the actual deployment, private data boundaries, persistence and recovery."},
] as const;
export const READINESS_FRESHNESS_MS=7*86400000;
export const READINESS_ATTESTATION="operator-readiness-v1";
export const READINESS_ATTESTATION_TEXT="I attest that this accurately records checks I performed or directly reviewed, including any failure, blocker or not-tested status, at the stated time. This is an operator record, not independent certification.";

/** Immutable source identity only: neither a mutable release label nor a default. */
export function configuredAppRevision(value:string|undefined):string|null{
  if(!value)return null;
  const digest=/^[a-f0-9]{40}$/i.test(value)?value:/^sha256:[a-f0-9]{64}$/i.test(value)?value.slice(7):null;
  return digest&&!/^(.)\1+$/i.test(digest)?value:null;
}
export const openingDateInput=z.object({
  version:z.number().int().positive(),notBefore:z.string().datetime({offset:true}),
  reason:z.string().trim().min(10).max(300),
}).strict();

export function readinessRecordInput(revision:string|null,now=Date.now()){
  const candidate=configuredAppRevision(revision||undefined);
  return z.object({
    version:z.number().int().nonnegative(),status:z.enum(["verified","failing","blocked","not_tested"]),
    evidence:z.string().trim().min(40).max(10000),reference:z.string().trim().min(8).max(2000),
    evidenceAt:z.string().datetime({offset:true}),testedVersion:z.string().min(1).max(100),
    nextAction:z.string().trim().max(2000),attestation:z.literal(true),
  }).strict().superRefine((data,ctx)=>{
    const observed=Date.parse(data.evidenceAt);
    if(!Number.isFinite(observed)||observed>now)ctx.addIssue({code:"custom",path:["evidenceAt"],message:"Use the actual observed time; future observations are not accepted."});
    if(data.testedVersion!==(candidate||"unrecorded"))ctx.addIssue({code:"custom",path:["testedVersion"],message:"The deployed source revision changed. Refresh before recording evidence."});
    if(data.status==="verified"){
      if(!candidate)ctx.addIssue({code:"custom",path:["testedVersion"],message:"Configure APP_REVISION with the full Git commit SHA or sha256: source-manifest digest before recording a verified check."});
      if(observed<=now-READINESS_FRESHNESS_MS)ctx.addIssue({code:"custom",path:["evidenceAt"],message:"Verified checks must have been performed within the last seven days."});
    }else if(data.nextAction.length<10)ctx.addIssue({code:"custom",path:["nextAction"],message:"Describe the next action for a failed, blocked or not-tested check."});
  });
}

export type ReadinessReceipt={
  id:string;status:string;evidence:string;reference:string;evidenceAt:Date|string|null;
  testedVersion:string|null;recordingKind:string;attestation:string;recordedBy:string|null;
};
/** Re-evaluate receipt validity when opening, not just when it was recorded. */
export function readinessSupportsOpening(row:ReadinessReceipt,revision:string|null,now=Date.now()){
  const observed=row.evidenceAt===null?NaN:new Date(row.evidenceAt).getTime();
  return !!configuredAppRevision(revision||undefined)&&row.status==="verified"&&row.testedVersion===revision&&
    row.recordingKind==="operator_recorded"&&row.attestation===READINESS_ATTESTATION&&!!row.recordedBy&&
    typeof row.evidence==="string"&&row.evidence.trim().length>=40&&typeof row.reference==="string"&&row.reference.trim().length>=8&&
    Number.isFinite(observed)&&observed<=now&&observed>now-READINESS_FRESHNESS_MS;
}
export function missingReadiness(rows:ReadinessReceipt[],revision:string|null,now=Date.now()){
  return readinessChecks.filter(check=>!rows.some(row=>row.id===check.id&&readinessSupportsOpening(row,revision,now))).map(check=>check.id);
}
