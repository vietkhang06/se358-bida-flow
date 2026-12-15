import { env } from "cloudflare:workers";

export type SePayEnvironment = "sandbox" | "production";

export type SePaySecretSlot = "primary" | "previous";

export type SePaySecretCandidate = {
  slot: SePaySecretSlot;
  value: string;
};

export type SePayConfig = {
  environment: SePayEnvironment;
  merchantId: string;
  merchantSecret: string;
  ipnSecret: string;
  returnUrl: string | null;
  cancelUrl: string | null;
};

export type SePayIpnSecurityConfig = {
  secretKeys: SePaySecretCandidate[];
  hmacSecrets: SePaySecretCandidate[];
  expectedMerchantId: string | null;
  expectedPayeeAccount: string | null;
  expectedPayeeBank: string | null;
  maxAgeSeconds: number | null;
  autoVerifiedApproved: boolean;
};

export type SePayCheckoutInput = {
  orderCode: string;
  amount: number;
  description: string;
  paymentMethod?: "BANK_TRANSFER" | "CARD" | "NAPAS_BANK_TRANSFER";
  successUrl: string;
  errorUrl: string;
  cancelUrl: string;
};

export type SePayCheckoutPayload = {
  checkoutUrl: string;
  fields: Record<string, string>;
};

export type SePayIpnOrder = {
  id: string | null;
  order_id: string | null;
  order_status: string | null;
  order_currency: string | null;
  order_amount: number | null;
  order_invoice_number: string | null;
  order_description: string | null;
};

export type SePayIpnTransaction = {
  id: string | null;
  payment_method: string | null;
  transaction_status: string | null;
  transaction_amount: number | null;
  account_number?: string | null;
  bank_code?: string | null;
};

export type SePayIpnPayload = {
  timestamp: number | null;
  notification_type: string;
  merchant?: string | null;
  request_id?: string | null;
  payee_account?: string | null;
  payee_bank?: string | null;
  order: SePayIpnOrder;
  transaction: SePayIpnTransaction | null;
};

function readEnvString(key: keyof Cloudflare.Env): string {
  const val = env[key];
  return typeof val === "string" ? val.trim() : "";
}

export function normalizeAccountNumber(value: string): string {
  return value.replace(/[\s.-]+/g, "").trim().toUpperCase();
}

export function getSePayEnvironment(): SePayEnvironment {
  const raw = readEnvString("SEPAY_ENV").toLowerCase();
  return raw === "production" ? "production" : "sandbox";
}

export function getSePayIpnSecret(): string {
  return readEnvString("SEPAY_IPN_SECRET");
}

export function getSePayIpnSecurityConfig(): SePayIpnSecurityConfig {
  const secretKeys: SePaySecretCandidate[] = [];
  const primarySecret = readEnvString("SEPAY_IPN_SECRET");
  const previousSecret = readEnvString("SEPAY_IPN_SECRET_PREVIOUS");
  if (primarySecret) secretKeys.push({ slot: "primary", value: primarySecret });
  if (previousSecret) secretKeys.push({ slot: "previous", value: previousSecret });

  const hmacSecrets: SePaySecretCandidate[] = [];
  const primaryHmac = readEnvString("SEPAY_IPN_HMAC_SECRET");
  const previousHmac = readEnvString("SEPAY_IPN_HMAC_SECRET_PREVIOUS");
  if (primaryHmac) hmacSecrets.push({ slot: "primary", value: primaryHmac });
  if (previousHmac) hmacSecrets.push({ slot: "previous", value: previousHmac });

  const expectedMerchantId = readEnvString("SEPAY_MERCHANT_ID") || null;
  const rawPayeeAccount = readEnvString("SEPAY_PAYEE_ACCOUNT");
  const expectedPayeeAccount = rawPayeeAccount ? normalizeAccountNumber(rawPayeeAccount) : null;
  const rawPayeeBank = readEnvString("SEPAY_PAYEE_BANK");
  const expectedPayeeBank = rawPayeeBank ? rawPayeeBank.toUpperCase() : null;

  const rawMaxAge = readEnvString("SEPAY_IPN_MAX_AGE_SECONDS");
  let maxAgeSeconds: number | null = null;
  if (rawMaxAge && /^\d+$/.test(rawMaxAge)) {
    const parsed = Number(rawMaxAge);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      maxAgeSeconds = parsed;
    }
  }

  const autoVerifiedApproved = readEnvString("SEPAY_AUTO_VERIFIED_APPROVED").toLowerCase() === "true";

  return {
    secretKeys,
    hmacSecrets,
    expectedMerchantId,
    expectedPayeeAccount,
    expectedPayeeBank,
    maxAgeSeconds,
    autoVerifiedApproved,
  };
}

