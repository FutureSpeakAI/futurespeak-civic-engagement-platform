/**
 * Opt-in, non-destructive PostgreSQL 16 integration fixture.
 *
 * Creates its own new cluster; never accepts a database URL, socket, data path,
 * credentials, or PostgreSQL binary from the caller. Normal migrations run twice.
 * No reset or migration fault-injection tools, external providers or installed
 * app data are exercised. Normal migrations may replace schema constraints.
 * Only this verified owned cluster may be stopped. Its
 * private temporary directory is retained for diagnosis, never recursively
 * removed. Seeded Actors are NOT native-session/MFA or browser E2E evidence.
 *
 * Run on an isolated Linux CI runner after installing PostgreSQL 16, inside
 * a new network namespace with the runner's unprivileged UID/GID. See ci.yml.
 */
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {createHash,randomBytes,randomUUID} from "node:crypto";
import {mkdtemp,mkdir,chmod,lstat,realpath,readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import type {Actor} from "../src/platform/auth";
import type {EvidenceContext} from "../src/platform/restricted-evidence/contracts";

const execute=promisify(execFile);
const binaries="/usr/lib/postgresql/16/bin";
const port=55432;
const databaseName="eligibility";
const databaseUser="fs_evidence_fixture";
const expectedFingerprint=createHash("md5").update(`${databaseName}:`).digest("hex");
const apiDirectory=fileURLToPath(new URL("..",import.meta.url));
const networkGuard=fileURLToPath(new URL("./fixtures/evidence-database-network.mjs",import.meta.url));
const fixtureId=randomUUID(),createdAt=Date.now();
const checks:Array<{name:string;status:"PASS"}> = [];
let ownedRoot:string|undefined,clusterStarted=false,applicationPool:{end():Promise<void>}|undefined;
let sourceRevision="unavailable";
let phase="prerequisites";
class FixtureBlocked extends Error{}

// Deliberately discard inherited URLs, provider tokens, secrets and NODE_OPTIONS
// before any application module or PostgreSQL client is imported.
for(const name of Object.keys(process.env))delete process.env[name];
Object.assign(process.env,{PATH:"/usr/local/bin:/usr/bin:/bin",LANG:"C.UTF-8",TZ:"UTC",NODE_ENV:"test",
  PRIVATE_STAGING:"true",ALLOW_EXTERNAL_DELIVERY:"false",ALLOW_PAYMENTS:"false"});
process.umask(0o077);

const location=(name:string)=>{
  assert(ownedRoot,"No owned fixture directory exists.");
  return join(ownedRoot,name);
};
async function privateDirectory(path:string){
  const info=await lstat(path);
  assert(info.isDirectory()&&!info.isSymbolicLink()&&info.uid===process.getuid!()&&(info.mode&0o777)===0o700,"Fixture directory ownership or permissions changed.");
  assert.equal(await realpath(path),path,"Fixture directories must be canonical and contain no symlinks.");
}
async function verifyOwnedRoot(){
  assert(ownedRoot&&/^\/tmp\/fs-elig-[A-Za-z0-9_-]+$/.test(ownedRoot),"Invalid owned fixture root.");
  await privateDirectory(ownedRoot);
  const marker=JSON.parse(await readFile(location("fixture-identity.json"),"utf8"));
  assert.equal(marker.id,fixtureId);assert.equal(marker.pid,process.pid);assert.equal(marker.uid,process.getuid!());
  await privateDirectory(location("socket"));
}
async function tool(name:string,args:string[],timeout=30000){
  return execute(join(binaries,name),args,{cwd:apiDirectory,env:{...process.env},timeout,maxBuffer:2*1024*1024});
}
async function prerequisites(){
  if(process.platform!=="linux"||typeof process.getuid!=="function"||process.getuid()===0)
    throw new FixtureBlocked("This fixture requires an unprivileged Linux runner; no service was started.");
  for(const name of ["initdb","pg_ctl","postgres"]){
    const path=join(binaries,name);
    let info;try{info=await lstat(path);}catch{throw new FixtureBlocked("PostgreSQL 16 binaries are unavailable at the supported Ubuntu package path; no service was started.");}
    if(!info.isFile()||info.isSymbolicLink()||info.uid!==0||(info.mode&0o022)!==0||await realpath(path)!==path)
      throw new FixtureBlocked("PostgreSQL binary identity or permissions could not be established; no service was started.");
  }
  const version=(await tool("postgres",["--version"])).stdout.trim();
  if(!/^postgres \(PostgreSQL\) 16\./.test(version))throw new FixtureBlocked("The supported isolated fixture requires PostgreSQL 16; no service was started.");
  const interfaces=(await readFile("/proc/net/dev","utf8")).split("\n").filter(line=>line.includes(":")).map(line=>line.split(":")[0].trim());
  if(interfaces.length!==1||interfaces[0]!=="lo")
    throw new FixtureBlocked("This fixture requires a fresh network namespace containing only loopback; no service was started.");
  const revision=await execute("/usr/bin/git",["rev-parse","HEAD"],{cwd:apiDirectory,env:{...process.env},timeout:5000});
  assert.match(revision.stdout.trim(),/^[a-f0-9]{40}$/);sourceRevision=revision.stdout.trim();
  checks.push({name:"trusted PostgreSQL 16 binaries, loopback-only network namespace and fresh-source revision",status:"PASS"});
}
async function verifyOwnedProcess(){
  await verifyOwnedRoot();await privateDirectory(location("data"));
  const lines=(await readFile(location("data/postmaster.pid"),"utf8")).trimEnd().split("\n");
  const pid=Number(lines[0]),started=Number(lines[2]);
  assert(Number.isSafeInteger(pid)&&pid>1&&pid!==process.pid,"Invalid fixture postmaster PID.");
  assert.equal(lines[1],location("data"));assert.equal(Number(lines[3]),port);assert.equal(lines[4],location("socket"));
  assert(started>=Math.floor(createdAt/1000)-1&&started<=Math.floor(Date.now()/1000)+1,"Fixture process predates its owned directory.");
  assert.equal(await realpath(`/proc/${pid}/exe`),join(binaries,"postgres"));
  const status=await readFile(`/proc/${pid}/status`,"utf8"),uids=status.match(/^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/m);
  assert(uids&&uids.slice(1).every(uid=>Number(uid)===process.getuid!()),"Fixture process UID does not match its owner.");
  const argv=(await readFile(`/proc/${pid}/cmdline`)).toString("utf8").split("\0");
  assert(argv.includes("-D")&&argv[argv.indexOf("-D")+1]===location("data"),"Postmaster command line does not identify this new cluster.");
  const socket=await lstat(location(`socket/.s.PGSQL.${port}`));
  assert(socket.isSocket()&&socket.uid===process.getuid!()&&(socket.mode&0o777)===0o700,"Fixture socket ownership or permissions are invalid.");
}
async function connect(database:string){
  const {default:pg}=await import("pg");
  const client=new pg.Client({host:location("socket"),port,user:databaseUser,database,
    connectionTimeoutMillis:5000,statement_timeout:10000,application_name:"isolated-evidence-fixture"});
  await client.connect();return client;
}
async function verifyDatabase(database=databaseName){
  await verifyOwnedProcess();
  const client=await connect(database);
  try{
    const row=(await client.query(`SELECT current_database() AS database,current_user AS user,
      inet_server_addr() IS NULL AS local_socket,current_setting('data_directory') AS data_directory,
      current_setting('listen_addresses') AS listen_addresses,current_setting('unix_socket_directories') AS sockets,
      md5(current_database()||':'||coalesce(current_setting('neon.branch_id',true),'')) AS fingerprint`)).rows[0];
    assert.equal(row.database,database);assert.equal(row.user,databaseUser);assert.equal(row.local_socket,true);
    assert.equal(row.data_directory,location("data"));assert.equal(row.listen_addresses,"");assert.equal(row.sockets,location("socket"));
    assert.equal(row.fingerprint,createHash("md5").update(`${database}:`).digest("hex"));
    if(database===databaseName)assert.equal(row.fingerprint,expectedFingerprint);
  }finally{await client.end();}
}
async function startCluster(){
  ownedRoot=await mkdtemp("/tmp/fs-elig-");await chmod(ownedRoot,0o700);
  await writeFile(location("fixture-identity.json"),JSON.stringify({id:fixtureId,pid:process.pid,uid:process.getuid!()}),{mode:0o600,flag:"wx"});
  for(const name of ["socket","private","keys","evidence","media"])await mkdir(location(name),{mode:0o700});
  await verifyOwnedRoot();
  let absent=false;try{await lstat(location("data"));}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")absent=true;else throw error;}
  assert(absent,"initdb refuses an existing data directory.");
  await tool("initdb",["-D",location("data"),"-U",databaseUser,"-A","trust","--encoding=UTF8","--no-locale"]);
  await privateDirectory(location("data"));
  // The only interpolation is our validated mkdtemp-generated ASCII path.
  const options=`-c listen_addresses='' -c unix_socket_directories='${location("socket")}' -c unix_socket_permissions=0700 -p ${port}`;
  try{await tool("pg_ctl",["-D",location("data"),"-l",location("postgres.log"),"-o",options,"-w","-t","20","start"]);}
  finally{
    try{await lstat(location("data/postmaster.pid"));clusterStarted=true;}catch{}
  }
  process.env.EVIDENCE_TEST_SOCKET_PATH=location(`socket/.s.PGSQL.${port}`);
  await import(networkGuard);
  await verifyDatabase("postgres");
  const admin=await connect("postgres");
  try{await admin.query("CREATE DATABASE eligibility");}finally{await admin.end();}
  const target=new URL(`postgresql://${databaseUser}@localhost:${port}/${databaseName}`);
  target.searchParams.set("host",location("socket"));
  Object.assign(process.env,{DATABASE_URL:target.href,EXPECTED_DATABASE_FINGERPRINT:expectedFingerprint,
    REQUIRE_DEPLOYMENT_DATABASE:"true",ELIGIBILITY_SYNTHETIC_FIXTURE:"disposable-unix",BETTER_AUTH_SECRET:randomBytes(48).toString("hex"),
    APP_URL:"http://127.0.0.1:3099",PRIVATE_CONFIG_DIR:location("private"),MEDIA_DIR:location("media"),
    EVIDENCE_STORAGE_BACKEND:"local",EVIDENCE_LOCAL_DIR:location("evidence"),EVIDENCE_KEYRING_FILE:location("keys/evidence.json")});
  await writeFile(process.env.EVIDENCE_KEYRING_FILE!,JSON.stringify({version:1,activeKeyId:"synthetic-key",keys:{"synthetic-key":randomBytes(32).toString("base64")},revokedKeyIds:[]}),{mode:0o600,flag:"wx"});
  await verifyDatabase();
  const empty=await connect(databaseName);
  try{assert.equal(Number((await empty.query("SELECT count(*) AS count FROM pg_tables WHERE schemaname='public'")).rows[0].count),0,"The newly created fixture database is not empty.");}
  finally{await empty.end();}
  checks.push({name:"new owned private cluster, process/socket identity, TCP disabled and database fingerprint",status:"PASS"});
}
async function migrateTwice(){
  for(let pass=1;pass<=2;pass++){
    await verifyDatabase();
    await execute(process.execPath,["--import",networkGuard,"--import","tsx","src/platform/migrate.ts"],{
      cwd:apiDirectory,env:{...process.env},timeout:45000,maxBuffer:2*1024*1024,
    });
    await verifyDatabase();
    checks.push({name:`normal authentication/application migrations pass ${pass}`,status:"PASS"});
  }
}

async function exercise(){
  await verifyDatabase();
  const db=await import("../src/platform/database");applicationPool=db.pool;
  const {eligibilityAction}=await import("../src/platform/eligibility");
  const {isolatedEligibilityFixture}=await import("../src/platform/eligibility-intake");
  const {eligibilityStore}=await import("../src/platform/eligibility-storage");
  const {evidenceContextFromRow}=await import("../src/platform/restricted-evidence/contracts");
  const {eligibilityAccepted}=await import("../src/platform/eligibility-policy");
  const {default:sharp}=await import("sharp");
  const image=await sharp({create:{width:16,height:16,channels:3,background:"blue"}}).withMetadata({exif:{IFD0:{Artist:"SYNTHETIC ONLY"}}}).png().toBuffer();
  assert.equal(await isolatedEligibilityFixture(),true,"The real fixture guard did not authorize this owned database.");
  const rules={years:[2099],participationRequired:true,residencyRequired:true,municipality:"Fictional borough",party:"Fictional association"};
  await db.query("INSERT INTO eligibility_policies(version,rules,reason) VALUES(1,$1,'Synthetic isolated integration policy; no real eligibility decisions.')",[JSON.stringify(rules)]);
  async function actor(label:string,roles=["member"]):Promise<Actor>{
    const id=randomUUID(),email=`${label}@example.invalid`;
    await db.query('INSERT INTO "user"(id,name,email,"emailVerified","createdAt","updatedAt","twoFactorEnabled") VALUES($1,$2,$3,true,now(),now(),$4)',[id,`Synthetic ${label}`,email,roles.includes("administrator")]);
    await db.query("INSERT INTO membership(user_id,roles) VALUES($1,$2)",[id,roles]);
    return {id,name:`Synthetic ${label}`,email,emailVerified:true,twoFactorEnabled:roles.includes("administrator"),mfaVerified:roles.includes("administrator"),roles,profile:{},preferences:{},createdAt:new Date(),status:"active",approval:"pending"};
  }
  const applicant=await actor("applicant"),other=await actor("other-applicant"),reviewer=await actor("reviewer",["member","administrator"]),preview=await actor("preview");
  const call=(who:Actor,action:string,id="",value:unknown={})=>eligibilityAction(who,`prelaunch-eligibility-${action}`,id,value) as Promise<any>;
  const startValue={policyVersion:1,electionYear:2099,electionType:"primary",party:rules.party,actualParticipation:true,consent:true,ownRecords:true,redacted:true,jurisdiction:"Fictional county"};
  const rejects=(work:()=>Promise<unknown>,status:number)=>assert.rejects(work,(error:any)=>error.status===status);
  delete process.env.ELIGIBILITY_SYNTHETIC_FIXTURE;
  await rejects(()=>call(applicant,"start","",startValue),503);
  assert.equal(Number((await db.query("SELECT count(*) AS count FROM eligibility_applications"))[0].count),0);
  process.env.ELIGIBILITY_SYNTHETIC_FIXTURE="disposable-unix";
  assert.equal(await isolatedEligibilityFixture(),true);
  await rejects(()=>call({...applicant,emailVerified:false},"start","",startValue),403);
  await rejects(()=>call({...applicant,status:"banned"},"start","",startValue),403);
  await db.query("INSERT INTO development_preview_grants(id,subject,user_id,expires_at) VALUES($1,'synthetic-preview',$2,now()+interval '1 day')",[randomUUID(),preview.id]);
  await rejects(()=>call(preview,"start","",startValue),403);
  checks.push({name:"actual intake guard and verified-contact/restriction/preview prerequisites",status:"PASS"});

  const applicationId=(await call(applicant,"start","",startValue)).data.id;
  await rejects(()=>call(applicant,"start","",startValue),409);
  await rejects(()=>call(applicant,"submit",applicationId),409);
  await rejects(()=>call(other,"upload",applicationId,{category:"participation",contentType:"image/png",size:image.length}),404);
  checks.push({name:"actual application ownership, duplicate start and missing-evidence submission checks",status:"PASS"});
  const contexts:EvidenceContext[]=[];
  async function upload(who:Actor,appId:string,category:"participation"|"residency"){
    const intent=await call(who,"upload",appId,{category,contentType:"image/png",size:image.length});
    assert.equal(intent.data.uploadURL,`/api/eligibility/evidence/${intent.data.sourceId}/upload`);
    const [row]=await db.query(`SELECT s.*,a.user_id FROM eligibility_sources s JOIN eligibility_applications a ON a.id=s.application_id WHERE s.id=$1`,[intent.data.sourceId]);
    const context=evidenceContextFromRow(row);contexts.push(context);
    await eligibilityStore.upload(context,image);
    await call(who,"confirm",appId,{sourceId:context.sourceId});
    await call(who,"confirm",appId,{sourceId:context.sourceId});
    const bytes=await eligibilityStore.read(`eligibility/${context.sourceId}/sealed`,context);
    assert.equal((await sharp(bytes).metadata()).exif,undefined);
    const stored=await readFile(location(`evidence/eligibility/${context.sourceId}/sealed`));
    assert.equal(stored.includes(image),false);assert.equal(stored.includes(Buffer.from("SYNTHETIC ONLY")),false);
    const envelope=JSON.parse(stored.toString("utf8"));assert.equal(envelope.header.purpose,"membership-evidence");
    return context;
  }
  await upload(applicant,applicationId,"participation");await upload(applicant,applicationId,"residency");
  const otherApplication=(await call(other,"start","",startValue)).data.id;
  const otherIntent=await call(other,"upload",otherApplication,{category:"participation",contentType:"image/png",size:image.length});
  await rejects(()=>call(applicant,"confirm",applicationId,{sourceId:otherIntent.data.sourceId}),409);
  await call(applicant,"submit",applicationId);
  checks.push({name:"actual local encrypted upload, metadata stripping, idempotent seal, cross-case rejection and submission",status:"PASS"});
  const [submitted]=await db.query("SELECT * FROM eligibility_applications WHERE id=$1",[applicationId]);
  assert.equal(submitted.status,"submitted");
  const decision={revision:submitted.revision,participation:"accepted",residency:"accepted",participationReason:"accepted",residencyReason:"accepted"};
  await rejects(()=>call(other,"review",applicationId,decision),403);
  await rejects(()=>call({...reviewer,mfaVerified:false},"review",applicationId,decision),403);
  await rejects(()=>call({...applicant,roles:["administrator"],twoFactorEnabled:true,mfaVerified:true},"review",applicationId,decision),403);
  await rejects(()=>call(reviewer,"review",applicationId,{...decision,revision:submitted.revision+1}),409);
  await call(reviewer,"review",applicationId,decision);
  const [reviewed]=await db.query("SELECT * FROM eligibility_applications WHERE id=$1",[applicationId]);
  assert.equal(reviewed.status,"accepted");assert.equal(reviewed.reviewer,reviewer.id);assert(reviewed.reviewed_at);
  assert.equal(await eligibilityAccepted(applicant.id),true);
  assert.equal((await db.query("SELECT access_approval FROM membership WHERE user_id=$1",[applicant.id]))[0].access_approval,"pending");
  for(const context of contexts){
    await rejects(()=>eligibilityStore.read(`eligibility/${context.sourceId}/sealed`,context),410);
    const tombstone=JSON.parse(await readFile(location(`evidence/eligibility/${context.sourceId}/tombstone`),"utf8"));assert.equal(tombstone.deleted,true);
    await assert.rejects(()=>readFile(location(`evidence/eligibility/${context.sourceId}/sealed`)),(error:any)=>error.code==="ENOENT");
  }
  checks.push({name:"seeded-Actor role/MFA/self-review/revision rejection, actual review and deletion, separate membership approval",status:"PASS"});

  const staleApplication=(await call(applicant,"start","",startValue)).data.id;
  const staleContext=await upload(applicant,staleApplication,"participation");
  await db.query("INSERT INTO eligibility_policies(version,rules,reason) VALUES(2,$1,'Synthetic revised policy for stale-case rejection.')",[JSON.stringify(rules)]);
  await rejects(()=>call(applicant,"confirm",staleApplication,{sourceId:staleContext.sourceId}),409);
  await rejects(()=>call(applicant,"upload",staleApplication,{category:"residency",contentType:"image/png",size:image.length}),409);
  await rejects(()=>call(applicant,"submit",staleApplication),409);
  assert.equal(await eligibilityAccepted(applicant.id),false);
  await call(applicant,"withdraw",staleApplication);
  await rejects(()=>eligibilityStore.read(`eligibility/${staleContext.sourceId}/sealed`,staleContext),410);
  await call(other,"withdraw",otherApplication);
  const [withdrawn]=await db.query("SELECT status,jurisdiction FROM eligibility_applications WHERE id=$1",[staleApplication]);
  assert.equal(withdrawn.status,"withdrawn");assert.equal(withdrawn.jurisdiction,"");
  checks.push({name:"actual policy supersession, stale upload/seal/submit rejection, withdrawal and durable denial",status:"PASS"});
  const audits=await db.query("SELECT action FROM audit WHERE action LIKE 'eligibility-%'");
  for(const action of ["eligibility-consented","eligibility-evidence-sealed","eligibility-submit","eligibility-reviewed","eligibility-withdraw"])
    assert(audits.some(row=>row.action===action),`Expected audit ${action} was not recorded.`);
  const [installation]=await db.query("SELECT owner_activated,data FROM installation WHERE id=1");
  assert.equal(installation.owner_activated,false);assert.notEqual(installation.data.launch?.state,"open");
  assert.equal(Number((await db.query('SELECT count(*) AS count FROM "session"'))[0].count),0);
  assert.equal(Number((await db.query("SELECT count(*) AS count FROM jobs WHERE type IN('mail','social','newsletter-dispatch','notification-digest')"))[0].count),0);
  assert.equal(Number((await db.query("SELECT count(*) AS count FROM membership WHERE 'owner'=ANY(roles)"))[0].count),0);
  checks.push({name:"audit provenance, inactive owner, closed community, no native sessions and no external jobs",status:"PASS"});
  await verifyDatabase();
}

let outcome:"PASS"|"FAIL"|"BLOCKED"="FAIL",failure:Record<string,string>|undefined;
try{
  assert.equal(process.argv.length,2,"This fixture accepts no configurable target or command-line arguments.");
  await prerequisites();phase="new-cluster";await startCluster();
  phase="normal-migrations";await migrateTwice();phase="synthetic-lifecycle";await exercise();outcome="PASS";
}catch(error){
  outcome=error instanceof FixtureBlocked?"BLOCKED":"FAIL";
  failure={phase,name:error instanceof Error?error.name:"Error",message:error instanceof Error?error.message:"Fixture failed."};
}finally{
  await applicationPool?.end().catch(()=>{});
  if(clusterStarted){
    try{
      await verifyOwnedProcess();
      await tool("pg_ctl",["-D",location("data"),"-m","fast","-w","-t","20","stop"]);
      checks.push({name:"stopped only the verified newly created cluster",status:"PASS"});
    }catch(error){
      outcome="FAIL";failure={phase:"owned-cluster-shutdown",name:"OwnershipOrShutdownFailure",message:"The owned process could not be reverified or stopped. No unverified process was signaled; inspect the isolated runner."};
    }
  }
  const report={format:"synthetic-evidence-database-integration-v1",status:outcome,sourceRevision,node:process.version,
    scope:"New PostgreSQL 16 cluster, normal migrations and actual eligibility service/local encrypted storage with explicitly seeded synthetic Actors. Not native-auth/MFA/browser E2E, S3-provider, backup/restore or live-intake evidence.",
    checks,...(failure?{failure}:{}),privateTemporaryDataRetained:!!ownedRoot};
  if(ownedRoot)await writeFile(location("test-report.json"),JSON.stringify(report,null,2),{mode:0o600,flag:"wx"}).catch(()=>{});
  process.stdout.write(JSON.stringify(report,null,2)+"\n");
  process.exitCode=outcome==="PASS"?0:outcome==="BLOCKED"?2:1;
}
