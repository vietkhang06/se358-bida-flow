import test, { describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestEnvironment, createJsonRequest } from "./helpers/test-fixture.mjs";
import { buildReportCsv, withUtf8Bom } from "../lib/report-csv.ts";

/**
 * BF-READY-07: Pre-locked expected metrics before running dataset mutations.
 *
 * Scenarios:
 * - Walk-in customer (Invoice 1):
 *   Table 100,000 + 2x Sting (20,000) = 140,000 VND; 0 discount/surcharge; Paid 140,000 CASH
 *   Paid timestamp: 2026-12-07T16:50:00.000Z => 2026-12-07 23:50:00 ICT (and 2026-12-07 UTC)
 *
 * - VIP Gold Member 10% + Voucher + Surcharge (Invoice 2):
 *   Table 200,000 + 5x Sting (100,000) = Gross 300,000 VND
 *   Member 10% benefit = 30,000 (MEMBER_BENEFIT)
 *   Voucher BIDA20K = 20,000 (DISCOUNT)
 *   Total discount = 50,000; Surcharge = 10,000 (SURCHARGE)
 *   Net total = 300,000 - 50,000 + 10,000 = 260,000 VND
 *   Multi-method settlement: 100,000 CASH + 100,000 BANK_TRANSFER (FT263420001) + 60,000 EWALLET (MOMO263420002)
 *   Loyalty points awarded once: floor(260,000 / 10,000) = 26 points
 *   Paid timestamp: 2026-12-07T17:05:00.000Z => 2026-12-08 00:05:00 ICT (but 2026-12-07 UTC!)
 *
 * - Partially Paid ISSUED Invoice (Invoice 3):
 *   Table 160,000 VND; Paid 60,000 CASH + 40,000 CARD (POS263420003) => Paid 100,000, Remaining 60,000
 *   Must be EXCLUDED from KPI revenue, INCLUDED in payment ledger (100,000), and ONLY 60,000 CASH in shift drawer!
 *
 * - Cashier Shift Reconciliation:
 *   Opening cash: 500,000
 *   Cash payments: 140,000 (Inv 1) + 100,000 (Inv 2) + 60,000 (Inv 3) = 300,000
 *   Expected shift drawer cash: 500,000 + 300,000 = 800,000 (non-cash 200,000 excluded from drawer)
 */
const EXPECTED_SPEC = {
  inv1: { table: 100_000, service: 40_000, discount: 0, surcharge: 0, total: 140_000, paid: 140_000, status: "PAID" },
  inv2: { table: 200_000, service: 100_000, discount: 50_000, surcharge: 10_000, total: 260_000, paid: 260_000, status: "PAID", loyaltyPoints: 26 },
  inv3: { table: 160_000, service: 0, discount: 0, surcharge: 0, total: 160_000, paid: 100_000, remaining: 60_000, status: "ISSUED" },
  shift: { openingCash: 500_000, cashPayments: 300_000, expectedCash: 800_000, actualCash: 800_000, difference: 0 },
  ictReport: {
    "2026-12-07": { invoice_count: 1, revenue: 140_000, table_revenue: 100_000, service_revenue: 40_000, discount_amount: 0, surcharge_amount: 0 },
    "2026-12-08": { invoice_count: 1, revenue: 260_000, table_revenue: 200_000, service_revenue: 100_000, discount_amount: 50_000, surcharge_amount: 10_000 },
  },
  utcReport: {
    "2026-12-07": { invoice_count: 2, revenue: 400_000, table_revenue: 300_000, service_revenue: 140_000, discount_amount: 50_000, surcharge_amount: 10_000 },
  },
};