export function getSePayCheckoutConfig(): {
  environment: SePayEnvironment;
  merchantId: string;
  merchantSecret: string;
  returnUrl: string | null;
  cancelUrl: string | null;
} {
  const environment = getSePayEnvironment();
  const merchantId = readEnvString("SEPAY_MERCHANT_ID");
  const merchantSecret = readEnvString("SEPAY_MERCHANT_SECRET");
  const returnUrl = readEnvString("SEPAY_RETURN_URL") || null;
  const cancelUrl = readEnvString("SEPAY_CANCEL_URL") || null;
  return { environment, merchantId, merchantSecret, returnUrl, cancelUrl };
}

export function getSePayUrls(environment: SePayEnvironment) {
  return environment === "production"
    ? {
        checkoutInitUrl: "https://pay.sepay.vn/v1/checkout/init",
        apiBaseUrl: "https://pgapi.sepay.vn",
      }
    : {
        checkoutInitUrl: "https://pay-sandbox.sepay.vn/v1/checkout/init",
        apiBaseUrl: "https://pgapi-sandbox.sepay.vn",
      };
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

function bytesToBase64String(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** SHA-256 hex digest helper for redacted payload fingerprints and fixed-length secret comparisons. */
export async function sha256HexString(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return bytesToHex(new Uint8Array(digest));
}

/** Constant-time string comparison for webhook/IPN secret headers. */
export function timingSafeEqualString(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0 && aBytes.length > 0;
}

/**
 * Fixed-length constant-time secret comparison via SHA-256 digests so secret length
 * does not affect loop iterations.
 */
export async function timingSafeEqualDigest(a: string, b: string): Promise<boolean> {
  if (!a || !b) return false;
  const enc = new TextEncoder();
  const [aHash, bHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const aBytes = new Uint8Array(aHash);
  const bBytes = new Uint8Array(bHash);
  let diff = 0;
  for (let i = 0; i < aBytes.length; i += 1) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

/** Verifies X-Secret-Key against primary + previous rotation secrets without short-circuiting. */
export async function verifySecretKeyWithRotation(
  provided: string,
  candidates: SePaySecretCandidate[],
): Promise<{ valid: boolean; matchedSlot: SePaySecretSlot | null }> {
  if (!provided || candidates.length === 0) {
    return { valid: false, matchedSlot: null };
  }
  let matchedSlot: SePaySecretSlot | null = null;
  for (const candidate of candidates) {
    const ok = await timingSafeEqualDigest(provided, candidate.value);
    if (ok && matchedSlot === null) {
      matchedSlot = candidate.slot;
    }
  }
  return { valid: matchedSlot !== null, matchedSlot };
}

async function computeRawBodyHmacBytes(rawBody: string, secret: string): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuffer = await crypto.subtle.sign("HMAC", key, enc.encode(rawBody));
  return new Uint8Array(sigBuffer);
}

/** Computes lowercase hex HMAC-SHA256 over the exact raw request body string. */
export async function computeRawBodyHmacHex(rawBody: string, secret: string): Promise<string> {
  return bytesToHex(await computeRawBodyHmacBytes(rawBody, secret));
}

/** Computes base64 HMAC-SHA256 over the exact raw request body string. */
export async function computeRawBodyHmacBase64(rawBody: string, secret: string): Promise<string> {
  return bytesToBase64String(await computeRawBodyHmacBytes(rawBody, secret));
}

/**
 * Verifies raw-body HMAC-SHA256 signature header (`sha256=<hex>`, `<hex>`, or `<base64>`)
 * against primary + previous rotation secrets without short-circuiting.
 */
export async function verifyRawBodyHmacWithRotation(
  rawBody: string,
  signatureHeader: string,
  candidates: SePaySecretCandidate[],
): Promise<{ valid: boolean; matchedSlot: SePaySecretSlot | null }> {
  const trimmed = signatureHeader.trim();
  if (!trimmed || candidates.length === 0) {
    return { valid: false, matchedSlot: null };
  }
  const normalized = trimmed.replace(/^sha256=/i, "").trim();
  if (!normalized) return { valid: false, matchedSlot: null };
  const isHex = /^[0-9a-f]{64}$/i.test(normalized);

  let matchedSlot: SePaySecretSlot | null = null;
  for (const candidate of candidates) {
    const bytes = await computeRawBodyHmacBytes(rawBody, candidate.value);
    const expected = isHex ? bytesToHex(bytes) : bytesToBase64String(bytes);
    const provided = isHex ? normalized.toLowerCase() : normalized;
    const ok = await timingSafeEqualDigest(provided, expected);
    if (ok && matchedSlot === null) {
      matchedSlot = candidate.slot;
    }
  }
  return { valid: matchedSlot !== null, matchedSlot };
}

/**
 * Parses a SePay VND amount (e.g. "50000.00", "50000", or 50000) into an exact positive integer.
 * Returns null if the value is missing, negative, non-finite, or has non-zero fractional cents.
 */
export function parseSePayVndAmount(raw: unknown): number | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw <= 0) return null;
    return raw;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+(?:\.0+)?$/.test(trimmed)) return null;
    const integerPart = trimmed.split(".")[0] ?? "";
    const parsed = Number(integerPart);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
    return parsed;
  }
  return null;
}

