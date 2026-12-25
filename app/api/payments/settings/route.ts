import { env } from "cloudflare:workers";
import { assertSameOrigin, jsonNoStore } from "@/lib/server";
import { boundedJson, paymentApiError } from "@/lib/payment-api";
import { configurationKeyReadiness, effectiveSettings, maskedSettings, requirePaymentAdmin, saveSettings } from "@/lib/payment-settings";

export async function GET(request: Request) {
  try {
    await requirePaymentAdmin(request);
    return jsonNoStore({ ok: true, data: { ...maskedSettings(await effectiveSettings()), runtime: {
      merchantIdPresent: Boolean(env.SEPAY_MERCHANT_ID?.trim()), merchantSecretPresent: Boolean(env.SEPAY_MERCHANT_SECRET?.trim()),
      ipnSecretPresent: Boolean(env.SEPAY_IPN_SECRET?.trim()), ipnHmacSecretPresent: Boolean(env.SEPAY_IPN_HMAC_SECRET?.trim()), masterKeyPresent: Boolean(env.PAYMENT_SETTINGS_KEY),
      masterKeyStatus: configurationKeyReadiness(),
    } } });
  } catch (error) { return paymentApiError(error); }
}
export async function PUT(request: Request) {
  try { assertSameOrigin(request); await requirePaymentAdmin(request); return await saveSettings(request, await boundedJson(request)); }
  catch (error) { return paymentApiError(error); }
}
