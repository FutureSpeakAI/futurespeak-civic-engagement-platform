/**
 * Explicit independent storage provisioning for maintenance ONLY.
 * No acceptance, read or seal capability is exposed to ordinary HTTP intake.
 * Production keys/endpoint permissions and independent recovery are still
 * operator approval gates. Configuration is not a readiness certificate.
 */
import {dirname,isAbsolute,resolve,sep} from "node:path";
import {realpath} from "node:fs/promises";
import {S3Client} from "@aws-sdk/client-s3";
import {LocalRestrictedEvidenceStore} from "./restricted-evidence-local";
import {S3RestrictedEvidenceStore} from "./restricted-evidence-s3";
import {protectedDirectory,readProtectedKeyring} from "./restricted-evidence-keyring";
import type {RestrictedEvidenceStore} from "./restricted-evidence-core";
type Env=Readonly<Record<string,string|undefined>>;
const refuse=():never=>{throw Error("Restricted evidence maintenance configuration unavailable or invalid");};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function path(value:string|undefined){if(!value||!isAbsolute(value)||resolve(value)!==value||value==="/")refuse();return value;}
function overlaps(a:string,b:string){return a===b||a.startsWith(b+sep)||b.startsWith(a+sep);}
export function parseMaintenanceConfiguration(env:Env){
  const namespaceId=env.RESTRICTED_EVIDENCE_NAMESPACE||"",backend=env.RESTRICTED_EVIDENCE_BACKEND;
  if(env.RESTRICTED_EVIDENCE_MODE!=="maintenance-only"||!uuid.test(namespaceId)||!["local","s3"].includes(backend||"")
      ||! /^[a-f0-9]{32}$/.test(env.EXPECTED_DATABASE_FINGERPRINT||""))refuse();
  const keyring=path(env.RESTRICTED_EVIDENCE_KEYRING_FILE);
  if(backend==="local"){
    const root=path(env.RESTRICTED_EVIDENCE_ROOT);
    if(overlaps(root,dirname(keyring)))refuse();
    return {backend,namespaceId,keyring,root} as const;
  }
  const bucket=env.RESTRICTED_EVIDENCE_S3_BUCKET||"",region=env.RESTRICTED_EVIDENCE_S3_REGION||"";
  if(!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)||bucket===env.S3_BUCKET||! /^[a-z0-9-]{1,64}$/.test(region))refuse();
  let endpoint:string|undefined;
  if(env.RESTRICTED_EVIDENCE_S3_ENDPOINT){
    let url:URL;try{url=new URL(env.RESTRICTED_EVIDENCE_S3_ENDPOINT);}catch{refuse();}
    if(url.protocol!=="https:"||url.username||url.password||url.pathname!=="/"||url.search||url.hash)refuse();
    endpoint=url.origin;
  }
  const accessKeyId=env.RESTRICTED_EVIDENCE_S3_ACCESS||"",secretAccessKey=env.RESTRICTED_EVIDENCE_S3_SECRET||"";
  if(!accessKeyId||!secretAccessKey||accessKeyId===env.AWS_ACCESS_KEY_ID||secretAccessKey===env.AWS_SECRET_ACCESS_KEY
      ||accessKeyId.length>1024||secretAccessKey.length>1024)refuse();
  const forcePathStyle=env.RESTRICTED_EVIDENCE_S3_FORCE_PATH_STYLE;
  if(forcePathStyle!==undefined&&forcePathStyle!==""&&!["true","false"].includes(forcePathStyle))refuse();
  return {backend:"s3",namespaceId,keyring,bucket,region,endpoint,forcePathStyle:forcePathStyle==="true",
    credentials:{accessKeyId,secretAccessKey,...(env.RESTRICTED_EVIDENCE_S3_SESSION_TOKEN?{sessionToken:env.RESTRICTED_EVIDENCE_S3_SESSION_TOKEN}:{})}} as const;
}
export async function createMaintenanceStore(env:Env,excludedRoots:readonly string[]):Promise<Pick<RestrictedEvidenceStore,"namespaceId"|"remove">>{
  const c=parseMaintenanceConfiguration(env);
  const secretDir=await protectedDirectory(dirname(c.keyring));
  const roots=[secretDir,...(c.backend==="local"?[await protectedDirectory(c.root)]:[])];
  for(const input of excludedRoots){
    const absolute=resolve(input);
    const actual=await realpath(absolute).catch((error:NodeJS.ErrnoException)=>{if(error.code==="ENOENT")return absolute;throw error;});
    if(roots.some(root=>overlaps(root,absolute)||overlaps(root,actual)))refuse();
  }
  const keys=await readProtectedKeyring(c.keyring);
  let store:RestrictedEvidenceStore;
  try{
    store=c.backend==="local"?new LocalRestrictedEvidenceStore(c.root,c.namespaceId,keys)
      :new S3RestrictedEvidenceStore(new S3Client({region:c.region,endpoint:c.endpoint,forcePathStyle:c.forcePathStyle,
        credentials:c.credentials,maxAttempts:1}),c.bucket,c.namespaceId,keys);
  }finally{for(const key of keys.keys.values())key.fill(0);}
  // Capability reduction at runtime, not just a TypeScript declaration.
  return Object.freeze({namespaceId:store.namespaceId,remove:store.remove.bind(store)});
}