function asNonEmptyString(value: unknown, maxLen = 200): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) return null;
  return trimmed;
}

/**
 * Validates and normalizes an incoming SePay Payment Gateway IPN JSON object.
 * Strips PII/customer/user_agent/ip_address fields so they are never persisted or logged.
 */
export function parseSePayIpnPayload(raw: unknown): SePayIpnPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const notificationType = asNonEmptyString(obj.notification_type, 64);
  if (!notificationType) return null;

  const orderRaw = obj.order;
  if (!orderRaw || typeof orderRaw !== "object" || Array.isArray(orderRaw)) return null;
  const orderObj = orderRaw as Record<string, unknown>;

  let timestamp: number | null = null;
  if (obj.timestamp !== undefined && obj.timestamp !== null) {
    const tsNum = typeof obj.timestamp === "number" ? obj.timestamp : Number(obj.timestamp);
    if (!Number.isFinite(tsNum) || tsNum <= 0) return null;
    timestamp = Math.floor(tsNum);
  }

  const orderAmount = orderObj.order_amount !== undefined && orderObj.order_amount !== null
    ? parseSePayVndAmount(orderObj.order_amount)
    : null;
  if (orderObj.order_amount !== undefined && orderObj.order_amount !== null && orderAmount === null) {
    return null;
  }

  let transaction: SePayIpnTransaction | null = null;
  if (obj.transaction !== undefined && obj.transaction !== null) {
    if (typeof obj.transaction !== "object" || Array.isArray(obj.transaction)) return null;
    const txObj = obj.transaction as Record<string, unknown>;
    const txAmount = txObj.transaction_amount !== undefined && txObj.transaction_amount !== null
      ? parseSePayVndAmount(txObj.transaction_amount)
      : null;
    if (txObj.transaction_amount !== undefined && txObj.transaction_amount !== null && txAmount === null) {
      return null;
    }
    const txAccount = asNonEmptyString(txObj.account_number ?? txObj.sub_account ?? txObj.payee_account, 64);
    const txBank = asNonEmptyString(txObj.bank_code ?? txObj.gateway ?? txObj.payee_bank, 64)?.toUpperCase() ?? null;
    transaction = {
      id: asNonEmptyString(txObj.id, 128),
      payment_method: asNonEmptyString(txObj.payment_method, 64)?.toUpperCase() ?? null,
      transaction_status: asNonEmptyString(txObj.transaction_status, 64)?.toUpperCase() ?? null,
      transaction_amount: txAmount,
      account_number: txAccount,
      bank_code: txBank,
    };
  }

  const merchant = asNonEmptyString(obj.merchant ?? orderObj.merchant ?? obj.merchant_id, 128);
  const requestId = asNonEmptyString(obj.request_id ?? obj.event_id, 128);
  const topAccount = asNonEmptyString(obj.account_number ?? obj.sub_account ?? obj.payee_account, 64);
  const topBank = asNonEmptyString(obj.bank_code ?? obj.gateway ?? obj.payee_bank, 64)?.toUpperCase() ?? null;

  return {
    timestamp,
    notification_type: notificationType.toUpperCase(),
    merchant,
    request_id: requestId,
    payee_account: transaction?.account_number ?? topAccount ?? null,
    payee_bank: transaction?.bank_code ?? topBank ?? null,
    order: {
      id: asNonEmptyString(orderObj.id, 128),
      order_id: asNonEmptyString(orderObj.order_id, 128),
      order_status: asNonEmptyString(orderObj.order_status, 64)?.toUpperCase() ?? null,
      order_currency: asNonEmptyString(orderObj.order_currency, 16)?.toUpperCase() ?? null,
      order_amount: orderAmount,
      order_invoice_number: asNonEmptyString(orderObj.order_invoice_number, 128),
      order_description: asNonEmptyString(orderObj.order_description, 255),
    },
    transaction,
  };
}

