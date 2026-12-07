/** High-confidence credential screen over original source, not exhaustive. */
import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
const root=resolve(process.argv[2]||".");
const manifest=JSON.parse(await readFile(resolve(root,"PUBLIC-SOURCE-MANIFEST.json"),"utf8"));
const patterns=[
  ["private-key",/-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/],
  ["github-token",/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,})\b/],
  ["aws-access-id",/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["live-payment-key",/\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/]
];
const found=[];
for(const f of manifest.files){
  if(f.path.startsWith("LICENSES/")||f.path==="dependency-licenses.json")continue;
  const text=await readFile(resolve(root,f.path),"utf8");
  for(const [category,pattern] of patterns)if(pattern.test(text))found.push({path:f.path,category});
}
console.log(JSON.stringify({scope:"high-confidence source credential patterns; not exhaustive",findings:found}));
if(found.length)process.exitCode=1;
