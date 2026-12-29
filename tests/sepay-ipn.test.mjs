import test, { describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestEnvironment, createJsonRequest } from "./helpers/test-fixture.mjs";
import { env } from "./helpers/cf-mock.mjs";

let fixture;
let ipnRoute;
let checkoutRoute;
let statusRoute;
let cancelRoute;
let resolveRoute;
let reconcileRoute;
let originalFetch;

const TEST_IPN_SECRET = "test_ipn_secret_value_for_unit_tests";
const TEST_MERCHANT_ID = "SP-TEST-MERCHANT";
const TEST_MERCHANT_SECRET = "test_merchant_secret_value_for_hmac";
let localD1;

async function createLocalD1() {
  const { getPlatformProxy } = await import("wrangler");
  const { mkdtemp, writeFile, readdir, readFile, rm, rmdir } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "bidaflow-sepay-test-"));
  const configPath = join(dir, "wrangler.json");
  let proxy;
  const dispose = async () => {
    try {
      await proxy?.dispose();
    } finally {
      await rm(configPath, { force: true });
      await rmdir(dir);
    }
  };
  try {
    await writeFile(configPath, JSON.stringify({
      name: "bidaflow-sepay-test",
      compatibility_date: "2026-05-01",
      d1_databases: [{ binding: "DB", database_name: "sepay-test", database_id: crypto.randomUUID() }],
    }));
    proxy = await getPlatformProxy({ configPath, persist: false, remoteBindings: false });
    const migrations = new URL("../drizzle/", import.meta.url);
    for (const file of (await readdir(migrations)).filter((name) => /^\d+_.*\.sql$/.test(name)).sort()) {
      const sql = await readFile(new URL(file, migrations), "utf8");
      await proxy.env.DB.batch(sql.split("--> statement-breakpoint").filter((part) => part.trim())
        .map((part) => proxy.env.DB.prepare(part)));
    }
    return { db: proxy.env.DB, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

async function seedIssuedInvoice(db, totalAmount = 120000, customerId = null) {
  if (customerId) {
    await db
      .prepare("INSERT INTO customers (id, code, full_name, phone) VALUES (?, 'CUS-01', 'Khach Test', '0901234567')")
      .bind(customerId)
      .run();
    await db
      .prepare("INSERT OR IGNORE INTO membership_tiers (id, code, name, min_points, discount_percent) VALUES ('tier_std', 'STD', 'Standard', 0, 0)")
      .run();
    await db
      .prepare("INSERT INTO memberships (id, customer_id, tier_id, points, active) VALUES ('mem_01', ?, 'tier_std', 0, 1)")
      .bind(customerId)
      .run();
  }
  await db
    .prepare(
      "INSERT INTO invoices (id, code, customer_id, status, table_amount, service_amount, total_amount, issued_at, created_by) VALUES ('inv_sepay_1', 'HD-SEPAY-001', ?, 'ISSUED', ?, 0, ?, CURRENT_TIMESTAMP, 'usr_cashier')",
    )
    .bind(customerId, totalAmount, totalAmount)
    .run();
}

function createIpnRequest(body, secret = TEST_IPN_SECRET) {
  const headers = new Headers({ "content-type": "application/json" });
  if (secret !== null) headers.set("x-secret-key", secret);
  return new Request("https://staging.example.com/api/payments/sepay/ipn", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(async () => {
  originalFetch = globalThis.fetch;
  localD1 = process.env.BIDAFLOW_TEST_SEPAY_D1 === "1" ? await createLocalD1() : undefined;
  fixture = await setupTestEnvironment(localD1?.db);
  env.SEPAY_ENV = "sandbox";
  env.SEPAY_MERCHANT_ID = TEST_MERCHANT_ID;
  env.SEPAY_MERCHANT_SECRET = TEST_MERCHANT_SECRET;
  env.SEPAY_IPN_SECRET = TEST_IPN_SECRET;
  env.SEPAY_PUBLIC_BASE_URL = "https://staging.example.com";
  ipnRoute = await import("@/app/api/payments/sepay/ipn/route");
  checkoutRoute = await import("@/app/api/payments/sepay/checkout/route");
  statusRoute = await import("@/app/api/payments/sepay/status/route");
  cancelRoute = await import("@/app/api/payments/sepay/cancel/route");
  resolveRoute = await import("@/app/api/payments/sepay/resolve/route");
  reconcileRoute = await import("@/app/api/payments/sepay/reconcile/route");
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  delete env.SEPAY_ENV;
  delete env.SEPAY_MERCHANT_ID;
  delete env.SEPAY_MERCHANT_SECRET;
  delete env.SEPAY_IPN_SECRET;
  delete env.SEPAY_PUBLIC_BASE_URL;
  delete env.SEPAY_PAYEE_ACCOUNT;
  delete env.SEPAY_PAYEE_BANK;
  await localD1?.dispose();
});

const endpoint = "http://localhost:3000/api/payments/sepay";

async function checkout(amount, cookie = fixture.cashierCookie, idempotencyKey) {
  const res = await checkoutRoute.POST(createJsonRequest(
    `${endpoint}/checkout`, "POST", { invoiceId: "inv_sepay_1", amount, ...(idempotencyKey ? { idempotencyKey } : {}) }, cookie,
  ));
  assert.equal(res.status, 200);
  return (await res.json()).data.paymentRequest;
}

async function insertHistoricalDuplicate(pr, suffix, expectedAmount = pr.expectedAmount) {
  const id = `payreq_historical_${suffix}`;
  await fixture.db.prepare(`INSERT INTO payment_requests
    (id,invoice_id,provider,channel,order_code,expected_amount,currency,status,idempotency_key,created_by,expires_at)
    VALUES (?,?,'SEPAY','AUTO_VERIFIED',?,?,'VND','PENDING',?,'usr_cashier',?)`)
    .bind(id, pr.invoiceId, `${pr.orderCode}-${suffix}`, expectedAmount, `historical-${suffix}`, new Date(Date.now() + 60000).toISOString()).run();
  return { ...pr, id, expectedAmount, orderCode: `${pr.orderCode}-${suffix}` };
}

async function notifyPaid(pr, tx = pr.orderCode) {
  const res = await ipnRoute.POST(createIpnRequest({
    notification_type: "ORDER_PAID",
    order: { order_invoice_number: pr.orderCode, order_currency: "VND", order_amount: pr.expectedAmount },
    transaction: { id: tx, transaction_status: "APPROVED", transaction_amount: pr.expectedAmount },
  }));
  assert.equal(res.status, 200);
  return res.json();
}

async function cancel(pr, cookie = fixture.cashierCookie) {
  const res = await cancelRoute.POST(createJsonRequest(
    `${endpoint}/cancel`, "POST", { paymentRequestId: pr.id }, cookie,
  ));
  assert.equal(res.status, 200);
  return (await res.json()).data.status;
}

// Chạy trọn giao dịch thắng sau khi bên thua đọc PENDING hoặc ngay trước batch ghi sổ.
async function interleave(loser, winner, afterRead = false) {
  const db = fixture.db;
  let won;
  async function runWinner() {
    env.DB = db;
    won = await winner();
  }
  env.DB = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      if (!afterRead || !/FROM payment_requests WHERE/i.test(sql)) return stmt;
      return { bind: (...args) => ({
        async first() {
          const row = await stmt.bind(...args).first();
          assert.equal(row.status, "PENDING");
          await runWinner();
          return row;
        },
      }) };
    },
    async batch(statements) {
      assert.equal(afterRead, false);
      await runWinner();
      return db.batch(statements);
    },
  };
  try {
    const lost = await loser();
    assert.notEqual(won, undefined);
    return { lost, won };
  } finally {
    env.DB = db;
  }
}

async function checkLedger(pr, status, paid, cash = 0, cancellations = 0) {
  const row = await fixture.db.prepare(`
    SELECT r.status, i.status AS invoice, COALESCE(SUM(p.amount),0) AS paid, COUNT(p.id) AS entries,
      (SELECT COUNT(*) FROM payments WHERE idempotency_key='sepay-ipn-' || r.id) AS matched,
      (SELECT points FROM memberships WHERE id='mem_01') AS points,
      (SELECT COUNT(*) FROM loyalty_transactions) AS awards,
      (SELECT COALESCE(SUM(amount),0) FROM shift_cash_movements) AS cash,
      (SELECT COUNT(*) FROM audit_logs WHERE action='SEPAY_CHECKOUT_CANCEL') AS cancellations,
      (SELECT COUNT(*) FROM audit_logs WHERE action IN ('SEPAY_IPN_INVOICE_PAID','SEPAY_IPN_PARTIAL_PAID')) AS successes
    FROM payment_requests r JOIN invoices i ON i.id=r.invoice_id
    LEFT JOIN payments p ON p.invoice_id=i.id WHERE r.id=? GROUP BY r.id
  `).bind(pr.id).first();
  const settled = paid === 120000;
  assert.deepEqual({ ...row }, {
    status, invoice: settled ? "PAID" : "ISSUED", paid, entries: Number(paid > 0),
    matched: Number(status === "PAID"), points: settled ? 12 : 0, awards: Number(settled),
    cash, cancellations, successes: Number(paid > cash),
  });
}

describe("SePay P1", () => {
  beforeEach(async () => {
    await seedIssuedInvoice(fixture.db, 120000, "cus_01");
    await fixture.db.prepare("INSERT INTO work_shifts (id,code,cashier_id,status) VALUES ('sh','CA','usr_cashier','OPEN')").run();
  });


  test("checkout without an explicit amount charges only the remaining balance after a partial payment", async () => {
    const partial = await checkout(40000);
    assert.equal((await notifyPaid(partial)).invoiceStatus, "ISSUED");
    const balance = await checkout();
    assert.equal(balance.expectedAmount, 80000);
    assert.equal((await notifyPaid(balance)).invoiceStatus, "PAID");
    assert.equal((await fixture.db.prepare("SELECT SUM(amount) total FROM payments").first()).total, 120000);
  });

  test("unresolved REVIEW blocks a new checkout and replay of a different pending request", async () => {
    const pending = await checkout(120000, fixture.cashierCookie, "pending-before-review");
    const other = await insertHistoricalDuplicate(pending, "review");
    await fixture.db.prepare("UPDATE payment_requests SET status='REVIEW' WHERE id=?").bind(other.id).run();
    const send = (idempotencyKey) => checkoutRoute.POST(createJsonRequest(
      `${endpoint}/checkout`, "POST", { invoiceId: pending.invoiceId, amount: 120000, idempotencyKey }, fixture.cashierCookie,
    ));
    assert.equal((await send("pending-before-review")).status, 409);
    await fixture.db.prepare("UPDATE payment_requests SET status='REVIEW' WHERE id=?").bind(pending.id).run();
    assert.equal((await send("new-after-review")).status, 409);
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM payment_requests").first()).n, 2);
  });

  test("missing checkout credentials create no request and preserve existing requests", async () => {
    const send = (key) => checkoutRoute.POST(createJsonRequest(
      `${endpoint}/checkout`, "POST",
      { invoiceId: "inv_sepay_1", amount: 40000, idempotencyKey: key }, fixture.cashierCookie,
    ));
    for (const field of ["SEPAY_MERCHANT_ID", "SEPAY_MERCHANT_SECRET"]) {
      const original = env[field];
      env[field] = "";
      const res = await send("missing-config");
      assert.equal(res.status, 503);
      assert.equal((await res.json()).code, "SEPAY_NOT_CONFIGURED");
      assert.equal((await fixture.db.prepare("SELECT COUNT(*) AS count FROM payment_requests").first()).count, 0);
      assert.equal((await fixture.db.prepare("SELECT COUNT(*) AS count FROM payments").first()).count, 0);
      env[field] = original;
    }
    assert.equal((await send("existing-config")).status, 200);
    env.SEPAY_MERCHANT_SECRET = "";
    const retry = await send("existing-config");
    assert.equal(retry.status, 503);
    assert.equal((await retry.json()).code, "SEPAY_RECONCILIATION_REQUIRED");
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) AS count FROM payment_requests").first()).count, 1);
  });

  test("checkout rejects a localhost callback base before creating a payment request", async () => {
    env.SEPAY_PUBLIC_BASE_URL = "http://127.0.0.1:5190";
    const response = await checkoutRoute.POST(createJsonRequest(
      `${endpoint}/checkout`, "POST", { invoiceId: "inv_sepay_1", idempotencyKey: "private-callback" }, fixture.cashierCookie,
    ));
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "SEPAY_CALLBACK_URL_NOT_PUBLIC");
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) AS count FROM payment_requests").first()).count, 0);
  });

  test("INT-01 rollback settlement when audit fails, then settle exactly once on retry", async () => {
    const pr = await checkout();
    const payload = {
      notification_type: "ORDER_PAID",
      order: { order_invoice_number: pr.orderCode, order_currency: "VND", order_amount: pr.expectedAmount },
      transaction: { id: pr.orderCode, transaction_status: "APPROVED", transaction_amount: pr.expectedAmount },
    };
    await fixture.db.prepare(`CREATE TRIGGER fail_sepay_audit BEFORE INSERT ON audit_logs
      WHEN NEW.action = 'SEPAY_IPN_INVOICE_PAID'
      BEGIN SELECT RAISE(ABORT, 'synthetic INT-01 audit failure'); END;`).run();
    try {
      const response = await ipnRoute.POST(createIpnRequest(payload));
      assert.equal(response.status, 500);
      await checkLedger(pr, "PENDING", 0);
    } finally {
      await fixture.db.prepare("DROP TRIGGER fail_sepay_audit").run();
    }
    const replies = await Promise.all([notifyPaid(pr), notifyPaid(pr)]);
    assert.equal(replies.filter((row) => row.deduplicated === false).length, 1);
    assert.equal(replies.filter((row) => row.deduplicated === true).length, 1);
    assert.equal((await notifyPaid(pr)).deduplicated, true);
    await checkLedger(pr, "PAID", 120000);
  });

  test("INT-01 restores one truthful audit for a legacy PAID replay missing evidence", async () => {
    const pr = await checkout(40000);
    const accepted = await notifyPaid(pr);
    assert.equal(accepted.invoiceStatus, "ISSUED");
    const balance = await checkout(80000);
    assert.equal((await notifyPaid(balance)).invoiceStatus, "PAID");
    await fixture.db.prepare("DELETE FROM audit_logs WHERE action = 'SEPAY_IPN_PARTIAL_PAID'").run();
    await fixture.db.prepare(`CREATE TRIGGER fail_sepay_recovery BEFORE INSERT ON audit_logs
      WHEN NEW.action = 'SEPAY_IPN_AUDIT_RECOVERED'
      BEGIN SELECT RAISE(ABORT, 'synthetic INT-01 recovery failure'); END;`).run();
    try {
      const failed = await ipnRoute.POST(createIpnRequest({
        notification_type: "ORDER_PAID",
        order: { order_invoice_number: pr.orderCode, order_currency: "VND", order_amount: pr.expectedAmount },
        transaction: { id: pr.orderCode, transaction_status: "APPROVED", transaction_amount: pr.expectedAmount },
      }));
      assert.equal(failed.status, 500);
    } finally {
      await fixture.db.prepare("DROP TRIGGER fail_sepay_recovery").run();
    }
    const replies = await Promise.all([notifyPaid(pr), notifyPaid(pr)]);
    assert.ok(replies.every((row) => row.deduplicated && row.paymentId === accepted.paymentId));
    const recovered = await fixture.db.prepare(`SELECT metadata_json FROM audit_logs
      WHERE action = 'SEPAY_IPN_AUDIT_RECOVERED' AND entity_id = ?`).bind(pr.invoiceId).all();
    assert.equal(recovered.results.length, 1);
    assert.equal(JSON.parse(recovered.results[0].metadata_json).paymentId, accepted.paymentId);
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM payments WHERE invoice_id = ?").bind(pr.invoiceId).first()).n, 2);
  });
  test("CASH thắng trước batch IPN, retry không được báo PAID", async () => {
    const pr = await checkout();
    const { lost, won } = await interleave(() => notifyPaid(pr), () => fixture.actionRoute.POST(createJsonRequest(
      "http://localhost:3000/api/action", "POST",
      { action: "invoice.pay", payload: { invoiceId: pr.invoiceId, method: "CASH", amount: 120000 } }, fixture.cashierCookie,
    )));
    assert.equal(won.status, 200);
    assert.equal(lost.status, "REVIEW");
    await checkLedger(pr, "REVIEW", 120000, 120000);
    assert.equal((await notifyPaid(pr)).status, "REVIEW");
    await checkLedger(pr, "REVIEW", 120000, 120000);
  });

  test("hai yêu cầu cùng hóa đơn chỉ một yêu cầu tất toán", async () => {
    const a = await checkout();
    const b = await insertHistoricalDuplicate(a, "race");
    const { lost, won } = await interleave(() => notifyPaid(a), () => notifyPaid(b));
    assert.equal(won.status, "PAID");
    assert.equal(lost.status, "REVIEW");
    await checkLedger(a, "REVIEW", 120000);
    await checkLedger(b, "PAID", 120000);
  });

  test("IPN thắng trước batch CASH, không ghi thu tiền mặt", async () => {
    const pr = await checkout();
    const { lost, won } = await interleave(() => fixture.actionRoute.POST(createJsonRequest(
      "http://localhost:3000/api/action", "POST",
      { action: "invoice.pay", payload: { invoiceId: pr.invoiceId, method: "CASH", amount: 120000 } }, fixture.cashierCookie,
    )), () => notifyPaid(pr));
    assert.equal(won.status, "PAID");
    assert.equal(lost.status, 409);
    await checkLedger(pr, "PAID", 120000);
  });

  test("IPN trùng thắng ngay sau khi đọc PENDING và retry mạng", async () => {
    const pr = await checkout();
    const { lost, won } = await interleave(() => notifyPaid(pr), () => notifyPaid(pr), true);
    assert.equal(won.deduplicated, false);
    for (const replay of [lost, await notifyPaid(pr)]) {
      assert.equal(replay.status, "PAID");
      assert.equal(replay.deduplicated, true);
      assert.equal(replay.paymentId, won.paymentId);
    }
    await checkLedger(pr, "PAID", 120000);
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='SEPAY_IPN_REVIEW'").first()).n, 0);
  });

  test("PAID cũ thiếu bút toán phải chuyển REVIEW", async () => {
    const pr = await checkout();
    await fixture.db.prepare("UPDATE payment_requests SET status='PAID', paid_at=CURRENT_TIMESTAMP WHERE id=?").bind(pr.id).run();
    const result = await notifyPaid(pr);
    assert.equal(result.status, "REVIEW");
    assert.notEqual(result.deduplicated, true);
    await checkLedger(pr, "REVIEW", 0);
    const row = await fixture.db.prepare("SELECT mismatch_reason, paid_at FROM payment_requests WHERE id=?").bind(pr.id).first();
    assert.ok(row.mismatch_reason);
    assert.equal(row.paid_at, null);
  });

  test("trùng khóa với khoản thu khác không đủ bằng chứng replay", async () => {
    const pr = await checkout(40000);
    await fixture.db.prepare(`INSERT INTO payments (id, invoice_id, method, amount, idempotency_key, received_by)
      VALUES ('other', ?, 'CASH', 40000, ?, 'usr_cashier')`).bind(pr.invoiceId, `sepay-ipn-${pr.id}`).run();
    assert.equal((await notifyPaid(pr)).status, "REVIEW");
    assert.equal((await fixture.db.prepare("SELECT status FROM payment_requests").first()).status, "REVIEW");
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 1);
  });

  test("IPN thắng sau khi cancel đọc PENDING, không audit hủy", async () => {
    const pr = await checkout();
    const { lost, won } = await interleave(() => cancel(pr), () => notifyPaid(pr), true);
    assert.equal(won.status, "PAID");
    const retry = await cancel(pr);
    const count = await fixture.db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='SEPAY_CHECKOUT_CANCEL'").first();
    assert.deepEqual([lost, retry, count.n], ["PAID", "PAID", 0]);
    await checkLedger(pr, "PAID", 120000);
  });

  test("cancel thắng trước batch IPN, chỉ audit hủy một lần", async () => {
    const pr = await checkout();
    const { lost, won } = await interleave(() => notifyPaid(pr), () => cancel(pr));
    assert.equal(won, "CANCELLED");
    assert.equal(lost.status, "REVIEW");
    await checkLedger(pr, "REVIEW", 0, 0, 1);
  });

  test("IPN hủy thua IPN thanh toán không ghi audit hủy", async () => {
    const pr = await checkout();
    const { lost, won } = await interleave(async () => {
      const res = await ipnRoute.POST(createIpnRequest({
        notification_type: "ORDER_CANCELLED",
        order: { order_invoice_number: pr.orderCode },
      }));
      assert.equal(res.status, 200);
      return res.json();
    }, () => notifyPaid(pr), true);
    assert.equal(won.status, "PAID");
    assert.equal(lost.status, "PAID");
    await checkLedger(pr, "PAID", 120000);
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='SEPAY_IPN_NON_PAID'").first()).n, 0);
  });

  test("hai khoản SePay hợp lệ được chia, không nhận hai lần cùng giao dịch", async () => {
    const a = await checkout(40000);
    const b = await insertHistoricalDuplicate(a, "partial", 80000);
    const { won, lost } = await interleave(() => notifyPaid(b, "same-tx"), () => notifyPaid(a, "same-tx"));
    assert.equal(won.invoiceStatus, "ISSUED");
    assert.equal(lost.status, "REVIEW");
    await checkLedger(b, "REVIEW", 40000);
    const c = await insertHistoricalDuplicate(a, "remaining", 80000);
    assert.equal(c.expectedAmount, 80000);
    assert.equal((await notifyPaid(c)).invoiceStatus, "PAID");
    assert.equal((await notifyPaid(a, "same-tx")).deduplicated, true);
    assert.equal((await fixture.db.prepare("SELECT SUM(amount) total FROM payments").first()).total, 120000);
    assert.equal((await fixture.db.prepare("SELECT points FROM memberships").first()).points, 12);
  });
});

