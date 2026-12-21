import { billableSeconds, segmentAmount } from "@/lib/play-time";
import type { ActionErrorCode, ActionFieldIssue } from "@/lib/action-contract";
import { env } from "cloudflare:workers";

export type AppUser = {
  id: string;
  email: string;
  username: string | null;
  fullName: string;
  phone: string | null;
  roleCode: string;
  roleName: string;
  status: string;
  permissions: string[];
};

export const PERMISSIONS = [
  ["USERS_MANAGE", "Quản lý tài khoản", "accounts"],
  ["ROLES_MANAGE", "Phân quyền", "accounts"],
  ["TABLES_VIEW", "Xem sơ đồ bàn", "tables"],
  ["TABLES_MANAGE", "Quản lý bàn và khu vực", "tables"],
  ["TABLE_STATUS", "Cập nhật trạng thái bàn", "tables"],
  ["SESSIONS_MANAGE", "Quản lý phiên chơi", "sessions"],
  ["RESERVATIONS_MANAGE", "Quản lý đặt bàn", "reservations"],
  ["PRICES_MANAGE", "Quản lý loại bàn và bảng giá", "pricing"],
  ["PRODUCTS_MANAGE", "Quản lý sản phẩm và dịch vụ", "products"],
  ["ORDERS_MANAGE", "Quản lý order", "orders"],
  ["CUSTOMERS_MANAGE", "Quản lý khách hàng", "customers"],
  ["MEMBERSHIPS_MANAGE", "Quản lý hội viên", "customers"],
  ["INVOICES_VIEW", "Xem hóa đơn", "billing"],
  ["INVOICES_MANAGE", "Lập và điều chỉnh hóa đơn", "billing"],
  ["PAYMENTS_MANAGE", "Thanh toán hóa đơn", "billing"],
  ["INVENTORY_MANAGE", "Quản lý kho", "inventory"],
  ["SHIFTS_MANAGE", "Mở và chốt ca", "shifts"],
  ["SHIFTS_HISTORY", "Xem lịch sử ca", "shifts"],
  ["REPORTS_VIEW", "Xem báo cáo", "reports"],
  ["AUDIT_VIEW", "Xem nhật ký hoạt động", "audit"],
  ["PROFILE_MANAGE", "Quản lý hồ sơ cá nhân", "profile"],
] as const;

const ROLES = [
  ["role_admin", "ADMIN", "Quản trị hệ thống", "Toàn quyền hệ thống"],
  ["role_manager", "MANAGER", "Quản lý", "Quản lý vận hành và báo cáo"],
  ["role_cashier", "CASHIER", "Thu ngân", "Bàn, đặt bàn, hóa đơn và ca"],
  ["role_service", "SERVICE", "Nhân viên phục vụ", "Bàn, phiên chơi và order"],
  ["role_warehouse", "WAREHOUSE", "Nhân viên kho", "Nhập, xuất và kiểm kê kho"],
] as const;

const ROLE_PERMISSIONS: Record<string, string[]> = {
  ADMIN: PERMISSIONS.map(([code]) => code),
  MANAGER: PERMISSIONS.map(([code]) => code),
  CASHIER: ["TABLES_VIEW", "TABLE_STATUS", "SESSIONS_MANAGE", "RESERVATIONS_MANAGE", "ORDERS_MANAGE", "CUSTOMERS_MANAGE", "INVOICES_VIEW", "INVOICES_MANAGE", "PAYMENTS_MANAGE", "SHIFTS_MANAGE", "PROFILE_MANAGE"],
  SERVICE: ["TABLES_VIEW", "TABLE_STATUS", "SESSIONS_MANAGE", "ORDERS_MANAGE", "INVOICES_VIEW", "PROFILE_MANAGE"],
  WAREHOUSE: ["PRODUCTS_MANAGE", "INVENTORY_MANAGE", "PROFILE_MANAGE"],
};

