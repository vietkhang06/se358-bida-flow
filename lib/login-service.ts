import {
  AppError,
  assertSameOrigin,
  audit,
  authCookie,
  createSession,
  getRawDb,
  jsonNoStore,
  normalizeEmail,
  queryOne,
  responseError,
  sha256Hex,
  verifyPassword,
} from "@/lib/server";

export const MAX_FAILED_LOGINS_PER_IDENTITY = 10;
export const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

export type LoginDeps = {
  nowMs?: () => number;
  verifyPasswordFn?: typeof verifyPassword;
};

async function reserveLoginAttempt(scopeKey: string, nowMs: number): Promise<boolean> {
  const db = getRawDb();
  const row = await db
    .prepare(
      `INSERT INTO login_rate_limits (scope_key, window_started_at, attempt_count, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(scope_key) DO UPDATE SET
         window_started_at = CASE
           WHEN login_rate_limits.window_started_at + ? <= ? THEN excluded.window_started_at
           ELSE login_rate_limits.window_started_at
         END,
         attempt_count = CASE
           WHEN login_rate_limits.window_started_at + ? <= ? THEN 1
           ELSE login_rate_limits.attempt_count + 1
         END,
         updated_at = excluded.updated_at
       WHERE login_rate_limits.window_started_at + ? <= ?
          OR login_rate_limits.attempt_count < ?
       RETURNING attempt_count`,
    )
    .bind(
      scopeKey,
      nowMs,
      nowMs,
      LOGIN_RATE_LIMIT_WINDOW_MS,
      nowMs,
      LOGIN_RATE_LIMIT_WINDOW_MS,
      nowMs,
      LOGIN_RATE_LIMIT_WINDOW_MS,
      nowMs,
      MAX_FAILED_LOGINS_PER_IDENTITY,
    )
    .first<{ attempt_count: number }>();

  return Boolean(row && Number(row.attempt_count) >= 1);
}

async function releaseOwnReservation(scopeKey: string, nowMs: number): Promise<void> {
  // Release only this request's reserved slot without clearing concurrent or prior failures.
  await getRawDb()
    .prepare(
      `UPDATE login_rate_limits
       SET attempt_count = CASE WHEN attempt_count > 0 THEN attempt_count - 1 ELSE 0 END,
           updated_at = ?
       WHERE scope_key = ?
         AND window_started_at + ? > ?`,
    )
    .bind(nowMs, scopeKey, LOGIN_RATE_LIMIT_WINDOW_MS, nowMs)
    .run();
}

export async function handleLoginPost(request: Request, deps: LoginDeps = {}): Promise<Response> {
  const getNowMs = deps.nowMs ?? (() => Date.now());
  const verifyPwd = deps.verifyPasswordFn ?? verifyPassword;

  try {
    assertSameOrigin(request);
    const body = (await request.json()) as Record<string, unknown>;
    const identity = normalizeEmail(String(body.identity ?? ""));
    if (!identity) {
      throw new AppError("Email/tên đăng nhập hoặc mật khẩu không đúng.", 401);
    }

    const row = await queryOne<{
      id: string;
      email: string;
      password_hash: string;
      password_salt: string;
      status: string;
    }>(
      "SELECT id, email, password_hash, password_salt, status FROM users WHERE lower(email) = ? OR lower(username) = ?",
      identity,
      identity,
    );

    // Unify email & username of the same account under user:<id>; unknown identities use anon:<sha256>.
    const identityHash = await sha256Hex(identity);
    const scopeKey = row ? `user:${row.id}` : `anon:${identityHash}`;
    const attemptNowMs = getNowMs();

    const reserved = await reserveLoginAttempt(scopeKey, attemptNowMs);
    if (!reserved) {
      throw new AppError("Quá nhiều lần đăng nhập thất bại. Vui lòng thử lại sau ít phút.", 429);
    }

    let passwordValid = false;
    try {
      passwordValid = Boolean(row) && (await verifyPwd(String(body.password ?? ""), row!.password_salt, row!.password_hash));
    } catch (verifyErr) {
      // Unexpected verifier error: release own reservation so internal error does not consume quota.
      await releaseOwnReservation(scopeKey, getNowMs()).catch(() => undefined);
      throw verifyErr;
    }

    if (!row || !passwordValid) {
      await audit(
        request,
        row?.id ?? null,
        "LOGIN_FAILED",
        "AUTH_ATTEMPT",
        row?.id ?? identityHash,
        "Đăng nhập thất bại",
      );
      throw new AppError("Email/tên đăng nhập hoặc mật khẩu không đúng.", 401);
    }

    if (row.status !== "ACTIVE") {
      await releaseOwnReservation(scopeKey, getNowMs()).catch(() => undefined);
      throw new AppError("Tài khoản đang bị khóa. Vui lòng liên hệ quản lý.", 403);
    }

    const token = await createSession(row.id);
    await releaseOwnReservation(scopeKey, getNowMs());
    await queryOne("UPDATE users SET last_login_at = CURRENT_TIMESTAMP WHERE id = ? RETURNING id", row.id);
    await audit(request, row.id, "LOGIN", "USER", row.id, "Đăng nhập hệ thống");
    return jsonNoStore({ ok: true }, { headers: { "Set-Cookie": authCookie(token) } });
  } catch (error) {
    return responseError(error);
  }
}
