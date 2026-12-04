/** Trusted local operator command. No HTTP activation, remote shell or default credentials. */
import {execFile as execute} from "node:child_process";
import {promisify} from "node:util";
import {mkdir,writeFile,readFile,lstat,cp,access} from "node:fs/promises";
import {resolve,join} from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {pool,query,assert,uid} from "./platform/database";
import {privateDirectory} from "./platform/config";
import {backupMediaBytes,restoreMediaBytes} from "./platform/media";
import {eligibilityStore} from "./platform/eligibility-storage";
import {evidenceContextFromRow,assertEvidenceKey,MAX_ENVELOPE_BYTES} from "./platform/restricted-evidence/contracts";
import {
  ENCRYPTED_BACKUP_FORMAT,EVIDENCE_BACKUP_ENCODING,parseEvidenceRecoveryManifest,
  verifyEvidenceBackupBytes,verifyEvidenceRecoveryReferences,evidenceRecoveryDisposition,
  type EvidenceRecoveryRow,
} from "./platform/restricted-evidence/recovery";
import {logger} from "./lib/logger";
import {symmetricEncrypt} from "better-auth/crypto";

const exec=promisify(execute);
const digest=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
const runtimeFiles=["installation.json","brand.svg","brand.png","brand.webp","brand.jpg","brand-footer.svg","brand-footer.png","brand-footer.webp","brand-footer.jpg","content.json"];
const [command,input]=process.argv.slice(2);
let phase="preflight";
process.umask(0o077);
let connection:URL;try{connection=new URL(process.env.DATABASE_URL!);}catch{throw Error("Set a valid PostgreSQL DATABASE_URL before running the operator command. No connection details were printed.");}
const toolEnv={...process.env,PGHOST:connection.searchParams.get("host")||connection.hostname,PGPORT:connection.port||"5432",PGUSER:decodeURIComponent(connection.username),PGPASSWORD:decodeURIComponent(connection.password),PGDATABASE:decodeURIComponent(connection.pathname.slice(1)),...(connection.searchParams.get("sslmode")?{PGSSLMODE:connection.searchParams.get("sslmode")!}:{})};
const run=async(tool:string,args:string[])=>{await exec(tool,args,{env:toolEnv,maxBuffer:1024*1024});};
const evidence=async(operation:string,status:string,summary:string,data:object)=>query("INSERT INTO operation_evidence(id,operation,status,summary,evidence) VALUES($1,$2,$3,$4,$5)",[uid(),operation,status,summary,JSON.stringify(data)]);
async function backup(){
  assert(process.env.BACKUP_DIR,400,"Set a private persistent BACKUP_DIR before creating an export.");
  const id=randomUUID(),directory=resolve(process.env.BACKUP_DIR!,id);
  await mkdir(join(directory,"media"),{recursive:true,mode:0o700});
  const client=await pool.connect();
  const manifest:any={format:ENCRYPTED_BACKUP_FORMAT,eligibilityEncoding:EVIDENCE_BACKUP_ENCODING,id,createdAt:new Date().toISOString(),media:[],eligibilitySources:[],runtimeFiles:[],tables:{},containsPrivateData:true,containsAuthenticationData:true,environmentSecretsIncluded:false,evidenceKeysIncluded:false,evidenceRecovery:"quarantine-until-current-deletion-ledger-is-reconciled"};
  try{
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const snapshotRow=(await client.query("SELECT pg_export_snapshot() AS id,now() AS captured_at")).rows[0];
    const snapshot=snapshotRow.id;
    manifest.createdAt=new Date(snapshotRow.captured_at).toISOString();
    await run(process.env.PG_DUMP_BIN||"pg_dump",["--format=custom","--no-owner","--no-privileges",`--snapshot=${snapshot}`,`--file=${join(directory,"database.dump")}`]);
    const media=await query("SELECT id,storage_key,content_type FROM media WHERE status='ready' ORDER BY id",[],client);
    for(const row of media){
      assert(/^[a-zA-Z0-9-]+$/.test(row.id),400,"A media identifier cannot be exported safely.");
      const data=await backupMediaBytes(row);const file=`${row.id}.bin`;
      await writeFile(join(directory,"media",file),data,{mode:0o600,flag:"wx"});
      manifest.media.push({...row,file,sha256:digest(data),bytes:data.length});
    }
    // Evidence is not general media. Preserve only sealed, unexpired sources;
    // pending uploads and expired/deleted objects must never be resurrected.
    const sources=await query(`SELECT s.*,a.user_id,a.status AS application_status FROM eligibility_sources s
      JOIN eligibility_applications a ON a.id=s.application_id
      WHERE s.state='ready' AND s.expires_at>now() ORDER BY s.id`,[],client);
    const [sourceInventory]=await query("SELECT count(*)::int AS count FROM eligibility_sources",[],client);
    // Even metadata-only snapshots can trigger cleanup. Pin their namespace so
    // a restored worker cannot sweep the original installation's evidence.
    if(sourceInventory.count)manifest.eligibilityNamespaceFingerprint=await eligibilityStore.namespaceFingerprint();
    if(sources.length){
      await mkdir(join(directory,"eligibility"),{mode:0o700});
    }
    for(const row of sources){
      assert(["draft","submitted"].includes(row.application_status),400,"Private evidence is not attached to an active application; reconcile it before export.");
      const context=evidenceContextFromRow(row),file=`${row.id}.bin`;
      assertEvidenceKey(row.object_key);
      assert(row.object_key===`eligibility/${context.sourceId}/sealed`,400,"Invalid private evidence identity.");
      // Authenticated ciphertext, never the application's decrypted read path.
      // Legacy native evidence must be migrated explicitly before this export.
      const data=await eligibilityStore.exportSealed(row.object_key,context);
      await writeFile(join(directory,"eligibility",file),data,{mode:0o600,flag:"wx"});
      manifest.eligibilitySources.push({id:row.id,object_key:row.object_key,content_type:row.content_type,
        expires_at:context.expiresAt,context,file,sha256:digest(data),bytes:data.length});
    }
    const tables=await query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",[],client);
    for(const {tablename} of tables){assert(/^[a-zA-Z0-9_]+$/.test(tablename),400,"Unsupported table name.");manifest.tables[tablename]=Number((await client.query(`SELECT count(*) AS n FROM "${tablename}"`)).rows[0].n);}
    await client.query("COMMIT");
    for(const file of runtimeFiles){
      const path=resolve(privateDirectory,file);
      try{await access(path);}catch{continue;}
      const data=await readFile(path);await mkdir(join(directory,"runtime"),{mode:0o700,recursive:true});await writeFile(join(directory,"runtime",file),data,{mode:0o600});manifest.runtimeFiles.push({file,sha256:digest(data)});
    }
    const dump=await readFile(join(directory,"database.dump"));manifest.database={sha256:digest(dump),bytes:dump.length};
    parseEvidenceRecoveryManifest(manifest);
    await writeFile(join(directory,"manifest.json"),JSON.stringify(manifest,null,2),{mode:0o600,flag:"wx"});
    await evidence(command==="export"?"export":"backup","verified","Consistent database snapshot, ready media and authenticated encrypted evidence copied; checksums recorded. Evidence restoration remains quarantined without a current deletion ledger.",{backupId:id,media:manifest.media.length,eligibilitySources:manifest.eligibilitySources.length,tables:manifest.tables,bytes:dump.length,scope:"Backup creation only, not restore verification. Restricted evidence remains encrypted; protect the bundle's other private/authentication data and retain recovery keys separately.",evidenceEncoding:EVIDENCE_BACKUP_ENCODING});
    logger.info({backupId:id,media:manifest.media.length},"Private backup completed. Protect it and retain authentication secrets and evidence recovery keys separately. Evidence restore remains quarantined.");
  }catch(error){await client.query("ROLLBACK").catch(()=>{});await evidence("backup","failed","Backup did not complete; partial files must not be used.",{backupId:id}).catch(()=>{});throw error;}
  finally{client.release();}
}
async function restore(){
  assert(input&&process.env.RESTORE_CONFIRMATION==="RESTORE INTO EMPTY DATABASE",400,"Supply a trusted backup directory and explicit RESTORE_CONFIRMATION=RESTORE INTO EMPTY DATABASE.");
  assert(process.env.APP_URL,400,"Set the restored installation's explicit APP_URL before restoring.");
  phase="read-backup-manifest";
  const directory=resolve(input!),manifest=JSON.parse(await readFile(join(directory,"manifest.json"),"utf8"));
  const evidencePlan=parseEvidenceRecoveryManifest(manifest);
  const tables=await query("SELECT tablename FROM pg_tables WHERE schemaname='public'");
  assert(tables.length===0,409,"Restore refuses to overwrite a populated database. Use a separate empty database and empty media storage.");
  const dump=await readFile(join(directory,"database.dump"));assert(digest(dump)===manifest.database.sha256,400,"Database checksum mismatch.");
  for(const item of manifest.media){assert(/^[a-zA-Z0-9-]+\.bin$/.test(item.file),400,"Unsafe backup media name.");const b=await readFile(join(directory,"media",item.file));assert(digest(b)===item.sha256&&b.length===item.bytes,400,"Media checksum mismatch.");}
  for(const item of evidencePlan.items){
    const path=join(directory,"eligibility",item.file),info=await lstat(path);
    assert(info.isFile()&&info.size===item.bytes&&info.size>0&&info.size<=MAX_ENVELOPE_BYTES,400,"Encrypted private evidence file is missing, linked, or outside its declared size limit.");
    const b=await readFile(path);
    verifyEvidenceBackupBytes(item,b);
    // Checksums alone are not authenticity. Validate envelope context and key
    // recovery before restoring any database or media, including expired files.
    await eligibilityStore.verifyExportSealed(item.object_key,b,item.context,evidencePlan.sourceNamespace!);
  }
  if(evidencePlan.sourceNamespace){
    assert(await eligibilityStore.namespaceFingerprint()!==evidencePlan.sourceNamespace,409,"Private evidence restore requires a different configured private-storage namespace. Never share the source namespace.");
  }
  for(const item of manifest.runtimeFiles){assert(runtimeFiles.includes(item.file),400,"Unexpected runtime configuration file.");assert(digest(await readFile(join(directory,"runtime",item.file)))===item.sha256,400,"Runtime checksum mismatch.");}
  for(const item of manifest.runtimeFiles){let existing=false;try{await access(join(privateDirectory,item.file));existing=true;}catch{}assert(!existing,409,"Restore needs a separate empty private configuration directory.");}
  phase="restore-postgresql";
  await run(process.env.PG_RESTORE_BIN||"pg_restore",["--no-owner","--no-privileges","--exit-on-error","--dbname",toolEnv.PGDATABASE,join(directory,"database.dump")]);
  // Remove reusable login/session proof, and quarantine pending deliveries before a worker starts.
  await query('DELETE FROM mfa_sessions');await query('DELETE FROM "session"');await query('DELETE FROM verification');
  const revokedCodes=await symmetricEncrypt({key:process.env.BETTER_AUTH_SECRET||process.env.SESSION_SECRET!,data:"[]"});
  await query('UPDATE "twoFactor" SET "backupCodes"=$1',[revokedCodes]);
  // Snapshot consent may predate a withdrawal. Preserve history/participation,
  // but never turn a restored old permission into a new external contact.
  await query("UPDATE membership SET preferences=jsonb_set(coalesce(preferences,'{}'::jsonb),'{email}','false'::jsonb,true)");
  const retainedUnsubscribes=await query("INSERT INTO newsletter_unsubscribe_tokens(token_hash,subscriber_id) SELECT token_hash,id FROM newsletter ON CONFLICT DO NOTHING RETURNING 1");
  await query("UPDATE newsletter SET confirmed=false,confirmed_at=NULL,confirmation_requested_at=NULL,token_hash='restored-reconfirmation-required'");
  await query("UPDATE commitments SET consent=false");
  await query("UPDATE civic_reminders SET enabled=false,withdrawn_at=coalesce(withdrawn_at,now()),version=version+1");
  await query("UPDATE jobs SET status='needs_review',locked_at=NULL,last_error='Restored work is quarantined. Reconcile provider evidence before explicitly resuming.',updated_at=now() WHERE type IN('mail','social','newsletter-dispatch','notification-digest') AND status NOT IN('sent','published','completed','cancelled')");
  await query("UPDATE content SET status='needs_review',version=version+1 WHERE kind='social' AND status IN('queued','publishing')");
  await query("UPDATE installation SET data=jsonb_set(data,'{canonicalUrl}',to_jsonb($1::text)) WHERE id=1",[new URL(process.env.APP_URL!).origin]);
  // A snapshot cannot authorize a new installation's opening or reconstitute
  // membership access that may have been revoked after capture. Retain decision
  // history while requiring a deliberate new operational approval.
  await query(`UPDATE installation SET data=jsonb_set(data,'{launch}',
    coalesce(data->'launch','{}'::jsonb)||jsonb_build_object('state','closed')) WHERE id=1`);
  await query("UPDATE membership SET access_approval='pending' WHERE NOT(roles && ARRAY['owner','administrator']::text[])");
  phase="quarantine-private-evidence";
  const [sourceTable]=await query("SELECT to_regclass('public.eligibility_sources') IS NOT NULL AS present");
  const sourceRows:EvidenceRecoveryRow[]=sourceTable.present?await query(`SELECT s.id,s.application_id,a.user_id,s.object_key,s.content_type,s.size,s.state,s.expires_at
    FROM eligibility_sources s JOIN eligibility_applications a ON a.id=s.application_id`):[];
  // No current authenticated deletion ledger exists yet. An old bundle cannot
  // establish that its ready objects have not since been withdrawn or deleted.
  // Deny every restored reference and leave all ciphertext in the protected
  // backup, never in serving storage. This is explicitly partial recovery.
  if(sourceTable.present)await query("UPDATE eligibility_sources SET state='deleted',object_key=NULL,upload_expires_at=least(upload_expires_at,now())");
  const [cleanupTable]=await query("SELECT to_regclass('public.eligibility_upload_cleanup') IS NOT NULL AS present");
  if(cleanupTable.present)await query("DELETE FROM eligibility_upload_cleanup");
  if(sourceRows.length)assert(evidencePlan.sourceNamespace,409,"This backup lacks an evidence namespace identity. Evidence is quarantined; keep the target isolated and use a new complete backup.");
  verifyEvidenceRecoveryReferences(evidencePlan,sourceRows);
  const evidenceDisposition=evidenceRecoveryDisposition(evidencePlan,sourceRows);
  phase="restore-media-and-private-files";
  for(const item of manifest.media)await restoreMediaBytes(item,await readFile(join(directory,"media",item.file)));
  phase="restore-private-files";
  if(manifest.runtimeFiles.length){await mkdir(privateDirectory,{recursive:true,mode:0o700});for(const item of manifest.runtimeFiles)await cp(join(directory,"runtime",item.file),join(privateDirectory,item.file),{force:false,errorOnExist:true});}
  const mismatches:string[]=[];
  for(const [table,count] of Object.entries(manifest.tables)){if(["session","mfa_sessions","verification"].includes(table))continue;assert(/^[a-zA-Z0-9_]+$/.test(table),400,"Unsupported table name.");const [row]=await query(`SELECT count(*)::int AS n FROM "${table}"`);const expected=table==="eligibility_upload_cleanup"?0:Number(count)+(table==="newsletter_unsubscribe_tokens"?retainedUnsubscribes.length:0);if(row.n!==expected)mismatches.push(table);}
  if(mismatches.length)logger.error({tables:mismatches},"Restored table counts differed from the snapshot and documented security transformations. Keep the target isolated.");
  assert(!mismatches.length,500,"Restored row-count verification failed. Keep workers stopped and investigate the isolated target.");
  await evidence("restore",evidenceDisposition.status,evidenceDisposition.evidenceRecovery==="quarantined"
    ?"Core snapshot counts and media verified; available encrypted evidence authenticated. Every evidence reference remains quarantined; ciphertext is retained only in the protected backup. Full evidence recovery is NOT verified without a current authenticated deletion ledger. Community closed; contact permissions suspended and jobs quarantined."
    :"Core snapshot counts and media verified; no active evidence was restored. Community closed, authentication artifacts revoked, membership approvals pending, contact permissions suspended and jobs quarantined.",
    {backupId:manifest.id,media:manifest.media.length,tables:manifest.tables,...evidenceDisposition});
  logger.info({backupId:manifest.id,media:manifest.media.length,evidenceRecovery:evidenceDisposition.evidenceRecovery},
    evidenceDisposition.evidenceRecovery==="quarantined"?"Core restore verified; evidence remains quarantined. This is partial recovery, not evidence-ready restoration. Keep the community closed and review before starting services.":"Isolated core restore verified. Community remains closed. Run migrations and review permissions and quarantined jobs before starting services.");
}
try{
  if(command==="backup"||command==="export")await backup();
  else if(command==="restore")await restore();
  else throw Error("Use backup, export, or restore.");
}catch(error:any){logger.error({phase,errorName:error.name,status:error.status,code:typeof error.code==="string"&&/^[A-Z0-9_]{2,32}$/.test(error.code)?error.code:undefined},"Operator action failed. No success was recorded. Check the named phase, prerequisites, target isolation and private bundle permissions; credentials are never printed.");process.exitCode=1;}
finally{await pool.end();}
