/** Prepare only a new Compose installation. Never start services or print secrets. */
import {randomBytes} from "node:crypto";
import {readFile,writeFile} from "node:fs/promises";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {collectPublicSource,manifestName} from "./source-manifest.mjs";

export function validateOrigin(value){
  const url=new URL(value);
  if(url.username||url.password||url.search||url.hash||url.pathname!=="/")
    throw Error("Use an origin only, without credentials, path, query or fragment.");
  if(url.protocol!=="https:"&&!(url.protocol==="http:"&&["localhost","127.0.0.1","[::1]"].includes(url.hostname)))
    throw Error("Use HTTPS for public origins; HTTP is for local loopback only.");
  return url.origin;
}

export function makeEnvironment(template,origin,revision){
  if(!/^sha256:[a-f0-9]{64}$/.test(revision))throw Error("A verified source digest is required.");
  const db=randomBytes(32).toString("hex"),auth=randomBytes(48).toString("hex"),owner=randomBytes(48).toString("hex");
  const values={
    POSTGRES_PASSWORD:db,
    DATABASE_URL:"postgresql://futurespeak:"+db+"@db:5432/futurespeak",
    BETTER_AUTH_SECRET:auth,
    OWNER_SETUP_SECRET:owner,
    APP_URL:validateOrigin(origin),
    APP_REVISION:revision,
    ALLOW_EXTERNAL_DELIVERY:"false",
    APPROVE_LIVE_PAYMENTS:"false",
  };
  let out=template;
  for(const [key,value] of Object.entries(values)){
    const pattern=new RegExp("^"+key+"=.*$","gm");
    if((out.match(pattern)||[]).length!==1)throw Error("Missing or duplicate template key: "+key);
    out=out.replace(pattern,()=>key+"="+value);
  }
  if(/^ALLOW_PAYMENTS=/m.test(out))out=out.replace(/^ALLOW_PAYMENTS=.*$/gm,"ALLOW_PAYMENTS=false");
  else out+="\nALLOW_PAYMENTS=false\n";
  if(/^WORKER_IN_WEB=/m.test(out))out=out.replace(/^WORKER_IN_WEB=.*$/gm,"WORKER_IN_WEB=false");
  else out+="WORKER_IN_WEB=false\n";
  if(!out.endsWith("\n"))out+="\n";
  return out;
}

export async function writeFreshEnvironment(path,content){
  // Exclusive create rejects existing files and symlinks; never rotate an installed key.
  await writeFile(path,content,{flag:"wx",mode:0o600});
}

export async function initialize(root,origin){
  const source=await collectPublicSource(root);
  const saved=await readFile(resolve(root,manifestName),"utf8");
  if(saved!==JSON.stringify(source,null,2)+"\n")throw Error("Source manifest mismatch; use a clean verified source checkout.");
  const template=await readFile(resolve(root,".env.example"),"utf8");
  await writeFreshEnvironment(resolve(root,".env"),makeEnvironment(template,origin,"sha256:"+source.treeContentSha256));
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const args=process.argv.slice(2);
    if(args.length!==0&&(args.length!==2||args[0]!=="--origin"))
      throw Error("Usage: node scripts/init-installation.mjs [--origin https://your-host]");
    await initialize(resolve(import.meta.dirname,".."),args[1]||"http://localhost:3000");
    console.log("Created a protected .env for a new Compose installation. Review it locally; do not share it. No services were started.");
  }catch(error){
    console.error(error.code==="EEXIST"?"An environment file already exists. Nothing was overwritten.":error.message);
    process.exitCode=1;
  }
}
