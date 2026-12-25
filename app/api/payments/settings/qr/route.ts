import { AppError, assertSameOrigin, jsonNoStore } from "@/lib/server";
import { paymentApiError } from "@/lib/payment-api";
import { saveSettings, storedSettings, requirePaymentAdmin } from "@/lib/payment-settings";
import { storeImage } from "@/lib/image-assets";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    await requirePaymentAdmin(request);
    const previous = await storedSettings();
    if (!previous.schemaReady) throw new AppError("Cần áp dụng migration cấu hình thanh toán trước khi tải ảnh QR.", 503);

    const uploaded = await storeImage(request);
    await saveSettings(request, {
      expectedVersion: previous.version,
      bank: { ...previous.settings.bank, qrImageId: uploaded.id },
    });
    return jsonNoStore({ ok: true, data: { imageId: uploaded.id } });
  } catch (error) {
    return paymentApiError(error);
  }
}
