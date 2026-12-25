import { env } from "cloudflare:workers";
import { AppError, auditStatement, getRawDb, jsonNoStore, queryOne, requireUser } from "@/lib/server";
import { getSePayCheckoutConfig, getSePayIpnSecurityConfig, type SePayIpnSecurityConfig } from "@/lib/sepay";

export type PaymentSettings = {
  environment: "sandbox" | "production";
  merchantId: string; merchantSecret: string; ipnSecret: string;
  ipnHmacSecret: string; ipnMaxAgeSeconds: number;
  payeeAccount: string; payeeBank: string;
  returnUrl: string | null; cancelUrl: string | null;
  bank: { name: string; code: string; accountNumber: string; accountHolder: string; qrImageId: string | null; active: boolean };
};
export const emptySettings = (): PaymentSettings => ({
  environment: "sandbox", merchantId: "", merchantSecret: "", ipnSecret: "", ipnHmacSecret: "",
  ipnMaxAgeSeconds: 300, payeeAccount: "", payeeBank: "", returnUrl: null, cancelUrl: null,
  bank: { name: "", code: "", accountNumber: "", accountHolder: "", qrImageId: null, active: false },
});
type SettingsRow = { version: number; key_version: string; nonce: string; ciphertext: string };
const encode = (v: Uint8Array) => btoa(String.fromCharCode(...v));
const decode = (v: string) => Uint8Array.from(atob(v), c => c.charCodeAt(0));
export async function configurationKey() {
  const value = env.PAYMENT_SETTINGS_KEY;
  const version = env.PAYMENT_SETTINGS_KEY_VERSION;
  if (!value || !version || !/^[a-zA-Z0-9_-]{1,40}$/.test(version)) throw new AppError("Khóa bảo vệ cấu hình chưa sẵn sàng.", 503);
  try {
    const bytes = decode(value);
    if (bytes.length !== 32) throw new Error();
    return { version, key: await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]) };
  } catch { throw new AppError("Khóa bảo vệ cấu hình không hợp lệ.", 503); }
}
export function configurationKeyReadiness() {
  const value = env.PAYMENT_SETTINGS_KEY?.trim();
  const version = env.PAYMENT_SETTINGS_KEY_VERSION?.trim();
  if (!value) return "MISSING_KEY" as const;
  if (!version || !/^[a-zA-Z0-9_-]{1,40}$/.test(version)) return "MISSING_VERSION" as const;
  try { if (decode(value).length !== 32) return "INVALID_KEY" as const; }
  catch { return "INVALID_KEY" as const; }
  return "READY" as const;
}
export async function sealSettings(settings: PaymentSettings, version: number) {
  const master = await configurationKey();
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = new TextEncoder().encode(`bidaflow:payment-settings:1:${master.version}:${version}`);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData }, master.key, new TextEncoder().encode(JSON.stringify(settings)));
  return { keyVersion: master.version, nonce: encode(nonce), ciphertext: encode(new Uint8Array(ciphertext)) };
}
export async function storedSettings(): Promise<{ version: number; settings: PaymentSettings; schemaReady: boolean }> {
  // A legacy database can continue using its existing environment configuration.
  // Absence is explicit; authentication/decryption failures below never fall back.
  if (!await queryOne("SELECT name FROM sqlite_master WHERE type='table' AND name='payment_configuration_versions'")) return {version:0,settings:emptySettings(),schemaReady:false};
  const row = await queryOne<SettingsRow>("SELECT version,key_version,nonce,ciphertext FROM payment_configuration_versions ORDER BY version DESC LIMIT 1");
  if (!row) return { version: 0, settings: emptySettings(), schemaReady:true };
  const master = await configurationKey();
  if (row.key_version !== master.version) throw new AppError("Phiên bản khóa cấu hình không khả dụng.", 503);
  try {
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(row.nonce), additionalData: new TextEncoder().encode(`bidaflow:payment-settings:1:${row.key_version}:${row.version}`) }, master.key, decode(row.ciphertext));
    const settings = JSON.parse(new TextDecoder().decode(plaintext)) as PaymentSettings;
    if (!settings.bank || !["sandbox", "production"].includes(settings.environment)) throw new Error();
    return { version: row.version, settings, schemaReady:true };
  } catch { throw new AppError("Không thể xác thực cấu hình đã lưu. Liên hệ quản trị viên.", 503); }
}
export async function effectiveSettings() {
  // Always authenticate stored ciphertext, even when environment credentials take precedence.
  const stored = await storedSettings();
  const checkout = getSePayCheckoutConfig();
  const security = getSePayIpnSecurityConfig();
  const hasEnvironment = Boolean(checkout.merchantId || checkout.merchantSecret || security.secretKeys.length || security.hmacSecrets.length);
  const settings = hasEnvironment ? { ...stored.settings, ...checkout,
    returnUrl: checkout.returnUrl ?? stored.settings.returnUrl,
    cancelUrl: checkout.cancelUrl ?? stored.settings.cancelUrl,
    ipnSecret: security.secretKeys.find(k => k.slot === "primary")?.value ?? "",
    ipnHmacSecret: security.hmacSecrets.find(k => k.slot === "primary")?.value ?? "",
    ipnMaxAgeSeconds: security.maxAgeSeconds ?? 300,
    payeeAccount: security.expectedPayeeAccount ?? "", payeeBank: security.expectedPayeeBank ?? "",
  } : stored.settings;
  const ipn: SePayIpnSecurityConfig = hasEnvironment ? security : {
    secretKeys: settings.ipnSecret ? [{ slot: "primary", value: settings.ipnSecret }] : [],
    hmacSecrets: settings.ipnHmacSecret ? [{ slot: "primary", value: settings.ipnHmacSecret }] : [],
    expectedMerchantId: settings.merchantId || null,
    expectedPayeeAccount: settings.payeeAccount.replace(/[\s.-]/g, "").toUpperCase() || null,
    expectedPayeeBank: settings.payeeBank.toUpperCase() || null,
    maxAgeSeconds: settings.ipnMaxAgeSeconds,
    // Approval is a deployment secret; never editable through settings API.
    autoVerifiedApproved: security.autoVerifiedApproved,
  };
  const provider = !hasEnvironment && stored.version ? await queryOne<{outcome:string}>(`SELECT json_extract(metadata_json,'$.outcome') AS outcome FROM audit_logs
    WHERE action='PAYMENT_PROVIDER_VERIFIED' AND json_valid(metadata_json) AND json_extract(metadata_json,'$.version')=? ORDER BY rowid DESC LIMIT 1`,stored.version) : null;
  const verifiedIpn = !hasEnvironment && stored.version ? await queryOne(`SELECT e.id FROM payment_webhook_events e JOIN payment_requests p ON p.id=e.payment_request_id
    WHERE p.configuration_version=? AND e.verification_status='VERIFIED' AND e.outcome IN ('SETTLED','DEDUPLICATED') LIMIT 1`,stored.version) : null;
  return { ...stored, settings, ipn, providerVerified:provider?.outcome === "PROVIDER_VERIFIED", ipnVerified:Boolean(verifiedIpn), source: hasEnvironment ? "ENVIRONMENT" : stored.version ? "DATABASE" : "UNCONFIGURED" };
}
export async function requirePaymentAdmin(request: Request) {
  const user = await requireUser(request, "PAYMENTS_MANAGE");
  if (user.roleCode !== "ADMIN") throw new AppError("Chỉ quản trị viên được quản lý cấu hình thanh toán.", 403);
  return user;
}
export function maskedSettings(value: Awaited<ReturnType<typeof effectiveSettings>>) {
  const s = value.settings;
  const present = (v: string) => ({ configured: Boolean(v) });
  const ipnReady = Boolean(s.ipnSecret || s.ipnHmacSecret);
  const checkoutConfigured = Boolean(s.merchantId && s.merchantSecret);
  const paymentBlockers = [
    ...(!checkoutConfigured ? ["CHECKOUT_CREDENTIALS_MISSING"] : []),
    ...(!ipnReady ? ["IPN_SECRET_MISSING"] : []),
    ...(!value.providerVerified ? ["PROVIDER_NOT_VERIFIED"] : []),
    ...(!value.ipnVerified ? ["IPN_CALLBACK_NOT_VERIFIED"] : []),
    ...(!s.payeeAccount ? ["PAYEE_ACCOUNT_MISSING"] : []),
    ...(!s.payeeBank ? ["PAYEE_BANK_MISSING"] : []),
    ...(s.environment === "production" && !value.ipn.autoVerifiedApproved ? ["PRODUCTION_APPROVAL_REQUIRED"] : []),
  ];
  return { version: value.version, schemaReady:value.schemaReady, source: value.source, environment: s.environment,
    merchantId: present(s.merchantId), merchantSecret: present(s.merchantSecret), ipnSecret: present(s.ipnSecret), ipnHmacSecret: present(s.ipnHmacSecret),
    payeeAccount: s.payeeAccount ? `••••${s.payeeAccount.slice(-4)}` : "", payeeBank: s.payeeBank,
    returnUrl: s.returnUrl, cancelUrl: s.cancelUrl, ipnMaxAgeSeconds: s.ipnMaxAgeSeconds,
    bank: { ...s.bank, accountNumber: s.bank.accountNumber ? `••••${s.bank.accountNumber.slice(-4)}` : "" },
    checkoutConfigured, ipnConfigured: ipnReady, ipnVerified: value.ipnVerified, providerVerified: value.providerVerified,
    autoVerificationApproved: value.ipn.autoVerifiedApproved,
    paymentReady: paymentBlockers.length === 0,
    paymentBlockers,
  };
}
export function patchSettings(previous: PaymentSettings, input: Record<string, unknown>): PaymentSettings {
  const next = structuredClone(previous);
  const fields = ["merchantId", "merchantSecret", "ipnSecret", "ipnHmacSecret", "payeeAccount", "payeeBank"] as const;
  for (const field of fields) if (field in input) {
    if (typeof input[field] !== "string" || input[field].length > 512 || /[\r\n\0]/.test(input[field])) throw new AppError("Trường cấu hình không hợp lệ.");
    // Empty secret inputs preserve the old value. Explicit replacement requires a nonempty string.
    if (input[field].trim()) next[field] = input[field].trim();
  }
  if ("environment" in input) {
    if (input.environment !== "sandbox" && input.environment !== "production") throw new AppError("Môi trường không hợp lệ.");
    next.environment = input.environment;
  }
  for (const field of ["returnUrl", "cancelUrl"] as const) if (field in input) {
    if (input[field] === null || input[field] === "") { next[field] = null; continue; }
    if (typeof input[field] !== "string" || input[field].length > 1000) throw new AppError("URL không hợp lệ.");
    let url: URL; try { url = new URL(input[field]); } catch { throw new AppError("URL không hợp lệ."); }
    if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new AppError("URL phải dùng HTTPS và không chứa thông tin đăng nhập.");
    next[field] = url.href;
  }
  if ("ipnMaxAgeSeconds" in input) {
    if (!Number.isInteger(input.ipnMaxAgeSeconds) || Number(input.ipnMaxAgeSeconds) < 30 || Number(input.ipnMaxAgeSeconds) > 3600) throw new AppError("Thời hạn IPN không hợp lệ.");
    next.ipnMaxAgeSeconds = Number(input.ipnMaxAgeSeconds);
  }
  if ("bank" in input) {
    if (!input.bank || typeof input.bank !== "object" || Array.isArray(input.bank)) throw new AppError("Thông tin ngân hàng không hợp lệ.");
    const bank = input.bank as Record<string, unknown>;
    for (const field of ["name", "code", "accountNumber", "accountHolder"] as const) if (field in bank) {
      if (typeof bank[field] !== "string" || bank[field].length > 150 || /[\r\n\0]/.test(bank[field])) throw new AppError("Thông tin ngân hàng không hợp lệ.");
      next.bank[field] = bank[field].trim();
    }
    if ("active" in bank) { if (typeof bank.active !== "boolean") throw new AppError("Trạng thái không hợp lệ."); next.bank.active = bank.active; }
    if ("qrImageId" in bank) {
      if (bank.qrImageId !== null && (typeof bank.qrImageId !== "string" || !/^img_[a-f0-9-]{36}$/.test(bank.qrImageId))) throw new AppError("Ảnh QR không hợp lệ.");
      next.bank.qrImageId = bank.qrImageId as string | null;
    }
  }
  const manualBankDetailsComplete = Boolean(next.bank.name && next.bank.code && next.bank.accountNumber && next.bank.accountHolder);
  if (next.bank.active && !next.bank.qrImageId && !manualBankDetailsComplete) throw new AppError("Để hiển thị chuyển khoản, hãy tải ảnh QR hoặc nhập đủ thông tin tài khoản ngân hàng.");
  return next;
}
export async function saveSettings(request: Request, input: Record<string, unknown>) {
  const user = await requirePaymentAdmin(request);
  const previous = await storedSettings();
  if (!previous.schemaReady) throw new AppError("Cần áp dụng migration cấu hình thanh toán trước khi lưu.",503);
  if (input.expectedVersion !== previous.version) throw new AppError("Cấu hình đã thay đổi. Vui lòng tải lại.", 409);
  const settings = patchSettings(previous.settings, input);
  if (settings.bank.qrImageId && !await queryOne("SELECT id FROM image_assets WHERE id=? AND purpose='BANK_QR' AND deleted_at IS NULL", settings.bank.qrImageId)) throw new AppError("Ảnh QR không tồn tại.");
  const version = previous.version + 1;
  const sealed = await sealSettings(settings, version);
  const db = getRawDb();
  const results = await db.batch([
    db.prepare(`INSERT INTO payment_configuration_versions(version,key_version,nonce,ciphertext,created_by,qr_image_id)
      SELECT ?,?,?,?,?,? WHERE COALESCE((SELECT MAX(version) FROM payment_configuration_versions),0)=?
      AND NOT EXISTS(SELECT 1 FROM payment_requests WHERE status IN ('PENDING','REVIEW'))
      AND NOT EXISTS(SELECT 1 FROM payment_display_sessions WHERE expires_at>? AND revoked_at IS NULL)
      AND (? IS NULL OR EXISTS(SELECT 1 FROM image_assets WHERE id=? AND purpose='BANK_QR' AND deleted_at IS NULL))`)
      .bind(version, sealed.keyVersion, sealed.nonce, sealed.ciphertext, user.id, settings.bank.qrImageId, previous.version, Date.now(), settings.bank.qrImageId, settings.bank.qrImageId),
    auditStatement(request, user.id, "PAYMENT_SETTINGS_SAVED", "PAYMENT_CONFIGURATION", String(version), "Cập nhật cấu hình thanh toán", { version },
      { sql: "EXISTS(SELECT 1 FROM payment_configuration_versions WHERE CAST(version AS TEXT)=? AND nonce=?)", bindings: [String(version), sealed.nonce] }),
  ]);
  if (!results[0].meta.changes) throw new AppError("Cấu hình đã thay đổi hoặc còn giao dịch cần đối soát. Giữ nguyên cấu hình hiện tại.", 409);
  return jsonNoStore({ ok: true, data: maskedSettings(await effectiveSettings()) });
}