const SEPAY_SIGNED_FIELDS = new Set([
  "merchant",
  "env",
  "operation",
  "payment_method",
  "order_amount",
  "currency",
  "order_invoice_number",
  "order_description",
  "customer_id",
  "agreement_id",
  "agreement_name",
  "agreement_type",
  "agreement_payment_frequency",
  "agreement_amount_per_payment",
  "success_url",
  "error_url",
  "cancel_url",
  "order_id",
]);

/** Computes SePay HMAC-SHA256 base64 signature matching official sepay-pg-node field order. */
export async function signSePayCheckoutFields(
  fields: Record<string, string>,
  merchantSecret: string,
): Promise<string> {
  const canonical = Object.keys(fields)
    .filter((key) => SEPAY_SIGNED_FIELDS.has(key) && fields[key] !== undefined)
    .map((key) => `${key}=${fields[key] ?? ""}`)
    .join(",");
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(merchantSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuffer = await crypto.subtle.sign("HMAC", key, enc.encode(canonical));
  return bytesToBase64String(new Uint8Array(sigBuffer));
}

export class SePayPaymentGateway {
  private readonly environment: SePayEnvironment;
  private readonly merchantId: string;
  private readonly merchantSecret: string;

  constructor(config: { environment: SePayEnvironment; merchantId: string; merchantSecret: string }) {
    this.environment = config.environment;
    this.merchantId = config.merchantId;
    this.merchantSecret = config.merchantSecret;
  }

  static fromEnv(): SePayPaymentGateway | null {
    const cfg = getSePayCheckoutConfig();
    if (!cfg.merchantId || !cfg.merchantSecret) return null;
    return new SePayPaymentGateway({
      environment: cfg.environment,
      merchantId: cfg.merchantId,
      merchantSecret: cfg.merchantSecret,
    });
  }

  async createCheckoutPayload(input: SePayCheckoutInput): Promise<SePayCheckoutPayload> {
    if (!Number.isInteger(input.amount) || input.amount <= 0) {
      throw new Error("Số tiền SePay phải là số nguyên VND dương.");
    }
    const urls = getSePayUrls(this.environment);
    const fields: Record<string, string> = {
      merchant: this.merchantId,
      operation: "PURCHASE",
      payment_method: input.paymentMethod ?? "BANK_TRANSFER",
      order_amount: String(input.amount),
      currency: "VND",
      order_invoice_number: input.orderCode,
      order_description: input.description,
      success_url: input.successUrl,
      error_url: input.errorUrl,
      cancel_url: input.cancelUrl,
    };
    const signature = await signSePayCheckoutFields(fields, this.merchantSecret);
    return {
      checkoutUrl: urls.checkoutInitUrl,
      fields: {
        ...fields,
        signature,
      },
    };
  }
}
