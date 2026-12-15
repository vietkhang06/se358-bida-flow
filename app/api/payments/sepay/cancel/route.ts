import {
  AppError,
  discardRequestBody,
  assertSameOrigin,
  auditStatement,
  getRawDb,
  jsonNoStore,
  queryOne,
  requireUser,
  responseError,
} from "@/lib/server";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser(request, "PAYMENTS_MANAGE");

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const requestId = typeof body?.paymentRequestId === "string" ? body.paymentRequestId.trim() : "";
    if (!requestId) {
      throw new AppError("Thiếu paymentRequestId.", 400, "INVALID_PAYLOAD");
    }

    const pr = await queryOne<{ id: string; invoice_id: string; order_code: string; status: string }>(
      "SELECT id, invoice_id, order_code, status FROM payment_requests WHERE id = ?",
      requestId,
    );
    if (!pr) {
      throw new AppError("Không tìm thấy yêu cầu thanh toán.", 404, "NOT_FOUND");
    }
    if (pr.status !== "PENDING") {
      return jsonNoStore({ ok: true, data: { id: pr.id, status: pr.status } });
    }

    const db = getRawDb();
    const [cancelled] = await db.batch([
      db.prepare(
        "UPDATE payment_requests SET status = 'CANCELLED', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'PENDING'",
      ).bind(pr.id),
      auditStatement(request, user.id, "SEPAY_CHECKOUT_CANCEL", "PAYMENT_REQUEST", pr.id, `Hủy yêu cầu SePay ${pr.order_code}`, {
        invoiceId: pr.invoice_id,
        orderCode: pr.order_code,
      }, true),
    ]);
    if (!cancelled.meta.changes) {
      const latest = await queryOne<{ status: string }>("SELECT status FROM payment_requests WHERE id = ?", pr.id);
      if (!latest) throw new AppError("Không tìm thấy yêu cầu thanh toán.", 404, "NOT_FOUND");
      return jsonNoStore({ ok: true, data: { id: pr.id, status: latest.status } });
    }

    return jsonNoStore({ ok: true, data: { id: pr.id, status: "CANCELLED" } });
  } catch (error) {
    return responseError(error);
  } finally {
    await discardRequestBody(request);
  }
}
