import test, {beforeEach,afterEach} from "node:test";
import assert from "node:assert/strict";
import {setupTestEnvironment,createJsonRequest} from "./helpers/test-fixture.mjs";
import {env} from "./helpers/cf-mock.mjs";
import * as settingsRoute from "../app/api/payments/settings/route.ts";
import * as verifyRoute from "../app/api/payments/settings/verify/route.ts";
import * as displayRoute from "../app/api/payments/display/route.ts";
import * as imageRoute from "../app/api/images/route.ts";
import * as imageDetail from "../app/api/images/[id]/route.ts";
import * as thumbnailRoute from "../app/api/images/[id]/thumbnail/route.ts";
import {effectiveSettings} from "../lib/payment-settings.ts";
import * as billingRoute from "../app/api/billing/checkout/route.ts";
import * as availabilityRoute from "../app/api/payments/availability/route.ts";
import * as reconcileRoute from "../app/api/payments/sepay/reconcile/route.ts";
import * as checkoutRoute from "../app/api/payments/sepay/checkout/route.ts";
import * as ipnRoute from "../app/api/payments/sepay/ipn/route.ts";
import {isolatedD1} from "./helpers/isolated-d1.mjs";
import {setTestDb} from "./helpers/cf-mock.mjs";

let f; let originalFetch;
const base="http://localhost:3000";
const credentials={merchantId:"unit-merchant",merchantSecret:"unit-merchant-secret",ipnSecret:"unit-ipn-secret",payeeAccount:"123456789",payeeBank:"TEST"};
const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=","base64");
beforeEach(async()=>{
  f=await setupTestEnvironment(); originalFetch=globalThis.fetch;
  for(const key of Object.keys(env)) if(key.startsWith("SEPAY_") || key.startsWith("PAYMENT_SETTINGS")) delete env[key];
  env.PAYMENT_SETTINGS_KEY=Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");
  env.PAYMENT_SETTINGS_KEY_VERSION="unit-v1";
  env.SEPAY_PUBLIC_BASE_URL="https://staging.example.com";
  await f.db.prepare("INSERT INTO invoices(id,code,status,total_amount,created_by) VALUES ('vk_bill','VK-001','ISSUED',100000,'usr_cashier')").run();
});
afterEach(()=>{globalThis.fetch=originalFetch;for(const key of Object.keys(env))if(key.startsWith("SEPAY_")||key.startsWith("PAYMENT_SETTINGS"))delete env[key];delete env.BUCKET;});
const save=(data,cookie=f.adminCookie)=>settingsRoute.PUT(createJsonRequest(`${base}/api/payments/settings`,"PUT",data,cookie));
const read=(cookie=f.adminCookie)=>settingsRoute.GET(createJsonRequest(`${base}/api/payments/settings`,"GET",null,cookie));
async function mint(invoiceId="vk_bill") {
  const r=await displayRoute.POST(createJsonRequest(`${base}/api/payments/display`,"POST",{invoiceId},f.cashierCookie));assert.equal(r.status,200);return(await r.json()).data.token;
}
const view=(token,query="")=>displayRoute.GET(new Request(`${base}/api/payments/display${query}`,{headers:{authorization:`Bearer ${token}`}}));
const upload=(purpose="BANK_QR",bytes=png,mime="image/png",cookie=f.adminCookie,extra="")=>imageRoute.POST(new Request(`${base}/api/images?purpose=${purpose}${extra}`,{method:"POST",headers:{origin:base,cookie,"content-type":mime},body:bytes}));
const ctx=id=>({params:Promise.resolve({id})});

