import {Client} from "@replit/object-storage";
import {createHash} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {resolve} from "node:path";
import {privateDirectory,privateConfig,root} from "./config";
import {installationContentSchema} from "./installation-content";
import {assert} from "./database";
import {privateStaging} from "./external-effects";

// Replit's native client handles sidecar authentication/project discovery.
const digest=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
const publicKeys=["name","tagline","timezone","primary","accent","logo","canonicalUrl","categories","independence","footerIndependence","prelaunchPurpose","openingNotBefore"] as const;
function location(){
  const parts=(process.env.PRIVATE_OBJECT_DIR||"").replace(/^\/+/,"").split("/");
  assert(parts.length>1&&parts[0]&&parts.slice(1).join("/"),503,"Private installation storage is not configured.");
  return {bucket:new Client({bucketId:parts[0]}),prefix:parts.slice(1).join("/")+"/installation"};
}
export async function provisionPrivateInstallation(){
  const config=privateConfig();
  const safe=Object.fromEntries(publicKeys.filter(k=>config[k]!==undefined).map(k=>[k,config[k]]));
  const files:Record<string,Buffer>={"installation.json":Buffer.from(JSON.stringify(safe))};
  for(const name of ["brand.png","brand-footer.png"])files[name]=await readFile(resolve(privateDirectory,name));
  const content=installationContentSchema.parse(JSON.parse(await readFile(resolve(root,".local/operator-inputs/installation-content.json"),"utf8")));
  files["content.json"]=Buffer.from(JSON.stringify(content));
  const revision=digest(Buffer.from(Object.entries(files).map(([name,bytes])=>`${name}:${digest(bytes)}`).join("\n")));
  const{bucket,prefix}=location();const proof:Record<string,{sha256:string;bytes:number}>={};
  for(const[name,bytes]of Object.entries(files)){
    const object=`${prefix}/${revision}/${name}`;
    const saved=await bucket.uploadFromBytes(object,bytes);assert(saved.ok,502,"Private installation storage write failed.");
    const returned=await bucket.downloadAsBytes(object);assert(returned.ok&&digest(returned.value[0])===digest(bytes),502,"Private installation storage roundtrip did not match.");
    proof[name]={sha256:digest(bytes),bytes:bytes.length};
  }
  return {revision,files:proof,scope:"Private App Storage write/read hash verification. Not deployed-artwork verification."};
}
export async function hydratePrivateInstallation(){
  const revision=process.env.INSTALLATION_ASSET_REVISION;
  if(!revision){assert(!privateStaging()&&process.env.REQUIRE_PRIVATE_INSTALLATION!=="true",503,"A pinned private installation asset revision is required.");return;}
  assert(/^[a-f0-9]{64}$/.test(revision),503,"Invalid private installation revision.");
  const files:Record<string,Buffer>={};
  if(process.env.INSTALLATION_ASSET_SOURCE==="local"){
    for(const name of ["installation.json","brand.png","brand-footer.png","content.json"])files[name]=await readFile(resolve(privateDirectory,name));
  }else{
    const{bucket,prefix}=location();
    for(const name of ["installation.json","brand.png","brand-footer.png","content.json"]){const downloaded=await bucket.downloadAsBytes(`${prefix}/${revision}/${name}`);assert(downloaded.ok,503,"Private installation asset is unavailable.");files[name]=downloaded.value[0];}
  }
  assert(digest(Buffer.from(Object.entries(files).map(([name,bytes])=>`${name}:${digest(bytes)}`).join("\n")))===revision,503,"Private installation bytes did not match their pinned revision.");
  const config=JSON.parse(files["installation.json"].toString("utf8"));
  assert(Object.keys(config).every(k=>(publicKeys as readonly string[]).includes(k)),503,"Unexpected private installation configuration.");
  await mkdir(privateDirectory,{recursive:true,mode:0o700});
  for(const[name,bytes]of Object.entries(files))await writeFile(resolve(privateDirectory,name),bytes,{mode:0o600});
}
