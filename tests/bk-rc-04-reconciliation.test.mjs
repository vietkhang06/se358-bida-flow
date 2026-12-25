import test, { describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setupTestEnvironment, createJsonRequest } from "./helpers/test-fixture.mjs";
import { env } from "./helpers/cf-mock.mjs";
import { buildReportCsv, withUtf8Bom } from "../lib/report-csv.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ORACLE = JSON.parse(
  fs.readFileSync(path.join(root, "docs", "qa", "BK-RC-04-RECONCILIATION-DATASET.json"), "utf8"),
);

const TEST_IPN_SECRET = "bkrc04_reconcile_ipn_secret";
const TEST_MERCHANT_ID = "SP-BKRC04-MERCHANT";
const TEST_MERCHANT_SECRET = "bkrc04_reconcile_merchant_secret";

let localD1;

async function createLocalD1() {
  const { getPlatformProxy } = await import("wrangler");
  const { mkdtemp, writeFile, readdir, readFile, rm, rmdir } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "bidaflow-bkrc04-d1-"));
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
      name: "bidaflow-bkrc04-test",
      compatibility_date: "2026-05-01",
      d1_databases: [{ binding: "DB", database_name: "bkrc04-test", database_id: crypto.randomUUID() }],
    }));
    proxy = await getPlatformProxy({ configPath, persist: false, remoteBindings: false });
    const migrations = new URL("../drizzle/", import.meta.url);
    for (const file of (await readdir(migrations)).filter((name) => /^\d+_.*\.sql$/.test(name)).sort()) {
      const sql = await readFile(new URL(file, migrations), "utf8");
      await proxy.env.DB.batch(
        sql
          .split("--> statement-breakpoint")
          .filter((part) => part.trim())
          .map((part) => proxy.env.DB.prepare(part)),
      );
    }
    return { db: proxy.env.DB, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

describe("BK-RC-04: Financial reconciliation across invoices, shift cash drawer, loyalty, discounts, 0 VND, cancelled, partial, SePay IPN, concurrency, and ICT/UTC KPIs", () => {
  let fixture;
  let ipnRoute;
  let checkoutRoute;

  beforeEach(async () => {
    localD1 = process.env.BIDAFLOW_TEST_BKRC04_D1 === "1" ? await createLocalD1() : undefined;
    fixture = await setupTestEnvironment(localD1?.db);
    env.SEPAY_ENV = "sandbox";
    env.SEPAY_PUBLIC_BASE_URL = "https://staging.example.com";
    env.SEPAY_MERCHANT_ID = TEST_MERCHANT_ID;
    env.SEPAY_MERCHANT_SECRET = TEST_MERCHANT_SECRET;
    env.SEPAY_IPN_SECRET = TEST_IPN_SECRET;
    ipnRoute = await import("@/app/api/payments/sepay/ipn/route");
    checkoutRoute = await import("@/app/api/payments/sepay/checkout/route");
  });

  afterEach(async () => {
    delete env.SEPAY_ENV;
    delete env.SEPAY_PUBLIC_BASE_URL;
    delete env.SEPAY_MERCHANT_ID;
    delete env.SEPAY_MERCHANT_SECRET;
    delete env.SEPAY_IPN_SECRET;
    if (localD1) await localD1.dispose();
    else fixture.db._raw.close();
  });

  test("reconciles all 7 pre-locked oracle scenarios: integer VND rounding, discount cap, 0 VND, cancelled, partial, SePay IPN + CASH + external, closed shift, loyalty once, and ICT/UTC KPIs + CSV", async () => {
    const { actionRoute, appRoute, managerCookie, cashierCookie, server } = fixture;
    const db = server.getRawDb();

    const actRaw = async (action, payload, cookie = cashierCookie) => {
      const res = await actionRoute.POST(
        createJsonRequest("http://localhost:3000/api/action", "POST", { action, payload }, cookie),
      );
      return { status: res.status, json: await res.json() };
    };
    const act = async (action, payload, cookie = cashierCookie) => {
      const { status, json } = await actRaw(action, payload, cookie);
      assert.equal(status, 200, `${action} failed (${status}): ${JSON.stringify(json)}`);
      return json.data;
    };

    // Seed tables, products, VIP 15% member
    await db.prepare("INSERT INTO areas (id, code, name) VALUES ('a_bk04', 'KV_BK04', 'Khu BK04')").run();
    await db.prepare("INSERT INTO table_types (id, code, name, base_hourly_rate) VALUES ('tt_bk04', 'POOL_BK04', 'Pool BK04', 100000)").run();
    for (let i = 1; i <= 7; i += 1) {
      await db
        .prepare("INSERT INTO billiard_tables (id, code, name, area_id, table_type_id, status) VALUES (?, ?, ?, 'a_bk04', 'tt_bk04', 'AVAILABLE')")
        .bind(`t_bk04_${i}`, `BK04-${i}`, `Bàn BK04-${i}`)
        .run();
    }
    await db.prepare("INSERT INTO product_categories (id, code, name) VALUES ('cat_bk04', 'DRK4', 'Đồ uống')").run();
    await db.prepare("INSERT INTO products (id, code, name, category_id, kind, unit, sale_price, stock_quantity, track_stock) VALUES ('p_sting4', 'ST4', 'Sting BK04', 'cat_bk04', 'PRODUCT', 'Lon', 20000, 100, 1)").run();
    await db.prepare("INSERT INTO products (id, code, name, category_id, kind, unit, sale_price, stock_quantity, track_stock) VALUES ('p_coffee4', 'CF4', 'Cà phê BK04', 'cat_bk04', 'PRODUCT', 'Ly', 25000, 100, 1)").run();

    await act("customer.save", { fullName: "Hội Viên BK04", phone: "0904440001" }, cashierCookie);
    const vipCustomer = await server.queryOne("SELECT id FROM customers WHERE phone = '0904440001'");
    await act("tier.save", { code: "VIP15", name: "VIP 15%", minPoints: 0, discountPercent: 15 }, managerCookie);
    const vipTier = await server.queryOne("SELECT id FROM membership_tiers WHERE code = 'VIP15'");
    await act("membership.save", { customerId: vipCustomer.id, tierId: vipTier.id }, managerCookie);

    const seedClosedSession = async (idx, tableAmount, customerId = null, orderSpec = null) => {
      const sid = `ses_bk04_${idx}`;
      await db
        .prepare(
          "INSERT INTO play_sessions (id, code, table_id, customer_id, opened_by, status, started_at, ended_at, table_amount) VALUES (?, ?, ?, ?, 'usr_cashier', 'CLOSED', '2026-12-15T14:00:00.000Z', '2026-12-15T15:00:00.000Z', ?)",
        )
        .bind(sid, `PS-BK04-${idx}`, `t_bk04_${idx}`, customerId, tableAmount)
        .run();
      if (orderSpec) {
        const oid = `ord_bk04_${idx}`;
        await db.prepare("INSERT INTO orders (id, code, session_id, status, created_by) VALUES (?, ?, ?, 'COMPLETED', 'usr_service')").bind(oid, `OD-BK04-${idx}`, sid).run();
        await db
          .prepare("INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, status) VALUES (?, ?, ?, ?, ?, ?, 'SERVED')")
          .bind(`oi_bk04_${idx}`, oid, orderSpec.productId, orderSpec.name, orderSpec.qty, orderSpec.price)
          .run();
      }
      return sid;
    };

    const s1 = await seedClosedSession(1, 100000, null, { productId: "p_sting4", name: "Sting BK04", qty: 2, price: 20000 });
    const s2 = await seedClosedSession(2, 133333, vipCustomer.id, { productId: "p_coffee4", name: "Cà phê BK04", qty: 3, price: 25000 });
    const s3 = await seedClosedSession(3, 50000, null, null);
    const s4 = await seedClosedSession(4, 160000, null, null);
    const s5 = await seedClosedSession(5, 90000, null, null);
    const s6 = await seedClosedSession(6, 80000, null, null);
    const s7 = await seedClosedSession(7, 70000, null, null);

    // Open cashier shift with 500,000 VND
    await act("shift.open", { openingCash: ORACLE.shift.openingCash, notes: "Ca đối soát BK-RC-04" }, cashierCookie);

    // 1. INV_WALKIN_CASH: 140,000 CASH (paid_at = 2026-12-15T16:59:59.000Z)
    const { invoiceId: inv1 } = await act("invoice.create", { sessionId: s1 });
    await act("invoice.pay", {
      invoiceId: inv1,
      method: "CASH",
      amount: 140000,
      idempotencyKey: "bk04-inv1-cash",
      recordingMode: "COUNTER_CASH",
    });
    await db.prepare("UPDATE invoices SET paid_at = '2026-12-15T16:59:59.000Z' WHERE id = ?").bind(inv1).run();

    // 2. INV_MEMBER_MULTI: VIP 15% of 208,333 = 31,250 + Voucher 15,000 + Surcharge 12,917 = 175,000
    const { invoiceId: inv2 } = await act("invoice.create", { sessionId: s2 });
    // Regression check: reject fractional VND adjustment (400)
    const nonIntAdj = await actRaw("invoice.adjust", { invoiceId: inv2, type: "DISCOUNT", amount: 1000.5, description: "Lẻ xu" });
    assert.equal(nonIntAdj.status, 400);
    await act("invoice.adjust", { invoiceId: inv2, type: "DISCOUNT", amount: 15000, description: "Voucher VOUCHER15K" });
    await act("invoice.adjust", { invoiceId: inv2, type: "SURCHARGE", amount: 12917, description: "Phụ thu VIP" });
    const inv2BeforePay = await server.queryOne("SELECT table_amount, service_amount, discount_amount, surcharge_amount, total_amount FROM invoices WHERE id = ?", inv2);
    assert.equal(inv2BeforePay.discount_amount, 46250);
    assert.equal(inv2BeforePay.total_amount, 175000);
    assert.equal(
      inv2BeforePay.table_amount + inv2BeforePay.service_amount - inv2BeforePay.discount_amount + inv2BeforePay.surcharge_amount,
      inv2BeforePay.total_amount,
    );

    // Multi-method settlement: 50,000 CASH + 65,000 CARD + 60,000 SePay IPN
    await act("invoice.pay", { invoiceId: inv2, method: "CASH", amount: 50000, idempotencyKey: "bk04-inv2-cash", recordingMode: "COUNTER_CASH" });
    await act("invoice.pay", { invoiceId: inv2, method: "CARD", amount: 65000, reference: "POS-BK04-001", idempotencyKey: "bk04-inv2-card", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true });
    const sepayCheckout = await checkoutRoute.POST(
      createJsonRequest("http://localhost:3000/api/payments/sepay/checkout", "POST", { invoiceId: inv2, amount: 60000, idempotencyKey: "bk04-inv2-sepay" }, cashierCookie),
    );
    assert.equal(sepayCheckout.status, 200);
    const pr2 = (await sepayCheckout.json()).data.paymentRequest;
    const ipnRes = await ipnRoute.POST(
      new Request("https://staging.example.com/api/payments/sepay/ipn", {
        method: "POST",
        headers: { "content-type": "application/json", "x-secret-key": TEST_IPN_SECRET },
        body: JSON.stringify({
          timestamp: 1765818000,
          notification_type: "ORDER_PAID",
          order: { order_id: "NP-BK04-2", order_status: "CAPTURED", order_currency: "VND", order_amount: "60000.00", order_invoice_number: pr2.orderCode },
          transaction: { id: "tx-bk04-sepay-001", payment_method: "BANK_TRANSFER", transaction_status: "APPROVED", transaction_amount: "60000" },
        }),
      }),
    );
    assert.equal(ipnRes.status, 200);
    assert.equal((await ipnRes.json()).invoiceStatus, "PAID");
    await db.prepare("UPDATE invoices SET paid_at = '2026-12-15T17:00:00.000Z' WHERE id = ?").bind(inv2).run();

    // 3. INV_ZERO_VND: Discount cap regression (BUG-FIN-01) + 100% discount -> 0 VND invoice settlement
    const { invoiceId: inv3 } = await act("invoice.create", { sessionId: s3 });
    const overDisc = await actRaw("invoice.adjust", { invoiceId: inv3, type: "DISCOUNT", amount: 51000, description: "Giảm vượt tổng" });
    assert.equal(overDisc.status, 400, "Discount exceeding remaining unpaid total must be rejected even when alreadyPaid=0");
    await act("invoice.adjust", { invoiceId: inv3, type: "DISCOUNT", amount: 50000, description: "Miễn phí 100%" });
    const overDiscAtZero = await actRaw("invoice.adjust", { invoiceId: inv3, type: "DISCOUNT", amount: 1000, description: "Giảm thêm khi đã 0đ" });
    assert.equal(overDiscAtZero.status, 400);
    const zeroPay = await act("invoice.pay", { invoiceId: inv3, method: "CASH", amount: 0, idempotencyKey: "bk04-inv3-zero" });
    assert.equal(zeroPay.status, "PAID");
    assert.equal(zeroPay.paymentId, null);
    assert.equal(zeroPay.totalAmount, 0);
    await db.prepare("UPDATE invoices SET paid_at = '2026-12-16T03:00:00.000Z' WHERE id = ?").bind(inv3).run();

    // 4. INV_PARTIAL_ISSUED: 60,000 CASH + 40,000 EWALLET -> stays ISSUED (remaining 60,000)
    const { invoiceId: inv4 } = await act("invoice.create", { sessionId: s4 });
    await act("invoice.pay", { invoiceId: inv4, method: "CASH", amount: 60000, idempotencyKey: "bk04-inv4-cash", recordingMode: "COUNTER_CASH" });
    await act("invoice.pay", { invoiceId: inv4, method: "EWALLET", amount: 40000, reference: "MOMO-BK04-002", idempotencyKey: "bk04-inv4-ewallet", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true });

    // 5. INV_CANCELLED: cancelled invoice excluded from KPI & cannot be paid
    const { invoiceId: inv5 } = await act("invoice.create", { sessionId: s5 });
    await act("invoice.cancel", { invoiceId: inv5, reason: "Khách hủy bàn thử" });
    const payCancelled = await actRaw("invoice.pay", { invoiceId: inv5, method: "CASH", amount: 90000, recordingMode: "COUNTER_CASH" });
    assert.equal(payCancelled.status, 400);

    // 7. INV_OUT_OF_RANGE: paid 1 second before ICT report window start
    const { invoiceId: inv7 } = await act("invoice.create", { sessionId: s7 });
    await act("invoice.pay", { invoiceId: inv7, method: "BANK_TRANSFER", amount: 70000, reference: "FT-OOR-20261214", idempotencyKey: "bk04-inv7-oor", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true });
    await db.prepare("UPDATE invoices SET paid_at = '2026-12-14T16:59:59.000Z' WHERE id = ?").bind(inv7).run();

    // Close cashier shift and verify cash drawer reconciliation
    const closedShift = await act("shift.close", { actualCash: ORACLE.shift.actualClosingCash, notes: "Chốt ca BK-RC-04" });
    assert.equal(closedShift.expectedCash, ORACLE.shift.expectedClosingCash);
    assert.equal(closedShift.difference, ORACLE.shift.expectedDifference);

    // 6. After cashier shift closes, CASHIER cannot confirm a new external payment; MANAGER can reconcile without changing the drawer.
    const { invoiceId: inv6 } = await act("invoice.create", { sessionId: s6 });
    const cashAfterClose = await actRaw("invoice.pay", { invoiceId: inv6, method: "CASH", amount: 80000, idempotencyKey: "bk04-inv6-cash-blocked", recordingMode: "COUNTER_CASH" });
    assert.equal(cashAfterClose.status, 400);

    const externalAfterClose = await actRaw("invoice.pay", { invoiceId: inv6, method: "BANK_TRANSFER", amount: 80000, reference: "FT-AFTER-SHIFT-01", idempotencyKey: "bk04-inv6-bank", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true });
    assert.equal(externalAfterClose.status, 400);
    await act("invoice.pay", { invoiceId: inv6, method: "BANK_TRANSFER", amount: 80000, reference: "FT-AFTER-SHIFT-01", idempotencyKey: "bk04-inv6-bank", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true }, managerCookie);
    await db.prepare("UPDATE invoices SET paid_at = '2026-12-16T10:00:00.000Z' WHERE id = ?").bind(inv6).run();

    // Replay earlier CASH payment after shift closed -> 200 deduplicated: true, zero shift mutation
    const cashReplayAfterClose = await act("invoice.pay", {
      invoiceId: inv1,
      method: "CASH",
      amount: 140000,
      idempotencyKey: "bk04-inv1-cash",
      recordingMode: "COUNTER_CASH",
    });
    assert.equal(cashReplayAfterClose.deduplicated, true);

    // Verify ledger sums directly in DB (independent of API)
    const paymentTotals = await server.queryOne(`
      SELECT
        COALESCE(SUM(amount), 0) AS all_payments,
        COALESCE(SUM(CASE WHEN method = 'CASH' THEN amount ELSE 0 END), 0) AS cash_payments,
        COALESCE(SUM(CASE WHEN method <> 'CASH' THEN amount ELSE 0 END), 0) AS non_cash_payments
      FROM payments
    `);
    assert.equal(paymentTotals.all_payments, ORACLE.expectedTotals.allLedgerPayments);
    assert.equal(paymentTotals.cash_payments, ORACLE.shift.expectedCashPayments);

    const shiftDrawer = await server.queryOne(`
      SELECT
        COALESCE(SUM(CASE WHEN type = 'PAYMENT' THEN amount ELSE 0 END), 0) AS drawer_payments,
        COALESCE(SUM(CASE WHEN type IN ('OPENING','PAYMENT','CASH_IN') THEN amount WHEN type = 'CASH_OUT' THEN -amount ELSE 0 END), 0) AS expected_cash
      FROM shift_cash_movements
    `);
    assert.equal(shiftDrawer.drawer_payments, ORACLE.shift.expectedCashPayments);
    assert.equal(shiftDrawer.expected_cash, ORACLE.shift.expectedClosingCash);

    // Loyalty awarded strictly once (17 points)
    const loyaltyRow = await server.queryOne("SELECT points FROM memberships WHERE customer_id = ?", vipCustomer.id);
    const loyaltyEvents = await server.queryOne("SELECT COUNT(*) n FROM loyalty_transactions");
    assert.equal(loyaltyRow.points, ORACLE.expectedTotals.vipLoyaltyPointsTotal);
    assert.equal(loyaltyEvents.n, 1);

    // Every invoice obeys exact accounting equation: table + service - discount + surcharge = total
    const allInvoices = await server.queryAll("SELECT id, table_amount, service_amount, discount_amount, surcharge_amount, total_amount FROM invoices");
    for (const row of allInvoices) {
      assert.equal(
        row.table_amount + row.service_amount - row.discount_amount + row.surcharge_amount,
        row.total_amount,
        `Accounting equation violated on invoice ${row.id}`,
      );
    }

    // Verify ICT and UTC KPI reports against pre-locked independent oracle
    for (const tz of ["Asia/Ho_Chi_Minh", "UTC"]) {
      const res = await appRoute.GET(
        createJsonRequest(
          `http://localhost:3000/api/app?reportFrom=${ORACLE.reportWindow.from}&reportTo=${ORACLE.reportWindow.to}&reportTz=${encodeURIComponent(tz)}`,
          "GET",
          null,
          managerCookie,
        ),
      );
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(body.report.revenue, ORACLE.expectedReports[tz], `KPI mismatch for timezone ${tz}`);

      const sumRevenue = body.report.revenue.reduce((sum, r) => sum + r.revenue, 0);
      assert.equal(sumRevenue, ORACLE.expectedTotals.windowPaidRevenue);

      // Verify CSV rows match oracle independently
      const csv = withUtf8Bom(buildReportCsv(body.report, { from: ORACLE.reportWindow.from, to: ORACLE.reportWindow.to, timezone: tz }));
      for (const expectedRow of ORACLE.expectedReports[tz]) {
        const expectedLine = `${expectedRow.day},${expectedRow.invoice_count},${expectedRow.revenue},${expectedRow.table_revenue},${expectedRow.service_revenue},${expectedRow.discount_amount},${expectedRow.surcharge_amount}`;
        assert.ok(csv.includes(expectedLine), `CSV (${tz}) missing expected line: ${expectedLine}`);
      }
    }
  });

  test("concurrent 2-client retries and competing discounts never duplicate payments, shift cash movements, or loyalty points", async () => {
    const { actionRoute, managerCookie, cashierCookie, server } = fixture;
    const db = server.getRawDb();

    await db.prepare("INSERT INTO areas (id, code, name) VALUES ('a_c4', 'KV_C4', 'Khu C4')").run();
    await db.prepare("INSERT INTO table_types (id, code, name, base_hourly_rate) VALUES ('tt_c4', 'POOL_C4', 'Pool C4', 100000)").run();
    await db.prepare("INSERT INTO billiard_tables (id, code, name, area_id, table_type_id, status) VALUES ('t_c4', 'C4-1', 'Bàn C4-1', 'a_c4', 'tt_c4', 'AVAILABLE')").run();

    await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "customer.save", payload: { fullName: "VIP Race", phone: "0904440099" } }, cashierCookie));
    const cust = await server.queryOne("SELECT id FROM customers WHERE phone = '0904440099'");
    await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "tier.save", payload: { code: "STD4", name: "Standard", minPoints: 0, discountPercent: 0 } }, managerCookie));
    const tier = await server.queryOne("SELECT id FROM membership_tiers WHERE code = 'STD4'");
    await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "membership.save", payload: { customerId: cust.id, tierId: tier.id } }, managerCookie));

    await db.prepare("INSERT INTO play_sessions (id, code, table_id, customer_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_c4', 'PS-C4', 't_c4', ?, 'usr_cashier', 'CLOSED', '2026-12-16T01:00:00.000Z', '2026-12-16T02:00:00.000Z', 100000)").bind(cust.id).run();
    await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "shift.open", payload: { openingCash: 200000 } }, cashierCookie));
    const invRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "invoice.create", payload: { sessionId: "ses_c4" } }, cashierCookie));
    const invoiceId = (await invRes.json()).data.invoiceId;

    // Competing 60k discounts on 100k invoice -> at most ONE succeeds (remaining stays >= 0, never negative)
    const discReplies = await Promise.all([
      actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "invoice.adjust", payload: { invoiceId, type: "DISCOUNT", amount: 60000, description: "Client A" } }, cashierCookie)),
      actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "invoice.adjust", payload: { invoiceId, type: "DISCOUNT", amount: 60000, description: "Client B" } }, managerCookie)),
    ]);
    const discOkCount = discReplies.filter((r) => r.status === 200).length;
    assert.equal(discOkCount, 1, "Only one 60k discount can succeed on a 100k invoice");
    const invAfterDisc = await server.queryOne("SELECT discount_amount, total_amount FROM invoices WHERE id = ?", invoiceId);
    assert.equal(invAfterDisc.discount_amount, 60000);
    assert.equal(invAfterDisc.total_amount, 40000);

    // 2 clients racing CASH payment (same key retry + different key) on remaining 40,000
    const payReplies = await Promise.all([
      actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "invoice.pay", payload: { invoiceId, method: "CASH", amount: 40000, idempotencyKey: "race-c4-k1", recordingMode: "COUNTER_CASH" } }, cashierCookie)),
      actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "invoice.pay", payload: { invoiceId, method: "CASH", amount: 40000, idempotencyKey: "race-c4-k1", recordingMode: "COUNTER_CASH" } }, cashierCookie)),
      actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "invoice.pay", payload: { invoiceId, method: "CASH", amount: 40000, idempotencyKey: "race-c4-k2", recordingMode: "COUNTER_CASH" } }, cashierCookie)),
    ]);
    const statuses = payReplies.map((r) => r.status).sort((a, b) => a - b);
    assert.equal(statuses[0], 200);
    assert.equal(statuses[1], 200);
    assert.ok(statuses[2] === 400 || statuses[2] === 409, `Expected competing client to receive 400 or 409, got ${statuses[2]}`);

    // Exactly 1 payment, 1 cash movement, 1 loyalty award (+4 points)
    assert.equal((await server.queryOne("SELECT COUNT(*) n FROM payments WHERE invoice_id = ?", invoiceId)).n, 1);
    assert.equal((await server.queryOne("SELECT COUNT(*) n FROM shift_cash_movements WHERE type = 'PAYMENT'")).n, 1);
    assert.equal((await server.queryOne("SELECT COUNT(*) n FROM loyalty_transactions WHERE reference_id = ?", invoiceId)).n, 1);
    assert.equal((await server.queryOne("SELECT points FROM memberships WHERE customer_id = ?", cust.id)).points, 4);
  });

  test("P1 fault-injection: audit_logs insert failure atomically rolls back invoice.pay (regular & 0 VND), and retry with same idempotencyKey commits exactly once without replay audits", async () => {
    const { actionRoute, managerCookie, cashierCookie, server } = fixture;
    const db = server.getRawDb();

    await db.prepare("INSERT INTO areas (id, code, name) VALUES ('a_fi', 'KV_FI', 'Khu FI')").run();
    await db.prepare("INSERT INTO table_types (id, code, name, base_hourly_rate) VALUES ('tt_fi', 'POOL_FI', 'Pool FI', 100000)").run();
    await db.prepare("INSERT INTO billiard_tables (id, code, name, area_id, table_type_id, status) VALUES ('t_fi_1', 'FI-1', 'Bàn FI-1', 'a_fi', 'tt_fi', 'AVAILABLE')").run();
    await db.prepare("INSERT INTO billiard_tables (id, code, name, area_id, table_type_id, status) VALUES ('t_fi_2', 'FI-2', 'Bàn FI-2', 'a_fi', 'tt_fi', 'AVAILABLE')").run();

    await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "customer.save", payload: { fullName: "VIP Fault", phone: "0904440088" } }, cashierCookie));
    const cust = await server.queryOne("SELECT id FROM customers WHERE phone = '0904440088'");
    await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "tier.save", payload: { code: "STD_FI", name: "Standard", minPoints: 0, discountPercent: 0 } }, managerCookie));
    const tier = await server.queryOne("SELECT id FROM membership_tiers WHERE code = 'STD_FI'");
    await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "membership.save", payload: { customerId: cust.id, tierId: tier.id } }, managerCookie));

    await db.prepare("INSERT INTO play_sessions (id, code, table_id, customer_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_fi_1', 'PS-FI-1', 't_fi_1', ?, 'usr_cashier', 'CLOSED', '2026-12-16T01:00:00.000Z', '2026-12-16T02:00:00.000Z', 100000)").bind(cust.id).run();
    await db.prepare("INSERT INTO play_sessions (id, code, table_id, customer_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_fi_2', 'PS-FI-2', 't_fi_2', NULL, 'usr_cashier', 'CLOSED', '2026-12-16T01:00:00.000Z', '2026-12-16T02:00:00.000Z', 50000)").run();

    await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "shift.open", payload: { openingCash: 300000 } }, cashierCookie));
    const inv1 = (await (await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "invoice.create", payload: { sessionId: "ses_fi_1" } }, cashierCookie))).json()).data.invoiceId;
    const invZero = (await (await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "invoice.create", payload: { sessionId: "ses_fi_2" } }, cashierCookie))).json()).data.invoiceId;
    await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "invoice.adjust", payload: { invoiceId: invZero, type: "DISCOUNT", amount: 50000, description: "Miễn phí 100%" } }, cashierCookie));

    // Inject fault on audit_logs INSERT for INVOICE_PAID
    await db.prepare(`CREATE TRIGGER fail_invoice_paid_audit BEFORE INSERT ON audit_logs
      WHEN NEW.action = 'INVOICE_PAID'
      BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END;`).run();

    try {
      // 1. Regular CASH payment must fail and roll back ALL tables atomically
      const failedPay = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
        action: "invoice.pay",
        payload: { invoiceId: inv1, method: "CASH", amount: 100000, idempotencyKey: "fi-cash-k1", recordingMode: "COUNTER_CASH" },
      }, cashierCookie));
      assert.ok(failedPay.status >= 400, `Expected failure status, got ${failedPay.status}`);
      assert.equal((await server.queryOne("SELECT status FROM invoices WHERE id = ?", inv1)).status, "ISSUED");
      assert.equal((await server.queryOne("SELECT COUNT(*) n FROM payments WHERE invoice_id = ?", inv1)).n, 0);
      assert.equal((await server.queryOne("SELECT COUNT(*) n FROM shift_cash_movements WHERE type = 'PAYMENT'")).n, 0);
      assert.equal((await server.queryOne("SELECT COUNT(*) n FROM loyalty_transactions WHERE reference_id = ?", inv1)).n, 0);
      assert.equal((await server.queryOne("SELECT points FROM memberships WHERE customer_id = ?", cust.id)).points, 0);
      assert.equal((await server.queryOne("SELECT COUNT(*) n FROM audit_logs WHERE action = 'INVOICE_PAID'")).n, 0);

      // 2. 0 VND settlement must ALSO fail and roll back invoices.status atomically
      const failedZero = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
        action: "invoice.pay",
        payload: { invoiceId: invZero, method: "CASH", amount: 0, idempotencyKey: "fi-zero-k1" },
      }, cashierCookie));
      assert.ok(failedZero.status >= 400, `Expected failure status on 0 VND, got ${failedZero.status}`);
      assert.equal((await server.queryOne("SELECT status FROM invoices WHERE id = ?", invZero)).status, "ISSUED");
      assert.equal((await server.queryOne("SELECT COUNT(*) n FROM audit_logs WHERE action = 'INVOICE_PAID'")).n, 0);
    } finally {
      await db.prepare("DROP TRIGGER fail_invoice_paid_audit").run();
    }

    // 3. Retry regular CASH payment with EXACT same idempotencyKey -> settles cleanly once with 1 audit
    const retryPay = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv1, method: "CASH", amount: 100000, idempotencyKey: "fi-cash-k1", recordingMode: "COUNTER_CASH" },
    }, cashierCookie));
    assert.equal(retryPay.status, 200);
    const retryPayJson = await retryPay.json();
    assert.equal(retryPayJson.data.status, "PAID");
    assert.equal(retryPayJson.data.deduplicated, false);

    // 4. Subsequent replay with same idempotencyKey -> deduplicated: true, ZERO extra audits
    const replayPay = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv1, method: "CASH", amount: 100000, idempotencyKey: "fi-cash-k1", recordingMode: "COUNTER_CASH" },
    }, cashierCookie));
    assert.equal(replayPay.status, 200);
    const replayPayJson = await replayPay.json();
    assert.equal(replayPayJson.data.deduplicated, true);
    assert.equal(replayPayJson.data.paymentId, retryPayJson.data.paymentId);

    assert.equal((await server.queryOne("SELECT COUNT(*) n FROM payments WHERE invoice_id = ?", inv1)).n, 1);
    assert.equal((await server.queryOne("SELECT COUNT(*) n FROM shift_cash_movements WHERE type = 'PAYMENT'")).n, 1);
    assert.equal((await server.queryOne("SELECT COUNT(*) n FROM loyalty_transactions WHERE reference_id = ?", inv1)).n, 1);
    assert.equal((await server.queryOne("SELECT points FROM memberships WHERE customer_id = ?", cust.id)).points, 10);
    assert.equal((await server.queryOne("SELECT COUNT(*) n FROM audit_logs WHERE action = 'INVOICE_PAID' AND entity_id = ?", inv1)).n, 1);

    // 5. Retry 0 VND settlement -> settles cleanly once with 1 audit
    const retryZero = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: invZero, method: "CASH", amount: 0, idempotencyKey: "fi-zero-k1" },
    }, cashierCookie));
    assert.equal(retryZero.status, 200);
    assert.equal((await server.queryOne("SELECT status FROM invoices WHERE id = ?", invZero)).status, "PAID");
    assert.equal((await server.queryOne("SELECT COUNT(*) n FROM audit_logs WHERE action = 'INVOICE_PAID' AND entity_id = ?", invZero)).n, 1);
  });
});
