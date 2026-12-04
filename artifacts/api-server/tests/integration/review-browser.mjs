/** Render the exact built SPA at the real fixture origin. Only static asset
 * requests are fulfilled from the checked build; all /api calls use the actual
 * isolated authenticated server. No mocked authorization or API responses.
 */
import assert from "node:assert/strict";
import {chromium} from "@playwright/test";
import {readFile,lstat} from "node:fs/promises";
import {join,resolve} from "node:path";
import {networkInterfaces} from "node:os";
import {ownsListener} from "../../../../scripts/check-selfhost.mjs";
export async function withReviewBrowser(jar,path,fn){
  assert.equal(process.env.GITHUB_ACTIONS,"true");
  assert.equal(process.env.NODE_ENV,"test");
  assert.equal(process.env.ELIGIBILITY_SYNTHETIC_FIXTURE,"disposable-unix");
  assert.ok(Object.values(networkInterfaces()).flat().every(a=>a?.internal));
  assert.equal((await readFile("/proc/self/net/route","utf8")).trim().split("\n").length,1);
  const fixture=process.env.FIXTURE, pid=Number(process.env.FS_WEB_PID);
  assert.ok(fixture&&/^\/tmp\/fs-elig-[A-Za-z0-9]+$/.test(fixture));
  const info=await lstat(fixture);
  assert.equal(info.uid,process.getuid());assert.equal(info.mode&0o777,0o700);
  await ownsListener(pid,3000);
  const origin="http://127.0.0.1:3000";
  assert.ok(/^\/(?:admin|account)\/eligibility(?:\?id=[a-f0-9-]{36})?$/.test(path));
  const root=resolve(process.env.WORKSPACE,"artifacts/futurespeak/dist/public");
  const browser=await chromium.launch({headless:true,args:["--disable-background-networking"]});
  try{
    const context=await browser.newContext({viewport:{width:900,height:900},reducedMotion:"reduce"});
    await context.addCookies([...jar].map(([name,value])=>({name,value,url:origin})));
    await context.route("**/*",async route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname.startsWith("/api/"))return route.continue();
      if(route.request().resourceType()==="document"&&/^\/(?:admin|account)\/eligibility$/.test(url.pathname))
        return route.fulfill({path:join(root,"index.html"),contentType:"text/html"});
      if(/^\/(?:assets\/)?[A-Za-z0-9_.-]+$/.test(url.pathname)){
        const file=resolve(root,"."+url.pathname);
        if(file.startsWith(root+"/")){try{return await route.fulfill({path:file});}catch{/* missing optional static asset */}}
      }
      return route.fulfill({status:404,body:""});
    });
    const page=await context.newPage();
    await page.goto(origin+path,{waitUntil:"domcontentloaded"});
    await fn(page);
    await context.close();
  }finally{await browser.close();}
}
