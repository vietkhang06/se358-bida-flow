import { env } from "cloudflare:workers";
import { assertSameOrigin, getRawDb, jsonNoStore, queryAll } from "@/lib/server";
import { paymentApiError } from "@/lib/payment-api";
import { requirePaymentAdmin } from "@/lib/payment-settings";
export async function POST(request: Request) {
  try {
    assertSameOrigin(request); await requirePaymentAdmin(request);
    if (!env.BUCKET) return jsonNoStore({error:"Kho R2 chưa được cấu hình."},{status:503});
    let removed=0;
    for (const row of await queryAll<{object_key:string}>("SELECT object_key FROM image_cleanup_queue q WHERE created_at<datetime('now','-1 hour') AND NOT EXISTS(SELECT 1 FROM image_assets a WHERE a.object_key=q.object_key) ORDER BY created_at LIMIT 50")) {
      try { await env.BUCKET.delete(row.object_key); await getRawDb().prepare("DELETE FROM image_cleanup_queue WHERE object_key=?").bind(row.object_key).run(); removed++; }
      catch { /* A later explicit cleanup retries this queue item. */ }
    }
    return jsonNoStore({ok:true,data:{removed}});
  } catch(error) {return paymentApiError(error);}
}
