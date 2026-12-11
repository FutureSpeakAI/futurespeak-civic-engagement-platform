import {test} from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import os from "node:os";
import {syncBuiltinESMExports} from "node:module";
import {checkSelfhost} from "./check-selfhost.mjs";
test("owned loopback smoke succeeds when interface enumeration is denied",async(t)=>{
  const server=createServer((req,res)=>{
    res.setHeader("Content-Type","application/json");
    res.end(req.url==="/"?"Community":JSON.stringify(req.url==="/api/site"?{name:"Community",setupRequired:true,launch:{state:"closed"}}:{status:"ok"}));
  });
  await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
  const interfaces=t.mock.method(os,"networkInterfaces",()=>{
    throw Object.assign(new Error("Interface enumeration denied"),{code:"EPERM"});
  });
  syncBuiltinESMExports();
  try{
    const result=await checkSelfhost(`http://127.0.0.1:${server.address().port}/`,process.pid);
    assert.equal(result.checks.length,3);
    assert.equal(interfaces.mock.callCount(),0);
  }finally{
    interfaces.mock.restore();
    syncBuiltinESMExports();
    await new Promise(ok=>server.close(ok));
  }
});
test("invalid targets are refused before network access",async()=>{
  await assert.rejects(checkSelfhost("http://192.0.2.1/",process.pid));
  await assert.rejects(checkSelfhost("http://127.0.0.1/",Number.NaN));
});
