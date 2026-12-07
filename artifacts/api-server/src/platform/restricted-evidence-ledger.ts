/** Snapshot the durable database inventory; protect signed checkpoints outside
 * the database/backups. A DB restore can roll back this ledger too.
 * No secrets or applicant identity fields are returned.
 */
import type {PoolClient} from "pg";
import {signEvidenceLedger,type AuthenticatedLedger,type LedgerEntry} from "./restricted-evidence-recovery";

export async function checkpointPortableLedger(client:Pick<PoolClient,"query">,namespaceId:string,key:Buffer):Promise<AuthenticatedLedger>{
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(namespaceId))throw Error("Invalid evidence namespace");
  // Both the revision and all rows are read under a single statement snapshot.
  // Trigger commits serialize namespace revisions; no partial revision.
  const {rows}=await client.query(
    "SELECT c.revision::text AS revision, l.case_id::text AS case_id, l.evidence_id::text AS evidence_id, l.state,"+
    " l.expires_at, l.sealed_sha256, l.sealed_bytes FROM restricted_evidence_ledger_clock c"+
    " LEFT JOIN restricted_evidence_ledger l USING(namespace_id) WHERE c.namespace_id=$1::uuid"+
    " ORDER BY l.evidence_id LIMIT 10001",[namespaceId]);
  if(!rows.length||rows.length>10000)throw Error("Evidence ledger missing or exceeds supported checkpoint bound");
  const revision=Number(rows[0].revision);
  if(!Number.isSafeInteger(revision)||revision<1||rows.some(r=>Number(r.revision)!==revision))throw Error("Invalid evidence ledger revision");
  const entries:LedgerEntry[]=rows.filter(r=>r.evidence_id!==null).map(r=>({
    ref:{tenantId:namespaceId,caseId:r.case_id,evidenceId:r.evidence_id},
    state:r.state,expiresAt:new Date(r.expires_at).getTime(),
    ...(r.state==="ready"?{sha256:r.sealed_sha256,bytes:r.sealed_bytes}:{})
  }));
  return signEvidenceLedger({namespaceId,revision,entries},key);
}
