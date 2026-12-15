import { discardRequestBody, jsonNoStore } from "@/lib/server";
import { processSePayIpnRequest } from "@/lib/sepay-ipn";

export async function POST(request: Request) {
  try {
    const result = await processSePayIpnRequest(request);
    return jsonNoStore(result.body, { status: result.statusCode });
  } catch (error) {
    console.error("SePay IPN unexpected error:", error instanceof Error ? error.message : "unknown");
    return jsonNoStore(
      { error: "Lỗi nội bộ khi xử lý IPN.", code: "INTERNAL_ERROR" },
      { status: 500 },
    );
  } finally {
    await discardRequestBody(request);
  }
}

export function GET() {
  return jsonNoStore(
    { error: "Method Not Allowed", code: "METHOD_NOT_ALLOWED" },
    { status: 405, headers: { Allow: "POST" } },
  );
}
