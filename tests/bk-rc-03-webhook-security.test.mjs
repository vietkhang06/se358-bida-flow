import test, { describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestEnvironment, createJsonRequest } from "./helpers/test-fixture.mjs";
import { env } from "./helpers/cf-mock.mjs";
import { paymentChannelLabel } from "@/lib/payment-intent";

let fixture;
let ipnRoute;
let checkoutRoute;
let fixturesMod;
let localD1;

const PRIMARY_IPN_SECRET = "bkrc03_primary_ipn_secret_2026";
const PREVIOUS_IPN_SECRET = "bkrc03_previous_ipn_secret_2025";
const PRIMARY_HMAC_SECRET = "bkrc03_primary_hmac_secret_2026";
const PREVIOUS_HMAC_SECRET = "bkrc03_previous_hmac_secret_2025";
const TEST_MERCHANT_ID = "SP-BKRC03-MERCHANT";
const TEST_MERCHANT_SECRET = "bkrc03_merchant_checkout_secret";
const TEST_PAYEE_ACCOUNT = "012345678901";
const TEST_PAYEE_BANK = "MB";

async function createLocalD1() {
  const { getPlatformProxy } = await import("wrangler");
  const { mkdtemp, writeFile, readdir, readFile, rm, rmdir } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "bidaflow-bkrc03-d1-"));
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
      name: "bidaflow-bkrc03-test",
      compatibility_date: "2026-05-01",
      d1_databases: [{ binding: "DB", database_name: "bkrc03-test", database_id: crypto.randomUUID() }],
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

async function seedInvoice(db, totalAmount = 120000, customerId = "cus_bk03") {
  await db
    .prepare("INSERT OR IGNORE INTO customers (id, code, full_name, phone) VALUES (?, 'CUS-BK03', 'Hoi Vien BK03', '0903330001')")
    .bind(customerId)
    .run();
  await db
    .prepare("INSERT OR IGNORE INTO membership_tiers (id, code, name, min_points, discount_percent) VALUES ('tier_bk03', 'BK03', 'Standard', 0, 0)")
    .run();
  await db
    .prepare("INSERT OR IGNORE INTO memberships (id, customer_id, tier_id, points, active) VALUES ('mem_bk03', ?, 'tier_bk03', 0, 1)")
    .bind(customerId)
    .run();
  await db
    .prepare(
      "INSERT INTO invoices (id, code, customer_id, status, table_amount, service_amount, total_amount, issued_at, created_by) VALUES ('inv_bk03', 'HD-BK03-001', ?, 'ISSUED', ?, 0, ?, CURRENT_TIMESTAMP, 'usr_cashier')",
    )
    .bind(customerId, totalAmount, totalAmount)
    .run();
  await db
    .prepare("INSERT INTO work_shifts (id, code, cashier_id, status, opening_cash) VALUES ('sh_bk03', 'CA-BK03', 'usr_cashier', 'OPEN', 500000)")
    .run();
}

// Independent IPN cases must not initiate a new checkout on an invoice under review.
async function createCheckout(amount, suffix = "") {
  const invoiceId = "inv_bk03" + suffix;
  if (suffix) {
    await fixture.db.prepare(`INSERT INTO invoices
      (id, code, customer_id, status, table_amount, service_amount, total_amount, issued_at, created_by)
      SELECT ?, code || ?, customer_id, 'ISSUED', table_amount, service_amount, total_amount, issued_at, created_by
      FROM invoices WHERE id='inv_bk03'`).bind(invoiceId, suffix).run();
  }
  const res = await checkoutRoute.POST(
    createJsonRequest(
      "http://localhost:3000/api/payments/sepay/checkout",
      "POST",
      { invoiceId, ...(amount ? { amount } : {}) },
      fixture.cashierCookie,
    ),
  );
  assert.equal(res.status, 200);
  return (await res.json()).data.paymentRequest;
}