test("settings enforce ADMIN despite broad manager permissions, session auth and Origin",async()=>{
  for(const cookie of [f.managerCookie,f.cashierCookie,f.serviceCookie,f.warehouseCookie]) {assert.equal((await save({expectedVersion:0},cookie)).status,403);assert.equal((await read(cookie)).status,403);}
  assert.equal((await read("")).status,401);
  const req=createJsonRequest(`${base}/api/payments/settings`,"PUT",{expectedVersion:0},f.adminCookie);req.headers.set("origin","https://evil.invalid");assert.equal((await settingsRoute.PUT(req)).status,403);
  await f.db.prepare("UPDATE user_sessions SET expires_at='2000-01-01' WHERE user_id='usr_admin'").run();
  assert.equal((await read()).status,401);
});
test("AES-GCM settings preserve secrets, mask API output, reject stale versions and fail closed",async()=>{
  assert.equal((await save({expectedVersion:0,...credentials})).status,200);
  const row=await f.db.prepare("SELECT * FROM payment_configuration_versions").first();
  assert.equal(JSON.stringify(row).includes(credentials.merchantSecret),false);assert.equal(JSON.stringify(row).includes(credentials.ipnSecret),false);
  const text=await(await read()).text();for(const v of Object.values(credentials)) if(v!="TEST")assert.equal(text.includes(v),false);
  assert.equal((await save({expectedVersion:1,bank:{name:"Unit bank"},merchantSecret:""})).status,200);
  assert.equal((await effectiveSettings()).settings.merchantSecret,credentials.merchantSecret);
  assert.equal((await save({expectedVersion:1})).status,409);
  delete env.PAYMENT_SETTINGS_KEY;assert.equal((await read()).status,503);
});
test("tampered ciphertext never falls back to environment credentials",async()=>{
  await save({expectedVersion:0,...credentials});
  env.SEPAY_MERCHANT_ID="env-merchant";env.SEPAY_MERCHANT_SECRET="env-secret";
  await f.db.prepare("UPDATE payment_configuration_versions SET ciphertext='invalid'").run();
  assert.equal((await read()).status,503);
});
test("environment is an atomic credential source and never hybridizes a missing secret",async()=>{
  await save({expectedVersion:0,...credentials});
  env.SEPAY_MERCHANT_ID="env-merchant";
  const value=await effectiveSettings();assert.equal(value.source,"ENVIRONMENT");assert.equal(value.settings.merchantSecret,"");assert.equal(value.settings.ipnSecret,"");
});
test("configuration update is blocked by in-flight requests and live customer displays",async()=>{
  await save({expectedVersion:0,...credentials});
  await f.db.prepare("INSERT INTO payment_requests(id,invoice_id,provider,channel,order_code,expected_amount,currency,status,idempotency_key,created_by,expires_at) VALUES ('vk_req','vk_bill','SEPAY','AUTO_VERIFIED','VK-PENDING',100000,'VND','PENDING','vk-key','usr_cashier','2099-01-01')").run();
  assert.equal((await save({expectedVersion:1,merchantSecret:"replacement"})).status,409);
  await f.db.prepare("UPDATE payment_requests SET status='CANCELLED'").run();await mint();
  assert.equal((await save({expectedVersion:1,merchantSecret:"replacement"})).status,409);
});
test("provider verification reports missing/rejected credentials and network failure separately, without mutation",async()=>{
  const invoke=()=>verifyRoute.POST(createJsonRequest(`${base}/api/payments/settings/verify`,"POST",{},f.adminCookie));
  assert.equal((await invoke()).status,503);await save({expectedVersion:0,...credentials});
  globalThis.fetch=async(url,options)=>{assert.match(url,/\/v1\/order\?/);assert.equal(options.method,undefined);assert.equal(options.redirect,"manual");assert.equal(new Headers(options.headers).get("content-type"),"application/json");return new Response(null,{status:401});};
  assert.equal((await(await invoke()).json()).code,"PROVIDER_CREDENTIALS_REJECTED");
  globalThis.fetch=async(_url,options)=>{assert.equal(options.redirect,"manual");return new Response(null,{status:302,headers:{Location:"https://other.example/"}});};
  const redirect=await invoke();assert.equal(redirect.status,502);assert.equal((await redirect.json()).code,"PROVIDER_REDIRECT_REJECTED");
  globalThis.fetch=async()=>new Response(null,{status:200});
  const verified=await invoke();assert.equal(verified.status,200);assert.equal((await verified.json()).code,"PROVIDER_VERIFIED");
  globalThis.fetch=async()=>{throw new TypeError("network");};assert.equal((await(await invoke()).json()).code,"PROVIDER_NETWORK_UNCERTAIN");
  assert.equal((await f.db.prepare("SELECT COUNT(*) AS n FROM payments").first()).n,0);
});
test("customer display is invoice scoped, minimal, expiring, revocable and cannot update status",async()=>{
  const token=await mint();const data=(await(await view(token,"?invoiceId=another-invoice")).json()).data;
  assert.equal(data.invoiceCode,"VK-001");assert.equal(data.amountDue,100000);assert.equal(data.paymentStatus,"UNPAID");
  assert.deepEqual(Object.keys(data).sort(),["invoiceCode","amountDue","paymentAmount","bank","transferReference","paymentStatus"].sort());
  assert.equal((await view("vk_bill")).status,401);
  assert.equal((await settingsRoute.PUT(createJsonRequest(`${base}/api/payments/settings`,"PUT",{expectedVersion:0},""))).status,401);
  await f.db.prepare("UPDATE payment_display_sessions SET expires_at=0").run();assert.equal((await view(token)).status,401);
  const fresh=await mint();assert.equal((await displayRoute.DELETE(createJsonRequest(`${base}/api/payments/display`,"DELETE",{invoiceId:"vk_bill"},f.cashierCookie))).status,204);assert.equal((await view(fresh)).status,401);
});
test("upload validates signatures, MIME, bounds and authorization; stored QR can only be displayed by scoped access",async()=>{
  assert.equal((await upload("BANK_QR",png,"image/png",f.managerCookie)).status,403);
  for(const [bytes,mime] of [[Buffer.from("<svg onload=alert(1) />"),"image/svg+xml"],[png,"image/jpeg"],[png.subarray(0,25),"image/png"]])assert.equal((await upload("BANK_QR",bytes,mime)).status,400);
  assert.equal((await upload("BANK_QR",Buffer.alloc(262145))).status,413);
  const r=await upload();assert.equal(r.status,201);const {id}= (await r.json()).data;
  assert.equal((await imageDetail.GET(new Request(`${base}/api/images/${id}`),ctx(id))).status,401);
  assert.equal((await imageDetail.GET(createJsonRequest(`${base}/api/images/${id}`,"GET",null,f.serviceCookie),ctx(id))).status,403);
  assert.equal((await save({expectedVersion:0,bank:{name:"Bank",code:"B",accountNumber:"1234",accountHolder:"Unit",qrImageId:id,active:true}})).status,200);
  const token=await mint();const image=await view(token,"?image=1");assert.equal(image.status,200);assert.deepEqual(Buffer.from(await image.arrayBuffer()),png);
  assert.equal((await imageDetail.DELETE(createJsonRequest(`${base}/api/images/${id}`,"DELETE",null,f.adminCookie),ctx(id))).status,409);
});
test("failed product image replacement preserves previous image and prevents foreign target overwrite",async()=>{
  await f.db.prepare("INSERT INTO product_categories(id,code,name) VALUES('vk_cat','VK-CAT','Unit')").run();
  await f.db.prepare("INSERT INTO products(id,code,name,category_id,kind,unit,sale_price) VALUES('vk_product','VK-P','Unit','vk_cat','PRODUCT','unit',1000)").run();
  const first=await upload("PRODUCT",png,"image/png",f.warehouseCookie,"&productId=vk_product");assert.equal(first.status,201);const asset=(await first.json()).data;
  assert.equal((await upload("PRODUCT",Buffer.from("bad"),"image/png",f.warehouseCookie,`&productId=vk_product&replaceId=${asset.id}`)).status,400);
  assert.equal((await imageDetail.GET(createJsonRequest(`${base}/api/images/${asset.id}`,"GET",null,f.warehouseCookie),ctx(asset.id))).status,200);
  assert.equal((await upload("PRODUCT",png,"image/png",f.warehouseCookie,"&productId=../unknown")).status,404);
});
test("cashier manual bank transfer requires own OPEN shift, preserves partial balance, idempotency and drawer",async()=>{
  const pay=(key="vk-pay",amount=40000,reference="VK-REF-001",cookie=f.cashierCookie)=>f.actionRoute.POST(createJsonRequest(`${base}/api/action`,"POST",{action:"invoice.pay",payload:{invoiceId:"vk_bill",method:"BANK_TRANSFER",amount,reference,externalConfirmed:true,recordingMode:"MANUAL_EXTERNAL",idempotencyKey:key}},cookie));
  assert.equal((await pay()).status,400);
  await f.db.prepare("INSERT INTO work_shifts(id,code,cashier_id,status) VALUES('other','OTHER','usr_admin','OPEN')").run();assert.equal((await pay()).status,400);
  await f.db.prepare("INSERT INTO work_shifts(id,code,cashier_id,status) VALUES('own','OWN','usr_cashier','OPEN')").run();
  assert.equal((await pay()).status,200);assert.equal((await pay()).status,200);
  assert.equal((await f.db.prepare("SELECT status FROM invoices WHERE id='vk_bill'").first()).status,"ISSUED");
  assert.equal((await pay("over",70000,"VK-OVER")).status,400);
  assert.equal((await pay("dup",10000)).status,409);
  assert.equal((await pay("unauth",10000,"VK-UNAUTH",f.serviceCookie)).status,403);
  await f.db.prepare("UPDATE work_shifts SET status='CLOSED' WHERE id='own'").run();assert.equal((await pay()).status,200);assert.equal((await pay("closed",60000,"VK-CLOSED")).status,400);
  await f.db.prepare("UPDATE work_shifts SET status='OPEN' WHERE id='own'").run();assert.equal((await pay("final",60000,"VK-FINAL")).status,200);
  assert.equal((await f.db.prepare("SELECT status FROM invoices WHERE id='vk_bill'").first()).status,"PAID");
  assert.equal((await f.db.prepare("SELECT COUNT(*) AS n FROM shift_cash_movements WHERE type='PAYMENT'").first()).n,0);
});
test("production without approval cannot issue checkout, while an invoice without SePay stays usable", async () => {
  await save({expectedVersion:0,...credentials,environment:"production"});
  const available = await availabilityRoute.GET(createJsonRequest(base+"/api/payments/availability","GET",null,f.cashierCookie));
  assert.equal((await available.json()).data.sepay,false);
  const call = (route, name) => route.POST(createJsonRequest(base+"/api/payments/sepay/"+name,"POST",
    {invoiceId:"vk_bill",amount:100000,idempotencyKey:"blocked-prod"},f.cashierCookie));
  assert.equal((await call(checkoutRoute,"checkout")).status,403);
  assert.equal((await f.db.prepare("SELECT COUNT(*) n FROM payment_requests").first()).n,0);
  const result = await call(reconcileRoute,"reconcile");
  assert.equal(result.status,200);
  assert.equal((await result.json()).data.requestCount,0);
});

