import { env } from "cloudflare:workers";
import { isValidAvatarImage } from "@/lib/avatar-validation";
import { AppError, auditStatement, getRawDb, id, queryOne, requireUser } from "@/lib/server";
import { requirePaymentAdmin } from "@/lib/payment-settings";

export const MAX_IMAGE_BYTES = 256 * 1024;
export type ImageAsset = { id: string; purpose: string; product_id: string | null; mime_type: string; byte_length: number; width: number; height: number; storage: "D1" | "R2"; object_key: string; content: ArrayBuffer | number[] | null; thumbnail_content?:ArrayBuffer|number[]|null; thumbnail_mime_type?:string|null };
export function imageDimensions(bytes: Uint8Array, mime: string) {
  if (!isValidAvatarImage(bytes, mime)) throw new AppError("Ảnh không hợp lệ. Chỉ hỗ trợ PNG, JPEG và WebP.");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0; let height = 0;
  if (mime === "image/png") { width = v.getUint32(16); height = v.getUint32(20); }
  if (mime === "image/jpeg") {
    let offset = 2;
    while (offset + 4 < bytes.length) {
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++]; const length = v.getUint16(offset);
      if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) { height = v.getUint16(offset + 3); width = v.getUint16(offset + 5); break; }
      if (length < 2) break;
      offset += length;
    }
  }
  if (mime === "image/webp") {
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const name = String.fromCharCode(...bytes.subarray(offset, offset + 4)); const n = v.getUint32(offset + 4, true); const s = offset + 8;
      if (name === "VP8X") { if (bytes[s] & 2) throw new AppError("Không hỗ trợ ảnh động."); width = 1 + bytes[s+4] + (bytes[s+5]<<8) + (bytes[s+6]<<16); height = 1 + bytes[s+7] + (bytes[s+8]<<8) + (bytes[s+9]<<16); break; }
      if (name === "VP8 ") { width = v.getUint16(s+6,true)&0x3fff; height = v.getUint16(s+8,true)&0x3fff; break; }
      if (name === "VP8L") { const bits=v.getUint32(s+1,true); width=(bits&0x3fff)+1; height=((bits>>>14)&0x3fff)+1; break; }
      offset += 8+n+(n&1);
    }
  }
  if (!width || !height || width > 2048 || height > 2048 || width * height > 4194304) throw new AppError("Ảnh vượt quá kích thước 2048 × 2048.");
  return { width, height };
}
export async function imageActor(request: Request, purpose: string) {
  if (purpose === "BANK_QR") return requirePaymentAdmin(request);
  if (purpose !== "PRODUCT") throw new AppError("Mục đích ảnh không hợp lệ.");
  return requireUser(request, "PRODUCTS_MANAGE");
}
export async function boundedImage(request: Request) {
  const reader = request.body?.getReader(); if (!reader) throw new AppError("Thiếu ảnh.");
  const bytes = new Uint8Array(MAX_IMAGE_BYTES); let length = 0;
  try { while (true) { const p = await reader.read(); if (p.done) break;
    if (length + p.value.byteLength > MAX_IMAGE_BYTES) { void reader.cancel().catch(() => {}); throw new AppError("Ảnh vượt quá 256 KB. Vui lòng nén ảnh trước khi tải lên.", 413); }
    bytes.set(p.value, length); length += p.value.byteLength;
  } } finally { reader.releaseLock(); }
  if (!length) throw new AppError("Thiếu ảnh.");
  return bytes.slice(0, length);
}
export async function storeImage(request: Request) {
  const url = new URL(request.url); const purpose = url.searchParams.get("purpose") ?? "";
  const user = await imageActor(request, purpose);
  const productId = url.searchParams.get("productId"); const replaceId = url.searchParams.get("replaceId");
  if (purpose === "PRODUCT" && (!productId || !await queryOne("SELECT id FROM products WHERE id=?", productId))) throw new AppError("Sản phẩm không tồn tại.", 404);
  if (purpose === "BANK_QR" && productId) throw new AppError("Thông tin ảnh không hợp lệ.");
  const old = replaceId ? await queryOne<ImageAsset>("SELECT * FROM image_assets WHERE id=? AND deleted_at IS NULL", replaceId) : null;
  if (replaceId && (!old || old.purpose !== purpose || old.product_id !== productId)) throw new AppError("Ảnh cần thay thế không hợp lệ.", 409);
  if (purpose === "BANK_QR" && replaceId) throw new AppError("Tải ảnh QR mới, sau đó cập nhật cấu hình để thay thế an toàn.", 409);
  const bytes = await boundedImage(request); const mime = request.headers.get("content-type")?.split(";")[0] ?? "";
  const dimensions = imageDimensions(bytes, mime); const assetId = id("img"); const objectKey = `images/${assetId}`;
  const storage = env.BUCKET ? "R2" : "D1";
  const db = getRawDb();
  // A bounded total includes soft-deleted objects. Admins can purge unattached assets.
  const capacity = "(SELECT COALESCE(SUM(byte_length+COALESCE(length(thumbnail_content),0)),0) FROM image_assets) + ? <= 16777216";
  if (storage === "R2") {
    // Durable intent survives a crash between object upload and metadata commit.
    await db.prepare("INSERT INTO image_cleanup_queue(object_key) VALUES (?)").bind(objectKey).run();
    await env.BUCKET!.put(objectKey, bytes, { httpMetadata: { contentType: mime } });
  }
  try {
    const results = await db.batch([
      db.prepare("UPDATE image_assets SET deleted_at=CURRENT_TIMESTAMP WHERE id=? AND deleted_at IS NULL AND " + capacity).bind(replaceId ?? "", bytes.length),
      db.prepare(`INSERT INTO image_assets(id,purpose,product_id,mime_type,byte_length,width,height,storage,object_key,content,created_by)
        SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${capacity}
        AND (? IS NULL OR EXISTS(SELECT 1 FROM image_assets WHERE id=? AND deleted_at IS NOT NULL))`)
        .bind(assetId,purpose,productId,mime,bytes.length,dimensions.width,dimensions.height,storage,objectKey,storage === "D1" ? bytes.buffer : null,user.id,bytes.length,replaceId,replaceId),
      auditStatement(request,user.id,"IMAGE_UPLOADED","IMAGE",assetId,"Tải ảnh",{purpose,byteLength:bytes.length}, { sql:"EXISTS(SELECT 1 FROM image_assets WHERE id=?)", bindings:[assetId] }),
      db.prepare("DELETE FROM image_cleanup_queue WHERE object_key=? AND EXISTS(SELECT 1 FROM image_assets WHERE id=?)").bind(objectKey,assetId),
    ]);
    if (!results[1].meta.changes) throw new AppError("Kho ảnh đã đầy hoặc ảnh đã thay đổi.", 409);
  } catch (error) {
    if (storage === "R2") { try { await env.BUCKET!.delete(objectKey); await db.prepare("DELETE FROM image_cleanup_queue WHERE object_key=?").bind(objectKey).run(); } catch {
      await db.prepare("INSERT OR IGNORE INTO image_cleanup_queue(object_key) VALUES (?)").bind(objectKey).run();
    } }
    throw error;
  }
  return { id: assetId, purpose, productId, mimeType: mime, byteLength: bytes.length, ...dimensions, url: `/api/images/${assetId}` };
}
export async function imageResponse(asset: ImageAsset, thumbnail=false) {
  if(thumbnail && asset.thumbnail_content && asset.thumbnail_mime_type) {
    asset={...asset,storage:"D1",content:asset.thumbnail_content,mime_type:asset.thumbnail_mime_type};
  }
  const headers = { "Content-Type": asset.mime_type, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'; sandbox", "Content-Disposition": "inline", "Referrer-Policy": "no-referrer", "Cross-Origin-Resource-Policy": "same-origin", Vary:"Cookie, Authorization" };
  if (asset.storage === "D1") return new Response(Array.isArray(asset.content) ? new Uint8Array(asset.content) : asset.content, { headers });
  if (!env.BUCKET) throw new AppError("Kho ảnh chưa sẵn sàng.", 503);
  const object = await env.BUCKET.get(asset.object_key); if (!object) throw new AppError("Không tìm thấy ảnh.", 404);
  return new Response(object.body, { headers });
}
