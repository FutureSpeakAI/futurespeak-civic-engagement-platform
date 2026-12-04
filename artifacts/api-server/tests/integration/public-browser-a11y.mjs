/** Closed-site browser checks against the isolated CI listener only. */
import assert from "node:assert/strict";
import {networkInterfaces} from "node:os";
import {readFile,lstat} from "node:fs/promises";
import {chromium} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {ownsListener} from "../../../../scripts/check-selfhost.mjs";
assert.equal(process.env.GITHUB_ACTIONS,"true");
assert.ok(process.getuid()!==0);
assert.ok(Object.values(networkInterfaces()).flat().every(a=>a?.internal));
assert.equal((await readFile("/proc/self/net/route","utf8")).trim().split("\n").length,1);
const dir=process.env.FIXTURE, pid=Number(process.env.FS_WEB_PID);
assert.ok(dir&&/\/fs-runtime-[A-Za-z0-9]+$/.test(dir));
const st=await lstat(dir);assert.ok(st.isDirectory()&&st.uid===process.getuid()&&(st.mode&0o777)===0o700);
const origin="http://127.0.0.1:3000";
await ownsListener(pid,3000);
const browser=await chromium.launch({headless:true,args:["--disable-background-networking"]});
const failures=[];
try{
  const routes=["/","/account/login","/account/register","/privacy","/accessibility","/membership"];
  for(const width of [1280,320]){
    const context=await browser.newContext({viewport:{width,height:900},reducedMotion:"reduce"});
    await context.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    for(const path of routes){
      const page=await context.newPage();
      try{
        await ownsListener(pid,3000);
        const response=await page.goto(origin+path,{waitUntil:"networkidle"});
        assert.equal(response?.status(),200);
        await page.getByRole("main").waitFor({state:"visible"});
        await page.locator("main h1").first().waitFor({state:"visible"});
        await page.evaluate(()=>document.fonts.ready);
        const result=await new AxeBuilder({page}).withTags(["wcag2a","wcag2aa","wcag21a","wcag21aa"]).analyze();
        const violations=result.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>n.target.join(" "))}));
        const layout=await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
        if(layout.scroll>layout.width+2)failures.push({width,path,rule:"horizontal-overflow",layout});
        if(violations.length)failures.push({width,path,violations});
        if(path==="/"){
          await page.keyboard.press("Tab");
          const focus=await page.evaluate(()=>({text:document.activeElement?.textContent?.trim(),visible:!!document.activeElement?.getBoundingClientRect().width}));
          assert.ok(focus.visible&&focus.text?.includes("Skip to content"),"Keyboard skip link is not first visible focus");
          await page.keyboard.press("Enter");
          assert.equal(await page.evaluate(()=>location.hash),"#main");
        }
        console.log(JSON.stringify({path,width,axeViolations:violations.length,horizontalOverflow:layout.scroll>layout.width+2}));
      }finally{await page.close();}
    }
    await context.close();
  }
  console.log(JSON.stringify({scope:"six closed public routes at desktop and 320px, axe and keyboard",failures}));
  assert.equal(failures.length,0,"Closed public browser acceptance found violations");
}finally{await browser.close();}
