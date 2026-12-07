/**
 * Offline operator utility. Never prints key bytes, overwrites a keyring,
 * touches an application DB or changes configuration. Run as service UID.
 */
import {resolve,dirname,sep} from "node:path";
import {readProtectedKeyring,newEvidenceKeyring,writeNewEvidenceKeyring,protectedDirectory} from "../artifacts/api-server/src/platform/restricted-evidence-keyring";
try{
  const [mode,destination,keyId,previous,...extra]=process.argv.slice(2);
  const directory=process.env.RESTRICTED_EVIDENCE_KEY_DIRECTORY;
  if(!directory||!destination||!keyId||extra.length||!["initialize","rotate"].includes(mode)
      ||(mode==="rotate"?!previous:!!previous))throw Error("Invalid keyring command");
  const protectedDir=await protectedDirectory(directory);
  const project=resolve(import.meta.dirname,"..");
  const overlap=(a:string,b:string)=>a===b||a.startsWith(b+sep)||b.startsWith(a+sep);
  if(overlap(protectedDir,project)||dirname(destination)!==protectedDir||(previous&&dirname(previous)!==protectedDir))throw Error("Keyring directory must be outside source");
  const old=previous?await readProtectedKeyring(previous):undefined;
  const next=newEvidenceKeyring(keyId,old);
  try{await writeNewEvidenceKeyring(destination,next);}
  finally{
    for(const key of next.keys.values())key.fill(0);
    if(old)for(const key of old.keys.values())key.fill(0);
  }
  process.stdout.write("Created a protected, non-overwriting keyring candidate. Preserve an independently encrypted copy and switch configuration only during reviewed maintenance.\n");
}catch{
  process.stderr.write("Keyring preparation failed. Check protected directory, key IDs, existing file and operator permissions privately. No keys printed.\n");
  process.exitCode=1;
}
