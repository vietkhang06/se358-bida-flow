import { effectiveSettings } from "@/lib/payment-settings";
import { auditStatement, getRawDb, id, queryAll, queryOne } from "@/lib/server";
import { getSePayUrls } from "@/lib/sepay";

type PendingRequest = {
  id: string;
  invoice_id: string;
  order_code: string;
  expected_amount: number;
  currency: string;
  created_by: string;
  expires_at: string;
};

type ProviderTransaction = {
  id?: unknown;
  transaction_id?: unknown;
  transaction_type?: unknown;
  transaction_status?: unknown;
  transaction_amount?: unknown;
  transaction_currency?: unknown;
};

type ProviderOrder = {
  id?: unknown;
  order_id?: unknown;
  order_invoice_number?: unknown;
  order_status?: unknown;
  order_amount?: unknown;
  order_currency?: unknown;
  transactions?: unknown;
};

function nonEmpty(value: unknown, max = 128): string | null {
  return typeof value === "string" && value.trim() && value.trim().length <= max ? value.trim() : null;
}

function integerVnd(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value !== "string" || !/^\d+(?:\.0+)?$/.test(value.trim())) return null;
  const parsed = Number(value.trim().split(".")[0]);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

async function providerOrderDetail(orderCode: string): Promise<ProviderOrder | null> {
  const effective = await effectiveSettings();
  const config = effective.settings;
  if (!config.merchantId || !config.merchantSecret) throw new Error("SEPAY_NOT_CONFIGURED");
  const endpoint = `${getSePayUrls(config.environment).apiBaseUrl}/v1/order/detail/${encodeURIComponent(orderCode)}`;
  // Only retry the read-only lookup. Keep both attempts inside the original deadline.
  const signal = AbortSignal.timeout(10000);
  const lookup = () => fetch(endpoint, {
    method: "GET",
    headers: {
      Authorization: `Basic ${btoa(`${config.merchantId}:${config.merchantSecret}`)}`,
      Accept: "application/json",
    },
    redirect: "manual",
    signal,
  });
  let response: Response;
  try {
    const first = await lookup().catch(() => null);
    if (first && (![502, 503, 504].includes(first.status) || first.headers.has("Retry-After"))) {
      response = first;
    } else {
      if (signal.aborted) throw new Error("timeout");
      await first?.body?.cancel().catch(() => undefined);
      await new Promise(resolve => setTimeout(resolve, 300));
      if (signal.aborted) throw new Error("timeout");
      response = await lookup();
    }
  } catch {
    throw new Error("SEPAY_PROVIDER_UNREACHABLE");
  }
  if (response.status >= 300 && response.status < 400) {
    throw new Error("SEPAY_PROVIDER_REDIRECT_REJECTED");
  }
  // 404: SePay has no order with this code (checkout form never reached the gateway). Nothing was captured.
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.ok) throw new Error(`SEPAY_PROVIDER_REJECTED_${response.status}`);
  const body = await response.json().catch(() => null) as { data?: ProviderOrder; order?: ProviderOrder } | ProviderOrder | null;
  const order = (body && typeof body === "object" && "data" in body ? body.data : null) ??
    (body && typeof body === "object" && "order" in body ? body.order : null) ?? body;
  if (!order || typeof order !== "object" || Array.isArray(order)) throw new Error("SEPAY_PROVIDER_INVALID_RESPONSE");
  return order as ProviderOrder;
}

