/**
 * Application adapter for the existing disposable eligibility fixture ONLY.
 * Ordinary-runtime intake remains locked. No general-media fallback and no
 * native provider calls are made for a portable key.
 */
import {constants} from "node:fs";
import {open,lstat,realpath} from "node:fs/promises";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {S3Client} from "@aws-sdk/client-s3";
import sharp from "sharp";
import {assert} from "./database";
import {assertEligibilityIntake} from "./eligibility-intake";
import {origin} from "./config";
import {LocalRestrictedEvidenceStore} from "./restricted-evidence-local";
import {S3RestrictedEvidenceStore} from "./restricted-evidence-s3";
import type {RestrictedEvidenceStore,EvidenceRef,EvidenceKeyring} from "./restricted-evidence-core";
const UUID="[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
const keyPattern=new RegExp("^portable/v2/("+UUID+")/("+UUID+")/("+UUID+")/(incoming|sealed)$");
const idPattern=new RegExp("^"+UUID+"$");
const digest=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
export const portableKey=(key:string)=>key.startsWith("portable/");
export function portableConfigured(){
  const backend=process.env.RESTRICTED_EVIDENCE_BACKEND;
  assert(!backend||["local","s3"].includes(backend),503,"Restricted evidence backend is invalid.");
  return !!backend;
}
function namespace(){
  const value=process.env.RESTRICTED_EVIDENCE_NAMESPACE||"";
  assert(idPattern.test(value),503,"Restricted evidence namespace is unavailable.");
  return value;
}
export function portableSourceKey(appId:string,sourceId:string){
  assert(idPattern.test(appId)&&idPattern.test(sourceId),400,"Invalid evidence reference.");
  return "portable/v2/"+namespace()+"/"+appId+"/"+sourceId+"/incoming";
}
export function sealedKey(staging:string){
  assert(/\/incoming$/.test(staging),503,"Invalid evidence staging reference.");
  return staging.replace(/\/incoming$/,"/sealed");
}
function parse(key:string):{ref:EvidenceRef;kind:string}{
  const match=keyPattern.exec(key);
  assert(match&&match[1]===namespace(),503,"Restricted evidence reference is unavailable.");
  return {ref:{tenantId:match[1],caseId:match[2],evidenceId:match[3]},kind:match[4]};
}
async function keyring(directory:string):Promise<EvidenceKeyring>{
  const path=join(directory,"evidence-keys.json");
  const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=await h.stat();
    assert(s.isFile()&&s.uid===process.getuid?.()&&(s.mode&0o777)===0o600&&s.size>0&&s.size<=16384&&await realpath(path)===path,503,"Restricted evidence keyring is unavailable.");
    const buffer=Buffer.alloc(s.size+1);
    let offset=0;
    while(offset<buffer.length){const {bytesRead}=await h.read(buffer,offset,buffer.length-offset,offset);if(!bytesRead)break;offset+=bytesRead;}
    assert(offset===s.size,503,"Restricted evidence keyring changed.");
    try{
      const parsed=JSON.parse(buffer.subarray(0,offset).toString("utf8"));
      assert(typeof parsed.activeKeyId==="string"&&parsed.keys&&typeof parsed.keys==="object"&&!Array.isArray(parsed.keys),503,"Restricted evidence keyring is invalid.");
      const keys=new Map<string,Buffer>();
      for(const [id,value] of Object.entries(parsed.keys)){
        assert(typeof value==="string"&&/^[a-f0-9]{64}$/.test(value),503,"Restricted evidence keyring is invalid.");
        keys.set(id,Buffer.from(value,"hex"));
      }
      return {activeKeyId:parsed.activeKeyId,keys};
    }finally{buffer.fill(0);}
  }finally{await h.close();}
}
let cached:RestrictedEvidenceStore|undefined;
export async function portableStore():Promise<RestrictedEvidenceStore>{
  await assertEligibilityIntake();
  assert(portableConfigured(),503,"Portable restricted evidence is unavailable.");
  if(cached)return cached;
  const socket=new URL(process.env.DATABASE_URL!).searchParams.get("host")!;
  const directory=socket.slice(0,-"/socket".length);
  const ns=namespace(),keys=await keyring(directory);
  if(process.env.RESTRICTED_EVIDENCE_BACKEND==="local"){
    const root=join(directory,"restricted-evidence"),s=await lstat(root);
    assert(s.isDirectory()&&s.uid===process.getuid?.()&&(s.mode&0o777)===0o700&&await realpath(root)===root,503,"Restricted evidence directory is unavailable.");
    cached=new LocalRestrictedEvidenceStore(root,ns,keys);
  }else{
    // Only the disposable local service is allowed on this fixture path.
    const bucket=process.env.RESTRICTED_EVIDENCE_S3_BUCKET||"",accessKeyId=process.env.RESTRICTED_EVIDENCE_S3_ACCESS||"",secretAccessKey=process.env.RESTRICTED_EVIDENCE_S3_SECRET||"";
    assert(/^fixture-[a-f0-9-]{36}$/.test(bucket)&&/^fixture-[a-f0-9]{24}$/.test(accessKeyId)&&/^[a-f0-9]{64}$/.test(secretAccessKey),503,"Restricted evidence test service configuration is unavailable.");
    const client=new S3Client({endpoint:"http://127.0.0.1:8333",region:"us-east-1",forcePathStyle:true,credentials:{accessKeyId,secretAccessKey},maxAttempts:1});
    cached=new S3RestrictedEvidenceStore(client,bucket,ns,keys);
  }
  return cached;
}
export async function portableUploadUrl(key:string){
  await portableStore();const {ref,kind}=parse(key);assert(kind==="incoming",400,"Invalid upload reference.");
  return origin+"/api/eligibility/evidence-upload/"+ref.evidenceId;
}
export async function cleanEvidenceImage(data:Buffer,size:number,type:string){
  assert(data.length===size&&size>0&&size<=3145728,400,"Evidence size does not match its declaration.");
  const image=sharp(data,{limitInputPixels:16000000});
  const meta=await image.metadata().catch(()=>null);
  const types:Record<string,string>={png:"image/png",jpeg:"image/jpeg",webp:"image/webp"};
  assert(meta&&types[meta.format||""]===type&&meta.width&&meta.height&&meta.width<=10000&&meta.height<=10000&&(meta.pages||1)===1,400,"Supply one redacted PNG, JPEG or WebP image.");
  const cleaned=await image.rotate().toBuffer().catch(()=>null);
  assert(cleaned&&cleaned.length>0&&cleaned.length<=3145728,413,"The cleaned image exceeds the safe size limit.");
  return cleaned;
}
export async function sealPortable(key:string,cleaned:Buffer){
  const {ref,kind}=parse(key);assert(kind==="sealed",400,"Invalid sealed reference.");
  const store=await portableStore(),sha256=digest(cleaned);
  try{
    const saved=await store.seal(ref,cleaned);
    assert(saved.sha256===sha256&&saved.bytes===cleaned.length,503,"Restricted evidence write receipt did not match.");
  }catch(error:any){
    // A conditional-create conflict can be a retry after an uncertain DB commit.
    // Only identical bytes may reconcile; a tombstone or changed payload fails.
    if(error?.code!=="EEXIST"&&![409,412].includes(error?.$metadata?.httpStatusCode))throw error;
    const previous=await store.read(ref);
    try{assert(previous.length===cleaned.length&&digest(previous)===sha256,409,"Sealed evidence cannot be replaced.");}
    finally{previous.fill(0);}
  }
  return {sha256,bytes:cleaned.length};
}
export async function readPortable(key:string,sha256:string,bytes:number){
  const {ref,kind}=parse(key);assert(kind==="sealed"&&/^[a-f0-9]{64}$/.test(sha256)&&Number.isInteger(bytes)&&bytes>0&&bytes<=3145728,503,"Restricted evidence metadata is unavailable.");
  const data=await(await portableStore()).read(ref);
  if(data.length!==bytes||digest(data)!==sha256){data.fill(0);assert(false,503,"Restricted evidence checksum did not match.");}
  return data;
}
export async function removePortable(key:string){
  const {ref,kind}=parse(key);
  // The authenticated portable PUT seals directly. No incoming object or
  // transferable signed capability exists; the pending DB row is the gate.
  const store=await portableStore();
  if(kind==="sealed")await store.remove(ref);
}
