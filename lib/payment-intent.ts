import type { PAYMENT_METHODS } from "@/lib/action-contract";
import { ApiRequestError } from "@/lib/live-sync";

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export type PaymentDraft = {
  invoiceId: string;
  method: PaymentMethod;
  amount: number;
  reference: string | null;
};

export type PaymentAttemptState = {
  invoiceId: string;
  key: string;
  lockedFingerprint: string | null;
  uncertain: boolean;
  attemptCount: number;
};

/** Generates a bounded idempotency key unique to one intended payment capture. */
export function createPaymentIdempotencyKey(invoiceId: string): string {
  const randomPart = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `pay-${invoiceId}-${randomPart}`.slice(0, 128);
}

/** Builds a canonical fingerprint for the invoice, method, amount, and trimmed reference. */
export function paymentDraftFingerprint(draft: PaymentDraft): string {
  return `${draft.invoiceId}|${draft.method}|${draft.amount}|${(draft.reference ?? "").trim()}`;
}

export function createInitialPaymentAttempt(invoiceId: string): PaymentAttemptState {
  return {
    invoiceId,
    key: createPaymentIdempotencyKey(invoiceId),
    lockedFingerprint: null,
    uncertain: false,
    attemptCount: 0,
  };
}

/**
 * Reuses the active idempotency key across retries of the same payment intent (or while
 * the previous outcome is uncertain), and rotates to a fresh key only when the cashier
 * changes the payment draft after a definitive non-uncertain rejection.
 */
export function preparePaymentSubmission(
  state: PaymentAttemptState,
  draft: PaymentDraft,
): PaymentAttemptState {
  const fp = paymentDraftFingerprint(draft);
  if (state.invoiceId !== draft.invoiceId) {
    return {
      invoiceId: draft.invoiceId,
      key: createPaymentIdempotencyKey(draft.invoiceId),
      lockedFingerprint: fp,
      uncertain: false,
      attemptCount: 1,
    };
  }
  if (state.lockedFingerprint !== null && state.lockedFingerprint !== fp && !state.uncertain) {
    return {
      invoiceId: draft.invoiceId,
      key: createPaymentIdempotencyKey(draft.invoiceId),
      lockedFingerprint: fp,
      uncertain: false,
      attemptCount: 1,
    };
  }
  return {
    invoiceId: state.invoiceId,
    key: state.key,
    lockedFingerprint: fp,
    uncertain: state.uncertain,
    attemptCount: state.attemptCount + 1,
  };
}

export function markPaymentOutcomeUncertain(
  state: PaymentAttemptState,
  uncertain: boolean,
): PaymentAttemptState {
  return {
    ...state,
    uncertain,
  };
}

/**
 * Returns true when an error leaves the server commit state ambiguous (network drop,
 * timeout, abort, rate limit, or 5xx response) so the UI must keep the idempotency key
 * and resync the invoice balance from the server.
 */
export function isUncertainPaymentError(error: unknown): boolean {
  if (
    (typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  ) {
    return true;
  }
  if (error instanceof ApiRequestError) {
    // Checkout emits this only before any payment mutation and with no prior
    // payment request under this idempotency key. Other 503s remain uncertain.
    if (error.status === 503 && error.code === "SEPAY_NOT_CONFIGURED") return false;
    return error.status >= 500 || error.status === 408 || error.status === 429;
  }
  if (error instanceof TypeError) {
    return true;
  }
  if (error instanceof Error) {
    return /network|fetch|timeout|failed to fetch|load failed|connection/i.test(error.message);
  }
  return false;
}

export function isExternalManualMethod(method: string): boolean {
  return method === "BANK_TRANSFER" || method === "CARD" || method === "EWALLET";
}

export function paymentChannelLabel(method: string, idempotencyKey?: string | null, source?: string | null): string {
  if (method === "CASH") return "Thu tiền mặt tại quầy";
  if (typeof idempotencyKey === "string" && idempotencyKey.startsWith("sepay-ipn-")) {
    if (source === "PROVIDER_API") return "SePay VietQR (đối soát API)";
    if (source === "UNKNOWN") return "SePay VietQR";
    return "SePay VietQR (IPN)";
  }
  return "Xác nhận thủ công bên ngoài";
}