function validateCapturedOrder(order: ProviderOrder, request: PendingRequest) {
  const orderCode = nonEmpty(order.order_invoice_number, 128);
  const orderId = nonEmpty(order.order_id, 128) ?? nonEmpty(order.id, 128);
  const status = nonEmpty(order.order_status, 64)?.toUpperCase() ?? "";
  const amount = integerVnd(order.order_amount);
  const currency = nonEmpty(order.order_currency, 16)?.toUpperCase() ?? "";
  if (orderCode !== request.order_code) return { ok: false as const, reason: "PROVIDER_ORDER_IDENTITY_MISMATCH" };
  if (status !== "CAPTURED") return { ok: false as const, reason: "PROVIDER_ORDER_NOT_CAPTURED" };
  if (!orderId) return { ok: false as const, reason: "PROVIDER_ORDER_ID_MISSING" };
  if (currency !== request.currency) return { ok: false as const, reason: "PROVIDER_CURRENCY_MISMATCH" };
  if (amount !== request.expected_amount) return { ok: false as const, reason: "PROVIDER_ORDER_AMOUNT_MISMATCH" };
  if (!Array.isArray(order.transactions)) return { ok: false as const, reason: "PROVIDER_TRANSACTIONS_MISSING" };
  const approved = order.transactions.filter((item): item is ProviderTransaction => Boolean(item && typeof item === "object" &&
    String((item as ProviderTransaction).transaction_status ?? "").toUpperCase() === "APPROVED" &&
    String((item as ProviderTransaction).transaction_type ?? "").toUpperCase() === "PAYMENT"));
  if (approved.length !== 1) return { ok: false as const, reason: "PROVIDER_APPROVED_TRANSACTION_COUNT_INVALID" };
  const transaction = approved[0];
  const transactionId = nonEmpty(transaction.id, 128) ?? nonEmpty(transaction.transaction_id, 128);
  if (!transactionId) return { ok: false as const, reason: "PROVIDER_TRANSACTION_ID_MISSING" };
  if (integerVnd(transaction.transaction_amount) !== request.expected_amount) return { ok: false as const, reason: "PROVIDER_TRANSACTION_AMOUNT_MISMATCH" };
  if (nonEmpty(transaction.transaction_currency, 16)?.toUpperCase() !== request.currency) return { ok: false as const, reason: "PROVIDER_TRANSACTION_CURRENCY_MISMATCH" };
  return { ok: true as const, orderId, transactionId, amount, currency };
}

async function markReview(request: Request, actorId: string, paymentRequest: PendingRequest, reason: string, providerOrderId?: string, providerTransactionId?: string) {
  const db = getRawDb();
  await db.batch([
    db.prepare(`UPDATE payment_requests SET status='REVIEW',mismatch_reason=?,provider_order_id=COALESCE(?,provider_order_id),provider_transaction_id=CASE
        WHEN EXISTS (SELECT 1 FROM payment_requests other WHERE other.provider_transaction_id=? AND other.id<>payment_requests.id)
        THEN provider_transaction_id ELSE COALESCE(?,provider_transaction_id) END,
        updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'`)
      .bind(reason, providerOrderId ?? null, providerTransactionId ?? null, providerTransactionId ?? null, paymentRequest.id),
    auditStatement(request, actorId, "SEPAY_PROVIDER_RECONCILIATION_REVIEW", "PAYMENT_REQUEST", paymentRequest.id,
      `Đối soát SePay cần kiểm tra ${paymentRequest.order_code}`, { reason, orderCode: paymentRequest.order_code, providerOrderId: providerOrderId ?? null, providerTransactionId: providerTransactionId ?? null }, true),
  ]);
}

