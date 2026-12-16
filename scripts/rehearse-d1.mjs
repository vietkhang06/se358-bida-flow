#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function sha256String(content) {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

function collectManifest(db) {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name);
  const indexes = db
    .prepare("SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY name")
    .all()
    .map((r) => r.name);

  const countOf = (tableName) =>
    tables.includes(tableName) ? Number(db.prepare(`SELECT COUNT(*) AS n FROM ${tableName}`).get()?.n ?? 0) : null;
  const sumOf = (tableName, expr) =>
    tables.includes(tableName) ? Number(db.prepare(`SELECT COALESCE(SUM(${expr}), 0) AS s FROM ${tableName}`).get()?.s ?? 0) : null;

  const paymentRequestStatuses = tables.includes("payment_requests")
    ? Object.fromEntries(
        db
          .prepare("SELECT status, COUNT(*) AS n FROM payment_requests GROUP BY status ORDER BY status")
          .all()
          .map((r) => [r.status, Number(r.n)]),
      )
    : null;

  return {
    tableCount: tables.length,
    indexCount: indexes.length,
    indexes,
    rowCounts: {
      areas: countOf("areas"),
      billiard_tables: countOf("billiard_tables"),
      products: countOf("products"),
      customers: countOf("customers"),
      memberships: countOf("memberships"),
      invoices: countOf("invoices"),
      payments: countOf("payments"),
      work_shifts: countOf("work_shifts"),
      shift_cash_movements: countOf("shift_cash_movements"),
      loyalty_transactions: countOf("loyalty_transactions"),
      payment_requests: countOf("payment_requests"),
      payment_webhook_events: countOf("payment_webhook_events"),
      audit_logs: countOf("audit_logs"),
    },
    financialSums: {
      invoicesTotal: sumOf("invoices", "total_amount"),
      paymentsTotal: sumOf("payments", "amount"),
      cashDrawerPaymentsTotal: tables.includes("shift_cash_movements")
        ? Number(db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM shift_cash_movements WHERE type = 'PAYMENT'").get()?.s ?? 0)
        : null,
      loyaltyPointsTotal: sumOf("memberships", "points"),
    },
    paymentRequestStatuses,
  };
}

function exportSqliteToSql(db, tables) {
  const dumpLines = [];
  dumpLines.push("PRAGMA foreign_keys=OFF;");
  dumpLines.push("BEGIN TRANSACTION;");

  for (const table of tables) {
    const tableDef = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name = ?").get(table.name);
    if (tableDef?.sql) dumpLines.push(`${tableDef.sql};`);

    const rows = db.prepare(`SELECT * FROM ${table.name}`).all();
    for (const row of rows) {
      const cols = Object.keys(row);
      const vals = cols.map((c) => {
        const v = row[c];
        if (v === null || v === undefined) return "NULL";
        if (typeof v === "number") return v;
        return `'${String(v).replace(/'/g, "''")}'`;
      });
      dumpLines.push(`INSERT INTO ${table.name} (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${vals.join(",")});`);
    }
  }

  const indexes = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL").all();
  for (const idx of indexes) {
    dumpLines.push(`${idx.sql};`);
  }

  dumpLines.push("COMMIT;");
  return dumpLines.join("\n");
}

function assertConstraintRejected(db, sql, label) {
  let threw = false;
  try {
    db.exec(sql);
  } catch (error) {
    threw = /constraint failed/i.test(String(error?.message ?? error));
  }
  if (!threw) {
    throw new Error(`Expected SQLite constraint rejection for: ${label}`);
  }
}

/**
 * Rehearsal script for D1 migration (legacy snapshot -> payment schema), backup, and recovery.
 * Uses an isolated, dedicated temporary SQLite database to simulate D1 lifecycle.
 * NEVER connects to or modifies production databases.
 */