test("checkout only replays an active request on the same configuration", async () => {
  await save({expectedVersion:0,...credentials,environment:"sandbox"});
  const issue = () => checkoutRoute.POST(createJsonRequest(base+"/api/payments/sepay/checkout","POST",
    {invoiceId:"vk_bill",amount:100000,idempotencyKey:"reuse"},f.cashierCookie));
  assert.equal((await issue()).status,200);
  assert.equal((await issue()).status,200);
  for (const change of ["configuration_version=0", "configuration_version=1, expires_at='2001-01-01'", "expires_at='2099-01-01', status='REVIEW'"]) {
    await f.db.prepare("UPDATE payment_requests SET "+change+" WHERE idempotency_key='reuse'").run();
    assert.equal((await issue()).status,409,change);
  }
  assert.equal((await f.db.prepare("SELECT COUNT(*) n FROM payment_requests").first()).n,1);
});

test("invalid configured callback cannot silently fall back to the request host", async () => {
  await save({expectedVersion:0,...credentials,environment:"sandbox"});
  env.SEPAY_PUBLIC_BASE_URL="invalid-url";
  const response=await checkoutRoute.POST(createJsonRequest("https://fixture.example.com/api/payments/sepay/checkout","POST",
    {invoiceId:"vk_bill",amount:100000,idempotencyKey:"bad-base"},f.cashierCookie));
  assert.equal(response.status,503);
  assert.equal((await f.db.prepare("SELECT COUNT(*) n FROM payment_requests").first()).n,0);
});

