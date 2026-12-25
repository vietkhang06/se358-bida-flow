declare namespace Cloudflare {
  interface Env {
    PAYMENT_SETTINGS_KEY?: string;
    PAYMENT_SETTINGS_KEY_VERSION?: string;
    DB?: D1Database;
    BUCKET?: R2Bucket;
    SETUP_CODE?: string;
    SEPAY_ENV?: string;
    SEPAY_MERCHANT_ID?: string;
    SEPAY_MERCHANT_SECRET?: string;
    SEPAY_IPN_SECRET?: string;
    SEPAY_IPN_SECRET_PREVIOUS?: string;
    SEPAY_IPN_HMAC_SECRET?: string;
    SEPAY_IPN_HMAC_SECRET_PREVIOUS?: string;
    SEPAY_IPN_MAX_AGE_SECONDS?: string;
    SEPAY_PAYEE_ACCOUNT?: string;
    SEPAY_PAYEE_BANK?: string;
    SEPAY_AUTO_VERIFIED_APPROVED?: string;
    SEPAY_RETURN_URL?: string;
    SEPAY_CANCEL_URL?: string;
    SEPAY_PUBLIC_BASE_URL?: string;
  }
}
