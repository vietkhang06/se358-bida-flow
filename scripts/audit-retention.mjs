#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.BIDAFLOW_RETENTION_BOOTSTRAPPED !== "1") {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const child = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--import",
      "./tests/helpers/register-loader.mjs",
      fileURLToPath(import.meta.url),
      ...process.argv.slice(2),
    ],
    {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, BIDAFLOW_RETENTION_BOOTSTRAPPED: "1" },
    },
  );
  process.exit(child.status ?? 1);
}

const { createMockD1 } = await import("../tests/helpers/d1-mock.mjs");
const { setTestDb } = await import("../tests/helpers/cf-mock.mjs");
const { runAuditRetention } = await import("../lib/audit-retention.ts");

function parseArgs(argv) {
  const args = new Set(argv);
  const getValue = (flag) => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : null;
  };
  const daysRaw = getValue("--days") ?? process.env.AUDIT_RETENTION_DAYS;
  const retentionDays = daysRaw ? Number(daysRaw) : NaN;
  const batchRaw = getValue("--batch-size") ?? process.env.AUDIT_RETENTION_BATCH_SIZE;
  const batchSize = batchRaw ? Number(batchRaw) : 200;
  const maxBatchesRaw = getValue("--max-batches") ?? process.env.AUDIT_RETENTION_MAX_BATCHES;
  const maxBatches = maxBatchesRaw ? Number(maxBatchesRaw) : 50;
  const execute = args.has("--execute");
  const confirmDelete = args.has("--confirm-delete");
  const useFixture = args.has("--fixture");
  return { retentionDays, batchSize, maxBatches, execute, confirmDelete, useFixture };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.useFixture) {
    console.error("Refusing to run against non-fixture DB without explicit Worker binding. Use --fixture for local dry-run verification.");
    process.exitCode = 1;
    return;
  }
  const db = createMockD1();
  setTestDb(db);
  try {
    const result = await runAuditRetention({
      retentionDays: opts.retentionDays,
      batchSize: opts.batchSize,
      maxBatches: opts.maxBatches,
      dryRun: !opts.execute,
      confirmDelete: opts.confirmDelete,
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    db._raw.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
