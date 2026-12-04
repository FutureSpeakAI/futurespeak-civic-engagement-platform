/** Optional legacy read/deletion compatibility only. New evidence requires the encrypted independent backend. */
import {Client} from "@replit/object-storage";
import {createHash} from "node:crypto";
import {assert} from "./database";

// Dedicated private namespace, never registered as general/public media.
function file(key:string){
  const parts=(process.env.PRIVATE_OBJECT_DIR||"").replace(/^\/+/,"").split("/");
  assert(parts.length>1&&/^eligibility\/[a-f0-9-]{36}\/(incoming|sealed)$/.test(key),503,"Private eligibility storage is unavailable.");
  return {bucketName:parts[0],client:new Client({bucketId:parts[0]}),name:`${parts.slice(1).join("/")}/${key}`};
}
async function remove(key:string){
  const f=file(key),result=await f.client.delete(f.name,{ignoreNotFound:true});
  assert(result.ok,503,"Private source deletion failed; the operation was not completed. Retry safely.");
}
async function read(key:string){
  const f=file(key),stream=f.client.downloadAsStream(f.name),chunks:Buffer[]=[];let length=0;
  try{
    for await(const chunk of stream){length+=chunk.length;assert(length<=3145728,413,"Evidence exceeds the safe size limit.");chunks.push(Buffer.from(chunk));}
  }finally{stream.destroy();}
  return Buffer.concat(chunks);
}
export const eligibilityStore={
  namespaceFingerprint(){
    // Compare namespaces without placing the private bucket/path in a manifest.
    const parts=(process.env.PRIVATE_OBJECT_DIR||"").replace(/^\/+/,"").split("/");
    assert(parts.length>1,503,"Private eligibility storage is unavailable.");
    return createHash("sha256").update(parts.join("/")).digest("hex");
  },
  read,
  remove,
};
