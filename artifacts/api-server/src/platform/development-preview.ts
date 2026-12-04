import { Router, type Request, type Response, type NextFunction } from "express";
import {readPreview} from "./preview-read";
import {previewDocument} from "./preview-samples";
import { fromNodeHeaders } from "better-auth/node";
import { timingSafeEqual, createHash } from "node:crypto";
import { auth, actor } from "./auth";
import { query, assert, throttle, transaction } from "./database";
import { EnrollDevelopmentPreviewBody } from "@workspace/api-zod";
import { externalDeliveryEnabled, externalPaymentsEnabled } from "./external-effects";
import { developmentPreviewEnabled, previewGrantActive, previewNativeOperationAllowed, type PreviewGrant } from "./development-preview-policy";

const subjectId = () => process.env.PREVIEW_SUBJECT_ID || "development-preview";
export async function verifyPreviewTarget() {
  assert(developmentPreviewEnabled(), 404, "Development preview is unavailable.");
  assert(!externalDeliveryEnabled() && !externalPaymentsEnabled(), 503, "External effects must be disabled.");
  const expected = process.env.PREVIEW_DATABASE_FINGERPRINT;
  assert(expected && /^[a-f0-9]{32}$/.test(expected), 503, "PREVIEW_DATABASE_FINGERPRINT is required.");
  const [db] = await query("SELECT md5(current_database()||':'||coalesce(current_setting('neon.branch_id',true),'')) AS fingerprint");
  assert(db.fingerprint === expected, 503, "Preview database target mismatch.");
}
async function sessionGrant(req: Request) {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!session) return null;
  const [grant] = await query("SELECT * FROM development_preview_grants WHERE user_id=$1", [session.user.id]);
  return grant ? { grant: grant as PreviewGrant, session } : null;
}
/** Applies before native auth and every normal API, including webhook/media/action routes. */
export async function developmentPreviewGuard(req: Request, res: Response, next: NextFunction) {
  try {
    if (!developmentPreviewEnabled() || !req.path.toLowerCase().startsWith("/api/")) { next(); return; }
    const context = await sessionGrant(req);
    if (!context) { next(); return; }
    await verifyPreviewTarget();
    const path = decodeURIComponent(req.path).replace(/\/+/g, "/").replace(/\/+$/, "").toLowerCase();
    if (!previewGrantActive(context.grant)) {
      assert(req.method === "POST" && path === "/api/auth/sign-out" ||
        req.method === "GET" && ["/api/auth/get-session", "/api/preview/status"].includes(path),
      403, "Preview access has expired or been revoked.");
      next(); return;
    }
    if (previewNativeOperationAllowed(path, req.method, !!context.session.user.twoFactorEnabled)) { next(); return; }
    const safeRead = req.method === "GET" && (
      ["/api/session", "/api/site", "/api/brand", "/api/preview/status", "/api/preview/snapshot", "/api/preview/read", "/api/preview/demo-file.pdf"].includes(path));
    assert(safeRead, 403, "This preview account cannot perform that operation. Read-only access only.");
    next();
  } catch (error) { next(error); }
}
export const developmentPreviewRouter = Router();
developmentPreviewRouter.use(async (_req, res, next) => {
  res.set({ "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow, noarchive" });
  try { await verifyPreviewTarget(); next(); } catch (error) { next(error); }
});
developmentPreviewRouter.get("/status", async (req, res) => {
  const context = await sessionGrant(req);
  const who = context ? await actor(req) : null;
  res.json({ authenticated: !!context, active: !!context && previewGrantActive(context.grant),
    mfaEnrolled: !!who?.twoFactorEnabled, mfaVerified: !!who?.mfaVerified,
    expiresAt: context?.grant.expires_at || null,
    platformAccessVerified: process.env.PREVIEW_PLATFORM_ACCESS_VERIFIED === "true",
    enrollmentConfigured: process.env.PREVIEW_PLATFORM_ACCESS_VERIFIED === "true" &&
      !!process.env.PREVIEW_ENROLLMENT_SECRET && process.env.PREVIEW_ENROLLMENT_SECRET.length >= 32 });
});
// Explicitly entitled synthetic reads, never a proxy to an operational
// handler, file key, privileged actor or write authorization.
developmentPreviewRouter.all(["/read","/demo-file.pdf"],async(req,res)=>{
  const context=await sessionGrant(req);
  assert(req.method==="GET"&&context&&previewGrantActive(context.grant),403,"An active read-only preview entitlement is required.");
  const who=await actor(req);
  assert(who?.status==="active"&&who.twoFactorEnabled&&who.mfaVerified,403,"Verify your authenticator for this session.");
  if(req.path==="/read"){res.json(await readPreview(req.query));return;}
  res.set({"Content-Disposition":'attachment; filename="fictional-meeting-notes.pdf"',"Content-Security-Policy":"default-src 'none'; sandbox","X-Content-Type-Options":"nosniff"});
  res.type("application/pdf").send(previewDocument());
});
developmentPreviewRouter.post("/enroll", async (req, res) => {
  await throttle(`preview-enroll:${req.ip}`, 5, 3600);
  assert(process.env.PREVIEW_PLATFORM_ACCESS_VERIFIED === "true", 503,
    "The operator must verify private platform access before enabling enrollment.");
  const input = EnrollDevelopmentPreviewBody.strict().parse(req.body);
  const expected = process.env.PREVIEW_ENROLLMENT_SECRET;
  assert(expected && expected.length >= 32, 503, "PREVIEW_ENROLLMENT_SECRET must be configured privately for development.");
  const hash = (s: string) => createHash("sha256").update(s).digest();
  assert(timingSafeEqual(hash(input.secret), hash(expected)), 403, "Enrollment was not authorized.");
  await transaction(async client => {
    const [grant] = await query("SELECT * FROM development_preview_grants WHERE id=$1 FOR UPDATE", [subjectId()], client);
    assert(grant && previewGrantActive(grant) && !grant.user_id, 403, "Enrollment is unavailable.");
    // Native registration performs the real password hashing; no default password or role grant.
    const result = await auth.api.signUpEmail({ body: { email: input.email, password: input.password, name: grant.subject },
      headers: fromNodeHeaders(req.headers) });
    assert(result.user?.id, 400, "Account registration could not be completed.");
    await query("INSERT INTO membership(user_id) VALUES($1) ON CONFLICT DO NOTHING", [result.user.id], client);
    await query("UPDATE development_preview_grants SET user_id=$2,enrolled_at=now() WHERE id=$1", [grant.id, result.user.id], client);
  });
  res.status(201).json({ message: "Account created. Sign in, enroll your authenticator, and verify this session." });
});
developmentPreviewRouter.get("/snapshot", async (req, res) => {
  const context = await sessionGrant(req);
  assert(context && previewGrantActive(context.grant), 403, "An active preview entitlement is required.");
  const who = await actor(req);
  assert(who?.status === "active" && who.twoFactorEnabled && who.mfaVerified, 403, "Verify your authenticator for this session.");
  const content = await query(`SELECT id,kind,title,body,status,updated_at,
    jsonb_strip_nulls(jsonb_build_object('excerpt',data->'excerpt','byline',data->'byline','contentType',data->'contentType','sourceLinks',data->'sourceLinks',
    'tags',data->'tags','startsAt',data->'startsAt','endsAt',data->'endsAt','timezone',data->'timezone','dateOnly',data->'dateOnly',
    'venue',CASE WHEN data->>'venueVisibility'='participants' THEN '"Private location withheld"'::jsonb ELSE data->'venue' END)) AS data
    FROM content WHERE kind IN('article','event','topic','initiative','issue') ORDER BY updated_at DESC,id LIMIT 100`);
  const pages = await query("SELECT slug,title,body,status,version FROM prelaunch_pages ORDER BY slug");
  const research = await query("SELECT id,data,status,version FROM prelaunch_research ORDER BY id");
  const directory = await query("SELECT id,data,status FROM civic_directory ORDER BY id LIMIT 100");
  const [installation] = await query("SELECT owner_activated,data->'launch' AS launch FROM installation WHERE id=1");
  const now=new Date().toISOString();
  const example=(id:string,kind:string,title:string,status:string,body:string)=>({id,kind,title,status,body,authorId:"synthetic-preview-author",authorName:"Synthetic member",version:1,data:{contentType:"member"},createdAt:now,updatedAt:now,demonstration:true});
  const creatorItems=[
    {...example("synthetic-preview-draft","article","Synthetic: a neighborhood meeting explainer","draft","A fictional draft for inspecting the actual contribution fields. No real application or member records."),metrics:null},
    {...example("synthetic-preview-published","article","Synthetic: public meeting source notes","published","Fictional published material. These example counts are not real audience measurements."),metrics:{replies:3,reactions:2,activeVotes:4}},
    {...example("synthetic-preview-topic","topic","Synthetic: discussing the meeting agenda","published","A fictional internal discussion."),metrics:{replies:1,reactions:0,activeVotes:1}},
    {...example("synthetic-preview-comment","comment","Synthetic comment","published","A fictional response with a source."),parent:"synthetic-preview-topic",parentTitle:"Synthetic: discussing the meeting agenda",metrics:{replies:0,reactions:0,activeVotes:0}}
  ];
  const files={items:[{id:"synthetic-preview-pdf",filename:"synthetic-meeting-notes.pdf",description:"Fictional meeting notes — read-only example, not a downloadable real file.",contentType:"application/pdf",size:2048,status:"ready",createdAt:now,url:"",owned:true,canDelete:false,deletionReason:"Synthetic preview; file mutation and download are unavailable.",uses:[{id:"synthetic-preview-draft",kind:"article",title:"Synthetic: a neighborhood meeting explainer",status:"draft",current:true}]},
    {id:"synthetic-preview-image",filename:"synthetic-location.png",description:"Fictional image example.",contentType:"image/png",size:1024,status:"ready",createdAt:now,url:"",owned:true,canDelete:false,uses:[]}],
    total:2,page:1,pages:1,supportedTypes:["image/png","image/jpeg","image/webp","application/pdf"],maxBytes:5242880,privacy:"Synthetic examples only. No real evidence, roster, source file or upload authorization is included."};
  res.json({ expiresAt: context.grant.expires_at, content, pages, research, directory,
    creator:{items:creatorItems,total:creatorItems.length,page:1,pages:1,observedAt:now,coverage:"Clearly labeled synthetic examples only; not real audience metrics.",measurementWindow:"Synthetic current-state examples",views:null,uniqueReaders:null,shareActivations:null,downloads:null,trackedSince:null},
    files,profileHistory:{items:creatorItems.filter(x=>x.status==="published"),total:3,posts:2,comments:1,page:1,pages:1,historyVisible:true},
    staffContent:content,calendarEvents:content.filter(x=>x.kind==="event"),
    members: [{ name: "Synthetic member A", approval: "pending", roles: ["member"] },
      { name: "Synthetic member B", approval: "approved", roles: ["member"] }],
    eligibilityExamples: [
      {view:"Applicant",applicant:"Synthetic applicant A",status:"draft",participation:"not yet reviewed",residency:"not yet reviewed",evidence:"Never included in this preview",readOnly:true},
      {view:"Reviewer",applicant:"Synthetic applicant B",status:"submitted",participation:"pending human review",residency:"pending human review",evidence:"Never included in this preview",readOnly:true},
      {view:"Approved outcome",applicant:"Synthetic applicant C",status:"accepted; community remains closed",participation:"accepted",residency:"accepted",evidence:"Source evidence deleted after decision",readOnly:true}
    ],
    administration: { readOnly: true, ownerActivated: installation?.owner_activated || false,
      community:{
        reports:[{id:"synthetic-report",kind:"report",title:"Synthetic report awaiting review",body:"Fictional concern about an unsupported claim.",status:"open",data:{reason:"Please review the cited source.",targetId:"synthetic-preview-topic"}}],
        appeals:[{id:"synthetic-appeal",kind:"appeal",title:"Synthetic moderation appeal",body:"A fictional request to reconsider a moderation decision.",status:"open",data:{reason:"New context supplied for private review."}}],
        topics:[creatorItems[2]],comments:[creatorItems[3]]},
      people:{items:[{id:"synthetic-preview-member",name:"Synthetic member A",status:"active",roles:["member"],approval:"pending",emailVerified:true},
        {id:"synthetic-preview-member-b",name:"Synthetic member B",status:"suspended",roles:["member"],approval:"approved",emailVerified:true}]},
      civic:{contributions:[{id:"synthetic-civic-review",memberName:"Synthetic member A",category:"public-comment",description:"Fictional activity awaiting private human review.",completionState:"pending-review",reason:"No real participation or evidence is asserted."}]},
      audit:{items:[{id:"synthetic-audit",action:"content revision saved",target:"Synthetic article",at:now}],jobs:[{id:"synthetic-job",type:"reminder",status:"delivery disabled"}]},
      settings:{name:"Private development",communityState:"closed",externalDelivery:false,payments:false,eligibilityPolicy:{years:[2099],municipality:"Fictional borough",review:"Voluntary applicant evidence and private human review; ordinary source intake unavailable"}},
      communityState: installation?.launch?.state || "closed", environment: "isolated development",
      outboundDelivery: false, payments: false, memberRecords: "synthetic only",
      prohibited: ["editing", "publication", "deletion", "moderation", "roles", "security changes", "payments", "external sending"] } });
});
