import {
  AppError,
  discardRequestBody,
  assertSameOrigin,
  audit,
  getRawDb,
  id,
  jsonNoStore,
  queryOne,
  requireUser,
  responseError,
} from "@/lib/server";
import { SePayPaymentGateway } from "@/lib/sepay";
import { effectiveSettings } from "@/lib/payment-settings";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser(request, "PAYMENTS_MANAGE");

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError("Dữ liệu JSON không hợp lệ.", 400, "INVALID_JSON");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new AppError("Payload không hợp lệ.", 400, "INVALID_PAYLOAD");
    }
    const input = body as Record<string, unknown>;
    const invoiceId = typeof input.invoiceId === "string" ? input.invoiceId.trim() : "";
    if (!invoiceId) {
      throw new AppError("Thiếu mã hóa đơn.", 400, "INVALID_PAYLOAD");
    }

    const rawAmount = input.amount;
    let requestedAmount = 0;
    if (rawAmount !== undefined && rawAmount !== null && rawAmount !== "") {
      const parsed = typeof rawAmount === "number" ? rawAmount : Number(rawAmount);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new AppError("Số tiền thanh toán phải là số nguyên VND không âm.", 400, "INVALID_PAYLOAD");
      }
      requestedAmount = parsed;
    }

    const idempotencyKey =
      typeof input.idempotencyKey === "string" && input.idempotencyKey.trim()
        ? input.idempotencyKey.trim().slice(0, 128)
        : `sepay-${invoiceId}-${crypto.randomUUID()}`;

    const invoice = await queryOne<{ id: string; code: string; status: string; total_amount: number }>(
      "SELECT id, code, status, total_amount FROM invoices WHERE id = ?",
      invoiceId,
    );
    if (!invoice) {
      throw new AppError("Không tìm thấy hóa đơn.", 404, "NOT_FOUND");
    }
    if (invoice.status !== "ISSUED") {
      throw new AppError("Chỉ có thể khởi tạo thanh toán SePay cho hóa đơn đang chờ thanh toán (ISSUED).", 409, "CONFLICT");
    }

    const paidRow = await queryOne<{ total: number }>(
      "SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE invoice_id = ?",
      invoiceId,
    );
    const alreadyPaid = paidRow?.total ?? 0;
    const remaining = Math.max(0, invoice.total_amount - alreadyPaid);
    if (remaining <= 0) {
      throw new AppError("Hóa đơn không còn số dư cần thu qua SePay. Vui lòng tất toán trực tiếp nếu tổng tiền 0 VND.", 409, "CONFLICT");
    }

    const expectedAmount = requestedAmount > 0 ? requestedAmount : remaining;
    if (expectedAmount > remaining) {
      throw new AppError("Số tiền yêu cầu vượt quá số dư còn lại của hóa đơn.", 400, "INVALID_PAYLOAD");
    }

    const existingByKey = await queryOne<{
      id: string;
      invoice_id: string;
      order_code: string;
      expected_amount: number;
      currency: string;
      status: string;
      idempotency_key: string;
      expires_at: string;
      checkout_url: string | null;
    }>(
      `SELECT id, invoice_id, order_code, expected_amount, currency, status, idempotency_key, expires_at, checkout_url
       FROM payment_requests WHERE idempotency_key = ?`,
      idempotencyKey,
    );

    const effective = await effectiveSettings();
    const cfg = effective.settings;
    const gateway = cfg.merchantId && cfg.merchantSecret ? new SePayPaymentGateway(cfg) : null;
    if (!gateway) {
      // A prior request may already have reached the provider. Only a new key
      // with no persisted request has a proven mutation-free configuration failure.
      return jsonNoStore({
        error: existingByKey
          ? "Cấu hình SePay không khả dụng. Giữ nguyên yêu cầu cũ và liên hệ quản trị viên để đối soát."
          : "SePay chưa được cấu hình. Vui lòng liên hệ quản trị viên hoặc chọn phương thức khác.",
        code: existingByKey ? "SEPAY_RECONCILIATION_REQUIRED" : "SEPAY_NOT_CONFIGURED",
      }, { status: 503 });
    }

    const origin = new URL(request.url).origin;
    const buildReturnUrls = (orderCode: string) => {
      const baseReturn = cfg.returnUrl ?? `${origin}/?sepay=return&order=${encodeURIComponent(orderCode)}`;
      const baseCancel = cfg.cancelUrl ?? `${origin}/?sepay=cancel&order=${encodeURIComponent(orderCode)}`;
      return {
        successUrl: baseReturn,
        errorUrl: `${origin}/?sepay=error&order=${encodeURIComponent(orderCode)}`,
        cancelUrl: baseCancel,
      };
    };

    type ExistingRequest = NonNullable<typeof existingByKey>;
    const replayResponse = async (existingByKey: ExistingRequest) => {
      if (existingByKey.invoice_id !== invoiceId || existingByKey.expected_amount !== expectedAmount) {
        throw new AppError("Idempotency key đã gắn với yêu cầu thanh toán SePay khác.", 409, "CONFLICT");
      }
      const urls = buildReturnUrls(existingByKey.order_code);
      const checkout = await gateway.createCheckoutPayload({
        orderCode: existingByKey.order_code,
        amount: existingByKey.expected_amount,
        description: `Thanh toan hoa don ${invoice.code}`,
        ...urls,
      });
      return jsonNoStore({
        ok: true,
        data: {
          deduplicated: true,
          paymentRequest: {
            id: existingByKey.id,
            invoiceId: existingByKey.invoice_id,
            orderCode: existingByKey.order_code,
            expectedAmount: existingByKey.expected_amount,
            currency: existingByKey.currency,
            status: existingByKey.status,
            idempotencyKey: existingByKey.idempotency_key,
            expiresAt: existingByKey.expires_at,
          },
          checkout,
        },
      });
    };
    if (existingByKey) return replayResponse(existingByKey);

    const requestId = id("payreq");
    const stamp = new Date().toISOString().replace(/\D/g, "").slice(2, 14);
    const orderCode = `BF-${stamp}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const urls = buildReturnUrls(orderCode);
    const checkout = await gateway.createCheckoutPayload({
      orderCode,
      amount: expectedAmount,
      description: `Thanh toan hoa don ${invoice.code}`,
      ...urls,
    });

    const inserted = await getRawDb()
      .prepare(
        `INSERT INTO payment_requests
         (id, invoice_id, provider, channel, order_code, expected_amount, currency, status, idempotency_key, checkout_url, created_by, expires_at, configuration_version)
         SELECT ?, ?, 'SEPAY', 'AUTO_VERIFIED', ?, ?, 'VND', 'PENDING', ?, ?, ?, ?, ?
         WHERE COALESCE((SELECT MAX(version) FROM payment_configuration_versions),0)=?
           AND NOT EXISTS(SELECT 1 FROM payment_requests WHERE idempotency_key=?)
           AND EXISTS(SELECT 1 FROM invoices i WHERE i.id=? AND i.status='ISSUED'
             AND i.total_amount-(SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=i.id)>=?)`,
      )
      .bind(requestId, invoiceId, orderCode, expectedAmount, idempotencyKey, checkout.checkoutUrl, user.id, expiresAt, effective.version, effective.version, idempotencyKey, invoiceId, expectedAmount)
      .run();
    if (!inserted.meta.changes) {
      const raced = await queryOne<ExistingRequest>("SELECT id,invoice_id,order_code,expected_amount,currency,status,idempotency_key,expires_at,checkout_url FROM payment_requests WHERE idempotency_key=?",idempotencyKey);
      if (raced) return replayResponse(raced);
      throw new AppError("Cấu hình hoặc số dư đã thay đổi. Vui lòng tải lại và thử với cùng khóa chống trùng.",409,"CONFLICT");
    }

    await audit(request, user.id, "SEPAY_CHECKOUT_INIT", "PAYMENT_REQUEST", requestId, `Khởi tạo thanh toán SePay ${orderCode}`, {
      invoiceId,
      orderCode,
      expectedAmount,
    });

    return jsonNoStore({
      ok: true,
      data: {
        deduplicated: false,
        paymentRequest: {
          id: requestId,
          invoiceId,
          orderCode,
          expectedAmount,
          currency: "VND",
          status: "PENDING",
          idempotencyKey,
          expiresAt,
        },
        checkout,
      },
    });
  } catch (error) {
    return responseError(error, { includeCode: true });
  } finally {
    await discardRequestBody(request);
  }
}
