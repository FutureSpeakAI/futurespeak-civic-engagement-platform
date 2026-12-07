/** Build an exact, deterministic public source archive, not an installation export. */
import {readFile,writeFile,mkdtemp,mkdir,lstat,rm} from "node:fs/promises";
import {resolve,dirname,sep} from "node:path";
import {tmpdir} from "node:os";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {collectPublicSource,manifestName} from "./source-manifest.mjs";
const digest=b=>createHash("sha256").update(b).digest("hex");
const run=(cmd,args,options={})=>{
  const result=spawnSync(cmd,args,{...options,encoding:"utf8",maxBuffer:16*1024*1024});
  if(result.status!==0)throw Error(cmd+" did not complete");
  return result.stdout;
};
const root=resolve(process.argv[2]||".");
const output=process.argv[3]&&resolve(process.argv[3]);
if(!output||output===root||output.startsWith(root+sep))throw Error("Choose a new output file outside the checkout");
const manifest=await collectPublicSource(root);
const saved=await readFile(resolve(root,manifestName),"utf8");
if(saved!==JSON.stringify(manifest,null,2)+"\n")throw Error("Source manifest mismatch");
if((await lstat(dirname(output))).isSymbolicLink())throw Error("Output directory must not be a symlink");
const paths=[...manifest.files.map(f=>f.path),manifestName].sort();
const names=Buffer.from(paths.join("\0")+"\0");
const scratch=await mkdtemp(resolve(tmpdir(),"fcep-source-"));
try{
  const first=resolve(scratch,"source.tar.gz"),second=resolve(scratch,"repeat.tar.gz");
  const make=target=>run("tar",["--sort=name","--mtime=@0","--owner=0","--group=0","--numeric-owner","--mode=0644","-C",root,"-czf",target,"--null","--verbatim-files-from","-T","-"],{input:names});
  make(first);make(second);
  const a=await readFile(first),b=await readFile(second);
  if(!a.equals(b))throw Error("Source archive is not deterministic");
  const listed=run("tar",["-tzf",first]).trimEnd().split("\n");
  if(JSON.stringify(listed)!==JSON.stringify(paths))throw Error("Archive member set mismatch");
  const extracted=resolve(scratch,"verify");await mkdir(extracted,{mode:0o700});
  // Only extract the archive just constructed from the verified allowlist.
  run("tar",["--no-same-owner","-xzf",first,"-C",extracted]);
  const check=await collectPublicSource(extracted);
  if(JSON.stringify(check)!==JSON.stringify(manifest)||await readFile(resolve(extracted,manifestName),"utf8")!==saved)
    throw Error("Extracted source bytes do not match");
  for(const path of paths){
    const s=await lstat(resolve(extracted,path));if(!s.isFile()||(s.mode&0o777)!==0o644)throw Error("Archive mode mismatch");
  }
  await writeFile(output,a,{flag:"wx",mode:0o644});
  console.log(JSON.stringify({scope:"Exact checked public source, no runtime data",files:paths.length,treeContentSha256:manifest.treeContentSha256,archiveSha256:digest(a),bytes:a.length}));
}finally{await rm(scratch,{recursive:true,force:true});}
