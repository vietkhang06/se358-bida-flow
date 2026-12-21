import test, { describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestEnvironment, createJsonRequest } from "./helpers/test-fixture.mjs";

let fixture;

beforeEach(async () => {
  fixture = await setupTestEnvironment();
});

async function seedBilliardEnvironment(db) {
  await db.prepare("INSERT INTO areas (id, code, name) VALUES ('a_main', 'KV_MAIN', 'Khu Chính')").run();
  await db.prepare("INSERT INTO table_types (id, code, name, base_hourly_rate) VALUES ('tt_libre', 'LIBRE', 'Bàn Libre', 50000)").run();
  await db.prepare("INSERT INTO billiard_tables (id, code, name, area_id, table_type_id, status) VALUES ('tbl_101', 'B101', 'Bàn 101', 'a_main', 'tt_libre', 'AVAILABLE')").run();
  await db.prepare("INSERT INTO product_categories (id, code, name) VALUES ('cat_food', 'MON_AN', 'Món ăn')").run();
  await db.prepare("INSERT INTO products (id, code, name, category_id, kind, unit, sale_price, stock_quantity, track_stock) VALUES ('p_mi', 'MI_XAO', 'Mì xào bò', 'cat_food', 'PRODUCT', 'Dĩa', 35000, 20, 1)").run();
  await db.prepare("INSERT INTO products (id, code, name, category_id, kind, unit, sale_price, stock_quantity, track_stock) VALUES ('p_coca', 'COCA', 'Coca Cola', 'cat_food', 'PRODUCT', 'Lon', 15000, 50, 1)").run();
}

describe("BF-A13-01: Invoice Generation and Line-Item Calculation", () => {
  test("Cannot create invoice for session that is not CLOSED", async () => {
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    // Active session
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at) VALUES ('ses_active', 'PS-ACT', 'tbl_101', 'usr_cashier', 'ACTIVE', ?)"
    ).bind(now).run();

    const res = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_active" },
    }, cashierCookie));
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.match(json.error, /Cần kết thúc phiên chơi trước khi lập hóa đơn/);
  });

  test("Cannot create duplicate invoice for the same session", async () => {
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_dup', 'PS-DUP', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 50000)"
    ).bind(now, now).run();

    // First invoice succeeds
    const firstRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_dup" },
    }, cashierCookie));
    assert.equal(firstRes.status, 200);

    // Duplicate invoice attempt fails
    const dupRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_dup" },
    }, cashierCookie));
    assert.equal(dupRes.status, 400);
    const dupJson = await dupRes.json();
    assert.match(dupJson.error, /Phiên chơi đã có hóa đơn/);
  });

  test("Invoice generation accurately calculates line items (table + orders) and adjustments", async () => {
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    // Closed session with table_amount = 75,000 VND
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_calc', 'PS-CALC', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 75000)"
    ).bind(now, now).run();

    // Order: 2 x Mì xào (70,000 VND), 3 x Coca (45,000 VND), 1 x Cancelled (should be excluded)
    await db.prepare("INSERT INTO orders (id, code, session_id, created_by, status) VALUES ('ord_calc', 'ORD-C', 'ses_calc', 'usr_cashier', 'COMPLETED')").run();
    await db.prepare("INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, status) VALUES ('oi_mi', 'ord_calc', 'p_mi', 'Mì xào bò', 2, 35000, 'SERVED')").run();
    await db.prepare("INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, status) VALUES ('oi_coca', 'ord_calc', 'p_coca', 'Coca Cola', 3, 15000, 'SERVED')").run();
    await db.prepare("INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, status) VALUES ('oi_canc', 'ord_calc', 'p_coca', 'Coca Cola', 1, 15000, 'CANCELLED')").run();

    // Table: 75,000; Service: 70,000 + 45,000 = 115,000; Total = 190,000
    const createRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_calc" },
    }, cashierCookie));
    assert.equal(createRes.status, 200);
    const { data: { invoiceId, total } } = await createRes.json();
    assert.equal(total, 190000);

    const invoice = await server.queryOne("SELECT * FROM invoices WHERE id = ?", invoiceId);
    assert.equal(invoice.table_amount, 75000);
    assert.equal(invoice.service_amount, 115000);
    assert.equal(invoice.discount_amount, 0);
    assert.equal(invoice.surcharge_amount, 0);
    assert.equal(invoice.total_amount, 190000);
    assert.equal(invoice.status, "ISSUED");

    // Line items verification
    const items = await server.queryAll("SELECT * FROM invoice_items WHERE invoice_id = ?", invoiceId);
    assert.equal(items.length, 3); // 1 table line + 2 served product lines (cancelled excluded)

    // Manual adjustment: Add discount 20,000 VND
    const discRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.adjust",
      payload: { invoiceId, type: "DISCOUNT", amount: 20000, description: "Khách quen giảm giá" },
    }, cashierCookie));
    assert.equal(discRes.status, 200);
    const { data: { total: afterDisc } } = await discRes.json();
    assert.equal(afterDisc, 170000);

    // Manual adjustment: Add surcharge 10,000 VND (phụ thu lễ)
    const surRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.adjust",
      payload: { invoiceId, type: "SURCHARGE", amount: 10000, description: "Phụ thu cuối tuần" },
    }, cashierCookie));
    assert.equal(surRes.status, 200);
    const { data: { total: afterSur } } = await surRes.json();
    assert.equal(afterSur, 180000);

    const updatedInvoice = await server.queryOne("SELECT * FROM invoices WHERE id = ?", invoiceId);
    assert.equal(updatedInvoice.discount_amount, 20000);
    assert.equal(updatedInvoice.surcharge_amount, 10000);
    assert.equal(updatedInvoice.total_amount, 180000);
  });
});

