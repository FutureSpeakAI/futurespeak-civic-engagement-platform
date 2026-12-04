/** Compare installed packages with retained notices; generate CycloneDX inventory. */
import {readFile,readdir,lstat,writeFile} from "node:fs/promises";
import {resolve,sep} from "node:path";
import {createHash} from "node:crypto";
const root=resolve(process.argv[2]||"."),output=process.argv[3]&&resolve(process.argv[3]);
if(!output||output===root||output.startsWith(root+sep))throw Error("Use a new report file outside the checkout");
const hash=b=>createHash("sha256").update(b).digest("hex");
const inventory=JSON.parse(await readFile(resolve(root,"LICENSES/inventory.json"),"utf8"));
const declared=new Map(inventory.packages.map(p=>[p.package,p]));
if(declared.size!==inventory.packages.length)throw Error("Duplicate retained dependency");
const manifest=JSON.parse(await readFile(resolve(root,"PUBLIC-SOURCE-MANIFEST.json"),"utf8"));
const recorded=new Map(manifest.files.map(p=>[p.path,p]));
for(const p of declared.values()){
  if(p.missingLegalText||!p.retainedNotices?.length)throw Error("Missing retained notice: "+p.package);
  for(const n of p.retainedNotices){
    if(!n.file.startsWith("LICENSES/")||!recorded.has(n.file)||recorded.get(n.file).sha256!==n.sha256
      ||hash(await readFile(resolve(root,n.file)))!==n.sha256)throw Error("Retained notice mismatch: "+p.package);
  }
}
const installed=new Map();
const store=resolve(root,"node_modules/.pnpm");
async function inspect(dir){
  const info=await lstat(dir);if(!info.isDirectory()||info.isSymbolicLink())return;
  let p;try{p=JSON.parse(await readFile(resolve(dir,"package.json"),"utf8"));}catch(e){if(e.code==="ENOENT")return;throw e;}
  if(typeof p.name!=="string"||typeof p.version!=="string")throw Error("Installed package identity missing");
  installed.set(p.name+"@"+p.version,{name:p.name,version:p.version,license:typeof p.license==="string"?p.license:null});
}
for(const d of await readdir(store,{withFileTypes:true})){
  if(!d.isDirectory()||d.name==="node_modules")continue;
  const modules=resolve(store,d.name,"node_modules");
  let entries;try{entries=await readdir(modules,{withFileTypes:true});}catch(e){if(e.code==="ENOENT")continue;throw e;}
  for(const item of entries){
    if(!item.isDirectory()||item.isSymbolicLink())continue;
    const dir=resolve(modules,item.name);
    if(item.name.startsWith("@")){for(const sub of await readdir(dir,{withFileTypes:true}))if(sub.isDirectory()&&!sub.isSymbolicLink())await inspect(resolve(dir,sub.name));}
    else await inspect(dir);
  }
}
if(installed.size===0)throw Error("No installed packages observed");
const missing=[],conflicts=[],components=[];
for(const [key,p] of [...installed].sort(([a],[b])=>a<b?-1:a>b?1:0)){
  const notice=declared.get(key);
  if(!notice)missing.push(key);
  else if(p.license&&p.license!==notice.license)conflicts.push({package:key,installed:p.license,retained:notice.license});
  const at=p.name.lastIndexOf("/");
  const group=at>=0?p.name.slice(0,at):undefined,name=at>=0?p.name.slice(at+1):p.name;
  const purl="pkg:npm/"+(group?encodeURIComponent(group)+"/":"")+encodeURIComponent(name)+"@"+encodeURIComponent(p.version);
  components.push({type:"library","bom-ref":purl,...(group?{group}:{}),name,version:p.version,purl,
    ...(notice?.license?{licenses:[{expression:notice.license}]}:{})});
}
const bom={bomFormat:"CycloneDX",specVersion:"1.6",version:1,metadata:{component:{type:"application",name:"FutureSpeak Civic Engagement Platform",
  version:manifest.treeContentSha256},properties:[{name:"futurespeak:scope",value:"Observed Linux pnpm installed component inventory; no dependency graph or OS/browser packages"}]},components};
await writeFile(output,JSON.stringify(bom,null,2)+"\n",{flag:"wx",mode:0o644});
console.log(JSON.stringify({installed:installed.size,retained:declared.size,missing,conflicts,scope:"installed packages only; not a legal opinion"}));
if(missing.length||conflicts.length)process.exitCode=1;