test("production database configuration cannot bypass the explicit auto-verification approval gate",async()=>{
  assert.equal((await save({expectedVersion:0,...credentials,environment:"production"})).status,200);
  env.SEPAY_AUTO_VERIFIED_APPROVED="true";
  const init=await checkoutRoute.POST(createJsonRequest(`${base}/api/payments/sepay/checkout`,"POST",{invoiceId:"vk_bill",amount:100000,idempotencyKey:"db-production"},f.cashierCookie));
  delete env.SEPAY_AUTO_VERIFIED_APPROVED;
  assert.equal((await reconcileRoute.POST(createJsonRequest(base+"/api/payments/sepay/reconcile","POST",{invoiceId:"vk_bill"},f.cashierCookie))).status,403);
  assert.equal(init.status,200);const pr=(await init.json()).data.paymentRequest;
  const ipn=await ipnRoute.POST(new Request(`${base}/api/payments/sepay/ipn`,{method:"POST",headers:{"content-type":"application/json","x-secret-key":credentials.ipnSecret},body:JSON.stringify({notification_type:"ORDER_PAID",timestamp:Math.floor(Date.now()/1000),merchant:credentials.merchantId,payee_account:credentials.payeeAccount,payee_bank:credentials.payeeBank,order:{order_invoice_number:pr.orderCode,order_currency:"VND",order_amount:100000},transaction:{id:"VK-PROD-TX",transaction_status:"APPROVED",transaction_amount:100000}})}));
  assert.equal(ipn.status,200);assert.equal((await ipn.json()).status,"REVIEW");assert.equal((await f.db.prepare("SELECT COUNT(*) AS n FROM payments").first()).n,0);
});
test("checkout recovers a CLOSED session and concurrent/retried requests return one invoice",async()=>{
  await f.db.prepare("INSERT INTO areas(id,code,name) VALUES('vk_area','VK-A','Unit')").run();
  await f.db.prepare("INSERT INTO table_types(id,code,name,base_hourly_rate) VALUES('vk_type','VK-T','Unit',50000)").run();
  await f.db.prepare("INSERT INTO billiard_tables(id,code,name,area_id,table_type_id,status) VALUES('vk_table','VK-TBL','Unit','vk_area','vk_type','AVAILABLE')").run();
  await f.db.prepare("INSERT INTO play_sessions(id,code,table_id,opened_by,status,started_at,ended_at,table_amount) VALUES('vk_session','VK-S','vk_table','usr_cashier','CLOSED',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,50000)").run();
  const invoke=()=>billingRoute.POST(createJsonRequest(`${base}/api/billing/checkout`,"POST",{sessionId:"vk_session"},f.cashierCookie));
  const [a,b]=await Promise.all([invoke(),invoke()]);assert.equal(a.status,200);assert.equal(b.status,200);
  const first=(await a.json()).data;assert.deepEqual((await b.json()).data,first);assert.equal(first.sessionId,"vk_session");
  assert.equal((await f.db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE session_id='vk_session' AND status<>'CANCELLED'").first()).n,1);
  assert.equal((await f.db.prepare("SELECT status FROM invoices WHERE id=?").bind(first.invoiceId).first()).status,"ISSUED");
  const denied=await billingRoute.POST(createJsonRequest(`${base}/api/billing/checkout`,"POST",{sessionId:"vk_session"},f.serviceCookie));assert.equal(denied.status,403);
});
test("persistent real D1 retains encrypted settings and image bytes after worker restart",async()=>{
  const isolated=await isolatedD1();
  try {
    f=await setupTestEnvironment(isolated.db);
    const image=await upload();assert.equal(image.status,201);const asset=(await image.json()).data;
    assert.equal((await save({expectedVersion:0,...credentials,bank:{qrImageId:asset.id}})).status,200);
    const db=await isolated.restart();setTestDb(db);
    const current=await effectiveSettings();assert.equal(current.settings.merchantSecret,credentials.merchantSecret);
    const response=await imageDetail.GET(createJsonRequest(`${base}/api/images/${asset.id}`,"GET",null,f.adminCookie),ctx(asset.id));assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),png);
    assert.equal((await db.prepare("PRAGMA foreign_key_check").all()).results.length,0);
    // D1 disallows PRAGMA integrity_check; the SQLite migration/restore rehearsal runs it directly.
  } finally {await isolated.dispose();}
});
test("concurrent SePay checkout retries share one request and configuration cannot change underneath it",async()=>{
  await save({expectedVersion:0,...credentials});
  const init=()=>checkoutRoute.POST(createJsonRequest(`${base}/api/payments/sepay/checkout`,"POST",{invoiceId:"vk_bill",amount:40000,idempotencyKey:"vk-concurrent"},f.cashierCookie));
  const responses=await Promise.all([init(),init(),init()]);for(const response of responses)assert.equal(response.status,200);
  const ids=await Promise.all(responses.map(async r=>(await r.json()).data.paymentRequest.id));assert.equal(new Set(ids).size,1);
  assert.equal((await f.db.prepare("SELECT COUNT(*) AS n FROM payment_requests").first()).n,1);
  assert.equal((await save({expectedVersion:1,merchantSecret:"replacement"})).status,409);
});
test("thumbnail replacement is authorized, bounded and persisted independently of the original",async()=>{
  const asset=(await(await upload()).json()).data;
  const request=(cookie=f.adminCookie,body=png)=>new Request(`${base}/api/images/${asset.id}/thumbnail`,{method:"PUT",headers:{origin:base,cookie,"content-type":"image/png"},body});
  assert.equal((await thumbnailRoute.PUT(request(f.cashierCookie),ctx(asset.id))).status,403);
  assert.equal((await thumbnailRoute.PUT(request(),ctx(asset.id))).status,200);
  assert.equal((await thumbnailRoute.PUT(request(f.adminCookie,Buffer.from("invalid")),ctx(asset.id))).status,400);
  const response=await imageDetail.GET(createJsonRequest(`${base}/api/images/${asset.id}?variant=thumbnail`,"GET",null,f.adminCookie),ctx(asset.id));
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),png);
});
test("R2 upload failure retains previous product image and records a durable cleanup intent",async()=>{
  await f.db.prepare("INSERT INTO products(id,code,name,kind,unit,sale_price) VALUES('vk_r2_product','VK-R2','Unit','PRODUCT','unit',1000)").run();
  const first=await upload("PRODUCT",png,"image/png",f.warehouseCookie,"&productId=vk_r2_product");assert.equal(first.status,201);const asset=(await first.json()).data;
  env.BUCKET={async put(){throw new Error("controlled storage failure");}};
  const replace=await upload("PRODUCT",png,"image/png",f.warehouseCookie,`&productId=vk_r2_product&replaceId=${asset.id}`);assert.equal(replace.status,500);
  assert.equal((await f.db.prepare("SELECT COUNT(*) AS n FROM image_assets WHERE id=? AND deleted_at IS NULL").bind(asset.id).first()).n,1);
  assert.equal((await f.db.prepare("SELECT COUNT(*) AS n FROM image_cleanup_queue").first()).n,1);
});
test("a shift closing between lookup and capture prevents manual payment atomically",async()=>{
  await f.db.prepare("INSERT INTO work_shifts(id,code,cashier_id,status) VALUES('vk_race_shift','VK-RACE','usr_cashier','OPEN')").run();
  const batch=f.db.batch.bind(f.db);
  f.db.batch=async statements=>{await f.db.prepare("UPDATE work_shifts SET status='CLOSED' WHERE id='vk_race_shift'").run();return batch(statements);};
  const response=await f.actionRoute.POST(createJsonRequest(`${base}/api/action`,"POST",{action:"invoice.pay",payload:{invoiceId:"vk_bill",method:"BANK_TRANSFER",amount:40000,reference:"VK-SHIFT-RACE",idempotencyKey:"vk-shift-race",recordingMode:"MANUAL_EXTERNAL",externalConfirmed:true}},f.cashierCookie));
  assert.equal(response.status,409);assert.equal((await f.db.prepare("SELECT COUNT(*) AS n FROM payments").first()).n,0);
});
test("split and merge reject unconfirmed discount allocation without changing money or items",async()=>{
  await f.db.prepare("INSERT INTO invoice_items(id,invoice_id,source_type,description,quantity,unit_price,amount) VALUES('vk_line1','vk_bill','TABLE','Unit 1',1,50000,50000),('vk_line2','vk_bill','TABLE','Unit 2',1,50000,50000)").run();
  await f.db.prepare("INSERT INTO invoice_adjustments(id,invoice_id,type,description,amount,approved_by) VALUES('vk_discount','vk_bill','DISCOUNT','Unit',1000,'usr_admin')").run();
  await f.db.prepare("INSERT INTO invoices(id,code,status,total_amount,created_by) VALUES('vk_target','VK-TARGET','ISSUED',10000,'usr_cashier')").run();
  const call=(action,payload)=>f.actionRoute.POST(createJsonRequest(`${base}/api/action`,"POST",{action,payload},f.cashierCookie));
  assert.equal((await call("invoice.split",{invoiceId:"vk_bill",itemIds:["vk_line1"]})).status,409);
  assert.equal((await call("invoice.merge",{targetInvoiceId:"vk_target",sourceInvoiceIds:["vk_bill"]})).status,409);
  assert.equal((await f.db.prepare("SELECT COUNT(*) AS n FROM invoice_items WHERE invoice_id='vk_bill'").first()).n,2);
  assert.equal((await f.db.prepare("SELECT total_amount FROM invoices WHERE id='vk_bill'").first()).total_amount,100000);
});
test("legacy schema reports unavailable persistence while retaining deterministic missing-credential checkout",async()=>{
  f.db._raw.exec("DROP TABLE payment_configuration_versions");
  const response=await read();assert.equal(response.status,200);assert.equal((await response.json()).data.schemaReady,false);
  const init=await checkoutRoute.POST(createJsonRequest(`${base}/api/payments/sepay/checkout`,"POST",{invoiceId:"vk_bill",idempotencyKey:"vk-legacy"},f.cashierCookie));assert.equal(init.status,503);assert.equal((await init.json()).code,"SEPAY_NOT_CONFIGURED");
  assert.equal((await save({expectedVersion:0,...credentials})).status,503);
});
test("saving without a master key fails closed and creates no credential row",async()=>{
  delete env.PAYMENT_SETTINGS_KEY;
  assert.equal((await save({expectedVersion:0,...credentials})).status,503);
  assert.equal((await f.db.prepare("SELECT COUNT(*) AS n FROM payment_configuration_versions").first()).n,0);
});
