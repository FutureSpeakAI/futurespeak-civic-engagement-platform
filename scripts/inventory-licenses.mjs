/**
 * Retain the actual installed dependencies' declarations and legal notices.
 * Run inside the pruned release workspace after a frozen install, not against
 * a development workspace containing unrelated artifacts.
 */
import {execFileSync} from "node:child_process";
import {readFile,writeFile,readdir,mkdir,cp} from "node:fs/promises";
import {resolve,relative} from "node:path";
import {createHash} from "node:crypto";

const root=resolve(process.argv.slice(2).find(argument=>!argument.startsWith("--"))||resolve(import.meta.dirname,".."));
const output=resolve(root,"LICENSES");
const declared=JSON.parse(execFileSync("pnpm",["licenses","list","--json"],{cwd:root,encoding:"utf8",maxBuffer:8*1024*1024}));
const reviewed=new Set(["Apache-2.0","MPL-2.0","MIT","OFL-1.1","LGPL-3.0-or-later","Python-2.0","BSD-3-Clause","CC-BY-4.0","ISC","BSD-2-Clause","MIT-0","0BSD","(MIT OR CC0-1.0)","MIT AND ISC","Unlicense"]);
const legalName=/^(licen[cs]e|notice|copying|copyright|ofl|third[-_]party[-_]notices?|authors|patents)([.\-_]|$)/i;
const upstream=process.argv.includes("--resolve-upstream");
const fetched=new Map();
await mkdir(output,{recursive:true});

