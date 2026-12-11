/**
 * READ-ONLY Linux smoke check. No SQL, subprocesses, login, writes or redirects.
 * The caller must supply the PID of its own Node server. Not a role/upgrade test.
 */
import {readFile,readlink,stat} from "node:fs/promises";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
import {networkInterfaces} from "node:os";

export async function ownsListener(pid,port){
  assert(Number.isSafeInteger(pid)&&pid>1,"Supply a positive server PID.");
  const status=await readFile(`/proc/${pid}/status`,"utf8");
  assert.equal(Number(status.match(/^Uid:\s+(\d+)/m)?.[1]),process.getuid(),"Server must belong to the calling user.");
  const directory=await stat(`/proc/${pid}`);
  assert.equal(directory.uid,process.getuid(),"Server process ownership changed.");
  const {readdir}=await import("node:fs/promises");
  const sockets=new Set();
  for(const fd of await readdir(`/proc/${pid}/fd`)){
    try{const s=await readlink(`/proc/${pid}/fd/${fd}`);if(s.startsWith("socket:["))sockets.add(s.slice(8,-1));}catch(e){if(e.code!=="ENOENT")throw e;}
  }
  let found=false;
  for(const table of ["tcp","tcp6"]){
    let contents;
    try{contents=await readFile(`/proc/${pid}/net/${table}`,"utf8");}
    catch(e){if(e.code==="ENOENT")continue;throw e;}
    const lines=contents.trim().split("\n").slice(1);
    for(const line of lines){
      const f=line.trim().split(/\s+/),[address,p]=f[1].split(":");
      if(parseInt(p,16)!==port||f[3]!=="0A"||!sockets.has(f[9]))continue;
      // A literal loopback bind is already proven by the owned socket above.
      // Only wildcard listeners need the additional namespace/interface proof.
      if(!["0100007F","00000000000000000000000001000000"].includes(address)){
        assert(/^0+$/.test(address),"Listener must bind loopback or live in a loopback-only namespace.");
        const sameNamespace=(await readlink(`/proc/${pid}/ns/net`))===(await readlink("/proc/self/ns/net"));
        const addresses=Object.values(networkInterfaces()).flat();
        const routes=(await readFile(`/proc/${pid}/net/route`,"utf8")).trim().split("\n").slice(1);
        const onlyLoopback=sameNamespace&&addresses.length>0&&addresses.every(a=>a.internal)&&routes.length===0;
        assert(onlyLoopback,"Listener must bind loopback or live in a loopback-only namespace.");
      }
      found=true;
    }
  }
  assert(found,"Requested port is not a listener owned by the supplied process.");
}
export async function checkSelfhost(input,pid){
  const url=new URL(input);
  assert(url.protocol==="http:"&&["127.0.0.1","[::1]"].includes(url.hostname),"Only literal HTTP loopback is supported.");
  assert(!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname==="/","No credentials, query, fragment or base path accepted.");
  await ownsListener(pid,Number(url.port||80));
  const checks=[];
  for(const path of ["/api/healthz","/api/site","/"]){
    await ownsListener(pid,Number(url.port||80));
    const response=await fetch(new URL(path,url),{redirect:"error",signal:AbortSignal.timeout(10000)});
    assert(response.ok,"Read-only smoke response failed: "+path);
    if(path==="/api/site"){
      const body=await response.json(),site=body.data||body;
      assert.equal(site.name,"Community","Fresh installation must use the neutral site name.");
      assert.equal(site.setupRequired,true,"This smoke scope requires an inactive-owner fresh fixture.");
      assert.notEqual(site.launch?.state,"open","This smoke scope requires a closed fixture.");
    }
    if(path==="/")assert((await response.text()).includes("Community"),"Neutral title was not found.");
    checks.push({path,status:response.status});
  }
  return {scope:"Read-only closed/inactive-owner loopback smoke only; no user, admin, migration, restore or provider execution.",checks};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))
  console.log(JSON.stringify(await checkSelfhost(process.argv[2],Number(process.argv[3]))));
