import { audit, auditStatement, getRawDb, id, queryOne } from "@/lib/server";
import { getSePayIpnSecret, parseSePayIpnPayload, timingSafeEqualString } from "@/lib/sepay";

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
};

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

async function markPaymentRequestReview(
  request: Request,
  pr: PaymentRequestRow,
  reason: string,
  extra: Record<string, unknown>,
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
}

export async function processSePayIpnRequest(request: Request): Promise<SePayIpnResult> {
  const configuredSecret = getSePayIpnSecret();
  if (!configuredSecret) {
    return {
      statusCode: 503,
      body: { error: "Cấu hình xác thực IPN chưa sẵn sàng.", code: "IPN_NOT_CONFIGURED" },
    };
  }

  const providedSecret = request.headers.get("x-secret-key") ?? "";
  if (!timingSafeEqualString(providedSecret, configuredSecret)) {
    return {
      statusCode: 401,
      body: { error: "Xác thực IPN không hợp lệ.", code: "UNAUTHORIZED" },
    };
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return {
      statusCode: 400,
      body: { error: "Dữ liệu JSON không hợp lệ.", code: "INVALID_JSON" },
    };
  }

  const payload = parseSePayIpnPayload(rawBody);
  if (!payload) {
    return {
      statusCode: 400,
      body: { error: "Payload IPN không hợp lệ.", code: "INVALID_PAYLOAD" },
    };
  }

  const orderCode = payload.order.order_invoice_number;
  if (!orderCode) {
    return {
      statusCode: 400,
      body: { error: "Thiếu mã đơn hàng order_invoice_number.", code: "INVALID_PAYLOAD" },
    };
  }

  const pr = await queryOne<PaymentRequestRow>(
    `SELECT id, invoice_id, order_code, expected_amount, currency, status, idempotency_key,
            provider_order_id, provider_transaction_id, created_by
     FROM payment_requests WHERE order_code = ?`,
    orderCode,
  );

  if (!pr) {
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

  if (payload.notification_type !== "ORDER_PAID") {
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
            { invoiceId: pr.invoice_id, orderCode: pr.order_code, notificationType: payload.notification_type }, true),
        ]);
        if (!updated.meta.changes) {
          const latest = await queryOne<{ status: string }>("SELECT status FROM payment_requests WHERE id = ?", pr.id);
          nextStatus = latest?.status ?? "UNMATCHED";
        }
      }
    }
    return {
      statusCode: 200,
      body: {
        success: true,
        handled: true,
        status: nextStatus,
        invoiceId: pr.invoice_id,
        orderCode: pr.order_code,
      },
    };
  }

  // ORDER_PAID validation
  if (payload.order.order_status && !["CAPTURED", "PAID"].includes(payload.order.order_status)) {
    await markPaymentRequestReview(request, pr, "UNEXPECTED_ORDER_STATUS", {
      orderStatus: payload.order.order_status,
    });
    return { statusCode: 200, body: { success: true, status: "REVIEW", reason: "UNEXPECTED_ORDER_STATUS" } };
  }

  if (
    payload.transaction?.transaction_status &&
    !["APPROVED", "SUCCESS"].includes(payload.transaction.transaction_status)
  ) {
    await markPaymentRequestReview(request, pr, "UNEXPECTED_TX_STATUS", {
      transactionStatus: payload.transaction.transaction_status,
    });
    return { statusCode: 200, body: { success: true, status: "REVIEW", reason: "UNEXPECTED_TX_STATUS" } };
  }

  if (payload.order.order_currency !== pr.currency) {
    await markPaymentRequestReview(request, pr, "CURRENCY_MISMATCH", {
      receivedCurrency: payload.order.order_currency,
      expectedCurrency: pr.currency,
    });
    return { statusCode: 200, body: { success: true, status: "REVIEW", reason: "CURRENCY_MISMATCH" } };
  }

  if (
    payload.order.order_amount === null ||
    payload.order.order_amount !== pr.expected_amount ||
    (payload.transaction?.transaction_amount !== undefined &&
      payload.transaction?.transaction_amount !== null &&
      payload.transaction.transaction_amount !== pr.expected_amount)
  ) {
    await markPaymentRequestReview(request, pr, "AMOUNT_MISMATCH", {
      receivedAmount: payload.order.order_amount,
      receivedTxAmount: payload.transaction?.transaction_amount ?? null,
      expectedAmount: pr.expected_amount,
    });
    return { statusCode: 200, body: { success: true, status: "REVIEW", reason: "AMOUNT_MISMATCH" } };
  }

  const ipnIdempotencyKey = `sepay-ipn-${pr.id}`;
  const providerTxId = payload.transaction?.id ?? null;
  const providerOrderId = payload.order.order_id ?? payload.order.id ?? null;

  const paymentId = id("pay");
  const loyaltyId = id("point");
  const reference = (providerTxId ?? providerOrderId ?? pr.order_code).slice(0, 80);
  const db = getRawDb();

  const settlementSummary = `SePay IPN xác nhận ${pr.expected_amount} VND (${pr.order_code})`;
  const settlementMetadata = { paymentId, paymentRequestId: pr.id, orderCode: pr.order_code, amount: pr.expected_amount };


  // D1 thực thi cả batch trong một giao dịch. Chỉ paymentId mới của lượt này
  // được phép chuyển trạng thái và cộng điểm, kể cả khi hai IPN cùng đọc PENDING.
  const [inserted, confirmed, settled] = await db.batch([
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
  ]);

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
    await markPaymentRequestReview(request, pr, reason, { previousStatus: latest?.status, providerTxId });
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
    },
  };
}
