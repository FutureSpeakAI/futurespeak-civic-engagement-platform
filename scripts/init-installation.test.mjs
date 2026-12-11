import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readFile,stat,symlink,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {resolve} from "node:path";
import {validateOrigin,makeEnvironment,writeFreshEnvironment} from "./init-installation.mjs";
const revision="sha256:"+"a".repeat(64);
const template=await readFile(new URL("../.env.example",import.meta.url),"utf8");
const parse=s=>Object.fromEntries(s.split("\n").filter(x=>/^[A-Z_][A-Z0-9_]*=/.test(x)).map(x=>[x.slice(0,x.indexOf("=")),x.slice(x.indexOf("=")+1)]));
test("origin is root HTTPS or explicit local HTTP",()=>{
  assert.equal(validateOrigin("https://publication.example.invalid/"),"https://publication.example.invalid");
  assert.equal(validateOrigin("http://localhost:3000"),"http://localhost:3000");
  for(const value of ["http://publication.example.invalid","ftp://localhost","https://u:p@host.invalid","https://host.invalid/sub","https://host.invalid/?x=1","https://host.invalid/#x"])
    assert.throws(()=>validateOrigin(value));
});
test("fresh configuration uses independent keys and fail-closed defaults",()=>{
  const a=parse(makeEnvironment(template,"http://localhost:3000",revision));
  const b=parse(makeEnvironment(template,"http://localhost:3000",revision));
  assert.match(a.POSTGRES_PASSWORD,/^[a-f0-9]{64}$/);
  assert.match(a.BETTER_AUTH_SECRET,/^[a-f0-9]{96}$/);
  assert.match(a.OWNER_SETUP_SECRET,/^[a-f0-9]{96}$/);
  assert.equal(new Set([a.POSTGRES_PASSWORD,a.BETTER_AUTH_SECRET,a.OWNER_SETUP_SECRET]).size,3);
  assert.notEqual(a.BETTER_AUTH_SECRET,b.BETTER_AUTH_SECRET);
  assert.equal(new URL(a.DATABASE_URL).password,a.POSTGRES_PASSWORD);
  for(const k of ["ALLOW_EXTERNAL_DELIVERY","ALLOW_PAYMENTS","APPROVE_LIVE_PAYMENTS","WORKER_IN_WEB"])assert.equal(a[k],"false");
  assert.equal(a.APP_REVISION,revision);
  for(const k of ["STRIPE_SECRET_KEY","SMTP_URL","GOOGLE_CLIENT_SECRET","S3_BUCKET"])assert.equal(a[k],"");
  assert.throws(()=>makeEnvironment(template,"http://localhost:3000","latest"));
  assert.throws(()=>makeEnvironment(template+"\nAPP_URL=duplicate\n","http://localhost:3000",revision));
});
test("never overwrites environment or follows an existing link",async()=>{
  const root=await mkdtemp(resolve(tmpdir(),"fcep-init-test-"));
  try{
    const path=resolve(root,".env");
    await writeFreshEnvironment(path,"fixture");
    if(process.platform!=="win32")assert.equal((await stat(path)).mode&0o777,0o600);
    await assert.rejects(writeFreshEnvironment(path,"replacement"),{code:"EEXIST"});
    assert.equal(await readFile(path,"utf8"),"fixture");
    if(process.platform!=="win32"){
      const link=resolve(root,"linked");
      await symlink(path,link);
      await assert.rejects(writeFreshEnvironment(link,"replacement"),{code:"EEXIST"});
      assert.equal(await readFile(path,"utf8"),"fixture");
    }
  }finally{await rm(root,{recursive:true,force:true})}
});
