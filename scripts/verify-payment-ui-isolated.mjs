import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
const root = process.cwd();
const require = createRequire(resolve(root,"package.json"));
const { Miniflare } = createRequire(require.resolve("wrangler"))("miniflare");
const config = JSON.parse(readFileSync("dist/server/wrangler.json","utf8"));
const mf = new Miniflare({
  host:"127.0.0.1", port:process.argv.includes("--smoke") ? 5205 : process.argv.includes("--e2e") ? 5204 : 5203, modulesRoot:resolve("dist/server"),
  modules:["index.js",...readdirSync("dist/server",{recursive:true}).filter(n=>/\.(js|mjs)$/.test(n)&&n!=="index.js")].map(n=>({type:"ESModule",path:resolve("dist/server",n)})),
  compatibilityDate:config.compatibility_date,
  compatibilityFlags:config.compatibility_flags,
  assets:{directory:resolve("dist/client"),routerConfig:{has_user_worker:true}},
  d1Databases:{DB:crypto.randomUUID()}, d1Persist:false,
  bindings:{SETUP_CODE:"bidaflow-local-qa-setup-code", PAYMENT_SETTINGS_KEY:btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))), PAYMENT_SETTINGS_KEY_VERSION:"qa-v1"},
});
try {
  const url=(await mf.ready).origin;
  const db=await mf.getD1Database("DB");
  for (const name of readdirSync("drizzle").filter(n=>/^\d+.*\.sql$/.test(n)).sort()) {
    await db.batch(readFileSync(resolve("drizzle",name),"utf8").split("--> statement-breakpoint").filter(s=>s.trim()).map(s=>db.prepare(s)));
  }
  if (process.argv.includes("--smoke")) {
    const { chromium } = require("@playwright/test");
    const browser=await chromium.launch({channel:"msedge",headless:true});
    try {
      const page=await browser.newPage({viewport:{width:390,height:844}});
      page.on("pageerror",error=>console.error("Page error:",error.message));
      page.on("response",response=>{if(response.status()>=400)console.error(response.status(),new URL(response.url()).pathname);});
      await page.goto(url+"/customer-payment",{waitUntil:"domcontentloaded",timeout:12000});
      await page.getByText("Hãy mở màn hình từ hóa đơn tại quầy.").waitFor({timeout:10000});
      await page.goto(url+"/payment-settings",{waitUntil:"domcontentloaded",timeout:12000});
      await page.getByRole("status").waitFor({timeout:10000});
      if (await page.getByRole("button",{name:"Lưu cấu hình"}).count()) throw new Error("Unauthorized settings controls visible");
      console.log("PASS: customer mobile without token, anonymous settings controls denied");
    } finally {await browser.close();}
    process.exitCode=0;
  } else {
  const args=process.argv.includes("--e2e") ? ["scripts/e2e-d1.mjs"] : ["node_modules/@playwright/test/cli.js","test","tests/ux/sepay-payment-dialog.spec.ts","tests/ux/responsive-accessibility.spec.ts","tests/ux/auth-redesign.spec.ts"];
  const filter=process.argv.find(value=>value.startsWith("--grep="));
  if (filter && !process.argv.includes("--e2e")) args.push("--grep",filter.slice(7));
  const child=spawn(process.execPath,args,{
    env:{...process.env,PLAYWRIGHT_BASE_URL:url,PLAYWRIGHT_SKIP_SERVER:"1",BIDAFLOW_E2E_URL:url,BIDAFLOW_PHASE1_HTTP:"1"},stdio:"inherit",
  });
  process.exitCode=await new Promise((done,reject)=>{child.once("error",reject);child.once("exit",code=>done(code??1));});
  }
} finally { await mf.dispose(); }
