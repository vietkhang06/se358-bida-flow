import { AppError, jsonNoStore } from "@/lib/server";

export async function boundedJson(request: Request, maxBytes = 8192): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader();
  if (!reader) throw new AppError("Thiếu dữ liệu.");
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) {
      const part = await reader.read(); if (part.done) break;
      length += part.value.byteLength;
      if (length > maxBytes) { void reader.cancel().catch(() => {}); throw new AppError("Dữ liệu quá lớn.", 413); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw new AppError("Dữ liệu JSON không hợp lệ."); }
}
export function paymentApiError(error: unknown) {
  // Do not log unknown provider/crypto/database errors or serialize their text.
  return jsonNoStore({ error: error instanceof AppError ? error.message : "Không thể xử lý yêu cầu. Vui lòng liên hệ quản trị viên." }, { status: error instanceof AppError ? error.status : 500 });
}
