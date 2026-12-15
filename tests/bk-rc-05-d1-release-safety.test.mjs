import test, { describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { rehearseD1Lifecycle } from "../scripts/rehearse-d1.mjs";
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
});
