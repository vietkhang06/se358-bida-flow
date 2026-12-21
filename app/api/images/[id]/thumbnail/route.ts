import { AppError, assertSameOrigin, auditStatement, getRawDb, jsonNoStore, queryOne } from "@/lib/server";
import { paymentApiError } from "@/lib/payment-api";
import { boundedImage, imageActor, imageDimensions, type ImageAsset } from "@/lib/image-assets";

export async function PUT(request: Request, context:{params:Promise<{id:string}>}) {
  try {
    assertSameOrigin(request);const {id}=await context.params;
    if(!/^img_[a-f0-9-]{36}$/.test(id))throw new AppError("Không tìm thấy ảnh.",404);
    const asset=await queryOne<ImageAsset>("SELECT * FROM image_assets WHERE id=? AND deleted_at IS NULL",id);
    if(!asset)throw new AppError("Không tìm thấy ảnh.",404);
    const user=await imageActor(request,asset.purpose);const bytes=await boundedImage(request);
    const mime=request.headers.get("content-type")?.split(";")[0]??"";const dimensions=imageDimensions(bytes,mime);
    if(bytes.length>65536 || dimensions.width>512 || dimensions.height>512)throw new AppError("Ảnh thu nhỏ tối đa 512 × 512 và 64 KB.",413);
    const db=getRawDb();const results=await db.batch([
      db.prepare(`UPDATE image_assets SET thumbnail_content=?,thumbnail_mime_type=? WHERE id=? AND deleted_at IS NULL
        AND (SELECT COALESCE(SUM(byte_length+COALESCE(length(thumbnail_content),0)),0) FROM image_assets)
          -COALESCE(length(thumbnail_content),0)+?<=16777216`).bind(bytes.buffer,mime,id,bytes.length),
      auditStatement(request,user.id,"IMAGE_THUMBNAIL_SAVED","IMAGE",id,"Cập nhật ảnh thu nhỏ",undefined,true),
    ]);
    if(!results[0].meta.changes)throw new AppError("Ảnh đã thay đổi hoặc kho ảnh đã đầy.",409);
    return jsonNoStore({ok:true,data:{id,thumbnailUrl:`/api/images/${id}?variant=thumbnail`,...dimensions}});
  } catch(error) {return paymentApiError(error);}
}
