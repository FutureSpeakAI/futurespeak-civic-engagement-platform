import type {Request,Response,NextFunction} from "express";
import {actor,hasRole,projectToPublicReader,type Actor} from "./auth";
import {query,assert} from "./database";
import {privateConfig} from "./config";
import {newsletterConfirmationAvailable} from "./newsletter";
import type {PoolClient} from "pg";

export type LaunchState={state:"open"|"closed";version:number;notBefore:string;changedAt?:string;changedBy?:string};
export async function launchState(client?:PoolClient):Promise<LaunchState>{
  const [installation]=await query("SELECT data->'launch' AS launch FROM installation WHERE id=1",[],client);
  const stored=installation?.launch||{};
  return {state:stored.state==="open"?"open":"closed",version:Number(stored.version)||1,
    notBefore:stored.notBefore||privateConfig().openingNotBefore||"2027-01-01T00:00:00.000Z",changedAt:stored.changedAt,changedBy:stored.changedBy};
}
export function fullAdministrator(who:Actor|null){return hasRole(who,"owner","administrator")&&who!.twoFactorEnabled&&who!.mfaVerified;}
export function identityState(who:Actor|null,closed:boolean){
  if(!who)return "guest";
  if(hasRole(who,"owner","administrator"))return fullAdministrator(who)?"administrator":"administrator_mfa";
  if(!who.emailVerified)return "identity_unverified";
  if(who.status!=="active"||who.approval!=="approved"||!who.eligibilityAccepted)return "awaiting_approval";
  return closed?"approved_closed":"approved";
}
export async function launchContext(who:Actor|null){
  const launch=await launchState(),config=privateConfig();
  return {closed:launch.state!=="open",administratorAccess:fullAdministrator(who),identityState:identityState(who,launch.state!=="open"),
    openingYear:new Date(launch.notBefore).getUTCFullYear(),openingNotBefore:launch.notBefore,purpose:config.prelaunchPurpose||"Independent local reporting, useful discussion and practical civic participation.",
    independence:config.independence||"An independently operated publication and community. We do not speak on behalf of any party organization, candidate or campaign.",
    footerIndependence:config.footerIndependence||"Independent publication. Not an official party, candidate or campaign organization.",
    // Availability only; reveals nothing about any address or subscription.
    newsletterConfirmation:newsletterConfirmationAvailable()?"available":"unavailable"};
}
const publicPages=new Set(["/","/about","/independence","/editorial-standards","/guidelines","/privacy","/terms","/accessibility","/contact","/membership","/contribute","/support-policy",
  "/account","/account/login","/account/register","/account/recover","/account/reset","/account/two-factor","/account/security","/account/profile","/setup","/newsletter/confirm","/unsubscribe"]);
const safeApi=new Set(["/api/healthz","/api/site","/api/session","/api/brand","/api/source/license","/api/source/download","/api/newsletter/confirm"]);
const limitedActions=new Set(["prelaunch-info","prelaunch-preferences","prelaunch-newsletter-withdraw","prelaunch-intake","prelaunch-intake-status",
  "newsletter","newsletter-confirm","unsubscribe","setup","preferences","profile","delete-account"]);
export async function prelaunchGate(req:Request,res:Response,next:NextFunction){
  try{
    let path:string;try{path=decodeURIComponent(req.path).replace(/\/+/g,"/").replace(/\/+$/,"").toLowerCase()||"/";}catch{res.status(400).json({error:"Invalid path."});return;}
    // Never retain content-bearing responses in a browser/shared cache across closure.
    res.set("Cache-Control","private, no-store, max-age=0");res.vary("Cookie");
    if(path.startsWith("/assets/")){next();return;}
    const launch=await launchState(),closed=launch.state==="closed";
    if(closed)res.set("X-Robots-Tag","noindex, nofollow, noarchive");
    if(path==="/robots.txt"&&closed){res.type("text/plain").send("User-agent: *\nDisallow: /\n");return;}
    // Frame URLs serve only the existing SPA. Every frame data read still goes
    // through the active-grant/session-MFA/pinned-target preview guard; this is
    // not an exception for operational APIs or normal staff/member routes.
    if(path.startsWith("/api/auth/")||(path.startsWith("/api/eligibility/evidence/")||path.startsWith("/api/eligibility/evidence-upload/"))||path==="/account/eligibility"||path==="/admin/eligibility"||path==="/preview"||req.method==="GET"&&path.startsWith("/preview/frame/")||publicPages.has(path)||safeApi.has(path)){next();return;}
    const who=await actor(req);
    if(fullAdministrator(who)){next();return;}
    // A restriction must not remove the subject's private notice/appeal route.
    // The content service still enforces subject/author ownership on every row.
    if(who&&who.status!=="active"){
      const privateCaseRead=req.method==="GET"&&(
        path==="/api/records"&&["report","appeal"].includes(String(req.query.kind))||
        /^\/api\/records\/(?:report|appeal)\/[^/]+$/.test(path));
      if(privateCaseRead||req.method==="POST"&&path==="/api/records/appeal"){next();return;}
    }
    if(path==="/api/action"){
      const action=req.body?.action;
      if(action==="civic-reminder"&&req.body?.value?.enabled===false){next();return;}
      if(limitedActions.has(action)||typeof action==="string"&&action.startsWith("prelaunch-")){next();return;}
    }
    const limitedMember=!!who&&(who.status!=="active"||who.approval!=="approved"||!who.emailVerified||!who.eligibilityAccepted);
    if(!closed&&!limitedMember){next();return;}
    if(!closed&&limitedMember&&who?.status==="active"&&who.approval!=="denied"){
      const publicContentGet=req.method==="GET"&&(
        path==="/api/records"||path.startsWith("/api/records/")||
        ["/api/home","/api/feed","/api/search","/api/civic/calendar.ics","/api/profiles/history"].includes(path)||
        /^\/api\/issues\/[^/]+\/hub$/.test(path)||path.startsWith("/api/media/"));
      const publicDeskRead=req.method==="POST"&&path==="/api/action"&&
        ["townhall-desk","civic-desk"].includes(req.body?.action);
      const publicContentPage=req.method==="GET"&&
        ["/news","/community","/initiatives","/events","/issues","/people","/town-hall","/civic-desk","/participation-tools","/civic-calendar","/search"]
          .some(prefix=>path===prefix||path.startsWith(prefix+"/"));
      if(publicContentGet||publicDeskRead||publicContentPage){
        projectToPublicReader(req);
        next();return;
      }
    }
    if(path.startsWith("/api/")){
      res.status(403).json({error:closed?"The community is not open. Identity verification and access approval do not bypass closure.":"This account is awaiting identity verification or access approval.",code:"PRELAUNCH_RESTRICTED",identityState:identityState(who,closed)});return;
    }
    res.status(403).type("html").send('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Community access is closed</title><main><h1>Preparing to open</h1><p>Community access is not available for this session.</p><p><a href="/">Return to the landing page</a> · <a href="/account/login">Sign in</a></p></main></html>');
  }catch(error){next(error);}
}
export function assertApproved(who:Actor){assert(fullAdministrator(who)||who.status==="active"&&who.emailVerified&&who.approval==="approved"&&who.eligibilityAccepted,403,"Verified email, accepted eligibility evidence and administrator membership approval are required.");}
