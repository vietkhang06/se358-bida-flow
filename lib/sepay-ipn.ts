import { effectiveSettings } from "@/lib/payment-settings";
import { audit, auditStatement, getRawDb, id, queryOne } from "@/lib/server";
import {
  normalizeAccountNumber,
  parseSePayIpnPayload,
  sha256HexString,
  timingSafeEqualString,
  verifyRawBodyHmacWithRotation,
  verifySecretKeyWithRotation,
} from "@/lib/sepay";

type PaymentRequestRow = {
  id: string;
  invoice_id: string;
  order_code: string;
  expected_amount: number;
  currency: string;
  status: string;
  idempotency_key: string;
  provider_order_id: string | null;
  provider_transaction_id: string | null;
  created_by: string;
  expires_at: string;
};

type WebhookVerificationStatus =
  | "VERIFIED"
  | "REJECTED_AUTH"
  | "REJECTED_HMAC"
  | "REJECTED_TIMESTAMP"
  | "REJECTED_PAYLOAD"
  | "NOT_CONFIGURED";

type WebhookOutcome =
  | "SETTLED"
  | "DEDUPLICATED"
  | "REVIEW"
  | "UNMATCHED"
  | "NON_PAID"
  | "OUT_OF_ORDER"
  | "REJECTED";

const MAX_IPN_BODY_BYTES = 256 * 1024;
const MAX_FUTURE_SKEW_SECONDS = 300;
const DEFAULT_HEADER_TIMESTAMP_MAX_AGE_SECONDS = 300;

// Dùng cùng tiêu chí cho replay và bảo vệ PAID khi đối soát dữ liệu cũ.
const matchingPayment = `
  SELECT p.id FROM payments p
  WHERE p.idempotency_key = 'sepay-ipn-' || payment_requests.id
    AND p.invoice_id = payment_requests.invoice_id
    AND p.method = 'BANK_TRANSFER'
    AND p.amount = payment_requests.expected_amount
    AND p.requested_amount = payment_requests.expected_amount
    AND p.received_by = payment_requests.created_by
    AND p.reference = substr(COALESCE(payment_requests.provider_transaction_id,
                                     payment_requests.provider_order_id, payment_requests.order_code), 1, 80)`;

export type SePayIpnResult = {
  statusCode: number;
  body: Record<string, unknown>;
};

type WebhookEventRecord = {
  providerRequestId?: string | null;
  providerTransactionId?: string | null;
  orderCode?: string | null;
  paymentRequestId?: string | null;
  invoiceId?: string | null;
  notificationType?: string | null;
  verificationStatus: WebhookVerificationStatus;
  outcome: WebhookOutcome;
  reason?: string | null;
  httpStatus: number;
  receivedAmount?: number | null;
  currency?: string | null;
  keySlot?: string | null;
  payloadSha256?: string | null;
};

