import {query} from "./database";

/** Nonpersonal source/publication material only. Never joins accounts, evidence,
 * private participation, confidential attachments or unpublished policy history.
 * Preview callers must already have passed the grant/session/target checks.
 */
export async function civicMaintenanceRead(){
 const [sources,events,directory,policies,[installation]]=await Promise.all([
  query("SELECT id,label,url,status,error,checked_at AS \"checkedAt\",version,review FROM civic_sources ORDER BY label,id"),
  query("SELECT id,canonical_key AS \"canonicalKey\",data,version FROM civic_occurrences ORDER BY coalesce(data->>'startsAt',data->>'dateOnly'),id"),
  query("SELECT id,data,status,version FROM civic_directory ORDER BY data->>'jurisdiction',data->>'office',id"),
  query("SELECT slug,title,body,status,version FROM prelaunch_pages ORDER BY slug"),
  query("SELECT data->'privateOwnerReview' AS review FROM installation WHERE id=1")
 ]);
 return {sources:sources.map(s=>({...s,history:s.review?.history||[]})),
  events:events.map(e=>({...e,sourceId:e.data.sourceId})),directory,policies,
  ownerReview:installation?.review||{items:[],reviewedAt:null}};
}
