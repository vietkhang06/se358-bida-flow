import { z } from "zod";

export const ACTION_ERROR_CODES = [
  "INVALID_JSON",
  "INVALID_REQUEST",
  "INVALID_PAYLOAD",
  "UNAUTHENTICATED",
  "ORIGIN_DENIED",
  "FORBIDDEN",
  "ACTION_NOT_FOUND",
  "NOT_FOUND",
  "CONFLICT",
  "BUSINESS_RULE",
  "DB_CONSTRAINT",
  "INTERNAL_ERROR",
  "SEPAY_CALLBACK_URL_NOT_PUBLIC",
] as const;

export type ActionErrorCode = (typeof ACTION_ERROR_CODES)[number];

export type ActionFieldIssue = {
  path: string;
  message: string;
};

export type ActionSuccessResponse<T = unknown> = {
  ok: true;
  data: T;
};

export type ActionErrorResponse = {
  error: string;
  code: ActionErrorCode;
  issues?: ActionFieldIssue[];
};

export const PAYMENT_METHODS = ["CASH", "BANK_TRANSFER", "CARD", "EWALLET"] as const;
export const PAYMENT_RECORDING_MODES = ["COUNTER_CASH", "MANUAL_EXTERNAL"] as const;
export const TABLE_STATUSES = ["AVAILABLE", "RESERVED", "MAINTENANCE"] as const;
export const RESERVATION_SAVE_STATUSES = ["PENDING", "CONFIRMED"] as const;
export const RESERVATION_TRANSITION_STATUSES = ["CONFIRMED", "CANCELLED", "NO_SHOW"] as const;
export const PRODUCT_KINDS = ["PRODUCT", "SERVICE"] as const;
export const ORDER_ITEM_STATUSES = ["PENDING", "PREPARING", "SERVED", "CANCELLED"] as const;
export const INVOICE_ADJUSTMENT_TYPES = ["DISCOUNT", "SURCHARGE"] as const;
export const INVENTORY_MOVE_TYPES = ["IN", "OUT", "ADJUST"] as const;
export const USER_STATUSES = ["ACTIVE", "LOCKED"] as const;

const STRICT_NUMERIC_STRING = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const OFFSET_ISO_TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/;

function parseFiniteNumber(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || !STRICT_NUMERIC_STRING.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function isValidOffsetIsoTimestamp(raw: string): boolean {
  if (!OFFSET_ISO_TIMESTAMP.test(raw)) return false;
  const date = new Date(raw);
  const day = raw.slice(0, 10);
  return Number.isFinite(date.getTime()) && new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day;
}

function requiredText(label: string) {
  return z.custom<string>(
    (val) => typeof val === "string" && val.trim().length > 0,
    { message: `${label} là bắt buộc.` },
  ).transform((val) => val.trim());
}

function optionalText(label: string) {
  return z.custom<string | null>(
    (val) => val === null || typeof val === "string",
    { message: `${label} phải là chuỗi.` },
  ).optional().transform((val) => {
    if (val == null) return null;
    const trimmed = val.trim();
    return trimmed ? trimmed : null;
  });
}

function optionalPhone(label: string) {
  return optionalText(label).refine((value) => {
    if (value === null) return true;
    const compact = value.replace(/[\s().-]/g, "");
    return /^(?:0\d{9,10}|\+?84\d{9,10})$/.test(compact);
  }, { message: `${label} không hợp lệ.` });
}

function optionalEmail(label: string) {
  return optionalText(label).refine((value) =>
    value === null || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
  { message: `${label} không hợp lệ.` });
}

function optionalStringWithDefault(label: string, fallback: string) {
  return z.custom<string | null>(
    (val) => val === null || typeof val === "string",
    { message: `${label} phải là chuỗi.` },
  ).optional().transform((val) => {
    if (val == null) return fallback;
    const trimmed = val.trim();
    return trimmed || fallback;
  });
}

type NumberRule = {
  label: string;
  min?: number;
  max?: number;
  exclusiveMin?: number;
  integer?: boolean;
  rangeMessage?: string;
};

function checkNumberConstraints(parsed: number | null, rule: NumberRule, ctx: z.RefinementCtx): number {
  if (parsed === null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${rule.label} không hợp lệ.` });
    return z.NEVER;
  }
  if (rule.integer && !Number.isSafeInteger(parsed)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${rule.label} phải là số nguyên.` });
    return z.NEVER;
  }
  if (rule.exclusiveMin !== undefined && parsed <= rule.exclusiveMin) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: rule.rangeMessage ?? `${rule.label} phải lớn hơn ${rule.exclusiveMin}.` });
    return z.NEVER;
  }
  if (rule.min !== undefined && parsed < rule.min) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: rule.rangeMessage ?? `${rule.label} không được nhỏ hơn ${rule.min}.` });
    return z.NEVER;
  }
  if (rule.max !== undefined && parsed > rule.max) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: rule.rangeMessage ?? `${rule.label} không được lớn hơn ${rule.max}.` });
    return z.NEVER;
  }
  return parsed;
}