describe("BF-A13-02: Payment Capture and Payment Status Transitions", () => {
  test("Cash payment requires open shift; succeeds and logs cash movement when shift is open", async () => {
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_cash', 'PS-CSH', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 100000)"
    ).bind(now, now).run();

    const invRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_cash" },
    }, cashierCookie));
    const { data: { invoiceId } } = await invRes.json();

    // Attempt cash payment before opening shift -> 400
    const noShiftRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "CASH", amount: 100000 },
    }, cashierCookie));
    assert.equal(noShiftRes.status, 400);
    assert.match((await noShiftRes.json()).error, /Bạn cần mở ca trước khi nhận thanh toán tiền mặt/);

    // Open shift
    await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "shift.open",
      payload: { openingCash: 500000 },
    }, cashierCookie));

    // Cash payment succeeds now
    const payRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "CASH", amount: 100000 },
    }, cashierCookie));
    assert.equal(payRes.status, 200);

    // Verify invoice status changed to PAID
    const paidInvoice = await server.queryOne("SELECT * FROM invoices WHERE id = ?", invoiceId);
    assert.equal(paidInvoice.status, "PAID");
    assert.ok(paidInvoice.paid_at);

    // Verify payment record
    const payment = await server.queryOne("SELECT * FROM payments WHERE invoice_id = ?", invoiceId);
    assert.ok(payment);
    assert.equal(payment.amount, 100000);
    assert.equal(payment.method, "CASH");

    // Verify shift cash movement
    const cashMove = await server.queryOne("SELECT * FROM shift_cash_movements WHERE reference_id = ?", invoiceId);
    assert.ok(cashMove);
    assert.equal(cashMove.amount, 100000);
    assert.equal(cashMove.type, "PAYMENT");
  });

  test("Partial payment retains ISSUED status; full payment transitions to PAID", async () => {
    // Manual confirmations by CASHIER require their own open shift.
    await fixture.db.prepare("INSERT INTO work_shifts(id,code,cashier_id,status) VALUES ('vk_manual_shift','VK-MANUAL','usr_cashier','OPEN')").run();
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_part', 'PS-PRT', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 200000)"
    ).bind(now, now).run();

    const invRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_part" },
    }, cashierCookie));
    const { data: { invoiceId } } = await invRes.json();

    // 1. Partial payment 120,000 VND via BANK_TRANSFER (does not require cash shift)
    const partRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "BANK_TRANSFER", amount: 120000, reference: "BIDV-998877", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(partRes.status, 200);

    let invoice = await server.queryOne("SELECT * FROM invoices WHERE id = ?", invoiceId);
    assert.equal(invoice.status, "ISSUED"); // Still ISSUED
    assert.equal(invoice.paid_at, null);

    const payments = await server.queryAll("SELECT * FROM payments WHERE invoice_id = ?", invoiceId);
    assert.equal(payments.length, 1);
    assert.equal(payments[0].amount, 120000);

    // 2. Complete remaining payment 80,000 VND
    const finishRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "BANK_TRANSFER", amount: 80000, reference: "BIDV-998878", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(finishRes.status, 200);

    invoice = await server.queryOne("SELECT * FROM invoices WHERE id = ?", invoiceId);
    assert.equal(invoice.status, "PAID");
    assert.ok(invoice.paid_at);

    const totalPaid = await server.queryOne("SELECT SUM(amount) AS total FROM payments WHERE invoice_id = ?", invoiceId);
    assert.equal(totalPaid.total, 200000);
  });
});

