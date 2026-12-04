/** Create a generic corresponding-source archive from the explicit allowlist. */
import {spawnSync} from "node:child_process";
import {resolve} from "node:path";
import {stat,readFile} from "node:fs/promises";
import {parse} from "yaml";
import {writePublicManifest} from "./source-manifest.mjs";
const root=resolve(import.meta.dirname,"..");
const name=`source-bundle-${Date.now()}`;
const exported=spawnSync(process.execPath,[resolve(root,"scripts/prepare-release.mjs"),name],{cwd:root,stdio:"inherit"});
if(exported.status!==0)throw Error("Source allowlist or privacy scan failed.");
const directory=resolve(root,"generated-artifacts",name);
await stat(resolve(directory,"LICENSES/inventory.json"));
// Pruning can need public registry metadata absent from a fresh build cache.
// This runs during source preparation/build, never on application startup.
const pruned=spawnSync("pnpm",["install","--lockfile-only","--ignore-scripts","--prefer-offline"],{cwd:directory,env:{...process.env,CI:"true"},stdio:"inherit"});
if(pruned.status!==0)throw Error("Could not prepare the exported lockfile from its locked dependency graph.");
const verified=parse(await readFile(resolve(root,"pnpm-lock.yaml"),"utf8"));
const exportedLock=parse(await readFile(resolve(directory,"pnpm-lock.yaml"),"utf8"));
const libc=process.report.getReport().header.glibcVersionRuntime?"glibc":"musl";
const excludes=(choices,current)=>Array.isArray(choices)&&(choices.includes(`!${current}`)||choices.some(v=>!v.startsWith("!"))&&!choices.includes(current));
for(const [key,metadata] of Object.entries(exportedLock.packages||{})){
  const previous=verified.packages?.[key];
  if(previous&&JSON.stringify(previous.resolution)===JSON.stringify(metadata.resolution))continue;
  // Removing host-specific "-" overrides must restore other OS/CPU binaries.
  // They are optional and unexecuted here, not new tested runtime dependencies.
  const unavailable=excludes(metadata.os,process.platform)||excludes(metadata.cpu,process.arch)||excludes(metadata.libc,libc);
  const required=Object.values(exportedLock.snapshots||{}).some(snapshot=>Object.entries(snapshot.dependencies||{}).some(([name,version])=>[`${name}@${version}`,version].some(ref=>String(ref).split("(")[0]===key)));
  if(previous||!unavailable||required)throw Error(`Pruning changed an unverified runtime dependency resolution: ${key}`);
}
const archive=resolve(root,"generated-artifacts/futurespeak-source.tar.gz");
const manifest=await writePublicManifest(directory);
const packaged=spawnSync("tar",["--sort=name","--mtime=@0","--owner=0","--group=0","--numeric-owner","--mode=0644","-C",directory,"-czf",archive,"--null","--verbatim-files-from","-T","-"],{cwd:root,stdio:["pipe","inherit","inherit"],input:Buffer.from([...manifest.files.map(f=>f.path),"PUBLIC-SOURCE-MANIFEST.json"].join("\0")+"\0")});
if(packaged.status!==0)throw Error("Source archive creation failed.");
console.log(`Created corresponding-source archive (${(await stat(archive)).size} bytes). This is preparation, not public repository publication.`);
