/**
 * Build a new, allowlisted source tree. Never push the workspace's Git history:
 * it can contain installation configuration or private design work.
 */
import {cp,mkdir,readdir,readFile,writeFile,stat} from "node:fs/promises";
import {existsSync} from "node:fs";
import {resolve,relative,basename} from "node:path";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import {writePublicManifest} from "./source-manifest.mjs";
const root=resolve(import.meta.dirname,"..");
if((process.env.DEVELOPMENT_PREVIEW==="true"||existsSync(resolve(root,".local/private/installation.json")))&&
  (!process.env.RELEASE_IDENTITY_MAP||!process.env.RELEASE_FORBIDDEN_TERMS)){
  throw Error("Private installation export requires an explicitly reviewed identity map and forbidden-term scan.");
}
const releaseName=process.argv[2]||"public-release";
if(!/^[a-z0-9-]+$/.test(releaseName))throw Error("Choose a simple release directory name.");
const target=resolve(root,"generated-artifacts",releaseName);
const entries=["artifacts/api-server","artifacts/futurespeak","lib","scripts","docs",".github","package.json","pnpm-lock.yaml","pnpm-workspace.yaml","tsconfig.json","tsconfig.base.json",".gitignore",".dockerignore",".env.example","Dockerfile","compose.yaml","LICENSE","NOTICE.md","README.md","SECURITY.md","CONTRIBUTING.md","GOVERNANCE.md","CODE_OF_CONDUCT.md","CHANGELOG.md"];
if(existsSync(resolve(root,"LICENSES")))entries.push("LICENSES");
if(existsSync(resolve(root,"dependency-licenses.json")))entries.push("dependency-licenses.json");
const forbiddenNames=new Set(["node_modules","dist",".git",".local",".agents","generated-artifacts","private-installation",".cache",".tsbuildinfo","artifact.toml"]);
await mkdir(target,{recursive:true});
// Refuse reuse, rather than leaving stale or private files in an older release.
if((await readdir(target)).length)throw Error("Release destination is not empty. Choose a fresh export directory after inspecting the previous export.");
for(const entry of entries)await cp(resolve(root,entry),resolve(target,entry),{recursive:true,filter:p=>!forbiddenNames.has(basename(p))&&!basename(p).endsWith(".tsbuildinfo")&&(!basename(p).startsWith(".env")||basename(p)===".env.example")});
// Export the direct versions that were actually installed and tested, not a
// fresh resolution of broad catalog ranges. Optional platform variants are
// resolved later, without allowing an unrelated application dependency update.
const listed=spawnSync("pnpm",["list","-r","--depth","0","--json"],{cwd:root,encoding:"utf8",maxBuffer:8*1024*1024});
if(listed.status!==0)throw Error("Could not observe installed workspace dependency versions.");
for(const project of JSON.parse(listed.stdout)){
  const path=resolve(target,relative(root,project.path),"package.json");
  if(!existsSync(path))continue;
  const manifest=JSON.parse(await readFile(path,"utf8"));
  for(const group of ["dependencies","devDependencies","optionalDependencies"]){
    for(const [name,declared] of Object.entries(manifest[group]||{})){
      if(String(declared).startsWith("workspace:"))continue;
      const installed=project[group]?.[name]?.version;
      if(typeof installed!=="string"||!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(installed))throw Error(`Unobserved direct dependency ${name} in ${relative(target,path)}.`);
      manifest[group][name]=installed;
    }
  }
  await writeFile(path,JSON.stringify(manifest,null,2)+"\n");
}
const prohibited=(process.env.RELEASE_FORBIDDEN_TERMS||"").split("|").filter(Boolean).map(v=>v.toLowerCase());
// An installation may supply literal identity substitutions outside the
// allowlist. Never export that private dictionary or use it for secrets.
// Source and transformed hashes make this distinct from byte-identical export.
const substitutions=process.env.RELEASE_IDENTITY_MAP
  ? JSON.parse(await readFile(resolve(root,process.env.RELEASE_IDENTITY_MAP),"utf8")) : [];
if(!Array.isArray(substitutions)||substitutions.some(row=>!Array.isArray(row)||row.length!==2||row.some(s=>typeof s!=="string")||!row[0]))
  throw Error("Identity substitutions must be nonempty literal-string pairs.");
const identityChanges=[];
const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
async function inspect(directory){
  for(const name of await readdir(directory)){
    const path=resolve(directory,name);if((await stat(path)).isDirectory()){await inspect(path);continue;}
    const bytes=await readFile(path);
    let content=bytes.toString("utf8");
    const rel=relative(target,path);
    const legal=rel==="LICENSE"||rel==="NOTICE.md"||rel.startsWith("LICENSES/");
    if(substitutions.length&&!legal&&!bytes.includes(0)&&Buffer.from(content).equals(bytes)){
      const original=content;
      for(const [from,to]of substitutions)content=content.split(from).join(to);
      if(content!==original){
        await writeFile(path,content);
        identityChanges.push({path:relative(target,path),originalSha256:digest(bytes),exportedSha256:digest(content)});
      }
    }
    if(prohibited.some(term=>content.toLowerCase().includes(term)))throw Error(`Private installation text found in release file ${relative(target,path)}. Release stopped.`);
    if(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[A-Z0-9]{16}/.test(content))throw Error(`Potential credential found in ${relative(target,path)}. Release stopped.`);
  }
}
await inspect(target);
await writeFile(resolve(target,"NEUTRAL-IDENTITY-MANIFEST.json"),JSON.stringify({
  format:"futurespeak-neutral-identity-v1",
  explanation:"Explicit installation-identity substitutions only. Original private dictionary and installation records are excluded. These transformed bytes require their own installation/build verification; they are not claimed byte-identical to the configured development application.",
  files:identityChanges,
},null,2)+"\n");
// Replit's sandbox is deliberately not part of this product or its runtime.
const workspace=await readFile(resolve(target,"pnpm-workspace.yaml"),"utf8");
// Workspace-host optimizations must not remove native packages needed by an
// adopter's different operating system, architecture or libc.
await writeFile(resolve(target,"pnpm-workspace.yaml"),workspace.split("\n").filter(line=>!/^  ['"][^'"]+['"]:\s*['"]-['"]\s*$/.test(line)).join("\n"));
await writePublicManifest(target);
console.log("Allowlisted generic source copied and initial content scan passed. Install with pnpm, inventory dependency licenses, test, and inspect a fresh Git history before publication.");
