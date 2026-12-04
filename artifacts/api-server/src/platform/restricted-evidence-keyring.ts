/** Operator-managed wrapping keys. No DB, HTTP or provider side effects. */
import {randomBytes} from "node:crypto";
import {constants} from "node:fs";
import {lstat,realpath,open,link,unlink} from "node:fs/promises";
import {dirname,isAbsolute,resolve,join} from "node:path";
import type {EvidenceKeyring} from "./restricted-evidence-core";
const KEY_ID=/^[A-Za-z0-9_-]{1,64}$/;
const MAX_KEYS=32, MAX_FILE=16384;
function refuse():never {throw Error("Protected evidence keyring unavailable or invalid");}
export async function protectedDirectory(path:string){
  if(process.platform!=="linux"||process.getuid?.()===undefined||!isAbsolute(path)||resolve(path)!==path||path==="/")refuse();
  const s=await lstat(path);
  if(!s.isDirectory()||s.uid!==process.getuid?.()||(s.mode&0o777)!==0o700||await realpath(path)!==path)refuse();
  return path;
}
function validate(keyring:EvidenceKeyring){
  if(typeof keyring.activeKeyId!=="string"||!KEY_ID.test(keyring.activeKeyId)||keyring.keys.size<1||keyring.keys.size>MAX_KEYS||!keyring.keys.has(keyring.activeKeyId))refuse();
  const seen=new Set<string>();
  for(const [id,key] of keyring.keys){
    if(typeof id!=="string"||!KEY_ID.test(id)||!Buffer.isBuffer(key)||key.length!==32||seen.has(key.toString("hex")))refuse();
    seen.add(key.toString("hex"));
  }
  return keyring;
}
export function parseEvidenceKeyring(bytes:Buffer):EvidenceKeyring{
  if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>MAX_FILE)refuse();
  let v:any;try{v=JSON.parse(bytes.toString("utf8"));}catch{refuse();}
  if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).sort().join(",")!=="activeKeyId,keys"
      ||typeof v.activeKeyId!=="string"||!v.keys||typeof v.keys!=="object"||Array.isArray(v.keys))refuse();
  const keys=new Map<string,Buffer>();
  for(const [id,value] of Object.entries(v.keys)){
    if(!KEY_ID.test(id)||typeof value!=="string"||! /^[a-f0-9]{64}$/.test(value))refuse();
    keys.set(id,Buffer.from(value,"hex"));
  }
  return validate({activeKeyId:v.activeKeyId,keys});
}
export async function readProtectedKeyring(path:string):Promise<EvidenceKeyring>{
  if(!isAbsolute(path)||resolve(path)!==path)refuse();
  await protectedDirectory(dirname(path));
  const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=await h.stat();
    if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid?.()||(s.mode&0o777)!==0o600||s.size<1||s.size>MAX_FILE||await realpath(path)!==path)refuse();
    const raw=Buffer.alloc(s.size+1);
    try{
      let offset=0;
      while(offset<raw.length){const {bytesRead}=await h.read(raw,offset,raw.length-offset,offset);if(!bytesRead)break;offset+=bytesRead;}
      const current=await lstat(path);
      if(offset!==s.size||current.dev!==s.dev||current.ino!==s.ino||current.size!==s.size||current.mtimeMs!==s.mtimeMs)refuse();
      return parseEvidenceKeyring(raw.subarray(0,offset));
    }finally{raw.fill(0);}
  }finally{await h.close();}
}
export function newEvidenceKeyring(keyId:string,previous?:EvidenceKeyring):EvidenceKeyring{
  if(!KEY_ID.test(keyId))refuse();
  if(previous){validate(previous);if(previous.keys.size>=MAX_KEYS||previous.keys.has(keyId))refuse();}
  const keys=new Map<string,Buffer>();
  if(previous)for(const [id,value] of previous.keys)keys.set(id,Buffer.from(value));
  keys.set(keyId,randomBytes(32));
  return validate({activeKeyId:keyId,keys});
}
/** No overwrite, including on rotation. Existing keys remain available to
 * decrypt historical objects. Operator verifies and switches the file
 * reference during a stopped-service maintenance window. */
export async function writeNewEvidenceKeyring(path:string,keyring:EvidenceKeyring){
  validate(keyring);
  if(!isAbsolute(path)||resolve(path)!==path)refuse();
  const dir=await protectedDirectory(dirname(path));
  const temp=join(dir,".keyring-pending-"+randomBytes(16).toString("hex"));
  const record=Buffer.from(JSON.stringify({activeKeyId:keyring.activeKeyId,
    keys:Object.fromEntries([...keyring.keys].map(([id,value])=>[id,value.toString("hex")]))})+"\n");
  if(record.length>MAX_FILE)refuse();
  try{
    const h=await open(temp,"wx",0o600);
    try{await h.writeFile(record);await h.sync();}finally{await h.close();}
    // Atomic no-replace publication. A crash before publication can leave a
    // protected temporary key file: reconcile it offline before cleanup.
    await link(temp,path);
    await unlink(temp);
    const parent=await open(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
    try{await parent.sync();}finally{await parent.close();}
  }finally{record.fill(0);await unlink(temp).catch(e=>{if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;});}
}
