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
          assert.equal(await page.evaluate(()=>document.activeElement?.id),"main","Skip link must move keyboard focus to main content");
        }
        console.log(JSON.stringify({path,width,axeViolations:violations.length,horizontalOverflow:layout.scroll>layout.width+2}));
      }finally{await page.close();}
    }
    await context.close();
  }
  // The newly supported owner controls need actual browser/form coverage as
  // well as the HTTP authorization fixture. Only fictional blocked notes are
  // saved here; no readiness approval or opening is performed by this browser.
  const saved=JSON.parse(await readFile(`${dir}/synthetic-session.json`,"utf8"));
  const nextActionNote="Complete actual operator checks before considering a real opening.";
  for(const width of [1280,320]){
    const context=await browser.newContext({viewport:{width,height:900},reducedMotion:"reduce",timezoneId:"UTC"});
    await context.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    await context.addCookies(saved.ownerCookies.map(([name,value])=>({name,value,url:origin})));
    const page=await context.newPage();
    try{
      await ownsListener(pid,3000);
      assert.equal((await page.goto(origin+"/admin/prelaunch",{waitUntil:"networkidle"}))?.status(),200);
      await page.getByTestId("button-record-candidate-security").waitFor({state:"visible"});
      assert.match(await page.getByTestId("text-access-state").innerText(),/Closed/);
      await page.getByTestId("button-opening-date").click();
      await page.getByTestId("form-opening-date").waitFor({state:"visible"});
      const dateChecks=await new AxeBuilder({page}).include('[data-testid="form-opening-date"]').withTags(["wcag2a","wcag2aa","wcag21a","wcag21aa"]).analyze();
      assert.equal(dateChecks.violations.length,0,JSON.stringify(dateChecks.violations.map(row=>row.id)));
      await page.getByTestId("form-opening-date").getByRole("button",{name:"Cancel",exact:true}).click();
      await page.getByTestId("button-record-candidate-security").click();
      const form=page.getByTestId("form-readiness-record");await form.waitFor({state:"visible"});
      await page.getByTestId("select-readiness-status").selectOption("blocked");
      await page.getByTestId("input-readiness-time").fill(new Date(Date.now()-60000).toISOString().slice(0,16));
      await page.getByTestId("input-readiness-evidence").fill("Fictional browser-form test only. Actual production security and human accessibility have not been checked by this synthetic fixture.");
      await page.getByTestId("input-readiness-reference").fill("synthetic-ci://owner-readiness/browser");
      const nextAction=form.getByLabel("Next action",{exact:true});
      if(width===320)assert.equal(await nextAction.inputValue(),nextActionNote,"persisted next action must keep its stable label");
      await nextAction.fill(nextActionNote);
      assert.equal(await form.getByRole("textbox",{name:"Next action",exact:true}).count(),1);
      assert.equal(await page.getByTestId("button-save-readiness").isDisabled(),true);
      await page.getByTestId("checkbox-readiness-attestation").check();
      const result=await new AxeBuilder({page}).include('[data-testid="form-readiness-record"]').withTags(["wcag2a","wcag2aa","wcag21a","wcag21aa"]).analyze();
      assert.equal(result.violations.length,0,JSON.stringify(result.violations.map(row=>row.id)));
      if(width===1280){await page.getByTestId("button-save-readiness").click();await form.waitFor({state:"hidden"});}
      else await form.getByRole("button",{name:"Cancel",exact:true}).click();
      assert.match(await page.getByTestId("text-access-state").innerText(),/Closed/);
      console.log(JSON.stringify({scope:"owner readiness/date forms",width,axeViolations:result.violations.length+dateChecks.violations.length,community:"closed",savedStatus:width===1280?"synthetic blocked note":"no change"}));
    }finally{await context.close();}
  }
  console.log(JSON.stringify({scope:"six closed public routes at desktop and 320px, axe and keyboard",failures}));
  assert.equal(failures.length,0,"Closed public browser acceptance found violations");
}finally{await browser.close();}