describe("SePay Sandbox IPN & Checkout Security / Idempotency", () => {
  test("rejected POSTs drain their bodies before the Worker sends an early response", async () => {
    const unauthorizedIpn = createIpnRequest({ notification_type: "ORDER_PAID", order: {} }, "wrong-secret");
    assert.equal((await ipnRoute.POST(unauthorizedIpn)).status, 401);
    assert.equal(unauthorizedIpn.bodyUsed, true, "Rejected IPN body must be drained for keep-alive reuse");
    for (const [route, url] of [[checkoutRoute, "checkout"], [cancelRoute, "cancel"], [resolveRoute, "resolve"]]) {
      const request = new Request(`http://localhost:3000/api/payments/sepay/${url}`, {
        method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" }, body: JSON.stringify({ invoiceId: "unused" }),
      });
      assert.equal((await route.POST(request)).status, 401);
      assert.equal(request.bodyUsed, true, `${url} must drain its rejected request body`);
    }
  });
  test("GET /api/payments/sepay/ipn returns 405 Method Not Allowed with Allow: POST", async () => {
    const res = ipnRoute.GET();
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "POST");
  });

  test("official Gateway IPN without undocumented payee fields is accepted when authenticated and order-bound", async () => {
    const { server } = fixture;
    const db = server.getRawDb();
    env.SEPAY_PAYEE_ACCOUNT = "0000000001";
    env.SEPAY_PAYEE_BANK = "TESTBANK";
    await seedIssuedInvoice(db, 100000);
    const pr = await checkout(100000);
    const result = await ipnRoute.POST(createIpnRequest({
      timestamp: 1757058220,
      notification_type: "ORDER_PAID",
      order: { id: "sepay-order-1", order_id: "provider-order-1", order_status: "CAPTURED", order_currency: "VND", order_amount: "100000.00", order_invoice_number: pr.orderCode },
      transaction: { id: "gateway-tx-no-payee-fields", payment_method: "BANK_TRANSFER", transaction_type: "PAYMENT", transaction_status: "APPROVED", transaction_amount: "100000", transaction_currency: "VND" },
      customer: null,
    }));
    assert.equal(result.status, 200);
    assert.equal((await db.prepare("SELECT status FROM invoices WHERE id='inv_sepay_1'").first()).status, "PAID");
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM payments WHERE invoice_id='inv_sepay_1'").first()).n, 1);
  });

  function reconcileFixture() {
    return reconcileRoute.POST(createJsonRequest(`${endpoint}/reconcile`, "POST", { invoiceId: "inv_sepay_1" }, fixture.cashierCookie));
  }

  function capturedDetail(code, tx, amount = 100000) {
    return Response.json({ data: {
      order_invoice_number: code, order_id: "order-" + code, order_status: "CAPTURED",
      order_amount: amount, order_currency: "VND",
      transactions: [{ id: tx, transaction_type: "PAYMENT", transaction_status: "APPROVED",
        transaction_amount: amount, transaction_currency: "VND" }],
    } });
  }

  for (const failure of ["disconnect", "503"]) {
    test("retries one transient " + failure + " on order detail without duplicate settlement", async () => {
      const { db } = fixture;
      await seedIssuedInvoice(db, 100000);
      const pr = await checkout(100000);
      let calls = 0;
      globalThis.fetch = async (url, init) => {
        assert.equal(init.method, "GET");
        assert.equal(init.redirect, "manual");
        assert.ok(String(url).endsWith("/detail/" + pr.orderCode));
        if (++calls === 1) {
          if (failure === "disconnect") throw new TypeError("connection lost");
          return new Response(null, {status: 503});
        }
        return capturedDetail(pr.orderCode, "tx-recovered");
      };
      assert.equal((await reconcileFixture()).status, 200);
      assert.equal((await reconcileFixture()).status, 200);
      assert.equal(calls, 2);
      assert.equal((await db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 1);
      assert.equal((await db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='SEPAY_PROVIDER_RECONCILIATION_SETTLED'").first()).n, 1);
    });
  }

  test("provider throttling is respected and persistent outage is bounded", async () => {
    await seedIssuedInvoice(fixture.db, 100000);
    await checkout(100000);
    for (const status of [401, 429, 503, 502]) {
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        return new Response(null, { status, headers: status === 503 ? { "Retry-After": "60" } : {} });
      };
      assert.equal((await reconcileFixture()).status, 503);
      assert.equal(calls, status === 502 ? 2 : 1);
      assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 0);
    }
  });

  test("provider HTTP 503, missing status and broken JSON fail closed without leaking upstream data", async () => {
    const { db } = fixture;
    await seedIssuedInvoice(db, 100000);
    await checkout(100000);
    for (const upstream of [new Response("private-detail", { status: 503 }), Response.json({ data: {} }), new Response("private-detail")]) {
      globalThis.fetch = async () => upstream;
      const response = await reconcileFixture();
      assert.equal(response.status, 503);
      assert.doesNotMatch(await response.text(), /private-detail/);
      assert.equal((await db.prepare("SELECT status FROM payment_requests").first()).status, "PENDING");
      assert.equal((await db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 0);
    }
  });

  test("IPN wins during detail fetch: no second credit, loyalty or settlement audit", async () => {
    const { db } = fixture;
    await seedIssuedInvoice(db, 100000, "cus_01");
    const pr = await checkout(100000);
    globalThis.fetch = async () => {
      await notifyPaid(pr, "tx-race");
      return capturedDetail(pr.orderCode, "tx-race");
    };
    assert.equal((await reconcileFixture()).status, 200);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 1);
    assert.equal((await db.prepare("SELECT points FROM memberships").first()).points, 10);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='SEPAY_PROVIDER_RECONCILIATION_SETTLED'").first()).n, 0);
  });

  test("conflicting ledger reference never marks a different capture as paid", async () => {
    const { db } = fixture;
    await seedIssuedInvoice(db, 100000);
    const pr = await checkout(50000);
    await db.prepare(`INSERT INTO payments (id, invoice_id, method, amount, reference, idempotency_key, received_by)
      VALUES ('prior', 'inv_sepay_1', 'BANK_TRANSFER', 50000, 'different-tx', ?, 'usr_cashier')`)
      .bind("sepay-ipn-" + pr.id).run();
    globalThis.fetch = async () => capturedDetail(pr.orderCode, "new-tx", 50000);
    assert.equal((await reconcileFixture()).status, 200);
    assert.equal((await db.prepare("SELECT status FROM payment_requests").first()).status, "REVIEW");
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 1);
  });

  test("same provider transaction on two orders goes to review without violating the unique index", async () => {
    const { db } = fixture;
    await seedIssuedInvoice(db, 100000);
    const pr = await checkout(100000);
    await insertHistoricalDuplicate(pr, "shared-tx");
    globalThis.fetch = async input => capturedDetail(String(input).split("/").pop(), "shared-tx");
    assert.equal((await reconcileFixture()).status, 200);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 1);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM payment_requests WHERE status='REVIEW'").first()).n, 1);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM payment_requests WHERE provider_transaction_id='shared-tx'").first()).n, 1);
  });

  test("order detail rejects redirects without forwarding credentials or changing pending requests", async () => {
    const { db, cashierCookie } = fixture;
    await seedIssuedInvoice(db, 100000);
    await checkout(100000, cashierCookie);
    const calls = [];
    globalThis.fetch = async (_, init) => {
      calls.push(init.redirect);
      return Response.redirect("https://redirect.invalid/private", 307);
    };
    const response = await reconcileRoute.POST(createJsonRequest(`${endpoint}/reconcile`, "POST", { invoiceId: "inv_sepay_1" }, cashierCookie));
    assert.equal(response.status, 503);
    assert.deepEqual(calls, ["manual"]);
    const message = await response.text();
    assert.match(message, /SEPAY_PROVIDER_REDIRECT_REJECTED/);
    assert.doesNotMatch(message, /redirect\.invalid/);
    assert.equal((await db.prepare("SELECT status FROM payment_requests").first()).status, "PENDING");
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 0);
  });

  test("order unknown to SePay (404) keeps the request pending without a 503 or a payment", async () => {
    const { db, cashierCookie } = fixture;
    await seedIssuedInvoice(db, 100000);
    const pr = await checkout(100000, cashierCookie, "unknown-order-first");
    globalThis.fetch = async () => Response.json({ message: "not found" }, { status: 404 });
    const response = await reconcileRoute.POST(createJsonRequest(`${endpoint}/reconcile`, "POST", { invoiceId: "inv_sepay_1" }, cashierCookie));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.invoiceStatus, "ISSUED");
    assert.equal((await db.prepare("SELECT status FROM payment_requests").first()).status, "PENDING");
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 0);
    const reopened = await checkout(100000, cashierCookie, "unknown-order-second");
    assert.equal(reopened.orderCode, pr.orderCode);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM payment_requests").first()).n, 1);
  });

  test("a 404 order does not block settling another captured order of the same invoice", async () => {
    const { db, cashierCookie } = fixture;
    await seedIssuedInvoice(db, 100000);
    const pr = await checkout(100000, cashierCookie, "mixed-unknown");
    const captured = await insertHistoricalDuplicate(pr, "captured");
    globalThis.fetch = async input => String(input).endsWith(encodeURIComponent(captured.orderCode))
      ? capturedDetail(captured.orderCode, "mixed-tx")
      : Response.json({ message: "not found" }, { status: 404 });
    const response = await reconcileRoute.POST(createJsonRequest(`${endpoint}/reconcile`, "POST", { invoiceId: "inv_sepay_1" }, cashierCookie));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.invoiceStatus, "PAID");
    assert.equal((await db.prepare("SELECT status FROM payment_requests WHERE id=?").bind(captured.id).first()).status, "PAID");
    assert.equal((await db.prepare("SELECT status FROM payment_requests WHERE id=?").bind(pr.id).first()).status, "PENDING");
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 1);
  });

  test("two simultaneous checkout keys cannot create two pending orders", async () => {
    const { db, cashierCookie } = fixture;
    await seedIssuedInvoice(db, 100000);
    const send = (idempotencyKey) => checkoutRoute.POST(createJsonRequest(
      `${endpoint}/checkout`, "POST", { invoiceId: "inv_sepay_1", amount: 100000, idempotencyKey }, cashierCookie,
    ));
    const results = await Promise.all(["race-first-key", "race-second-key"].map(send));
    assert.ok(results.some(r => r.status === 200));
    assert.ok(results.every(r => [200, 409].includes(r.status)));
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM payment_requests WHERE status='PENDING'").first()).n, 1);
  });

  test("authenticated SePay order-detail reconciliation settles once and survives duplicate reconciliation", async () => {
    const { server, cashierCookie } = fixture;
    const db = server.getRawDb();
    await seedIssuedInvoice(db, 100000);
    const pr = await checkout(100000, cashierCookie);
    let providerCalls = 0;
    globalThis.fetch = async (input) => {
      providerCalls += 1;
      assert.match(String(input), /pgapi-sandbox\.sepay\.vn\/v1\/order\/detail\//);
      return Response.json({ data: {
        id: "provider-order-uuid", order_id: "PROVIDER-ORDER-1", order_invoice_number: pr.orderCode,
        order_status: "CAPTURED", order_currency: "VND", order_amount: "100000.00",
        transactions: [{ id: "provider-tx-1", transaction_type: "PAYMENT", transaction_status: "APPROVED", transaction_amount: "100000", transaction_currency: "VND" }],
      } });
    };
    const call = () => reconcileRoute.POST(createJsonRequest(`${endpoint}/reconcile`, "POST", { invoiceId: "inv_sepay_1" }, cashierCookie));
    const first = await call();
    assert.equal(first.status, 200);
    assert.equal((await first.json()).data.invoiceStatus, "PAID");
    assert.equal((await db.prepare("SELECT status FROM payment_requests WHERE id=?").bind(pr.id).first()).status, "PAID");
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM payments WHERE invoice_id='inv_sepay_1'").first()).n, 1);
    const second = await call();
    assert.equal(second.status, 200);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM payments WHERE invoice_id='inv_sepay_1'").first()).n, 1);
    assert.equal(providerCalls, 1);
  });

  test("isolated SQLite snapshot survives reopening with a new cashier session and replay", async () => {
    // Use a dedicated mock even when the other tests target disposable Wrangler.
    const { createMockD1 } = await import("./helpers/d1-mock.mjs");
    const { extractCookie } = await import("./helpers/test-fixture.mjs");
    const { mkdtemp, unlink, rmdir } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { backup, DatabaseSync } = await import("node:sqlite");
    const original = fixture;
    const dir = await mkdtemp(join(tmpdir(), "bf79-isolated-"));
    const file = join(dir, "fixture.sqlite");
    const db = createMockD1();
    let reopened;
    try {
      fixture = await setupTestEnvironment(db);
      await seedIssuedInvoice(db, 923486, "cus_restart");
      const pr = await checkout(923486);
      await insertHistoricalDuplicate(pr, "restart");
      globalThis.fetch = async input => {
        const code = String(input).split("/").pop();
        return capturedDetail(code, "fixture-" + code, 923486);
      };
      assert.equal((await reconcileFixture()).status, 200);
      const history = "SELECT status,provider_transaction_id FROM payment_requests ORDER BY id";
      const before = db._raw.prepare(history).all();
      assert.deepEqual(before.map(row => row.status).sort(), ["PAID", "REVIEW"]);
      await backup(db._raw, file);
      db._raw.close();
      reopened = new DatabaseSync(file);
      env.DB = createMockD1({ connection: reopened });
      const login = await fixture.loginRoute.POST(createJsonRequest("http://localhost:3000/api/auth/login", "POST",
        { identity: "cashier@bidaflow.vn", password: "StrongPass123!" }));
      assert.equal(login.status, 200);
      const cookie = extractCookie(login);
      assert.ok(cookie && cookie !== fixture.cashierCookie);
      fixture.cashierCookie = cookie;
      globalThis.fetch = async () => { throw new Error("No provider lookup expected"); };
      assert.equal((await reconcileFixture()).status, 200);
      assert.deepEqual(reopened.prepare(history).all(), before);
      assert.equal(reopened.prepare("SELECT status FROM invoices").get().status, "PAID");
      assert.equal(reopened.prepare("SELECT SUM(amount) total FROM payments").get().total, 923486);
      assert.equal(reopened.prepare("SELECT points FROM memberships").get().points, 92);
      assert.equal(reopened.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
      assert.deepEqual(reopened.prepare("PRAGMA foreign_key_check").all(), []);
    } finally {
      fixture = original;
      env.DB = original.db;
      if (db._raw.isOpen) db._raw.close();
      reopened?.close();
      await unlink(file).catch(error => { if (error.code !== "ENOENT") throw error; });
      await rmdir(dir);
    }
  });

  test("provider reconciliation puts an additional captured order in REVIEW without overpaying", async () => {
    const { server, cashierCookie } = fixture;
    const db = server.getRawDb();
    await seedIssuedInvoice(db, 923486, "cus_01");
    const first = await checkout(923486, cashierCookie);
    const second = await insertHistoricalDuplicate(first, "captured");
    globalThis.fetch = async (input) => {
      const orderCode = decodeURIComponent(String(input).split("/").pop());
      return Response.json({ data: {
        id: `uuid-${orderCode}`, order_id: `provider-${orderCode}`, order_invoice_number: orderCode,
        order_status: "CAPTURED", order_currency: "VND", order_amount: "923486.00",
        transactions: [{ id: `tx-${orderCode}`, transaction_type: "PAYMENT", transaction_status: "APPROVED", transaction_amount: "923486", transaction_currency: "VND" }],
      } });
    };
    const run = () => reconcileRoute.POST(createJsonRequest(`${endpoint}/reconcile`, "POST", { invoiceId: "inv_sepay_1" }, cashierCookie));
    const responses = await Promise.all([run(), run()]);
    for (const response of responses) assert.equal(response.status, 200);
    assert.equal((await run()).status, 200);
    assert.equal((await db.prepare("SELECT COUNT(DISTINCT provider_transaction_id) n FROM payment_requests").first()).n, 2);
    assert.equal((await db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='SEPAY_PROVIDER_RECONCILIATION_SETTLED'").first()).n, 1);
    const states = (await db.prepare("SELECT id,status FROM payment_requests ORDER BY created_at DESC").all()).results;
    assert.deepEqual(new Set(states.map((row) => row.status)), new Set(["PAID", "REVIEW"]));
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM payments WHERE invoice_id='inv_sepay_1'").first()).n, 1);
    assert.equal((await db.prepare("SELECT SUM(amount) AS n FROM payments WHERE invoice_id='inv_sepay_1'").first()).n, 923486);
    assert.equal((await db.prepare("SELECT status FROM invoices WHERE id='inv_sepay_1'").first()).status, "PAID");
    assert.equal((await db.prepare("SELECT points FROM memberships").first()).points, 92);
    assert.equal((await db.prepare("PRAGMA integrity_check").first()).integrity_check, "ok");
    assert.deepEqual((await db.prepare("PRAGMA foreign_key_check").all()).results, []);
    assert.ok([first.id, second.id].includes(states.find((row) => row.status === "PAID").id));
  });

  test("provider reconciliation rejects wrong order amount and wrong identity without settlement", async () => {
    const { server, cashierCookie } = fixture;
    const db = server.getRawDb();
    await seedIssuedInvoice(db, 100000);
    const pr = await checkout(100000, cashierCookie);
    globalThis.fetch = async () => Response.json({ data: {
      id: "provider-order-uuid", order_id: "PROVIDER-ORDER-1", order_invoice_number: `${pr.orderCode}-wrong`,
      order_status: "CAPTURED", order_currency: "VND", order_amount: "100001.00",
      transactions: [{ id: "provider-tx-bad", transaction_type: "PAYMENT", transaction_status: "APPROVED", transaction_amount: "100001", transaction_currency: "VND" }],
    } });
    const response = await reconcileRoute.POST(createJsonRequest(`${endpoint}/reconcile`, "POST", { invoiceId: "inv_sepay_1" }, cashierCookie));
    assert.equal(response.status, 200);
    assert.equal((await db.prepare("SELECT status,mismatch_reason FROM payment_requests WHERE id=?").bind(pr.id).first()).status, "REVIEW");
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM payments WHERE invoice_id='inv_sepay_1'").first()).n, 0);
    assert.equal((await db.prepare("SELECT status FROM invoices WHERE id='inv_sepay_1'").first()).status, "ISSUED");
  });

  test("IPN fails closed (503) when SEPAY_IPN_SECRET is not configured", async () => {
    delete env.SEPAY_IPN_SECRET;
    const res = await ipnRoute.POST(createIpnRequest({ notification_type: "ORDER_PAID", order: {} }));
    assert.equal(res.status, 503);
    const json = await res.json();
    assert.equal(json.code, "IPN_NOT_CONFIGURED");
  });

  test("IPN rejects missing or forged X-Secret-Key with 401 and never mutates invoice or payments", async () => {
    const { server, cashierCookie } = fixture;
    const db = server.getRawDb();
    await seedIssuedInvoice(db, 100000);

    const checkoutRes = await checkoutRoute.POST(
      createJsonRequest("http://localhost:3000/api/payments/sepay/checkout", "POST", { invoiceId: "inv_sepay_1" }, cashierCookie),
    );
    assert.equal(checkoutRes.status, 200);
    const { data } = await checkoutRes.json();
    const orderCode = data.paymentRequest.orderCode;

    for (const badSecret of [null, "", "wrong-secret", `${TEST_IPN_SECRET}-extra`]) {
      const res = await ipnRoute.POST(
        createIpnRequest(
          {
            timestamp: 1757058220,
            notification_type: "ORDER_PAID",
            order: {
              id: "ord-1",
              order_id: "NP1",
              order_status: "CAPTURED",
              order_currency: "VND",
              order_amount: "100000.00",
              order_invoice_number: orderCode,
            },
            transaction: { id: "tx-1", payment_method: "BANK_TRANSFER", transaction_status: "APPROVED", transaction_amount: "100000" },
          },
          badSecret,
        ),
      );
      assert.equal(res.status, 401);
      const bodyText = await res.text();
      assert.equal(bodyText.includes(TEST_IPN_SECRET), false);
    }

    const inv = await db.prepare("SELECT status FROM invoices WHERE id = 'inv_sepay_1'").first();
    assert.equal(inv.status, "ISSUED");
    const payCount = await db.prepare("SELECT COUNT(*) AS cnt FROM payments WHERE invoice_id = 'inv_sepay_1'").first();
    assert.equal(payCount.cnt, 0);
  });

  test("IPN rejects malformed JSON and invalid payloads with 400", async () => {
    const badJsonRes = await ipnRoute.POST(createIpnRequest("{not-valid-json"));
    assert.equal(badJsonRes.status, 400);
    assert.equal((await badJsonRes.json()).code, "INVALID_JSON");

    const badPayloadRes = await ipnRoute.POST(createIpnRequest({ notification_type: "ORDER_PAID" }));
    assert.equal(badPayloadRes.status, 400);
    assert.equal((await badPayloadRes.json()).code, "INVALID_PAYLOAD");
  });

  test("Checkout signs fields without exposing secrets, and valid ORDER_PAID IPN settles invoice atomically and idempotently", async () => {
    const { server, cashierCookie } = fixture;
    const db = server.getRawDb();
    await seedIssuedInvoice(db, 120000, "cus_01");

    // Open a cash shift to verify SePay BANK_TRANSFER never adds to shift_cash_movements
    await db
      .prepare("INSERT INTO work_shifts (id, code, cashier_id, status, opening_cash) VALUES ('sh_1', 'CA-TEST-1', 'usr_cashier', 'OPEN', 500000)")
      .run();

    const checkoutRes = await checkoutRoute.POST(
      createJsonRequest(
        "http://localhost:3000/api/payments/sepay/checkout",
        "POST",
        { invoiceId: "inv_sepay_1", idempotencyKey: "sepay-idem-1" },
        cashierCookie,
      ),
    );
    assert.equal(checkoutRes.status, 200);
    const checkoutText = await checkoutRes.text();
    assert.equal(checkoutText.includes(TEST_MERCHANT_SECRET), false);
    assert.equal(checkoutText.includes(TEST_IPN_SECRET), false);

    const checkoutJson = JSON.parse(checkoutText);
    assert.equal(checkoutJson.ok, true);
    assert.equal(checkoutJson.data.checkout.checkoutUrl, "https://pay-sandbox.sepay.vn/v1/checkout/init");
    assert.equal(checkoutJson.data.checkout.fields.merchant, TEST_MERCHANT_ID);
    assert.equal(checkoutJson.data.checkout.fields.order_amount, "120000");
    assert.ok(checkoutJson.data.checkout.fields.signature);

    // Checkout alone must NOT mark invoice PAID
    const invBefore = await db.prepare("SELECT status FROM invoices WHERE id = 'inv_sepay_1'").first();
    assert.equal(invBefore.status, "ISSUED");

    const orderCode = checkoutJson.data.paymentRequest.orderCode;
    const ipnPayload = {
      timestamp: 1757058220,
      notification_type: "ORDER_PAID",
      order: {
        id: "e2c195be-c721-47eb-b323-99ab24e52d85",
        order_id: "NPSETVI001",
        order_status: "CAPTURED",
        order_currency: "VND",
        order_amount: "120000.00",
        order_invoice_number: orderCode,
      },
      transaction: {
        id: "tx-sepay-001",
        payment_method: "BANK_TRANSFER",
        transaction_status: "APPROVED",
        transaction_amount: "120000",
      },
      customer: { name: "Sensitive Customer Name" },
    };

    // Concurrent duplicate IPNs
    const [r1, r2] = await Promise.all([
      ipnRoute.POST(createIpnRequest(ipnPayload)),
      ipnRoute.POST(createIpnRequest(ipnPayload)),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    const [j1, j2] = await Promise.all([r1.json(), r2.json()]);
    assert.equal(j1.status, "PAID");
    assert.equal(j2.status, "PAID");
    assert.equal([j1.deduplicated, j2.deduplicated].filter(Boolean).length, 1);

    // Replay after PAID
    const r3 = await ipnRoute.POST(createIpnRequest(ipnPayload));
    assert.equal(r3.status, 200);
    const j3 = await r3.json();
    assert.equal(j3.deduplicated, true);

    const invAfter = await db.prepare("SELECT status FROM invoices WHERE id = 'inv_sepay_1'").first();
    assert.equal(invAfter.status, "PAID");

    const payments = await db.prepare("SELECT method, amount, reference FROM payments WHERE invoice_id = 'inv_sepay_1'").all();
    assert.equal(payments.results.length, 1);
    assert.equal(payments.results[0].method, "BANK_TRANSFER");
    assert.equal(payments.results[0].amount, 120000);
    assert.equal(payments.results[0].reference, "tx-sepay-001");

    // Loyalty awarded exactly once (120000 / 10000 = 12)
    const mem = await db.prepare("SELECT points FROM memberships WHERE id = 'mem_01'").first();
    assert.equal(mem.points, 12);

    // Cash drawer untouched
    const cashMovements = await db.prepare("SELECT COUNT(*) AS cnt FROM shift_cash_movements WHERE shift_id = 'sh_1'").first();
    assert.equal(cashMovements.cnt, 0);

    // Customer PII not leaked into audit metadata
    const audits = await db.prepare("SELECT metadata_json FROM audit_logs WHERE action = 'SEPAY_IPN_INVOICE_PAID'").all();
    assert.equal(audits.results.length, 1);
    assert.equal((audits.results[0].metadata_json ?? "").includes("Sensitive Customer Name"), false);
  });

  test("IPN with amount or currency mismatch marks REVIEW and never marks invoice PAID", async () => {
    const { server, cashierCookie } = fixture;
    const db = server.getRawDb();
    await seedIssuedInvoice(db, 150000);

    const checkoutRes = await checkoutRoute.POST(
      createJsonRequest("http://localhost:3000/api/payments/sepay/checkout", "POST", { invoiceId: "inv_sepay_1" }, cashierCookie),
    );
    const { data } = await checkoutRes.json();
    const orderCode = data.paymentRequest.orderCode;

    const wrongAmountRes = await ipnRoute.POST(
      createIpnRequest({
        timestamp: 1757058220,
        notification_type: "ORDER_PAID",
        order: {
          order_id: "NP-MISMATCH",
          order_status: "CAPTURED",
          order_currency: "VND",
          order_amount: "100000.00",
          order_invoice_number: orderCode,
        },
        transaction: { id: "tx-bad-amt", payment_method: "BANK_TRANSFER", transaction_status: "APPROVED", transaction_amount: "100000" },
      }),
    );
    assert.equal(wrongAmountRes.status, 200);
    const json = await wrongAmountRes.json();
    assert.equal(json.status, "REVIEW");
    assert.equal(json.reason, "AMOUNT_MISMATCH");

    const inv = await db.prepare("SELECT status FROM invoices WHERE id = 'inv_sepay_1'").first();
    assert.equal(inv.status, "ISSUED");
    const payCount = await db.prepare("SELECT COUNT(*) AS cnt FROM payments WHERE invoice_id = 'inv_sepay_1'").first();
    assert.equal(payCount.cnt, 0);

    const resolveRes = await resolveRoute.POST(
      createJsonRequest(
        "http://localhost:3000/api/payments/sepay/resolve",
        "POST",
        { paymentRequestId: data.paymentRequest.id, note: "Khách chuyển thiếu 50k, đã liên hệ hoàn tiền" },
        cashierCookie,
      ),
    );
    assert.equal(resolveRes.status, 200);
    assert.equal((await resolveRes.json()).data.status, "FAILED");
  });

  test("Partial CASH + SePay payment settles invoice cleanly and only CASH hits shift drawer", async () => {
    const { actionRoute, server, cashierCookie } = fixture;
    const db = server.getRawDb();
    await seedIssuedInvoice(db, 100000);
    await db
      .prepare("INSERT INTO work_shifts (id, code, cashier_id, status, opening_cash) VALUES ('sh_1', 'CA-TEST-1', 'usr_cashier', 'OPEN', 500000)")
      .run();

    // 1. Pay 40,000 VND in CASH
    const cashRes = await actionRoute.POST(
      createJsonRequest(
        "http://localhost:3000/api/action",
        "POST",
        { action: "invoice.pay", payload: { invoiceId: "inv_sepay_1", method: "CASH", amount: 40000, idempotencyKey: "cash-part-1" } },
        cashierCookie,
      ),
    );
    assert.equal(cashRes.status, 200);

    // 2. Create SePay checkout for remaining 60,000 VND
    const checkoutRes = await checkoutRoute.POST(
      createJsonRequest("http://localhost:3000/api/payments/sepay/checkout", "POST", { invoiceId: "inv_sepay_1" }, cashierCookie),
    );
    assert.equal(checkoutRes.status, 200);
    const { data } = await checkoutRes.json();
    assert.equal(data.paymentRequest.expectedAmount, 60000);

    // 3. IPN confirms 60,000 VND
    const ipnRes = await ipnRoute.POST(
      createIpnRequest({
        timestamp: 1757058220,
        notification_type: "ORDER_PAID",
        order: {
          order_id: "NP-PARTIAL-1",
          order_status: "CAPTURED",
          order_currency: "VND",
          order_amount: "60000.00",
          order_invoice_number: data.paymentRequest.orderCode,
        },
        transaction: { id: "tx-partial-1", payment_method: "BANK_TRANSFER", transaction_status: "APPROVED", transaction_amount: "60000" },
      }),
    );
    assert.equal(ipnRes.status, 200);
    const ipnJson = await ipnRes.json();
    assert.equal(ipnJson.invoiceStatus, "PAID");

    const statusRes = await statusRoute.GET(
      createJsonRequest("http://localhost:3000/api/payments/sepay/status?invoiceId=inv_sepay_1", "GET", null, cashierCookie),
    );
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.data.invoice.status, "PAID");
    assert.equal(statusJson.data.invoice.paidAmount, 100000);
    assert.equal(statusJson.data.invoice.remainingAmount, 0);

    const cashRow = await db.prepare("SELECT SUM(amount) AS total FROM shift_cash_movements WHERE shift_id = 'sh_1'").first();
    assert.equal(cashRow.total, 40000);
  });

  test("Cancel pending SePay checkout prevents late ORDER_PAID from auto-settling (marks REVIEW)", async () => {
    const { server, cashierCookie } = fixture;
    const db = server.getRawDb();
    await seedIssuedInvoice(db, 80000);

    const checkoutRes = await checkoutRoute.POST(
      createJsonRequest("http://localhost:3000/api/payments/sepay/checkout", "POST", { invoiceId: "inv_sepay_1" }, cashierCookie),
    );
    const { data } = await checkoutRes.json();

    const cancelRes = await cancelRoute.POST(
      createJsonRequest(
        "http://localhost:3000/api/payments/sepay/cancel",
        "POST",
        { paymentRequestId: data.paymentRequest.id },
        cashierCookie,
      ),
    );
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).data.status, "CANCELLED");

    const lateIpn = await ipnRoute.POST(
      createIpnRequest({
        timestamp: 1757058220,
        notification_type: "ORDER_PAID",
        order: {
          order_id: "NP-LATE-1",
          order_status: "CAPTURED",
          order_currency: "VND",
          order_amount: "80000.00",
          order_invoice_number: data.paymentRequest.orderCode,
        },
        transaction: { id: "tx-late-1", payment_method: "BANK_TRANSFER", transaction_status: "APPROVED", transaction_amount: "80000" },
      }),
    );
    assert.equal(lateIpn.status, 200);
    assert.equal((await lateIpn.json()).status, "REVIEW");

    const inv = await db.prepare("SELECT status FROM invoices WHERE id = 'inv_sepay_1'").first();
    assert.equal(inv.status, "ISSUED");
  });

  test("status polling does not expire a request after its invoice is already settled", async () => {
    const { server, cashierCookie } = fixture;
    const db = server.getRawDb();
    await seedIssuedInvoice(db, 80000);
    const request = await checkout(80000, cashierCookie);
    await db.prepare("UPDATE payment_requests SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").bind(request.id).run();
    await db.prepare("INSERT INTO payments (id, invoice_id, method, amount, requested_amount, reference, idempotency_key, received_by) VALUES ('already_paid','inv_sepay_1','BANK_TRANSFER',80000,80000,'provider-proof',?,'usr_cashier')").bind(`sepay-ipn-${request.id}`).run();
    await db.prepare("UPDATE invoices SET status='PAID', paid_at=CURRENT_TIMESTAMP WHERE id='inv_sepay_1'").run();

    const response = await statusRoute.GET(
      createJsonRequest("http://localhost:3000/api/payments/sepay/status?invoiceId=inv_sepay_1", "GET", null, cashierCookie),
    );
    assert.equal(response.status, 200);
    const status = await db.prepare("SELECT status FROM payment_requests WHERE id=?").bind(request.id).first();
    assert.equal(status.status, "PENDING");
  });

  test("status polling expires only the requested SePay order", async () => {
    const { server, cashierCookie } = fixture;
    const db = server.getRawDb();
    await seedIssuedInvoice(db, 120000);
    const first = await checkout(50000, cashierCookie);
    const second = await insertHistoricalDuplicate(first, "expire");
    await db.prepare("UPDATE payment_requests SET expires_at='2000-01-01T00:00:00.000Z' WHERE id IN (?,?)").bind(first.id, second.id).run();

    const response = await statusRoute.GET(
      createJsonRequest(`http://localhost:3000/api/payments/sepay/status?orderCode=${first.orderCode}`, "GET", null, cashierCookie),
    );
    assert.equal(response.status, 200);
    const rows = await db.prepare("SELECT id,status FROM payment_requests WHERE id IN (?,?) ORDER BY id").bind(first.id, second.id).all();
    assert.equal(rows.results.find((row) => row.id === first.id).status, "EXPIRED");
    assert.equal(rows.results.find((row) => row.id === second.id).status, "PENDING");
  });

  test("checkout with a new dialog key reuses the existing provider order", async () => {
    await seedIssuedInvoice(fixture.db, 120000);
    const first = await checkout(120000, fixture.cashierCookie);
    let providerCalls = 0;
    globalThis.fetch = async () => {
      providerCalls += 1;
      return Response.json({ data: {
        order_id: "provider-existing-order", order_invoice_number: first.orderCode,
        order_status: "PENDING", order_currency: "VND", order_amount: "120000.00", transactions: [],
      } });
    };
    const reused = await checkout(120000, fixture.cashierCookie, "new-dialog-key");
    assert.equal(reused.id, first.id);
    assert.equal(reused.orderCode, first.orderCode);
    assert.equal(providerCalls, 1);
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) AS n FROM payment_requests WHERE invoice_id='inv_sepay_1'").first()).n, 1);
  });

  test("Checkout form and HMAC follow SePay's documented field order", async () => {
    const { createHmac } = await import("node:crypto");
    const { SePayPaymentGateway } = await import("@/lib/sepay");
    const gw = new SePayPaymentGateway({
      environment: "sandbox",
      merchantId: "SP-TEST-123",
      merchantSecret: TEST_MERCHANT_SECRET,
    });
    const payload = await gw.createCheckoutPayload({
      orderCode: "BF-ORDER-01",
      amount: 75000,
      description: "Thanh toan hoa don HD-01",
      successUrl: "https://staging.example.com/?sepay=return",
      errorUrl: "https://staging.example.com/?sepay=error",
      cancelUrl: "https://staging.example.com/?sepay=cancel",
    });
    const expectedCanonical = [
      "order_amount=75000",
      "merchant=SP-TEST-123",
      "currency=VND",
      "operation=PURCHASE",
      "order_description=Thanh toan hoa don HD-01",
      "order_invoice_number=BF-ORDER-01",
      "payment_method=BANK_TRANSFER",
      "success_url=https://staging.example.com/?sepay=return",
      "error_url=https://staging.example.com/?sepay=error",
      "cancel_url=https://staging.example.com/?sepay=cancel",
    ].join(",");
    const expectedSig = createHmac("sha256", TEST_MERCHANT_SECRET).update(expectedCanonical).digest("base64");
    assert.equal(payload.fields.signature, expectedSig);
    assert.deepEqual(Object.keys(payload.fields), [
      "order_amount", "merchant", "currency", "operation", "order_description",
      "order_invoice_number", "payment_method", "success_url", "error_url", "cancel_url", "signature",
    ]);
  });

  test("RBAC blocks SERVICE/WAREHOUSE (403) and unauthenticated (401) on SePay endpoints", async () => {
    const { server, serviceCookie, warehouseCookie, cashierCookie } = fixture;
    const db = server.getRawDb();
    await seedIssuedInvoice(db, 90000);

    for (const cookie of [null, serviceCookie, warehouseCookie]) {
      const expectedStatus = cookie === null ? 401 : 403;
      const res = await checkoutRoute.POST(
        createJsonRequest("http://localhost:3000/api/payments/sepay/checkout", "POST", { invoiceId: "inv_sepay_1" }, cookie),
      );
      assert.equal(res.status, expectedStatus);
    }

    const unauthStatus = await statusRoute.GET(
      createJsonRequest("http://localhost:3000/api/payments/sepay/status?invoiceId=inv_sepay_1", "GET", null, null),
    );
    assert.equal(unauthStatus.status, 401);

    const whStatus = await statusRoute.GET(
      createJsonRequest("http://localhost:3000/api/payments/sepay/status?invoiceId=inv_sepay_1", "GET", null, warehouseCookie),
    );
    assert.equal(whStatus.status, 403);

    const cashStatus = await statusRoute.GET(
      createJsonRequest("http://localhost:3000/api/payments/sepay/status?invoiceId=inv_sepay_1", "GET", null, cashierCookie),
    );
    assert.equal(cashStatus.status, 200);
    const serviceStatus = await statusRoute.GET(
      createJsonRequest(`${endpoint}/status?invoiceId=inv_sepay_1`, "GET", null, serviceCookie),
    );
    assert.equal(serviceStatus.status, 200);

    const pr = await checkout();
    for (const cookie of [null, serviceCookie, warehouseCookie]) {
      for (const [name, route] of [["cancel", cancelRoute], ["resolve", resolveRoute]]) {
        const res = await route.POST(createJsonRequest(
          `${endpoint}/${name}`, "POST", { paymentRequestId: pr.id, note: "Kiểm tra quyền" }, cookie,
        ));
        assert.equal(res.status, cookie ? 403 : 401);
      }
    }
    for (const [name, route] of [["checkout", checkoutRoute], ["cancel", cancelRoute], ["resolve", resolveRoute]]) {
      const req = createJsonRequest(`${endpoint}/${name}`, "POST", { paymentRequestId: pr.id }, cashierCookie);
      req.headers.set("origin", "https://cross-origin.example");
      assert.equal((await route.POST(req)).status, 403);
    }
    assert.equal((await db.prepare("SELECT status FROM payment_requests WHERE id=?").bind(pr.id).first()).status, "PENDING");
  });

  test("IPN rejects wrong currency (REVIEW), unknown orderCode (UNMATCHED), and second IPN on already PAID invoice (REVIEW)", async () => {
    const { server, cashierCookie } = fixture;
    const db = server.getRawDb();
    await seedIssuedInvoice(db, 100000);

    const c1 = await checkoutRoute.POST(
      createJsonRequest("http://localhost:3000/api/payments/sepay/checkout", "POST", { invoiceId: "inv_sepay_1", idempotencyKey: "k1" }, cashierCookie),
    );
    const pr1 = (await c1.json()).data.paymentRequest;

    // 1. Unknown order code -> 200 UNMATCHED, no payment created
    const unknownRes = await ipnRoute.POST(
      createIpnRequest({
        timestamp: 1757058220,
        notification_type: "ORDER_PAID",
        order: { order_status: "CAPTURED", order_currency: "VND", order_amount: "100000", order_invoice_number: "BF-UNKNOWN-999" },
      }),
    );
    assert.equal(unknownRes.status, 200);
    assert.equal((await unknownRes.json()).status, "UNMATCHED");

    // 2. Wrong currency -> 200 REVIEW, no payment created
    const usdRes = await ipnRoute.POST(
      createIpnRequest({
        timestamp: 1757058220,
        notification_type: "ORDER_PAID",
        order: { order_status: "CAPTURED", order_currency: "USD", order_amount: "100000", order_invoice_number: pr1.orderCode },
      }),
    );
    assert.equal(usdRes.status, 200);
    const usdJson = await usdRes.json();
    assert.equal(usdJson.status, "REVIEW");
    assert.equal(usdJson.reason, "CURRENCY_MISMATCH");

    // 3. Already PAID invoice receiving another SePay IPN -> REVIEW, no extra payment
    const pr2 = await insertHistoricalDuplicate(pr1, "already-paid");
    await db.prepare("UPDATE invoices SET status = 'PAID', paid_at = CURRENT_TIMESTAMP WHERE id = 'inv_sepay_1'").run();

    const paidDupRes = await ipnRoute.POST(
      createIpnRequest({
        timestamp: 1757058220,
        notification_type: "ORDER_PAID",
        order: { order_status: "CAPTURED", order_currency: "VND", order_amount: "100000", order_invoice_number: pr2.orderCode },
        transaction: { id: "tx-dup-paid", payment_method: "BANK_TRANSFER", transaction_status: "APPROVED", transaction_amount: "100000" },
      }),
    );
    assert.equal(paidDupRes.status, 200);
    const paidDupJson = await paidDupRes.json();
    assert.equal(paidDupJson.status, "REVIEW");
    assert.equal(paidDupJson.reason, "INVOICE_ALREADY_PAID");
    const payCnt = await db.prepare("SELECT COUNT(*) AS cnt FROM payments WHERE invoice_id = 'inv_sepay_1'").first();
    assert.equal(payCnt.cnt, 0);
  });

  test("Full E2E: table -> session -> order -> stock decrement -> invoice -> SePay IPN -> shift close -> report", async () => {
    const { actionRoute, appRoute, server, cashierCookie, managerCookie } = fixture;
    const db = server.getRawDb();

    await db.prepare("INSERT INTO areas (id, code, name) VALUES ('a_e2e', 'KV_E2E', 'Khu E2E')").run();
    await db.prepare("INSERT INTO table_types (id, code, name, base_hourly_rate) VALUES ('tt_e2e', 'LIBRE_E2E', 'Bàn Libre', 50000)").run();
    await db.prepare("INSERT INTO billiard_tables (id, code, name, area_id, table_type_id, status) VALUES ('tbl_e2e', 'B201', 'Bàn 201', 'a_e2e', 'tt_e2e', 'AVAILABLE')").run();
    await db.prepare("INSERT INTO product_categories (id, code, name) VALUES ('cat_e2e', 'CAT_E2E', 'Đồ uống')").run();
    await db.prepare("INSERT INTO products (id, code, name, category_id, kind, unit, sale_price, stock_quantity, track_stock) VALUES ('p_e2e', 'COCA_E2E', 'Coca', 'cat_e2e', 'PRODUCT', 'Lon', 15000, 50, 1)").run();

    // Independent expected values: openingCash = 500000, 2 x 15000 = 30000, stock 50 -> 48
    const openShiftRes = await actionRoute.POST(
      createJsonRequest("http://localhost:3000/api/action", "POST", { action: "shift.open", payload: { openingCash: 500000 } }, cashierCookie),
    );
    assert.equal(openShiftRes.status, 200);
    const openShiftJson = await openShiftRes.json();
    const shiftId = openShiftJson.data?.shiftId ?? openShiftJson.data?.id ?? (await db.prepare("SELECT id FROM work_shifts WHERE status = 'OPEN'").first()).id;

    const startRes = await actionRoute.POST(
      createJsonRequest("http://localhost:3000/api/action", "POST", { action: "session.start", payload: { tableId: "tbl_e2e", guestCount: 2 } }, cashierCookie),
    );
    assert.equal(startRes.status, 200);
    const startJson = await startRes.json();
    const sessionId = startJson.data?.sessionId ?? startJson.data?.id ?? (await db.prepare("SELECT id FROM play_sessions WHERE status = 'ACTIVE'").first()).id;

    const addRes = await actionRoute.POST(
      createJsonRequest("http://localhost:3000/api/action", "POST", { action: "order.add", payload: { sessionId, productId: "p_e2e", quantity: 2 } }, cashierCookie),
    );
    assert.equal(addRes.status, 200);
    const addJson = await addRes.json();
    const itemId = addJson.data?.orderItemId ?? addJson.data?.itemId ?? addJson.data?.id ?? (await db.prepare("SELECT id FROM order_items LIMIT 1").first()).id;

    const serveRes = await actionRoute.POST(
      createJsonRequest("http://localhost:3000/api/action", "POST", { action: "order.item.status", payload: { itemId, status: "SERVED" } }, cashierCookie),
    );
    assert.equal(serveRes.status, 200);

    const stockAfterServe = await db.prepare("SELECT stock_quantity FROM products WHERE id = 'p_e2e'").first();
    assert.equal(stockAfterServe.stock_quantity, 48);

    const endRes = await actionRoute.POST(
      createJsonRequest("http://localhost:3000/api/action", "POST", { action: "session.end", payload: { sessionId, confirmPendingOrders: true } }, cashierCookie),
    );
    assert.equal(endRes.status, 200);

    const invRes = await actionRoute.POST(
      createJsonRequest("http://localhost:3000/api/action", "POST", { action: "invoice.create", payload: { sessionId } }, cashierCookie),
    );
    assert.equal(invRes.status, 200);
    const invData = (await invRes.json()).data;
    assert.ok(invData.total >= 30000);

    const checkoutRes = await checkoutRoute.POST(
      createJsonRequest("http://localhost:3000/api/payments/sepay/checkout", "POST", { invoiceId: invData.invoiceId }, cashierCookie),
    );
    assert.equal(checkoutRes.status, 200);
    const pr = (await checkoutRes.json()).data.paymentRequest;
    assert.equal(pr.expectedAmount, invData.total);

    const ipnRes = await ipnRoute.POST(
      createIpnRequest({
        timestamp: 1757058220,
        notification_type: "ORDER_PAID",
        order: { order_id: "NP-E2E-1", order_status: "CAPTURED", order_currency: "VND", order_amount: String(invData.total), order_invoice_number: pr.orderCode },
        transaction: { id: "tx-e2e-1", payment_method: "BANK_TRANSFER", transaction_status: "APPROVED", transaction_amount: String(invData.total) },
      }),
    );
    assert.equal(ipnRes.status, 200);
    assert.equal((await ipnRes.json()).invoiceStatus, "PAID");

    const closeShiftRes = await actionRoute.POST(
      createJsonRequest("http://localhost:3000/api/action", "POST", { action: "shift.close", payload: { actualCash: 500000, notes: "Đóng ca E2E SePay" } }, cashierCookie),
    );
    assert.equal(closeShiftRes.status, 200);
    const shiftRow = await db.prepare("SELECT expected_cash, actual_cash, difference FROM work_shifts WHERE id = ?").bind(shiftId).first();
    assert.equal(shiftRow.expected_cash, 500000);
    assert.equal(shiftRow.actual_cash, 500000);
    assert.equal(shiftRow.difference, 0);

    const appRes = await appRoute.GET(createJsonRequest("http://localhost:3000/api/app", "GET", null, managerCookie));
    assert.equal(appRes.status, 200);
    const appJson = await appRes.json();
    assert.equal(appJson.summary.today_revenue, invData.total);
  });
});