export function checkoutReadiness({ settings, ipn }: Awaited<ReturnType<typeof effectiveSettings>>, requestUrl: string) {
  if (settings.environment === "production" && !ipn.autoVerifiedApproved) {
    return { code: "SEPAY_PRODUCTION_NOT_APPROVED" } as const;
  }
  if (!settings.merchantId || !settings.merchantSecret || !(ipn.secretKeys.length || ipn.hmacSecrets.length)) {
    return { code: "SEPAY_NOT_CONFIGURED" } as const;
  }
  const base = getSePayCheckoutConfig().publicBaseUrl ??
    (settings.environment === "sandbox" ? new URL(requestUrl).origin : "");
  if (![base, settings.returnUrl, settings.cancelUrl].every(url => url == null || isPublicHttpsUrl(url))) {
    return { code: "SEPAY_CALLBACK_URL_NOT_PUBLIC" } as const;
  }
  return { code: null, origin: new URL(base).origin } as const;
}

const isPublicHttpsUrl = (value: string) => {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
    const privateIp = /^\[(::|::1|::ffff:.*|f[cd].*|fe[89ab].*)\]$/.test(hostname) || /^169\.254\./.test(hostname) ||
      /^127\./.test(hostname) || /^10\./.test(hostname) || /^192\.168\./.test(hostname) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(hostname) || hostname === "0.0.0.0";
    return url.protocol === "https:" && !url.username && !url.password &&
      hostname !== "localhost" && !hostname.endsWith(".localhost") && !privateIp;
  } catch { return false; }
};
