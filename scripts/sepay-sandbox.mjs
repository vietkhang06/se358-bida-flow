// Dedicated local Sandbox. Never reuse the incident database or root .dev.vars.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, lstatSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parseEnv } from "node:util";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../", import.meta.url));
const dir = path.join(root, ".wrangler", "team-sandbox");
const config = path.join(root, "dist/server/wrangler.json");
const vars = path.join(dir, ".dev.vars");
const state = path.join(dir, "state");
const marker = path.join(dir, "schema.json");
const migrations = readdirSync(path.join(root, "drizzle")).filter(n => /^\d+_.*\.sql$/.test(n)).sort();
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_WRITE_LOGS: "false" };
for (const key of Object.keys(env)) {
  if (/^(SEPAY_|PAYMENT_|CLOUDFLARE_|SETUP_CODE)/i.test(key)) delete env[key];
}
function run(...args) {
  const result = spawnSync(process.execPath, [path.join(root, "node_modules/wrangler/bin/wrangler.js"), ...args,
    "--local", "--config", config, "--persist-to", state, "--env-file", vars],
  { cwd: dir, stdio: "inherit", env });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const cfg = JSON.parse(readFileSync(config, "utf8"));
assert(cfg.d1_databases.length === 1 && cfg.d1_databases[0].binding === "DB" && !cfg.d1_databases[0].remote);
assert(migrations.length && !Object.keys(cfg.vars ?? {}).some(k => /^(SEPAY_|PAYMENT_)/.test(k)));
for (const p of [path.dirname(dir), dir, state, vars, marker]) if (existsSync(p)) assert(!lstatSync(p).isSymbolicLink());
if (process.argv[2] === "init") {
  assert(!existsSync(dir), "Sandbox already exists. Preserve its key and state.");
  mkdirSync(dir, {recursive:true});
  writeFileSync(vars, [
    "SEPAY_ENV=sandbox", "SEPAY_AUTO_VERIFIED_APPROVED=false",
    "PAYMENT_SETTINGS_KEY_VERSION=local-v1",
    "PAYMENT_SETTINGS_KEY=" + randomBytes(32).toString("base64"),
    "SETUP_CODE=" + randomBytes(24).toString("hex"), "",
  ].join("\n"), { flag:"wx", mode:0o600 });
  for (const name of migrations) run("d1", "execute", "DB", "--file", path.join(root, "drizzle", name));
  writeFileSync(marker, JSON.stringify(migrations), {flag:"wx"});
} else {
  assert.equal(process.argv[2], "start");
  assert.equal(readFileSync(marker, "utf8"), JSON.stringify(migrations), "Check local schema before starting");
  assert(existsSync(path.join(state, "v3/d1")));
  const values = parseEnv(readFileSync(vars,"utf8"));
  assert(values.SEPAY_ENV === "sandbox" && values.SEPAY_AUTO_VERIFIED_APPROVED === "false" &&
    values.SETUP_CODE && values.PAYMENT_SETTINGS_KEY_VERSION && Buffer.from(values.PAYMENT_SETTINGS_KEY ?? "", "base64").length === 32);
  run("dev", "--ip", "127.0.0.1", "--port", "5190", "--inspector-port", "0");
}
