import {
  AppError, assertSameOrigin, audit, authCookie, createSession, jsonNoStore, normalizeEmail,
  queryOne, responseError, sha256Hex, verifyPassword,
} from "@/lib/server";

const MAX_FAILED_LOGINS_PER_IDENTITY = 10;

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const body = await request.json() as Record<string, string>;
    const identity = normalizeEmail(String(body.identity ?? ""));
    const identityHash = identity ? await sha256Hex(identity) : "";
    if (identityHash) {
      const recentFailures = await queryOne<{ count: number }>(
        `SELECT COUNT(*) AS count FROM audit_logs
         WHERE action = 'LOGIN_FAILED' AND entity_id = ? AND datetime(created_at) >= datetime('now', '-15 minutes')`,
        identityHash,
      );
      if (Number(recentFailures?.count ?? 0) >= MAX_FAILED_LOGINS_PER_IDENTITY) {
        throw new AppError("Quá nhiều lần đăng nhập thất bại. Vui lòng thử lại sau ít phút.", 429);
      }
    }
    const row = await queryOne<{ id: string; email: string; password_hash: string; password_salt: string; status: string }>(
      "SELECT id, email, password_hash, password_salt, status FROM users WHERE lower(email) = ? OR lower(username) = ?", identity, identity,
    );
    if (!row || !(await verifyPassword(String(body.password ?? ""), row.password_salt, row.password_hash))) {
      if (identityHash) {
        await audit(request, row?.id ?? null, "LOGIN_FAILED", "AUTH_ATTEMPT", identityHash, "Đăng nhập thất bại");
      }
      throw new AppError("Email/tên đăng nhập hoặc mật khẩu không đúng.", 401);
    }
    if (row.status !== "ACTIVE") throw new AppError("Tài khoản đang bị khóa. Vui lòng liên hệ quản lý.", 403);
    const token = await createSession(row.id);
    await queryOne("UPDATE users SET last_login_at = CURRENT_TIMESTAMP WHERE id = ? RETURNING id", row.id);
    await audit(request, row.id, "LOGIN", "USER", row.id, "Đăng nhập hệ thống");
    return jsonNoStore({ ok: true }, { headers: { "Set-Cookie": authCookie(token) } });
  } catch (error) { return responseError(error); }
}
