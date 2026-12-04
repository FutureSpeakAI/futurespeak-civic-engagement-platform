import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {z} from "zod";
import {privateDirectory,root} from "./config";
import {transaction,query} from "./database";

export const installationContentSchema=z.object({
  pages:z.array(z.object({slug:z.string().regex(/^[a-z][a-z0-9-]+$/),title:z.string().max(200),body:z.string().min(100).max(50000),status:z.enum(["draft","published"])})).max(100),
  directory:z.array(z.object({id:z.string().regex(/^[a-z0-9-]+$/),office:z.string(),jurisdiction:z.string(),occupant:z.string(),officialUrl:z.string().url()}).passthrough()).max(1000),
  privateResearch:z.object({
    version:z.number().int().positive(),
    status:z.literal("private_review_draft"),
    checkedAt:z.string().date(),
    handoff:z.string().max(300),
    sourcePackets:z.array(z.string().max(300)).max(20),
    electionRows:z.array(z.object({
      year:z.number().int(),seats:z.number().int().nullable(),certainty:z.string().max(80),
      candidateFilings:z.string().max(80).optional(),deadlineConflict:z.array(z.string()).optional(),
      unresolved:z.array(z.string().max(200)).optional(),status:z.string().max(80),
      bodies:z.number().int().positive().optional(),inferredCycles:z.boolean().optional()
    }).strict()).max(10),
    privacy:z.object({
      officialParticipation:z.string().max(80),outboundMessagesSent:z.boolean(),
      personalAddressesCollected:z.boolean(),questionsAndAttachments:z.string().max(120),
      publicEventFeedImports:z.number().int().nonnegative().optional()
    }).strict(),
    townhallCorrection:z.object({
      version:z.string().max(40),checkedAt:z.string().date(),rule:z.string().max(500),status:z.string().max(80)
    }).strict().optional(),
    calendarResearch:z.object({
      researchCheckedAt:z.string().date(),timezone:z.string().max(80),governmentSourcesIntegrated:z.boolean(),
      clubSourcesIntegrated:z.boolean(),liveFeedImports:z.number().int().nonnegative(),futureOccurrencesInvented:z.number().int().nonnegative(),
      organizerContacted:z.boolean(),externalSubscriptionsCreated:z.boolean(),rsvpsCreated:z.boolean(),
      homeLocationsOrRostersImported:z.boolean(),coverageCertifiedComplete:z.boolean()
    }).strict().optional(),
    participation:z.object({
      politicalCapitalLabel:z.string().max(40),upvoteAward:z.number().int(),upvoteRequiresModeratorPreapproval:z.boolean(),
      civicWeeklyCap:z.number().int(),civicWeeklyCapTimezone:z.string().max(80),civicWeeklyCapAppliesToUpvotes:z.boolean(),
      defaultVisibility:z.literal("private"),publicTotalAndBadgesSeparateConsent:z.boolean(),freeMode:z.boolean(),outboundActionsEnabled:z.boolean()
    }).strict().optional()
  }).strict().optional()
}).strict();
export async function importPinnedInstallationContent(){
  // Development-only review uses the already-private workspace content pack.
  // Published runtimes always require and use the pinned installation asset.
  const localReview=process.env.NODE_ENV==="development";
  if(!process.env.INSTALLATION_ASSET_REVISION&&!localReview)return;
  const path=localReview?resolve(root,".local/operator-inputs/installation-content.json"):resolve(privateDirectory,"content.json");
  const data=installationContentSchema.parse(JSON.parse(await readFile(path,"utf8")));
  // Publisher-owned configuration only, never member/session/finance records.
  // Insert missing drafts; subsequent starts cannot overwrite an operator's edits.
  await transaction(async c=>{
    for(const p of data.pages)await query(`INSERT INTO prelaunch_pages(slug,title,body,status) VALUES($1,$2,$3,$4)
      ON CONFLICT(slug) DO UPDATE SET title=EXCLUDED.title,body=EXCLUDED.body,status='draft',
        version=prelaunch_pages.version+1,updated_at=now()
      WHERE prelaunch_pages.status='published' AND prelaunch_pages.version=1`,[p.slug,p.title,p.body,p.status],c);
    for(const r of data.directory)await query("INSERT INTO civic_directory(id,data,status) VALUES($1,$2,'provisional') ON CONFLICT DO NOTHING",[r.id,JSON.stringify({...r,status:"provisional",lastVerifiedAt:null})],c);
    if(data.privateResearch){
      await query(`INSERT INTO prelaunch_research(id,data,status,version) VALUES('reviewed-handoffs', $1::jsonb, 'private_review_draft', $2)
        ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data,status='private_review_draft',version=EXCLUDED.version,updated_at=now()
        WHERE prelaunch_research.version<EXCLUDED.version`,[JSON.stringify(data.privateResearch),data.privateResearch.version],c);
    }
  });
}
