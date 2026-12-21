import { env } from "cloudflare:workers";
import { AppError, assertSameOrigin, auditStatement, getRawDb, queryOne, requireUser } from "@/lib/server";
import { paymentApiError } from "@/lib/payment-api";
import { imageActor, imageResponse, type ImageAsset } from "@/lib/image-assets";
import { effectiveSettings } from "@/lib/payment-settings";

type Context = { params: Promise<{id:string}> };
async function assetFor(context: Context, includeDeleted=false) {
  const {id}=await context.params;
  if (!/^img_[a-f0-9-]{36}$/.test(id)) throw new AppError("Không tìm thấy ảnh.",404);
  const asset=await queryOne<ImageAsset>("SELECT * FROM image_assets WHERE id=?"+(includeDeleted?"":" AND deleted_at IS NULL"),id);
  if (!asset) throw new AppError("Không tìm thấy ảnh.",404);
  return asset;
}
export async function GET(request: Request, context: Context) {
  try {
    const user=await requireUser(request); const asset=await assetFor(context);
    const permissions=asset.purpose === "PRODUCT" ? ["PRODUCTS_MANAGE","ORDERS_MANAGE"] : ["PAYMENTS_MANAGE"];
    if (user.roleCode !== "ADMIN" && !permissions.some(p=>user.permissions.includes(p))) throw new AppError("Không đủ quyền.",403);
    return await imageResponse(asset,new URL(request.url).searchParams.get("variant")==="thumbnail");
  } catch(error) {return paymentApiError(error);}
}
export async function DELETE(request: Request, context: Context) {
  try {
    assertSameOrigin(request); const asset=await assetFor(context,true); const user=await imageActor(request,asset.purpose);
    const current=await effectiveSettings();
    if (current.settings.bank.qrImageId === asset.id) throw new AppError("Ảnh QR đang được cấu hình sử dụng.",409);
    if (asset.purpose === "BANK_QR" && await queryOne("SELECT token_hash FROM payment_display_sessions WHERE expires_at>? AND revoked_at IS NULL LIMIT 1",Date.now())) throw new AppError("Còn màn hình thanh toán đang sử dụng ảnh QR.",409);
    // FK references from immutable configuration versions prevent deleting referenced QR assets.
    if (await queryOne("SELECT version FROM payment_configuration_versions WHERE qr_image_id=?",asset.id)) throw new AppError("Ảnh QR thuộc phiên bản cấu hình đã lưu và cần được giữ lại.",409);
    await getRawDb().batch([
      getRawDb().prepare("INSERT OR IGNORE INTO image_cleanup_queue(object_key) SELECT object_key FROM image_assets WHERE id=? AND storage='R2'").bind(asset.id),
      getRawDb().prepare("DELETE FROM image_assets WHERE id=?").bind(asset.id),
      auditStatement(request,user.id,"IMAGE_DELETED","IMAGE",asset.id,"Xóa ảnh",{purpose:asset.purpose}),
    ]);
    if (asset.storage === "R2" && env.BUCKET) {
      try { await env.BUCKET.delete(asset.object_key); await getRawDb().prepare("DELETE FROM image_cleanup_queue WHERE object_key=?").bind(asset.object_key).run(); }
      catch { /* Durable queue retains the retry; no deleted image is exposed. */ }
    }
    return new Response(null,{status:204});
  } catch(error) {return paymentApiError(error);}
}
