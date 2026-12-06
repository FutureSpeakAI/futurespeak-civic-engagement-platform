/** Full-state recovery in a second disposable DB, never the running fixture DB. */
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {join} from "node:path";
import pg from "pg";
import sharp from "sharp";
import {checkpointPortableLedger} from "../../src/platform/restricted-evidence-ledger.ts";
import {captureBoundBackupFile,restoreBoundBackupFile} from "../../src/platform/restricted-evidence-stream-backup.ts";
import {reconcileRestoredEvidenceDatabase} from "../../src/platform/restricted-evidence-database-recovery.ts";
import {dumpDatabase,restoreDatabase} from "./isolated-pg-streams.mjs";

export async function verifyCompleteDatabaseRecovery({db,source,freshStore,ledgerKey,databaseKey,ownerId,policyVersion,revokedBackupCodes,dir,origin,firstSourceId}){
  const {rows:[identity]}=await db.query("SELECT current_database() AS name,inet_server_addr() IS NULL AS local");
  assert.deepEqual(identity,{name:"portable_restore",local:true});
  const image=await sharp({create:{width:8,height:8,channels:3,background:"#234567"}}).png().toBuffer();
  const cases=[];
  // Seed only this newly restored DB with synthetic boundary states. No web or
  // worker uses it. Ordinary lifecycle/authorization is checked in the parent.
  for(const kind of ["expired","pending","deleted","orphan"]){
    const id=randomUUID(),sourceId=randomUUID(),expiresAt=new Date(Date.now()+(kind==="expired"?-60000:3600000));
    const ref={tenantId:source.namespaceId,caseId:id,evidenceId:sourceId};
    const saved=kind==="expired"?await source.seal(ref,image):null;
    const state=kind==="expired"?"ready":kind==="pending"?"pending":"deleted";
    const staging=`portable/v2/${source.namespaceId}/${id}/${sourceId}/incoming`;
    await db.query("INSERT INTO eligibility_applications(id,user_id,policy_version,status) VALUES($1,$2,$3,'withdrawn')",[id,ownerId,policyVersion]);
    await db.query(`INSERT INTO eligibility_sources(id,application_id,category,content_type,size,staging_key,object_key,upload_expires_at,expires_at,state,sealed_sha256,sealed_bytes)
      VALUES($1,$2,'residency','image/png',$3,$4,$5,now()+interval '5 minutes',$6,$7,$8,$9)`,
      [sourceId,id,image.length,staging,saved?staging.replace(/incoming$/,"sealed"):null,expiresAt,state,saved?.sha256??null,saved?.bytes??null]);
    if(kind==="orphan"){
      await db.query("DELETE FROM eligibility_sources WHERE id=$1",[sourceId]);
      await db.query("DELETE FROM eligibility_applications WHERE id=$1",[id]);
    }
    cases.push({id,sourceId,kind});
  }
  const grantId=randomUUID(),newsletterId=randomUUID(),jobId=randomUUID();
  await db.query("INSERT INTO development_preview_grants(id,subject,expires_at) VALUES($1,'synthetic-recovery@example.invalid',now()+interval '1 hour')",[grantId]);
  await db.query("INSERT INTO newsletter(id,email,consent,confirmed,token_hash,confirmed_at) VALUES($1,$2,true,true,$3,now())",[newsletterId,newsletterId+"@example.invalid",randomUUID()]);
  await db.query("INSERT INTO jobs(id,type,status) VALUES($1,'mail','queued')",[jobId]);
  await db.query("UPDATE membership SET preferences=jsonb_set(preferences,'{email}','true'::jsonb,true) WHERE user_id=$1",[ownerId]);
  await db.query("UPDATE installation SET data=jsonb_set(data,'{launch,state}','\"open\"'::jsonb) WHERE id=1");
  const current=await checkpointPortableLedger(db,source.namespaceId,ledgerKey);
  assert.equal(current.ledger.entries.length,5);
  const backup=await freshStore("complete-backup"),target=await freshStore("complete-target");
  const bound=await captureBoundBackupFile({client:db,source,backup,ledgerKey,databaseKey,
    encryptedDatabasePath:join(dir,"complete-database.encrypted"),dump:snapshot=>dumpDatabase("portable_restore",snapshot)});
  assert.equal(bound.receipt.snapshot.mac,current.mac);
  const targetUrl=new URL(process.env.DATABASE_URL);assert.equal(targetUrl.pathname,"/eligibility");targetUrl.pathname="/portable_rebind";
  const restored=new pg.Client({connectionString:targetUrl.toString()});await restored.connect();
  try{
    const {rows:[empty]}=await restored.query("SELECT current_database() AS name,inet_server_addr() IS NULL AS local,(SELECT count(*)::int FROM pg_tables WHERE schemaname='public') AS tables");
    assert.deepEqual(empty,{name:"portable_rebind",local:true,tables:0});
    const {rows:[fingerprint]}=await restored.query("SELECT md5(current_database()||':'||coalesce(current_setting('neon.branch_id',true),'')) AS value");
    const result=await restoreBoundBackupFile({...bound,current,latestRevision:current.ledger.revision,ledgerKey,databaseKey,backup,target,
      targetDatabaseFingerprint:fingerprint.value,restoreDatabase:stream=>restoreDatabase("portable_rebind",stream)});
    assert.equal(result.restored,1);assert.equal(result.tombstones,4);assert.equal(result.activationAllowed,false);
    const options={client:restored,target,snapshot:bound.receipt.snapshot,current,latestRevision:current.ledger.revision,ledgerKey,
      expectedDatabaseFingerprint:fingerprint.value,sourceDatabaseFingerprint:bound.receipt.sourceDatabaseFingerprint,appUrl:origin,revokedBackupCodes};
    await assert.rejects(reconcileRestoredEvidenceDatabase({...options,expectedDatabaseFingerprint:"0".repeat(32)}),/fingerprint/);
    assert.equal((await checkpointPortableLedger(restored,source.namespaceId,ledgerKey)).mac,current.mac);
    const done=await reconcileRestoredEvidenceDatabase(options);
    assert.equal(done.sourceRows,4);assert.equal(done.ledgerEntries,5);assert.equal(done.orphanTombstones,1);assert.equal(done.activationAllowed,false);
    const entries=done.checkpoint.ledger.entries;
    assert.ok(entries.every(e=>e.ref.tenantId===target.namespaceId));
    assert.equal(entries.find(e=>e.ref.evidenceId===firstSourceId).state,"ready");
    for(const c of cases){
      const entry=entries.find(e=>e.ref.evidenceId===c.sourceId);
      assert.equal(entry.state,"deleted");assert.equal(entry.sha256,undefined);assert.equal(entry.bytes,undefined);
      const ref={tenantId:target.namespaceId,caseId:c.id,evidenceId:c.sourceId};
      await assert.rejects(target.read(ref));await assert.rejects(target.seal(ref,image));
    }
    const {rows:sources}=await restored.query("SELECT * FROM eligibility_sources ORDER BY id");
    assert.equal(sources.length,4);
    assert.ok(sources.every(s=>s.staging_key.startsWith(`portable/v2/${target.namespaceId}/`)&&s.upload_expires_at.getTime()<=Date.now()));
    assert.ok(sources.filter(s=>s.id!==firstSourceId).every(s=>s.state==="deleted"&&s.object_key===null&&s.sealed_sha256===null&&s.sealed_bytes===null));
    assert.equal((await restored.query("SELECT count(*)::int AS n FROM restricted_evidence_ledger WHERE namespace_id<>$1::uuid AND state<>'deleted'",[target.namespaceId])).rows[0].n,0);
    assert.equal((await restored.query('SELECT count(*)::int AS n FROM "session"')).rows[0].n,0);
    assert.equal((await restored.query('SELECT count(*)::int AS n FROM mfa_sessions')).rows[0].n,0);
    assert.equal((await restored.query('SELECT count(*)::int AS n FROM verification')).rows[0].n,0);
    assert.equal((await restored.query('SELECT count(*)::int AS n FROM "twoFactor" WHERE "backupCodes"<>$1',[revokedBackupCodes])).rows[0].n,0);
    assert.ok((await restored.query("SELECT revoked_at FROM development_preview_grants WHERE id=$1",[grantId])).rows[0].revoked_at);
    assert.equal((await restored.query("SELECT confirmed FROM newsletter WHERE id=$1",[newsletterId])).rows[0].confirmed,false);
    assert.equal((await restored.query("SELECT status FROM jobs WHERE id=$1",[jobId])).rows[0].status,"needs_review");
    assert.equal((await restored.query("SELECT preferences->>'email' AS value FROM membership WHERE user_id=$1",[ownerId])).rows[0].value,"false");
    assert.equal((await restored.query("SELECT data->'launch'->>'state' AS value FROM installation WHERE id=1")).rows[0].value,"closed");
    await assert.rejects(reconcileRestoredEvidenceDatabase(options),/ledger differs|already used/);
    console.log("PASS complete recovery: all live/expired/pending/deleted/orphan references rebound, old namespaces tombstoned, protected target, preview/session revocation, consent suspended, deliveries quarantined, closed state preserved");
  }finally{await restored.end();}
}
