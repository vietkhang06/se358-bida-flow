import { computeRawBodyHmacBase64, computeRawBodyHmacHex } from "@/lib/sepay";

export type SignedSePayFixtureOptions = {
  endpointUrl?: string;
  secretKey?: string | null;
  hmacSecret?: string | null;
  hmacFormat?: "sha256-hex" | "hex" | "base64";
  requestId?: string | null;
  timestampHeader?: number | string | null;
  payload: Record<string, unknown>;
  rawBodyOverride?: string;
};

/**
 * Provider test fixture builder for BK-RC-03.
 * Produces deterministic, synthetic signed webhook Requests using Web Crypto HMAC-SHA256
 * over exact raw body bytes without ever embedding live production credentials.
 */
export async function buildSignedSePayWebhookRequest(
  options: SignedSePayFixtureOptions,
): Promise<{ request: Request; rawBody: string; signature: string | null }> {
  const rawBody = options.rawBodyOverride ?? JSON.stringify(options.payload);
  const headers = new Headers({ "content-type": "application/json" });
  if (options.secretKey !== undefined && options.secretKey !== null) {
    headers.set("x-secret-key", options.secretKey);
  }
  if (options.requestId) {
    headers.set("x-sepay-request-id", options.requestId);
  }
  if (options.timestampHeader !== undefined && options.timestampHeader !== null) {
    headers.set("x-sepay-timestamp", String(options.timestampHeader));
  }

  let signature: string | null = null;
  if (options.hmacSecret) {
    const format = options.hmacFormat ?? "sha256-hex";
    if (format === "base64") {
      signature = await computeRawBodyHmacBase64(rawBody, options.hmacSecret);
    } else {
      const hex = await computeRawBodyHmacHex(rawBody, options.hmacSecret);
      signature = format === "sha256-hex" ? `sha256=${hex}` : hex;
    }
    headers.set("x-sepay-signature", signature);
  }

  const request = new Request(options.endpointUrl ?? "https://staging.example.com/api/payments/sepay/ipn", {
    method: "POST",
    headers,
    body: rawBody,
  });
  return { request, rawBody, signature };
}

/** Builds a realistic SePay ORDER_PAID payload with merchant & payee fields for verification tests. */
export function createSePayOrderPaidPayload(input: {
  orderCode: string;
  amount: number;
  transactionId?: string;
  providerOrderId?: string;
  merchantId?: string;
  payeeAccount?: string;
  payeeBank?: string;
  currency?: string;
  orderStatus?: string;
  transactionStatus?: string;
  transactionAmount?: number | string;
  timestamp?: number;
  requestId?: string;
  notificationType?: string;
}): Record<string, unknown> {
  return {
    timestamp: input.timestamp ?? Math.floor(Date.now() / 1000),
    notification_type: input.notificationType ?? "ORDER_PAID",
    ...(input.merchantId ? { merchant: input.merchantId } : {}),
    ...(input.requestId ? { request_id: input.requestId } : {}),
    order: {
      id: `ord-${input.orderCode}`,
      order_id: input.providerOrderId ?? `NP-${input.orderCode}`,
      order_status: input.orderStatus ?? "CAPTURED",
      order_currency: input.currency ?? "VND",
      order_amount: `${input.amount}.00`,
      order_invoice_number: input.orderCode,
    },
    transaction: {
      id: input.transactionId ?? `tx-${input.orderCode}`,
      payment_method: "BANK_TRANSFER",
      transaction_status: input.transactionStatus ?? "APPROVED",
      transaction_amount: input.transactionAmount !== undefined ? String(input.transactionAmount) : String(input.amount),
      ...(input.payeeAccount ? { account_number: input.payeeAccount } : {}),
      ...(input.payeeBank ? { bank_code: input.payeeBank } : {}),
    },
  };
}

/** Redacts sensitive secrets, headers, and account details before storing provider QA evidence. */
export function redactProviderEvidence<T>(input: T, secretValues: string[] = []): T {
  const json = JSON.stringify(input);
  let redacted = json
    .replace(/"(x-secret-key|x-sepay-signature|x-signature|signature|secret|authorization|cookie)"\s*:\s*"[^"]*"/gi, '"$1":"[REDACTED]"')
    .replace(/"(account_number|payee_account|phone|email)"\s*:\s*"([^"]{0,4})[^"]*"/gi, '"$1":"[REDACTED]"');
  for (const secret of secretValues) {
    if (secret && secret.length >= 4) {
      redacted = redacted.replaceAll(secret, "[REDACTED]");
    }
  }
  return JSON.parse(redacted) as T;
}
