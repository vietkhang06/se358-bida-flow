import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { ApiRequestError } from "../lib/live-sync.ts";
import {
  createInitialPaymentAttempt,
  createPaymentIdempotencyKey,
  isExternalManualMethod,
  isUncertainPaymentError,
  markPaymentOutcomeUncertain,
  paymentChannelLabel,
  paymentDraftFingerprint,
  preparePaymentSubmission,
} from "../lib/payment-intent.ts";

describe("BF-READY-05 / BF-READY-06: Client payment intent idempotency & channel helpers", () => {
  test("createPaymentIdempotencyKey generates unique bounded keys per attempt", () => {
    const k1 = createPaymentIdempotencyKey("inv_123");
    const k2 = createPaymentIdempotencyKey("inv_123");
    assert.ok(k1.startsWith("pay-inv_123-"));
    assert.ok(k1.length > 12 && k1.length <= 128);
    assert.notEqual(k1, k2);
  });

  test("reuses exact idempotencyKey when retrying the same draft or while uncertain", () => {
    const initial = createInitialPaymentAttempt("inv_1");
    const draft = { invoiceId: "inv_1", method: "BANK_TRANSFER", amount: 120000, reference: " FT001 " };

    const first = preparePaymentSubmission(initial, draft);
    assert.equal(first.key, initial.key);
    assert.equal(first.attemptCount, 1);
    assert.equal(first.lockedFingerprint, paymentDraftFingerprint(draft));

    // Retrying with identical payload reuses exact same key
    const retry = preparePaymentSubmission(first, { ...draft, reference: "FT001" });
    assert.equal(retry.key, initial.key);
    assert.equal(retry.attemptCount, 2);

    // Uncertain outcome preserves key even if UI state attempts another submission
    const uncertain = markPaymentOutcomeUncertain(retry, true);
    const retryAfterNetworkDrop = preparePaymentSubmission(uncertain, { ...draft, amount: 80000 });
    assert.equal(retryAfterNetworkDrop.key, initial.key);
    assert.equal(retryAfterNetworkDrop.uncertain, true);
  });

  test("rotates key when draft changes after a definitive (non-uncertain) rejection or invoice switches", () => {
    const initial = createInitialPaymentAttempt("inv_1");
    const first = preparePaymentSubmission(initial, {
      invoiceId: "inv_1",
      method: "BANK_TRANSFER",
      amount: 120000,
      reference: "FT001",
    });

    // User fixes amount after a 400 validation error (uncertain = false) -> fresh key
    const edited = preparePaymentSubmission(first, {
      invoiceId: "inv_1",
      method: "BANK_TRANSFER",
      amount: 100000,
      reference: "FT001",
    });
    assert.notEqual(edited.key, first.key);
    assert.equal(edited.attemptCount, 1);

    // Switching to another invoice -> fresh key
    const switched = preparePaymentSubmission(edited, {
      invoiceId: "inv_2",
      method: "CASH",
      amount: 50000,
      reference: null,
    });
    assert.notEqual(switched.key, edited.key);
    assert.equal(switched.invoiceId, "inv_2");
  });

  test("classifies uncertain network/5xx errors separately from deterministic 4xx rejections", () => {
    assert.equal(isUncertainPaymentError(new TypeError("Failed to fetch")), true);
    assert.equal(isUncertainPaymentError(new DOMException("Aborted", "AbortError")), true);
    assert.equal(isUncertainPaymentError(new ApiRequestError("Bad Gateway", 502)), true);
    assert.equal(isUncertainPaymentError(new ApiRequestError("Timeout", 408)), true);
    assert.equal(isUncertainPaymentError(new ApiRequestError("Too Many Requests", 429)), true);

    assert.equal(isUncertainPaymentError(new ApiRequestError("Số tiền thanh toán không hợp lệ.", 400)), false);
    assert.equal(isUncertainPaymentError(new ApiRequestError("Forbidden", 403)), false);
    assert.equal(isUncertainPaymentError(new ApiRequestError("Conflict", 409)), false);
  });

  test("distinguishes counter cash from manual external channels", () => {
    assert.equal(isExternalManualMethod("CASH"), false);
    assert.equal(paymentChannelLabel("CASH"), "Thu tiền mặt tại quầy");
    for (const method of ["BANK_TRANSFER", "CARD", "EWALLET"]) {
      assert.equal(isExternalManualMethod(method), true);
      assert.equal(paymentChannelLabel(method), "Xác nhận thủ công bên ngoài");
    }
  });
});

 test("configuration rejection unlocks a fresh attempt, while prior-request and network failures preserve it", () => {
  assert.equal(isUncertainPaymentError(new ApiRequestError("Unavailable", 503, "SEPAY_NOT_CONFIGURED")), false);
  assert.equal(isUncertainPaymentError(new ApiRequestError("Unavailable", 503, "SEPAY_RECONCILIATION_REQUIRED")), true);
  assert.equal(isUncertainPaymentError(new ApiRequestError("Unavailable", 503)), true);
  assert.equal(isUncertainPaymentError(new TypeError("Failed to fetch")), true);
});

test("provider reconciliation shares the IPN key but has a distinct receipt label", () => {
  assert.equal(paymentChannelLabel("BANK_TRANSFER", "sepay-ipn-req1", "PROVIDER_API"), "SePay VietQR (đối soát API)");
  assert.equal(paymentChannelLabel("BANK_TRANSFER", "sepay-ipn-req2", "IPN"), "SePay VietQR (IPN)");
  assert.equal(paymentChannelLabel("BANK_TRANSFER", "sepay-ipn-req3", "UNKNOWN"), "SePay VietQR");
});
