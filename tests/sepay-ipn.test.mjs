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

const TEST_IPN_SECRET = "test_ipn_secret_value_for_unit_tests";
const TEST_MERCHANT_ID = "SP-TEST-MERCHANT";
const TEST_MERCHANT_SECRET = "test_merchant_secret_value_for_hmac";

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
  fixture = await setupTestEnvironment();
  env.SEPAY_ENV = "sandbox";
  env.SEPAY_MERCHANT_ID = TEST_MERCHANT_ID;
  env.SEPAY_MERCHANT_SECRET = TEST_MERCHANT_SECRET;
  env.SEPAY_IPN_SECRET = TEST_IPN_SECRET;
  ipnRoute = await import("@/app/api/payments/sepay/ipn/route");
  checkoutRoute = await import("@/app/api/payments/sepay/checkout/route");
  statusRoute = await import("@/app/api/payments/sepay/status/route");
  cancelRoute = await import("@/app/api/payments/sepay/cancel/route");
  resolveRoute = await import("@/app/api/payments/sepay/resolve/route");
});

afterEach(() => {
  delete env.SEPAY_ENV;
  delete env.SEPAY_MERCHANT_ID;
  delete env.SEPAY_MERCHANT_SECRET;
  delete env.SEPAY_IPN_SECRET;
});

describe("SePay Sandbox IPN & Checkout Security / Idempotency", () => {
  test("GET /api/payments/sepay/ipn returns 405 Method Not Allowed with Allow: POST", async () => {
    const res = ipnRoute.GET();
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "POST");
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
});
