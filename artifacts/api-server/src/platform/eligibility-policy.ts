import type {PoolClient} from "pg";
import {query,assert} from "./database";
import {normalizeEligibilityRules,policyIsEffective,applicationMeetsPolicy,type PolicyRules} from "./eligibility-policy-rules";
export {eligibilityRules} from "./eligibility-policy-rules";

export type CurrentEligibilityPolicy={version:number;rules:PolicyRules;active:boolean;checked_at:Date;
  changed_by:string|null;changed_at:Date;reason:string};
export async function currentEligibilityPolicy(client?:PoolClient,lock=false):Promise<CurrentEligibilityPolicy>{
  const [row]=await query(`SELECT *,statement_timestamp() AS checked_at FROM eligibility_policies ORDER BY version DESC LIMIT 1${lock?" FOR SHARE":""}`,[],client);
  assert(row,503,"Membership eligibility policy has not been configured. Admission is unavailable.");
  const rules=normalizeEligibilityRules(row.rules);
  return {version:row.version,rules,active:policyIsEffective(rules,row.checked_at),checked_at:row.checked_at,
    changed_by:row.changed_by,changed_at:row.changed_at,reason:row.reason};
}
export async function eligibilityAccepted(userId:string,client?:PoolClient){
  const [row]=await query(`SELECT a.*,p.rules,p.version AS current_policy_version,statement_timestamp() AS checked_at,
    EXISTS(SELECT 1 FROM eligibility_applications other WHERE other.user_id=a.user_id AND other.id<>a.id AND other.created_at=a.created_at) AS ambiguous_order
    FROM eligibility_applications a CROSS JOIN LATERAL (SELECT version,rules FROM eligibility_policies ORDER BY version DESC LIMIT 1) p
    WHERE a.user_id=$1 ORDER BY a.created_at DESC,a.id DESC LIMIT 1`,[userId],client);
  if(!row||row.ambiguous_order)return false;
  // A corrupted or unsupported policy cannot silently weaken admission rules.
  let rules;try{rules=normalizeEligibilityRules(row.rules);}catch{return false;}
  return applicationMeetsPolicy(row,row.current_policy_version,rules,row.checked_at);
}
