import { effectiveSettings } from "@/lib/payment-settings";
import { jsonNoStore, requireUser } from "@/lib/server";
import { paymentApiError } from "@/lib/payment-api";

export async function GET(request: Request) {
  try {
    await requireUser(request, "PAYMENTS_MANAGE");
    const { settings, ipn } = await effectiveSettings();
    return jsonNoStore({ ok: true, data: {
      sepay: Boolean(settings.merchantId && settings.merchantSecret &&
        (ipn.secretKeys.length || ipn.hmacSecrets.length) &&
        (settings.environment === "sandbox" || ipn.autoVerifiedApproved)),
    } });
  } catch (error) { return paymentApiError(error); }
}
