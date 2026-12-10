import { audit, getRawDb, id, queryOne } from "@/lib/server";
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

type InvoiceRow = {
  id: string;
  code: string;
  status: string;
  total_amount: number;
  customer_id: string | null;
};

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
       SET status = CASE WHEN status = 'PAID' THEN 'PAID' ELSE 'REVIEW' END,
           mismatch_reason = CASE WHEN status = 'PAID' THEN mismatch_reason ELSE ? END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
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
        await getRawDb()
          .prepare("UPDATE payment_requests SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'PENDING'")
          .bind(nextStatus, pr.id)
          .run();
        await audit(
          request,
          pr.created_by,
          "SEPAY_IPN_NON_PAID",
          "PAYMENT_REQUEST",
          pr.id,
          `IPN SePay ${payload.notification_type} -> ${nextStatus}`,
          { invoiceId: pr.invoice_id, orderCode: pr.order_code, notificationType: payload.notification_type },
        );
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

  if (pr.status === "PAID") {
    return {
      statusCode: 200,
      body: {
        success: true,
        deduplicated: true,
        status: "PAID",
        invoiceId: pr.invoice_id,
        orderCode: pr.order_code,
      },
    };
  }

  if (providerTxId) {
    const existingByTx = await queryOne<{ id: string }>(
      "SELECT id FROM payment_requests WHERE provider_transaction_id = ? AND id <> ?",
      providerTxId,
      pr.id,
    );
    if (existingByTx) {
      await markPaymentRequestReview(request, pr, "DUPLICATE_PROVIDER_TX", { providerTxId });
      return { statusCode: 200, body: { success: true, status: "REVIEW", reason: "DUPLICATE_PROVIDER_TX" } };
    }
  }

  if (pr.status !== "PENDING") {
    await markPaymentRequestReview(request, pr, `IPN_AFTER_${pr.status}`, { previousStatus: pr.status });
    return { statusCode: 200, body: { success: true, status: "REVIEW", reason: `IPN_AFTER_${pr.status}` } };
  }

  const invoice = await queryOne<InvoiceRow>(
    "SELECT id, code, status, total_amount, customer_id FROM invoices WHERE id = ?",
    pr.invoice_id,
  );
  const paidAgg = await queryOne<{ total: number }>(
    "SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE invoice_id = ?",
    pr.invoice_id,
  );
  const alreadyPaid = paidAgg?.total ?? 0;

  if (!invoice || invoice.status !== "ISSUED" || alreadyPaid + pr.expected_amount > invoice.total_amount) {
    const reason = invoice?.status === "PAID" ? "INVOICE_ALREADY_PAID" : "INVOICE_BALANCE_MISMATCH";
    await markPaymentRequestReview(request, pr, reason, {
      invoiceStatus: invoice?.status ?? "MISSING",
      alreadyPaid,
      expectedAmount: pr.expected_amount,
      totalAmount: invoice?.total_amount ?? 0,
    });
    return { statusCode: 200, body: { success: true, status: "REVIEW", reason } };
  }

  const paymentId = id("pay");
  const reference = (providerTxId ?? providerOrderId ?? pr.order_code).slice(0, 80);
  const db = getRawDb();

  let batchResults: Awaited<ReturnType<typeof db.batch>>;
  try {
    batchResults = await db.batch([
      db.prepare(
        `UPDATE payment_requests
         SET status = 'PAID',
             provider_order_id = COALESCE(?, provider_order_id),
             provider_transaction_id = COALESCE(?, provider_transaction_id),
             paid_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'PENDING'`,
      ).bind(providerOrderId, providerTxId, pr.id),
      db.prepare(
        `INSERT INTO payments (id, invoice_id, method, amount, requested_amount, reference, idempotency_key, received_by)
         SELECT ?, ?, 'BANK_TRANSFER', ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.id = ? AND pr.status = 'PAID')
           AND EXISTS (
             SELECT 1 FROM invoices i
             WHERE i.id = ? AND i.status = 'ISSUED'
               AND (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.invoice_id = i.id) + ? <= i.total_amount
           )`,
      ).bind(
        paymentId,
        pr.invoice_id,
        pr.expected_amount,
        pr.expected_amount,
        reference,
        ipnIdempotencyKey,
        pr.created_by,
        pr.id,
        pr.invoice_id,
        pr.expected_amount,
      ),
      db.prepare(
        `UPDATE invoices
         SET status = 'PAID', paid_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'ISSUED'
           AND EXISTS (SELECT 1 FROM payments WHERE id = ?)
           AND (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE invoice_id = ?) >= total_amount`,
      ).bind(pr.invoice_id, paymentId, pr.invoice_id),
    ]);
  } catch (error) {
    if (
      error instanceof Error &&
      /UNIQUE constraint failed.*(payments\.idempotency_key|payment_requests\.provider_transaction_id)/i.test(error.message)
    ) {
      const existing = await queryOne<{ id: string }>(
        "SELECT id FROM payments WHERE idempotency_key = ?",
        ipnIdempotencyKey,
      );
      if (existing) {
        return {
          statusCode: 200,
          body: {
            success: true,
            deduplicated: true,
            status: "PAID",
            invoiceId: pr.invoice_id,
            paymentId: existing.id,
            orderCode: pr.order_code,
          },
        };
      }
    }
    throw error;
  }

  if (!batchResults[1]?.meta?.changes) {
    const existing = await queryOne<{ id: string }>(
      "SELECT id FROM payments WHERE idempotency_key = ?",
      ipnIdempotencyKey,
    );
    if (existing) {
      return {
        statusCode: 200,
        body: {
          success: true,
          deduplicated: true,
          status: "PAID",
          invoiceId: pr.invoice_id,
          paymentId: existing.id,
          orderCode: pr.order_code,
        },
      };
    }
    await markPaymentRequestReview(request, pr, "CONCURRENT_STATE_MISMATCH", {});
    return { statusCode: 200, body: { success: true, status: "REVIEW", reason: "CONCURRENT_STATE_MISMATCH" } };
  }

  const isInvoicePaid = Boolean(batchResults[2]?.meta?.changes);
  if (isInvoicePaid && invoice.customer_id) {
    const membership = await queryOne<{ id: string }>(
      "SELECT id FROM memberships WHERE customer_id = ? AND active = 1",
      invoice.customer_id,
    );
    if (membership) {
      const points = Math.floor(invoice.total_amount / 10000);
      if (points > 0) {
        const loyaltyId = id("point");
        await db.batch([
          db.prepare(
            `INSERT INTO loyalty_transactions (id, membership_id, points, reason, reference_type, reference_id)
             SELECT ?, ?, ?, ?, 'INVOICE', ?
             WHERE NOT EXISTS (SELECT 1 FROM loyalty_transactions WHERE reference_type = 'INVOICE' AND reference_id = ?)`,
          ).bind(loyaltyId, membership.id, points, "Tích điểm thanh toán", pr.invoice_id, pr.invoice_id),
          db.prepare(
            "UPDATE memberships SET points = points + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND EXISTS (SELECT 1 FROM loyalty_transactions WHERE id = ?)",
          ).bind(points, membership.id, loyaltyId),
        ]);
      }
    }
  }

  await audit(
    request,
    pr.created_by,
    isInvoicePaid ? "SEPAY_IPN_INVOICE_PAID" : "SEPAY_IPN_PARTIAL_PAID",
    "INVOICE",
    pr.invoice_id,
    `SePay IPN xác nhận ${pr.expected_amount} VND (${pr.order_code})`,
    {
      paymentId,
      paymentRequestId: pr.id,
      orderCode: pr.order_code,
      amount: pr.expected_amount,
      invoiceStatus: isInvoicePaid ? "PAID" : "ISSUED",
    },
  );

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