export function getRawDb(): D1Database {
  if (!env.DB) throw new Error("Cơ sở dữ liệu chưa được cấu hình.");
  return env.DB;
}

export async function queryAll<T = Record<string, unknown>>(sql: string, ...values: unknown[]): Promise<T[]> {
  const result = await getRawDb().prepare(sql).bind(...values).all<T>();
  return result.results ?? [];
}

export async function queryOne<T = Record<string, unknown>>(sql: string, ...values: unknown[]): Promise<T | null> {
  return (await getRawDb().prepare(sql).bind(...values).first<T>()) ?? null;
}

export function nowIso() { return new Date().toISOString(); }
export function id(prefix: string) { return `${prefix}_${crypto.randomUUID()}`; }
export function code(prefix: string) {
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(2, 14);
  return `${prefix}-${stamp}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string) {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

const PBKDF2_ITERATIONS = 100_000;

export function randomToken(size = 32) {
  return bytesToBase64(crypto.getRandomValues(new Uint8Array(size))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashPassword(password: string, existingSalt?: string) {
  const saltBytes = existingSalt ? base64ToBytes(existingSalt) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations: PBKDF2_ITERATIONS }, key, 256);
  return { hash: bytesToBase64(new Uint8Array(bits)), salt: bytesToBase64(saltBytes) };
}

export async function verifyPassword(password: string, salt: string, expected: string) {
  const actual = (await hashPassword(password, salt)).hash;
  const a = new TextEncoder().encode(actual);
  const b = new TextEncoder().encode(expected);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function normalizeEmail(value: string) { return value.trim().toLowerCase(); }
export function validatePassword(value: string) {
  return value.length >= 10 && /[a-z]/.test(value) && /[A-Z]/.test(value) && /\d/.test(value) && /[^A-Za-z0-9]/.test(value);
}

export async function ensureSystemCatalog() {
  const db = getRawDb();
  const existingRoles = new Set((await queryAll<{ id: string }>("SELECT id FROM roles")).map((role) => role.id));
  const statements: D1PreparedStatement[] = [];
  for (const [roleId, roleCode, name, description] of ROLES) {
    statements.push(db.prepare("INSERT OR IGNORE INTO roles (id, code, name, description, is_system) VALUES (?, ?, ?, ?, 1)").bind(roleId, roleCode, name, description));
  }
  for (const [permissionCode, name, module] of PERMISSIONS) {
    statements.push(db.prepare("INSERT OR IGNORE INTO permissions (id, code, name, module) VALUES (?, ?, ?, ?)").bind(`perm_${permissionCode.toLowerCase()}`, permissionCode, name, module));
  }
  for (const [roleId, roleCode] of ROLES) {
    if (existingRoles.has(roleId)) continue;
    for (const permissionCode of ROLE_PERMISSIONS[roleCode]) {
      statements.push(db.prepare("INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)").bind(roleId, `perm_${permissionCode.toLowerCase()}`));
    }
  }
  await db.batch(statements);
}

function cookieValue(request: Request, name: string) {
  const pair = (request.headers.get("cookie") ?? "").split(";").map((item) => item.trim()).find((item) => item.startsWith(`${name}=`));
  try { return pair ? decodeURIComponent(pair.slice(name.length + 1)) : null; } catch { return null; }
}

export function authCookie(token: string) {
  return `bidaflow_session=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${60 * 60 * 24 * 7}`;
}

export function clearAuthCookie() {
  return "bidaflow_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0";
}

export async function createSession(userId: string) {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const expires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  await getRawDb().prepare("INSERT INTO user_sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)").bind(id("ses"), userId, tokenHash, expires).run();
  return token;
}

export async function deleteSession(request: Request) {
  const token = cookieValue(request, "bidaflow_session");
  if (token) await getRawDb().prepare("DELETE FROM user_sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
}

export async function currentUser(request: Request): Promise<AppUser | null> {
  const token = cookieValue(request, "bidaflow_session");
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await queryOne<Record<string, string | null>>(`
    SELECT u.id, u.email, u.username, u.full_name, u.phone, u.status,
           r.code AS role_code, r.name AS role_name,
           GROUP_CONCAT(p.code) AS permission_codes,
           MAX(CASE WHEN datetime(s.last_seen_at) <= datetime('now', '-60 seconds') THEN 1 ELSE 0 END) AS needs_touch
    FROM user_sessions s
    JOIN users u ON u.id = s.user_id
    JOIN roles r ON r.id = u.role_id
    LEFT JOIN role_permissions rp ON rp.role_id = r.id
    LEFT JOIN permissions p ON p.id = rp.permission_id
    WHERE s.token_hash = ? AND datetime(s.expires_at) > datetime('now') AND u.status = 'ACTIVE'
    GROUP BY u.id, r.id
  `, tokenHash);
  if (!row) return null;
  if (Number(row.needs_touch ?? 0) === 1) {
    await getRawDb().prepare("UPDATE user_sessions SET last_seen_at = CURRENT_TIMESTAMP WHERE token_hash = ?").bind(tokenHash).run();
  }
  return {
    id: row.id!, email: row.email!, username: row.username, fullName: row.full_name!, phone: row.phone,
    roleCode: row.role_code!, roleName: row.role_name!, status: row.status!,
    permissions: row.role_code === "ADMIN" ? PERMISSIONS.map(([value]) => value) : (row.permission_codes ?? "").split(",").filter(Boolean),
  };
}

export async function requireUser(request: Request, permission?: string) {
  const user = await currentUser(request);
  if (!user) throw new AppError("Bạn cần đăng nhập để tiếp tục.", 401, "UNAUTHENTICATED");
  if (permission && user.roleCode !== "ADMIN" && !user.permissions.includes(permission)) {
    throw new AppError("Bạn không có quyền thực hiện thao tác này.", 403, "FORBIDDEN");
  }
  return user;
}

export function assertSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) throw new AppError("Yêu cầu không hợp lệ.", 403, "ORIGIN_DENIED");
}

const SENSITIVE_NORMALIZED_KEYS = new Set([
  "password",
  "newpassword",
  "currentpassword",
  "confirmpassword",
  "passwordhash",
  "passwordsalt",
  "token",
  "sessiontoken",
  "accesstoken",
  "refreshtoken",
  "cookie",
  "secret",
  "setupcode",
  "invitationcode",
  "authorization",
  "apikey",
]);

function isSensitiveAuditKey(key: string): boolean {
  const normalized = key.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  return SENSITIVE_NORMALIZED_KEYS.has(normalized);
}

function sanitizeAuditSummary(summary: string): string {
  return summary
    .replace(/[\r\n\t]+/g, " ")
    .replace(
      /(password(?:_?hash|_?salt)?|new_?password|current_?password|confirm_?password|session_?token|access_?token|refresh_?token|token|cookie|secret|setup_?code|invitation_?code|api_?key|authorization)\s*[:=]\s*\S+/gi,
      "$1=[REDACTED]",
    )
    .trim()
    .slice(0, 500);
}

function sanitizeAuditMetadata(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[TRUNCATED]";
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitizeAuditMetadata(item, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveAuditKey(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeAuditMetadata(v, depth + 1);
      }
    }
    return out;
  }
  if (typeof value === "string") return value.slice(0, 500);
  return value;
}

export const NO_STORE_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

export function jsonNoStore(data: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  for (const [k, v] of Object.entries(NO_STORE_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  return Response.json(data, { ...init, headers });
}

export function auditStatement(
  request: Request,
  actorId: string | null,
  action: string,
  entityType: string,
  entityId: string | null,
  summary: string,
  metadata?: unknown,
  condition: boolean | { sql: string; bindings: readonly string[] } = false,
) {
  const guard = typeof condition === "object" ? condition : { sql: condition ? "changes()>0" : "1", bindings: [] };
  const safeSummary = sanitizeAuditSummary(summary);
  const safeMetadata = metadata !== undefined ? JSON.stringify(sanitizeAuditMetadata(metadata)) : null;
  return getRawDb()
    .prepare(`INSERT INTO audit_logs (id, actor_id, action, entity_type, entity_id, summary, metadata_json, ip_address)
    SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}`)
    .bind(id("log"), actorId, action, entityType, entityId, safeSummary, safeMetadata, request.headers.get("cf-connecting-ip"), ...guard.bindings);
}

export async function audit(request: Request, actorId: string | null, action: string, entityType: string, entityId: string | null, summary: string, metadata?: unknown) {
  await auditStatement(request, actorId, action, entityType, entityId, summary, metadata).run();
}

export class AppError extends Error {
  status: number;
  code?: ActionErrorCode;
  issues?: ActionFieldIssue[];
  constructor(message: string, status = 400, code?: ActionErrorCode, issues?: ActionFieldIssue[]) {
    super(message);
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

function defaultActionErrorCode(status: number): ActionErrorCode {
  if (status === 401) return "UNAUTHENTICATED";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 409) return "CONFLICT";
  if (status >= 500) return "INTERNAL_ERROR";
  return "BUSINESS_RULE";
}

/**
 * Drain an unread request body so the keep-alive connection can be reused.
 *
 * When a route rejects early (401/403) without reading the body, the unread
 * bytes desynchronize the socket under local Wrangler/miniflare and stall the
 * next request on that connection. Fully reading the body (not just cancelling
 * the stream) guarantees the connection is drained.
 */
// Stop after the chunk that reaches the threshold. This is not an upload size limit.
const REJECTED_BODY_DRAIN_MAX_BYTES = 1024 * 1024;
const REJECTED_BODY_DRAIN_TIMEOUT_MS = 2000;

export async function discardRequestBody(request: Request, maxBytes = REJECTED_BODY_DRAIN_MAX_BYTES): Promise<void> {
  const body = request.body;
  if (!body || request.bodyUsed || body.locked) return;

  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), REJECTED_BODY_DRAIN_TIMEOUT_MS);
  const signal = AbortSignal.any([request.signal, deadline.signal]);
  let bytes = 0;
  try {
    // Flush small rejected uploads without buffering them or delaying error responses indefinitely.
    await body.pipeTo(new WritableStream<Uint8Array>({
      write(chunk) {
        bytes += chunk.byteLength;
        if (bytes >= maxBytes) deadline.abort();
      },
    }), { signal, preventCancel: true });
  } catch {
    // Cancellation is best effort. A stalled source must not hold the original HTTP response.
    void body.cancel().catch(() => {});
  } finally {
    clearTimeout(timer);
  }
}

export function responseError(error: unknown, options?: { includeCode?: boolean }) {
  const includeCode = options?.includeCode === true;
  if (error instanceof AppError) {
    if (!includeCode) return jsonNoStore({ error: error.message }, { status: error.status });
    const code = error.code ?? defaultActionErrorCode(error.status);
    return jsonNoStore(
      {
        error: error.message,
        code,
        ...(error.issues?.length ? { issues: error.issues } : {}),
      },
      { status: error.status },
    );
  }
  console.error(error);
  return jsonNoStore(
    includeCode
      ? { error: "Hệ thống đang bận. Vui lòng thử lại.", code: "INTERNAL_ERROR" as ActionErrorCode }
      : { error: "Hệ thống đang bận. Vui lòng thử lại." },
    { status: 500 },
  );
}

export async function activeHourlyRate(tableId: string, at = new Date()) {
  const table = await queryOne<{ table_type_id: string; base_hourly_rate: number }>(`
    SELECT bt.table_type_id, tt.base_hourly_rate FROM billiard_tables bt JOIN table_types tt ON tt.id = bt.table_type_id WHERE bt.id = ? AND bt.active = 1
  `, tableId);
  if (!table) throw new AppError("Không tìm thấy bàn đang hoạt động.", 404);
  const vietnam = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Ho_Chi_Minh", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(at);
  const weekday = vietnam.find((part) => part.type === "weekday")?.value ?? "Sun";
  const dayIndex = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(weekday);
  const hour = Number(vietnam.find((part) => part.type === "hour")?.value ?? 0) % 24;
  const minute = Number(vietnam.find((part) => part.type === "minute")?.value ?? 0);
  const minuteOfDay = hour * 60 + minute;
  const rules = await queryAll<{ hourly_rate: number; days_mask: number; start_minute: number; end_minute: number }>(`
    SELECT hourly_rate, days_mask, start_minute, end_minute FROM price_rules
    WHERE table_type_id = ? AND active = 1
      AND (effective_from IS NULL OR julianday(effective_from) <= julianday(?)) AND (effective_to IS NULL OR julianday(effective_to) > julianday(?))
    ORDER BY priority DESC, created_at DESC
  `, table.table_type_id, at.toISOString(), at.toISOString());
  const matching = rules.find((rule) => (rule.days_mask & (1 << dayIndex)) !== 0 && minuteOfDay >= rule.start_minute && minuteOfDay < rule.end_minute);
  return matching?.hourly_rate ?? table.base_hourly_rate;
}

export async function sessionTiming(sessionId: string, endAt = new Date()) {
  const segments = await queryAll<{ id: string; started_at: string; ended_at: string | null; hourly_rate: number }>(
    "SELECT id, started_at, ended_at, hourly_rate FROM session_segments WHERE session_id = ? ORDER BY started_at", sessionId,
  );
  const pauses = await queryAll<{ segment_id: string; started_at: string; ended_at: string | null }>(
    "SELECT segment_id, started_at, ended_at FROM session_pauses WHERE session_id = ?", sessionId,
  );
  let seconds = 0, amount = 0;
  for (const segment of segments) {
    const active = billableSeconds(segment, pauses.filter((pause) => pause.segment_id === segment.id), endAt);
    seconds += active;
    amount += segmentAmount(active, segment.hourly_rate);
  }
  return { seconds, amount, sampledAt: endAt.toISOString() };
}

export async function sessionTimingsBatch(sessionIds: string[], endAt = new Date()) {
  const result = new Map<string, { seconds: number; amount: number; sampledAt: string }>();
  const sampledAt = endAt.toISOString();
  if (!sessionIds.length) return result;
  const uniqueIds = [...new Set(sessionIds)];
  const chunkSize = 80;
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => "?").join(",");
    const [segments, pauses] = await Promise.all([
      queryAll<{ id: string; session_id: string; started_at: string; ended_at: string | null; hourly_rate: number }>(
        `SELECT id, session_id, started_at, ended_at, hourly_rate FROM session_segments WHERE session_id IN (${placeholders}) ORDER BY started_at`,
        ...chunk,
      ),
      queryAll<{ session_id: string; segment_id: string; started_at: string; ended_at: string | null }>(
        `SELECT session_id, segment_id, started_at, ended_at FROM session_pauses WHERE session_id IN (${placeholders})`,
        ...chunk,
      ),
    ]);
    for (const sid of chunk) {
      const segs = segments.filter((seg) => seg.session_id === sid);
      const sesPauses = pauses.filter((pause) => pause.session_id === sid);
      let seconds = 0;
      let amount = 0;
      for (const seg of segs) {
        const active = billableSeconds(seg, sesPauses.filter((pause) => pause.segment_id === seg.id), endAt);
        seconds += active;
        amount += segmentAmount(active, seg.hourly_rate);
      }
      result.set(sid, { seconds, amount, sampledAt });
    }
  }
  return result;
}

export async function calculateSessionAmount(sessionId: string, endAt = new Date()) {
  return (await sessionTiming(sessionId, endAt)).amount;
}
