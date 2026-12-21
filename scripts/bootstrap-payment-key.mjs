import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

if (!process.argv.includes("--local")) throw new Error("Use --local to bootstrap the ignored .dev.vars. Use Cloudflare Secrets for deployed environments.");
const file=fileURLToPath(new URL("../.dev.vars",import.meta.url));
let previous="";
try { previous=readFileSync(file,"utf8"); } catch(error) {if(error.code!=="ENOENT") throw error;}
if (/^\s*PAYMENT_SETTINGS_KEY\s*=/m.test(previous) || /^\s*PAYMENT_SETTINGS_KEY_VERSION\s*=/m.test(previous)) {
  throw new Error("Payment key entries already exist. No changes made; rotation requires an explicit migration procedure.");
}
writeFileSync(file,`${previous.trimEnd()}\nPAYMENT_SETTINGS_KEY=${randomBytes(32).toString("base64")}\nPAYMENT_SETTINGS_KEY_VERSION=local-v1\n`,{mode:0o600});
console.log("Created local master key in ignored .dev.vars. No secret values printed. Back up this file separately from D1.");