async function publicText(url){
  if(!fetched.has(url))fetched.set(url,(async()=>{
    const response=await fetch(url,{signal:AbortSignal.timeout(15000)});
    if(!response.ok)return null;
    const text=await response.text();
    if(text.length>1500000)throw Error("Unexpectedly large legal document.");
    return text;
  })());
  return fetched.get(url);
}
async function pinnedNotices(metadata){
  const registryUrl=`https://registry.npmjs.org/${encodeURIComponent(metadata.name)}/${encodeURIComponent(metadata.version)}`;
  const raw=await publicText(registryUrl);
  if(!raw)return [];
  const registry=JSON.parse(raw);
  if(registry.name!==metadata.name||registry.version!==metadata.version)throw Error("Registry version identity mismatch.");
  const repository=registry.repository||metadata.repository;
  const match=String(typeof repository==="string"?repository:repository?.url).match(/github\.com[/:]([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+?)(?:\.git)?$/);
  // Do not silently take a current main-branch license for an older version.
  if(!match)return [];
  const repo=match[1],found=[];
  let ref=/^[a-f0-9]{40}$/i.test(registry.gitHead||"")?registry.gitHead:null;
  const resolution=ref?"registry-git-head":"version-matched-upstream-tag";
  if(!ref){
    for(const tag of [`v${metadata.version}`,`${metadata.name}@${metadata.version}`,metadata.version]){
      const directory=typeof repository==="object"&&repository.directory?repository.directory+"/":"";
      const content=await publicText(`https://raw.githubusercontent.com/${repo}/${encodeURIComponent(tag)}/${directory}package.json`);
      if(!content)continue;
      try{const pkg=JSON.parse(content);if(pkg.name===metadata.name&&pkg.version===metadata.version){ref=tag;break;}}catch{/* not a matching version */}
    }
  }
  if(!ref)return [];
  for(const filename of ["LICENSE","LICENSE.md","LICENSE.txt","license","license.md","COPYING","License"]){
    const url=`https://raw.githubusercontent.com/${repo}/${encodeURIComponent(ref)}/${filename}`;
    const text=await publicText(url);
    if(text){found.push({filename,text,source:url,...(resolution==="registry-git-head"?{commit:ref}:{sourceTag:ref}),resolution,registryVersion:registry.version});break;}
  }
  if(metadata.name.includes("sharp-libvips")){
    for(const filename of ["THIRD-PARTY-NOTICES.md","THIRD-PARTY-NOTICES.txt"]){
      const url=`https://raw.githubusercontent.com/${repo}/${encodeURIComponent(ref)}/${filename}`;
      const text=await publicText(url);
      if(text){found.push({filename,text,source:url,...(resolution==="registry-git-head"?{commit:ref}:{sourceTag:ref}),resolution,registryVersion:registry.version});break;}
    }
  }
  return found;
}

async function legalFiles(directory,depth=0){
  const result=[];
  for(const item of await readdir(directory,{withFileTypes:true})){
    if(item.isFile()&&legalName.test(item.name)&&!/\.(?:js|mjs|cjs|ts|map|wasm)$/i.test(item.name))result.push(resolve(directory,item.name));
    else if(item.isDirectory()&&depth<8&&!["node_modules",".git"].includes(item.name)){
      result.push(...await legalFiles(resolve(directory,item.name),depth+1));
    }
  }
  return result;
}

const inventory=[];
for(const [license,packages]of Object.entries(declared)){
  if(!reviewed.has(license))throw Error(`Unreviewed license declaration: ${license}. Review before distribution.`);
  for(const item of packages){
    for(const packagePath of item.paths){
      const metadata=JSON.parse(await readFile(resolve(packagePath,"package.json"),"utf8"));
      const key=`${metadata.name}@${metadata.version}`;
      if(inventory.some(entry=>entry.package===key))continue;
      const destination=resolve(output,key.replace(/[^a-zA-Z0-9._-]/g,"_"));
      await mkdir(destination,{recursive:true});
      const files=await legalFiles(packagePath);
      const retained=[];
      for(const source of files){
        const local=relative(packagePath,source);
        const target=resolve(destination,local);
        await mkdir(resolve(target,".."),{recursive:true});
        await cp(source,target);
        retained.push({file:relative(root,target),sha256:createHash("sha256").update(await readFile(source)).digest("hex")});
      }
      const originalPackageOmittedLegalText=!retained.length;
      if(originalPackageOmittedLegalText&&upstream){
        for(const notice of await pinnedNotices(metadata)){
          const target=resolve(destination,notice.filename);
          await writeFile(target,notice.text);
          retained.push({file:relative(root,target),sha256:createHash("sha256").update(notice.text).digest("hex"),source:notice.source,...(notice.commit?{sourceCommit:notice.commit}:{}),...(notice.sourceTag?{sourceTag:notice.sourceTag}:{}),resolution:notice.resolution,registryVersion:notice.registryVersion});
        }
      }
      if(!retained.length&&upstream&&/^[A-Za-z0-9.-]+$/.test(license)){
        // The publisher's SPDX declaration is retained; do not fabricate its
        // copyright line or call a reference text a package-supplied notice.
        const url=`https://spdx.org/licenses/${license}.txt`;
        const text=await publicText(url);
        if(text){
          const target=resolve(destination,"DECLARED-SPDX-REFERENCE.txt");
          await writeFile(target,text);
          retained.push({file:relative(root,target),sha256:createHash("sha256").update(text).digest("hex"),source:url,resolution:"canonical-reference-for-publisher-declared-SPDX"});
          for(const filename of ["README.md","Readme.md","readme.md","README","readme"]){
            try{
              const original=await readFile(resolve(packagePath,filename));
              const target=resolve(destination,"ORIGINAL-PACKAGE-README.md");
              await writeFile(target,original);
              retained.push({file:relative(root,target),sha256:createHash("sha256").update(original).digest("hex"),resolution:"original-package-attribution"});
              break;
            }catch(error){if(error.code!=="ENOENT")throw error;}
          }
        }
      }
      // Do not silently invent a license text when the package omitted it.
      // Some platform-only binary wrappers inherit the main package's terms;
      // these are explicitly reported for a documented manual resolution.
      const entry={
        package:key,name:metadata.name,version:metadata.version,license,
        ...(item.author?{author:item.author}:{}),
        ...(item.homepage?{homepage:item.homepage}:{}),
        packageArchive:`https://registry.npmjs.org/${encodeURIComponent(metadata.name)}/-/${metadata.name.split("/").pop()}-${metadata.version}.tgz`,
        retainedNotices:retained,originalPackageOmittedLegalText,missingLegalText:retained.length===0,
      };
      await writeFile(resolve(destination,"declaration.json"),JSON.stringify(entry,null,2)+"\n");
      inventory.push(entry);
    }
  }
}
inventory.sort((a,b)=>a.package.localeCompare(b.package));
const groups=Object.fromEntries([...new Set(inventory.map(item=>item.license))].sort().map(license=>[license,inventory.filter(item=>item.license===license).length]));
await writeFile(resolve(output,"inventory.json"),JSON.stringify({scope:"Actual frozen installed dependencies in the pruned release workspace; not a legal certification",groups,packages:inventory},null,2)+"\n");
await writeFile(resolve(root,"dependency-licenses.json"),JSON.stringify({scope:"Sanitized dependency license inventory",groups,packages:inventory.map(({retainedNotices,missingLegalText,...item})=>({...item,notices:retainedNotices.map(n=>n.file),missingLegalText}))},null,2)+"\n");
await writeFile(resolve(output,"README.md"),`# Dependency notices\n\nThese files preserve actual installed dependency declarations and supplied license/notice texts. Original application code is AGPL-3.0-only; third-party code keeps its own terms. The inventory does not relicense dependencies or claim legal certification.\n\nThe reviewed declaration set contains no noncommercial, field-of-use, proprietary-service or GPL-2.0-only dependency declarations. Apache/BSD/ISC/MIT/0BSD/Python/Unlicense code retains its notices; MPL files retain their file-level terms and source availability; OFL fonts keep their names and license; CC-BY material keeps attribution; LGPL native libraries retain their license, notices and source/build information. This is an engineering compatibility review, not legal advice.\n\nNative sharp/libvips packages include additional component notices and source information. Keep these with binary distributions, preserve replacement/relinking rights, and satisfy source/build obligations for any modified native components. Do not strip their notices when producing containers.\n\nSee inventory.json for package versions, archive/source links and retained-text hashes. A missingLegalText entry requires an explicit resolution before release; it is not a pass.\n`);
const referenceCount=inventory.filter(item=>item.retainedNotices.some(notice=>notice.resolution==="canonical-reference-for-publisher-declared-SPDX")).length;
await writeFile(resolve(output,"README.md"),(await readFile(resolve(output,"README.md"),"utf8"))+
  `\n## Packages without a recognizable standalone legal file\n\n${referenceCount} packages use explicitly labelled canonical SPDX reference texts for their publisher-declared license, together with the original package README and attribution where supplied. These references are not represented as package-supplied notices, and no copyright holder or year has been invented. Other omitted standalone texts were recovered from registry-pinned commits or version-matched upstream tags; the exact resolution and text hash are recorded for each package. Keep the original attribution and review these resolutions when upgrading dependencies.\n`);
const missing=inventory.filter(item=>item.missingLegalText).map(item=>`${item.name}@${item.version}`);
console.log(JSON.stringify({packages:inventory.length,groups,missingLegalText:missing},null,2));
if(missing.length)process.exitCode=2;
