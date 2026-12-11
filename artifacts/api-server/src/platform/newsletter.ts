import {z} from "zod";
import {query,assert,uid,transaction,throttle} from "./database";
import {hash,newToken,queueMail} from "./mail";
import {origin} from "./config";
import {externalDeliveryEnabled} from "./external-effects";
export async function newsletterAction(action:string,value:any,ip:string){
  if(action==="newsletter"){
    const email=z.string().email().max(254).parse(value.email).toLowerCase();assert(value.optIn===true,400,"Explicit opt-in is required.");
    // Uniform visitor responses: never disclose whether an address already
    // exists, and never imply a confirmation was sent when delivery is off.
    const confirmationAvailable=newsletterConfirmationAvailable();
    const message=confirmationAvailable?"We received your request. New subscriptions need confirmation before updates begin.":"We received your request, but email confirmation is unavailable. A new subscription will stay unconfirmed.";
    await throttle(`newsletter:${ip}`,5,3600);
    await transaction(async client=>{
      // Serialize repeated requests for the same address; do not invalidate a
      // confirmation link or enqueue duplicate mail when someone double-clicks.
      await query("SELECT pg_advisory_xact_lock(hashtext($1))",[`newsletter:${email}`],client);
      const [existing]=await query("SELECT * FROM newsletter WHERE email=$1 FOR UPDATE",[email],client);
      if(existing?.consent&&(!process.env.SMTP_URL||existing.confirmed||existing.confirmation_requested_at&&Date.now()-new Date(existing.confirmation_requested_at).getTime()<600000))return;
      if(confirmationAvailable)await throttle(`newsletter-address:${hash(email)}`,2,3600,client);
      const confirmation=newToken(),unsubscribe=newToken();const id=existing?.id||uid();
      if(existing?.token_hash)await query("INSERT INTO newsletter_unsubscribe_tokens(token_hash,subscriber_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[existing.token_hash,id],client);
      await query("INSERT INTO newsletter(id,email,consent,confirmed,token_hash,confirmation_requested_at) VALUES($1,$2,true,false,$3,$4) ON CONFLICT(email) DO UPDATE SET consent=true,confirmed=false,confirmed_at=NULL,unsubscribed_at=NULL,token_hash=excluded.token_hash,confirmation_requested_at=excluded.confirmation_requested_at",[id,email,confirmation.tokenHash,confirmationAvailable?new Date():null],client);
      await query("INSERT INTO newsletter_unsubscribe_tokens(token_hash,subscriber_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[unsubscribe.tokenHash,id],client);
      if(!existing?.consent)await query("INSERT INTO consent_history(id,subject_id,purpose,granted) VALUES($1,$2,'newsletter',true)",[uid(),id],client);
      if(confirmationAvailable)await queueMail(email,"Confirm newsletter signup",`Confirm your signup: ${origin}/newsletter/confirm?token=${confirmation.token}\nUnsubscribe: ${origin}/unsubscribe?token=${unsubscribe.token}`,"newsletter",`newsletter:${id}:${confirmation.tokenHash}`,client);
    });
    return {ok:true,message};
  }
  assert(typeof value.token==="string"&&value.token.length>20,400,"A valid subscription link is required.");
  return transaction(async client=>{
    if(action==="newsletter-confirm"){
      const [subscriber]=await query("SELECT * FROM newsletter WHERE token_hash=$1 AND consent=true AND (confirmed=true OR confirmation_requested_at>now()-interval '48 hours') FOR UPDATE",[hash(value.token)],client);
      assert(subscriber,404,"This confirmation link is invalid or unsubscribed.");
      if(!subscriber.confirmed){
        await query("UPDATE newsletter SET confirmed=true,confirmed_at=now() WHERE id=$1",[subscriber.id],client);
        await query("INSERT INTO consent_history(id,subject_id,purpose,granted) VALUES($1,$2,'newsletter-confirmed',true)",[uid(),subscriber.id],client);
      }
      return {ok:true,message:"You're subscribed to this community's email updates. You can unsubscribe whenever you want."};
    }
    assert(action==="unsubscribe",404,"Unknown newsletter operation.");
    const [subscriber]=await query("SELECT n.* FROM newsletter n WHERE n.token_hash=$1 OR EXISTS(SELECT 1 FROM newsletter_unsubscribe_tokens t WHERE t.subscriber_id=n.id AND t.token_hash=$1) FOR UPDATE",[hash(value.token)],client);
    assert(subscriber,404,"This subscription link is invalid.");
    if(subscriber.consent){
      await query("UPDATE newsletter SET consent=false,confirmed=false,unsubscribed_at=now() WHERE id=$1",[subscriber.id],client);
      await query("INSERT INTO consent_history(id,subject_id,purpose,granted) VALUES($1,$2,'newsletter',false)",[uid(),subscriber.id],client);
    }
    return {ok:true,message:"You're unsubscribed from this community's email updates. Unsubscribing does not change site-account access."};
  });
}
export const newsletterConfirmationAvailable=()=>!!process.env.SMTP_URL&&externalDeliveryEnabled();
