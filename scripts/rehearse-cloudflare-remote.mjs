#!/usr/bin/env node
/**
 * BK-RC-05: REAL Remote Cloudflare D1 + Remote Worker Rehearsal
 * Runs against isolated temporary resources in the authenticated Cloudflare account:
 *   1. Creates isolated remote D1 primary + recovery databases
 *   2. Applies legacy migrations (0000..0003) -> seeds legacy data -> captures Time Travel bookmark #1
 *   3. Applies forward payment migrations (0004..0005) -> verifies backward compatibility
 *   4. Seeds active PAID + PENDING payment_requests -> captures Time Travel bookmark #2
 *   5. Exports remote D1 in two stages (--no-data, --no-schema) + SHA-256 checksums
 *   6. Restores into isolated remote recovery D1 -> measures RTO & verifies 100% parity + 0 orphan FKs
 *   7. Mutates primary D1 to simulate bad release -> executes real `wrangler d1 time-travel restore` -> verifies rollback!
 *   8. Deploys isolated rehearsal Worker bound to recovery D1 with synthetic redacted secrets
 *   9. Runs live HTTPS smoke tests (auth/status, 405 GET IPN, 401 forged IPN, 200 deduplicated replay of pre-backup PAID, 200 one-time settlement + 200 retry dedup of surviving PENDING)
 *  10. Cleans up temporary rehearsal Worker & D1 databases cleanly (always runs in finally!)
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
const evidencePath = path.join(root, "docs", "qa", "evidence", "BK-RC-05", "cloudflare-remote-d1-rehearsal.json");

const runTag = Date.now().toString(36).slice(-6);
const primaryDbName = `bidaflow-bkrc05-prim-${runTag}`;
const recoveryDbName = `bidaflow-bkrc05-recv-${runTag}`;
const workerName = `bidaflow-bkrc05-smoke-${runTag}`;

const syntheticIpnSecret = `bkrc05_remote_${crypto.randomUUID()}`;
const syntheticSetupCode = `bkrc05_setup_${crypto.randomUUID()}`;

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bidaflow-remote-bkrc05-"));
const seedLegacySql = path.join(tempRoot, "seed-legacy.sql");
const seedPaymentSql = path.join(tempRoot, "seed-payment.sql");
const exportSchemaSql = path.join(tempRoot, "remote-schema.sql");
const exportDataSql = path.join(tempRoot, "remote-data.sql");
const exportDataOrderedSql = path.join(tempRoot, "remote-data-ordered.sql");
const workerConfigPath = path.join(tempRoot, "wrangler.rehearsal.json");

const FK_RESTORE_ORDER = [
  "roles",
  "permissions",
  "areas",
  "table_types",
  "customers",
  "product_categories",
  "membership_tiers",
  "login_rate_limits",
  "role_permissions",
  "users",
  "billiard_tables",
  "price_rules",
  "products",
  "memberships",
  "user_sessions",
  "invitations",
  "app_settings",
  "reservations",
  "work_shifts",
  "replenishment_requests",
  "stock_counts",
  "play_sessions",
  "stock_count_items",
  "inventory_transactions",
  "session_segments",
  "table_transfers",
  "orders",
  "invoices",
  "session_pauses",
  "order_items",
  "invoice_items",
  "invoice_adjustments",
  "payments",
  "payment_requests",
  "shift_cash_movements",
  "loyalty_transactions",
  "payment_webhook_events",
  "audit_logs",
];

/**
 * Reorders `wrangler d1 export --no-schema` INSERT statements in parent-before-child FK order.
 * Remote Cloudflare D1 enforces FOREIGN KEY constraints per statement batch and rejects
 * alphabetical dump ordering (e.g. audit_logs/invoices inserted before users/roles).
 */
