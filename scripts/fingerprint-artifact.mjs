/** Fingerprint only allowlisted source/build/configuration bytes, never runtime secrets. */
import {readFile,readdir,stat} from "node:fs/promises";
import {createHash} from "node:crypto";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
const sha=value=>createHash("sha256").update(value).digest("hex");
export async function fingerprintArtifact(root){
  const tree=async(path,hash=createHash("sha256"))=>{
    for(const name of(await readdir(resolve(root,path))).sort()){
      const file=`${path}/${name}`,info=await stat(resolve(root,file));
      if(info.isDirectory())await tree(file,hash);
      else hash.update(`${file}\0`).update(await readFile(resolve(root,file)));
    }
    return hash;
  };
  const core=createHash("sha256");
  for(const path of ["artifacts/api-server/src","artifacts/api-server/migrations","artifacts/futurespeak/src"])await tree(path,core);
  const configuration={};
  for(const path of ["package.json","pnpm-lock.yaml","pnpm-workspace.yaml","tsconfig.json","tsconfig.base.json","artifacts/api-server/package.json","artifacts/api-server/build.mjs","artifacts/futurespeak/package.json","artifacts/futurespeak/vite.config.ts","Dockerfile","compose.yaml",".env.example"])
    configuration[path]=sha(await readFile(resolve(root,path)));
  const optional=async path=>{try{return sha(await readFile(resolve(root,path)));}catch(e){if(e.code==="ENOENT")return null;throw e;}};
  return {observedAt:new Date().toISOString(),algorithm:"futurespeak-portable-artifact-v2",
    applicationFingerprint:core.digest("hex"),
    migrationFingerprint:(await tree("artifacts/api-server/migrations")).digest("hex"),
    publicSourceAssetsFingerprint:(await tree("artifacts/futurespeak/public")).digest("hex"),
    configuration,configurationFingerprint:sha(JSON.stringify(configuration)),
    lockfileSha256:configuration["pnpm-lock.yaml"],
    apiBundleSha256:await optional("artifacts/api-server/dist/index.mjs"),
    frontendBundleFingerprint:await tree("artifacts/futurespeak/dist/public").then(h=>h.digest("hex")).catch(e=>{if(e.code==="ENOENT")return null;throw e;}),
    correspondingSourceSha256:await optional("generated-artifacts/futurespeak-source.tar.gz"),
    neutralIdentityManifestSha256:await optional("NEUTRAL-IDENTITY-MANIFEST.json"),
    readOnlySmokeHelperSha256:await optional("scripts/check-selfhost.mjs"),
    sourceManifestHelperSha256:await optional("scripts/source-manifest.mjs"),
  };
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))
  console.log(JSON.stringify(await fingerprintArtifact(resolve(process.argv[2]||".")),null,2));
