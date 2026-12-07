/**
 * Hosted CI fixture only: no arbitrary endpoint or existing-installation input.
 * Uses normal application registration/authentication APIs and synthetic data.
 * The test runner creates the process/DB namespace before invoking this file.
 */
import assert from "node:assert/strict";
import {randomBytes,randomUUID,createHmac,createHash} from "node:crypto";
import {networkInterfaces} from "node:os";
import {readFile,writeFile,lstat} from "node:fs/promises";
import {join} from "node:path";
import sharp from "sharp";
import {ownsListener} from "../../../../scripts/check-selfhost.mjs";
assert.equal(process.env.GITHUB_ACTIONS,"true");
assert.ok(process.getuid()!==0);
assert.ok(Object.values(networkInterfaces()).flat().every(a=>a?.internal));
assert.equal((await readFile("/proc/self/net/route","utf8")).trim().split("\n").length,1);
const dir=process.env.FIXTURE;
assert.ok(dir&&/\/fs-runtime-[A-Za-z0-9]+$/.test(dir));
const ds=await lstat(dir);assert.ok(ds.isDirectory()&&ds.uid===process.getuid()&&(ds.mode&0o777)===0o700);
const port=3000,origin="http://127.0.0.1:3000",pid=Number(process.env.FS_WEB_PID);
const file=join(dir,"synthetic-session.json");
const stage=process.argv[2];
assert.ok(["baseline","upgrade","restore"].includes(stage));
const hash=data=>createHash("sha256").update(data).digest("hex");
class Browser {
  jar=new Map();
  constructor(cookies=[]){this.jar=new Map(cookies);}
  async request(path,{method="GET",body,raw,type="application/json",status=200,label=path}={}){
    assert.ok(path.startsWith("/")&&!path.startsWith("//"));
    await ownsListener(pid,port);
    const headers={origin};
    if(this.jar.size)headers.cookie=[...this.jar].map(([k,v])=>k+"="+v).join("; ");
    if(body!==undefined||raw!==undefined)headers["content-type"]=type;
    const send=()=>fetch(origin+path,{method,headers,body:raw??(body===undefined?undefined:JSON.stringify(body)),redirect:"error",signal:AbortSignal.timeout(10000)});
    let response=await send();
    if(response.status===429&&!(Array.isArray(status)?status:[status]).includes(429)){
      const seconds=Number(response.headers.get("retry-after")||"60");
      assert.ok(Number.isFinite(seconds)&&seconds>=0&&seconds<=120,"unexpected fixture cooldown");
      await response.body?.cancel();
      console.log("Synthetic request rate limit observed; honoring cooldown.");
      await new Promise(r=>setTimeout(r,Math.max(seconds+1,12)*1000));
      await ownsListener(pid,port);
      response=await send();
    }
    for(const line of response.headers.getSetCookie()){
      const first=line.split(";")[0],at=first.indexOf("=");
      if(at<1)continue;
      const k=first.slice(0,at),v=first.slice(at+1);
      if(!v||/max-age=0(?:;|$)/i.test(line))this.jar.delete(k);else this.jar.set(k,v);
    }
    const expected=Array.isArray(status)?status:[status];
    assert.ok(expected.includes(response.status),label+" returned "+response.status+", expected "+expected.join("/"));
    const bytes=Buffer.from(await response.arrayBuffer());
    if(response.headers.get("content-type")?.includes("application/json"))return JSON.parse(bytes.toString());
    return bytes;
  }
  action(action,value={},id,status=200){return this.request("/api/action",{method:"POST",body:{action,value,...(id?{id}:{})},status,label:action});}
  session(){return this.request("/api/session");}
}
function newIdentity(name){return {name,email:randomUUID()+"@example.invalid",password:"Synthetic-"+randomBytes(24).toString("hex")};}
function totp(uri){
  const key=new URL(uri).searchParams.get("secret");assert.ok(key);
  const alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";let bits=0,acc=0,bytes=[];
  for(const c of key.toUpperCase().replace(/=+$/,"")){
    const v=alphabet.indexOf(c);assert.ok(v>=0);acc=(acc<<5)|v;bits+=5;
    if(bits>=8){bits-=8;bytes.push((acc>>bits)&255);}
  }
  const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const d=createHmac("sha1",Buffer.from(bytes)).update(counter).digest(),off=d[d.length-1]&15;
  return String((d.readUInt32BE(off)&0x7fffffff)%1000000).padStart(6,"0");
}
async function verifyMfa(browser,uri){
  if(Date.now()%30000>28000)await new Promise(r=>setTimeout(r,3000));
  await browser.request("/api/auth/two-factor/verify-totp",{method:"POST",body:{code:totp(uri)},label:"synthetic TOTP"});
  const s=await browser.session();assert.ok(s.authenticated&&s.twoFactorEnabled&&s.mfaVerified,"MFA session proof missing");
  return s;
}
async function register(browser,identity){
  await browser.request("/api/auth/sign-up/email",{method:"POST",body:identity,status:202,label:"registration"});
  await browser.request("/api/auth/sign-in/email",{method:"POST",body:{email:identity.email,password:identity.password},label:"sign-in"});
  const s=await browser.session();assert.ok(s.authenticated);assert.deepEqual(s.roles,["member"]);assert.ok(!s.mfaVerified);
  return s;
}
const guest=new Browser();
const site=await guest.request("/api/site");
assert.equal(site.prelaunch.closed,true);
assert.deepEqual(site.providers,[]);
assert.equal((await guest.session()).authenticated,false);
await guest.request("/api/records?kind=article",{status:403,label:"closed guest records"});
await guest.request("/api/auth/request-password-reset",{method:"POST",body:{email:"fictional@example.invalid"},status:503,label:"disabled external recovery"});
const policy=await guest.action("prelaunch-eligibility-policy");
assert.equal(policy.data.retention.intakeAvailable,stage!=="baseline");
if(stage!=="baseline")assert.equal(policy.data.retention.evidenceIntakeAvailable,false);
if(stage==="baseline"){
  assert.equal(site.setupRequired,true);
  const owner=newIdentity("Synthetic owner"),member=newIdentity("Synthetic member");
  const ob=new Browser(),mb=new Browser(),initial=await register(ob,owner);
  await ob.action("setup",{secret:process.env.OWNER_SETUP_SECRET},undefined,403);
  const enrolled=await ob.request("/api/auth/two-factor/enable",{method:"POST",body:{password:owner.password},label:"MFA enrollment"});
  assert.ok(enrolled.totpURI);
  const verified=await verifyMfa(ob,enrolled.totpURI);
  assert.deepEqual(verified.roles,["member"]);
  await ob.action("setup",{secret:process.env.OWNER_SETUP_SECRET});
  const actual=await ob.session();assert.ok(actual.roles.includes("owner")&&actual.mfaVerified);assert.equal(actual.id,initial.id);
  await ob.action("prelaunch-eligibility-start",{},undefined,503);
  const memberSession=await register(mb,member);assert.ok(!memberSession.roles.includes("owner"));
  await mb.request("/api/records?kind=article",{status:403,label:"closed ordinary member records"});
  await mb.action("setup",{secret:process.env.OWNER_SETUP_SECRET},undefined,403);
  const image=await sharp({create:{width:8,height:8,channels:3,background:"#234567"}}).png().toBuffer();
  const upload=await ob.action("upload-url",{name:"fixture.png",contentType:"image/png",size:image.length,alt:"Synthetic test image"});
  const u=new URL(upload.data.uploadURL);assert.equal(u.origin,origin);
  await ob.request(u.pathname,{method:"PUT",raw:image,type:"image/png",status:204,label:"private local media upload"});
  const confirmed=await ob.action("confirm-upload",{objectPath:upload.data.objectPath});
  const path=confirmed.url;assert.match(path,/^\/api\/media\/[a-f0-9-]{36}$/);
  const mediaDigest=hash(await ob.request(path));
  const article=await ob.request("/api/records/article",{method:"POST",body:{title:"Synthetic retained draft",body:"Fictional fixture for independent migration and restoration.",status:"draft",category:"News and Accountability",data:{image:path}},status:201,label:"owner draft"});
  assert.ok(article.id&&article.status==="draft");
  await guest.request(path,{status:[403,404],label:"private media denied to guest"});
  await mb.request(path,{status:[403,404],label:"private media denied to member"});
  await writeFile(file,JSON.stringify({owner,member,totpURI:enrolled.totpURI,ownerCookies:[...ob.jar],memberCookies:[...mb.jar],articleId:article.id,mediaPath:path,mediaDigest,ownerId:actual.id,memberId:memberSession.id}),{mode:0o600,flag:"wx"});
  console.log("BASELINE: closed defaults, registration/non-owner, native TOTP/current-session MFA, owner bootstrap, member denials, locked intake, private media and retained draft verified");
}else{
  assert.equal(site.setupRequired,false);
  const saved=JSON.parse(await readFile(file,"utf8"));
  const ob=new Browser(saved.ownerCookies),mb=new Browser(saved.memberCookies);
  if(stage==="restore"){
    assert.equal((await ob.session()).authenticated,false,"old owner session survived restoration");
    assert.equal((await mb.session()).authenticated,false,"old member session survived restoration");
    ob.jar.clear();mb.jar.clear();
    await ob.request("/api/auth/sign-in/email",{method:"POST",body:{email:saved.owner.email,password:saved.owner.password},label:"restored owner sign-in"});
    await verifyMfa(ob,saved.totpURI);
    await mb.request("/api/auth/sign-in/email",{method:"POST",body:{email:saved.member.email,password:saved.member.password},label:"restored member sign-in"});
  }
  const a=await ob.session(),m=await mb.session();
  assert.ok(a.authenticated&&a.roles.includes("owner")&&a.mfaVerified);assert.equal(a.id,saved.ownerId);
  assert.deepEqual(m.roles,["member"]);assert.equal(m.id,saved.memberId);
  assert.equal((await ob.request("/api/records/article/"+saved.articleId)).status,"draft");
  assert.equal(hash(await ob.request(saved.mediaPath)),saved.mediaDigest);
  await guest.request(saved.mediaPath,{status:[403,404],label:"retained private media denied"});
  await mb.request(saved.mediaPath,{status:[403,404],label:"retained member media denial"});
  await ob.action("prelaunch-eligibility-upload",{},undefined,503);
  if(stage==="upgrade"){
    const {verifyOrdinaryMembership}=await import("./ordinary-membership.mjs");
    await verifyOrdinaryMembership({dir,guest,ob,mb,saved,newBrowser:()=>new Browser()});
  }
  console.log(stage.toUpperCase()+": retained roles, draft, exact private-media hash, membership closure and evidence lock verified"+(stage==="restore"?"; old sessions revoked and fresh MFA verified":""));
}
