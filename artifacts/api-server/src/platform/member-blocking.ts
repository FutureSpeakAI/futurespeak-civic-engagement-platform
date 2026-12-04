import type {PoolClient} from "pg";
import {assert,query} from "./database";

// Both a block change and a new reply use the same account-ID pair lock.
// Display names are public, non-unique labels and are never authorization keys.
export async function lockBlockPair(a:string,b:string,client:PoolClient){
  await query("SELECT /* member-block */ pg_advisory_xact_lock(hashtextextended($1,0))",["member-block:"+[a,b].sort().join(":")],client);
}
export async function assertReplyNotBlocked(author:string,recipients:string[],client:PoolClient){
  for(const recipient of [...new Set(recipients.filter(id=>id&&id!==author))].sort()){
    await lockBlockPair(author,recipient,client);
    const blocked=await query("SELECT 1 FROM interactions WHERE user_id=$1 AND record_id=$2 AND type='block'",[recipient,author],client);
    assert(!blocked.length,403,"This member does not accept replies from this account. Your draft has been preserved.");
  }
}
