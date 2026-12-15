import {
  AppError,
  discardRequestBody,
  assertSameOrigin,
  audit,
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
    const note = typeof body?.note === "string" ? body.note.trim().slice(0, 200) : "";
    if (!requestId || note.length < 3) {
      throw new AppError("Cần cung cấp paymentRequestId và ghi chú đối soát (tối thiểu 3 ký tự).", 400, "INVALID_PAYLOAD");
    }

    const pr = await queryOne<{ id: string; invoice_id: string; order_code: string; status: string }>(
      "SELECT id, invoice_id, order_code, status FROM payment_requests WHERE id = ?",
      requestId,
    );
    if (!pr) {
      throw new AppError("Không tìm thấy yêu cầu thanh toán.", 404, "NOT_FOUND");
    }
    if (pr.status !== "REVIEW") {
      throw new AppError("Chỉ có thể đóng đối soát cho yêu cầu đang ở trạng thái REVIEW.", 409, "CONFLICT");
    }

    await getRawDb()
      .prepare(
        "UPDATE payment_requests SET status = 'FAILED', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'REVIEW'",
      )
      .bind(pr.id)
      .run();

    await audit(
      request,
      user.id,
      "SEPAY_REVIEW_RESOLVED",
      "PAYMENT_REQUEST",
      pr.id,
      `Đã đối soát yêu cầu SePay ${pr.order_code}: ${note}`,
      { invoiceId: pr.invoice_id, orderCode: pr.order_code, note },
    );

    return jsonNoStore({ ok: true, data: { id: pr.id, status: "FAILED" } });
  } catch (error) {
    return responseError(error);
  } finally {
    await discardRequestBody(request);
  }
}
