import {
  AppError,
  getRawDb,
  jsonNoStore,
  queryAll,
  queryOne,
  requireUser,
  responseError,
} from "@/lib/server";

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    if (
      user.roleCode !== "ADMIN" &&
      !user.permissions.includes("INVOICES_VIEW") &&
      !user.permissions.includes("PAYMENTS_MANAGE")
    ) {
      throw new AppError("Bạn không có quyền thực hiện thao tác này.", 403, "FORBIDDEN");
    }

    const url = new URL(request.url);
    const invoiceId = url.searchParams.get("invoiceId")?.trim() ?? "";
    const orderCode = url.searchParams.get("orderCode")?.trim() ?? "";
    if (!invoiceId && !orderCode) {
      throw new AppError("Cần cung cấp invoiceId hoặc orderCode.", 400, "INVALID_PAYLOAD");
    }

    const db = getRawDb();
    await db
      .prepare(
        `UPDATE payment_requests
         SET status = 'EXPIRED', updated_at = CURRENT_TIMESTAMP
         WHERE status = 'PENDING' AND expires_at <= ?
           AND (? = '' OR order_code = ?)
           AND (? = '' OR invoice_id = ?)
           AND NOT EXISTS (
             SELECT 1 FROM payments p
             WHERE p.invoice_id = payment_requests.invoice_id
               AND p.idempotency_key = 'sepay-ipn-' || payment_requests.id
           )`,
      )
      .bind(new Date().toISOString(), orderCode, orderCode, invoiceId, invoiceId)
      .run();

    const requests = orderCode
      ? await queryAll(
          `SELECT id, invoice_id, provider, channel, order_code, expected_amount, currency, status,
                  idempotency_key, provider_order_id, provider_transaction_id, mismatch_reason,
                  expires_at, paid_at, created_at
           FROM payment_requests WHERE order_code = ? ORDER BY created_at DESC`,
          orderCode,
        )
      : await queryAll(
          `SELECT id, invoice_id, provider, channel, order_code, expected_amount, currency, status,
                  idempotency_key, provider_order_id, provider_transaction_id, mismatch_reason,
                  expires_at, paid_at, created_at
           FROM payment_requests WHERE invoice_id = ? ORDER BY created_at DESC LIMIT 20`,
          invoiceId,
        );

    const targetInvoiceId = invoiceId || ((requests[0] as { invoice_id?: string } | undefined)?.invoice_id ?? "");
    let invoiceSummary: { id: string; status: string; totalAmount: number; paidAmount: number; remainingAmount: number } | null = null;
    if (targetInvoiceId) {
      const inv = await queryOne<{ id: string; status: string; total_amount: number }>(
        "SELECT id, status, total_amount FROM invoices WHERE id = ?",
        targetInvoiceId,
      );
      if (inv) {
        const paidRow = await queryOne<{ total: number }>(
          "SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE invoice_id = ?",
          inv.id,
        );
        const paidAmount = paidRow?.total ?? 0;
        invoiceSummary = {
          id: inv.id,
          status: inv.status,
          totalAmount: inv.total_amount,
          paidAmount,
          remainingAmount: Math.max(0, inv.total_amount - paidAmount),
        };
      }
    }

    return jsonNoStore({
      ok: true,
      data: {
        requests,
        invoice: invoiceSummary,
      },
    });
  } catch (error) {
    return responseError(error);
  }
}