beforeEach(async () => {
  localD1 = process.env.BIDAFLOW_TEST_SEPAY_D1 === "1" ? await createLocalD1() : undefined;
  fixture = await setupTestEnvironment(localD1?.db);
  env.SEPAY_ENV = "sandbox";
  env.SEPAY_PUBLIC_BASE_URL = "https://staging.example.com";
  env.SEPAY_MERCHANT_ID = TEST_MERCHANT_ID;
  env.SEPAY_MERCHANT_SECRET = TEST_MERCHANT_SECRET;
  env.SEPAY_IPN_SECRET = PRIMARY_IPN_SECRET;
  env.SEPAY_IPN_SECRET_PREVIOUS = PREVIOUS_IPN_SECRET;
  env.SEPAY_IPN_HMAC_SECRET = PRIMARY_HMAC_SECRET;
  env.SEPAY_IPN_HMAC_SECRET_PREVIOUS = PREVIOUS_HMAC_SECRET;
  env.SEPAY_IPN_MAX_AGE_SECONDS = "300";
  env.SEPAY_PAYEE_ACCOUNT = TEST_PAYEE_ACCOUNT;
  env.SEPAY_PAYEE_BANK = TEST_PAYEE_BANK;
  env.SEPAY_AUTO_VERIFIED_APPROVED = "false";

  ipnRoute = await import("@/app/api/payments/sepay/ipn/route");
  checkoutRoute = await import("@/app/api/payments/sepay/checkout/route");
  fixturesMod = await import("@/lib/sepay-fixtures");
});

afterEach(async () => {
  for (const key of [
    "SEPAY_ENV",
    "SEPAY_PUBLIC_BASE_URL",
    "SEPAY_MERCHANT_ID",
    "SEPAY_MERCHANT_SECRET",
    "SEPAY_IPN_SECRET",
    "SEPAY_IPN_SECRET_PREVIOUS",
    "SEPAY_IPN_HMAC_SECRET",
    "SEPAY_IPN_HMAC_SECRET_PREVIOUS",
    "SEPAY_IPN_MAX_AGE_SECONDS",
    "SEPAY_PAYEE_ACCOUNT",
    "SEPAY_PAYEE_BANK",
    "SEPAY_AUTO_VERIFIED_APPROVED",
  ]) {
    delete env[key];
  }
  await localD1?.dispose();
});

