import { checkoutReadiness, effectiveSettings } from "@/lib/payment-settings";
import { jsonNoStore, requireUser } from "@/lib/server";
import { paymentApiError } from "@/lib/payment-api";

export async function GET(request: Request) {
  try {
    await requireUser(request, "PAYMENTS_MANAGE");
    const ready = checkoutReadiness(await effectiveSettings(), request.url);
    return jsonNoStore({ ok: true, data: { sepay: ready.code === null } });
  } catch (error) { return paymentApiError(error); }
}