function webhookEventStatement(record: WebhookEventRecord, guardSql?: string, guardBindings: unknown[] = []) {
  const eventId = id("wh");
  const baseValues = [
    eventId,
    record.providerRequestId ?? null,
    record.providerTransactionId ?? null,
    record.orderCode ?? null,
    record.paymentRequestId ?? null,
    record.invoiceId ?? null,
    record.notificationType ?? null,
    record.verificationStatus,
    record.outcome,
    record.reason ?? null,
    record.httpStatus,
    record.receivedAmount ?? null,
    record.currency ?? null,
    record.keySlot ?? null,
    record.payloadSha256 ?? null,
  ];
  if (guardSql) {
    return getRawDb()
      .prepare(
        `INSERT OR IGNORE INTO payment_webhook_events
         (id, provider, provider_request_id, provider_transaction_id, order_code, payment_request_id, invoice_id,
          notification_type, verification_status, outcome, reason, http_status, received_amount, currency, key_slot, payload_sha256)
         SELECT ?, 'SEPAY', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE ${guardSql}`,
      )
      .bind(...baseValues, ...guardBindings);
  }
  return getRawDb()
    .prepare(
      `INSERT OR IGNORE INTO payment_webhook_events
       (id, provider, provider_request_id, provider_transaction_id, order_code, payment_request_id, invoice_id,
        notification_type, verification_status, outcome, reason, http_status, received_amount, currency, key_slot, payload_sha256)
       VALUES (?, 'SEPAY', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(...baseValues);
}

/** Persists a redacted reconciliation webhook event without masking rejected HTTP responses. */
async function safeRecordWebhookEvent(record: WebhookEventRecord): Promise<void> {
  try {
    await webhookEventStatement(record).run();
  } catch {
    // Do not mask 401/400/200 webhook responses if a diagnostic event log fails on non-settlement paths.
  }
}

async function safeAuditRejected(
  request: Request,
  reason: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  try {
    await audit(
      request,
      null,
      "SEPAY_IPN_REJECTED",
      "PAYMENT_WEBHOOK",
      null,
      `Từ chối IPN SePay: ${reason}`,
      { reason, ...metadata },
    );
  } catch {
    // Never turn a 401/400 rejection into a 500 because of diagnostic audit failure.
  }
}

async function readBoundedRawBody(request: Request, maxBytes = MAX_IPN_BODY_BYTES): Promise<{ ok: true; text: string } | { ok: false }> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false };
    }
  }
  if (!request.body) {
    return { ok: true, text: "" };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return { ok: false };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

function readHeaderRequestId(request: Request): string | null {
  const raw = request.headers.get("x-sepay-request-id") ?? request.headers.get("x-request-id") ?? "";
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, 128) : null;
}

function parseTimestampSeconds(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const num = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num <= 0) return null;
  const floored = Math.floor(num);
  return floored > 1_000_000_000_000 ? Math.floor(floored / 1000) : floored;
}

async function markPaymentRequestReview(
  request: Request,
  pr: PaymentRequestRow,
  reason: string,
  extra: Record<string, unknown>,
  eventMeta: {
    providerRequestId: string | null;
    providerTransactionId: string | null;
    notificationType: string;
    receivedAmount: number | null;
    currency: string | null;
    keySlot: string;
    payloadSha256: string;
  },
) {
  await getRawDb()
    .prepare(
      `UPDATE payment_requests
       SET status = 'REVIEW', mismatch_reason = ?, paid_at = NULL, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND (status <> 'PAID' OR NOT EXISTS (${matchingPayment}))`,
    )
    .bind(reason, pr.id)
    .run();
  await audit(
    request,
    pr.created_by,
    "SEPAY_IPN_REVIEW",
    "PAYMENT_REQUEST",
    pr.id,
    `IPN SePay cần đối soát: ${reason}`,
    { invoiceId: pr.invoice_id, orderCode: pr.order_code, reason, ...extra },
  );
  await safeRecordWebhookEvent({
    providerRequestId: eventMeta.providerRequestId,
    providerTransactionId: eventMeta.providerTransactionId,
    orderCode: pr.order_code,
    paymentRequestId: pr.id,
    invoiceId: pr.invoice_id,
    notificationType: eventMeta.notificationType,
    verificationStatus: "VERIFIED",
    outcome: "REVIEW",
    reason,
    httpStatus: 200,
    receivedAmount: eventMeta.receivedAmount,
    currency: eventMeta.currency,
    keySlot: eventMeta.keySlot,
    payloadSha256: eventMeta.payloadSha256,
  });
}

export async function processSePayIpnRequest(request: Request): Promise<SePayIpnResult> {
  const effective = await effectiveSettings();
  const cfg = effective.ipn;
  const headerRequestId = readHeaderRequestId(request);

  if (cfg.secretKeys.length === 0 && cfg.hmacSecrets.length === 0) {
    return {
      statusCode: 503,
      body: { error: "Cấu hình xác thực IPN chưa sẵn sàng.", code: "IPN_NOT_CONFIGURED", retryable: true },
    };
  }

  let matchedKeySlot = "none";

  // 1. Secret key authentication (supports primary + previous rotation slot, constant-time digest)
  if (cfg.secretKeys.length > 0) {
    const providedSecret = request.headers.get("x-secret-key") ?? "";
    const secretCheck = await verifySecretKeyWithRotation(providedSecret, cfg.secretKeys);
    if (!secretCheck.valid || !secretCheck.matchedSlot) {
      await safeAuditRejected(request, "UNAUTHORIZED", {
        providerRequestId: headerRequestId,
        hasSecretHeader: providedSecret.length > 0,
      });
      await safeRecordWebhookEvent({
        providerRequestId: headerRequestId,
        verificationStatus: "REJECTED_AUTH",
        outcome: "REJECTED",
        reason: "UNAUTHORIZED",
        httpStatus: 401,
        keySlot: "none",
      });
      return {
        statusCode: 401,
        body: { error: "Xác thực IPN không hợp lệ.", code: "UNAUTHORIZED", retryable: false },
      };
    }
    matchedKeySlot = secretCheck.matchedSlot;
  }

  // 2. Bounded single raw-body read so HMAC verification and JSON parsing use exact wire bytes
  const rawRead = await readBoundedRawBody(request, MAX_IPN_BODY_BYTES);
  if (!rawRead.ok) {
    await safeAuditRejected(request, "PAYLOAD_TOO_LARGE", { providerRequestId: headerRequestId });
    await safeRecordWebhookEvent({
      providerRequestId: headerRequestId,
      verificationStatus: "REJECTED_PAYLOAD",
      outcome: "REJECTED",
      reason: "PAYLOAD_TOO_LARGE",
      httpStatus: 413,
      keySlot: matchedKeySlot,
    });
    return {
      statusCode: 413,
      body: { error: "Payload IPN vượt quá kích thước cho phép.", code: "PAYLOAD_TOO_LARGE", retryable: false },
    };
  }
  const rawText = rawRead.text;
  const payloadSha256 = await sha256HexString(rawText);

  // 3. Raw-body HMAC-SHA256 verification (mandatory when SEPAY_IPN_HMAC_SECRET is configured,
  // or enforced whenever an explicit signature header is present)
  const signatureHeader = request.headers.get("x-sepay-signature") ?? request.headers.get("x-signature") ?? "";
  const hmacCandidates = cfg.hmacSecrets.length > 0 ? cfg.hmacSecrets : cfg.secretKeys;
  if (cfg.hmacSecrets.length > 0 || signatureHeader.trim().length > 0) {
    const hmacCheck = await verifyRawBodyHmacWithRotation(rawText, signatureHeader, hmacCandidates);
    if (!hmacCheck.valid || !hmacCheck.matchedSlot) {
      await safeAuditRejected(request, "INVALID_SIGNATURE", {
        providerRequestId: headerRequestId,
        payloadSha256,
        hasSignatureHeader: signatureHeader.trim().length > 0,
      });
      await safeRecordWebhookEvent({
        providerRequestId: headerRequestId,
        verificationStatus: "REJECTED_HMAC",
        outcome: "REJECTED",
        reason: "INVALID_SIGNATURE",
        httpStatus: 401,
        keySlot: matchedKeySlot,
        payloadSha256,
      });
      return {
        statusCode: 401,
        body: { error: "Chữ ký HMAC IPN không hợp lệ.", code: "INVALID_SIGNATURE", retryable: false },
      };
    }
    matchedKeySlot = cfg.secretKeys.length > 0
      ? `${matchedKeySlot}+hmac_${hmacCheck.matchedSlot}`
      : `hmac_${hmacCheck.matchedSlot}`;
  }

  // 4. JSON & schema parsing
  let rawBody: unknown;
  try {
    rawBody = JSON.parse(rawText);
  } catch {
    await safeAuditRejected(request, "INVALID_JSON", { providerRequestId: headerRequestId, payloadSha256 });
    await safeRecordWebhookEvent({
      providerRequestId: headerRequestId,
      verificationStatus: "REJECTED_PAYLOAD",
      outcome: "REJECTED",
      reason: "INVALID_JSON",
      httpStatus: 400,
      keySlot: matchedKeySlot,
      payloadSha256,
    });
    return {
      statusCode: 400,
      body: { error: "Dữ liệu JSON không hợp lệ.", code: "INVALID_JSON", retryable: false },
    };
  }

  const payload = parseSePayIpnPayload(rawBody);
  if (!payload) {
    await safeAuditRejected(request, "INVALID_PAYLOAD", { providerRequestId: headerRequestId, payloadSha256 });
    await safeRecordWebhookEvent({
      providerRequestId: headerRequestId,
      verificationStatus: "REJECTED_PAYLOAD",
      outcome: "REJECTED",
      reason: "INVALID_PAYLOAD",
      httpStatus: 400,
      keySlot: matchedKeySlot,
      payloadSha256,
    });
    return {
      statusCode: 400,
      body: { error: "Payload IPN không hợp lệ.", code: "INVALID_PAYLOAD", retryable: false },
    };
  }

  const orderCode = payload.order.order_invoice_number;
  if (!orderCode) {
    await safeAuditRejected(request, "MISSING_ORDER_CODE", { providerRequestId: headerRequestId, payloadSha256 });
    await safeRecordWebhookEvent({
      providerRequestId: headerRequestId,
      notificationType: payload.notification_type,
      verificationStatus: "REJECTED_PAYLOAD",
      outcome: "REJECTED",
      reason: "MISSING_ORDER_CODE",
      httpStatus: 400,
      keySlot: matchedKeySlot,
      payloadSha256,
    });
    return {
      statusCode: 400,
      body: { error: "Thiếu mã đơn hàng order_invoice_number.", code: "INVALID_PAYLOAD", retryable: false },
    };
  }

  const providerRequestId = headerRequestId ?? payload.request_id ?? null;
  const providerTxId = payload.transaction?.id ?? null;
  const providerOrderId = payload.order.order_id ?? payload.order.id ?? null;

  // 5. Provider request ID idempotency check (handles retries of an already-handled provider delivery)
  if (providerRequestId) {
    const existingEvent = await queryOne<{
      outcome: string;
      reason: string | null;
      payment_request_id: string | null;
      invoice_id: string | null;
      order_code: string | null;
    }>(
      `SELECT outcome, reason, payment_request_id, invoice_id, order_code
       FROM payment_webhook_events
       WHERE provider = 'SEPAY' AND provider_request_id = ? AND outcome <> 'REJECTED'`,
      providerRequestId,
    );
    if (existingEvent) {
      let currentStatus = existingEvent.outcome === "SETTLED" || existingEvent.outcome === "DEDUPLICATED"
        ? "PAID"
        : existingEvent.outcome;
      let existingPaymentId: string | null = null;
      if (existingEvent.payment_request_id) {
        const prSnapshot = await queryOne<{ status: string; payment_id: string | null }>(
          `SELECT status, (${matchingPayment}) AS payment_id FROM payment_requests WHERE id = ?`,
          existingEvent.payment_request_id,
        );
        if (prSnapshot) {
          currentStatus = prSnapshot.status;
          existingPaymentId = prSnapshot.payment_id;
        }
      }
      return {
        statusCode: 200,
        body: {
          success: true,
          deduplicated: true,
          duplicateRequestId: true,
          status: currentStatus,
          ...(existingEvent.reason ? { reason: existingEvent.reason } : {}),
          ...(existingEvent.invoice_id ? { invoiceId: existingEvent.invoice_id } : {}),
          ...(existingPaymentId ? { paymentId: existingPaymentId } : {}),
          orderCode: existingEvent.order_code ?? orderCode,
        },
      };
    }
  }

  // 6. Timestamp / replay-window guard (enforced when SEPAY_IPN_MAX_AGE_SECONDS > 0 or X-SePay-Timestamp header sent)
  const rawHeaderTs = request.headers.get("x-sepay-timestamp") ?? request.headers.get("x-webhook-timestamp");
  const headerTs = rawHeaderTs !== null ? parseTimestampSeconds(rawHeaderTs) : null;
  if (rawHeaderTs !== null && headerTs === null) {
    await safeAuditRejected(request, "INVALID_TIMESTAMP", { providerRequestId, orderCode, payloadSha256 });
    await safeRecordWebhookEvent({
      providerRequestId,
      providerTransactionId: providerTxId,
      orderCode,
      notificationType: payload.notification_type,
      verificationStatus: "REJECTED_TIMESTAMP",
      outcome: "REJECTED",
      reason: "INVALID_TIMESTAMP",
      httpStatus: 401,
      keySlot: matchedKeySlot,
      payloadSha256,
    });
    return {
      statusCode: 401,
      body: { error: "Timestamp IPN không hợp lệ.", code: "INVALID_TIMESTAMP", retryable: false },
    };
  }

  const effectiveMaxAge = cfg.maxAgeSeconds ?? (rawHeaderTs !== null ? DEFAULT_HEADER_TIMESTAMP_MAX_AGE_SECONDS : null);
  if (effectiveMaxAge !== null) {
    const effectiveTs = headerTs ?? parseTimestampSeconds(payload.timestamp);
    if (effectiveTs === null) {
      await safeAuditRejected(request, "MISSING_TIMESTAMP", { providerRequestId, orderCode, payloadSha256 });
      await safeRecordWebhookEvent({
        providerRequestId,
        providerTransactionId: providerTxId,
        orderCode,
        notificationType: payload.notification_type,
        verificationStatus: "REJECTED_TIMESTAMP",
        outcome: "REJECTED",
        reason: "MISSING_TIMESTAMP",
        httpStatus: 401,
        keySlot: matchedKeySlot,
        payloadSha256,
      });
      return {
        statusCode: 401,
        body: { error: "Thiếu timestamp chống replay cho IPN.", code: "MISSING_TIMESTAMP", retryable: false },
      };
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const ageSec = nowSec - effectiveTs;
    if (ageSec > effectiveMaxAge || ageSec < -MAX_FUTURE_SKEW_SECONDS) {
      const tsReason = ageSec > effectiveMaxAge ? "STALE_TIMESTAMP" : "FUTURE_TIMESTAMP";
      await safeAuditRejected(request, tsReason, { providerRequestId, orderCode, ageSec, maxAgeSeconds: effectiveMaxAge, payloadSha256 });
      await safeRecordWebhookEvent({
        providerRequestId,
        providerTransactionId: providerTxId,
        orderCode,
        notificationType: payload.notification_type,
        verificationStatus: "REJECTED_TIMESTAMP",
        outcome: "REJECTED",
        reason: tsReason,
        httpStatus: 401,
        keySlot: matchedKeySlot,
        payloadSha256,
      });
      return {
        statusCode: 401,
        body: { error: "Timestamp IPN ngoài cửa sổ chống replay cho phép.", code: tsReason, retryable: false },
      };
    }
  }

  // 7. Match payment request by order_code
  const pr = await queryOne<PaymentRequestRow>(
    `SELECT id, invoice_id, order_code, expected_amount, currency, status, idempotency_key,
            provider_order_id, provider_transaction_id, created_by, expires_at
     FROM payment_requests WHERE order_code = ?`,
    orderCode,
  );

  if (!pr) {
    await audit(
      request,
      null,
      "SEPAY_IPN_UNMATCHED",
      "PAYMENT_WEBHOOK",
      null,
      `IPN SePay không khớp mã đơn hàng ${orderCode}`,
      { orderCode, providerRequestId, providerTransactionId: providerTxId, notificationType: payload.notification_type, payloadSha256 },
    ).catch(() => undefined);
    await safeRecordWebhookEvent({
      providerRequestId,
      providerTransactionId: providerTxId,
      orderCode,
      notificationType: payload.notification_type,
      verificationStatus: "VERIFIED",
      outcome: "UNMATCHED",
      reason: "ORDER_NOT_FOUND",
      httpStatus: 200,
      receivedAmount: payload.order.order_amount,
      currency: payload.order.order_currency,
      keySlot: matchedKeySlot,
      payloadSha256,
    });
    return {
      statusCode: 200,
      body: {
        success: true,
        handled: false,
        status: "UNMATCHED",
        orderCode,
      },
    };
  }

  const eventMeta = {
    providerRequestId,
    providerTransactionId: providerTxId,
    notificationType: payload.notification_type,
    receivedAmount: payload.order.order_amount,
    currency: payload.order.order_currency,
    keySlot: matchedKeySlot,
    payloadSha256,
  };

  // 8. Non-ORDER_PAID events & out-of-order protection
  if (payload.notification_type !== "ORDER_PAID") {
    if (pr.status === "PAID") {
      await audit(
        request,
        pr.created_by,
        "SEPAY_IPN_OUT_OF_ORDER",
        "PAYMENT_REQUEST",
        pr.id,
        `Bỏ qua IPN ${payload.notification_type} đến sau khi yêu cầu đã PAID`,
        { invoiceId: pr.invoice_id, orderCode: pr.order_code, notificationType: payload.notification_type, providerRequestId },
      );
      await safeRecordWebhookEvent({
        ...eventMeta,
        orderCode: pr.order_code,
        paymentRequestId: pr.id,
        invoiceId: pr.invoice_id,
        verificationStatus: "VERIFIED",
        outcome: "OUT_OF_ORDER",
        reason: `NON_PAID_AFTER_PAID_${payload.notification_type}`,
        httpStatus: 200,
      });
      return {
        statusCode: 200,
        body: {
          success: true,
          handled: false,
          outOfOrder: true,
          status: "PAID",
          invoiceId: pr.invoice_id,
          orderCode: pr.order_code,
        },
      };
    }

    let nextStatus = pr.status;
    if (pr.status === "PENDING") {
      if (payload.notification_type === "ORDER_CANCELLED") nextStatus = "CANCELLED";
      else if (payload.notification_type === "ORDER_FAILED" || payload.notification_type === "TRANSACTION_VOID") {
        nextStatus = "FAILED";
      }
      if (nextStatus !== pr.status) {
        const db = getRawDb();
        const [updated] = await db.batch([
          db.prepare("UPDATE payment_requests SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'PENDING'")
            .bind(nextStatus, pr.id),
          auditStatement(request, pr.created_by, "SEPAY_IPN_NON_PAID", "PAYMENT_REQUEST", pr.id,
            `IPN SePay ${payload.notification_type} -> ${nextStatus}`,
            { invoiceId: pr.invoice_id, orderCode: pr.order_code, notificationType: payload.notification_type, providerRequestId }, true),
        ]);
        if (!updated.meta.changes) {
          const latest = await queryOne<{ status: string }>("SELECT status FROM payment_requests WHERE id = ?", pr.id);
          nextStatus = latest?.status ?? "UNMATCHED";
        }
      }
    }
    await safeRecordWebhookEvent({
      ...eventMeta,
      orderCode: pr.order_code,
      paymentRequestId: pr.id,
      invoiceId: pr.invoice_id,
      verificationStatus: "VERIFIED",
      outcome: nextStatus === "PAID" ? "OUT_OF_ORDER" : "NON_PAID",
      reason: payload.notification_type,
      httpStatus: 200,
    });
    return {
      statusCode: 200,
      body: {
        success: true,
        handled: nextStatus !== "PAID",
        ...(nextStatus === "PAID" ? { outOfOrder: true } : {}),
        status: nextStatus,
        invoiceId: pr.invoice_id,
        orderCode: pr.order_code,
      },
    };
  }

  // 9. ORDER_PAID strict validation policy (merchant, payee, status, currency, over/underpay, late expiry)
  if (payload.merchant && cfg.expectedMerchantId && !timingSafeEqualString(payload.merchant, cfg.expectedMerchantId)) {
    await markPaymentRequestReview(request, pr, "MERCHANT_MISMATCH", {
      receivedMerchant: payload.merchant,
      providerRequestId,
    }, eventMeta);
    return { statusCode: 200, body: { success: true, status: "REVIEW", reason: "MERCHANT_MISMATCH" } };
  }

  if (cfg.expectedPayeeAccount) {
    const receivedAccount = payload.payee_account ? normalizeAccountNumber(payload.payee_account) : "";
    // SePay's official Payment Gateway IPN schema does not include payee_account.
    // Validate it when a provider payload supplies it, but do not reject a valid,
    // authenticated callback only because this undocumented optional field is absent.
    if (receivedAccount && !timingSafeEqualString(receivedAccount, cfg.expectedPayeeAccount)) {
      await markPaymentRequestReview(request, pr, "PAYEE_MISMATCH", {
        hasPayeeAccount: Boolean(receivedAccount),
        providerRequestId,
      }, eventMeta);
      return { statusCode: 200, body: { success: true, status: "REVIEW", reason: "PAYEE_MISMATCH" } };
    }
  }

  if (cfg.expectedPayeeBank) {
    const receivedBank = payload.payee_bank?.toUpperCase() ?? "";
    // Same as payee_account: the documented gateway IPN does not promise this field.
    if (receivedBank && receivedBank !== cfg.expectedPayeeBank) {
      await markPaymentRequestReview(request, pr, "PAYEE_BANK_MISMATCH", {
        receivedBank: receivedBank || null,
        expectedBank: cfg.expectedPayeeBank,
        providerRequestId,
      }, eventMeta);
      return { statusCode: 200, body: { success: true, status: "REVIEW", reason: "PAYEE_BANK_MISMATCH" } };
    }
  }

  if (payload.order.order_status && !["CAPTURED", "PAID"].includes(payload.order.order_status)) {
    await markPaymentRequestReview(request, pr, "UNEXPECTED_ORDER_STATUS", {
      orderStatus: payload.order.order_status,
      providerRequestId,
    }, eventMeta);
    return { statusCode: 200, body: { success: true, status: "REVIEW", reason: "UNEXPECTED_ORDER_STATUS" } };
  }

  if (
    payload.transaction?.transaction_status &&
    !["APPROVED", "SUCCESS"].includes(payload.transaction.transaction_status)
  ) {
    await markPaymentRequestReview(request, pr, "UNEXPECTED_TX_STATUS", {
      transactionStatus: payload.transaction.transaction_status,
      providerRequestId,
    }, eventMeta);
    return { statusCode: 200, body: { success: true, status: "REVIEW", reason: "UNEXPECTED_TX_STATUS" } };
  }

  if (payload.order.order_currency !== pr.currency) {
    await markPaymentRequestReview(request, pr, "CURRENCY_MISMATCH", {
      receivedCurrency: payload.order.order_currency,
      expectedCurrency: pr.currency,
      providerRequestId,
    }, eventMeta);
    return { statusCode: 200, body: { success: true, status: "REVIEW", reason: "CURRENCY_MISMATCH" } };
  }

  if (
    payload.order.order_amount === null ||
    payload.order.order_amount !== pr.expected_amount ||
    (payload.transaction?.transaction_amount !== undefined &&
      payload.transaction?.transaction_amount !== null &&
      payload.transaction.transaction_amount !== pr.expected_amount)
  ) {
    const mismatchType =
      payload.order.order_amount === null
        ? "MISSING_AMOUNT"
        : payload.order.order_amount < pr.expected_amount
          ? "UNDERPAY"
          : payload.order.order_amount > pr.expected_amount
            ? "OVERPAY"
            : "TX_AMOUNT_MISMATCH";
    const deltaAmount = payload.order.order_amount !== null ? payload.order.order_amount - pr.expected_amount : null;
    await markPaymentRequestReview(request, pr, "AMOUNT_MISMATCH", {
      mismatchType,
      deltaAmount,
      receivedAmount: payload.order.order_amount,
      receivedTxAmount: payload.transaction?.transaction_amount ?? null,
      expectedAmount: pr.expected_amount,
      providerRequestId,
    }, eventMeta);
    return {
      statusCode: 200,
      body: { success: true, status: "REVIEW", reason: "AMOUNT_MISMATCH", mismatchType, deltaAmount },
    };
  }

  // Late callback after payment request expiry (when still PENDING and not previously PAID)
  const expiresAtMs = Date.parse(pr.expires_at);
  if (pr.status === "PENDING" && Number.isFinite(expiresAtMs) && expiresAtMs < Date.now()) {
    await markPaymentRequestReview(request, pr, "LATE_AFTER_EXPIRY", {
      expiresAt: pr.expires_at,
      providerTxId,
      providerRequestId,
    }, eventMeta);
    return { statusCode: 200, body: { success: true, status: "REVIEW", reason: "LATE_AFTER_EXPIRY" } };
  }

  // Fail-closed release gate: on production, NEVER auto-settle payments unless
  // stakeholder approval has explicitly enabled SEPAY_AUTO_VERIFIED_APPROVED=true.
  const sepayEnv = effective.settings.environment;
  if (sepayEnv === "production" && !cfg.autoVerifiedApproved) {
    await markPaymentRequestReview(request, pr, "AUTO_VERIFIED_NOT_APPROVED", {
      environment: sepayEnv,
      autoVerifiedApproved: false,
      providerTxId,
      providerRequestId,
    }, eventMeta);
    return {
      statusCode: 200,
      body: {
        success: true,
        status: "REVIEW",
        reason: "AUTO_VERIFIED_NOT_APPROVED",
        autoVerifiedMode: "PRODUCTION_BLOCKED_PENDING_APPROVAL",
      },
    };
  }

  const ipnIdempotencyKey = `sepay-ipn-${pr.id}`;
  const paymentId = id("pay");
  const loyaltyId = id("point");
  const reference = (providerTxId ?? providerOrderId ?? pr.order_code).slice(0, 80);
  const db = getRawDb();

  const settlementSummary = `SePay IPN xác nhận ${pr.expected_amount} VND (${pr.order_code})`;
  const settlementMetadata = {
    paymentId,
    paymentRequestId: pr.id,
    orderCode: pr.order_code,
    amount: pr.expected_amount,
    keySlot: matchedKeySlot,
    ...(providerRequestId ? { providerRequestId } : {}),
  };

  // D1 thực thi cả batch trong một giao dịch. Chỉ paymentId mới của lượt này
  // được phép chuyển trạng thái, cộng điểm, ghi audit và ghi log đối soát, kể cả khi hai IPN cùng đọc PENDING.
  let inserted: D1Result;
  let confirmed: D1Result;
  let settled: D1Result;
  try {
    [inserted, confirmed, settled] = await db.batch([
      db.prepare(
        `INSERT INTO payments (id, invoice_id, method, amount, requested_amount, reference, idempotency_key, received_by)
         SELECT ?, r.invoice_id, 'BANK_TRANSFER', r.expected_amount, r.expected_amount, ?, ?, r.created_by
         FROM payment_requests r JOIN invoices i ON i.id = r.invoice_id
         WHERE r.id = ? AND r.status = 'PENDING' AND r.invoice_id = ? AND r.expected_amount = ? AND r.currency = ?
           AND i.status = 'ISSUED'
           AND (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE invoice_id = i.id) + r.expected_amount <= i.total_amount
           AND NOT EXISTS (SELECT 1 FROM payment_requests WHERE provider_transaction_id = ? AND id <> r.id)
           AND NOT EXISTS (SELECT 1 FROM payments WHERE idempotency_key = ?)
           AND NOT EXISTS (SELECT 1 FROM payments WHERE method IN ('BANK_TRANSFER','CARD','EWALLET')
                           AND LOWER(TRIM(reference)) = LOWER(TRIM(?)))`,
      ).bind(paymentId, reference, ipnIdempotencyKey, pr.id, pr.invoice_id, pr.expected_amount,
             pr.currency, providerTxId, ipnIdempotencyKey, reference),
      db.prepare(
        `UPDATE payment_requests
         SET status = 'PAID', provider_order_id = ?, provider_transaction_id = ?,
             paid_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'PENDING'
           AND EXISTS (SELECT 1 FROM payments WHERE id = ? AND idempotency_key = ?)`,
      ).bind(providerOrderId, providerTxId, pr.id, paymentId, ipnIdempotencyKey),
      db.prepare(
        `UPDATE invoices
         SET status = 'PAID', paid_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'ISSUED'
           AND EXISTS (SELECT 1 FROM payments WHERE id = ?)
           AND (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE invoice_id = ?) = total_amount`,
      ).bind(pr.invoice_id, paymentId, pr.invoice_id),
      db.prepare(
        `INSERT INTO loyalty_transactions (id, membership_id, points, reason, reference_type, reference_id)
         SELECT ?, m.id, CAST(i.total_amount / 10000 AS INTEGER), 'Tích điểm thanh toán', 'INVOICE', i.id
         FROM invoices i JOIN memberships m ON m.customer_id = i.customer_id AND m.active = 1
         WHERE i.id = ? AND i.status = 'PAID' AND i.total_amount >= 10000
           AND EXISTS (SELECT 1 FROM payments WHERE id = ?)
           AND NOT EXISTS (SELECT 1 FROM loyalty_transactions WHERE reference_type = 'INVOICE' AND reference_id = i.id)
         LIMIT 1`,
      ).bind(loyaltyId, pr.invoice_id, paymentId),
      db.prepare(
        `UPDATE memberships SET points = points + (SELECT points FROM loyalty_transactions WHERE id = ?),
                updated_at = CURRENT_TIMESTAMP
         WHERE id = (SELECT membership_id FROM loyalty_transactions WHERE id = ?)`,
      ).bind(loyaltyId, loyaltyId),
      ...(["PAID", "ISSUED"] as const).map((invoiceStatus) => auditStatement(
        request, pr.created_by, invoiceStatus === "PAID" ? "SEPAY_IPN_INVOICE_PAID" : "SEPAY_IPN_PARTIAL_PAID",
        "INVOICE", pr.invoice_id, settlementSummary, { ...settlementMetadata, invoiceStatus },
        {
          // Only this batch's new payment can generate a settlement audit.
          sql: `EXISTS (SELECT 1 FROM payments p JOIN invoices i ON i.id = p.invoice_id
                        WHERE p.id = ? AND i.status = ?)`,
          bindings: [paymentId, invoiceStatus],
        },
      )),
      webhookEventStatement(
        {
          ...eventMeta,
          orderCode: pr.order_code,
          paymentRequestId: pr.id,
          invoiceId: pr.invoice_id,
          verificationStatus: "VERIFIED",
          outcome: "SETTLED",
          reason: null,
          httpStatus: 200,
        },
        "EXISTS (SELECT 1 FROM payments WHERE id = ?)",
        [paymentId],
      ),
    ]);
  } catch (error) {
    if (!(error instanceof Error) || !/UNIQUE constraint failed/i.test(error.message)) {
      throw error;
    }
    inserted = { success: true, results: [], meta: { changes: 0 } } as unknown as D1Result;
    confirmed = inserted;
    settled = inserted;
  }

  if (!inserted.meta.changes || !confirmed.meta.changes) {
    // Đọc sau batch để phân biệt replay với giao dịch khác vừa tất toán.
    const latest = await queryOne<{
      status: string;
      payment_id: string | null;
      provider_transaction_id: string | null;
      provider_order_id: string | null;
      invoice_status: string;
      duplicate_tx: number;
    }>(
      `SELECT status, provider_transaction_id, provider_order_id, (${matchingPayment}) AS payment_id,
              (SELECT status FROM invoices WHERE id = payment_requests.invoice_id) AS invoice_status,
              EXISTS (SELECT 1 FROM payment_requests other
                      WHERE other.provider_transaction_id = ? AND other.id <> payment_requests.id) AS duplicate_tx
       FROM payment_requests WHERE id = ?`,
      providerTxId, pr.id,
    );
    if (latest?.status === "PAID" && latest.payment_id &&
        latest.provider_transaction_id === providerTxId && latest.provider_order_id === providerOrderId) {
      // Legacy settlements could commit without an audit. Recover evidence without
      // inferring whether this payment originally closed the invoice.
      await auditStatement(
        request, pr.created_by, "SEPAY_IPN_AUDIT_RECOVERED", "INVOICE", pr.invoice_id,
        "Bổ sung audit cho bút toán SePay đã xác minh",
        { ...settlementMetadata, paymentId: latest.payment_id }, {
          // The absence check and insert are one SQLite write, including on concurrent replay.
          sql: `NOT EXISTS (
            SELECT 1 FROM audit_logs WHERE entity_type = 'INVOICE' AND entity_id = ?
              AND action IN ('SEPAY_IPN_INVOICE_PAID', 'SEPAY_IPN_PARTIAL_PAID', 'SEPAY_IPN_AUDIT_RECOVERED')
              AND CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.paymentId') END = ?
          )`,
          bindings: [pr.invoice_id, latest.payment_id],
        },
      ).run();
      await safeRecordWebhookEvent({
        ...eventMeta,
        orderCode: pr.order_code,
        paymentRequestId: pr.id,
        invoiceId: pr.invoice_id,
        verificationStatus: "VERIFIED",
        outcome: "DEDUPLICATED",
        reason: "REPLAY_PAID",
        httpStatus: 200,
      });
      return {
        statusCode: 200,
        body: {
          success: true,
          deduplicated: true,
          status: "PAID",
          invoiceId: pr.invoice_id,
          paymentId: latest.payment_id,
          orderCode: pr.order_code,
        },
      };
    }

    let reason = "INVOICE_BALANCE_MISMATCH";
    if (latest?.status === "PAID") reason = latest.payment_id ? "PROVIDER_ID_MISMATCH" : "PAYMENT_LEDGER_MISMATCH";
    else if (latest?.duplicate_tx) reason = "DUPLICATE_PROVIDER_TX";
    else if (latest && latest.status !== "PENDING") reason = `IPN_AFTER_${latest.status}`;
    else if (latest?.invoice_status === "PAID") reason = "INVOICE_ALREADY_PAID";
    else if (latest?.invoice_status === "CANCELLED") reason = "INVOICE_CANCELLED";
    await markPaymentRequestReview(request, pr, reason, { previousStatus: latest?.status, providerTxId, providerRequestId }, eventMeta);
    return { statusCode: 200, body: { success: true, status: "REVIEW", reason } };
  }

  const isInvoicePaid = Boolean(settled.meta.changes);

  return {
    statusCode: 200,
    body: {
      success: true,
      deduplicated: false,
      status: "PAID",
      invoiceId: pr.invoice_id,
      invoiceStatus: isInvoicePaid ? "PAID" : "ISSUED",
      paymentId,
      orderCode: pr.order_code,
      keySlot: matchedKeySlot,
      autoVerifiedMode: cfg.autoVerifiedApproved ? "AUTO_VERIFIED" : "SANDBOX_PENDING_APPROVAL",
    },
  };
}
