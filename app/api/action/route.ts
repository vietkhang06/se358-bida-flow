import { isActionName, validateActionPayload, type ActionName } from "@/lib/action-contract";
import { executeOperation, operationPermissions } from "@/lib/operations";
import {
  AppError, assertSameOrigin, audit, auditStatement, code, discardRequestBody, getRawDb,
  hashPassword, id, jsonNoStore, normalizeEmail, nowIso, queryAll, queryOne, randomToken, requireUser,
  responseError, sha256Hex, validatePassword, verifyPassword, type AppUser,
} from "@/lib/server";

const value = (data: Record<string, unknown>, key: string) => String(data[key] ?? "").trim();
const numberValue = (data: Record<string, unknown>, key: string) => Number(data[key] ?? 0);
const optional = (data: Record<string, unknown>, key: string) => value(data, key) || null;
const required = (data: Record<string, unknown>, key: string, label: string) => {
  const result = value(data, key);
  if (!result) throw new AppError(`${label} là bắt buộc.`);
  return result;
};
const hasPermission = (user: AppUser, permission: string) => user.roleCode === "ADMIN" || user.permissions.includes(permission);
const requireAny = (user: AppUser, permissions: string[]) => {
  if (!permissions.some((permission) => hasPermission(user, permission))) throw new AppError("Bạn không có quyền thực hiện thao tác này.", 403, "FORBIDDEN");
};

const LEGACY_ACTION_PERMISSIONS: Record<string, string[] | null> = {
  "profile.update": null,
  "password.change": null,
  "user.invite": ["USERS_MANAGE"],
  "user.update": ["USERS_MANAGE"],
  "role.permissions": ["ROLES_MANAGE"],
  "customer.save": ["CUSTOMERS_MANAGE"],
  "tier.save": ["MEMBERSHIPS_MANAGE"],
  "membership.save": ["MEMBERSHIPS_MANAGE"],
  "invoice.create": ["INVOICES_MANAGE"],
  "invoice.adjust": ["INVOICES_MANAGE"],
  "invoice.pay": ["PAYMENTS_MANAGE"],
  "invoice.cancel": ["INVOICES_MANAGE"],
  "invoice.split": ["INVOICES_MANAGE"],
  "invoice.merge": ["INVOICES_MANAGE"],
  "inventory.move": ["INVENTORY_MANAGE"],
  "replenish.request": ["INVENTORY_MANAGE"],
  "replenish.receive": ["INVENTORY_MANAGE"],
  "replenish.cancel": ["INVENTORY_MANAGE"],
  "stock.count": ["INVENTORY_MANAGE"],
  "shift.open": ["SHIFTS_MANAGE"],
  "shift.close": ["SHIFTS_MANAGE"],
  "shift.cashMovement": ["SHIFTS_MANAGE"],
};

function assertActionAuthorized(action: ActionName, user: AppUser) {
  if (Object.hasOwn(operationPermissions, action)) {
    if (!hasPermission(user, operationPermissions[action])) {
      throw new AppError("Bạn không có quyền thực hiện thao tác này.", 403, "FORBIDDEN");
    }
    if (["session.pause", "session.resume", "session.transfer"].includes(action) && !["ADMIN", "MANAGER", "CASHIER"].includes(user.roleCode)) {
      throw new AppError("Chỉ Thu ngân hoặc Quản lý được tạm dừng/tiếp tục/chuyển bàn.", 403, "FORBIDDEN");
    }
    return;
  }
  const requiredPerms = LEGACY_ACTION_PERMISSIONS[action];
  if (requiredPerms) requireAny(user, requiredPerms);
}

