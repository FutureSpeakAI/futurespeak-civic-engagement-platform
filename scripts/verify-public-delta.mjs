/** High-confidence credential screen over original source, not exhaustive. */
import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
const root=resolve(process.argv[2]||".");
const manifest=JSON.parse(await readFile(resolve(root,"PUBLIC-SOURCE-MANIFEST.json"),"utf8"));
const patterns=[
  ["private-key",/-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/],
  ["github-token",/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,})\b/],
  ["aws-access-id",/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["live-payment-key",/\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/],
  ["google-api-key",/\bAIza[0-9A-Za-z_-]{35}\b/],
  ["openai-key",/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}\b/],
  ["slack-token",/\bxox[baprs]-[A-Za-z0-9-]{20,}\b/]
];
const found=[];
for(const f of manifest.files){
  if(f.path.startsWith("LICENSES/")||f.path==="dependency-licenses.json")continue;
  const text=await readFile(resolve(root,f.path),"utf8");
  for(const [category,pattern] of patterns)if(pattern.test(text))found.push({path:f.path,category});
  // Runtime installation identity only; project credits, license notices and test
  // definitions are separate from the installed application experience.
  if(/^artifacts\/(?:api-server\/(?:src|migrations)|futurespeak\/(?:src|public))\//.test(f.path)||f.path==="artifacts/futurespeak/index.html"){
    const identity=/(?:blue[\s_-]*hive|bee[\s_-]*cave|futurespeak\.ai)/i;
    // One exact, non-display payment protocol constant is retained for existing
    // processor events and rollback. Do not exempt the file or other occurrences.
    const compatibilityLine="export const PAYMENT_APPLICATION = \"FutureSpeak.AI\";";
    let visibleIdentityText=text;
    if(f.path==="artifacts/api-server/src/platform/payment-application.ts"){
      const lines=text.split("\n");
      if(lines.filter(line=>line===compatibilityLine).length!==1)found.push({path:f.path,category:"payment-protocol-compatibility"});
      visibleIdentityText=lines.filter(line=>line!==compatibilityLine).join("\n");
    }
    if(identity.test(f.path)||identity.test(visibleIdentityText))found.push({path:f.path,category:"installation-identity"});
  }
}
console.log(JSON.stringify({scope:"high-confidence source credential patterns and runtime installation-identity screen; not exhaustive",findings:found}));
if(found.length)process.exitCode=1;
