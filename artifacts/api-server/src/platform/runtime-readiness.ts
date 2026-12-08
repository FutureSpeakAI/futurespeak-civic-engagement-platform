import {randomUUID} from "node:crypto";
import {query,assert} from "./database";
import {privateStaging,externalDeliveryEnabled,externalPaymentsEnabled} from "./external-effects";

let databaseEvidence:Record<string,unknown>={status:"not_tested"};
export const runtimeReadiness=()=>({environment:process.env.NODE_ENV==="production"?"production":process.env.NODE_ENV||"not reported",database:databaseEvidence,privateStaging:privateStaging(),externalDeliveryEnabled:externalDeliveryEnabled(),externalPaymentsEnabled:externalPaymentsEnabled()});
/** Identity-only preflight also works before the first schema migration. */
export async function verifyDatabaseTarget(){
  // Recovery creates this durable hold before pg_restore can write source
  // accounts or an open launch state. Enforce it for every installation,
  // including deployments without an optional database-fingerprint pin.
  const[recovery]=await query("SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname='fcep_recovery_guard') AS held");
  assert(recovery?.held===false,503,"Database recovery is incomplete. Web and worker startup were refused.");
  const expected=process.env.EXPECTED_DATABASE_FINGERPRINT;
  if(!expected){assert(!privateStaging()&&process.env.REQUIRE_DEPLOYMENT_DATABASE!=="true",503,"The intended private database has not been pinned.");return null;}
  assert(/^[a-f0-9]{32}$/.test(expected),503,"The expected database fingerprint is invalid.");
  const[row]=await query("SELECT md5(current_database()||':'||coalesce(current_setting('neon.branch_id',true),'')) AS fingerprint,current_setting('transaction_read_only') AS read_only,to_regclass('public.prelaunch_pages') IS NOT NULL AS schema_ready");
  assert(row.fingerprint===expected,503,"Database identity did not match the authorized private target. Startup was refused.");
  assert(row.read_only==="off",503,"The runtime database is read-only.");
  return row;
}
export async function verifyRuntimeDatabase(){
  const row=await verifyDatabaseTarget();
  if(!row)return;
  const expected=process.env.EXPECTED_DATABASE_FINGERPRINT!;
  assert(row.schema_ready,503,"Apply the additive application migrations before starting this private candidate.");
  const[version]=await query("SELECT count(*)=2 AS current FROM platform_migrations WHERE id=ANY($1::text[])",[["026-townhall-consent-groups","027-civic-reminders"]]);
  assert(version.current,503,"Apply the latest additive application migrations before starting this private candidate.");
  const marker=randomUUID();
  const[old]=await query("SELECT data->'privatePersistenceProbe' AS probe FROM installation WHERE id=1");
  assert(old,503,"Installation metadata is absent. Existing member or owner records were not copied or invented.");
  await query("UPDATE installation SET data=jsonb_set(data,'{privatePersistenceProbe}',$1::jsonb) WHERE id=1",[JSON.stringify({marker,recordedAt:new Date().toISOString(),candidate:process.env.APP_REVISION||"unrecorded"})]);
  const[check]=await query("SELECT data->'privatePersistenceProbe'->>'marker' AS marker FROM installation WHERE id=1");
  assert(check.marker===marker,503,"Database persistence probe did not roundtrip.");
  databaseEvidence={status:"verified",fingerprint:expected,observedAt:new Date().toISOString(),readWriteRoundtrip:true,
    priorStartMarkerObserved:!!old.probe,scope:"Current connection and metadata roundtrip; prior marker presence is restart evidence only when linked to a previous recorded start."};
}