async function settleCapturedOrder(request: Request, actorId: string, paymentRequest: PendingRequest, providerOrderId: string, providerTransactionId: string) {
  const db = getRawDb();
  const paymentId = id("pay");
  const loyaltyId = id("point");
  const idempotencyKey = `sepay-ipn-${paymentRequest.id}`;
  const reference = providerTransactionId.slice(0, 80);
  await db.batch([
    db.prepare(`INSERT INTO payments (id,invoice_id,method,amount,requested_amount,reference,idempotency_key,received_by)
      SELECT ?,r.invoice_id,'BANK_TRANSFER',r.expected_amount,r.expected_amount,?,?,r.created_by
      FROM payment_requests r JOIN invoices i ON i.id=r.invoice_id
      WHERE r.id=? AND r.status='PENDING' AND r.expected_amount=? AND r.currency=? AND i.status='ISSUED'
        AND (SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=i.id)+r.expected_amount<=i.total_amount
        AND NOT EXISTS (SELECT 1 FROM payment_requests WHERE provider_transaction_id=? AND id<>r.id)
        AND NOT EXISTS (SELECT 1 FROM payments WHERE idempotency_key=? OR (method IN ('BANK_TRANSFER','CARD','EWALLET') AND LOWER(TRIM(reference))=LOWER(TRIM(?))))`)
      .bind(paymentId, reference, idempotencyKey, paymentRequest.id, paymentRequest.expected_amount, paymentRequest.currency, providerTransactionId, idempotencyKey, reference),
    db.prepare(`UPDATE payment_requests SET status='PAID',provider_order_id=?,provider_transaction_id=?,paid_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND status='PENDING' AND EXISTS (SELECT 1 FROM payments WHERE id=? AND invoice_id=payment_requests.invoice_id AND amount=payment_requests.expected_amount)`)
      .bind(providerOrderId, providerTransactionId, paymentRequest.id, paymentId),
    db.prepare(`UPDATE invoices SET status='PAID',paid_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND status='ISSUED' AND (SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=invoices.id)=total_amount`)
      .bind(paymentRequest.invoice_id),
    db.prepare(`INSERT INTO loyalty_transactions (id,membership_id,points,reason,reference_type,reference_id)
      SELECT ?,m.id,CAST(i.total_amount/10000 AS INTEGER),'Tích điểm thanh toán','INVOICE',i.id
      FROM invoices i JOIN memberships m ON m.customer_id=i.customer_id AND m.active=1
      WHERE i.id=? AND i.status='PAID' AND i.total_amount>=10000
        AND NOT EXISTS (SELECT 1 FROM loyalty_transactions WHERE reference_type='INVOICE' AND reference_id=i.id) LIMIT 1`)
      .bind(loyaltyId, paymentRequest.invoice_id),
    db.prepare(`UPDATE memberships SET points=points+(SELECT points FROM loyalty_transactions WHERE id=?),updated_at=CURRENT_TIMESTAMP
      WHERE id=(SELECT membership_id FROM loyalty_transactions WHERE id=?)`)
      .bind(loyaltyId, loyaltyId),
    auditStatement(request, actorId, "SEPAY_PROVIDER_RECONCILIATION_SETTLED", "PAYMENT_REQUEST", paymentRequest.id,
      `SePay xác nhận thanh toán qua API ${paymentRequest.order_code}`, { orderCode: paymentRequest.order_code, providerOrderId, providerTransactionId, amount: paymentRequest.expected_amount, source: "AUTHENTICATED_PROVIDER_ORDER_DETAIL" },
      { sql: "EXISTS (SELECT 1 FROM payments WHERE id=? AND invoice_id=?)", bindings: [paymentId, paymentRequest.invoice_id] }),
  ]);
}