describe("BF-A13-03: Paid-Invoice Immutability and Reversal Policy", () => {
  test("Paid invoice cannot be modified, adjusted, paid again, split, or cancelled", async () => {
    // Manual confirmations by CASHIER require their own open shift.
    await fixture.db.prepare("INSERT INTO work_shifts(id,code,cashier_id,status) VALUES ('vk_manual_shift','VK-MANUAL','usr_cashier','OPEN')").run();
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_immut', 'PS-IMM', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 100000)"
    ).bind(now, now).run();

    const invRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_immut" },
    }, cashierCookie));
    const { data: { invoiceId } } = await invRes.json();

    // Pay invoice in full
    await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "CARD", amount: 100000, reference: "POS-IMM-001", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));

    const invoice = await server.queryOne("SELECT * FROM invoices WHERE id = ?", invoiceId);
    assert.equal(invoice.status, "PAID");

    // 1. Attempt to adjust paid invoice -> 400
    const adjRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.adjust",
      payload: { invoiceId, type: "DISCOUNT", amount: 10000, description: "Late discount" },
    }, cashierCookie));
    assert.equal(adjRes.status, 400);
    assert.match((await adjRes.json()).error, /Chỉ có thể điều chỉnh hóa đơn đang chờ thanh toán/);

    // 2. Attempt to pay paid invoice again -> 400
    const payAgainRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "CARD", amount: 10000, reference: "POS-IMM-002", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(payAgainRes.status, 400);
    assert.match((await payAgainRes.json()).error, /Hóa đơn không ở trạng thái chờ thanh toán/);

    // 3. Attempt to cancel paid invoice -> 400
    const cancelRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.cancel",
      payload: { invoiceId, reason: "Khách đổi ý" },
    }, cashierCookie));
    assert.equal(cancelRes.status, 400);
    assert.match((await cancelRes.json()).error, /Chỉ có thể hủy hóa đơn chưa thanh toán/);

    // 4. Attempt to split paid invoice -> 400
    const splitRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.split",
      payload: { invoiceId, itemIds: ["some_id"] },
    }, cashierCookie));
    assert.equal(splitRes.status, 400);
    assert.match((await splitRes.json()).error, /Chỉ tách được hóa đơn chờ thanh toán/);
  });

  test("Cancellation of ISSUED invoice enforces reason and allows session to be re-invoiced", async () => {
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_rev', 'PS-REV', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 60000)"
    ).bind(now, now).run();

    const invRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_rev" },
    }, cashierCookie));
    const { data: { invoiceId } } = await invRes.json();

    // Missing cancellation reason -> 400
    const noReasonRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.cancel",
      payload: { invoiceId },
    }, cashierCookie));
    assert.equal(noReasonRes.status, 400);
    assert.match((await noReasonRes.json()).error, /Lý do hủy là bắt buộc/);

    // Cancel with reason succeeds
    const cancelRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.cancel",
      payload: { invoiceId, reason: "Nhập sai thông tin bàn" },
    }, cashierCookie));
    assert.equal(cancelRes.status, 200);

    const cancelledInvoice = await server.queryOne("SELECT * FROM invoices WHERE id = ?", invoiceId);
    assert.equal(cancelledInvoice.status, "CANCELLED");
    assert.equal(cancelledInvoice.cancel_reason, "Nhập sai thông tin bàn");
    assert.ok(cancelledInvoice.cancelled_at);

    // Audit trail
    const audit = await server.queryOne("SELECT * FROM audit_logs WHERE action = 'INVOICE_CANCELLED' AND entity_id = ?", invoiceId);
    assert.ok(audit);
    assert.match(audit.summary, /Hủy hóa đơn/);

    // Session can now be re-invoiced
    const reInvoiceRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_rev" },
    }, cashierCookie));
    assert.equal(reInvoiceRes.status, 200);
    const { data: { invoiceId: newId } } = await reInvoiceRes.json();
    assert.notEqual(newId, invoiceId);
  });
});

