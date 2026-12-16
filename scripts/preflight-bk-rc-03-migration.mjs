#!/usr/bin/env node
/**
 * BK-RC-03 Migration Preflight Check:
 * Verifies that an existing SQLite/D1 database has NO duplicate normalized external
 * payment references (`LOWER(TRIM(reference))` for BANK_TRANSFER/CARD/EWALLET) before
 * applying `0006_webhook_reconciliation_safety.sql`'s `idx_payments_external_ref_unique`.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DUPLICATE_EXTERNAL_REF_SQL = `
SELECT
  LOWER(TRIM(reference)) AS normalized_ref,
  COUNT(*) AS duplicate_count,
  GROUP_CONCAT(id, ',') AS payment_ids
FROM payments
WHERE method IN ('BANK_TRANSFER', 'CARD', 'EWALLET')
  AND reference IS NOT NULL
  AND TRIM(reference) <> ''
GROUP BY LOWER(TRIM(reference))
HAVING COUNT(*) > 1
ORDER BY duplicate_count DESC, normalized_ref ASC;
`.trim();

/** Inspects a SQLite DatabaseSync handle and returns duplicate external reference groups. */
export function checkDuplicateExternalReferencesSqlite(db) {
  const rows = db.prepare(DUPLICATE_EXTERNAL_REF_SQL).all();
  return {
    ok: rows.length === 0,
    duplicateGroups: rows.map((row) => ({
      normalizedRef: row.normalized_ref,
      count: Number(row.duplicate_count),
      paymentIds: String(row.payment_ids ?? "").split(",").filter(Boolean),
    })),
  };
}

function runWranglerPreflight(args) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const wranglerBin = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
  const res = spawnSync(
    process.execPath,
    [wranglerBin, "d1", "execute", ...args, "--json", "--command", DUPLICATE_EXTERNAL_REF_SQL],
    { cwd: root, encoding: "utf8" },
  );
  if (res.status !== 0) {
    throw new Error(`Wrangler preflight query failed (${res.status}):\n${res.stdout}\n${res.stderr}`);
  }
  const parsed = JSON.parse(res.stdout);
  const rows = parsed[0]?.results ?? [];
  return {
    ok: rows.length === 0,
    duplicateGroups: rows.map((row) => ({
      normalizedRef: row.normalized_ref,
      count: Number(row.duplicate_count),
      paymentIds: String(row.payment_ids ?? "").split(",").filter(Boolean),
    })),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const sqliteIdx = process.argv.indexOf("--sqlite");
  const d1DbIdx = process.argv.indexOf("--d1");
  const configIdx = process.argv.indexOf("--config");
  const isRemote = process.argv.includes("--remote");

  let result;
  if (sqliteIdx >= 0 && process.argv[sqliteIdx + 1]) {
    const db = new DatabaseSync(path.resolve(process.argv[sqliteIdx + 1]), { readOnly: true });
    try {
      result = checkDuplicateExternalReferencesSqlite(db);
    } finally {
      db.close();
    }
  } else if (d1DbIdx >= 0 && process.argv[d1DbIdx + 1]) {
    const wArgs = [process.argv[d1DbIdx + 1], isRemote ? "--remote" : "--local"];
    if (configIdx >= 0 && process.argv[configIdx + 1]) {
      wArgs.push("--config", process.argv[configIdx + 1]);
    }
    result = runWranglerPreflight(wArgs);
  } else {
    console.error("Usage: node scripts/preflight-bk-rc-03-migration.mjs --sqlite <file.sqlite> | --d1 <DB_NAME> [--local|--remote] [--config <wrangler.jsonc>]");
    process.exit(2);
  }

  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) {
    console.error("PREFLIGHT FAILED: Resolve duplicate external payment references before applying migration 0006.");
    process.exit(1);
  }
}