export async function reconcileSePayInvoice(request: Request, actorId: string, invoiceId: string) {
  const invoice = await queryOne<{ id: string; status: string; total_amount: number }>(
    "SELECT id,status,total_amount FROM invoices WHERE id=?", invoiceId);
  if (!invoice) throw new Error("INVOICE_NOT_FOUND");
  const pending = await queryAll<PendingRequest>(`SELECT id,invoice_id,order_code,expected_amount,currency,created_by,expires_at
    FROM payment_requests WHERE invoice_id=? AND provider='SEPAY' AND status='PENDING' ORDER BY created_at DESC LIMIT 20`, invoiceId);
  if (!pending.length) return { invoiceStatus: invoice.status, requestCount: 0, settledRequestId: null, reviewCount: 0 };
  const effective = await effectiveSettings();
  if (effective.settings.environment === "production" && !effective.ipn.autoVerifiedApproved) {
    throw new Error("SEPAY_PRODUCTION_RECONCILIATION_NOT_APPROVED");
  }


  const captured: Array<{ request: PendingRequest; orderId: string; transactionId: string }> = [];
  let reviewCount = 0;
  for (const item of pending) {
    let order: ProviderOrder | null;
    try { order = await providerOrderDetail(item.order_code); }
    catch (error) {
      const code = error instanceof Error ? error.message : "SEPAY_PROVIDER_UNAVAILABLE";
      if (code === "SEPAY_NOT_CONFIGURED") throw new Error(code);
      if (/^SEPAY_PROVIDER_REJECTED_[45]\d\d$/.test(code) || code === "SEPAY_PROVIDER_REDIRECT_REJECTED" || code === "SEPAY_PROVIDER_UNREACHABLE" || code === "SEPAY_PROVIDER_INVALID_RESPONSE") {
        throw new Error(code);
      }
      throw new Error("SEPAY_PROVIDER_RECONCILIATION_UNAVAILABLE");
    }
    if (!order) continue;
    const providerStatus = nonEmpty(order.order_status, 64)?.toUpperCase() ?? "";
    if (!providerStatus) throw new Error("SEPAY_PROVIDER_INVALID_RESPONSE");
    if (providerStatus !== "CAPTURED") continue;
    const validated = validateCapturedOrder(order, item);
    if (!validated.ok) {
      await markReview(request, actorId, item, validated.reason, nonEmpty(order.order_id, 128) ?? nonEmpty(order.id, 128) ?? undefined);
      reviewCount += 1;
      continue;
    }
    captured.push({ request: item, orderId: validated.orderId, transactionId: validated.transactionId });
  }

  let settledRequestId: string | null = null;
  for (const item of captured) {
    const current = await queryOne<{ status: string; total_amount: number; paid: number }>(`SELECT i.status,i.total_amount,
      (SELECT COALESCE(SUM(p.amount),0) FROM payments p WHERE p.invoice_id=i.id) AS paid FROM invoices i WHERE i.id=?`, item.request.invoice_id);
    const key = `sepay-ipn-${item.request.id}`;
    const existing = await queryOne<{ id: string; amount: number; reference: string | null }>(
      "SELECT id,amount,reference FROM payments WHERE idempotency_key=? AND invoice_id=?", key, item.request.invoice_id);
    if (existing && existing.amount === item.request.expected_amount && existing.reference === item.transactionId.slice(0, 80)) {
      await getRawDb().prepare("UPDATE payment_requests SET status='PAID',provider_order_id=?,provider_transaction_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'")
        .bind(item.orderId, item.transactionId, item.request.id).run();
      settledRequestId ??= item.request.id;
      continue;
    }
    if (existing) {
      await markReview(request, actorId, item.request, "PROVIDER_LEDGER_CONFLICT", item.orderId, item.transactionId);
      reviewCount += 1;
      continue;
    }
    if (!current || current.status !== "ISSUED" || current.paid + item.request.expected_amount > current.total_amount) {
      await markReview(request, actorId, item.request, "DUPLICATE_CAPTURE_OR_INVOICE_ALREADY_SETTLED", item.orderId, item.transactionId);
      reviewCount += 1;
      continue;
    }
    await settleCapturedOrder(request, actorId, item.request, item.orderId, item.transactionId);
    const paid = await queryOne<{ id: string }>("SELECT id FROM payments WHERE idempotency_key=? AND invoice_id=? AND reference=? AND amount=?", key, item.request.invoice_id, item.transactionId.slice(0, 80), item.request.expected_amount);
    if (paid) settledRequestId ??= item.request.id;
    else {
      await markReview(request, actorId, item.request, "PROVIDER_CAPTURE_NOT_APPLIED_TO_INVOICE", item.orderId, item.transactionId);
      reviewCount += 1;
    }
  }
  const finalInvoice = await queryOne<{ status: string; total_amount: number; paid: number }>(`SELECT i.status,i.total_amount,
    (SELECT COALESCE(SUM(p.amount),0) FROM payments p WHERE p.invoice_id=i.id) AS paid FROM invoices i WHERE i.id=?`, invoiceId);
  const finalRequests = await queryAll<{ id: string; order_code: string; expected_amount: number; status: string; mismatch_reason: string | null }>(
    `SELECT id,order_code,expected_amount,status,mismatch_reason FROM payment_requests WHERE invoice_id=? AND provider='SEPAY' ORDER BY created_at DESC LIMIT 20`, invoiceId);
  return { invoiceStatus: finalInvoice?.status ?? invoice.status, totalAmount: finalInvoice?.total_amount ?? invoice.total_amount,
    paidAmount: finalInvoice?.paid ?? 0, requestCount: pending.length, settledRequestId, reviewCount, requests: finalRequests };
}