describe("BF-A13-04: Invoice Totals, Duplicate Payment & Failure Paths", () => {
  test("Overpayment and non-positive payment amounts are rejected", async () => {
    // Manual confirmations by CASHIER require their own open shift.
    await fixture.db.prepare("INSERT INTO work_shifts(id,code,cashier_id,status) VALUES ('vk_manual_shift','VK-MANUAL','usr_cashier','OPEN')").run();
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_limits', 'PS-LIM', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 100000)"
    ).bind(now, now).run();

    const invRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_limits" },
    }, cashierCookie));
    const { data: { invoiceId } } = await invRes.json();

    // 1. Negative amount -> 400
    const negRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "CARD", amount: -50000, reference: "POS-LIM-001", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(negRes.status, 400);
    assert.match((await negRes.json()).error, /Số tiền thanh toán không hợp lệ/);

    // 2. Overpayment -> amount exceeds 100,000 -> 400
    const overRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "CARD", amount: 150000, reference: "POS-LIM-002", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(overRes.status, 400);
    assert.match((await overRes.json()).error, /Số tiền thanh toán không hợp lệ/);

    // 3. Partial payment of 60,000 succeeds
    const partRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "CARD", amount: 60000, reference: "POS-LIM-003", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(partRes.status, 200);

    // 4. Overpayment on remaining balance: balance is 40,000, trying to pay 50,000 -> 400
    const overRemainingRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "CARD", amount: 50000, reference: "POS-LIM-004", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(overRemainingRes.status, 400);
    assert.match((await overRemainingRes.json()).error, /Số tiền thanh toán không hợp lệ/);

    // 5. Pay remaining balance in full (40,000)
    const finishRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "CARD", amount: 40000, reference: "POS-LIM-005", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(finishRes.status, 200);

    // 6. Attempting to pay an already PAID invoice -> 400
    const paidRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "CARD", amount: 10000, reference: "POS-LIM-006", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(paidRes.status, 400);
    assert.match((await paidRes.json()).error, /Hóa đơn không ở trạng thái chờ thanh toán/);
  });

  test("Invoice split moves items to new invoice and recalculates both totals", async () => {
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_split', 'PS-SPL', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 60000)"
    ).bind(now, now).run();

    await db.prepare("INSERT INTO orders (id, code, session_id, created_by, status) VALUES ('ord_spl', 'ORD-SPL', 'ses_split', 'usr_cashier', 'COMPLETED')").run();
    await db.prepare("INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, status) VALUES ('oi_s1', 'ord_spl', 'p_mi', 'Mì xào', 1, 35000, 'SERVED')").run();
    await db.prepare("INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, status) VALUES ('oi_s2', 'ord_spl', 'p_coca', 'Coca', 2, 15000, 'SERVED')").run();

    const invRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_split" },
    }, cashierCookie));
    const { data: { invoiceId } } = await invRes.json();
    // Initial: table 60,000 + mì 35,000 + coca 30,000 = 125,000 VND

    const lines = await server.queryAll("SELECT id, description, amount FROM invoice_items WHERE invoice_id = ?", invoiceId);
    const cocaLine = lines.find((l) => l.description === "Coca");
    assert.ok(cocaLine);

    // Split coca line into new invoice
    const splitRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.split",
      payload: { invoiceId, itemIds: [cocaLine.id] },
    }, cashierCookie));
    assert.equal(splitRes.status, 200);
    const { data: { invoiceId: newInvoiceId } } = await splitRes.json();
    assert.ok(newInvoiceId);

    // Original invoice now has table 60,000 + mì 35,000 = 95,000 VND
    const origInvoice = await server.queryOne("SELECT * FROM invoices WHERE id = ?", invoiceId);
    assert.equal(origInvoice.total_amount, 95000);

    // New invoice has coca 30,000 VND
    const newInvoice = await server.queryOne("SELECT * FROM invoices WHERE id = ?", newInvoiceId);
    assert.equal(newInvoice.total_amount, 30000);
    assert.equal(newInvoice.status, "ISSUED");
  });

  test("Invoice merge consolidates items into target and cancels source invoices", async () => {
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    // Two closed sessions
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_m1', 'PS-M1', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 50000)"
    ).bind(now, now).run();
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_m2', 'PS-M2', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 70000)"
    ).bind(now, now).run();

    const inv1Res = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_m1" },
    }, cashierCookie));
    const { data: { invoiceId: inv1Id } } = await inv1Res.json();

    const inv2Res = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_m2" },
    }, cashierCookie));
    const { data: { invoiceId: inv2Id } } = await inv2Res.json();

    // Merge inv2 into inv1
    const mergeRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.merge",
      payload: { targetInvoiceId: inv1Id, sourceInvoiceIds: [inv2Id] },
    }, cashierCookie));
    assert.equal(mergeRes.status, 200);

    // Source invoice is cancelled
    const sourceInv = await server.queryOne("SELECT * FROM invoices WHERE id = ?", inv2Id);
    assert.equal(sourceInv.status, "CANCELLED");
    assert.equal(sourceInv.cancel_reason, "Đã gộp vào hóa đơn khác");

    // Target invoice has combined amount: 50,000 + 70,000 = 120,000 VND
    const targetInv = await server.queryOne("SELECT * FROM invoices WHERE id = ?", inv1Id);
    assert.equal(targetInv.total_amount, 120000);
    assert.equal(targetInv.table_amount, 120000);
  });

  test("Rejects invalid payment method enum and invalid split/pay payload types without side effects", async () => {
    // Manual confirmations by CASHIER require their own open shift.
    await fixture.db.prepare("INSERT INTO work_shifts(id,code,cashier_id,status) VALUES ('vk_manual_shift','VK-MANUAL','usr_cashier','OPEN')").run();
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_enum', 'PS-ENM', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 50000)"
    ).bind(now, now).run();

    const invRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_enum" },
    }, cashierCookie));
    const { data: { invoiceId } } = await invRes.json();

    const badMethod = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "CRYPTO", amount: "50000" },
    }, cashierCookie));
    assert.equal(badMethod.status, 400);
    const badMethodBody = await badMethod.json();
    assert.equal(badMethodBody.code, "INVALID_PAYLOAD");
    assert.equal(typeof badMethodBody.error, "string");
    assert.equal((await server.queryOne("SELECT COUNT(*) n FROM payments WHERE invoice_id = ?", invoiceId)).n, 0);

    const badSplit = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.split",
      payload: { invoiceId, itemIds: [] },
    }, cashierCookie));
    assert.equal(badSplit.status, 400);
    assert.equal((await badSplit.json()).code, "INVALID_PAYLOAD");

    // Paying with numeric string "20000" succeeds, and omitted amount pays remaining 30,000
    const partRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "BANK_TRANSFER", amount: "20000", reference: "FT-STR-001", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(partRes.status, 200);

    const restRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "CARD", reference: "POS-STR-002", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(restRes.status, 200);
    const paidInv = await server.queryOne("SELECT status FROM invoices WHERE id = ?", invoiceId);
    assert.equal(paidInv.status, "PAID");
  });
});

