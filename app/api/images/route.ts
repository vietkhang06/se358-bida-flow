import { assertSameOrigin, jsonNoStore, queryAll, requireUser } from "@/lib/server";
import { paymentApiError } from "@/lib/payment-api";
import { storeImage } from "@/lib/image-assets";

export async function POST(request: Request) {
  try { assertSameOrigin(request); return jsonNoStore({ ok: true, data: await storeImage(request) }, { status: 201 }); }
  catch (error) { return paymentApiError(error); }
}
export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    if (!user.permissions.includes("PRODUCTS_MANAGE") && !user.permissions.includes("ORDERS_MANAGE") && user.roleCode !== "ADMIN") return jsonNoStore({error:"Không đủ quyền."},{status:403});
    return jsonNoStore({ok:true,data:await queryAll("SELECT id,product_id AS productId,mime_type AS mimeType,byte_length AS byteLength,width,height,(thumbnail_content IS NOT NULL) AS hasThumbnail FROM image_assets WHERE purpose='PRODUCT' AND deleted_at IS NULL LIMIT 500")});
  } catch (error) { return paymentApiError(error); }
}
