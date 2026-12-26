import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const base = process.env.BIDAFLOW_TEST_URL;
const state = process.env.BIDAFLOW_LOCAL_D1_STATE;
assert.match(base ?? "", /^http:\/\/127\.0\.0\.1:\d+$/);
assert.ok(state && path.dirname(path.dirname(state)) === path.resolve(tmpdir()) &&
  path.basename(path.dirname(state)).startsWith("bidaflow-wrangler-") && path.basename(state) === "state");
const setupCode = process.env.BIDAFLOW_TEST_SETUP_CODE;
assert.ok(setupCode);
const out = path.resolve("outputs/sepay-local-preflight");
await mkdir(out, { recursive: true });
const browser = await chromium.launch({headless: false});
try {
  const context = await browser.newContext({baseURL:base, serviceWorkers:"block"});
  const errors = [], blocked = [];
  let readiness, blockedFonts = 0;
  await context.route("**/*", route => {
    const {origin, pathname} = new URL(route.request().url());
    if (origin === "https://fonts.googleapis.com" && route.request().resourceType() === "stylesheet") { blockedFonts++; return route.abort(); }
    if (origin !== base || (pathname.startsWith("/api/") && route.request().method() !== "GET" &&
        !["/api/auth/login", "/api/auth/logout", "/api/reservations/expire"].includes(pathname)) || pathname.startsWith("/api/payments/sepay/")) {
      blocked.push("unexpected request"); console.warn("blocked", origin === base ? pathname.split("/").slice(0,3).join("/") : "external", route.request().resourceType());
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on("pageerror", () => errors.push("page error"));
  const api = context.request;
  const status = await api.get("/api/auth/status");
  assert.equal(status.status(),200);
  assert.equal((await status.json()).initialized,false);
  assert.equal((await api.get("/api/payments/availability")).status(),401);
  const identity = "preflight-" + randomUUID() + "@bidaflow.test";
  const password = "Aa!" + randomUUID() + "7";
  const post = (url,data) => api.post(url,{data,headers:{origin:base},maxRedirects:0});
  assert.equal((await post("/api/auth/register",{email:identity,fullName:"QA Sandbox",password,setupCode})).status(),201);
  assert.ok((await post("/api/auth/logout",{})).ok());
  await page.goto("/");
  await page.getByLabel("Email hoặc tên đăng nhập").fill(identity);
  await page.getByLabel("Mật khẩu",{exact:true}).fill(password);
  await page.getByRole("button",{name:"Đăng nhập",exact:true}).click();
  await expect(page.getByRole("button",{name:"Hóa đơn",exact:true}).first()).toBeVisible({timeout:15000});
  console.log("PASS browser login");
  await page.getByRole("button",{name:"Hóa đơn",exact:true}).first().click();
  await expect(page.getByText("Chưa có hóa đơn", {exact:true})).toBeVisible();
  await page.screenshot({path:path.join(out,"invoices.png")});
  await page.goto("/payment-settings");
  const timings = [];
  for(let i=0;i<10;i++){
    const t=Date.now();
    const [settings,availability,app] = await Promise.all(["/api/payments/settings","/api/payments/availability","/api/app"].map(url=>api.get(url)));
    for(const res of [settings,availability,app]) assert.equal(res.status(),200);
    const config = (await settings.json()).data;
    assert.equal(config.environment,"sandbox");
    assert.equal(config.paymentReady,false);
    assert.equal((await availability.json()).data.sepay,false);
    readiness = { environment:config.environment, providerVerified:config.providerVerified, ipnVerified:config.ipnVerified, paymentReady:config.paymentReady, masterKeyStatus:config.runtime.masterKeyStatus };
    timings.push(Date.now()-t);
  }
  await expect(page.locator("h1")).toBeVisible();
  await expect(page.getByText(/Sandbox/i).first()).toBeVisible();
  await page.screenshot({path:path.join(out,"settings.png"),fullPage:true});
  await page.reload();
  await expect(page.locator("h1")).toBeVisible();
  assert.ok((await post("/api/auth/logout",{})).ok());
  assert.equal((await api.get("/api/payments/availability")).status(),401);
  assert.equal(errors.length,0);
  assert.equal(blocked.length,0);
  const summary={mode:"disposable-local-worker",rounds:timings.length,roundMs:timings,pageErrors:errors.length,unexpected:blocked.length,blockedFonts,readiness,release:"BLOCKED"};
  await writeFile(path.join(out,"result.json"),JSON.stringify(summary,null,2));
  console.log("PASS",JSON.stringify(summary));
} finally {await browser.close();}
