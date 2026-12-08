/** Offline restore transformation. The caller owns the transaction and must
 * keep web/worker processes stopped until the whole recovery is verified. */
import type {PoolClient} from "pg";

export async function quarantineRestoredDatabase(client:Pick<PoolClient,"query">,options:{
  appUrl:string;revokedBackupCodes:string;
}){
  const origin=new URL(options.appUrl);
  if(!["https:","http:"].includes(origin.protocol)||origin.username||origin.password||
      origin.origin!==options.appUrl||!options.revokedBackupCodes)throw Error("Invalid restore quarantine configuration");
  await client.query('DELETE FROM mfa_sessions');
  await client.query('DELETE FROM "session"');
  await client.query('DELETE FROM verification');
  // In-flight uploads have no captured bytes and cannot resume with old
  // upload capabilities after a recovery.
  await client.query("UPDATE media SET status='rejected' WHERE status='pending'");
  await client.query('UPDATE "twoFactor" SET "backupCodes"=$1',[options.revokedBackupCodes]);
  // Historical grants and bearer tokens are not renewed by restoring a DB.
  await client.query("UPDATE development_preview_grants SET revoked_at=coalesce(revoked_at,now())");
  await client.query("UPDATE membership SET preferences=jsonb_set(coalesce(preferences,'{}'::jsonb),'{email}','false'::jsonb,true)");
  const retained=await client.query("INSERT INTO newsletter_unsubscribe_tokens(token_hash,subscriber_id) SELECT token_hash,id FROM newsletter ON CONFLICT DO NOTHING RETURNING 1");
  await client.query("UPDATE newsletter SET confirmed=false,confirmed_at=NULL,confirmation_requested_at=NULL,token_hash='restored-reconfirmation-required'");
  await client.query("UPDATE commitments SET consent=false");
  await client.query("UPDATE civic_reminders SET enabled=false,withdrawn_at=coalesce(withdrawn_at,now()),version=version+1");
  await client.query("UPDATE jobs SET status='needs_review',locked_at=NULL,last_error='Restored work is quarantined. Reconcile provider evidence before explicitly resuming.',updated_at=now() WHERE type IN('mail','social','newsletter-dispatch','notification-digest') AND status NOT IN('sent','published','completed','cancelled')");
  await client.query("UPDATE content SET status='needs_review',version=version+1 WHERE kind='social' AND status IN('queued','publishing')");
  const installation=await client.query(`UPDATE installation SET data=jsonb_set(
    jsonb_set(data,'{canonicalUrl}',to_jsonb($1::text)),'{launch}',
    coalesce(data->'launch','{}'::jsonb)||jsonb_build_object(
      'state','closed','version',coalesce((data->'launch'->>'version')::int,1)+1,
      'changedAt',now(),'changedBy',null)) WHERE id=1 RETURNING id`,[options.appUrl]);
  if(installation.rowCount!==1)throw Error("Restored installation metadata is missing");
  return {retainedUnsubscribes:retained.rowCount??0,activationAllowed:false as const};
}
