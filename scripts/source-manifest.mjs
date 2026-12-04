/** Deterministic inventory of explicitly allowed public text source. No execution. */
import {readFile,writeFile,readdir,lstat} from "node:fs/promises";
import {resolve,relative} from "node:path";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";

export const manifestName="PUBLIC-SOURCE-MANIFEST.json";
const directories=new Set(["artifacts","lib","scripts","docs",".github","LICENSES"]);
const rootFiles=new Set(["package.json","pnpm-lock.yaml","pnpm-workspace.yaml","tsconfig.json","tsconfig.base.json",".gitignore",".dockerignore",".env.example","Dockerfile","compose.yaml","LICENSE","NOTICE.md","README.md","SECURITY.md","CONTRIBUTING.md","GOVERNANCE.md","CODE_OF_CONDUCT.md","CHANGELOG.md","dependency-licenses.json","NEUTRAL-IDENTITY-MANIFEST.json"]);
const generated=new Set(["node_modules","dist",".git",".local",".cache","generated-artifacts",".pnpm-store"]);
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const digest=rows=>sha(rows.map(f=>f.path+"\0"+f.sha256+"\n").join(""));
const compare=(a,b)=>a<b?-1:a>b?1:0;

export async function collectPublicSource(root){
  root=resolve(root);
  const files=[];
  async function walk(dir){
    for(const name of(await readdir(dir)).sort(compare)){
      if(generated.has(name)||name.endsWith(".tsbuildinfo"))continue;
      const path=resolve(dir,name),rel=relative(root,path).split("\\").join("/");
      if(rel===manifestName)continue;
      if(dir===root&&!directories.has(name)&&!rootFiles.has(name))throw Error("Unlisted public root entry: "+name);
      if(name.startsWith(".env")&&rel!==".env.example")throw Error("Environment file is not public source: "+rel);
      if([".agents","private-installation","artifact.toml"].includes(name))throw Error("Private/platform entry: "+rel);
      const info=await lstat(path);
      if(info.isSymbolicLink())throw Error("Symlinks are not allowed: "+rel);
      if(info.isDirectory()){
        if(dir===root&&!directories.has(name))throw Error("Unexpected directory: "+rel);
        if(rel.startsWith("artifacts/")&&!["artifacts/api-server","artifacts/futurespeak"].some(p=>rel===p||rel.startsWith(p+"/")))throw Error("Unexpected artifact: "+rel);
        await walk(path);
      }else{
        if(!info.isFile())throw Error("Nonregular source entry: "+rel);
        const bytes=await readFile(path);
        if(bytes.includes(0)||!Buffer.from(bytes.toString("utf8")).equals(bytes))throw Error("Unreviewed binary: "+rel);
        if(/\.(?:log|dump|sql\.gz|tar|tgz|zip|bak|sqlite|db)$/i.test(name))throw Error("Generated or database file: "+rel);
        files.push({path:rel,bytes:bytes.length,sha256:sha(bytes),mode:"100644"});
      }
    }
  }
  await walk(root);
  files.sort((a,b)=>compare(a.path,b.path));
  const categories={
    application:files.filter(f=>/^(artifacts\/(api-server|futurespeak)\/src|lib\/[^/]+\/src)\//.test(f.path)),
    dependencies:files.filter(f=>/(^|\/)package\.json$|^pnpm-(lock|workspace)\.yaml$/.test(f.path)),
    migrations:files.filter(f=>/^artifacts\/api-server\/migrations\//.test(f.path)),
    configuration:files.filter(f=>/^(Dockerfile|compose\.yaml|\.env\.example|\.dockerignore|\.gitignore)$|(^|\/)(tsconfig[^/]*\.json|(vite|orval|postcss|tailwind)\.config\.[^/]+|build\.mjs)$/.test(f.path)),
    helpers:files.filter(f=>f.path.startsWith("scripts/")),
    assets:files.filter(f=>f.path.startsWith("artifacts/futurespeak/public/")),
  };
  return {format:"neutral-public-source-v2",scope:"Allowlisted public source only; no installation database, credentials, accounts, uploads, test output or inherited Git history.",selfExcluded:[manifestName],fingerprints:Object.fromEntries(Object.entries(categories).map(([k,v])=>[k,{sha256:digest(v),files:v.length}])),treeContentSha256:digest(files),files};
}
export async function writePublicManifest(root){
  const manifest=await collectPublicSource(root);
  await writeFile(resolve(root,manifestName),JSON.stringify(manifest,null,2)+"\n");
  return manifest;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const root=resolve(process.argv[2]||".");
  if(process.argv.includes("--check")){
    const saved=await readFile(resolve(root,manifestName),"utf8");
    if(saved!==JSON.stringify(await collectPublicSource(root),null,2)+"\n")throw Error("Public-source manifest does not match current allowed bytes.");
    console.log("Public-source manifest matches.");
  }else{
    const manifest=await writePublicManifest(root);
    console.log(JSON.stringify({files:manifest.files.length+1,treeContentSha256:manifest.treeContentSha256}));
  }
}