export async function rehearseD1Lifecycle(options = {}) {
  const verbose = options.verbose ?? true;
  const log = (...args) => {
    if (verbose) console.log(...args);
  };

  const repoRoot = DEFAULT_REPO_ROOT;
  const defaultWorkDir = path.join(repoRoot, ".test-db-rehearsal");
  const defaultMigrationDir = path.join(repoRoot, "drizzle");

  const workDir = path.resolve(options.workDir || defaultWorkDir);
  if (!fs.existsSync(workDir)) fs.mkdirSync(workDir, { recursive: true });

  const primaryDbPath = path.join(workDir, "primary-rehearsal.sqlite");
  const backupSqlPath = path.join(workDir, "backup-rehearsal.sql");
  const restoredDbPath = path.join(workDir, "restored-rehearsal.sqlite");

  for (const p of [primaryDbPath, backupSqlPath, restoredDbPath]) {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }

  log("=== BF-DB-01 / BK-RC-05: D1 Legacy Upgrade, Backup & Recovery Rehearsal ===");

  const migrations = options.migrationPath
    ? [path.resolve(options.migrationPath)]
    : fs
        .readdirSync(defaultMigrationDir)
        .filter((name) => /^\d+_.*\.sql$/.test(name))
        .sort()
        .map((name) => path.join(defaultMigrationDir, name));

  if (!migrations.length || migrations.some((migration) => !fs.existsSync(migration))) {
    throw new Error(`No valid migration SQL files found in ${defaultMigrationDir}`);
  }

  const migrationChecksums = migrations.map((migrationPath) => ({
    file: path.basename(migrationPath),
    sha256: sha256File(migrationPath),
    bytes: fs.statSync(migrationPath).size,
  }));

  const isMultiMigrationUpgrade = !options.migrationPath && migrations.length >= 5;
  const legacyMigrations = isMultiMigrationUpgrade
    ? migrations.filter((m) => /^000[0-3]_/.test(path.basename(m)))
    : migrations;
  const upgradeMigrations = isMultiMigrationUpgrade
    ? migrations.filter((m) => !/^000[0-3]_/.test(path.basename(m)))
    : [];

  // Step 1: Initialize legacy snapshot & seed pre-existing business data
  log("\n[Step 1] Initializing legacy database snapshot (pre-payment-requests schema)...");
  const primaryDb = new DatabaseSync(primaryDbPath);
  primaryDb.exec("PRAGMA foreign_keys = ON;");
  for (const migrationPath of legacyMigrations) {
    primaryDb.exec(fs.readFileSync(migrationPath, "utf8"));
    log(`✓ Applied legacy migration ${path.basename(migrationPath)}`);
  }

  log("\n[Step 2] Seeding representative legacy operational & billing dataset...");
  primaryDb.exec(`
    INSERT INTO areas (id, code, name, sort_order, active) VALUES ('area_test', 'KV_TEST', 'Khu Rehearsal', 1, 1);
    INSERT INTO table_types (id, code, name, base_hourly_rate, color, active) VALUES ('type_test', 'POOL_TEST', 'Bàn Test', 50000, '#16a085', 1);
    INSERT INTO billiard_tables (id, code, name, area_id, table_type_id, status, active) VALUES ('tbl_test', 'B_TEST', 'Bàn Thử Nghiệm', 'area_test', 'type_test', 'AVAILABLE', 1);
    INSERT INTO product_categories (id, code, name, sort_order, active) VALUES ('cat_test', 'CAT_TEST', 'Danh Mục Test', 1, 1);
    INSERT INTO products (id, code, name, category_id, kind, unit, sale_price, cost_price, stock_quantity, min_stock, track_stock, active)
      VALUES ('prod_test', 'P_TEST', 'Nước Ngọt Test', 'cat_test', 'PRODUCT', 'Lon', 15000, 10000, 50, 10, 1, 1);
    INSERT INTO customers (id, code, full_name, phone, active) VALUES ('cust_test', 'KH_TEST', 'Khách Hàng Test', '0912345678', 1);
    INSERT INTO membership_tiers (id, code, name, min_points, discount_percent, active) VALUES ('tier_test', 'STD_TEST', 'Tiêu chuẩn', 0, 0, 1);
    INSERT INTO memberships (id, customer_id, tier_id, points, active) VALUES ('mem_test', 'cust_test', 'tier_test', 14, 1);
    INSERT INTO roles (id, code, name, is_system) VALUES ('role_admin', 'ADMIN', 'Quản trị hệ thống', 1);
    INSERT INTO roles (id, code, name, is_system) VALUES ('role_cashier', 'CASHIER', 'Thu ngân', 1);
    INSERT INTO users (id, email, username, full_name, password_hash, password_salt, role_id, status)
      VALUES ('usr_test', 'test@bidaflow.vn', 'testuser', 'Test Admin', 'hash', 'salt', 'role_admin', 'ACTIVE');
    INSERT INTO users (id, email, username, full_name, password_hash, password_salt, role_id, status)
      VALUES ('usr_cashier_rehearse', 'cashier@bidaflow.vn', 'cashier_rehearse', 'Cashier Rehearse', 'hash', 'salt', 'role_cashier', 'ACTIVE');
    INSERT INTO work_shifts (id, code, cashier_id, status, opening_cash)
      VALUES ('sh_rehearse', 'CA-REH-01', 'usr_cashier_rehearse', 'OPEN', 500000);
    INSERT INTO shift_cash_movements (id, shift_id, type, amount, notes, created_by)
      VALUES ('scm_open', 'sh_rehearse', 'OPENING', 500000, 'Tiền đầu ca', 'usr_cashier_rehearse');
    INSERT INTO invoices (id, code, customer_id, status, table_amount, service_amount, total_amount, issued_at, paid_at, created_by)
      VALUES ('inv_legacy_paid', 'HD-LEG-001', 'cust_test', 'PAID', 140000, 0, 140000, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'usr_cashier_rehearse');
    INSERT INTO invoices (id, code, customer_id, status, table_amount, service_amount, total_amount, issued_at, created_by)
      VALUES ('inv_legacy_issued', 'HD-LEG-002', 'cust_test', 'ISSUED', 120000, 0, 120000, CURRENT_TIMESTAMP, 'usr_cashier_rehearse');
    INSERT INTO invoices (id, code, customer_id, status, table_amount, service_amount, total_amount, issued_at, created_by)
      VALUES ('inv_pending_sepay', 'HD-LEG-003', 'cust_test', 'ISSUED', 80000, 0, 80000, CURRENT_TIMESTAMP, 'usr_cashier_rehearse');
    INSERT INTO payments (id, invoice_id, method, amount, reference${isMultiMigrationUpgrade ? ", idempotency_key" : ""}, received_by)
      VALUES ('pay_legacy_cash', 'inv_legacy_paid', 'CASH', 140000, 'PT-LEG-001'${isMultiMigrationUpgrade ? ", 'legacy-cash-k1'" : ""}, 'usr_cashier_rehearse');
    INSERT INTO shift_cash_movements (id, shift_id, type, amount, reference_type, reference_id, notes, created_by)
      VALUES ('scm_pay_1', 'sh_rehearse', 'PAYMENT', 140000, 'INVOICE', 'inv_legacy_paid', 'Thu tiền hóa đơn', 'usr_cashier_rehearse');
    INSERT INTO loyalty_transactions (id, membership_id, points, reason, reference_type, reference_id)
      VALUES ('lt_legacy_1', 'mem_test', 14, 'Tích điểm thanh toán', 'INVOICE', 'inv_legacy_paid');
    INSERT INTO audit_logs (id, actor_id, action, entity_type, entity_id, summary)
      VALUES ('aud_legacy_1', 'usr_cashier_rehearse', 'INVOICE_PAID', 'INVOICE', 'inv_legacy_paid', 'Legacy settlement');
  `);

  const preMigrationManifest = collectManifest(primaryDb);
  log(`✓ Pre-migration manifest captured (${preMigrationManifest.tableCount} tables, payments=${preMigrationManifest.financialSums.paymentsTotal} VND).`);

  // Step 3: Forward-upgrade from legacy snapshot to new payment_requests/webhook schema
  if (upgradeMigrations.length > 0) {
    log("\n[Step 3] Upgrading legacy snapshot forward through payment/webhook migrations...");
    for (const migrationPath of upgradeMigrations) {
      primaryDb.exec(fs.readFileSync(migrationPath, "utf8"));
      log(`✓ Applied forward migration ${path.basename(migrationPath)}`);
    }

    // Validate backward compatibility of legacy rows after upgrade
    const legacyPay = primaryDb.prepare("SELECT id, amount, requested_amount, idempotency_key FROM payments WHERE id = 'pay_legacy_cash'").get();
    if (!legacyPay || legacyPay.amount !== 140000 || legacyPay.requested_amount !== null) {
      throw new Error("Legacy payment row corrupted or lost requested_amount NULL compatibility after migration");
    }

    const postUpgradeManifest = collectManifest(primaryDb);
    if (
      postUpgradeManifest.financialSums.invoicesTotal !== preMigrationManifest.financialSums.invoicesTotal ||
      postUpgradeManifest.financialSums.paymentsTotal !== preMigrationManifest.financialSums.paymentsTotal ||
      postUpgradeManifest.financialSums.loyaltyPointsTotal !== preMigrationManifest.financialSums.loyaltyPointsTotal
    ) {
      throw new Error("Financial sums drifted during forward schema migration!");
    }

    // Seed active PAID & PENDING payment_requests states before backup/restore rehearsal
    const futureExpiry = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    primaryDb.exec(`
      INSERT INTO payment_requests
        (id, invoice_id, provider, channel, order_code, expected_amount, currency, status, idempotency_key, provider_order_id, provider_transaction_id, created_by, expires_at, paid_at)
      VALUES
        ('pr_paid', 'inv_legacy_issued', 'SEPAY', 'AUTO_VERIFIED', 'BF-REHEARSE-PAID', 120000, 'VND', 'PAID', 'sepay-req-paid-1', 'NP-REH-PAID', 'tx-paid-before-backup', 'usr_cashier_rehearse', '${futureExpiry}', CURRENT_TIMESTAMP);
      INSERT INTO payments
        (id, invoice_id, method, amount, requested_amount, reference, idempotency_key, received_by)
      VALUES
        ('pay_sepay_1', 'inv_legacy_issued', 'BANK_TRANSFER', 120000, 120000, 'tx-paid-before-backup', 'sepay-ipn-pr_paid', 'usr_cashier_rehearse');
      UPDATE invoices SET status = 'PAID', paid_at = CURRENT_TIMESTAMP WHERE id = 'inv_legacy_issued';
      INSERT INTO loyalty_transactions (id, membership_id, points, reason, reference_type, reference_id)
        VALUES ('lt_sepay_1', 'mem_test', 12, 'Tích điểm thanh toán', 'INVOICE', 'inv_legacy_issued');
      UPDATE memberships SET points = points + 12 WHERE id = 'mem_test';
      INSERT INTO audit_logs (id, actor_id, action, entity_type, entity_id, summary, metadata_json)
        VALUES ('aud_sepay_1', 'usr_cashier_rehearse', 'SEPAY_IPN_INVOICE_PAID', 'INVOICE', 'inv_legacy_issued', 'SePay IPN xác nhận 120000 VND', '{"paymentId":"pay_sepay_1","paymentRequestId":"pr_paid"}');

      INSERT INTO payment_requests
        (id, invoice_id, provider, channel, order_code, expected_amount, currency, status, idempotency_key, created_by, expires_at)
      VALUES
        ('pr_pending', 'inv_pending_sepay', 'SEPAY', 'AUTO_VERIFIED', 'BF-REHEARSE-PENDING', 80000, 'VND', 'PENDING', 'sepay-req-pending-1', 'usr_cashier_rehearse', '${futureExpiry}');
    `);
    log("✓ Verified backward compatibility and seeded PAID + PENDING payment_requests before backup.");
  }

  const tables = primaryDb
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all();
  if (tables.length < 15) throw new Error("Expected at least 15 core tables after migration");

  const preBackupManifest = collectManifest(primaryDb);

  // Step 4: Backup / export procedure + checksum + secret leak check
  log("\n[Step 4] Exporting full SQL backup and verifying secret redaction...");
  const backupSql = exportSqliteToSql(primaryDb, tables);
  fs.writeFileSync(backupSqlPath, backupSql, "utf8");
  const backupSha256 = sha256String(backupSql);
  const secretLeakPatterns = [/SEPAY_IPN_SECRET=/i, /SEPAY_MERCHANT_SECRET=/i, /SETUP_CODE=/i];
  const secretScanClean = secretLeakPatterns.every((re) => !re.test(backupSql));
  if (!secretScanClean) throw new Error("Secret leak detected in backup SQL artifact!");
  log(`✓ Backup generated (${fs.statSync(backupSqlPath).size} bytes, sha256=${backupSha256.slice(0, 16)}...).`);
  primaryDb.close();

  // Step 5: Restore into isolated recovery database
  log("\n[Step 5] Restoring backup into isolated recovery database...");
  const restoredDb = new DatabaseSync(restoredDbPath);
  restoredDb.exec(fs.readFileSync(backupSqlPath, "utf8"));
  restoredDb.exec("PRAGMA foreign_keys = ON;");

  const postRestoreManifest = collectManifest(restoredDb);
  if (JSON.stringify(postRestoreManifest) !== JSON.stringify(preBackupManifest)) {
    throw new Error(
      `Pre/Post restore manifest mismatch!\nPre: ${JSON.stringify(preBackupManifest)}\nPost: ${JSON.stringify(postRestoreManifest)}`,
    );
  }

  const restoredProduct = restoredDb.prepare("SELECT * FROM products WHERE id = 'prod_test'").get();
  if (!restoredProduct || restoredProduct.stock_quantity !== 50 || restoredProduct.name !== "Nước Ngọt Test") {
    throw new Error("Restored product record integrity check failed");
  }
  const restoredCustomer = restoredDb.prepare("SELECT * FROM customers WHERE id = 'cust_test'").get();
  if (!restoredCustomer || restoredCustomer.phone !== "0912345678") {
    throw new Error("Restored customer record integrity check failed");
  }

  // Verify foreign keys, integrity, and payment uniqueness/CHECK constraints survive restore
  const foreignKeyViolations = restoredDb.prepare("PRAGMA foreign_key_check").all();
  if (foreignKeyViolations.length !== 0) {
    throw new Error(`Restored database failed foreign_key_check: ${JSON.stringify(foreignKeyViolations)}`);
  }
  const integrity = restoredDb.prepare("PRAGMA integrity_check").get();
  if (integrity?.integrity_check !== "ok") {
    throw new Error(`Restored database failed integrity_check: ${JSON.stringify(integrity)}`);
  }

  if (isMultiMigrationUpgrade) {
    assertConstraintRejected(
      restoredDb,
      `INSERT INTO payments (id, invoice_id, method, amount, idempotency_key, received_by)
       VALUES ('dup_pay_1', 'inv_legacy_issued', 'BANK_TRANSFER', 120000, 'sepay-ipn-pr_paid', 'usr_cashier_rehearse')`,
      "duplicate payments.idempotency_key after restore",
    );
    assertConstraintRejected(
      restoredDb,
      `INSERT INTO payment_requests (id, invoice_id, order_code, expected_amount, idempotency_key, provider_transaction_id, created_by, expires_at)
       VALUES ('dup_pr_tx', 'inv_pending_sepay', 'BF-DUP-TX', 80000, 'dup-k-tx', 'tx-paid-before-backup', 'usr_cashier_rehearse', '2099-01-01T00:00:00.000Z')`,
      "duplicate payment_requests.provider_transaction_id after restore",
    );
    assertConstraintRejected(
      restoredDb,
      `INSERT INTO payment_requests (id, invoice_id, order_code, expected_amount, idempotency_key, created_by, expires_at)
       VALUES ('bad_amt_pr', 'inv_pending_sepay', 'BF-BAD-AMT', 0, 'bad-amt-k', 'usr_cashier_rehearse', '2099-01-01T00:00:00.000Z')`,
      "CHECK constraint expected_amount > 0 after restore",
    );
    log("✓ Verified post-restore uniqueness & CHECK constraints for payments and payment_requests.");
  }

  restoredDb.close();

  const summary = {
    success: true,
    tableCount: postRestoreManifest.tableCount,
    isMultiMigrationUpgrade,
    migrationChecksums,
    backupSha256,
    secretScanClean,
    foreignKeyViolations: foreignKeyViolations.length,
    integrityCheck: integrity?.integrity_check,
    preMigrationManifest,
    preBackupManifest,
    postRestoreManifest,
    artifacts: options.keepArtifacts ? { workDir, primaryDbPath, backupSqlPath, restoredDbPath } : null,
  };

  if (options.manifestOutputPath) {
    fs.mkdirSync(path.dirname(options.manifestOutputPath), { recursive: true });
    fs.writeFileSync(options.manifestOutputPath, JSON.stringify(summary, null, 2) + "\n", "utf8");
  }

  if (!options.keepArtifacts) {
    for (const p of [primaryDbPath, backupSqlPath, restoredDbPath]) {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
    if (fs.existsSync(workDir)) fs.rmdirSync(workDir);
    log("\n[Cleanup] Cleaned up temporary test databases.");
  }

  log("\n=== BF-DB-01: Rehearsal COMPLETED SUCCESSFULLY ===");
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const outIdx = process.argv.indexOf("--manifest-out");
  const manifestOutputPath = outIdx >= 0 ? process.argv[outIdx + 1] : undefined;
  rehearseD1Lifecycle({ keepArtifacts: false, manifestOutputPath }).catch((err) => {
    console.error("Rehearsal failed:", err);
    process.exit(1);
  });
}
