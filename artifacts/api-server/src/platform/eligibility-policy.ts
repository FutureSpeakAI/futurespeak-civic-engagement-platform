import type {PoolClient} from "pg";
import {z} from "zod";
import {query,assert} from "./database";

export const eligibilityRules=z.object({
  years:z.array(z.number().int().min(1900).max(2200)).max(20),
  participationRequired:z.boolean(),
  residencyRequired:z.boolean(),
  municipality:z.string().trim().min(2).max(100),
  party:z.string().trim().min(2).max(100),
}).strict().refine(r=>!r.participationRequired||r.years.length>0,{
  message:"A participation policy requires at least one configured qualifying year.",
  path:["years"],
});
export async function currentEligibilityPolicy(client?:PoolClient,lock=false){
  const [row]=await query(`SELECT * FROM eligibility_policies ORDER BY version DESC LIMIT 1${lock?" FOR SHARE":""}`,[],client);
  assert(row,503,"Membership eligibility policy has not been configured. Admission is unavailable.");
  return {...row,rules:eligibilityRules.parse(row.rules)};
}
export async function eligibilityAccepted(userId:string,client?:PoolClient){
  const [row]=await query(`SELECT EXISTS(
    SELECT 1 FROM eligibility_applications a JOIN eligibility_policies p ON p.version=a.policy_version
    WHERE a.user_id=$1 AND p.version=(SELECT max(version) FROM eligibility_policies)
    AND a.status='accepted' AND a.reviewer IS NOT NULL AND a.reviewed_at IS NOT NULL
    AND (NOT (p.rules->>'participationRequired')::boolean OR
      (a.participation='accepted' AND a.election_year IN(SELECT jsonb_array_elements_text(p.rules->'years')::int)))
    AND (NOT (p.rules->>'residencyRequired')::boolean OR a.residency='accepted')
    AND NOT EXISTS(SELECT 1 FROM eligibility_applications newer WHERE newer.user_id=a.user_id AND newer.created_at>a.created_at)
  ) AS accepted`,[userId],client);
  return !!row?.accepted;
}