describe("BK-RC-03: VietQR webhook security, HMAC raw-body, key rotation, replay, payee, and policy matrix", () => {
  test("verifies raw-body HMAC-SHA256 (hex & base64), rejects 1-byte raw body tamper with 401 and audit", async () => {
    await seedInvoice(fixture.db, 120000);
    const pr = await createCheckout();
    const payload = fixturesMod.createSePayOrderPaidPayload({
      orderCode: pr.orderCode,
      amount: 120000,
      merchantId: TEST_MERCHANT_ID,
      payeeAccount: "0123-4567-8901",
      payeeBank: TEST_PAYEE_BANK,
    });

    // Tamper raw body by 1 whitespace character after signing -> MUST reject 401 INVALID_SIGNATURE
    const signed = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: PRIMARY_IPN_SECRET,
      hmacSecret: PRIMARY_HMAC_SECRET,
      requestId: "req-tamper-1",
      payload,
    });
    const tamperedReq = new Request("https://staging.example.com/api/payments/sepay/ipn", {
      method: "POST",
      headers: signed.request.headers,
      body: `${signed.rawBody} `,
    });
    const tamperRes = await ipnRoute.POST(tamperedReq);
    assert.equal(tamperRes.status, 401);
    const tamperJson = await tamperRes.json();
    assert.equal(tamperJson.code, "INVALID_SIGNATURE");
    assert.equal(tamperJson.retryable, false);

    // Zero money credited, rejection audited + webhook event recorded without secrets
    const payCnt = await fixture.db.prepare("SELECT COUNT(*) n FROM payments").first();
    assert.equal(payCnt.n, 0);
    const rejectedAudit = await fixture.db.prepare("SELECT action, metadata_json FROM audit_logs WHERE action = 'SEPAY_IPN_REJECTED'").all();
    assert.equal(rejectedAudit.results.length, 1);
    assert.equal((rejectedAudit.results[0].metadata_json ?? "").includes(PRIMARY_HMAC_SECRET), false);
    const whRejected = await fixture.db.prepare("SELECT verification_status, outcome, http_status FROM payment_webhook_events WHERE provider_request_id = 'req-tamper-1'").first();
    assert.deepEqual({ ...whRejected }, { verification_status: "REJECTED_HMAC", outcome: "REJECTED", http_status: 401 });

    // Valid base64 HMAC settles cleanly without user session cookie
    const validB64 = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: PRIMARY_IPN_SECRET,
      hmacSecret: PRIMARY_HMAC_SECRET,
      hmacFormat: "base64",
      requestId: "req-valid-b64",
      payload,
    });
    assert.equal(validB64.request.headers.get("cookie"), null, "Webhook must work independently of user session");
    const okRes = await ipnRoute.POST(validB64.request);
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.status, "PAID");
    assert.equal(okJson.deduplicated, false);
    assert.equal(okJson.keySlot, "primary+hmac_primary");
    assert.equal(okJson.autoVerifiedMode, "SANDBOX_PENDING_APPROVAL");
  });

  test("supports zero-downtime key rotation on both secret key and HMAC secrets", async () => {
    await seedInvoice(fixture.db, 100000);
    const pr = await createCheckout();
    const payload = fixturesMod.createSePayOrderPaidPayload({
      orderCode: pr.orderCode,
      amount: 100000,
      merchantId: TEST_MERCHANT_ID,
      payeeAccount: TEST_PAYEE_ACCOUNT,
      payeeBank: TEST_PAYEE_BANK,
    });

    const rotated = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: PREVIOUS_IPN_SECRET,
      hmacSecret: PREVIOUS_HMAC_SECRET,
      requestId: "req-rotated-1",
      payload,
    });
    const res = await ipnRoute.POST(rotated.request);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.status, "PAID");
    assert.equal(json.keySlot, "previous+hmac_previous");

    const wh = await fixture.db.prepare("SELECT key_slot, outcome FROM payment_webhook_events WHERE provider_request_id = 'req-rotated-1'").first();
    assert.deepEqual({ ...wh }, { key_slot: "previous+hmac_previous", outcome: "SETTLED" });
  });

  test("enforces timestamp anti-replay window (rejects stale, future, and missing timestamps with 401)", async () => {
    await seedInvoice(fixture.db, 90000);
    const pr = await createCheckout();
    const nowSec = Math.floor(Date.now() / 1000);

    for (const [label, ts, expectedCode] of [
      ["stale", nowSec - 600, "STALE_TIMESTAMP"],
      ["future", nowSec + 600, "FUTURE_TIMESTAMP"],
    ]) {
      const payload = fixturesMod.createSePayOrderPaidPayload({
        orderCode: pr.orderCode,
        amount: 90000,
        timestamp: ts,
        merchantId: TEST_MERCHANT_ID,
        payeeAccount: TEST_PAYEE_ACCOUNT,
        payeeBank: TEST_PAYEE_BANK,
      });
      const built = await fixturesMod.buildSignedSePayWebhookRequest({
        secretKey: PRIMARY_IPN_SECRET,
        hmacSecret: PRIMARY_HMAC_SECRET,
        requestId: `req-ts-${label}`,
        payload,
      });
      const res = await ipnRoute.POST(built.request);
      assert.equal(res.status, 401, `${label} timestamp must be rejected`);
      assert.equal((await res.json()).code, expectedCode);
    }

    // Missing timestamp when SEPAY_IPN_MAX_AGE_SECONDS is active
    const noTsPayload = fixturesMod.createSePayOrderPaidPayload({
      orderCode: pr.orderCode,
      amount: 90000,
      merchantId: TEST_MERCHANT_ID,
      payeeAccount: TEST_PAYEE_ACCOUNT,
      payeeBank: TEST_PAYEE_BANK,
    });
    delete noTsPayload.timestamp;
    const missingTs = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: PRIMARY_IPN_SECRET,
      hmacSecret: PRIMARY_HMAC_SECRET,
      requestId: "req-ts-missing",
      payload: noTsPayload,
    });
    const missingRes = await ipnRoute.POST(missingTs.request);
    assert.equal(missingRes.status, 401);
    assert.equal((await missingRes.json()).code, "MISSING_TIMESTAMP");

    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 0);
    assert.equal((await fixture.db.prepare("SELECT status FROM invoices WHERE id='inv_bk03'").first()).status, "ISSUED");
  });

  test("enforces merchant identity and payee account/bank verification -> REVIEW on mismatch", async () => {
    await seedInvoice(fixture.db, 150000);

    const cases = [
      {
        requestId: "req-bad-merchant",
        overrides: { merchantId: "SP-WRONG-MERCHANT", payeeAccount: TEST_PAYEE_ACCOUNT, payeeBank: TEST_PAYEE_BANK },
        expectedReason: "MERCHANT_MISMATCH",
      },
      {
        requestId: "req-bad-payee",
        overrides: { merchantId: TEST_MERCHANT_ID, payeeAccount: "999999999999", payeeBank: TEST_PAYEE_BANK },
        expectedReason: "PAYEE_MISMATCH",
      },
      {
        requestId: "req-bad-bank",
        overrides: { merchantId: TEST_MERCHANT_ID, payeeAccount: TEST_PAYEE_ACCOUNT, payeeBank: "VCB" },
        expectedReason: "PAYEE_BANK_MISMATCH",
      },
    ];

    for (const [index, tc] of cases.entries()) {
      // Finish each REVIEW case before checkout can reuse a pending order.
      const pr = await createCheckout(50000, index ? `-${index}` : "");
      const payload = fixturesMod.createSePayOrderPaidPayload({
        orderCode: pr.orderCode,
        amount: 50000,
        ...tc.overrides,
      });
      const built = await fixturesMod.buildSignedSePayWebhookRequest({
        secretKey: PRIMARY_IPN_SECRET,
        hmacSecret: PRIMARY_HMAC_SECRET,
        requestId: tc.requestId,
        payload,
      });
      const res = await ipnRoute.POST(built.request);
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.status, "REVIEW");
      assert.equal(json.reason, tc.expectedReason);
    }

    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 0);
    assert.equal((await fixture.db.prepare("SELECT status FROM invoices WHERE id='inv_bk03'").first()).status, "ISSUED");
  });

  test("classifies underpay and overpay distinctly as REVIEW without crediting ledger", async () => {
    await seedInvoice(fixture.db, 100000);
    const prUnder = await createCheckout(100000);

    const underBuilt = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: PRIMARY_IPN_SECRET,
      hmacSecret: PRIMARY_HMAC_SECRET,
      requestId: "req-underpay",
      payload: fixturesMod.createSePayOrderPaidPayload({
        orderCode: prUnder.orderCode,
        amount: 80000,
        merchantId: TEST_MERCHANT_ID,
        payeeAccount: TEST_PAYEE_ACCOUNT,
        payeeBank: TEST_PAYEE_BANK,
      }),
    });
    const underJson = await (await ipnRoute.POST(underBuilt.request)).json();
    assert.equal(underJson.status, "REVIEW");
    assert.equal(underJson.reason, "AMOUNT_MISMATCH");
    assert.equal(underJson.mismatchType, "UNDERPAY");
    assert.equal(underJson.deltaAmount, -20000);

    const prOver = await createCheckout(100000, "-Over");
    const overBuilt = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: PRIMARY_IPN_SECRET,
      hmacSecret: PRIMARY_HMAC_SECRET,
      requestId: "req-overpay",
      payload: fixturesMod.createSePayOrderPaidPayload({
        orderCode: prOver.orderCode,
        amount: 130000,
        merchantId: TEST_MERCHANT_ID,
        payeeAccount: TEST_PAYEE_ACCOUNT,
        payeeBank: TEST_PAYEE_BANK,
      }),
    });
    const overJson = await (await ipnRoute.POST(overBuilt.request)).json();
    assert.equal(overJson.status, "REVIEW");
    assert.equal(overJson.reason, "AMOUNT_MISMATCH");
    assert.equal(overJson.mismatchType, "OVERPAY");
    assert.equal(overJson.deltaAmount, 30000);

    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 0);
  });

  test("handles late callback after expiry, out-of-order cancel after PAID, and cancelled invoice per policy", async () => {
    await seedInvoice(fixture.db, 120000);

    // 1. Late callback on expired PENDING payment request -> REVIEW (LATE_AFTER_EXPIRY)
    const prExpired = await createCheckout(60000);
    await fixture.db
      .prepare("UPDATE payment_requests SET expires_at = ? WHERE id = ?")
      .bind(new Date(Date.now() - 60_000).toISOString(), prExpired.id)
      .run();
    const lateReq = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: PRIMARY_IPN_SECRET,
      hmacSecret: PRIMARY_HMAC_SECRET,
      requestId: "req-late-expiry",
      payload: fixturesMod.createSePayOrderPaidPayload({
        orderCode: prExpired.orderCode,
        amount: 60000,
        merchantId: TEST_MERCHANT_ID,
        payeeAccount: TEST_PAYEE_ACCOUNT,
        payeeBank: TEST_PAYEE_BANK,
      }),
    });
    const lateJson = await (await ipnRoute.POST(lateReq.request)).json();
    assert.equal(lateJson.status, "REVIEW");
    assert.equal(lateJson.reason, "LATE_AFTER_EXPIRY");

    // 2. Valid settlement followed by out-of-order ORDER_CANCELLED -> stays PAID, audits OUT_OF_ORDER
    const prLive = await createCheckout(120000, "-Live");
    const liveReq = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: PRIMARY_IPN_SECRET,
      hmacSecret: PRIMARY_HMAC_SECRET,
      requestId: "req-live-paid",
      payload: fixturesMod.createSePayOrderPaidPayload({
        orderCode: prLive.orderCode,
        amount: 120000,
        transactionId: "tx-live-120k",
        merchantId: TEST_MERCHANT_ID,
        payeeAccount: TEST_PAYEE_ACCOUNT,
        payeeBank: TEST_PAYEE_BANK,
      }),
    });
    const liveJson = await (await ipnRoute.POST(liveReq.request)).json();
    assert.equal(liveJson.status, "PAID");
    assert.equal(liveJson.invoiceStatus, "PAID");

    const oooCancelReq = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: PRIMARY_IPN_SECRET,
      hmacSecret: PRIMARY_HMAC_SECRET,
      requestId: "req-ooo-cancel",
      payload: {
        timestamp: Math.floor(Date.now() / 1000),
        notification_type: "ORDER_CANCELLED",
        order: { order_invoice_number: prLive.orderCode },
      },
    });
    const oooJson = await (await ipnRoute.POST(oooCancelReq.request)).json();
    assert.equal(oooJson.status, "PAID");
    assert.equal(oooJson.outOfOrder, true);
    assert.equal((await fixture.db.prepare("SELECT status FROM payment_requests WHERE id = ?").bind(prLive.id).first()).status, "PAID");
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action = 'SEPAY_IPN_OUT_OF_ORDER'").first()).n, 1);

    // 3. Deduplicate replay by identical provider_request_id without extra writes
    const dupReq = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: PRIMARY_IPN_SECRET,
      hmacSecret: PRIMARY_HMAC_SECRET,
      requestId: "req-live-paid",
      payload: fixturesMod.createSePayOrderPaidPayload({
        orderCode: prLive.orderCode,
        amount: 120000,
        transactionId: "tx-live-120k",
        merchantId: TEST_MERCHANT_ID,
        payeeAccount: TEST_PAYEE_ACCOUNT,
        payeeBank: TEST_PAYEE_BANK,
      }),
    });
    const dupJson = await (await ipnRoute.POST(dupReq.request)).json();
    assert.equal(dupJson.deduplicated, true);
    assert.equal(dupJson.duplicateRequestId, true);
    assert.equal(dupJson.paymentId, liveJson.paymentId);
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 1);
    assert.equal((await fixture.db.prepare("SELECT points FROM memberships WHERE id='mem_bk03'").first()).points, 12);
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM shift_cash_movements").first()).n, 0);
  });

  test("handles 5 concurrent valid signed callbacks atomically -> exactly 1 payment, 1 loyalty, 0 cash drawer", async () => {
    await seedInvoice(fixture.db, 100000);
    const pr = await createCheckout(100000);
    const payload = fixturesMod.createSePayOrderPaidPayload({
      orderCode: pr.orderCode,
      amount: 100000,
      transactionId: "tx-conc-bk03",
      merchantId: TEST_MERCHANT_ID,
      payeeAccount: TEST_PAYEE_ACCOUNT,
      payeeBank: TEST_PAYEE_BANK,
    });

    const requests = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        fixturesMod.buildSignedSePayWebhookRequest({
          secretKey: PRIMARY_IPN_SECRET,
          hmacSecret: PRIMARY_HMAC_SECRET,
          requestId: `req-conc-${idx}`,
          payload,
        }),
      ),
    );
    const responses = await Promise.all(requests.map((item) => ipnRoute.POST(item.request)));
    const bodies = await Promise.all(responses.map((res) => {
      assert.equal(res.status, 200);
      return res.json();
    }));

    assert.equal(bodies.filter((b) => b.status === "PAID" && b.deduplicated === false).length, 1);
    assert.equal(bodies.filter((b) => b.status === "PAID" && b.deduplicated === true).length, 4);
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM payments WHERE invoice_id='inv_bk03'").first()).n, 1);
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM loyalty_transactions WHERE reference_id='inv_bk03'").first()).n, 1);
    assert.equal((await fixture.db.prepare("SELECT points FROM memberships WHERE id='mem_bk03'").first()).points, 10);
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM shift_cash_movements").first()).n, 0);
  });

  test("enforces DB unique index on external references, redacts evidence, and distinguishes payment channel labels", async () => {
    await seedInvoice(fixture.db, 100000);
    await fixture.db
      .prepare(
        "INSERT INTO payments (id, invoice_id, method, amount, requested_amount, reference, idempotency_key, received_by) VALUES ('p_ref_1', 'inv_bk03', 'BANK_TRANSFER', 50000, 50000, 'TX-UNIQ-01', 'k-ref-1', 'usr_cashier')",
      )
      .run();

    await assert.rejects(
      fixture.db
        .prepare(
          "INSERT INTO payments (id, invoice_id, method, amount, requested_amount, reference, idempotency_key, received_by) VALUES ('p_ref_2', 'inv_bk03', 'EWALLET', 50000, 50000, '  tx-uniq-01 ', 'k-ref-2', 'usr_cashier')",
        )
        .run(),
      /UNIQUE constraint failed/i,
    );

    const redacted = fixturesMod.redactProviderEvidence(
      {
        headers: { "x-secret-key": PRIMARY_IPN_SECRET, "x-sepay-signature": "sha256=abc123" },
        transaction: { account_number: TEST_PAYEE_ACCOUNT, id: "tx-1" },
        note: `contains ${PRIMARY_HMAC_SECRET}`,
      },
      [PRIMARY_IPN_SECRET, PRIMARY_HMAC_SECRET, TEST_PAYEE_ACCOUNT],
    );
    const text = JSON.stringify(redacted);
    assert.equal(text.includes(PRIMARY_IPN_SECRET), false);
    assert.equal(text.includes(PRIMARY_HMAC_SECRET), false);
    assert.equal(text.includes(TEST_PAYEE_ACCOUNT), false);
    assert.equal(text.includes("sha256=abc123"), false);

    assert.equal(paymentChannelLabel("CASH"), "Thu tiền mặt tại quầy");
    assert.equal(paymentChannelLabel("BANK_TRANSFER", "pay-inv1-uuid"), "Xác nhận thủ công bên ngoài");
    assert.equal(paymentChannelLabel("BANK_TRANSFER", "sepay-ipn-payreq_123"), "SePay VietQR (IPN)");
  });

  test("P1 gate: SEPAY_ENV=production fails closed to REVIEW when SEPAY_AUTO_VERIFIED_APPROVED is false/unset, and settles only when true", async () => {
    await seedInvoice(fixture.db, 110000);
    env.SEPAY_ENV = "production";
    env.SEPAY_AUTO_VERIFIED_APPROVED = "true";
    const prBlocked = await createCheckout(110000);
    env.SEPAY_AUTO_VERIFIED_APPROVED = "false";
    const blockedPayload = fixturesMod.createSePayOrderPaidPayload({
      orderCode: prBlocked.orderCode,
      amount: 110000,
      transactionId: "tx-prod-blocked-1",
      merchantId: TEST_MERCHANT_ID,
      payeeAccount: TEST_PAYEE_ACCOUNT,
      payeeBank: TEST_PAYEE_BANK,
    });
    const blockedReq = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: PRIMARY_IPN_SECRET,
      hmacSecret: PRIMARY_HMAC_SECRET,
      requestId: "req-prod-blocked-1",
      payload: blockedPayload,
    });
    const blockedRes = await ipnRoute.POST(blockedReq.request);
    assert.equal(blockedRes.status, 200);
    const blockedJson = await blockedRes.json();
    assert.equal(blockedJson.status, "REVIEW");
    assert.equal(blockedJson.reason, "AUTO_VERIFIED_NOT_APPROVED");
    assert.equal(blockedJson.autoVerifiedMode, "PRODUCTION_BLOCKED_PENDING_APPROVAL");

    // Zero payments, zero loyalty, invoice remains ISSUED
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 0);
    assert.equal((await fixture.db.prepare("SELECT status FROM invoices WHERE id='inv_bk03'").first()).status, "ISSUED");
    assert.equal((await fixture.db.prepare("SELECT status, mismatch_reason FROM payment_requests WHERE id=?").bind(prBlocked.id).first()).mismatch_reason, "AUTO_VERIFIED_NOT_APPROVED");

    // Also fails closed when SEPAY_AUTO_VERIFIED_APPROVED is unset
    env.SEPAY_AUTO_VERIFIED_APPROVED = "true";
    const prUnset = await createCheckout(110000, "-Unset");
    delete env.SEPAY_AUTO_VERIFIED_APPROVED;
    const unsetReq = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: PRIMARY_IPN_SECRET,
      hmacSecret: PRIMARY_HMAC_SECRET,
      requestId: "req-prod-unset-1",
      payload: fixturesMod.createSePayOrderPaidPayload({
        orderCode: prUnset.orderCode,
        amount: 110000,
        transactionId: "tx-prod-unset-1",
        merchantId: TEST_MERCHANT_ID,
        payeeAccount: TEST_PAYEE_ACCOUNT,
        payeeBank: TEST_PAYEE_BANK,
      }),
    });
    assert.equal((await (await ipnRoute.POST(unsetReq.request)).json()).reason, "AUTO_VERIFIED_NOT_APPROVED");
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 0);

    // Once stakeholder approval sets SEPAY_AUTO_VERIFIED_APPROVED=true, production settlement succeeds
    env.SEPAY_AUTO_VERIFIED_APPROVED = "true";
    const prApproved = await createCheckout(110000, "-Approved");
    const approvedReq = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: PRIMARY_IPN_SECRET,
      hmacSecret: PRIMARY_HMAC_SECRET,
      requestId: "req-prod-approved-1",
      payload: fixturesMod.createSePayOrderPaidPayload({
        orderCode: prApproved.orderCode,
        amount: 110000,
        transactionId: "tx-prod-approved-1",
        merchantId: TEST_MERCHANT_ID,
        payeeAccount: TEST_PAYEE_ACCOUNT,
        payeeBank: TEST_PAYEE_BANK,
      }),
    });
    const approvedJson = await (await ipnRoute.POST(approvedReq.request)).json();
    assert.equal(approvedJson.status, "PAID");
    assert.equal(approvedJson.autoVerifiedMode, "AUTO_VERIFIED");
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM payments").first()).n, 1);
  });

  test("P1 fix: rejected request ID does not block or drop the subsequent verified SETTLED reconciliation event", async () => {
    await seedInvoice(fixture.db, 100000);
    const pr = await createCheckout(100000);
    const sharedRequestId = "req-poison-shared-001";
    const payload = fixturesMod.createSePayOrderPaidPayload({
      orderCode: pr.orderCode,
      amount: 100000,
      transactionId: "tx-poison-001",
      merchantId: TEST_MERCHANT_ID,
      payeeAccount: TEST_PAYEE_ACCOUNT,
      payeeBank: TEST_PAYEE_BANK,
    });

    // 1. Forged secret attempt with sharedRequestId -> 401 REJECTED_AUTH
    const forgedReq = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: "wrong-forged-secret",
      hmacSecret: PRIMARY_HMAC_SECRET,
      requestId: sharedRequestId,
      payload,
    });
    const forgedRes = await ipnRoute.POST(forgedReq.request);
    assert.equal(forgedRes.status, 401);

    // 2. Legitimate signed callback reusing the exact same sharedRequestId -> 200 PAID + SETTLED event persisted!
    const validReq = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: PRIMARY_IPN_SECRET,
      hmacSecret: PRIMARY_HMAC_SECRET,
      requestId: sharedRequestId,
      payload,
    });
    const validRes = await ipnRoute.POST(validReq.request);
    assert.equal(validRes.status, 200);
    const validJson = await validRes.json();
    assert.equal(validJson.status, "PAID");
    assert.equal(validJson.deduplicated, false);

    // Must have BOTH: 1 payment, 1 REJECTED security event, AND 1 VERIFIED SETTLED reconciliation event
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM payments WHERE invoice_id='inv_bk03'").first()).n, 1);
    const events = await fixture.db
      .prepare("SELECT verification_status, outcome FROM payment_webhook_events WHERE provider_request_id = ? ORDER BY outcome ASC")
      .bind(sharedRequestId)
      .all();
    assert.deepEqual(
      events.results.map((r) => ({ verification_status: r.verification_status, outcome: r.outcome })),
      [
        { verification_status: "REJECTED_AUTH", outcome: "REJECTED" },
        { verification_status: "VERIFIED", outcome: "SETTLED" },
      ],
    );

    // 3. Subsequent replay of sharedRequestId deduplicates cleanly without extra payment or SETTLED row
    const replayReq = await fixturesMod.buildSignedSePayWebhookRequest({
      secretKey: PRIMARY_IPN_SECRET,
      hmacSecret: PRIMARY_HMAC_SECRET,
      requestId: sharedRequestId,
      payload,
    });
    const replayJson = await (await ipnRoute.POST(replayReq.request)).json();
    assert.equal(replayJson.deduplicated, true);
    assert.equal(replayJson.duplicateRequestId, true);
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM payments WHERE invoice_id='inv_bk03'").first()).n, 1);
    assert.equal((await fixture.db.prepare("SELECT COUNT(*) n FROM payment_webhook_events WHERE provider_request_id = ? AND outcome = 'SETTLED'").bind(sharedRequestId).first()).n, 1);
  });

  test("P1 preflight & upgrade: detects duplicate external references before migration 0006 and upgrades cleanly from 0005", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { DatabaseSync } = await import("node:sqlite");
    const { checkDuplicateExternalReferencesSqlite } = await import("../scripts/preflight-bk-rc-03-migration.mjs");

    const db = new DatabaseSync(":memory:");
    try {
      db.exec("PRAGMA foreign_keys = ON;");
      const migrationDir = path.resolve(process.cwd(), "drizzle");
      for (const file of fs.readdirSync(migrationDir).filter((n) => /^000[0-5]_.*\.sql$/.test(n)).sort()) {
        db.exec(fs.readFileSync(path.join(migrationDir, file), "utf8"));
      }
      db.exec(`
        INSERT INTO roles (id, code, name, is_system) VALUES ('r1', 'CASHIER', 'Thu ngân', 1);
        INSERT INTO users (id, email, username, full_name, password_hash, password_salt, role_id, status)
          VALUES ('u1', 'u1@test.local', 'u1', 'User 1', 'h', 's', 'r1', 'ACTIVE');
        INSERT INTO invoices (id, code, status, total_amount, created_by) VALUES ('i1', 'HD-1', 'PAID', 100000, 'u1');
        INSERT INTO payments (id, invoice_id, method, amount, reference, idempotency_key, received_by)
          VALUES ('p1', 'i1', 'BANK_TRANSFER', 50000, 'FT-DUP-001', 'k1', 'u1');
        INSERT INTO payments (id, invoice_id, method, amount, reference, idempotency_key, received_by)
          VALUES ('p2', 'i1', 'CARD', 50000, '  ft-dup-001 ', 'k2', 'u1');
      `);

      // Preflight MUST fail closed when duplicates exist
      const dirty = checkDuplicateExternalReferencesSqlite(db);
      assert.equal(dirty.ok, false);
      assert.equal(dirty.duplicateGroups.length, 1);
      assert.equal(dirty.duplicateGroups[0].normalizedRef, "ft-dup-001");
      assert.deepEqual(dirty.duplicateGroups[0].paymentIds.sort(), ["p1", "p2"]);

      // Remediate duplicate reference, re-run preflight -> clean -> upgrade 0006 succeeds with 0 data loss
      db.exec("UPDATE payments SET reference = 'FT-UNIQUE-002' WHERE id = 'p2';");
      const clean = checkDuplicateExternalReferencesSqlite(db);
      assert.equal(clean.ok, true);

      db.exec(fs.readFileSync(path.join(migrationDir, "0006_webhook_reconciliation_safety.sql"), "utf8"));
      assert.equal(db.prepare("PRAGMA integrity_check;").get().integrity_check, "ok");
      assert.equal(db.prepare("PRAGMA foreign_key_check;").all().length, 0);
      assert.equal(db.prepare("SELECT SUM(amount) s FROM payments").get().s, 100000);
    } finally {
      db.close();
    }
  });
});