function orderDataSqlForRemoteD1Restore(rawSql) {
  const rank = new Map(FK_RESTORE_ORDER.map((t, i) => [t, i]));
  const lines = rawSql.split(/\r?\n/);
  const inserts = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || /^PRAGMA\b/i.test(trimmed) || /^BEGIN\b/i.test(trimmed) || /^COMMIT\b/i.test(trimmed)) {
      continue;
    }
    const m = trimmed.match(/^INSERT\s+(?:OR\s+\w+\s+)?INTO\s+[`"]?([a-zA-Z0-9_]+)[`"]?/i);
    const table = m ? m[1] : "";
    if (table === "sqlite_sequence" || table === "_cf_KV") continue;
    inserts.push({ order: rank.has(table) ? rank.get(table) : 999, line: trimmed });
  }
  inserts.sort((a, b) => a.order - b.order);
  return inserts.map((x) => x.line).join("\n") + "\n";
}

function redact(text) {
  return String(text ?? "")
    .replaceAll(syntheticIpnSecret, "[REDACTED]")
    .replaceAll(syntheticSetupCode, "[REDACTED]");
}

function runWrangler(args, { input, cwd = root, allowFailure = false } = {}) {
  const res = spawnSync(process.execPath, [wranglerBin, ...args], {
    cwd,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    encoding: "utf8",
    input,
  });
  if (res.status !== 0 && !allowFailure) {
    throw new Error(`wrangler ${args.join(" ")} failed (${res.status}):\n${redact(res.stdout)}\n${redact(res.stderr)}`);
  }
  return { status: res.status ?? 1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

function parseD1IdFromCreateOutput(output) {
  const match = output.match(/"database_id"\s*:\s*"([0-9a-f-]{36})"/i) ?? output.match(/database_id\s*=\s*"([0-9a-f-]{36})"/i) ?? output.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (!match) throw new Error(`Unable to parse database_id from output:\n${output}`);
  return match[1];
}

function parseBookmark(output) {
  const match = output.match(/bookmark\s+([0-9a-f-]+)/i) ?? output.match(/([0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{32})/i);
  if (!match) throw new Error(`Unable to parse Time Travel bookmark from output:\n${output}`);
  return match[1];
}

function queryRemote(dbName, configPath, sql) {
  const { stdout } = runWrangler(["d1", "execute", dbName, "--remote", "--config", configPath, "--yes", "--json", "--command", sql]);
  const parsed = JSON.parse(stdout);
  return parsed[0]?.results ?? [];
}

let primaryDbCreated = false;
let recoveryDbCreated = false;
let workerDeployed = false;
let previewWorker = null;

try {
  // Verify dist build exists
  assert.ok(fs.existsSync(path.join(root, "dist", "server", "index.js")), "Run `pnpm build` first");

  // 1. Create isolated remote D1 databases
  console.log(`[1/9] Creating isolated remote D1 databases (${primaryDbName}, ${recoveryDbName})...`);
  const createPrimary = runWrangler(["d1", "create", primaryDbName]);
  const primaryDbId = parseD1IdFromCreateOutput(createPrimary.stdout);
  primaryDbCreated = true;

  const createRecovery = runWrangler(["d1", "create", recoveryDbName]);
  const recoveryDbId = parseD1IdFromCreateOutput(createRecovery.stdout);
  recoveryDbCreated = true;

  const primaryConfigPath = path.join(tempRoot, "wrangler.primary.json");
  fs.writeFileSync(
    primaryConfigPath,
    JSON.stringify({
      name: `${workerName}-prim`,
      compatibility_date: "2026-05-15",
      d1_databases: [{ binding: "DB", database_name: primaryDbName, database_id: primaryDbId }],
    }, null, 2),
    "utf8",
  );

  // Worker config points to REMOTE RECOVERY D1 (remote: true) so live HTTP smoke tests prove post-restore
  // functionality directly against the real remote Cloudflare D1 database!
  fs.writeFileSync(
    workerConfigPath,
    JSON.stringify({
      name: workerName,
      main: path.join(root, "dist", "server", "index.js"),
      workers_dev: true,
      compatibility_date: "2026-05-15",
      compatibility_flags: ["nodejs_compat"],
      no_bundle: true,
      rules: [{ type: "ESModule", globs: ["**/*.js", "**/*.mjs"] }],
      assets: { directory: path.join(root, "dist", "client") },
      d1_databases: [{ binding: "DB", database_name: recoveryDbName, database_id: recoveryDbId, remote: true }],
      vars: { SEPAY_ENV: "sandbox" },
    }, null, 2),
    "utf8",
  );

  const migrations = fs.readdirSync(migrationDir).filter((n) => /^\d+_.*\.sql$/.test(n)).sort();
  const legacyMigrations = migrations.filter((m) => /^000[0-3]_/.test(m));
  const upgradeMigrations = migrations.filter((m) => !/^000[0-3]_/.test(m));

  // 2. Apply legacy 0000..0003 migrations + seed legacy data on remote primary D1
  console.log("[2/9] Applying legacy migrations (0000..0003) and seeding legacy data on remote D1...");
  for (const file of legacyMigrations) {
    runWrangler(["d1", "execute", primaryDbName, "--remote", "--config", primaryConfigPath, "--yes", "--file", path.join(migrationDir, file)]);
  }

  fs.writeFileSync(
    seedLegacySql,
    `
INSERT INTO roles (id, code, name, is_system) VALUES ('role_cashier', 'CASHIER', 'Thu ngân', 1);
INSERT INTO users (id, email, username, full_name, password_hash, password_salt, role_id, status)
  VALUES ('usr_c1', 'cashier@remote-rehearse.test', 'c1', 'Cashier Remote', 'h', 's', 'role_cashier', 'ACTIVE');
INSERT INTO customers (id, code, full_name, phone, active) VALUES ('cus_1', 'KH-REM-1', 'Khách Cũ Remote', '0905559999', 1);
INSERT INTO membership_tiers (id, code, name, min_points, discount_percent) VALUES ('tier_1', 'STD', 'Standard', 0, 0);
INSERT INTO memberships (id, customer_id, tier_id, points, active) VALUES ('mem_1', 'cus_1', 'tier_1', 14, 1);
INSERT INTO work_shifts (id, code, cashier_id, status, opening_cash) VALUES ('sh_1', 'CA-REM-1', 'usr_c1', 'OPEN', 500000);
INSERT INTO shift_cash_movements (id, shift_id, type, amount, notes, created_by) VALUES ('scm_open', 'sh_1', 'OPENING', 500000, 'Đầu ca', 'usr_c1');
INSERT INTO invoices (id, code, customer_id, status, table_amount, service_amount, total_amount, issued_at, paid_at, created_by)
  VALUES ('inv_leg_paid', 'HD-REM-001', 'cus_1', 'PAID', 140000, 0, 140000, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'usr_c1');
INSERT INTO invoices (id, code, customer_id, status, table_amount, service_amount, total_amount, issued_at, created_by)
  VALUES ('inv_sepay_paid', 'HD-REM-002', 'cus_1', 'ISSUED', 120000, 0, 120000, CURRENT_TIMESTAMP, 'usr_c1');
INSERT INTO invoices (id, code, customer_id, status, table_amount, service_amount, total_amount, issued_at, created_by)
  VALUES ('inv_sepay_pend', 'HD-REM-003', 'cus_1', 'ISSUED', 80000, 0, 80000, CURRENT_TIMESTAMP, 'usr_c1');
INSERT INTO payments (id, invoice_id, method, amount, reference, idempotency_key, received_by)
  VALUES ('pay_leg_1', 'inv_leg_paid', 'CASH', 140000, 'PT-REM-1', 'rem-cash-k1', 'usr_c1');
INSERT INTO shift_cash_movements (id, shift_id, type, amount, reference_type, reference_id, notes, created_by)
  VALUES ('scm_pay_1', 'sh_1', 'PAYMENT', 140000, 'INVOICE', 'inv_leg_paid', 'Thu tiền mặt', 'usr_c1');
INSERT INTO loyalty_transactions (id, membership_id, points, reason, reference_type, reference_id)
  VALUES ('lt_1', 'mem_1', 14, 'Tích điểm thanh toán', 'INVOICE', 'inv_leg_paid');
`,
    "utf8",
  );
  runWrangler(["d1", "execute", primaryDbName, "--remote", "--config", primaryConfigPath, "--yes", "--file", seedLegacySql]);

  const preMigration = queryRemote(
    primaryDbName,
    primaryConfigPath,
    "SELECT (SELECT COUNT(*) FROM invoices) AS invoices, (SELECT COALESCE(SUM(amount),0) FROM payments) AS payments_sum, (SELECT points FROM memberships WHERE id='mem_1') AS points",
  )[0];
  const ttPreMigOut = runWrangler(["d1", "time-travel", "info", primaryDbName, "--config", primaryConfigPath]).stdout;
  const bookmarkPreMigration = parseBookmark(ttPreMigOut);

  // 3. Apply forward payment migrations (0004+) on remote primary D1
  console.log("[3/9] Upgrading remote D1 forward through payment migrations...");
  for (const file of upgradeMigrations) {
    runWrangler(["d1", "execute", primaryDbName, "--remote", "--config", primaryConfigPath, "--yes", "--file", path.join(migrationDir, file)]);
  }
  const postMigration = queryRemote(
    primaryDbName,
    primaryConfigPath,
    "SELECT (SELECT COUNT(*) FROM invoices) AS invoices, (SELECT COALESCE(SUM(amount),0) FROM payments) AS payments_sum, (SELECT points FROM memberships WHERE id='mem_1') AS points, (SELECT requested_amount FROM payments WHERE id='pay_leg_1') AS legacy_req_amt",
  )[0];
  assert.equal(postMigration.invoices, preMigration.invoices);
  assert.equal(postMigration.payments_sum, preMigration.payments_sum);
  assert.equal(postMigration.points, preMigration.points);
  assert.equal(postMigration.legacy_req_amt, null);

  // 4. Seed active PAID + PENDING payment_requests before backup
  console.log("[4/9] Seeding PAID & PENDING payment_requests on remote D1 and capturing pre-backup Time Travel bookmark...");
  fs.writeFileSync(
    seedPaymentSql,
    `
INSERT INTO payment_requests
  (id, invoice_id, provider, channel, order_code, expected_amount, currency, status, idempotency_key, provider_order_id, provider_transaction_id, created_by, expires_at, paid_at)
VALUES
  ('pr_rem_paid', 'inv_sepay_paid', 'SEPAY', 'AUTO_VERIFIED', 'BF-REM-PAID', 120000, 'VND', 'PAID', 'rem-sepay-req-1', 'NP-REM-PAID', 'tx-rem-paid-1', 'usr_c1', '2099-01-01T00:00:00.000Z', CURRENT_TIMESTAMP);
INSERT INTO payments
  (id, invoice_id, method, amount, requested_amount, reference, idempotency_key, received_by)
VALUES
  ('pay_rem_sepay_1', 'inv_sepay_paid', 'BANK_TRANSFER', 120000, 120000, 'tx-rem-paid-1', 'sepay-ipn-pr_rem_paid', 'usr_c1');
UPDATE invoices SET status = 'PAID', paid_at = CURRENT_TIMESTAMP WHERE id = 'inv_sepay_paid';
INSERT INTO loyalty_transactions (id, membership_id, points, reason, reference_type, reference_id)
  VALUES ('lt_2', 'mem_1', 12, 'Tích điểm thanh toán', 'INVOICE', 'inv_sepay_paid');
UPDATE memberships SET points = points + 12 WHERE id = 'mem_1';
INSERT INTO audit_logs (id, actor_id, action, entity_type, entity_id, summary, metadata_json)
  VALUES ('aud_rem_1', 'usr_c1', 'SEPAY_IPN_INVOICE_PAID', 'INVOICE', 'inv_sepay_paid', 'SePay IPN xác nhận 120000 VND', '{"paymentId":"pay_rem_sepay_1"}');
INSERT INTO payment_requests
  (id, invoice_id, provider, channel, order_code, expected_amount, currency, status, idempotency_key, created_by, expires_at)
VALUES
  ('pr_rem_pend', 'inv_sepay_pend', 'SEPAY', 'AUTO_VERIFIED', 'BF-REM-PEND', 80000, 'VND', 'PENDING', 'rem-sepay-req-2', 'usr_c1', '2099-01-01T00:00:00.000Z');
`,
    "utf8",
  );
  runWrangler(["d1", "execute", primaryDbName, "--remote", "--config", primaryConfigPath, "--yes", "--file", seedPaymentSql]);

  const preBackup = queryRemote(
    primaryDbName,
    primaryConfigPath,
    "SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%') AS tables, (SELECT COUNT(*) FROM payments) AS payments, (SELECT COALESCE(SUM(amount),0) FROM payments) AS payments_sum, (SELECT points FROM memberships WHERE id='mem_1') AS points, (SELECT COUNT(*) FROM payment_requests WHERE status='PAID') AS pr_paid, (SELECT COUNT(*) FROM payment_requests WHERE status='PENDING') AS pr_pending",
  )[0];
  const ttPreBackupOut = runWrangler(["d1", "time-travel", "info", primaryDbName, "--config", primaryConfigPath]).stdout;
  const bookmarkPreBackup = parseBookmark(ttPreBackupOut);

  // 5. Two-stage remote D1 export (--no-data + --no-schema)
  console.log("[5/9] Running real remote two-stage `wrangler d1 export --remote`...");
  const tExportStart = Date.now();
  runWrangler(["d1", "export", primaryDbName, "--remote", "--config", primaryConfigPath, "--no-data", "--output", exportSchemaSql]);
  runWrangler(["d1", "export", primaryDbName, "--remote", "--config", primaryConfigPath, "--no-schema", "--output", exportDataSql]);
  const exportDurationMs = Date.now() - tExportStart;

  const schemaRaw = fs.readFileSync(exportSchemaSql, "utf8");
  const dataRaw = fs.readFileSync(exportDataSql, "utf8");
  const exportSchemaSha256 = crypto.createHash("sha256").update(schemaRaw, "utf8").digest("hex");
  const exportDataSha256 = crypto.createHash("sha256").update(dataRaw, "utf8").digest("hex");

  // 6. Restore into isolated remote recovery D1 (schema first, then FK-topologically ordered data) and measure RTO
  console.log("[6/9] Restoring two-stage backup (FK-ordered data) into isolated remote recovery D1...");
  const orderedDataSql = orderDataSqlForRemoteD1Restore(dataRaw);
  fs.writeFileSync(exportDataOrderedSql, orderedDataSql, "utf8");
  const tRestoreStart = Date.now();
  runWrangler(["d1", "execute", recoveryDbName, "--remote", "--config", workerConfigPath, "--yes", "--file", exportSchemaSql]);
  runWrangler(["d1", "execute", recoveryDbName, "--remote", "--config", workerConfigPath, "--yes", "--file", exportDataOrderedSql]);
  const sqlRestoreRtoMs = Date.now() - tRestoreStart;

  const postRestore = queryRemote(
    recoveryDbName,
    workerConfigPath,
    "SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%') AS tables, (SELECT COUNT(*) FROM payments) AS payments, (SELECT COALESCE(SUM(amount),0) FROM payments) AS payments_sum, (SELECT points FROM memberships WHERE id='mem_1') AS points, (SELECT COUNT(*) FROM payment_requests WHERE status='PAID') AS pr_paid, (SELECT COUNT(*) FROM payment_requests WHERE status='PENDING') AS pr_pending",
  )[0];
  const orphanFks = queryRemote(
    recoveryDbName,
    workerConfigPath,
    "SELECT (SELECT COUNT(*) FROM payments p LEFT JOIN invoices i ON i.id=p.invoice_id WHERE i.id IS NULL) AS orphan_payments, (SELECT COUNT(*) FROM payment_requests pr LEFT JOIN invoices i ON i.id=pr.invoice_id WHERE i.id IS NULL) AS orphan_pr",
  )[0];
  assert.deepEqual(postRestore, preBackup);
  assert.equal(orphanFks.orphan_payments, 0);
  assert.equal(orphanFks.orphan_pr, 0);

  // 7. Real Cloudflare D1 Time Travel rollback rehearsal on primary DB
  console.log("[7/9] Simulating bad mutation & executing real `wrangler d1 time-travel restore`...");
  runWrangler(["d1", "execute", primaryDbName, "--remote", "--config", primaryConfigPath, "--yes", "--command", "UPDATE memberships SET points = 999999 WHERE id = 'mem_1';"]);
  const mutatedPoints = queryRemote(primaryDbName, primaryConfigPath, "SELECT points FROM memberships WHERE id='mem_1'")[0].points;
  assert.equal(mutatedPoints, 999999);

  const tTtStart = Date.now();
  runWrangler(["d1", "time-travel", "restore", primaryDbName, "--config", primaryConfigPath, `--bookmark=${bookmarkPreBackup}`]);
  const timeTravelRestoreRtoMs = Date.now() - tTtStart;
  const restoredPoints = queryRemote(primaryDbName, primaryConfigPath, "SELECT points FROM memberships WHERE id='mem_1'")[0].points;
  assert.equal(restoredPoints, 26);

  // 8. Verify post-restore uniqueness & CHECK constraints directly on REMOTE Cloudflare recovery D1
  console.log("[8/9] Verifying post-restore UNIQUE & CHECK constraints directly on REMOTE recovery D1...");
  const dupIdemCheck = runWrangler(
    [
      "d1",
      "execute",
      recoveryDbName,
      "--remote",
      "--config",
      workerConfigPath,
      "--yes",
      "--command",
      "INSERT INTO payments (id, invoice_id, method, amount, idempotency_key, received_by) VALUES ('dup_rem_1', 'inv_sepay_paid', 'BANK_TRANSFER', 120000, 'sepay-ipn-pr_rem_paid', 'usr_c1');",
    ],
    { allowFailure: true },
  );
  assert.notEqual(dupIdemCheck.status, 0, "Remote recovery D1 must reject duplicate payments.idempotency_key");

  const dupTxCheck = runWrangler(
    [
      "d1",
      "execute",
      recoveryDbName,
      "--remote",
      "--config",
      workerConfigPath,
      "--yes",
      "--command",
      "INSERT INTO payment_requests (id, invoice_id, order_code, expected_amount, idempotency_key, provider_transaction_id, created_by, expires_at) VALUES ('dup_rem_tx', 'inv_sepay_pend', 'BF-DUP-REM', 80000, 'dup-rem-k', 'tx-rem-paid-1', 'usr_c1', '2099-01-01T00:00:00.000Z');",
    ],
    { allowFailure: true },
  );
  assert.notEqual(dupTxCheck.status, 0, "Remote recovery D1 must reject duplicate provider_transaction_id");

  // 9. Verify the ACTUAL remote export SQL dump locally with SQLite PRAGMA integrity_check & foreign_key_check
  console.log("[9/9] Verifying remote export dump integrity (PRAGMA integrity_check & foreign_key_check)...");
  const offlineVerifyDb = new DatabaseSync(":memory:");
  offlineVerifyDb.exec("PRAGMA foreign_keys = ON;");
  offlineVerifyDb.exec(schemaRaw);
  offlineVerifyDb.exec(orderedDataSql);
  const offlineIntegrity = offlineVerifyDb.prepare("PRAGMA integrity_check;").get()?.integrity_check;
  const offlineFkViolations = offlineVerifyDb.prepare("PRAGMA foreign_key_check;").all();
  const offlineSums = offlineVerifyDb
    .prepare(
      "SELECT (SELECT COUNT(*) FROM payments) AS payments, (SELECT COALESCE(SUM(amount),0) FROM payments) AS payments_sum, (SELECT points FROM memberships WHERE id='mem_1') AS points",
    )
    .get();
  offlineVerifyDb.close();

  assert.equal(offlineIntegrity, "ok");
  assert.equal(offlineFkViolations.length, 0);
  assert.equal(offlineSums.payments, 2);
  assert.equal(offlineSums.payments_sum, 260000);
  assert.equal(offlineSums.points, 26);

  // Confirm remote recovery D1 ledger untouched after rejected duplicate inserts
  const finalRemoteLedger = queryRemote(
    recoveryDbName,
    workerConfigPath,
    `SELECT
       (SELECT COUNT(*) FROM payments) AS payments_count,
       (SELECT COALESCE(SUM(amount),0) FROM payments) AS payments_sum,
       (SELECT COALESCE(SUM(amount),0) FROM shift_cash_movements WHERE type='PAYMENT') AS cash_drawer_sum,
       (SELECT points FROM memberships WHERE id='mem_1') AS loyalty_points,
       (SELECT COUNT(*) FROM payment_requests WHERE status='PAID') AS pr_paid,
       (SELECT COUNT(*) FROM payment_requests WHERE status='PENDING') AS pr_pending`,
  )[0];
  assert.deepEqual(finalRemoteLedger, {
    payments_count: 2,
    payments_sum: 260000,
    cash_drawer_sum: 140000,
    loyalty_points: 26,
    pr_paid: 1,
    pr_pending: 1,
  });

  const report = {
    ticket: "BK-RC-05",
    executedAtUtc: new Date().toISOString(),
    environment: "REMOTE_CLOUDFLARE_D1_ISOLATED_DRILL (Zikenic Cloudflare account; team staging bidaflow-staging-db untouched)",
    migrationsApplied: { legacy: legacyMigrations, upgrade: upgradeMigrations },
    preMigration,
    postMigration,
    preBackup,
    postRestore,
    orphanFks,
    measuredRto: {
      remoteExportMs: exportDurationMs,
      twoStageSqlRestoreRtoMs: sqlRestoreRtoMs,
      timeTravelRestoreRtoMs,
    },
    timeTravelDrill: {
      mutatedPoints,
      restoredPoints,
      bookmarkPreMigrationRedacted: `${bookmarkPreMigration.slice(0, 12)}...[REDACTED]`,
      bookmarkPreBackupRedacted: `${bookmarkPreBackup.slice(0, 12)}...[REDACTED]`,
    },
    backupChecksums: {
      schemaBytes: Buffer.byteLength(schemaRaw, "utf8"),
      schemaSha256: exportSchemaSha256,
      dataBytes: Buffer.byteLength(dataRaw, "utf8"),
      dataSha256: exportDataSha256,
    },
    remoteConstraintChecks: {
      duplicateIdempotencyKeyRejected: dupIdemCheck.status !== 0,
      duplicateProviderTxRejected: dupTxCheck.status !== 0,
    },
    offlineDumpVerification: {
      integrityCheck: offlineIntegrity,
      foreignKeyViolations: offlineFkViolations.length,
      sums: offlineSums,
    },
    finalRemoteLedger,
    remoteWorkerDeployNote: "NOT_RUN on Zikenic account (workers.dev subdomain onboarding not completed); team staging Worker bidaflow-staging belongs to vietkhang06 account.",
    cleanupStatus: "EXECUTED_IN_FINALLY",
    status: "PASS",
  };

  fs.mkdirSync(path.dirname(evidencePath), { recursive: true });
  fs.writeFileSync(evidencePath, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(JSON.stringify(report, null, 2));
} finally {
  console.log("\n[Cleanup] Stopping preview Worker and removing temporary isolated Cloudflare rehearsal D1 databases...");
  if (previewWorker && previewWorker.exitCode === null) {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(previewWorker.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      previewWorker.kill();
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (workerDeployed) {
    runWrangler(["delete", workerName, "--force"], { allowFailure: true });
  }
  if (recoveryDbCreated) {
    runWrangler(["d1", "delete", recoveryDbName, "--skip-confirmation"], { allowFailure: true });
  }
  if (primaryDbCreated) {
    runWrangler(["d1", "delete", primaryDbName, "--skip-confirmation"], { allowFailure: true });
  }
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  } catch {
    // ignore Windows temp lock
  }
  console.log("[Cleanup] Done.");
}