describe("BF-BILL-02: Payment idempotency and database integrity", () => {
  test("database rejects invalid payment methods on direct insert and update", async () => {
    const { server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);
    const now = new Date().toISOString();
    await db.prepare("INSERT INTO invoices (id, code, status, issued_at, created_by) VALUES ('inv_method', 'INV-METHOD', 'ISSUED', ?, 'usr_cashier')").bind(now).run();
    await assert.rejects(
      db.prepare("INSERT INTO payments (id, invoice_id, method, amount, received_by) VALUES ('pay_bad_insert', 'inv_method', 'CHEQUE', 100, 'usr_cashier')").run(),
      /INVALID_PAYMENT_METHOD/,
    );
    await db.prepare("INSERT INTO payments (id, invoice_id, method, amount, received_by) VALUES ('pay_good_update', 'inv_method', 'CARD', 100, 'usr_cashier')").run();
    await assert.rejects(
      db.prepare("UPDATE payments SET method='CHEQUE' WHERE id='pay_good_update'").run(),
      /INVALID_PAYMENT_METHOD/,
    );
  });

  test("retrying a keyed partial payment is idempotent and key reuse on another invoice conflicts", async () => {
    // Manual confirmations by CASHIER require their own open shift.
    await fixture.db.prepare("INSERT INTO work_shifts(id,code,cashier_id,status) VALUES ('vk_manual_shift','VK-MANUAL','usr_cashier','OPEN')").run();
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);
    const now = new Date().toISOString();
    for (const [id, code] of [["ses_key_1", "PS-KEY1"], ["ses_key_2", "PS-KEY2"]]) {
      await db.prepare("INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES (?, ?, 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 200000)").bind(id, code, now, now).run();
    }
    const invoices = [];
    for (const sessionId of ["ses_key_1", "ses_key_2"]) {
      const response = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "invoice.create", payload: { sessionId } }, cashierCookie));
      invoices.push((await response.json()).data.invoiceId);
    }
    const payment = {
      action: "invoice.pay",
      payload: {
        invoiceId: invoices[0],
        method: "BANK_TRANSFER",
        amount: 120000,
        reference: "FT-KEY-001",
        idempotencyKey: "  idem-001  ",
        recordingMode: "MANUAL_EXTERNAL",
        externalConfirmed: true,
      },
    };
    assert.equal((await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", payment, cashierCookie))).status, 200);
    assert.equal((await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { ...payment, payload: { ...payment.payload, idempotencyKey: "idem-001" } }, cashierCookie))).status, 200);
    assert.equal((await server.queryOne("SELECT COUNT(*) AS n FROM payments WHERE invoice_id=?", invoices[0])).n, 1);
    assert.equal((await server.queryOne("SELECT SUM(amount) AS total FROM payments WHERE invoice_id=?", invoices[0])).total, 120000);
    const conflict = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { ...payment, payload: { ...payment.payload, invoiceId: invoices[1] } }, cashierCookie));
    assert.equal(conflict.status, 409);
    const payloadConflict = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { ...payment, payload: { ...payment.payload, amount: 100000 } }, cashierCookie));
    assert.equal(payloadConflict.status, 409);
  });

  test("keyed intent distinguishes explicit amount, remaining balance, reference and historical unknown", async () => {
    // Manual confirmations by CASHIER require their own open shift.
    await fixture.db.prepare("INSERT INTO work_shifts(id,code,cashier_id,status) VALUES ('vk_manual_shift','VK-MANUAL','usr_cashier','OPEN')").run();
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);
    for (const id of ["intent-explicit", "intent-default"]) {
      await db.prepare("INSERT INTO invoices (id, code, status, total_amount, created_by) VALUES (?, ?, 'ISSUED', 200000, 'usr_cashier')").bind(id, id).run();
    }
    const pay = (payload) => actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "invoice.pay", payload }, cashierCookie));
    const explicit = { invoiceId: "intent-explicit", method: "BANK_TRANSFER", amount: 120000, reference: "bank-1", idempotencyKey: "intent-1", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true };
    assert.equal((await pay(explicit)).status, 200);
    assert.equal((await pay(explicit)).status, 200);
    for (const change of [{ amount: 0 }, { amount: 100000 }, { reference: "bank-2" }, { method: "CARD" }]) {
      assert.equal((await pay({ ...explicit, ...change })).status, 409);
    }
    const remaining = { invoiceId: "intent-default", method: "CARD", reference: "card-intent-2", idempotencyKey: "intent-2", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true };
    assert.equal((await pay(remaining)).status, 200);
    assert.equal((await pay({ ...remaining, amount: 0 })).status, 200);
    assert.equal((await pay({ ...remaining, amount: 200000 })).status, 409);
    await db.prepare("UPDATE payments SET requested_amount=NULL WHERE idempotency_key='intent-1'").run();
    assert.equal((await pay(explicit)).status, 409);
    assert.equal((await server.queryOne("SELECT COUNT(*) n FROM payments")).n, 2);
    assert.equal((await server.queryOne("SELECT SUM(amount) total FROM payments")).total, 320000);
  });

  test("zero-total invoice settles as PAID without inserting a payment", async () => {
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);
    await db.prepare("INSERT INTO customers (id, code, full_name) VALUES ('cust_free', 'KH_FREE', 'Free')").run();
    await db.prepare("INSERT INTO membership_tiers (id, code, name, discount_percent) VALUES ('tier_free', 'FREE', 'Free', 100)").run();
    await db.prepare("INSERT INTO memberships (id, customer_id, tier_id) VALUES ('mem_free', 'cust_free', 'tier_free')").run();
    const now = new Date().toISOString();
    await db.prepare("INSERT INTO play_sessions (id, code, table_id, customer_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_free', 'PS-FREE', 'tbl_101', 'cust_free', 'usr_cashier', 'CLOSED', ?, ?, 100000)").bind(now, now).run();
    const created = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "invoice.create", payload: { sessionId: "ses_free" } }, cashierCookie));
    const { data: { invoiceId } } = await created.json();
    assert.equal((await server.queryOne("SELECT total_amount FROM invoices WHERE id=?", invoiceId)).total_amount, 0);
    const settled = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", { action: "invoice.pay", payload: { invoiceId, method: "BANK_TRANSFER" } }, cashierCookie));
    assert.equal(settled.status, 200);
    assert.equal((await server.queryOne("SELECT status FROM invoices WHERE id=?", invoiceId)).status, "PAID");
    assert.equal((await server.queryOne("SELECT COUNT(*) AS n FROM payments WHERE invoice_id=?", invoiceId)).n, 0);
  });
});