describe("BF-READY-07: Revenue, membership, voucher, partial payment, shift, receipt & RBAC reconciliation", () => {
  let fixture;

  beforeEach(async () => {
    fixture = await setupTestEnvironment();
  });

  afterEach(() => {
    fixture.db._raw.close();
  });

  test("reconciles pre-locked KPIs, timezone boundaries, shift drawer, receipts, CSV, and role isolation", async () => {
    const { actionRoute, appRoute, adminCookie, managerCookie, cashierCookie, serviceCookie, warehouseCookie, server } = fixture;
    const db = server.getRawDb();

    const act = async (action, payload, cookie = cashierCookie) => {
      const res = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action, payload }, cookie));
      const json = await res.json();
      assert.equal(res.status, 200, `${action} failed (${res.status}): ${JSON.stringify(json)}`);
      return json.data;
    };

    // 1. Seed tables, catalog, VIP customer, membership
    await db.prepare("INSERT INTO areas (id, code, name) VALUES ('a_r7', 'KV_R7', 'Khu R7')").run();
    await db.prepare("INSERT INTO table_types (id, code, name, base_hourly_rate) VALUES ('tt_r7', 'VIP_POOL', 'Pool VIP', 100000)").run();
    await db.prepare("INSERT INTO billiard_tables (id, code, name, area_id, table_type_id, status) VALUES ('t_r7_1', 'R7-1', 'Bàn R7-1', 'a_r7', 'tt_r7', 'AVAILABLE')").run();
    await db.prepare("INSERT INTO billiard_tables (id, code, name, area_id, table_type_id, status) VALUES ('t_r7_2', 'R7-2', 'Bàn R7-2', 'a_r7', 'tt_r7', 'AVAILABLE')").run();
    await db.prepare("INSERT INTO billiard_tables (id, code, name, area_id, table_type_id, status) VALUES ('t_r7_3', 'R7-3', 'Bàn R7-3', 'a_r7', 'tt_r7', 'AVAILABLE')").run();
    await db.prepare("INSERT INTO product_categories (id, code, name) VALUES ('cat_r7', 'DRK', 'Đồ uống')").run();
    await db.prepare("INSERT INTO products (id, code, name, category_id, kind, unit, sale_price, stock_quantity, track_stock) VALUES ('p_sting_r7', 'STING7', 'Sting Dâu R7', 'cat_r7', 'PRODUCT', 'Lon', 20000, 50, 1)").run();

    await act("customer.save", { fullName: "Khách Hội Viên R7", phone: "0907770001" }, cashierCookie);
    const vipCustomer = await server.queryOne("SELECT id FROM customers WHERE phone='0907770001'");
    await act("tier.save", { code: "GOLD10", name: "Vàng 10%", minPoints: 0, discountPercent: 10 }, managerCookie);
    const goldTier = await server.queryOne("SELECT id FROM membership_tiers WHERE code='GOLD10'");
    await act("membership.save", { customerId: vipCustomer.id, tierId: goldTier.id }, managerCookie);

    // 2. Seed closed sessions with deterministic timestamps across ICT midnight
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, customer_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_r7_1', 'PS-R7-1', 't_r7_1', NULL, 'usr_cashier', 'CLOSED', '2026-12-07T15:50:00.000Z', '2026-12-07T16:50:00.000Z', 100000)",
    ).run();
    await db.prepare("INSERT INTO orders (id, code, session_id, status, created_by) VALUES ('ord_r7_1', 'OD-R7-1', 'ses_r7_1', 'COMPLETED', 'usr_service')").run();
    await db.prepare("INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, status) VALUES ('oi_r7_1', 'ord_r7_1', 'p_sting_r7', 'Sting Dâu R7', 2, 20000, 'SERVED')").run();

    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, customer_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_r7_2', 'PS-R7-2', 't_r7_2', ?, 'usr_cashier', 'CLOSED', '2026-12-07T15:05:00.000Z', '2026-12-07T17:05:00.000Z', 200000)",
    ).bind(vipCustomer.id).run();
    await db.prepare("INSERT INTO orders (id, code, session_id, status, created_by) VALUES ('ord_r7_2', 'OD-R7-2', 'ses_r7_2', 'COMPLETED', 'usr_service')").run();
    await db.prepare("INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, status) VALUES ('oi_r7_2', 'ord_r7_2', 'p_sting_r7', 'Sting Dâu R7', 5, 20000, 'SERVED')").run();

    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, customer_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_r7_3', 'PS-R7-3', 't_r7_3', NULL, 'usr_cashier', 'CLOSED', '2026-12-08T01:00:00.000Z', '2026-12-08T02:30:00.000Z', 160000)",
    ).run();

    // 3. Cashier opens shift and processes all 3 invoices
    await act("shift.open", { openingCash: EXPECTED_SPEC.shift.openingCash, notes: "Ca kiểm thử READY-07" }, cashierCookie);

    const { invoiceId: inv1Id } = await act("invoice.create", { sessionId: "ses_r7_1" }, cashierCookie);
    await act("invoice.pay", {
      invoiceId: inv1Id,
      method: "CASH",
      amount: 140_000,
      idempotencyKey: "r7-inv1-cash",
      recordingMode: "COUNTER_CASH",
    }, cashierCookie);
    await db.prepare("UPDATE invoices SET paid_at = '2026-12-07T16:50:00.000Z' WHERE id = ?").bind(inv1Id).run();

    const { invoiceId: inv2Id } = await act("invoice.create", { sessionId: "ses_r7_2" }, cashierCookie);
    await act("invoice.adjust", { invoiceId: inv2Id, type: "DISCOUNT", amount: 20_000, description: "Voucher BIDA20K" }, cashierCookie);
    await act("invoice.adjust", { invoiceId: inv2Id, type: "SURCHARGE", amount: 10_000, description: "Phụ thu phòng VIP" }, cashierCookie);
    await act("invoice.pay", {
      invoiceId: inv2Id,
      method: "CASH",
      amount: 100_000,
      idempotencyKey: "r7-inv2-cash",
      recordingMode: "COUNTER_CASH",
    }, cashierCookie);
    await act("invoice.pay", {
      invoiceId: inv2Id,
      method: "BANK_TRANSFER",
      amount: 100_000,
      reference: "FT263420001",
      idempotencyKey: "r7-inv2-bank",
      recordingMode: "MANUAL_EXTERNAL",
      externalConfirmed: true,
    }, cashierCookie);
    await act("invoice.pay", {
      invoiceId: inv2Id,
      method: "EWALLET",
      amount: 60_000,
      reference: "MOMO263420002",
      idempotencyKey: "r7-inv2-ewallet",
      recordingMode: "MANUAL_EXTERNAL",
      externalConfirmed: true,
    }, cashierCookie);
    await db.prepare("UPDATE invoices SET paid_at = '2026-12-07T17:05:00.000Z' WHERE id = ?").bind(inv2Id).run();

    const { invoiceId: inv3Id } = await act("invoice.create", { sessionId: "ses_r7_3" }, cashierCookie);
    await act("invoice.pay", {
      invoiceId: inv3Id,
      method: "CASH",
      amount: 60_000,
      idempotencyKey: "r7-inv3-cash",
      recordingMode: "COUNTER_CASH",
    }, cashierCookie);
    await act("invoice.pay", {
      invoiceId: inv3Id,
      method: "CARD",
      amount: 40_000,
      reference: "POS263420003",
      idempotencyKey: "r7-inv3-card",
      recordingMode: "MANUAL_EXTERNAL",
      externalConfirmed: true,
    }, cashierCookie);

    const closedShift = await act("shift.close", { actualCash: EXPECTED_SPEC.shift.actualCash }, cashierCookie);
    assert.equal(closedShift.expectedCash, EXPECTED_SPEC.shift.expectedCash);
    assert.equal(closedShift.difference, EXPECTED_SPEC.shift.difference);

    // 4. Verify loyalty points awarded once
    const mem = await server.queryOne("SELECT points FROM memberships WHERE customer_id = ?", vipCustomer.id);
    assert.equal(mem.points, EXPECTED_SPEC.inv2.loyaltyPoints);

    // 5. Verify Manager report under ICT vs UTC
    const ictRes = await appRoute.GET(createJsonRequest(
      "http://localhost:3000/api/app?reportFrom=2026-12-07&reportTo=2026-12-08&reportTz=Asia/Ho_Chi_Minh",
      "GET",
      null,
      managerCookie,
    ));
    assert.equal(ictRes.status, 200);
    const ictBody = await ictRes.json();
    assert.deepEqual(ictBody.report.revenue, [
      { day: "2026-12-07", ...EXPECTED_SPEC.ictReport["2026-12-07"] },
      { day: "2026-12-08", ...EXPECTED_SPEC.ictReport["2026-12-08"] },
    ]);

    const utcRes = await appRoute.GET(createJsonRequest(
      "http://localhost:3000/api/app?reportFrom=2026-12-07&reportTo=2026-12-08&reportTz=UTC",
      "GET",
      null,
      managerCookie,
    ));
    assert.equal(utcRes.status, 200);
    const utcBody = await utcRes.json();
    assert.deepEqual(utcBody.report.revenue, [
      { day: "2026-12-07", ...EXPECTED_SPEC.utcReport["2026-12-07"] },
    ]);

    // 6. Verify CSV export aligns with ICT snapshot
    const csv = withUtf8Bom(buildReportCsv(ictBody.report, { from: "2026-12-07", to: "2026-12-08", timezone: "Asia/Ho_Chi_Minh" }));
    assert.match(csv, /2026-12-07,1,140000,100000,40000,0,0/);
    assert.match(csv, /2026-12-08,1,260000,200000,100000,50000,10000/);

    // 7. Reconcile invoice / adjustment / payment / shift records across ADMIN, MANAGER, CASHIER, SERVICE, WAREHOUSE
    const roleSnapshots = {};
    for (const [role, cookie] of [
      ["ADMIN", adminCookie],
      ["MANAGER", managerCookie],
      ["CASHIER", cashierCookie],
      ["SERVICE", serviceCookie],
      ["WAREHOUSE", warehouseCookie],
    ]) {
      const r = await appRoute.GET(createJsonRequest("http://localhost:3000/api/app", "GET", null, cookie));
      assert.equal(r.status, 200);
      roleSnapshots[role] = await r.json();
    }

    // ADMIN and MANAGER see reports; CASHIER/SERVICE/WAREHOUSE do not
    assert.ok(roleSnapshots.ADMIN.report);
    assert.ok(roleSnapshots.MANAGER.report);
    assert.equal(roleSnapshots.CASHIER.report, null);
    assert.equal(roleSnapshots.SERVICE.report, null);
    assert.equal(roleSnapshots.WAREHOUSE.report, null);

    // WAREHOUSE sees no invoices/payments/shifts
    assert.deepEqual(roleSnapshots.WAREHOUSE.invoices, []);
    assert.deepEqual(roleSnapshots.WAREHOUSE.payments, []);
    assert.deepEqual(roleSnapshots.WAREHOUSE.shifts, []);

    // ADMIN, MANAGER, CASHIER, SERVICE all see consistent invoice/receipt data
    for (const role of ["ADMIN", "MANAGER", "CASHIER", "SERVICE"]) {
      const snap = roleSnapshots[role];
      const i1 = snap.invoices.find((i) => i.id === inv1Id);
      const i2 = snap.invoices.find((i) => i.id === inv2Id);
      const i3 = snap.invoices.find((i) => i.id === inv3Id);

      assert.equal(i1.total_amount, EXPECTED_SPEC.inv1.total);
      assert.equal(i1.paid_amount, EXPECTED_SPEC.inv1.paid);
      assert.equal(i1.status, EXPECTED_SPEC.inv1.status);

      assert.equal(i2.discount_amount, EXPECTED_SPEC.inv2.discount);
      assert.equal(i2.surcharge_amount, EXPECTED_SPEC.inv2.surcharge);
      assert.equal(i2.total_amount, EXPECTED_SPEC.inv2.total);
      assert.equal(i2.paid_amount, EXPECTED_SPEC.inv2.paid);
      assert.equal(i2.status, EXPECTED_SPEC.inv2.status);

      assert.equal(i3.total_amount, EXPECTED_SPEC.inv3.total);
      assert.equal(i3.paid_amount, EXPECTED_SPEC.inv3.paid);
      assert.equal(i3.status, EXPECTED_SPEC.inv3.status);

      const inv2Adj = snap.invoiceAdjustments.filter((a) => a.invoice_id === inv2Id);
      assert.equal(inv2Adj.length, 3);
      assert.ok(inv2Adj.some((a) => a.type === "MEMBER_BENEFIT" && a.amount === 30_000));
      assert.ok(inv2Adj.some((a) => a.type === "DISCOUNT" && a.description === "Voucher BIDA20K" && a.amount === 20_000));
      assert.ok(inv2Adj.some((a) => a.type === "SURCHARGE" && a.amount === 10_000));

      const inv2Pays = snap.payments.filter((p) => p.invoice_id === inv2Id);
      assert.equal(inv2Pays.length, 3);
      assert.ok(inv2Pays.some((p) => p.method === "BANK_TRANSFER" && p.reference === "FT263420001"));
      assert.ok(inv2Pays.some((p) => p.method === "EWALLET" && p.reference === "MOMO263420002"));
    }

    // Shifts visible to ADMIN/MANAGER/CASHIER match expected_cash=800,000; SERVICE has empty shifts
    assert.equal(roleSnapshots.SERVICE.shifts.length, 0);
    for (const role of ["ADMIN", "MANAGER", "CASHIER"]) {
      const sh = roleSnapshots[role].shifts[0];
      assert.equal(sh.opening_cash, EXPECTED_SPEC.shift.openingCash);
      assert.equal(sh.expected_cash, EXPECTED_SPEC.shift.expectedCash);
      assert.equal(sh.actual_cash, EXPECTED_SPEC.shift.actualCash);
      assert.equal(sh.difference, EXPECTED_SPEC.shift.difference);
      assert.equal(sh.cash_payments_total, EXPECTED_SPEC.shift.cashPayments);
    }
  });
});
