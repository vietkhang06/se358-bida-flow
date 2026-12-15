// Starts an isolated local Wrangler Worker + local D1 instance, applies migration,
// runs a target Node script against its URL, and always cleans up the server & temp state.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const targetScript = process.argv[2];
if (!targetScript) {
  console.error("Usage: node scripts/with-local-wrangler.mjs <script-path>");
  process.exit(1);
}

const port = Number(process.env.BIDAFLOW_LOCAL_PORT ?? 8788);
const baseUrl = `http://127.0.0.1:${port}`;
const setupCode = process.env.BIDAFLOW_TEST_SETUP_CODE ?? "bidaflow-local-qa-setup-code";
const gkTestVars = process.env.BIDAFLOW_GK_RC_UAT === "1" ? {
  SEPAY_ENV: "sandbox",
  SEPAY_MERCHANT_ID: "gk-local-synthetic-merchant",
  SEPAY_MERCHANT_SECRET: crypto.randomUUID(),
  SEPAY_IPN_SECRET: crypto.randomUUID(),
} : {};
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid BIDAFLOW_LOCAL_PORT");
await new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once("error", reject);
  probe.listen(port, "127.0.0.1", () => probe.close(resolve));
});
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bidaflow-wrangler-"));
const persistDir = path.join(tempRoot, "state");
const runtimeDir = path.join(tempRoot, "runtime");
fs.mkdirSync(persistDir, { recursive: true });
fs.mkdirSync(runtimeDir, { recursive: true });

const wranglerBin = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const wranglerConfig = path.join(root, "dist", "server", "wrangler.json");
const migrationDir = path.join(root, "drizzle");
const migrations = fs.readdirSync(migrationDir)
  .filter((name) => /^\d+_.*\.sql$/.test(name))
  .sort()
  .map((name) => path.join(migrationDir, name));

if (!fs.existsSync(wranglerConfig)) {
  console.error("Missing dist/server/wrangler.json. Run `pnpm build` first.");
  process.exit(1);
}
if (migrations.length === 0) {
  console.error(`No migration SQL files found in ${migrationDir}`);
  process.exit(1);
}

const sharedEnv = {
  ...process.env,
  SITES_RUNTIME_ROOT: runtimeDir,
  CLOUDFLARE_CF_FETCH_ENABLED: "false",
  WRANGLER_SEND_METRICS: "false",
  WRANGLER_WRITE_LOGS: "false",
  WRANGLER_LOG_PATH: path.join(runtimeDir, "logs"),
  WRANGLER_REGISTRY_PATH: path.join(runtimeDir, "dev-registry"),
  MINIFLARE_REGISTRY_PATH: path.join(runtimeDir, "registry"),
  XDG_CONFIG_HOME: path.join(runtimeDir, "xdg"),
  SETUP_CODE: setupCode,
  BIDAFLOW_TEST_IPN_SECRET: gkTestVars.SEPAY_IPN_SECRET,
};

function cleanupDir() {
  if (process.env.BIDAFLOW_KEEP_LOCAL_D1 === "1") {
    console.log(`Retained isolated local D1: ${persistDir}`);
    return;
  }
  if (path.dirname(tempRoot) !== path.resolve(os.tmpdir()) || !path.basename(tempRoot).startsWith("bidaflow-wrangler-")) throw new Error("Unsafe temporary state path");
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  } catch {
    // Ignore locked temp handles on Windows exit
  }
}

for (const migrationSql of migrations) {
  const migrate = spawnSync(
    process.execPath,
    [
      wranglerBin,
      "d1",
      "execute",
      "DB",
      "--local",
      "--config",
      wranglerConfig,
      "--persist-to",
      persistDir,
      "--file",
      migrationSql,
    ],
    { cwd: root, env: sharedEnv, encoding: "utf8" },
  );

  if (migrate.status !== 0) {
    console.error(`Local D1 migration failed (${path.basename(migrationSql)}):`, migrate.stdout, migrate.stderr);
    cleanupDir();
    process.exit(migrate.status ?? 1);
  }
}

const worker = spawn(
  process.execPath,
  [
    wranglerBin,
    "dev",
    "--config",
    wranglerConfig,
    "--local",
    "--persist-to",
    persistDir,
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
    "--inspector-port",
    "0",
    "--var",
    `SETUP_CODE:${setupCode}`,
    ...Object.entries(gkTestVars).flatMap(([key, value]) => ["--var", `${key}:${value}`]),
  ],
  { cwd: root, env: sharedEnv, stdio: ["ignore", "pipe", "pipe"] },
);

let workerLogs = "";
for (const stream of [worker.stdout, worker.stderr]) {
  stream.on("data", (chunk) => {
    let redacted = chunk.toString().replaceAll(setupCode, "[REDACTED]");
    for (const value of [gkTestVars.SEPAY_MERCHANT_SECRET, gkTestVars.SEPAY_IPN_SECRET]) {
      if (value) redacted = redacted.replaceAll(value, "[REDACTED]");
    }
    workerLogs = (workerLogs + redacted).slice(-24000);
  });
}

async function waitUntilReady(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (worker.exitCode !== null) {
      throw new Error(`Wrangler exited early (${worker.exitCode}):\n${workerLogs}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/auth/status`, { signal: AbortSignal.timeout(3000) });
      await res.arrayBuffer();
      if (res.status === 200 && workerLogs.includes(`Ready on ${baseUrl}`)) return;
    } catch {
      // Server still booting
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  throw new Error(`Timed out waiting for Wrangler at ${baseUrl}:\n${workerLogs}`);
}

let exitCode = 1;
try {
  await waitUntilReady();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const child = spawn(process.execPath, [path.resolve(root, targetScript)], {
    cwd: root,
    env: {
      ...sharedEnv,
      BIDAFLOW_TEST_URL: baseUrl,
      BIDAFLOW_E2E_URL: baseUrl,
      BIDAFLOW_PERF_URL: baseUrl,
      BIDAFLOW_TEST_SETUP_CODE: setupCode,
      BIDAFLOW_LOCAL_D1_STATE: persistDir,
      BIDAFLOW_LOCAL_D1_CONFIG: wranglerConfig,
    },
    stdio: "inherit",
  });
  exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (status) => resolve(status ?? 1));
  });
} finally {
  if (exitCode !== 0) console.error(`Worker diagnostics:\n${workerLogs}`);
  if (worker.exitCode === null) {
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(worker.pid), "/T", "/F"], { stdio: "ignore" });
    else worker.kill();
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  cleanupDir();
}
process.exit(exitCode);
