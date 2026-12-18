import test, { describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { rehearseD1Lifecycle } from "../scripts/rehearse-d1.mjs";
import { computeSchemaFkOrder, orderDataSqlBySchemaFk, splitSqlStatements } from "../scripts/d1-restore-order.mjs";
import { env } from "./helpers/cf-mock.mjs";

function wrapSqliteAsD1(sqlite) {
  function wrapStatement(query, boundParams = []) {
    return {
      _query: query,
      _params: boundParams,
      bind(...params) {
        return wrapStatement(query, params);
      },
      async first() {
        const row = sqlite.prepare(query).get(...boundParams.map((p) => (p === undefined ? null : p)));
        return row ?? null;
      },
      async all() {
        const results = sqlite.prepare(query).all(...boundParams.map((p) => (p === undefined ? null : p)));
        return { success: true, results, meta: { changes: 0 } };
      },
      async run() {
        const info = sqlite.prepare(query).run(...boundParams.map((p) => (p === undefined ? null : p)));
        return { success: true, results: [], meta: { changes: Number(info.changes ?? 0) } };
      },
    };
  }
  return {
    prepare(query) {
      return wrapStatement(query);
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = [];
        for (const stmt of statements) {
          const info = sqlite.prepare(stmt._query).run(...stmt._params.map((p) => (p === undefined ? null : p)));
          results.push({ success: true, results: [], meta: { changes: Number(info.changes ?? 0) } });
        }
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TEST_IPN_SECRET = "bkrc05_restore_replay_secret";

let tempWorkDir = null;
let restoredRawDb = null;

afterEach(() => {
  delete env.SEPAY_IPN_SECRET;
  delete env.SEPAY_ENV;
  delete env.DB;
  if (restoredRawDb) {
    try {
      restoredRawDb.close();
    } catch {
      // already closed
    }
    restoredRawDb = null;
  }
  if (tempWorkDir && fs.existsSync(tempWorkDir)) {
    fs.rmSync(tempWorkDir, { recursive: true, force: true });
    tempWorkDir = null;
  }
});

describe("BK-RC-05: D1 migration backward compatibility, backup/restore parity, and post-restore webhook replay safety", () => {
  test("migrates legacy 0000..0003 snapshot -> 0004..0005+, restores cleanly, and guarantees zero duplicate payments/points on post-restore IPN replay", async () => {
    tempWorkDir = path.join(root, `.test-bkrc05-${Date.now().toString(36)}`);
    const result = await rehearseD1Lifecycle({
      verbose: false,
      workDir: tempWorkDir,
      keepArtifacts: true,
    });

    assert.equal(result.success, true);
    assert.equal(result.isMultiMigrationUpgrade, true);
    assert.equal(result.secretScanClean, true);
    assert.equal(result.foreignKeyViolations, 0);
    assert.equal(result.integrityCheck, "ok");
    assert.ok(result.migrationChecksums.length >= 6);
    assert.deepEqual(result.postRestoreManifest, result.preBackupManifest);

    // Mount the RESTORED SQLite database into Cloudflare Worker D1 mock & run real SePay IPN handler
    restoredRawDb = new DatabaseSync(result.artifacts.restoredDbPath);
    restoredRawDb.exec("PRAGMA foreign_keys = ON;");
    const d1 = wrapSqliteAsD1(restoredRawDb);
    env.DB = d1;
    env.SEPAY_ENV = "sandbox";
    env.SEPAY_IPN_SECRET = TEST_IPN_SECRET;

    const ipnRoute = await import("@/app/api/payments/sepay/ipn/route");

    const sendIpn = (payload) =>
      ipnRoute.POST(
        new Request("https://staging.example.com/api/payments/sepay/ipn", {
          method: "POST",
          headers: { "content-type": "application/json", "x-secret-key": TEST_IPN_SECRET },
          body: JSON.stringify(payload),
        }),
      );

    // 1. Replay the ALREADY-PAID SePay IPN that existed BEFORE backup/restore -> 200 deduplicated: true, ZERO duplicates!
    const replayPaidRes = await sendIpn({
      timestamp: 1765818000,
      notification_type: "ORDER_PAID",
      order: {
        order_id: "NP-REH-PAID",
        order_status: "CAPTURED",
        order_currency: "VND",
        order_amount: "120000.00",
        order_invoice_number: "BF-REHEARSE-PAID",
      },
      transaction: {
        id: "tx-paid-before-backup",
        payment_method: "BANK_TRANSFER",
        transaction_status: "APPROVED",
        transaction_amount: "120000",
      },
    });
    assert.equal(replayPaidRes.status, 200);
    const replayPaidJson = await replayPaidRes.json();
    assert.equal(replayPaidJson.status, "PAID");
    assert.equal(replayPaidJson.deduplicated, true);
    assert.equal(replayPaidJson.paymentId, "pay_sepay_1");

    // Verify counts unchanged after replay of PAID request
    assert.equal(restoredRawDb.prepare("SELECT COUNT(*) n FROM payments WHERE invoice_id='inv_legacy_issued'").get().n, 1);
    assert.equal(restoredRawDb.prepare("SELECT points FROM memberships WHERE id='mem_test'").get().points, 26);

    // 2. Settle the PENDING payment request that survived backup/restore -> settles ONCE, then retry deduplicates!
    const pendingPayload = {
      timestamp: 1765818100,
      notification_type: "ORDER_PAID",
      order: {
        order_id: "NP-REH-PENDING",
        order_status: "CAPTURED",
        order_currency: "VND",
        order_amount: "80000.00",
        order_invoice_number: "BF-REHEARSE-PENDING",
      },
      transaction: {
        id: "tx-settled-after-restore",
        payment_method: "BANK_TRANSFER",
        transaction_status: "APPROVED",
        transaction_amount: "80000",
      },
    };
    const settleRes = await sendIpn(pendingPayload);
    assert.equal(settleRes.status, 200);
    const settleJson = await settleRes.json();
    assert.equal(settleJson.status, "PAID");
    assert.equal(settleJson.deduplicated, false);
    assert.equal(settleJson.invoiceStatus, "PAID");

    const retryPendingRes = await sendIpn(pendingPayload);
    assert.equal(retryPendingRes.status, 200);
    const retryPendingJson = await retryPendingRes.json();
    assert.equal(retryPendingJson.status, "PAID");
    assert.equal(retryPendingJson.deduplicated, true);
    assert.equal(retryPendingJson.paymentId, settleJson.paymentId);

    // 3. Final post-restore ledger & loyalty reconciliation:
    // payments = 140k (legacy cash) + 120k (pre-backup SePay) + 80k (post-restore SePay) = 340k
    // shift_cash_movements PAYMENT = 140k only (SePay never touches cash drawer!)
    // membership points = 14 + 12 + 8 = 34 (awarded strictly once per invoice)
    assert.equal(restoredRawDb.prepare("SELECT SUM(amount) s FROM payments").get().s, 340000);
    assert.equal(restoredRawDb.prepare("SELECT COUNT(*) n FROM payments").get().n, 3);
    assert.equal(restoredRawDb.prepare("SELECT SUM(amount) s FROM shift_cash_movements WHERE type='PAYMENT'").get().s, 140000);
    assert.equal(restoredRawDb.prepare("SELECT points FROM memberships WHERE id='mem_test'").get().points, 34);
    assert.equal(restoredRawDb.prepare("SELECT COUNT(*) n FROM loyalty_transactions").get().n, 3);
  });

  test("P1 restore utility: schema-driven FK ordering handles brand-new tables, multi-line SQL, escaped quotes, and exact §4.2 CLI recovery workflow", () => {
    tempWorkDir = path.join(root, `.test-bkrc05-cli-${Date.now().toString(36)}`);
    fs.mkdirSync(tempWorkDir, { recursive: true });

    // Schema with a brand-new table chain NOT in any hard-coded list (zebra_grandchild -> alpha_child -> mid_parent)
    const schemaSql = `
CREATE TABLE mid_parent (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL
);
CREATE TABLE alpha_child (
  id TEXT PRIMARY KEY NOT NULL,
  parent_id TEXT NOT NULL REFERENCES mid_parent(id),
  note TEXT NOT NULL
);
CREATE TABLE zebra_grandchild (
  id TEXT PRIMARY KEY NOT NULL,
  child_id TEXT NOT NULL REFERENCES alpha_child(id),
  payload TEXT NOT NULL
);
`;

    // Alphabetical dump (alpha_child inserted BEFORE mid_parent) with comments + multi-line values + embedded ';' + '' quotes
    const dataSql = `
PRAGMA defer_foreign_keys=TRUE;
-- Alphabetical export puts alpha_child before mid_parent
INSERT INTO "alpha_child" ("id","parent_id","note") VALUES (
  'c1',
  'p1',
  'O''Brien; line 1
-- not a comment inside string;
line 2'
);
/* Block comment between statements */
INSERT INTO zebra_grandchild (id, child_id, payload) VALUES ('g1', 'c1', 'grandchild;ok');
INSERT INTO mid_parent (id, title) VALUES ('p1', 'Root Parent');
`;

    const schemaPath = path.join(tempWorkDir, "backup_schema.sql");
    const dataPath = path.join(tempWorkDir, "backup_data.sql");
    const orderedPath = path.join(tempWorkDir, "backup_data_ordered.sql");
    fs.writeFileSync(schemaPath, schemaSql, "utf8");
    fs.writeFileSync(dataPath, dataSql, "utf8");

    // Execute the exact CLI documented in docs/D1_MIGRATION_BACKUP_RECOVERY.md §4.2
    const cli = spawnSync(
      process.execPath,
      [path.join(root, "scripts", "d1-restore-order.mjs"), "--schema", schemaPath, "--data", dataPath, "--out", orderedPath],
      { cwd: root, encoding: "utf8" },
    );
    assert.equal(cli.status, 0, `CLI failed: ${cli.stdout}\n${cli.stderr}`);
    const cliReport = JSON.parse(cli.stdout);
    assert.deepEqual(cliReport.tablesWithData, ["mid_parent", "alpha_child", "zebra_grandchild"]);
    assert.equal(cliReport.totalStatements, 3);
    assert.match(cliReport.sha256, /^[0-9a-f]{64}$/);

    // Restore into a clean SQLite DB with strict PRAGMA foreign_keys = ON (simulating Remote D1 statement-level FK enforcement)
    const verifyDb = new DatabaseSync(":memory:");
    try {
      verifyDb.exec("PRAGMA foreign_keys = ON;");
      verifyDb.exec(schemaSql);
      for (const stmt of splitSqlStatements(fs.readFileSync(orderedPath, "utf8"))) {
        verifyDb.exec(stmt);
      }
      assert.equal(verifyDb.prepare("PRAGMA integrity_check;").get().integrity_check, "ok");
      assert.equal(verifyDb.prepare("PRAGMA foreign_key_check;").all().length, 0);
      const childRow = verifyDb.prepare("SELECT note FROM alpha_child WHERE id = 'c1'").get();
      assert.equal(childRow.note, "O'Brien; line 1\n-- not a comment inside string;\nline 2");
    } finally {
      verifyDb.close();
    }
  });

  test("P1 restore utility: fails closed on unknown tables, non-INSERT statements, malformed SQL, and cyclic FK schemas", () => {
    const schemaSql = `
CREATE TABLE parents (id TEXT PRIMARY KEY NOT NULL);
CREATE TABLE children (id TEXT PRIMARY KEY NOT NULL, parent_id TEXT NOT NULL REFERENCES parents(id));
`;

    // 1. Unknown table in dump -> fail closed
    assert.throws(
      () => orderDataSqlBySchemaFk(schemaSql, "INSERT INTO mystery_table (id) VALUES ('x');"),
      /UNKNOWN_TABLE_IN_DUMP/,
    );

    // 2. Non-INSERT / destructive statement in data dump -> fail closed
    for (const badSql of [
      "DROP TABLE parents;",
      "DELETE FROM parents;",
      "UPDATE parents SET id = 'hack';",
      "PRAGMA writable_schema = ON;",
    ]) {
      assert.throws(() => orderDataSqlBySchemaFk(schemaSql, badSql), /UNSUPPORTED_SQL_STATEMENT/);
    }

    // 3. Malformed / truncated SQL -> fail closed
    assert.throws(
      () => orderDataSqlBySchemaFk(schemaSql, "INSERT INTO parents (id) VALUES ('unterminated"),
      /UNTERMINATED_SQL_STRING/,
    );
    assert.throws(
      () => orderDataSqlBySchemaFk(schemaSql, "INSERT INTO parents (id) VALUES ('no-semicolon')"),
      /TRAILING_UNTERMINATED_STATEMENT/,
    );

    // 4. Cyclic FK dependency -> fail closed
    const cyclicSchema = `
CREATE TABLE a (id TEXT PRIMARY KEY, b_id TEXT REFERENCES b(id));
CREATE TABLE b (id TEXT PRIMARY KEY, a_id TEXT REFERENCES a(id));
`;
    assert.throws(() => computeSchemaFkOrder(cyclicSchema), /CYCLIC_FK_DEPENDENCY/);
  });
});
