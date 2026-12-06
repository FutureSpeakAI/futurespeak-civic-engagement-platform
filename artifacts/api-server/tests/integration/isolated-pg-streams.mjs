/** Streaming pg tools used only by the guarded disposable membership fixture. */
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {Readable} from "node:stream";
import {pipeline} from "node:stream/promises";

function guardedDatabase(database){
  assert.equal(process.env.GITHUB_ACTIONS,"true");
  assert.equal(process.env.ELIGIBILITY_SYNTHETIC_FIXTURE,"disposable-unix");
  assert.equal(process.env.PGHOST,process.env.FIXTURE+"/socket");
  assert.ok(["eligibility","portable_restore","portable_rebind"].includes(database));
}
function result(child){
  return new Promise((resolve,reject)=>{
    child.once("error",()=>reject(Error("Isolated PostgreSQL tool could not start")));
    child.once("exit",(code,signal)=>code===0&&!signal?resolve():reject(Error("Isolated PostgreSQL tool failed")));
  });
}
async function stop(child,done){
  if(child.exitCode!==null||child.signalCode!==null){await done.catch(()=>{});return;}
  child.kill("SIGTERM");
  // An interrupted dump/restore must not hang fixture cleanup indefinitely.
  // Only this directly spawned child is signalled, never a process-name match.
  const force=setTimeout(()=>child.kill("SIGKILL"),2000);force.unref();
  let deadline;
  try{
    await Promise.race([done.catch(()=>{}),new Promise((_,reject)=>{
      deadline=setTimeout(()=>{
        child.kill("SIGKILL");child.unref();
        reject(Error("Isolated PostgreSQL tool did not stop"));
      },5000);deadline.unref();
    })]);
  }finally{clearTimeout(force);clearTimeout(deadline);}
}
export async function* dumpDatabase(database,snapshotId){
  guardedDatabase(database);
  assert.match(snapshotId,/^[0-9A-Fa-f-]{1,128}$/);
  const child=spawn("pg_dump",["--format=custom","--no-owner","--no-privileges","--snapshot="+snapshotId,"--dbname="+database],{stdio:["ignore","pipe","ignore"]});
  const done=result(child);done.catch(()=>{});
  try{for await(const chunk of child.stdout)yield chunk;await done;}
  finally{child.stdout.destroy();await stop(child,done);}
}
export async function restoreDatabase(database,stream){
  guardedDatabase(database);
  const child=spawn("pg_restore",["--no-owner","--no-privileges","--exit-on-error","--dbname="+database],{stdio:["pipe","ignore","ignore"]});
  const done=result(child);done.catch(()=>{});
  const controller=new AbortController(),input=Readable.from(stream,{objectMode:false});
  const transfer=pipeline(input,child.stdin,{signal:controller.signal});transfer.catch(()=>{});
  try{await Promise.all([transfer,done]);}
  finally{controller.abort();input.destroy();child.stdin.destroy();await stop(child,done);}
}