function isPlainObject(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

function classifyDbConstraintError(error: unknown): AppError | null {
  if (!(error instanceof Error)) return null;
  const maybeCode = (error as Error & { code?: unknown }).code;
  const dbCode = typeof maybeCode === "string" ? maybeCode : "";
  if (/UNIQUE constraint failed/i.test(error.message) || dbCode === "SQLITE_CONSTRAINT_UNIQUE") {
    return new AppError("Dữ liệu bị trùng hoặc trạng thái đã thay đổi. Vui lòng tải lại.", 400, "DB_CONSTRAINT");
  }
  if (/FOREIGN KEY constraint failed/i.test(error.message) || dbCode === "SQLITE_CONSTRAINT_FOREIGNKEY") {
    return new AppError("Dữ liệu liên quan không hợp lệ hoặc vẫn đang được sử dụng.", 400, "DB_CONSTRAINT");
  }
  if (/CHECK constraint failed|NOT NULL constraint failed/i.test(error.message) || dbCode.startsWith("SQLITE_CONSTRAINT")) {
    return new AppError("Dữ liệu không thỏa mãn ràng buộc hệ thống.", 400, "DB_CONSTRAINT");
  }
  return null;
}

function recalculateInvoiceStatement(invoiceId: string) {
  return getRawDb().prepare(`UPDATE invoices SET
    table_amount = COALESCE((SELECT SUM(amount) FROM invoice_items WHERE invoice_id = invoices.id AND source_type = 'TABLE'), 0),
    service_amount = MAX(0, COALESCE((SELECT SUM(amount) FROM invoice_items WHERE invoice_id = invoices.id), 0) - COALESCE((SELECT SUM(amount) FROM invoice_items WHERE invoice_id = invoices.id AND source_type = 'TABLE'), 0)),
    discount_amount = COALESCE((SELECT SUM(CASE WHEN type IN ('DISCOUNT','MEMBER_BENEFIT') THEN amount ELSE 0 END) FROM invoice_adjustments WHERE invoice_id = invoices.id), 0),
    surcharge_amount = COALESCE((SELECT SUM(CASE WHEN type = 'SURCHARGE' THEN amount ELSE 0 END) FROM invoice_adjustments WHERE invoice_id = invoices.id), 0),
    total_amount = MAX(0,
      COALESCE((SELECT SUM(amount) FROM invoice_items WHERE invoice_id = invoices.id), 0)
      - COALESCE((SELECT SUM(CASE WHEN type IN ('DISCOUNT','MEMBER_BENEFIT') THEN amount ELSE 0 END) FROM invoice_adjustments WHERE invoice_id = invoices.id), 0)
      + COALESCE((SELECT SUM(CASE WHEN type = 'SURCHARGE' THEN amount ELSE 0 END) FROM invoice_adjustments WHERE invoice_id = invoices.id), 0)
    ),
    updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status IN ('DRAFT', 'ISSUED')`).bind(invoiceId);
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser(request);
    let rawBody: unknown;
    try { rawBody = await request.json(); } catch { throw new AppError("JSON không hợp lệ.", 400, "INVALID_JSON"); }
    if (!isPlainObject(rawBody) || typeof rawBody.action !== "string" || (rawBody.payload !== undefined && !isPlainObject(rawBody.payload))) {
      throw new AppError("Yêu cầu không hợp lệ.", 400, "INVALID_REQUEST");
    }
    const action = rawBody.action;
    if (!isActionName(action)) {
      throw new AppError("Thao tác không được hỗ trợ.", 404, "ACTION_NOT_FOUND");
    }
    assertActionAuthorized(action, user);
    const validated = validateActionPayload(action, rawBody.payload ?? {});
    if (!validated.ok) {
      throw new AppError(validated.error, 400, "INVALID_PAYLOAD", validated.issues);
    }
    const payload = validated.data as Record<string, unknown>;
    const db = getRawDb();
    let result: unknown = null;

    if (Object.hasOwn(operationPermissions, action)) {
      return jsonNoStore({ ok: true, data: await executeOperation(action, payload, user, request) });
    }
    switch (action) {
      case "profile.update": {
        const fullName = required(payload, "fullName", "Họ tên");
        const phone = optional(payload, "phone");
        await db.prepare("UPDATE users SET full_name=?, phone=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(fullName, phone, user.id).run();
        await audit(request, user.id, "PROFILE_UPDATED", "USER", user.id, "Cập nhật hồ sơ cá nhân");
        break;
      }
      case "password.change": {
        const currentPassword = required(payload, "currentPassword", "Mật khẩu hiện tại");
        const newPassword = required(payload, "newPassword", "Mật khẩu mới");
        if (value(payload, "confirmPassword") !== newPassword) throw new AppError("Hai mật khẩu mới không trùng nhau.");
        if (!validatePassword(newPassword)) throw new AppError("Mật khẩu mới cần ít nhất 10 ký tự, gồm chữ hoa, chữ thường, số và ký tự đặc biệt.");
        const account = await queryOne<{ password_hash: string; password_salt: string }>("SELECT password_hash, password_salt FROM users WHERE id=?", user.id);
        if (!account || !(await verifyPassword(currentPassword, account.password_salt, account.password_hash))) throw new AppError("Mật khẩu hiện tại không đúng.");
        const hashed = await hashPassword(newPassword);
        await db.batch([
          db.prepare("UPDATE users SET password_hash=?, password_salt=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(hashed.hash, hashed.salt, user.id),
          auditStatement(request, user.id, "PASSWORD_CHANGED", "USER", user.id, "Đổi mật khẩu"),
        ]);
        break;
      }
      case "user.invite": {
        requireAny(user, ["USERS_MANAGE"]);
        const roleId = required(payload, "roleId", "Vai trò");
        if (!await queryOne("SELECT id FROM roles WHERE id=?", roleId)) throw new AppError("Vai trò không hợp lệ.");
        const rawCode = randomToken(12);
        const invitationId = id("inv");
        const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
        await db.batch([
          db.prepare("INSERT INTO invitations (id, code_hash, email, role_id, expires_at, created_by) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(invitationId, await sha256Hex(rawCode), optional(payload, "email") ? normalizeEmail(value(payload, "email")) : null, roleId, expiresAt, user.id),
          auditStatement(request, user.id, "INVITATION_CREATED", "INVITATION", invitationId, "Tạo mã mời nhân viên", { roleId }),
        ]);
        result = { invitationCode: rawCode, expiresAt };
        break;
      }
      case "user.update": {
        requireAny(user, ["USERS_MANAGE"]);
        const targetId = required(payload, "id", "Tài khoản");
        if (targetId === user.id && value(payload, "status") === "LOCKED") throw new AppError("Bạn không thể tự khóa tài khoản của mình.");
        const roleId = required(payload, "roleId", "Vai trò");
        if (targetId === user.id && roleId !== `role_${user.roleCode.toLowerCase()}`) {
          throw new AppError("Bạn không thể tự thay đổi vai trò của tài khoản đang đăng nhập.", 403);
        }
        const status = value(payload, "status") === "LOCKED" ? "LOCKED" : "ACTIVE";
        const statements: D1PreparedStatement[] = [
          db.prepare("UPDATE users SET full_name=?, phone=?, role_id=?, status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?")
            .bind(required(payload, "fullName", "Họ tên"), optional(payload, "phone"), roleId, status, targetId),
        ];
        if (status === "LOCKED") statements.push(db.prepare("DELETE FROM user_sessions WHERE user_id=?").bind(targetId));
        statements.push(auditStatement(request, user.id, "USER_UPDATED", "USER", targetId, "Cập nhật tài khoản nhân viên", { roleId, status }));
        await db.batch(statements);
        break;
      }
      case "role.permissions": {
        requireAny(user, ["ROLES_MANAGE"]);
        const roleId = required(payload, "roleId", "Vai trò");
        if (roleId === "role_admin") throw new AppError("Không thể giảm quyền của vai trò quản trị hệ thống.");
        const permissionCodes = Array.isArray(payload.permissionCodes) ? payload.permissionCodes.map(String) : [];
        const permissions = permissionCodes.length ? await queryAll<{ id: string }>(`SELECT id FROM permissions WHERE code IN (${permissionCodes.map(() => "?").join(",")})`, ...permissionCodes) : [];
        const statements = [
          db.prepare("DELETE FROM role_permissions WHERE role_id=?").bind(roleId),
          ...permissions.map((item) => db.prepare("INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)").bind(roleId, item.id)),
          auditStatement(request, user.id, "ROLE_PERMISSIONS_UPDATED", "ROLE", roleId, "Cập nhật quyền vai trò", { permissionCodes }),
        ];
        await db.batch(statements);
        break;
      }
      case "customer.save": {
        requireAny(user, ["CUSTOMERS_MANAGE"]);
        const customerId = optional(payload, "id") ?? id("cus");
        const name = required(payload, "fullName", "Tên khách hàng");
        const args = [name, optional(payload, "phone"), optional(payload, "email") ? normalizeEmail(value(payload, "email")) : null, optional(payload, "dateOfBirth"), optional(payload, "notes")];
        if (payload.id) {
          const dateOfBirthWasSent = isPlainObject(rawBody.payload) && Object.prototype.hasOwnProperty.call(rawBody.payload, "dateOfBirth");
          if (dateOfBirthWasSent) {
            await db.prepare("UPDATE customers SET full_name=?, phone=?, email=?, date_of_birth=?, notes=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(...args, customerId).run();
          } else {
            await db.prepare("UPDATE customers SET full_name=?, phone=?, email=?, notes=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(args[0], args[1], args[2], args[4], customerId).run();
          }
        } else await db.prepare("INSERT INTO customers (id, code, full_name, phone, email, date_of_birth, notes) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(customerId, code("KH"), ...args).run();
        await audit(request, user.id, "CUSTOMER_SAVED", "CUSTOMER", customerId, `Lưu khách hàng ${name}`);
        break;
      }
      case "tier.save": {
        requireAny(user, ["MEMBERSHIPS_MANAGE"]);
        const tierId = optional(payload, "id") ?? id("tier");
        const discount = numberValue(payload, "discountPercent");
        if (discount < 0 || discount > 100) throw new AppError("Mức giảm giá phải từ 0 đến 100%.");
        const args = [required(payload, "code", "Mã hạng").toUpperCase(), required(payload, "name", "Tên hạng"), numberValue(payload, "minPoints"), discount];
        if (payload.id) await db.prepare("UPDATE membership_tiers SET code=?, name=?, min_points=?, discount_percent=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(...args, tierId).run();
        else await db.prepare("INSERT INTO membership_tiers (id, code, name, min_points, discount_percent) VALUES (?, ?, ?, ?, ?)").bind(tierId, ...args).run();
        await audit(request, user.id, "MEMBERSHIP_TIER_SAVED", "MEMBERSHIP_TIER", tierId, "Lưu hạng hội viên");
        break;
      }
      case "membership.save": {
        requireAny(user, ["MEMBERSHIPS_MANAGE"]);
        const customerId = required(payload, "customerId", "Khách hàng");
        const tierId = required(payload, "tierId", "Hạng hội viên");
        const existing = await queryOne<{ id: string }>("SELECT id FROM memberships WHERE customer_id=?", customerId);
        if (existing) await db.prepare("UPDATE memberships SET tier_id=?, active=1, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(tierId, existing.id).run();
        else await db.prepare("INSERT INTO memberships (id, customer_id, tier_id) VALUES (?, ?, ?)").bind(id("member"), customerId, tierId).run();
        await audit(request, user.id, "MEMBERSHIP_UPDATED", "CUSTOMER", customerId, "Cập nhật hội viên");
        break;
      }
      case "invoice.create": {
        requireAny(user, ["INVOICES_MANAGE"]);
        const sessionId = required(payload, "sessionId", "Phiên chơi");
        const session = await queryOne<{ id: string; status: string; table_amount: number; customer_id: string | null; code: string }>("SELECT id, status, table_amount, customer_id, code FROM play_sessions WHERE id=?", sessionId);
        if (!session || session.status !== "CLOSED") throw new AppError("Cần kết thúc phiên chơi trước khi lập hóa đơn.");
        if (await queryOne("SELECT id FROM invoices WHERE session_id=? AND status<>'CANCELLED'", sessionId)) throw new AppError("Phiên chơi đã có hóa đơn.");
        if (await queryOne("SELECT oi.id FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.session_id=? AND oi.status IN ('PENDING','PREPARING') LIMIT 1", sessionId)) throw new AppError("Còn món chưa hoàn thành. Phục vụ hoặc hủy món trước khi lập hóa đơn.");
        const invoiceId = id("bill");
        const items = await queryAll<{ id: string; product_id: string; product_name: string; quantity: number; unit_price: number; kind: string }>(`
          SELECT oi.id, oi.product_id, oi.product_name, oi.quantity, oi.unit_price, p.kind FROM order_items oi
          JOIN orders o ON o.id=oi.order_id JOIN products p ON p.id=oi.product_id
          WHERE o.session_id=? AND oi.status<>'CANCELLED'`, sessionId);
        const statements: D1PreparedStatement[] = [
          db.prepare(`INSERT INTO invoices (id, code, session_id, customer_id, status, issued_at, created_by)
            SELECT ?, ?, ?, ?, 'ISSUED', ?, ?
            WHERE EXISTS (SELECT 1 FROM play_sessions WHERE id = ? AND status = 'CLOSED')
              AND NOT EXISTS (SELECT 1 FROM invoices WHERE session_id = ? AND status <> 'CANCELLED')
              AND NOT EXISTS (SELECT 1 FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.session_id = ? AND oi.status IN ('PENDING','PREPARING'))`)
            .bind(invoiceId, code("HD"), sessionId, session.customer_id, nowIso(), user.id, sessionId, sessionId, sessionId),
          db.prepare("INSERT INTO invoice_items (id, invoice_id, source_type, source_id, description, quantity, unit_price, amount) SELECT ?, ?, 'TABLE', ?, ?, 1, ?, ? WHERE EXISTS (SELECT 1 FROM invoices WHERE id = ?)")
            .bind(id("line"), invoiceId, sessionId, `Tiền bàn - ${session.code}`, session.table_amount, session.table_amount, invoiceId),
          ...items.map((item) => db.prepare("INSERT INTO invoice_items (id, invoice_id, source_type, source_id, description, quantity, unit_price, amount) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM invoices WHERE id = ?)")
            .bind(id("line"), invoiceId, item.kind, item.id, item.product_name, item.quantity, item.unit_price, Math.round(item.quantity * item.unit_price), invoiceId)),
        ];
        if (session.customer_id) {
          const member = await queryOne<{ discount_percent: number; tier_name: string }>(
            `SELECT mt.discount_percent, mt.name AS tier_name
             FROM memberships m
             JOIN membership_tiers mt ON mt.id = m.tier_id
             JOIN customers c ON c.id = m.customer_id
             WHERE m.customer_id = ? AND m.active = 1 AND mt.active = 1 AND c.active = 1`,
            session.customer_id,
          );
          if (member && member.discount_percent > 0) {
            const subtotal = session.table_amount + items.reduce((sum, item) => sum + Math.round(item.quantity * item.unit_price), 0);
            statements.push(
              db.prepare("INSERT INTO invoice_adjustments (id, invoice_id, type, description, amount, approved_by) SELECT ?, ?, 'MEMBER_BENEFIT', ?, ?, ? WHERE EXISTS (SELECT 1 FROM invoices WHERE id = ?)")
                .bind(id("adj"), invoiceId, `Ưu đãi hội viên ${member.tier_name} (${member.discount_percent}%)`, Math.round(subtotal * member.discount_percent / 100), user.id, invoiceId),
            );
          }
        }
        statements.push(recalculateInvoiceStatement(invoiceId));
        const createResults = await db.batch(statements);
        if (!createResults[0]?.meta?.changes) throw new AppError("Phiên chơi đã có hóa đơn hoặc trạng thái vừa thay đổi. Vui lòng tải lại.", 409);
        const createdInvoice = await queryOne<{ total_amount: number }>("SELECT total_amount FROM invoices WHERE id = ?", invoiceId);
        const total = Number(createdInvoice?.total_amount ?? 0);
        await audit(request, user.id, "INVOICE_CREATED", "INVOICE", invoiceId, "Tạo hóa đơn", { sessionId, total });
        result = { invoiceId, total };
        break;
      }
      case "invoice.adjust": {
        requireAny(user, ["INVOICES_MANAGE"]);
        const invoiceId = required(payload, "invoiceId", "Hóa đơn");
        const invoice = await queryOne<{ status: string; total_amount: number }>("SELECT status, total_amount FROM invoices WHERE id=?", invoiceId);
        if (!invoice || invoice.status !== "ISSUED") throw new AppError("Chỉ có thể điều chỉnh hóa đơn đang chờ thanh toán.");
        const type = value(payload, "type") === "SURCHARGE" ? "SURCHARGE" : "DISCOUNT";
        const amount = numberValue(payload, "amount");
        if (amount <= 0) throw new AppError("Số tiền điều chỉnh phải lớn hơn 0.");
        const alreadyPaid = Number((await queryOne<{ total: number }>("SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE invoice_id=?", invoiceId))?.total ?? 0);
        if (type === "DISCOUNT" && amount > invoice.total_amount - alreadyPaid) {
          throw new AppError("Không thể giảm giá vượt quá số dư còn phải thu của hóa đơn.");
        }
        const adjId = id("adj");
        const adjustResults = await db.batch([
          db.prepare(`INSERT INTO invoice_adjustments (id, invoice_id, type, description, amount, approved_by)
            SELECT ?, ?, ?, ?, ?, ?
            WHERE EXISTS (
              SELECT 1 FROM invoices i
              WHERE i.id = ? AND i.status = 'ISSUED'
                AND (? = 'SURCHARGE' OR (
                  COALESCE((SELECT SUM(amount) FROM invoice_items WHERE invoice_id = i.id), 0)
                  - COALESCE((SELECT SUM(CASE WHEN type IN ('DISCOUNT','MEMBER_BENEFIT') THEN amount ELSE 0 END) FROM invoice_adjustments WHERE invoice_id = i.id), 0)
                  + COALESCE((SELECT SUM(CASE WHEN type = 'SURCHARGE' THEN amount ELSE 0 END) FROM invoice_adjustments WHERE invoice_id = i.id), 0)
                  - COALESCE((SELECT SUM(amount) FROM payments WHERE invoice_id = i.id), 0)
                ) >= ?)
            )`)
            .bind(adjId, invoiceId, type, required(payload, "description", "Lý do"), amount, user.id, invoiceId, type, amount),
          recalculateInvoiceStatement(invoiceId),
        ]);
        if (!adjustResults[0]?.meta?.changes) {
          const latestInvoice = await queryOne<{ status: string; total_amount: number }>("SELECT status, total_amount FROM invoices WHERE id=?", invoiceId);
          const latestPaid = Number((await queryOne<{ total: number }>("SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE invoice_id=?", invoiceId))?.total ?? 0);
          if (latestInvoice?.status === "ISSUED" && type === "DISCOUNT" && amount > latestInvoice.total_amount - latestPaid) {
            throw new AppError("Không thể giảm giá vượt quá số dư còn phải thu của hóa đơn.", 409);
          }
          throw new AppError("Chỉ có thể điều chỉnh hóa đơn đang chờ thanh toán.", 409);
        }
        const adjustedInvoice = await queryOne<{ total_amount: number }>("SELECT total_amount FROM invoices WHERE id = ?", invoiceId);
        const total = Number(adjustedInvoice?.total_amount ?? 0);
        await audit(request, user.id, "INVOICE_ADJUSTED", "INVOICE", invoiceId, "Điều chỉnh hóa đơn", { type, amount, total });
        result = { total };
        break;
      }
      case "invoice.pay": {
        requireAny(user, ["PAYMENTS_MANAGE"]);
        const invoiceId = required(payload, "invoiceId", "Hóa đơn");
        const idempotencyKey = optional(payload, "idempotencyKey");
        const method = required(payload, "method", "Phương thức thanh toán");
        const requestedAmount = numberValue(payload, "amount");
        const cashReceivedProvided = payload.cashReceived !== undefined && payload.cashReceived !== null;
        const reference = optional(payload, "reference");
        const recordingMode = optional(payload, "recordingMode");
        const externalConfirmed = payload.externalConfirmed === true;

        const ALLOWED_METHODS = new Set(["CASH", "BANK_TRANSFER", "CARD", "EWALLET"]);
        if (!ALLOWED_METHODS.has(method)) throw new AppError("Phương thức thanh toán không hợp lệ.");

        const isExternalMethod = method !== "CASH";
        if (recordingMode) {
          if (isExternalMethod && recordingMode !== "MANUAL_EXTERNAL") {
            throw new AppError("Phương thức bên ngoài phải được ghi nhận theo chế độ xác nhận thủ công.");
          }
          if (!isExternalMethod && recordingMode !== "COUNTER_CASH") {
            throw new AppError("Tiền mặt tại quầy không thuộc chế độ xác nhận giao dịch bên ngoài.");
          }
        }

        type KeyedPayment = {
          id: string;
          invoice_id: string;
          method: string;
          amount: number;
          requested_amount: number | null;
          reference: string | null;
          received_by: string;
        };
        const matchesIntent = (existing: KeyedPayment) =>
          existing.invoice_id === invoiceId &&
          existing.method === method &&
          existing.requested_amount === requestedAmount &&
          (existing.reference ?? null) === (reference ?? null) &&
          existing.received_by === user.id;

        const resolveIdempotentReplay = async () => {
          if (!idempotencyKey) return null;
          const existing = await queryOne<KeyedPayment>(
            "SELECT id, invoice_id, method, amount, requested_amount, reference, received_by FROM payments WHERE idempotency_key=?",
            idempotencyKey,
          );
          if (!existing) return null;
          if (!matchesIntent(existing)) {
            throw new AppError("Khóa idempotency đã được sử dụng với dữ liệu thanh toán khác.", 409);
          }
          const existingInvoice = await queryOne<{ status: string; total_amount: number }>("SELECT status, total_amount FROM invoices WHERE id=?", invoiceId);
          if (!existingInvoice) throw new AppError("Không tìm thấy hóa đơn.", 404);
          const paidTotal = Number((await queryOne<{ total: number }>("SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE invoice_id=?", invoiceId))?.total ?? 0);
          return {
            paymentId: existing.id,
            invoiceId,
            status: existingInvoice.status,
            totalAmount: existingInvoice.total_amount,
            paidAmount: paidTotal,
            remainingAmount: Math.max(0, existingInvoice.total_amount - paidTotal),
            deduplicated: true,
          };
        };

        const replay = await resolveIdempotentReplay();
        if (replay) {
          result = replay;
          break;
        }

        const invoice = await queryOne<{ status: string; total_amount: number; customer_id: string | null }>("SELECT status, total_amount, customer_id FROM invoices WHERE id=?", invoiceId);
        if (!invoice || invoice.status !== "ISSUED") {
          const raced = await resolveIdempotentReplay();
          if (raced) { result = raced; break; }
          throw new AppError("Hóa đơn không ở trạng thái chờ thanh toán.");
        }
        const alreadyPaid = Number((await queryOne<{ total: number }>("SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE invoice_id=?", invoiceId))?.total ?? 0);
        const remaining = invoice.total_amount - alreadyPaid;
        if (remaining === 0) {
          const [settled] = await db.batch([
            db.prepare("UPDATE invoices SET status='PAID', paid_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ISSUED' AND total_amount=(SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=?)")
              .bind(invoiceId, invoiceId),
            auditStatement(request, user.id, "INVOICE_PAID", "INVOICE", invoiceId, "Thanh toán hoàn tất (0 VND)", { method, amount: 0 }, true),
          ]);
          if (!settled.meta.changes) {
            const raced = await resolveIdempotentReplay();
            if (raced) { result = raced; break; }
            throw new AppError("Hóa đơn đã được thanh toán hoặc số dư vừa thay đổi. Vui lòng tải lại.", 409);
          }
          result = { paymentId: null, invoiceId, status: "PAID", totalAmount: invoice.total_amount, paidAmount: alreadyPaid, remainingAmount: 0, deduplicated: false };
          break;
        }
        const requestedPaymentAmount = requestedAmount || remaining;
        const cashReceived = cashReceivedProvided ? numberValue(payload, "cashReceived") : requestedPaymentAmount;
        if (requestedPaymentAmount <= 0 || alreadyPaid + requestedPaymentAmount > invoice.total_amount) {
          const raced = await resolveIdempotentReplay();
          if (raced) { result = raced; break; }
          throw new AppError("Số tiền thanh toán không hợp lệ.");
        }
        const completesInvoice = requestedPaymentAmount === remaining;
        const cashRoundingSurplus = method === "CASH" && cashReceivedProvided && completesInvoice
          ? (Math.ceil(remaining / 1000) * 1000) - remaining
          : 0;
        const amount = requestedPaymentAmount;
        if (method === "CASH") {
          const cashRequired = amount + cashRoundingSurplus;
          if (!Number.isSafeInteger(cashReceived) || cashReceived < cashRequired) {
            throw new AppError(`Tiền khách đưa phải ít nhất ${cashRequired.toLocaleString("vi-VN")}đ.`);
          }
        }

        if (isExternalMethod) {
          if (!externalConfirmed) {
            throw new AppError("Vui lòng xác nhận đã đối chiếu giao dịch thực nhận bên ngoài trước khi ghi nhận.");
          }
          if (!reference || reference.length < 3 || reference.length > 80) {
            throw new AppError("Giao dịch bên ngoài bắt buộc có mã tham chiếu đối soát (3–80 ký tự).");
          }
        } else if (reference && reference.length > 80) {
          throw new AppError("Mã tham chiếu không được vượt quá 80 ký tự.");
        }

        if (isExternalMethod && reference) {
          const dupRef = await queryOne<{ id: string; invoice_id: string }>(
            "SELECT id, invoice_id FROM payments WHERE method IN ('BANK_TRANSFER','CARD','EWALLET') AND reference IS NOT NULL AND LOWER(TRIM(reference)) = LOWER(TRIM(?)) LIMIT 1",
            reference,
          );
          if (dupRef) {
            const raced = await resolveIdempotentReplay();
            if (raced) { result = raced; break; }
            throw new AppError("Mã tham chiếu giao dịch bên ngoài đã được ghi nhận trước đó. Vui lòng kiểm tra đối soát để tránh thu trùng.", 409);
          }
        }

        const shift = await queryOne<{ id: string }>("SELECT id FROM work_shifts WHERE cashier_id=? AND status='OPEN'", user.id);
        if ((method === "CASH" || (isExternalMethod && user.roleCode === "CASHIER")) && !shift) {
          const raced = await resolveIdempotentReplay();
          if (raced) { result = raced; break; }
          throw new AppError(method === "CASH" ? "Bạn cần mở ca trước khi nhận thanh toán tiền mặt." : "Bạn cần mở ca của mình trước khi xác nhận giao dịch bên ngoài.");
        }
        const paymentId = id("pay");
        const loyaltyId = id("point");
        const statements = [
          db.prepare(`INSERT INTO payments (id, invoice_id, method, amount, requested_amount, reference, idempotency_key, received_by)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?
            WHERE EXISTS (
              SELECT 1 FROM invoices i
              WHERE i.id = ? AND i.status = 'ISSUED'
                AND (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.invoice_id = i.id) + ? <= i.total_amount
            )
            AND (? = 0 OR EXISTS (SELECT 1 FROM work_shifts ws WHERE ws.id = ? AND ws.cashier_id = ? AND ws.status = 'OPEN'))
            AND (? = 'CASH' OR ? IS NULL OR NOT EXISTS (
              SELECT 1 FROM payments p2
              WHERE p2.method IN ('BANK_TRANSFER','CARD','EWALLET')
                AND p2.reference IS NOT NULL
                AND LOWER(TRIM(p2.reference)) = LOWER(TRIM(?))
            ))`)
            .bind(
              paymentId, invoiceId, method, amount, requestedAmount, reference, idempotencyKey, user.id,
              invoiceId, amount,
              Number(method === "CASH" || (isExternalMethod && user.roleCode === "CASHIER")), shift?.id ?? "", user.id,
              method, reference, reference ?? "",
            ),
          db.prepare(`UPDATE invoices
            SET status = 'PAID', paid_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND status = 'ISSUED'
              AND EXISTS (SELECT 1 FROM payments WHERE id = ?)
              AND (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE invoice_id = ?) >= total_amount`)
            .bind(invoiceId, paymentId, invoiceId),
          db.prepare(`INSERT INTO loyalty_transactions (id, membership_id, points, reason, reference_type, reference_id)
            SELECT ?, m.id, CAST(i.total_amount / 10000 AS INTEGER), 'Tích điểm thanh toán', 'INVOICE', i.id
            FROM invoices i JOIN memberships m ON m.customer_id = i.customer_id AND m.active = 1
            WHERE i.id = ? AND i.status = 'PAID' AND i.total_amount >= 10000
              AND EXISTS (SELECT 1 FROM payments WHERE id = ?)
              AND NOT EXISTS (SELECT 1 FROM loyalty_transactions WHERE reference_type = 'INVOICE' AND reference_id = i.id)
            LIMIT 1`)
            .bind(loyaltyId, invoiceId, paymentId),
          db.prepare(`UPDATE memberships
            SET points = points + (SELECT points FROM loyalty_transactions WHERE id = ?), updated_at = CURRENT_TIMESTAMP
            WHERE id = (SELECT membership_id FROM loyalty_transactions WHERE id = ?)`)
            .bind(loyaltyId, loyaltyId),
        ];
        if (method === "CASH" && shift) {
          statements.push(
            db.prepare(`INSERT INTO shift_cash_movements (id, shift_id, type, amount, reference_type, reference_id, notes, created_by)
              SELECT ?, ?, 'PAYMENT', ?, 'INVOICE', ?, 'Thu tiền hóa đơn', ?
              WHERE EXISTS (SELECT 1 FROM payments WHERE id = ?)`)
              .bind(id("cash"), shift.id, amount, invoiceId, user.id, paymentId),
          );
          if (cashRoundingSurplus > 0) statements.push(
            db.prepare(`INSERT INTO shift_cash_movements (id, shift_id, type, amount, reference_type, reference_id, notes, created_by)
              SELECT ?, ?, 'CASH_IN', ?, 'INVOICE_ROUNDING', ?, 'Chênh lệch làm tròn tiền mặt; hóa đơn giữ nguyên', ?
              WHERE EXISTS (SELECT 1 FROM payments WHERE id = ?)`)
              .bind(id("cash"), shift.id, cashRoundingSurplus, invoiceId, user.id, paymentId),
            auditStatement(request, user.id, "CASH_ROUNDING_RETAINED", "INVOICE", invoiceId,
              "Ghi riêng chênh lệch làm tròn vào sổ tiền mặt ca", { amount: cashRoundingSurplus, cashReceived, change: cashReceived - amount - cashRoundingSurplus, shiftId: shift.id },
              { sql: "EXISTS (SELECT 1 FROM shift_cash_movements WHERE shift_id=? AND reference_type='INVOICE_ROUNDING' AND reference_id=? AND amount=?)", bindings: [shift.id, invoiceId, String(cashRoundingSurplus)] }),
          );
        }
        const paymentAuditMetadata = {
          paymentId,
          shiftId: shift?.id ?? null,
          invoiceId,
          actorId: user.id,
          method,
          amount,
          ...(method === "CASH" ? { cashReceived, change: cashReceived - amount - cashRoundingSurplus, cashRoundingSurplus } : {}),
          reference,
          recordingMode: isExternalMethod ? "MANUAL_EXTERNAL" : "COUNTER_CASH",
        };
        statements.push(
          ...(["PAID", "ISSUED"] as const).map((invoiceStatus) =>
            auditStatement(
              request,
              user.id,
              "INVOICE_PAID",
              "INVOICE",
              invoiceId,
              invoiceStatus === "PAID" ? "Thanh toán hoàn tất" : "Thanh toán một phần",
              paymentAuditMetadata,
              {
                sql: `EXISTS (SELECT 1 FROM payments p JOIN invoices i ON i.id = p.invoice_id
                              WHERE p.id = ? AND i.status = ?)`,
                bindings: [paymentId, invoiceStatus],
              },
            ),
          ),
        );
        let payResults: Awaited<ReturnType<typeof db.batch>>;
        try {
          payResults = await db.batch(statements);
        } catch (error) {
          if (!idempotencyKey || !(error instanceof Error) || !/UNIQUE constraint failed.*payments\.idempotency_key/i.test(error.message)) {
            throw error;
          }
          const raced = await resolveIdempotentReplay();
          if (!raced) throw error;
          result = raced;
          break;
        }
        if (!payResults[0]?.meta?.changes) {
          const raced = await resolveIdempotentReplay();
          if (raced) {
            result = raced;
            break;
          }
          if (method !== "CASH" && reference) {
            const dupRef = await queryOne<{ id: string }>(
              "SELECT id FROM payments WHERE method IN ('BANK_TRANSFER','CARD','EWALLET') AND reference IS NOT NULL AND LOWER(TRIM(reference)) = LOWER(TRIM(?)) LIMIT 1",
              reference,
            );
            if (dupRef) {
              throw new AppError("Mã tham chiếu giao dịch bên ngoài đã được ghi nhận trước đó. Vui lòng kiểm tra đối soát để tránh thu trùng.", 409);
            }
          }
          throw new AppError("Hóa đơn đã được thanh toán hoặc số dư vừa thay đổi. Vui lòng tải lại.", 409);
        }
        const isPaid = Boolean(payResults[1]?.meta?.changes);
        const paidTotal = alreadyPaid + amount;
        result = {
          paymentId,
          invoiceId,
          status: isPaid ? "PAID" : "ISSUED",
          totalAmount: invoice.total_amount,
          paidAmount: paidTotal,
          remainingAmount: Math.max(0, invoice.total_amount - paidTotal),
          ...(method === "CASH" ? { cashReceived, change: cashReceived - amount - cashRoundingSurplus, cashRoundingSurplus } : {}),
          deduplicated: false,
        };
        break;
      }
      case "invoice.cancel": {
        requireAny(user, ["INVOICES_MANAGE"]);
        const invoiceId = required(payload, "invoiceId", "Hóa đơn");
        const reason = required(payload, "reason", "Lý do hủy");
        const invoice = await queryOne<{ status: string }>("SELECT status FROM invoices WHERE id=?", invoiceId);
        if (!invoice || !["DRAFT", "ISSUED"].includes(invoice.status)) throw new AppError("Chỉ có thể hủy hóa đơn chưa thanh toán.");
        const paidCount = Number((await queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM payments WHERE invoice_id=?", invoiceId))?.n ?? 0);
        if (paidCount > 0) throw new AppError("Chỉ có thể hủy hóa đơn chưa thanh toán; hóa đơn này đã phát sinh giao dịch thu tiền.");
        const cancelResult = await db.prepare("UPDATE invoices SET status='CANCELLED', cancelled_at=CURRENT_TIMESTAMP, cancel_reason=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('DRAFT','ISSUED') AND NOT EXISTS (SELECT 1 FROM payments WHERE invoice_id=?)").bind(reason, invoiceId, invoiceId).run();
        if (!cancelResult.meta.changes) throw new AppError("Chỉ có thể hủy hóa đơn chưa thanh toán.", 409);
        await audit(request, user.id, "INVOICE_CANCELLED", "INVOICE", invoiceId, "Hủy hóa đơn", { reason });
        break;
      }
      case "invoice.split": {
        requireAny(user, ["INVOICES_MANAGE"]);
        const invoiceId = required(payload, "invoiceId", "Hóa đơn");
        const itemIds = Array.isArray(payload.itemIds) ? [...new Set(payload.itemIds.map(String))] : [];
        if (!itemIds.length) throw new AppError("Cần chọn ít nhất một dòng để tách.");
        const invoice = await queryOne<{ status: string; customer_id: string | null }>("SELECT status, customer_id FROM invoices WHERE id=?", invoiceId);
        if (!invoice || invoice.status !== "ISSUED") throw new AppError("Chỉ tách được hóa đơn chờ thanh toán.");
        const paidCount = Number((await queryOne<{ n: number }>("SELECT COUNT(*) AS n FROM payments WHERE invoice_id=?", invoiceId))?.n ?? 0);
        if (paidCount > 0) throw new AppError("Không thể tách hóa đơn đã thu tiền một phần.");
        if (await queryOne("SELECT id FROM invoice_adjustments WHERE invoice_id=? LIMIT 1", invoiceId)) throw new AppError("Chưa có chính sách phân bổ giảm giá/phụ thu khi tách hóa đơn. Vui lòng liên hệ quản lý.", 409);
        if (await queryOne("SELECT id FROM payment_requests WHERE invoice_id=? AND status IN ('PENDING','REVIEW') LIMIT 1", invoiceId)) throw new AppError("Còn yêu cầu thanh toán cần đối soát, chưa thể tách hóa đơn.", 409);
        const totalItems = Number((await queryOne<{ count: number }>("SELECT COUNT(*) AS count FROM invoice_items WHERE invoice_id=?", invoiceId))?.count ?? 0);
        if (itemIds.length >= totalItems) throw new AppError("Hóa đơn gốc phải còn ít nhất một dòng.");
        const newId = id("bill");
        const placeholders = itemIds.map(() => "?").join(",");
        const splitResults = await db.batch([
          db.prepare(`INSERT INTO invoices (id, code, customer_id, status, issued_at, created_by)
            SELECT ?, ?, ?, 'ISSUED', ?, ?
            WHERE EXISTS (SELECT 1 FROM invoices WHERE id = ? AND status = 'ISSUED' AND NOT EXISTS (SELECT 1 FROM invoice_adjustments a WHERE a.invoice_id=invoices.id) AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.invoice_id=invoices.id AND pr.status IN ('PENDING','REVIEW')))
              AND NOT EXISTS (SELECT 1 FROM payments WHERE invoice_id = ?)
              AND (SELECT COUNT(*) FROM invoice_items WHERE invoice_id = ? AND id NOT IN (${placeholders})) >= 1
              AND (SELECT COUNT(*) FROM invoice_items WHERE invoice_id = ? AND id IN (${placeholders})) = ?`)
            .bind(newId, code("HD"), invoice.customer_id, nowIso(), user.id, invoiceId, invoiceId, invoiceId, ...itemIds, invoiceId, ...itemIds, itemIds.length),
          db.prepare(`UPDATE invoice_items SET invoice_id = ?
            WHERE invoice_id = ? AND id IN (${placeholders})
              AND EXISTS (SELECT 1 FROM invoices WHERE id = ? AND status = 'ISSUED' AND NOT EXISTS (SELECT 1 FROM invoice_adjustments a WHERE a.invoice_id=invoices.id) AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.invoice_id=invoices.id AND pr.status IN ('PENDING','REVIEW')))
              AND NOT EXISTS (SELECT 1 FROM payments WHERE invoice_id = ?)
              AND EXISTS (SELECT 1 FROM invoices WHERE id = ? AND status = 'ISSUED' AND NOT EXISTS (SELECT 1 FROM invoice_adjustments a WHERE a.invoice_id=invoices.id) AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.invoice_id=invoices.id AND pr.status IN ('PENDING','REVIEW')))`)
            .bind(newId, invoiceId, ...itemIds, invoiceId, invoiceId, newId),
          recalculateInvoiceStatement(invoiceId),
          recalculateInvoiceStatement(newId),
        ]);
        if (!splitResults[0]?.meta?.changes) throw new AppError("Không thể tách hóa đơn do trạng thái vừa thay đổi.", 409);
        await audit(request, user.id, "INVOICE_SPLIT", "INVOICE", invoiceId, "Tách hóa đơn", { newInvoiceId: newId, itemIds });
        result = { invoiceId: newId };
        break;
      }
      case "invoice.merge": {
        requireAny(user, ["INVOICES_MANAGE"]);
        const targetId = required(payload, "targetInvoiceId", "Hóa đơn đích");
        const sourceIds = Array.isArray(payload.sourceInvoiceIds) ? [...new Set(payload.sourceInvoiceIds.map(String).filter((item) => item !== targetId))] : [];
        if (!sourceIds.length) throw new AppError("Cần chọn hóa đơn để gộp.");
        const srcPlaceholders = sourceIds.map(() => "?").join(",");
        const valid = await queryOne<{ count: number }>(`SELECT COUNT(*) AS count FROM invoices WHERE status='ISSUED' AND id IN (${srcPlaceholders})`, ...sourceIds);
        if (Number(valid?.count ?? 0) !== sourceIds.length || !await queryOne("SELECT id FROM invoices WHERE id=? AND status='ISSUED'", targetId)) throw new AppError("Chỉ gộp được các hóa đơn chờ thanh toán.");
        const sourcePaid = await queryOne<{ count: number }>(`SELECT COUNT(*) AS count FROM payments WHERE invoice_id IN (${srcPlaceholders})`, ...sourceIds);
        if (Number(sourcePaid?.count ?? 0) > 0) throw new AppError("Không thể gộp hóa đơn nguồn đã phát sinh giao dịch thanh toán.");
        if (await queryOne(`SELECT id FROM invoice_adjustments WHERE invoice_id IN (?,${srcPlaceholders}) LIMIT 1`, targetId, ...sourceIds)) throw new AppError("Chưa có chính sách phân bổ giảm giá/phụ thu khi gộp hóa đơn. Vui lòng liên hệ quản lý.", 409);
        if (await queryOne(`SELECT id FROM payment_requests WHERE invoice_id IN (?,${srcPlaceholders}) AND status IN ('PENDING','REVIEW') LIMIT 1`, targetId, ...sourceIds)) throw new AppError("Còn yêu cầu thanh toán cần đối soát, chưa thể gộp hóa đơn.", 409);
        const allIssuedGuard = `EXISTS (SELECT 1 FROM invoices WHERE id = ? AND status = 'ISSUED' AND NOT EXISTS (SELECT 1 FROM invoice_adjustments a WHERE a.invoice_id=invoices.id) AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.invoice_id=invoices.id AND pr.status IN ('PENDING','REVIEW'))) AND (SELECT COUNT(*) FROM invoices WHERE status = 'ISSUED' AND id IN (${srcPlaceholders}) AND NOT EXISTS (SELECT 1 FROM invoice_adjustments a WHERE a.invoice_id=invoices.id) AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.invoice_id=invoices.id AND pr.status IN ('PENDING','REVIEW'))) = ? AND NOT EXISTS (SELECT 1 FROM payments WHERE invoice_id IN (${srcPlaceholders}))`;
        const guardArgs = [targetId, ...sourceIds, sourceIds.length, ...sourceIds];
        const mergeResults = await db.batch([
          ...sourceIds.map((sourceId) =>
            db.prepare(`UPDATE invoice_items SET invoice_id = ? WHERE invoice_id = ? AND ${allIssuedGuard}`).bind(targetId, sourceId, ...guardArgs),
          ),
          ...sourceIds.map((sourceId) =>
            db.prepare(`UPDATE invoices SET status='CANCELLED', cancelled_at=CURRENT_TIMESTAMP, cancel_reason='Đã gộp vào hóa đơn khác', updated_at=CURRENT_TIMESTAMP WHERE id = ? AND status = 'ISSUED' AND EXISTS (SELECT 1 FROM invoices WHERE id = ? AND status = 'ISSUED' AND NOT EXISTS (SELECT 1 FROM invoice_adjustments a WHERE a.invoice_id=invoices.id) AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.invoice_id=invoices.id AND pr.status IN ('PENDING','REVIEW'))) AND NOT EXISTS (SELECT 1 FROM payments WHERE invoice_id = ?) AND NOT EXISTS (SELECT 1 FROM invoice_items WHERE invoice_id = ?)`).bind(sourceId, targetId, sourceId, sourceId),
          ),
          recalculateInvoiceStatement(targetId),
        ]);
        const cancelledCount = mergeResults.slice(sourceIds.length, sourceIds.length * 2).filter((r) => r.meta.changes > 0).length;
        if (cancelledCount !== sourceIds.length) throw new AppError("Không thể gộp hóa đơn do trạng thái vừa thay đổi.", 409);
        await audit(request, user.id, "INVOICES_MERGED", "INVOICE", targetId, "Gộp hóa đơn", { sourceIds });
        break;
      }
      case "inventory.move": {
        requireAny(user, ["INVENTORY_MANAGE"]);
        const productId = required(payload, "productId", "Hàng hóa");
        const type = required(payload, "type", "Loại giao dịch");
        if (!new Set(["IN", "OUT", "ADJUST"]).has(type)) throw new AppError("Loại giao dịch kho không hợp lệ.");
        const product = await queryOne<{ stock_quantity: number; name: string }>("SELECT stock_quantity, name FROM products WHERE id=? AND active=1 AND track_stock=1", productId);
        if (!product) throw new AppError("Không tìm thấy hàng hóa.");
        const quantity = numberValue(payload, "quantity");
        if (!Number.isFinite(quantity) || quantity < 0 || (type !== "ADJUST" && quantity <= 0)) throw new AppError("Số lượng không hợp lệ.");
        const after = type === "IN" ? product.stock_quantity + quantity : type === "OUT" ? product.stock_quantity - quantity : quantity;
        if (after < 0) throw new AppError("Không thể xuất kho làm tồn kho âm.");
        const transactionId = id("stock");
        const txCode = code(type === "IN" ? "NK" : type === "OUT" ? "XK" : "DC");
        const unitCost = optional(payload, "unitCost") ? numberValue(payload, "unitCost") : null;
        const reason = required(payload, "reason", "Lý do");
        const moveStatements: D1PreparedStatement[] = type === "IN"
          ? [
              db.prepare(`INSERT INTO inventory_transactions (id, code, product_id, type, quantity, before_quantity, after_quantity, unit_cost, reason, created_by)
                SELECT ?, ?, id, 'IN', ?, stock_quantity, stock_quantity + ?, ?, ?, ?
                FROM products WHERE id = ? AND active = 1`)
                .bind(transactionId, txCode, quantity, quantity, unitCost, reason, user.id, productId),
              db.prepare("UPDATE products SET stock_quantity = stock_quantity + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND active = 1 AND EXISTS (SELECT 1 FROM inventory_transactions WHERE id = ?)")
                .bind(quantity, productId, transactionId),
            ]
          : type === "OUT"
            ? [
                db.prepare(`INSERT INTO inventory_transactions (id, code, product_id, type, quantity, before_quantity, after_quantity, unit_cost, reason, created_by)
                  SELECT ?, ?, id, 'OUT', ?, stock_quantity, stock_quantity - ?, ?, ?, ?
                  FROM products WHERE id = ? AND active = 1 AND stock_quantity >= ?`)
                  .bind(transactionId, txCode, quantity, quantity, unitCost, reason, user.id, productId, quantity),
                db.prepare("UPDATE products SET stock_quantity = stock_quantity - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND active = 1 AND stock_quantity >= ? AND EXISTS (SELECT 1 FROM inventory_transactions WHERE id = ?)")
                  .bind(quantity, productId, quantity, transactionId),
              ]
            : [
                db.prepare(`INSERT INTO inventory_transactions (id, code, product_id, type, quantity, before_quantity, after_quantity, unit_cost, reason, created_by)
                  SELECT ?, ?, id, 'ADJUST', ABS(? - stock_quantity), stock_quantity, ?, ?, ?, ?
                  FROM products WHERE id = ? AND active = 1`)
                  .bind(transactionId, txCode, quantity, quantity, unitCost, reason, user.id, productId),
                db.prepare("UPDATE products SET stock_quantity = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND active = 1 AND EXISTS (SELECT 1 FROM inventory_transactions WHERE id = ?)")
                  .bind(quantity, productId, transactionId),
              ];
        const moveResults = await db.batch(moveStatements);
        if (!moveResults[0]?.meta?.changes) {
          throw new AppError(type === "OUT" ? "Không thể xuất kho làm tồn kho âm." : "Hàng hóa không khả dụng hoặc tồn kho vừa thay đổi.");
        }
        const recordedMove = await queryOne<{ before_quantity: number; after_quantity: number }>("SELECT before_quantity, after_quantity FROM inventory_transactions WHERE id = ?", transactionId);
        await audit(request, user.id, "INVENTORY_MOVED", "PRODUCT", productId, `${type} kho ${product.name}`, { before: recordedMove?.before_quantity, after: recordedMove?.after_quantity });
        break;
      }
      case "replenish.request": {
        requireAny(user, ["INVENTORY_MANAGE"]);
        const productId = required(payload, "productId", "Hàng hóa");
        const product = await queryOne<{ name: string }>("SELECT name FROM products WHERE id=? AND active=1 AND track_stock=1", productId);
        if (!product) throw new AppError("Không tìm thấy hàng hóa có theo dõi tồn kho.", 404);
        const requestId = id("replenish");
        await getRawDb().prepare(`INSERT INTO replenishment_requests
          (id, code, product_id, requested_qty, unit_cost, supplier_name, note, status, requested_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'REQUESTED', ?)`)
          .bind(requestId, code("BS"), productId, numberValue(payload, "requestedQty"), numberValue(payload, "unitCost"), optional(payload, "supplierName"), optional(payload, "note"), user.id).run();
        await audit(request, user.id, "REPLENISHMENT_REQUESTED", "REPLENISHMENT", requestId, `Yêu cầu bổ sung ${product.name}`, { requestedQty: numberValue(payload, "requestedQty") });
        result = { requestId };
        break;
      }
      case "replenish.receive": {
        requireAny(user, ["INVENTORY_MANAGE"]);
        const requestId = required(payload, "requestId", "Phiếu bổ sung");
        const replenishment = await queryOne<{ id: string; product_id: string; requested_qty: number; unit_cost: number; product_name: string }>(`SELECT rr.id, rr.product_id, rr.requested_qty, rr.unit_cost, p.name AS product_name
          FROM replenishment_requests rr JOIN products p ON p.id=rr.product_id WHERE rr.id=?`, requestId);
        if (!replenishment) throw new AppError("Không tìm thấy phiếu bổ sung.", 404);
        const db = getRawDb();
        const transactionId = id("stock");
        const results = await db.batch([
          db.prepare(`INSERT INTO inventory_transactions (id, code, product_id, type, quantity, before_quantity, after_quantity, unit_cost, reference_type, reference_id, reason, created_by)
            SELECT ?, ?, p.id, 'IN', ?, p.stock_quantity, p.stock_quantity + ?, ?, 'REPLENISHMENT', rr.id, 'Nhận hàng bổ sung', ?
            FROM products p JOIN replenishment_requests rr ON rr.product_id=p.id
            WHERE rr.id=? AND rr.status IN ('REQUESTED','APPROVED') AND p.track_stock=1`)
            .bind(transactionId, code("NK"), replenishment.requested_qty, replenishment.requested_qty, replenishment.unit_cost, user.id, requestId),
          db.prepare(`UPDATE products SET stock_quantity=stock_quantity + ?, updated_at=CURRENT_TIMESTAMP
            WHERE id=? AND track_stock=1 AND EXISTS (SELECT 1 FROM replenishment_requests WHERE id=? AND status IN ('REQUESTED','APPROVED'))`)
            .bind(replenishment.requested_qty, replenishment.product_id, requestId),
          db.prepare(`UPDATE replenishment_requests SET status='RECEIVED', received_qty=requested_qty, received_by=?, received_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP
            WHERE id=? AND status IN ('REQUESTED','APPROVED')`).bind(user.id, requestId),
        ]);
        if (!results[2]?.meta?.changes) throw new AppError("Phiếu đã nhận hoặc đã hủy.", 409);
        await audit(request, user.id, "REPLENISHMENT_RECEIVED", "REPLENISHMENT", requestId, `Đã nhận bổ sung ${replenishment.product_name}`, { quantity: replenishment.requested_qty });
        break;
      }
      case "replenish.cancel": {
        requireAny(user, ["INVENTORY_MANAGE"]);
        const requestId = required(payload, "requestId", "Phiếu bổ sung");
        const cancelled = await getRawDb().prepare(`UPDATE replenishment_requests SET status='CANCELLED', updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND status IN ('REQUESTED','APPROVED')`).bind(requestId).run();
        if (!cancelled.meta.changes) throw new AppError("Phiếu đã nhận hoặc đã hủy.", 409);
        await audit(request, user.id, "REPLENISHMENT_CANCELLED", "REPLENISHMENT", requestId, "Đã hủy yêu cầu bổ sung");
        break;
      }
      case "stock.count": {
        requireAny(user, ["INVENTORY_MANAGE"]);
        const rows = Array.isArray(payload.items) ? payload.items as Array<Record<string, unknown>> : [];
        if (!rows.length) throw new AppError("Phiếu kiểm kê chưa có hàng hóa.");
        const countId = id("count");
        const statements: D1PreparedStatement[] = [
          db.prepare("INSERT INTO stock_counts (id, code, status, notes, counted_by, approved_by, completed_at) VALUES (?, ?, 'COMPLETED', ?, ?, ?, CURRENT_TIMESTAMP)")
            .bind(countId, code("KK"), optional(payload, "notes"), user.id, user.id),
        ];
        for (const row of rows) {
          const productId = required(row, "productId", "Hàng hóa");
          const product = await queryOne<{ stock_quantity: number; name: string }>("SELECT stock_quantity, name FROM products WHERE id=?", productId);
          if (!product) throw new AppError("Có hàng hóa kiểm kê không hợp lệ.");
          const actual = numberValue(row, "actualQuantity");
          if (!Number.isFinite(actual) || actual < 0) throw new AppError("Tồn thực tế không được âm.");
          statements.push(
            db.prepare(`INSERT INTO stock_count_items (id, stock_count_id, product_id, system_quantity, actual_quantity, difference, notes)
              SELECT ?, ?, id, stock_quantity, ?, ? - stock_quantity, ? FROM products WHERE id = ?`)
              .bind(id("countline"), countId, actual, actual, optional(row, "notes"), productId),
            db.prepare(`INSERT INTO inventory_transactions (id, code, product_id, type, quantity, before_quantity, after_quantity, reference_type, reference_id, reason, created_by)
              SELECT ?, ?, id, 'ADJUST', ABS(? - stock_quantity), stock_quantity, ?, 'STOCK_COUNT', ?, 'Điều chỉnh sau kiểm kê', ?
              FROM products WHERE id = ? AND stock_quantity <> ?`)
              .bind(id("stock"), code("DC"), actual, actual, countId, user.id, productId, actual),
            db.prepare("UPDATE products SET stock_quantity = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND stock_quantity <> ?")
              .bind(actual, productId, actual),
          );
        }
        await db.batch(statements);
        await audit(request, user.id, "STOCK_COUNT_COMPLETED", "STOCK_COUNT", countId, "Hoàn tất kiểm kê kho", { itemCount: rows.length });
        break;
      }
      case "shift.open": {
        requireAny(user, ["SHIFTS_MANAGE"]);
        if (await queryOne("SELECT id FROM work_shifts WHERE cashier_id=? AND status='OPEN'", user.id)) throw new AppError("Bạn đã có một ca đang mở.");
        const openingCash = numberValue(payload, "openingCash");
        if (openingCash < 0) throw new AppError("Tiền đầu ca không được âm.");
        const shiftId = id("shift");
        const openResults = await db.batch([
          db.prepare("INSERT INTO work_shifts (id, code, cashier_id, opening_cash, notes) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM work_shifts WHERE cashier_id = ? AND status = 'OPEN')")
            .bind(shiftId, code("CA"), user.id, openingCash, optional(payload, "notes"), user.id),
          db.prepare("INSERT INTO shift_cash_movements (id, shift_id, type, amount, notes, created_by) SELECT ?, ?, 'OPENING', ?, 'Tiền đầu ca', ? WHERE EXISTS (SELECT 1 FROM work_shifts WHERE id = ?)")
            .bind(id("cash"), shiftId, openingCash, user.id, shiftId),
        ]);
        if (!openResults[0]?.meta?.changes) throw new AppError("Bạn đã có một ca đang mở.", 409);
        await audit(request, user.id, "SHIFT_OPENED", "WORK_SHIFT", shiftId, "Mở ca làm việc", { openingCash });
        break;
      }
      case "shift.cashMovement": {
        requireAny(user, ["SHIFTS_MANAGE"]);
        const shiftId = value(payload, "shiftId");
        const direction = value(payload, "direction");
        const amount = numberValue(payload, "amount");
        const reason = value(payload, "reason");
        const requestKey = value(payload, "idempotencyKey").toLowerCase();
        const movementId = id("cash");
        const [insert] = await db.batch([
          db.prepare(`INSERT INTO shift_cash_movements
            (id, shift_id, type, amount, reference_type, reference_id, notes, created_by)
            SELECT ?, ws.id, ?, ?, 'MANUAL_CASH', ?, ?, ?
            FROM work_shifts ws
            WHERE ws.id = ? AND ws.cashier_id = ? AND ws.status = 'OPEN'
              AND (? = 'CASH_IN' OR ? <= COALESCE((
                SELECT SUM(CASE WHEN m.type IN ('OPENING', 'PAYMENT', 'CASH_IN') THEN m.amount
                  WHEN m.type = 'CASH_OUT' THEN -m.amount ELSE 0 END)
                FROM shift_cash_movements m WHERE m.shift_id = ws.id
              ), ws.opening_cash))
            ON CONFLICT (shift_id, reference_id) WHERE reference_type = 'MANUAL_CASH' DO NOTHING`)
            .bind(movementId, direction, amount, requestKey, reason, user.id, shiftId, user.id, direction, amount),
          auditStatement(request, user.id, "SHIFT_CASH_MOVEMENT_RECORDED", "SHIFT_CASH_MOVEMENT", movementId,
            direction === "CASH_IN" ? "Thu tiền ngoài hóa đơn" : "Chi tiền ngoài hóa đơn",
            { shiftId, direction, amount },
            { sql: "EXISTS (SELECT 1 FROM shift_cash_movements WHERE id = ?)", bindings: [movementId] }),
        ]);
        if (insert.meta?.changes) {
          result = { movementId, deduplicated: false };
          break;
        }
        const recorded = await queryOne<{ id: string; type: string; amount: number; notes: string }>(
          `SELECT m.id, m.type, m.amount, m.notes FROM shift_cash_movements m
            JOIN work_shifts ws ON ws.id = m.shift_id
            WHERE m.shift_id = ? AND ws.cashier_id = ? AND m.created_by = ?
              AND m.reference_type = 'MANUAL_CASH' AND m.reference_id = ?`,
          shiftId, user.id, user.id, requestKey,
        );
        if (!recorded) {
          const currentShift = await queryOne<{ status: string }>("SELECT status FROM work_shifts WHERE id = ? AND cashier_id = ?", shiftId, user.id);
          if (!currentShift) throw new AppError("Không tìm thấy ca của bạn.", 404, "NOT_FOUND");
          if (currentShift.status !== "OPEN") throw new AppError("Ca làm việc đã chốt.", 409, "CONFLICT");
          throw new AppError("Số tiền chi vượt số dư tiền mặt hiện tại.", 409, "CONFLICT");
        }
        if (recorded.type !== direction || recorded.amount !== amount || recorded.notes !== reason) {
          throw new AppError("Mã yêu cầu đã được dùng cho một nội dung khác.", 409, "CONFLICT");
        }
        result = { movementId: recorded.id, deduplicated: true };
        break;
      }
      case "shift.close": {
        requireAny(user, ["SHIFTS_MANAGE"]);
        const shift = await queryOne<{ id: string; opening_cash: number }>("SELECT id, opening_cash FROM work_shifts WHERE cashier_id=? AND status='OPEN'", user.id);
        if (!shift) throw new AppError("Bạn không có ca đang mở.");
        const actual = numberValue(payload, "actualCash");
        if (actual < 0) throw new AppError("Tiền thực tế không được âm.");
        const closeResults = await db.batch([
          db.prepare(`UPDATE work_shifts SET
            status = 'CLOSED',
            closed_at = CURRENT_TIMESTAMP,
            expected_cash = COALESCE((SELECT SUM(CASE WHEN type IN ('OPENING','PAYMENT','CASH_IN') THEN amount WHEN type = 'CASH_OUT' THEN -amount ELSE 0 END) FROM shift_cash_movements WHERE shift_id = ?), 0),
            actual_cash = ?,
            difference = ? - COALESCE((SELECT SUM(CASE WHEN type IN ('OPENING','PAYMENT','CASH_IN') THEN amount WHEN type = 'CASH_OUT' THEN -amount ELSE 0 END) FROM shift_cash_movements WHERE shift_id = ?), 0),
            notes = COALESCE(?, notes),
            closed_by = ?
            WHERE id = ? AND cashier_id = ? AND status = 'OPEN'`)
            .bind(shift.id, actual, actual, shift.id, optional(payload, "notes"), user.id, shift.id, user.id),
          db.prepare(`INSERT INTO shift_cash_movements (id, shift_id, type, amount, notes, created_by)
            SELECT ?, ?, 'CLOSING', ?, 'Tiền thực tế chốt ca', ?
            WHERE EXISTS (SELECT 1 FROM work_shifts WHERE id = ? AND status = 'CLOSED')
              AND NOT EXISTS (SELECT 1 FROM shift_cash_movements WHERE shift_id = ? AND type = 'CLOSING')`)
            .bind(id("cash"), shift.id, actual, user.id, shift.id, shift.id),
        ]);
        if (!closeResults[0]?.meta?.changes) throw new AppError("Ca làm việc đã được chốt trước đó.", 409);
        const closedShift = await queryOne<{ expected_cash: number; difference: number }>("SELECT expected_cash, difference FROM work_shifts WHERE id = ?", shift.id);
        const cashFlow = Number(closedShift?.expected_cash ?? 0);
        const difference = Number(closedShift?.difference ?? 0);
        await audit(request, user.id, "SHIFT_CLOSED", "WORK_SHIFT", shift.id, "Chốt ca làm việc", { expected: cashFlow, actual, difference });
        result = { expectedCash: cashFlow, difference };
        break;
      }
      default: throw new AppError("Thao tác không được hỗ trợ.", 404, "ACTION_NOT_FOUND");
    }
    return jsonNoStore({ ok: true, data: result });
  } catch (error) {
    await discardRequestBody(request);
    const dbConstraint = classifyDbConstraintError(error);
    if (dbConstraint) return responseError(dbConstraint, { includeCode: true });
    return responseError(error, { includeCode: true });
  }
}