function requiredNumber(rule: NumberRule) {
  return z.custom<number | string>(
    (val) => val !== undefined && val !== null && (typeof val === "number" || typeof val === "string"),
    { message: `${rule.label} không hợp lệ.` },
  ).transform((val, ctx) => {
    if (typeof val === "string" && val.trim() === "") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${rule.label} là bắt buộc.` });
      return z.NEVER;
    }
    return checkNumberConstraints(parseFiniteNumber(val), rule, ctx);
  });
}

function optionalNumberWithDefault(rule: NumberRule & { fallback: number }) {
  return z.custom<number | string | null>(
    (val) => val === null || typeof val === "number" || typeof val === "string",
    { message: `${rule.label} không hợp lệ.` },
  ).optional().transform((val, ctx) => {
    if (val === undefined || val === null || (typeof val === "string" && val.trim() === "")) {
      return rule.fallback;
    }
    return checkNumberConstraints(parseFiniteNumber(val), rule, ctx);
  });
}

function optionalNullableNumber(rule: NumberRule) {
  return z.custom<number | string | null>(
    (val) => val === null || typeof val === "number" || typeof val === "string",
    { message: `${rule.label} không hợp lệ.` },
  ).optional().transform((val, ctx) => {
    if (val === undefined || val === null || (typeof val === "string" && val.trim() === "")) {
      return null;
    }
    return checkNumberConstraints(parseFiniteNumber(val), rule, ctx);
  });
}

function requiredTimestamp(label: string) {
  return z.custom<string>(
    (val) => typeof val === "string" && val.trim().length > 0,
    { message: `${label} là bắt buộc.` },
  ).transform((val, ctx) => {
    const trimmed = val.trim();
    if (!isValidOffsetIsoTimestamp(trimmed)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label} phải là thời gian ISO có múi giờ.` });
      return z.NEVER;
    }
    return new Date(trimmed).toISOString();
  });
}

