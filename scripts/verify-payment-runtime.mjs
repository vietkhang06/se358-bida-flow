import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { unstable_getVarsForDev } from "wrangler";

const root=fileURLToPath(new URL("../",import.meta.url));
// Same Wrangler loader used by @cloudflare/vite-plugin for local Worker variables.
const vars=unstable_getVarsForDev(path.join(root,"wrangler.json"),undefined,{},undefined,false);
const bindings=Object.fromEntries(Object.entries(vars).map(([key,entry])=>[key,entry.value]));
const require=createRequire(import.meta.resolve("wrangler"));
const {Miniflare}=require("miniflare");
const probe="bidaflow-runtime-binding-probe";
const mf=new Miniflare({modules:true,compatibilityDate:"2026-05-15",bindings:{...bindings,PAYMENT_RUNTIME_PROBE:probe},
  script:`export default {fetch(request,env){return Response.json({probeLoaded:env.PAYMENT_RUNTIME_PROBE==="${probe}",merchantIdPresent:Boolean(env.SEPAY_MERCHANT_ID?.trim()),merchantSecretPresent:Boolean(env.SEPAY_MERCHANT_SECRET?.trim()),ipnSecretPresent:Boolean(env.SEPAY_IPN_SECRET?.trim()),sandbox:env.SEPAY_ENV==="sandbox"})}}`,
});
try {
  const response=await mf.dispatchFetch("http://localhost/runtime-payment-probe");
  const result=await response.json();
  if(!response.ok || !result.probeLoaded) throw new Error("Worker bindings failed to load.");
  console.log(JSON.stringify({runtime:"workerd",loader:"wrangler.unstable_getVarsForDev",...result}));
} finally {await mf.dispose();}
