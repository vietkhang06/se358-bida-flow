import { assertSameOrigin, audit, jsonNoStore } from "@/lib/server";
import { paymentApiError } from "@/lib/payment-api";
import { effectiveSettings, requirePaymentAdmin } from "@/lib/payment-settings";
import { getSePayUrls } from "@/lib/sepay";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requirePaymentAdmin(request);
    const { settings: s, version } = await effectiveSettings();
    if (!s.merchantId || !s.merchantSecret) return jsonNoStore({ error: "SePay chưa được cấu hình.", code: "SEPAY_NOT_CONFIGURED" }, { status: 503 });
    let code = "PROVIDER_NETWORK_UNCERTAIN"; let status = 502;
    let providerStatus: number | null = null;
    let networkErrorType: string | null = null;
    try {
      // Official, read-only list endpoint. Discard response without logging order/PII data.
      const auth = btoa(String.fromCharCode(...new TextEncoder().encode(`${s.merchantId}:${s.merchantSecret}`)));
      const response = await fetch(`${getSePayUrls(s.environment).apiBaseUrl}/v1/order?per_page=1&page=1`, {
        headers: { Authorization: `Basic ${auth}`, Accept: "application/json", "Content-Type": "application/json" },
        // Cloudflare Workers supports only "follow" and "manual". Use manual so a redirect
        // cannot forward the Basic credential to another host.
        redirect: "manual", signal: AbortSignal.timeout(8000),
      });
      void response.body?.cancel().catch(() => {});
      providerStatus = response.status;
      if (response.status === 200) { code = "PROVIDER_VERIFIED"; status = 200; }
      else if (response.status === 401 || response.status === 403) { code = "PROVIDER_CREDENTIALS_REJECTED"; status = 422; }
      else if (response.status === 429) { code = "PROVIDER_RATE_LIMITED"; status = 429; }
      else if (response.status >= 300 && response.status < 400) { code = "PROVIDER_REDIRECT_REJECTED"; status = 502; }
      else { code = "PROVIDER_ERROR"; status = 502; }
    } catch (error) {
      // Keep diagnostics useful without logging the URL, request headers or credentials.
      networkErrorType = error instanceof Error ? error.name.slice(0, 40) : "UnknownError";
      if (error instanceof DOMException && error.name === "TimeoutError") { code = "PROVIDER_TIMEOUT"; status = 504; }
    }
    await audit(request, user.id, "PAYMENT_PROVIDER_VERIFIED", "PAYMENT_CONFIGURATION", String(version), "Kiểm tra kết nối cổng thanh toán", { version, outcome: code, providerStatus, networkErrorType });
    const error = code === "PROVIDER_ERROR" && providerStatus !== null
      ? `SePay trả về HTTP ${providerStatus}. Hãy kiểm tra quyền Merchant Sandbox và cấu hình tài khoản.`
      : code === "PROVIDER_REDIRECT_REJECTED" ? "SePay trả về redirect bất ngờ; yêu cầu đã bị chặn để bảo vệ khóa xác thực."
      : code === "PROVIDER_TIMEOUT" ? "SePay không phản hồi trong 8 giây. Hãy kiểm tra kết nối rồi thử lại."
      : code === "PROVIDER_NETWORK_UNCERTAIN" ? "Worker không thể hoàn tất kết nối HTTPS tới SePay. Hãy kiểm tra DNS, TLS và outbound network của runtime."
      : undefined;
    return jsonNoStore({ ok: status === 200, code, ...(error ? { error } : {}), providerStatus, data: { providerVerified: status === 200, configurationVersion: version, ipnVerified: false, paymentStatusUpdated: false } }, { status });
  } catch (error) { return paymentApiError(error); }
}
