declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    BUCKET?: R2Bucket;
    SETUP_CODE?: string;
    SEPAY_ENV?: string;
    SEPAY_MERCHANT_ID?: string;
    SEPAY_MERCHANT_SECRET?: string;
    SEPAY_IPN_SECRET?: string;
    SEPAY_RETURN_URL?: string;
    SEPAY_CANCEL_URL?: string;
  }
}
