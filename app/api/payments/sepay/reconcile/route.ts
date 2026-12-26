import { assertSameOrigin, AppError, discardRequestBody, jsonNoStore, requireUser, responseError } from "@/lib/server";
import { boundedJson } from "@/lib/payment-api";
import { reconcileSePayInvoice } from "@/lib/sepay-reconciliation";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser(request, "PAYMENTS_MANAGE");
    const body = await boundedJson(request) as Record<string, unknown> | null;
    const invoiceId = typeof body?.invoiceId === "string" ? body.invoiceId.trim() : "";
    if (!invoiceId || invoiceId.length > 128) throw new AppError("Thiếu mã hóa đơn hợp lệ.", 400, "INVALID_PAYLOAD");
    try {
      const result = await reconcileSePayInvoice(request, user.id, invoiceId);
      return jsonNoStore({ ok: true, data: result });
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (code === "INVOICE_NOT_FOUND") throw new AppError("Không tìm thấy hóa đơn.", 404, "NOT_FOUND");
      if (code === "SEPAY_PRODUCTION_RECONCILIATION_NOT_APPROVED") throw new AppError("Đối soát tự động chưa được chủ hệ thống duyệt.", 403, "FORBIDDEN");
      const safeCode = /^(SEPAY_NOT_CONFIGURED|SEPAY_PROVIDER_REDIRECT_REJECTED|SEPAY_PROVIDER_UNREACHABLE|SEPAY_PROVIDER_INVALID_RESPONSE|SEPAY_PROVIDER_REJECTED_[45]\d\d|SEPAY_PROVIDER_RECONCILIATION_UNAVAILABLE)$/.test(code)
        ? code : "SEPAY_PROVIDER_RECONCILIATION_UNAVAILABLE";
      console.warn("SePay provider reconciliation unavailable", safeCode);
      throw new AppError(`Chưa thể đối soát với SePay (${safeCode}). Vui lòng kiểm tra lại trạng thái hóa đơn trước khi thử lại.`, 503);
    }
  } catch (error) {
    return responseError(error, { includeCode: true });
  } finally {
    await discardRequestBody(request);
  }
}