describe("BF-BILL-02: Validate Payment Method Enum and Payment Integrity", () => {
  test("Rejects payment when method is not in allowed enum (CASH, BANK_TRANSFER, CARD, EWALLET)", async () => {
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_enum', 'PS-ENUM', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 80000)"
    ).bind(now, now).run();

    const invRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_enum" },
    }, cashierCookie));
    const { data: { invoiceId } } = await invRes.json();

    // 1. Invalid method: BITCOIN -> 400
    const btcRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "BITCOIN", amount: 80000 },
    }, cashierCookie));
    assert.equal(btcRes.status, 400);
    const btcJson = await btcRes.json();
    assert.match(btcJson.error, /Phương thức thanh toán không hợp lệ/);

    // 2. Invalid method: VOUCHER -> 400
    const voucherRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "VOUCHER", amount: 80000 },
    }, cashierCookie));
    assert.equal(voucherRes.status, 400);
    const voucherJson = await voucherRes.json();
    assert.match(voucherJson.error, /Phương thức thanh toán không hợp lệ/);

    // 3. Invalid method: empty string -> 400
    const emptyRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId, method: "", amount: 80000 },
    }, cashierCookie));
    assert.equal(emptyRes.status, 400);

    // 4. Invoice remains in ISSUED status
    const inv = await server.queryOne("SELECT * FROM invoices WHERE id = ?", invoiceId);
    assert.equal(inv.status, "ISSUED");
    assert.equal(inv.paid_at, null);
  });

  test("Accepts EWALLET payment with reference and records payment accurately", async () => {
    // Manual confirmations by CASHIER require their own open shift.
    await fixture.db.prepare("INSERT INTO work_shifts(id,code,cashier_id,status) VALUES ('vk_manual_shift','VK-MANUAL','usr_cashier','OPEN')").run();
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_ewallet', 'PS-EWL', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 95000)"
    ).bind(now, now).run();

    const invRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_ewallet" },
    }, cashierCookie));
    const { data: { invoiceId } } = await invRes.json();

    // Pay with EWALLET (Momo QR transaction)
    const payRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: {
        invoiceId,
        method: "EWALLET",
        amount: 95000,
        reference: "MOMO_TRX_987654321",
        recordingMode: "MANUAL_EXTERNAL",
        externalConfirmed: true,
      },
    }, cashierCookie));
    assert.equal(payRes.status, 200);

    // Check payment record
    const payment = await server.queryOne("SELECT * FROM payments WHERE invoice_id = ?", invoiceId);
    assert.ok(payment);
    assert.equal(payment.method, "EWALLET");
    assert.equal(payment.amount, 95000);
    assert.equal(payment.reference, "MOMO_TRX_987654321");
    assert.equal(payment.received_by, "usr_cashier");

    // Check invoice transition to PAID
    const invoice = await server.queryOne("SELECT * FROM invoices WHERE id = ?", invoiceId);
    assert.equal(invoice.status, "PAID");
    assert.ok(invoice.paid_at);
  });
});