function optionalNullableTimestamp(label: string) {
  return z.custom<string | null>(
    (val) => val === null || typeof val === "string",
    { message: `${label} phải là chuỗi.` },
  ).optional().transform((val, ctx) => {
    if (val == null) return null;
    const trimmed = val.trim();
    if (!trimmed) return null;
    if (!isValidOffsetIsoTimestamp(trimmed)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label} phải là thời gian ISO có múi giờ.` });
      return z.NEVER;
    }
    return new Date(trimmed).toISOString();
  });
}

function requiredEnum<const T extends readonly [string, ...string[]]>(values: T, label: string) {
  return z.custom<T[number]>(
    (val) => typeof val === "string" && (values as readonly string[]).includes(val.trim()),
    { message: `${label} không hợp lệ.` },
  ).transform((val) => val.trim() as T[number]);
}

function optionalEnum<const T extends readonly [string, ...string[]]>(values: T, label: string) {
  return z.custom<T[number] | "" | null>(
    (val) => val === null || (typeof val === "string" && (val.trim() === "" || (values as readonly string[]).includes(val.trim()))),
    { message: `${label} không hợp lệ.` },
  ).optional().transform((val) => {
    if (val == null) return undefined;
    const trimmed = val.trim();
    return trimmed ? (trimmed as T[number]) : undefined;
  });
}

function optionalBoolean(label: string) {
  return z.custom<boolean>(
    (val) => typeof val === "boolean",
    { message: `${label} phải là boolean.` },
  ).optional();
}

function requiredUniqueStringArray(label: string) {
  return z.array(requiredText(label), {
    required_error: `${label} là bắt buộc.`,
    invalid_type_error: `${label} phải là danh sách.`,
  }).min(1, { message: `${label} cần ít nhất một phần tử.` })
    .transform((items) => [...new Set(items)]);
}

export const actionPayloadSchemas = {
  "profile.update": z.object({
    fullName: requiredText("Họ tên"),
    phone: optionalText("Số điện thoại"),
  }),
  "password.change": z.object({
    currentPassword: requiredText("Mật khẩu hiện tại"),
    newPassword: requiredText("Mật khẩu mới"),
    confirmPassword: requiredText("Xác nhận mật khẩu mới"),
  }),
  "user.invite": z.object({
    roleId: requiredText("Vai trò"),
    email: optionalText("Email"),
  }),
  "user.update": z.object({
    id: requiredText("Tài khoản"),
    roleId: requiredText("Vai trò"),
    fullName: requiredText("Họ tên"),
    phone: optionalText("Số điện thoại"),
    status: optionalEnum(USER_STATUSES, "Trạng thái").transform((v) => v ?? "ACTIVE"),
  }),
  "role.permissions": z.object({
    roleId: requiredText("Vai trò"),
    permissionCodes: z.array(requiredText("Mã quyền"), {
      invalid_type_error: "Danh sách quyền không hợp lệ.",
    }).optional().default([]).transform((items) => [...new Set(items)]),
  }),
  "area.save": z.object({
    id: optionalText("Mã bản ghi"),
    code: requiredText("Mã khu vực"),
    name: requiredText("Tên khu vực"),
    description: optionalText("Mô tả"),
    sortOrder: optionalNumberWithDefault({ label: "Thứ tự", fallback: 0, min: 0, integer: true }),
  }),
  "area.delete": z.object({
    id: requiredText("Khu vực"),
  }),
  "tableType.save": z.object({
    id: optionalText("Mã bản ghi"),
    code: requiredText("Mã loại bàn"),
    name: requiredText("Tên loại bàn"),
    description: optionalText("Mô tả"),
    baseHourlyRate: optionalNumberWithDefault({ label: "Giá cơ bản / giờ", fallback: 0, min: 0, integer: true }),
    color: optionalStringWithDefault("Màu loại bàn", "#16a085").refine(
      (val) => /^#[0-9a-f]{6}$/i.test(val),
      { message: "Màu loại bàn không hợp lệ." },
    ),
  }),
  "tableType.delete": z.object({
    id: requiredText("Loại bàn"),
  }),
  "table.save": z.object({
    id: optionalText("Mã bản ghi"),
    code: requiredText("Mã bàn"),
    name: requiredText("Tên bàn"),
    areaId: requiredText("Khu vực"),
    tableTypeId: requiredText("Loại bàn"),
    notes: optionalText("Ghi chú"),
    sortOrder: optionalNumberWithDefault({ label: "Thứ tự", fallback: 0, min: 0, integer: true }),
  }),
  "table.delete": z.object({
    id: requiredText("Bàn"),
  }),
  "table.status": z.object({
    id: requiredText("Bàn"),
    status: requiredEnum(TABLE_STATUSES, "Trạng thái bàn"),
  }),
  "price.save": z.object({
    id: optionalText("Mã bản ghi"),
    tableTypeId: requiredText("Loại bàn"),
    name: requiredText("Tên khung giá"),
    hourlyRate: requiredNumber({ label: "Đơn giá / giờ", min: 0, integer: true }),
    daysMask: optionalNumberWithDefault({ label: "Mặt nạ ngày", fallback: 127, min: 1, max: 127, integer: true }),
    startMinute: optionalNumberWithDefault({ label: "Phút bắt đầu", fallback: 0, min: 0, max: 1439, integer: true }),
    endMinute: optionalNumberWithDefault({ label: "Phút kết thúc", fallback: 1440, min: 1, max: 1440, integer: true }),
    priority: optionalNumberWithDefault({ label: "Độ ưu tiên", fallback: 0, min: 0, integer: true }),
    effectiveFrom: optionalNullableTimestamp("Hiệu lực từ"),
    effectiveTo: optionalNullableTimestamp("Hiệu lực đến"),
  }),
  "price.delete": z.object({
    id: requiredText("Khung giá"),
  }),
  "reservation.save": z.object({
    id: optionalText("Mã bản ghi"),
    tableId: requiredText("Bàn"),
    startsAt: requiredTimestamp("Thời gian bắt đầu"),
    endsAt: requiredTimestamp("Thời gian kết thúc"),
    customerName: requiredText("Tên khách"),
    customerPhone: requiredText("Số điện thoại"),
    customerId: optionalText("Khách hàng"),
    guestCount: optionalNumberWithDefault({ label: "Số khách", fallback: 1, min: 1, integer: true }),
    status: optionalEnum(RESERVATION_SAVE_STATUSES, "Trạng thái lịch đặt"),
    notes: optionalText("Ghi chú"),
  }),
  "reservation.status": z.object({
    id: requiredText("Lịch đặt"),
    status: requiredEnum(RESERVATION_TRANSITION_STATUSES, "Trạng thái lịch đặt"),
  }),
  "session.start": z.object({
    tableId: requiredText("Bàn"),
    customerId: optionalText("Khách hàng"),
    notes: optionalText("Ghi chú"),
  }),
  "reservation.seat": z.object({
    reservationId: requiredText("Lịch đặt"),
    notes: optionalText("Ghi chú"),
  }),
  "session.pause": z.object({
    sessionId: requiredText("Phiên chơi"),
    reason: optionalText("Lý do"),
  }),
  "session.resume": z.object({
    sessionId: requiredText("Phiên chơi"),
  }),
  "session.transfer": z.object({
    sessionId: requiredText("Phiên chơi"),
    toTableId: requiredText("Bàn đích"),
    reason: optionalText("Lý do"),
  }),
  "session.end": z.object({
    sessionId: requiredText("Phiên chơi"),
    confirmPendingOrders: optionalBoolean("Xác nhận món chưa hoàn thành").transform((v) => v ?? false),
  }),
  "category.save": z.object({
    id: optionalText("Mã bản ghi"),
    code: requiredText("Mã nhóm"),
    name: requiredText("Tên nhóm"),
    sortOrder: optionalNumberWithDefault({ label: "Thứ tự", fallback: 0, min: 0, integer: true }),
  }),
  "category.delete": z.object({
    id: requiredText("Nhóm sản phẩm"),
  }),
  "product.save": z.object({
    id: optionalText("Mã bản ghi"),
    code: requiredText("Mã sản phẩm"),
    name: requiredText("Tên sản phẩm"),
    categoryId: optionalText("Nhóm sản phẩm"),
    kind: optionalEnum(PRODUCT_KINDS, "Loại sản phẩm/dịch vụ").transform((v) => v ?? "PRODUCT"),
    unit: optionalStringWithDefault("Đơn vị", "phần"),
    salePrice: requiredNumber({ label: "Giá bán", min: 0, integer: true }),
    costPrice: optionalNumberWithDefault({ label: "Giá vốn", fallback: 0, min: 0, integer: true }),
    minStock: optionalNumberWithDefault({ label: "Tồn tối thiểu", fallback: 0, min: 0 }),
    trackStock: optionalBoolean("Theo dõi tồn kho"),
  }),
  "product.delete": z.object({
    id: requiredText("Sản phẩm"),
  }),
  "order.add": z.object({
    sessionId: requiredText("Phiên chơi"),
    productId: requiredText("Sản phẩm"),
    quantity: requiredNumber({ label: "Số lượng", exclusiveMin: 0, integer: true }),
    notes: optionalText("Ghi chú"),
  }),
  "order.item.update": z.object({
    itemId: requiredText("Món trong order"),
    quantity: requiredNumber({ label: "Số lượng", exclusiveMin: 0, integer: true }),
    notes: optionalText("Ghi chú"),
  }),
  "order.item.status": z.object({
    itemId: requiredText("Món trong order"),
    status: requiredEnum(ORDER_ITEM_STATUSES, "Trạng thái món"),
  }),
  "customer.save": z.object({
    id: optionalText("Mã bản ghi"),
    fullName: requiredText("Tên khách hàng"),
    phone: optionalPhone("Số điện thoại"),
    email: optionalEmail("Email"),
    dateOfBirth: optionalText("Ngày sinh"),
    notes: optionalText("Ghi chú"),
  }),
  "tier.save": z.object({
    id: optionalText("Mã bản ghi"),
    code: requiredText("Mã hạng"),
    name: requiredText("Tên hạng"),
    minPoints: optionalNumberWithDefault({ label: "Điểm tối thiểu", fallback: 0, min: 0, integer: true }),
    discountPercent: optionalNumberWithDefault({ label: "Mức giảm giá", fallback: 0, min: 0, max: 100, rangeMessage: "Mức giảm giá phải từ 0 đến 100%." }),
  }),
  "membership.save": z.object({
    customerId: requiredText("Khách hàng"),
    tierId: requiredText("Hạng hội viên"),
  }),
  "invoice.create": z.object({
    sessionId: requiredText("Phiên chơi"),
  }),
  "invoice.adjust": z.object({
    invoiceId: requiredText("Hóa đơn"),
    description: requiredText("Lý do"),
    amount: requiredNumber({ label: "Số tiền điều chỉnh", exclusiveMin: 0, integer: true }),
    type: optionalEnum(INVOICE_ADJUSTMENT_TYPES, "Loại điều chỉnh").transform((v) => v ?? "DISCOUNT"),
  }),
  "invoice.pay": z.object({
    invoiceId: requiredText("Hóa đơn"),
    method: requiredEnum(PAYMENT_METHODS, "Phương thức thanh toán"),
    amount: optionalNumberWithDefault({
      label: "Số tiền thanh toán",
      fallback: 0,
      min: 0,
      integer: true,
      rangeMessage: "Số tiền thanh toán không hợp lệ.",
    }),
    cashReceived: optionalNullableNumber({
      label: "Tiền mặt khách đưa",
      min: 0,
      integer: true,
      rangeMessage: "Tiền mặt khách đưa không hợp lệ.",
    }),
    reference: optionalText("Mã tham chiếu"),
    idempotencyKey: z.custom<string>(
      (val) => val === undefined || (typeof val === "string" && val.trim().length > 0 && val.trim().length <= 128),
      { message: "Khóa idempotency phải dài từ 1 đến 128 ký tự." },
    ).optional().transform((val) => val?.trim()),
    recordingMode: optionalEnum(PAYMENT_RECORDING_MODES, "Hình thức ghi nhận thanh toán"),
    externalConfirmed: optionalBoolean("Xác nhận đối chiếu giao dịch bên ngoài"),
  }),
  "invoice.cancel": z.object({
    invoiceId: requiredText("Hóa đơn"),
    reason: requiredText("Lý do hủy"),
  }),
  "invoice.split": z.object({
    invoiceId: requiredText("Hóa đơn"),
    itemIds: requiredUniqueStringArray("Dòng hóa đơn cần tách"),
  }),
  "invoice.merge": z.object({
    targetInvoiceId: requiredText("Hóa đơn đích"),
    sourceInvoiceIds: requiredUniqueStringArray("Hóa đơn nguồn"),
  }),
  "inventory.move": z.object({
    productId: requiredText("Hàng hóa"),
    type: requiredEnum(INVENTORY_MOVE_TYPES, "Loại giao dịch kho"),
    quantity: requiredNumber({ label: "Số lượng", min: 0, rangeMessage: "Số lượng không hợp lệ." }),
    reason: requiredText("Lý do"),
    unitCost: optionalNullableNumber({ label: "Giá nhập", min: 0 }),
  }).superRefine((val, ctx) => {
    if (val.type !== "ADJUST" && val.quantity <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["quantity"],
        message: "Số lượng không hợp lệ.",
      });
    }
  }),
  "replenish.request": z.object({
    productId: requiredText("Hàng hóa"),
    requestedQty: requiredNumber({ label: "Số lượng yêu cầu", exclusiveMin: 0 }),
    unitCost: optionalNumberWithDefault({ label: "Giá nhập", fallback: 0, min: 0 }),
    supplierName: optionalText("Nhà cung cấp"),
    note: optionalText("Ghi chú"),
  }),
  "replenish.receive": z.object({ requestId: requiredText("Phiếu bổ sung") }),
  "replenish.cancel": z.object({ requestId: requiredText("Phiếu bổ sung") }),
  "stock.count": z.object({
    notes: optionalText("Ghi chú"),
    items: z.array(
      z.object({
        productId: requiredText("Hàng hóa"),
        actualQuantity: requiredNumber({ label: "Tồn thực tế", min: 0 }),
        notes: optionalText("Ghi chú"),
      }),
      {
        required_error: "Phiếu kiểm kê chưa có hàng hóa.",
        invalid_type_error: "Danh sách kiểm kê không hợp lệ.",
      },
    ).min(1, { message: "Phiếu kiểm kê chưa có hàng hóa." }),
  }),
  "shift.open": z.object({
    openingCash: optionalNumberWithDefault({ label: "Tiền đầu ca", fallback: 0, min: 0, integer: true }),
    notes: optionalText("Ghi chú"),
  }),
  "shift.cashMovement": z.object({
    shiftId: requiredText("Ca làm việc"),
    direction: z.enum(["CASH_IN", "CASH_OUT"]),
    amount: requiredNumber({ label: "Số tiền", exclusiveMin: 0, integer: true, max: Number.MAX_SAFE_INTEGER }),
    reason: z.string().trim().min(5, "Lý do cần ít nhất 5 ký tự.").max(300, "Lý do tối đa 300 ký tự."),
    idempotencyKey: z.string().uuid("Mã yêu cầu không hợp lệ."),
  }),
  "shift.close": z.object({
    actualCash: optionalNumberWithDefault({ label: "Tiền thực tế", fallback: 0, min: 0, integer: true }),
    notes: optionalText("Ghi chú"),
  }),
} as const;

export type ActionPayloadSchemas = typeof actionPayloadSchemas;
export type ActionName = keyof ActionPayloadSchemas;

export const ACTION_NAMES = Object.keys(actionPayloadSchemas) as ActionName[];

export type ActionWirePayloadMap = {
  [K in ActionName]: z.input<ActionPayloadSchemas[K]>;
};

export type ActionPayloadMap = {
  [K in ActionName]: z.output<ActionPayloadSchemas[K]>;
};

export type ActionWirePayload<K extends ActionName = ActionName> = ActionWirePayloadMap[K];
export type ActionPayload<K extends ActionName = ActionName> = ActionPayloadMap[K];

export type ActionRequest<K extends ActionName = ActionName> = {
  [A in K]: {
    action: A;
    payload?: ActionWirePayloadMap[A];
  };
}[K];

export function isActionName(value: string): value is ActionName {
  return Object.hasOwn(actionPayloadSchemas, value);
}

export function validateActionPayload<K extends ActionName>(
  action: K,
  rawPayload: unknown,
): { ok: true; data: ActionPayloadMap[K] } | { ok: false; error: string; issues: ActionFieldIssue[] } {
  const schema = actionPayloadSchemas[action];
  const parsed = schema.safeParse(rawPayload);
  if (parsed.success) {
    return { ok: true, data: parsed.data as ActionPayloadMap[K] };
  }
  const issues: ActionFieldIssue[] = parsed.error.issues.map((issue) => ({
    path: issue.path.length ? issue.path.join(".") : "payload",
    message: issue.message,
  }));
  return {
    ok: false,
    error: issues[0]?.message ?? "Dữ liệu đầu vào không hợp lệ.",
    issues,
  };
}
