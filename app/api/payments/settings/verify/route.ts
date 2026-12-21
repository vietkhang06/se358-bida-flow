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
    try {
      // Official, read-only list endpoint. Discard response without logging order/PII data.
      const auth = btoa(String.fromCharCode(...new TextEncoder().encode(`${s.merchantId}:${s.merchantSecret}`)));
      const response = await fetch(`${getSePayUrls(s.environment).apiBaseUrl}/v1/order?per_page=1&page=1`, {
        headers: { Authorization: `Basic ${auth}`, Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(8000),
      });
      void response.body?.cancel().catch(() => {});
      if (response.status === 200) { code = "PROVIDER_VERIFIED"; status = 200; }
      else if (response.status === 401 || response.status === 403) { code = "PROVIDER_CREDENTIALS_REJECTED"; status = 422; }
      else if (response.status === 429) { code = "PROVIDER_RATE_LIMITED"; status = 429; }
      else { code = "PROVIDER_ERROR"; status = 502; }
    } catch { /* Deliberately do not expose provider errors or authorization data. */ }
    await audit(request, user.id, "PAYMENT_PROVIDER_VERIFIED", "PAYMENT_CONFIGURATION", String(version), "Kiểm tra kết nối cổng thanh toán", { version, outcome: code });
    return jsonNoStore({ ok: status === 200, code, data: { providerVerified: status === 200, configurationVersion: version, ipnVerified: false, paymentStatusUpdated: false } }, { status });
  } catch (error) { return paymentApiError(error); }
}