describe("BF-READY-05 / BF-READY-06: Idempotency across shift close, partial payment guards, and manual external verification", () => {
  test("keyed CASH payment retry succeeds after invoice is PAID and shift is CLOSED without duplicate cash movement", async () => {
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_shift_idem', 'PS-SHID', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 120000)"
    ).bind(now, now).run();
    const invRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_shift_idem" },
    }, cashierCookie));
    const { data: { invoiceId } } = await invRes.json();

    await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "shift.open",
      payload: { openingCash: 300000 },
    }, cashierCookie));

    const payBody = {
      action: "invoice.pay",
      payload: {
        invoiceId,
        method: "CASH",
        amount: 120000,
        idempotencyKey: "cash-idem-close-01",
        recordingMode: "COUNTER_CASH",
      },
    };
    const firstPay = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", payBody, cashierCookie));
    assert.equal(firstPay.status, 200);
    const firstJson = await firstPay.json();
    assert.equal(firstJson.data.status, "PAID");
    assert.equal(firstJson.data.deduplicated, false);

    // Close the shift before retrying
    const closeRes = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "shift.close",
      payload: { actualCash: 420000 },
    }, cashierCookie));
    assert.equal(closeRes.status, 200);
    assert.equal((await closeRes.json()).data.expectedCash, 420000);

    // Retry same idempotencyKey after invoice PAID + shift CLOSED -> 200 deduplicated
    const retryPay = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", payBody, cashierCookie));
    assert.equal(retryPay.status, 200);
    const retryJson = await retryPay.json();
    assert.equal(retryJson.data.paymentId, firstJson.data.paymentId);
    assert.equal(retryJson.data.status, "PAID");
    assert.equal(retryJson.data.deduplicated, true);

    assert.equal((await server.queryOne("SELECT COUNT(*) AS n FROM payments WHERE invoice_id = ?", invoiceId)).n, 1);
    assert.equal((await server.queryOne("SELECT COUNT(*) AS n FROM shift_cash_movements WHERE reference_id = ? AND type = 'PAYMENT'", invoiceId)).n, 1);
  });

  test("MANUAL_EXTERNAL policy enforces externalConfirmed, reference length, and unique external reference", async () => {
    // Manual confirmations by CASHIER require their own open shift.
    await fixture.db.prepare("INSERT INTO work_shifts(id,code,cashier_id,status) VALUES ('vk_manual_shift','VK-MANUAL','usr_cashier','OPEN')").run();
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    for (const [sid, code] of [["ses_ext_1", "PS-EXT1"], ["ses_ext_2", "PS-EXT2"]]) {
      await db.prepare(
        "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES (?, ?, 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 100000)"
      ).bind(sid, code, now, now).run();
    }
    const inv1 = (await (await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_ext_1" },
    }, cashierCookie))).json()).data.invoiceId;
    const inv2 = (await (await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_ext_2" },
    }, cashierCookie))).json()).data.invoiceId;

    // Missing confirmation checkbox -> 400
    const unconfirmed = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv1, method: "BANK_TRANSFER", amount: 100000, reference: "FT123456", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: false },
    }, cashierCookie));
    assert.equal(unconfirmed.status, 400);

    // Missing/too short reference -> 400
    const shortRef = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv1, method: "EWALLET", amount: 100000, reference: "AB", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(shortRef.status, 400);

    // Valid manual external confirmation succeeds
    const valid = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv1, method: "BANK_TRANSFER", amount: 100000, reference: "FT-UNIQUE-001", idempotencyKey: "ext-key-1", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(valid.status, 200);

    // Reusing the same external reference on another invoice -> 409 conflict
    const dupRef = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv2, method: "BANK_TRANSFER", amount: 100000, reference: "  ft-unique-001 ", idempotencyKey: "ext-key-2", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(dupRef.status, 409);
    assert.equal((await server.queryOne("SELECT COUNT(*) AS n FROM payments WHERE invoice_id = ?", inv2)).n, 0);
  });

  test("partially paid invoice blocks cancel, split, merge as source, and over-discounting below paid amount", async () => {
    // Manual confirmations by CASHIER require their own open shift.
    await fixture.db.prepare("INSERT INTO work_shifts(id,code,cashier_id,status) VALUES ('vk_manual_shift','VK-MANUAL','usr_cashier','OPEN')").run();
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_pp_1', 'PS-PP1', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 100000)"
    ).bind(now, now).run();
    await db.prepare("INSERT INTO orders (id, code, session_id, status, created_by) VALUES ('ord_pp_1', 'OD-PP1', 'ses_pp_1', 'COMPLETED', 'usr_cashier')").run();
    await db.prepare("INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, status) VALUES ('oi_pp_1', 'ord_pp_1', 'p_coca', 'Coca Cola', 2, 15000, 'SERVED')").run();

    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_pp_2', 'PS-PP2', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 50000)"
    ).bind(now, now).run();

    const inv1 = (await (await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_pp_1" },
    }, cashierCookie))).json()).data.invoiceId;
    const inv2 = (await (await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_pp_2" },
    }, cashierCookie))).json()).data.invoiceId;

    // Pay 80,000 out of 130,000
    assert.equal((await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv1, method: "BANK_TRANSFER", amount: 80000, reference: "FT-PP-01", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie))).status, 200);

    // Discount 60,000 > remaining 50,000 -> 400
    assert.equal((await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.adjust",
      payload: { invoiceId: inv1, type: "DISCOUNT", amount: 60000, description: "Quá số dư" },
    }, cashierCookie))).status, 400);

    // Cancel partially paid invoice -> 400
    assert.equal((await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.cancel",
      payload: { invoiceId: inv1, reason: "Không được phép" },
    }, cashierCookie))).status, 400);

    // Split partially paid invoice -> 400
    const line = await server.queryOne("SELECT id FROM invoice_items WHERE invoice_id = ? LIMIT 1", inv1);
    assert.equal((await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.split",
      payload: { invoiceId: inv1, itemIds: [line.id] },
    }, cashierCookie))).status, 400);

    // Merge partially paid invoice as source -> 400
    assert.equal((await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.merge",
      payload: { targetInvoiceId: inv2, sourceInvoiceIds: [inv1] },
    }, cashierCookie))).status, 400);

    // Discount 20,000 <= remaining 50,000 succeeds -> remaining becomes 30,000
    assert.equal((await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.adjust",
      payload: { invoiceId: inv1, type: "DISCOUNT", amount: 20000, description: "Voucher hợp lệ" },
    }, cashierCookie))).status, 200);
    assert.equal((await server.queryOne("SELECT total_amount FROM invoices WHERE id = ?", inv1)).total_amount, 110000);
  });

  test("API enforces external verification even when recordingMode is omitted or mismatched (P1 regression)", async () => {
    const { actionRoute, cashierCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    await db.prepare(
      "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES ('ses_ext_bypass', 'PS-BYP', 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 100000)"
    ).bind(now, now).run();
    const invId = (await (await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId: "ses_ext_bypass" },
    }, cashierCookie))).json()).data.invoiceId;

    await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "shift.open",
      payload: { openingCash: 200000 },
    }, cashierCookie));

    // Omitted recordingMode for BANK_TRANSFER/CARD/EWALLET without reference/externalConfirmed -> 400
    for (const method of ["BANK_TRANSFER", "CARD", "EWALLET"]) {
      const noConfirm = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
        action: "invoice.pay",
        payload: { invoiceId: invId, method, amount: 50000, reference: "BYPASS-001" },
      }, cashierCookie));
      assert.equal(noConfirm.status, 400, `${method} without externalConfirmed must fail`);

      const noRef = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
        action: "invoice.pay",
        payload: { invoiceId: invId, method, amount: 50000, externalConfirmed: true },
      }, cashierCookie));
      assert.equal(noRef.status, 400, `${method} without reference must fail`);
    }

    // Short reference with omitted recordingMode -> 400
    const shortRefNoMode = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: invId, method: "EWALLET", amount: 50000, reference: "AB", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(shortRefNoMode.status, 400);

    // Mismatched method/recordingMode pairs -> 400
    const badExtMode = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: invId, method: "BANK_TRANSFER", amount: 50000, reference: "FT-PAIR-01", recordingMode: "COUNTER_CASH", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(badExtMode.status, 400);

    const badCashMode = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: invId, method: "CASH", amount: 50000, recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true, reference: "PT-01" },
    }, cashierCookie));
    assert.equal(badCashMode.status, 400);

    // Valid external payload with omitted recordingMode succeeds when externalConfirmed + valid reference are present
    const validOmittedMode = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: invId, method: "CARD", amount: 100000, reference: "POS-DIRECT-001", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(validOmittedMode.status, 200);
    assert.equal((await server.queryOne("SELECT status FROM invoices WHERE id = ?", invId)).status, "PAID");
  });

  test("idempotency key binds strictly to payment intent including amount=0, method, reference, cashier, and NULL legacy rows (P1 regression)", async () => {
    const { actionRoute, cashierCookie, managerCookie, server } = fixture;
    const db = server.getRawDb();
    await seedBilliardEnvironment(db);

    const now = new Date().toISOString();
    for (const [sid, code] of [["ses_intent_1", "PS-INT1"], ["ses_intent_2", "PS-INT2"], ["ses_intent_3", "PS-INT3"]]) {
      await db.prepare(
        "INSERT INTO play_sessions (id, code, table_id, opened_by, status, started_at, ended_at, table_amount) VALUES (?, ?, 'tbl_101', 'usr_cashier', 'CLOSED', ?, ?, 100000)"
      ).bind(sid, code, now, now).run();
    }
    const createInv = async (sessionId) => (await (await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.create",
      payload: { sessionId },
    }, cashierCookie))).json()).data.invoiceId;

    const inv1 = await createInv("ses_intent_1");
    const inv2 = await createInv("ses_intent_2");
    const inv3 = await createInv("ses_intent_3");

    await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "shift.open",
      payload: { openingCash: 100000 },
    }, cashierCookie));

    // 1. Explicit amount=100000 stored with requested_amount=100000; retrying with amount=0 or omitted amount must 409!
    const expPay = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv1, method: "BANK_TRANSFER", amount: 100000, reference: "FT-INTENT-001", idempotencyKey: "intent-explicit-1", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(expPay.status, 200);
    assert.equal((await server.queryOne("SELECT requested_amount FROM payments WHERE idempotency_key = ?", "intent-explicit-1")).requested_amount, 100000);

    const explicitThenZero = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv1, method: "BANK_TRANSFER", amount: 0, reference: "FT-INTENT-001", idempotencyKey: "intent-explicit-1", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(explicitThenZero.status, 409);

    const explicitThenOmitted = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv1, method: "BANK_TRANSFER", reference: "FT-INTENT-001", idempotencyKey: "intent-explicit-1", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(explicitThenOmitted.status, 409);

    // Method, reference, and cashier mismatch must also 409
    assert.equal((await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv1, method: "CARD", amount: 100000, reference: "FT-INTENT-001", idempotencyKey: "intent-explicit-1", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie))).status, 409);

    assert.equal((await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv1, method: "BANK_TRANSFER", amount: 100000, reference: "FT-INTENT-OTHER", idempotencyKey: "intent-explicit-1", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie))).status, 409);

    assert.equal((await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv1, method: "BANK_TRANSFER", amount: 100000, reference: "FT-INTENT-001", idempotencyKey: "intent-explicit-1", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, managerCookie))).status, 409);

    // 2. Omitted/zero amount stored with requested_amount=0; retrying with amount=0 or omitted succeeds (200), while explicit amount=100000 -> 409!
    const zeroPay = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv2, method: "CASH", amount: 0, idempotencyKey: "intent-zero-1", recordingMode: "COUNTER_CASH" },
    }, cashierCookie));
    assert.equal(zeroPay.status, 200);
    assert.equal((await server.queryOne("SELECT requested_amount FROM payments WHERE idempotency_key = ?", "intent-zero-1")).requested_amount, 0);

    const zeroThenExplicit = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv2, method: "CASH", amount: 100000, idempotencyKey: "intent-zero-1", recordingMode: "COUNTER_CASH" },
    }, cashierCookie));
    assert.equal(zeroThenExplicit.status, 409);

    // Close shift and replay omitted/0 amount -> 200 deduplicated
    await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "shift.close",
      payload: { actualCash: 200000 },
    }, cashierCookie));

    const zeroReplayAfterClose = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv2, method: "CASH", idempotencyKey: "intent-zero-1", recordingMode: "COUNTER_CASH" },
    }, cashierCookie));
    assert.equal(zeroReplayAfterClose.status, 200);
    assert.equal((await zeroReplayAfterClose.json()).data.deduplicated, true);

    // 3. Historical row with requested_amount = NULL -> 409 because original request intent is unknown
    await db.prepare(
      "INSERT INTO payments (id, invoice_id, method, amount, requested_amount, reference, idempotency_key, received_by) VALUES ('pay_legacy_null', ?, 'BANK_TRANSFER', 100000, NULL, 'FT-LEGACY-01', 'legacy-null-key', 'usr_cashier')"
    ).bind(inv3).run();

    const legacyReplay = await actionRoute.POST(createJsonRequest("http://localhost:3000/api/action", "POST", {
      action: "invoice.pay",
      payload: { invoiceId: inv3, method: "BANK_TRANSFER", amount: 100000, reference: "FT-LEGACY-01", idempotencyKey: "legacy-null-key", recordingMode: "MANUAL_EXTERNAL", externalConfirmed: true },
    }, cashierCookie));
    assert.equal(legacyReplay.status, 409);
  });
});
