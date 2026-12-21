import { assertSameOrigin, discardRequestBody, getRawDb, queryOne, requireUser, responseError } from "@/lib/server";
import { MAX_STORED_AVATAR_BYTES, MAX_STORED_AVATAR_LABEL } from "@/lib/avatar";
import { isValidAvatarImage } from "@/lib/avatar-validation";

function detectedImageType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

function encode(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decode(value: string) {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

const privateHeaders = { "Cache-Control": "private, no-store", Vary: "Cookie", "X-Content-Type-Options": "nosniff" };

export async function GET(request: Request) {
  try {
    const user = await requireUser(request);
    const row = await queryOne<{ media_type: string; image_base64: string }>("SELECT media_type, image_base64 FROM user_avatars WHERE user_id=?", user.id);
    if (!row) return new Response(null, { status: 404, headers: privateHeaders });
    return new Response(decode(row.image_base64), { headers: { ...privateHeaders, "Content-Type": row.media_type } });
  } catch (error) { return responseError(error); }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser(request, "PROFILE_MANAGE");
    const contentLength = Number(request.headers.get("content-length"));
    if (!Number.isFinite(contentLength) || contentLength <= 0) return new Response("Yêu cầu tải ảnh thiếu kích thước.", { status: 411, headers: privateHeaders });
    if (contentLength > MAX_STORED_AVATAR_BYTES + 8192) return new Response(`Ảnh vượt quá ${MAX_STORED_AVATAR_LABEL}.`, { status: 413, headers: privateHeaders });
    const form = await request.formData();
    const image = form.get("image");
    if (!(image instanceof File) || image.size === 0) return new Response("Chọn ảnh PNG, JPEG hoặc WebP.", { status: 400, headers: privateHeaders });
    if (image.size > MAX_STORED_AVATAR_BYTES) return new Response(`Ảnh vượt quá ${MAX_STORED_AVATAR_LABEL}.`, { status: 413, headers: privateHeaders });
    const bytes = new Uint8Array(await image.arrayBuffer());
    const mediaType = detectedImageType(bytes);
    if (!mediaType || mediaType !== image.type || !isValidAvatarImage(bytes, mediaType)) return new Response("Chỉ hỗ trợ ảnh PNG, JPEG hoặc WebP hợp lệ.", { status: 400, headers: privateHeaders });
    await getRawDb().prepare("INSERT INTO user_avatars (user_id, media_type, image_base64) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET media_type=excluded.media_type, image_base64=excluded.image_base64, updated_at=CURRENT_TIMESTAMP").bind(user.id, mediaType, encode(bytes)).run();
    return new Response(null, { status: 204, headers: privateHeaders });
  } catch (error) { return responseError(error); }
  finally { await discardRequestBody(request, 2 * MAX_STORED_AVATAR_BYTES); }
}
