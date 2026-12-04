import {Client} from "@replit/object-storage";
import sharp from "sharp";
import {createHash} from "node:crypto";
import {assert} from "./database";
import {assertEligibilityIntake} from "./eligibility-intake";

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
  /** Trusted offline restore only; never exposed by eligibility HTTP actions. */
  async restoreSealed(key:string,data:Buffer){
    assert(key.endsWith("/sealed")&&data.length>0&&data.length<=3145728,400,"Invalid private evidence backup.");
    const target=file(key);
    const exists=await target.client.exists(target.name);
    assert(exists.ok,503,"Private restore destination could not be checked.");
    assert(!exists.value,409,"Private evidence restore refuses to overwrite an existing object.");
    const saved=await target.client.uploadFromBytes(target.name,data,{compress:false});
    assert(saved.ok,503,"Private evidence restore failed.");
    assert((await read(key)).equals(data),503,"Private evidence restore checksum verification failed.");
  },
  async uploadUrl(key:string){
    await assertEligibilityIntake();
    const f=file(key);
    const response=await fetch("http://127.0.0.1:1106/object-storage/signed-object-url",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({bucket_name:f.bucketName,object_name:f.name,method:"PUT",expires_at:new Date(Date.now()+60000).toISOString()}),signal:AbortSignal.timeout(30000)});
    assert(response.ok,503,"Private upload authorization is unavailable.");
    const result=await response.json() as {signed_url:string};
    return result.signed_url;
  },
  async seal(key:string,output:string,expectedSize:number,type:string){
    await assertEligibilityIntake();
    const data=await read(key);
    assert(data.length===expectedSize&&expectedSize<=3145728,400,"Evidence size does not match its declaration.");
    const image=sharp(data,{limitInputPixels:16000000}),meta=await image.metadata().catch(()=>null);
    const types:Record<string,string>={png:"image/png",jpeg:"image/jpeg",webp:"image/webp"};
    assert(meta&&types[meta.format||""]===type,400,"Supply a redacted PNG, JPEG or WebP image, not an executable or another file type.");
    // Re-encoding strips EXIF, GPS and unrelated metadata.
    const cleaned=await image.rotate().toBuffer();
    assert(cleaned.length<=3145728,413,"The cleaned image exceeds 3 MiB. Resize and redact it before submitting.");
    const target=file(output),saved=await target.client.uploadFromBytes(target.name,cleaned,{compress:false});
    assert(saved.ok,503,"Private source storage failed.");
    // Immediately erase the original bytes, including metadata.
    await remove(key);
  },
  read,
  remove,
};
