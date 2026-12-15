#!/usr/bin/env node
/**
 * BK-RC-05: Real Local Wrangler D1 Migration, Backup (`wrangler d1 export --local`),
 * Isolated Recovery Restore, and Integrity Verification Rehearsal.
 * Uses isolated temporary `--cwd` directories (since `wrangler d1 export --local` reads
 * `<cwd>/.wrangler/state` and does not accept `--persist-to`).
 * NEVER touches remote staging/production D1.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wranglerBin = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const migrationDir = path.join(root, "drizzle");
const evidencePath = path.join(root, "docs", "qa", "evidence", "BK-RC-05", "wrangler-local-d1-rehearsal.json");

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bidaflow-bkrc05-wrangler-"));
const primaryCwd = path.join(tempRoot, "primary-cwd");
const restoredCwd = path.join(tempRoot, "restored-cwd");
const runtimeDir = path.join(tempRoot, "runtime");
const seedLegacySqlPath = path.join(tempRoot, "seed-legacy.sql");
const seedPaymentSqlPath = path.join(tempRoot, "seed-payment.sql");
const exportSchemaSqlPath = path.join(tempRoot, "d1-export-schema.sql");
const exportDataSqlPath = path.join(tempRoot, "d1-export-data.sql");

for (const dir of [primaryCwd, restoredCwd, runtimeDir]) {
  fs.mkdirSync(dir, { recursive: true });
}

const wranglerConfigObj = {
  name: "bidaflow-bkrc05-rehearsal",
  compatibility_date: "2026-05-15",
  d1_databases: [
    {
      binding: "DB",
      database_name: "bidaflow-rehearsal-local",
      database_id: "00000000-0000-0000-0000-000000000005",
    },
  ],
};
fs.writeFileSync(path.join(primaryCwd, "wrangler.json"), JSON.stringify(wranglerConfigObj, null, 2), "utf8");
fs.writeFileSync(path.join(restoredCwd, "wrangler.json"), JSON.stringify(wranglerConfigObj, null, 2), "utf8");

const sharedEnv = {
  ...process.env,
  CLOUDFLARE_CF_FETCH_ENABLED: "false",
  WRANGLER_SEND_METRICS: "false",
  WRANGLER_WRITE_LOGS: "false",
  WRANGLER_LOG_PATH: path.join(runtimeDir, "logs"),
  WRANGLER_REGISTRY_PATH: path.join(runtimeDir, "dev-registry"),
  MINIFLARE_REGISTRY_PATH: path.join(runtimeDir, "registry"),
  XDG_CONFIG_HOME: path.join(runtimeDir, "xdg"),
};

function runWrangler(workDir, args) {
  const res = spawnSync(process.execPath, [wranglerBin, ...args], {
    cwd: workDir,
    env: sharedEnv,
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(`wrangler ${args.join(" ")} failed (exit ${res.status}):\n${res.stdout}\n${res.stderr}`);
  }
  return res.stdout;
}

function queryLocalJson(workDir, sql) {
  const out = runWrangler(workDir, ["d1", "execute", "DB", "--local", "--json", "--command", sql]);
  const parsed = JSON.parse(out);
  return parsed[0]?.results ?? [];
}

try {
  const migrations = fs
    .readdirSync(migrationDir)
    .filter((name) => /^\d+_.*\.sql$/.test(name))
    .sort();
  const legacyMigrations = migrations.filter((m) => /^000[0-3]_/.test(m));
  const upgradeMigrations = migrations.filter((m) => !/^000[0-3]_/.test(m));

  // 1. Apply legacy migrations 0000..0003 on primary local D1
  for (const file of legacyMigrations) {
    runWrangler(primaryCwd, ["d1", "execute", "DB", "--local", "--file", path.join(migrationDir, file)]);
  }

  // 2. Seed pre-existing legacy data
  fs.writeFileSync(
    seedLegacySqlPath,
    `
INSERT INTO roles (id, code, name, is_system) VALUES ('role_cashier', 'CASHIER', 'Thu ngân', 1);
INSERT INTO users (id, email, username, full_name, password_hash, password_salt, role_id, status)
  VALUES ('usr_c1', 'cashier@rehearse.local', 'c1', 'Cashier One', 'h', 's', 'role_cashier', 'ACTIVE');
INSERT INTO customers (id, code, full_name, phone, active) VALUES ('cus_1', 'KH-01', 'Khách Cũ', '0905550001', 1);
INSERT INTO membership_tiers (id, code, name, min_points, discount_percent) VALUES ('tier_1', 'STD', 'Standard', 0, 0);
INSERT INTO memberships (id, customer_id, tier_id, points, active) VALUES ('mem_1', 'cus_1', 'tier_1', 15, 1);
INSERT INTO invoices (id, code, customer_id, status, table_amount, service_amount, total_amount, issued_at, paid_at, created_by)
  VALUES ('inv_old_paid', 'HD-OLD-1', 'cus_1', 'PAID', 150000, 0, 150000, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'usr_c1');
INSERT INTO invoices (id, code, customer_id, status, table_amount, service_amount, total_amount, issued_at, created_by)
  VALUES ('inv_live_pending', 'HD-LIVE-2', 'cus_1', 'ISSUED', 90000, 0, 90000, CURRENT_TIMESTAMP, 'usr_c1');
INSERT INTO payments (id, invoice_id, method, amount, reference, idempotency_key, received_by)
  VALUES ('pay_old_1', 'inv_old_paid', 'CASH', 150000, 'PT-OLD-1', 'old-cash-k1', 'usr_c1');
`,
    "utf8",
  );
  runWrangler(primaryCwd, ["d1", "execute", "DB", "--local", "--file", seedLegacySqlPath]);

  const preMigrationSums = queryLocalJson(
    primaryCwd,
    "SELECT (SELECT COUNT(*) FROM invoices) AS invoices, (SELECT COALESCE(SUM(amount),0) FROM payments) AS payments_sum, (SELECT points FROM memberships WHERE id='mem_1') AS points",
  )[0];

  // 3. Forward-apply payment/webhook migrations (0004+)
  for (const file of upgradeMigrations) {
    runWrangler(primaryCwd, ["d1", "execute", "DB", "--local", "--file", path.join(migrationDir, file)]);
  }

  const postMigrationSums = queryLocalJson(
    primaryCwd,
    "SELECT (SELECT COUNT(*) FROM invoices) AS invoices, (SELECT COALESCE(SUM(amount),0) FROM payments) AS payments_sum, (SELECT points FROM memberships WHERE id='mem_1') AS points, (SELECT requested_amount FROM payments WHERE id='pay_old_1') AS legacy_req_amt",
  )[0];
  assert.equal(postMigrationSums.invoices, preMigrationSums.invoices);
  assert.equal(postMigrationSums.payments_sum, preMigrationSums.payments_sum);
  assert.equal(postMigrationSums.points, preMigrationSums.points);
  assert.equal(postMigrationSums.legacy_req_amt, null);

  // 4. Seed active PENDING payment_request before export
  fs.writeFileSync(
    seedPaymentSqlPath,
    `
INSERT INTO payment_requests (id, invoice_id, provider, channel, order_code, expected_amount, currency, status, idempotency_key, created_by, expires_at)
VALUES ('pr_w_pending', 'inv_live_pending', 'SEPAY', 'AUTO_VERIFIED', 'BF-WRANGLER-PEND', 90000, 'VND', 'PENDING', 'wrangler-idem-1', 'usr_c1', '2099-01-01T00:00:00.000Z');
`,
    "utf8",
  );
  runWrangler(primaryCwd, ["d1", "execute", "DB", "--local", "--file", seedPaymentSqlPath]);

  const preExport = queryLocalJson(
    primaryCwd,
    "SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%') AS tables, (SELECT COUNT(*) FROM payments) AS payments, (SELECT COALESCE(SUM(amount),0) FROM payments) AS payments_sum, (SELECT status FROM payment_requests WHERE id='pr_w_pending') AS pr_status",
  )[0];

  // 5. Real `wrangler d1 export --local` split into schema (--no-data) + data (--no-schema)
  // NOTE: Combined D1 export interleaves CREATE TABLE + INSERT alphabetically, which fails on
  // FK references to later tables (e.g. invoices -> users) during fresh restore. Two-stage
  // schema-then-data export/restore guarantees deterministic FK-safe recovery on D1.
  runWrangler(primaryCwd, ["d1", "export", "DB", "--local", "--no-data", "--output", exportSchemaSqlPath]);
  runWrangler(primaryCwd, ["d1", "export", "DB", "--local", "--no-schema", "--output", exportDataSqlPath]);
  const exportSchemaSql = fs.readFileSync(exportSchemaSqlPath, "utf8");
  const exportDataSql = fs.readFileSync(exportDataSqlPath, "utf8");
  const exportSchemaSha256 = crypto.createHash("sha256").update(exportSchemaSql, "utf8").digest("hex");
  const exportDataSha256 = crypto.createHash("sha256").update(exportDataSql, "utf8").digest("hex");

  // 6. Restore exported schema first, then data into completely separate local D1 recovery directory
  runWrangler(restoredCwd, ["d1", "execute", "DB", "--local", "--file", exportSchemaSqlPath]);
  runWrangler(restoredCwd, ["d1", "execute", "DB", "--local", "--file", exportDataSqlPath]);

  const postRestore = queryLocalJson(
    restoredCwd,
    "SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%') AS tables, (SELECT COUNT(*) FROM payments) AS payments, (SELECT COALESCE(SUM(amount),0) FROM payments) AS payments_sum, (SELECT status FROM payment_requests WHERE id='pr_w_pending') AS pr_status",
  )[0];
  const orphanFkCounts = queryLocalJson(
    restoredCwd,
    `SELECT
       (SELECT COUNT(*) FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id WHERE i.id IS NULL) AS orphan_payments,
       (SELECT COUNT(*) FROM payment_requests pr LEFT JOIN invoices i ON i.id = pr.invoice_id WHERE i.id IS NULL) AS orphan_payment_requests`,
  )[0];

  // Cloudflare D1's SQLite authorizer blocks PRAGMA integrity_check via `wrangler d1 execute` (SQLITE_AUTH),
  // so verify PRAGMA integrity_check & foreign_key_check directly against the restored local D1 SQLite file.
  const d1Dir = path.join(restoredCwd, ".wrangler", "state", "v3", "d1", "miniflare-D1DatabaseObject");
  const sqliteFile = fs.readdirSync(d1Dir).find((name) => name.endsWith(".sqlite"));
  assert.ok(sqliteFile, "Expected restored Miniflare D1 SQLite database file");
  const sqliteDb = new DatabaseSync(path.join(d1Dir, sqliteFile), { readOnly: true });
  let integrityCheck;
  let fkViolations;
  try {
    integrityCheck = sqliteDb.prepare("PRAGMA integrity_check;").get()?.integrity_check;
    fkViolations = sqliteDb.prepare("PRAGMA foreign_key_check;").all();
  } finally {
    sqliteDb.close();
  }

  assert.deepEqual(postRestore, preExport);
  assert.equal(orphanFkCounts.orphan_payments, 0);
  assert.equal(orphanFkCounts.orphan_payment_requests, 0);
  assert.equal(integrityCheck, "ok");
  assert.equal(fkViolations.length, 0);

  const report = {
    ticket: "BK-RC-05",
    environment: "D1_LOCAL (wrangler d1 execute + wrangler d1 export --no-data/--no-schema + isolated restore)",
    migrationsApplied: { legacy: legacyMigrations, upgrade: upgradeMigrations },
    preMigrationSums,
    postMigrationSums,
    preExport,
    postRestore,
    orphanFkCounts,
    exportSchemaBytes: Buffer.byteLength(exportSchemaSql, "utf8"),
    exportSchemaSha256,
    exportDataBytes: Buffer.byteLength(exportDataSql, "utf8"),
    exportDataSha256,
    integrityCheck,
    foreignKeyViolations: fkViolations.length,
    status: "PASS",
  };

  fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
  fs.writeFileSync(evidencePath, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(JSON.stringify(report, null, 2));
} finally {
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  } catch {
    // ignore Windows file lock
  }
}
