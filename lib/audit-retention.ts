import { getRawDb, queryAll, queryOne } from "@/lib/server";

export type AuditRetentionPolicy = {
  retentionDays: number;
  batchSize?: number;
  maxBatches?: number;
  dryRun?: boolean;
  confirmDelete?: boolean;
  exemptActions?: string[];
  now?: Date;
  nowProvider?: () => Date;
  leaseTtlMs?: number;
};

export type AuditRetentionResult = {
  status: "completed" | "partial" | "skipped_overlap" | "lock_lost";
  hasMore: boolean;
  dryRun: boolean;
  cutoffIso: string;
  matchedCount: number;
  deletedCount: number;
  batchesProcessed: number;
  maxBindCount: number;
  durationMs: number;
  exemptActions: string[];
  errors: string[];
};

const LOCK_KEY = "audit_retention_run_lock";
const DEFAULT_LOCK_TTL_MS = 5 * 60 * 1000;

function validatePolicy(policy: AuditRetentionPolicy) {
  if (!Number.isSafeInteger(policy.retentionDays) || policy.retentionDays < 1) {
    throw new Error("Chính sách lưu giữ audit không hợp lệ: retentionDays phải là số nguyên dương.");
  }
  const batchSize = policy.batchSize ?? 200;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
    throw new Error("batchSize phải là số nguyên từ 1 đến 1000.");
  }
  const maxBatches = policy.maxBatches ?? 50;
  if (!Number.isSafeInteger(maxBatches) || maxBatches < 1 || maxBatches > 1000) {
    throw new Error("maxBatches phải là số nguyên từ 1 đến 1000.");
  }
  const leaseTtlMs = policy.leaseTtlMs ?? DEFAULT_LOCK_TTL_MS;
  if (!Number.isSafeInteger(leaseTtlMs) || leaseTtlMs < 1) {
    throw new Error("leaseTtlMs phải là số nguyên dương.");
  }
  const dryRun = policy.dryRun !== false;
  if (!dryRun && policy.confirmDelete !== true) {
    throw new Error("Thực thi xóa audit yêu cầu confirmDelete: true.");
  }
  const getNow = policy.nowProvider ?? (() => policy.now ?? new Date());
  const initialNow = getNow();
  if (!Number.isFinite(initialNow.getTime())) {
    throw new Error("Thời điểm đánh giá retention không hợp lệ.");
  }
  const exemptActions = [...new Set((policy.exemptActions ?? []).map((a) => a.trim()).filter(Boolean))];
  return { retentionDays: policy.retentionDays, batchSize, maxBatches, leaseTtlMs, dryRun, exemptActions, getNow, initialNow };
}

function buildLockPayload(runId: string, nowIso: string, expiresAtIso: string): string {
  return JSON.stringify({ runId, acquiredAt: nowIso, expiresAt: expiresAtIso });
}

async function acquireLock(runId: string, nowIso: string, expiresAtIso: string, staleBeforeIso: string): Promise<boolean> {
  const db = getRawDb();
  const payload = buildLockPayload(runId, nowIso, expiresAtIso);

  const inserted = await db
    .prepare("INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)")
    .bind(LOCK_KEY, payload, nowIso)
    .run();
  if (inserted.meta.changes) {
    return true;
  }

  // Atomic takeover only when the existing lease has expired (or legacy acquiredAt is stale).
  const takenOver = await db
    .prepare(
      `UPDATE app_settings
       SET value = ?, updated_at = ?
       WHERE key = ?
         AND (
           (json_extract(value, '$.expiresAt') IS NOT NULL AND json_extract(value, '$.expiresAt') <= ?)
           OR (json_extract(value, '$.expiresAt') IS NULL AND (json_extract(value, '$.acquiredAt') IS NULL OR json_extract(value, '$.acquiredAt') <= ?))
         )`,
    )
    .bind(payload, nowIso, LOCK_KEY, nowIso, staleBeforeIso)
    .run();
  return Boolean(takenOver.meta.changes);
}

async function renewLock(runId: string, nowIso: string, nextExpiresAtIso: string): Promise<boolean> {
  const db = getRawDb();
  const payload = buildLockPayload(runId, nowIso, nextExpiresAtIso);
  const res = await db
    .prepare(
      `UPDATE app_settings
       SET value = ?, updated_at = ?
       WHERE key = ?
         AND json_extract(value, '$.runId') = ?
         AND json_extract(value, '$.expiresAt') > ?`,
    )
    .bind(payload, nowIso, LOCK_KEY, runId, nowIso)
    .run();
  return Boolean(res.meta.changes);
}

async function isLockOwned(runId: string, nowIso: string): Promise<boolean> {
  const row = await queryOne<{ ok: number }>(
    `SELECT 1 AS ok FROM app_settings
     WHERE key = ?
       AND json_extract(value, '$.runId') = ?
       AND json_extract(value, '$.expiresAt') > ?`,
    LOCK_KEY,
    runId,
    nowIso,
  );
  return Boolean(row?.ok);
}

async function releaseLock(runId: string) {
  await getRawDb()
    .prepare("DELETE FROM app_settings WHERE key = ? AND json_extract(value, '$.runId') = ?")
    .bind(LOCK_KEY, runId)
    .run();
}

export async function runAuditRetention(policy: AuditRetentionPolicy): Promise<AuditRetentionResult> {
  const startedAt = Date.now();
  const { retentionDays, batchSize, maxBatches, leaseTtlMs, dryRun, exemptActions, getNow, initialNow } = validatePolicy(policy);
  const cutoffIso = new Date(initialNow.getTime() - retentionDays * 86_400_000).toISOString();
  const initialNowIso = initialNow.toISOString();
  const initialExpiresAtIso = new Date(initialNow.getTime() + leaseTtlMs).toISOString();
  const staleBeforeIso = new Date(initialNow.getTime() - leaseTtlMs).toISOString();
  const runId = crypto.randomUUID();
  let maxBindCount = 5;

  const trackBinds = (count: number) => {
    if (count > maxBindCount) maxBindCount = count;
  };

  const locked = await acquireLock(runId, initialNowIso, initialExpiresAtIso, staleBeforeIso);
  if (!locked) {
    return {
      status: "skipped_overlap",
      hasMore: false,
      dryRun,
      cutoffIso,
      matchedCount: 0,
      deletedCount: 0,
      batchesProcessed: 0,
      maxBindCount,
      durationMs: Date.now() - startedAt,
      exemptActions,
      errors: ["Một tiến trình retention khác đang chạy."],
    };
  }

  const errors: string[] = [];
  let deletedCount = 0;
  let batchesProcessed = 0;
  let lockLost = false;
  let hasMore = false;

  try {
    const db = getRawDb();
    const exemptJson = JSON.stringify(exemptActions);
    const hasExempt = exemptActions.length > 0 ? 1 : 0;

    trackBinds(3);
    const countRow = await queryOne<{ count: number }>(
      `SELECT COUNT(*) AS count FROM audit_logs
       WHERE julianday(created_at) < julianday(?)
         AND (? = 0 OR action NOT IN (SELECT value FROM json_each(?)))`,
      cutoffIso,
      hasExempt,
      exemptJson,
    );
    const matchedCount = Number(countRow?.count ?? 0);

    if (dryRun) {
      hasMore = matchedCount > 0;
    } else if (matchedCount > 0) {
      let cursorCreatedAt = "";
      let cursorId = "";
      while (batchesProcessed < maxBatches) {
        trackBinds(8);
        const rows = await queryAll<{ id: string; created_at: string }>(
          `SELECT id, created_at FROM audit_logs
           WHERE julianday(created_at) < julianday(?)
             AND (? = 0 OR action NOT IN (SELECT value FROM json_each(?)))
             AND (? = '' OR created_at > ? OR (created_at = ? AND id > ?))
           ORDER BY created_at ASC, id ASC
           LIMIT ?`,
          cutoffIso,
          hasExempt,
          exemptJson,
          cursorCreatedAt,
          cursorCreatedAt,
          cursorCreatedAt,
          cursorId,
          batchSize,
        );
        if (!rows.length) break;

        const batchNow = getNow();
        const batchNowIso = batchNow.toISOString();
        const nextExpiresAtIso = new Date(batchNow.getTime() + leaseTtlMs).toISOString();
        trackBinds(5);
        const renewed = await renewLock(runId, batchNowIso, nextExpiresAtIso);
        if (!renewed) {
          lockLost = true;
          errors.push("Lease retention đã hết hạn hoặc bị tiến trình khác tiếp quản trước khi xóa batch.");
          break;
        }

        const last = rows[rows.length - 1];
        cursorCreatedAt = last.created_at;
        cursorId = last.id;

        const idsJson = JSON.stringify(rows.map((r) => r.id));
        const writeNowIso = getNow().toISOString();
        trackBinds(4);
        const delRes = await db
          .prepare(
            `DELETE FROM audit_logs
             WHERE id IN (SELECT value FROM json_each(?))
               AND EXISTS (
                 SELECT 1 FROM app_settings
                 WHERE key = ?
                   AND json_extract(value, '$.runId') = ?
                   AND json_extract(value, '$.expiresAt') > ?
               )`,
          )
          .bind(idsJson, LOCK_KEY, runId, writeNowIso)
          .run();

        const changes = Number(delRes.meta.changes ?? 0);
        if (changes === 0) {
          const stillOwned = await isLockOwned(runId, writeNowIso);
          if (!stillOwned) {
            lockLost = true;
            errors.push("Lease retention đã hết hạn tại thời điểm ghi DELETE.");
            break;
          }
        }

        deletedCount += changes;
        batchesProcessed += 1;
        if (rows.length < batchSize) break;
      }

      if (lockLost) {
        hasMore = true;
      } else {
        trackBinds(3);
        const remaining = await queryOne<{ has_more: number }>(
          `SELECT 1 AS has_more FROM audit_logs
           WHERE julianday(created_at) < julianday(?)
             AND (? = 0 OR action NOT IN (SELECT value FROM json_each(?)))
           LIMIT 1`,
          cutoffIso,
          hasExempt,
          exemptJson,
        );
        hasMore = Boolean(remaining?.has_more);
      }
    }

    const status: AuditRetentionResult["status"] = lockLost
      ? "lock_lost"
      : !dryRun && hasMore
        ? "partial"
        : "completed";

    return {
      status,
      hasMore,
      dryRun,
      cutoffIso,
      matchedCount,
      deletedCount,
      batchesProcessed,
      maxBindCount,
      durationMs: Date.now() - startedAt,
      exemptActions,
      errors,
    };
  } catch (error) {
    errors.push(error instanceof Error ? error.message : "Lỗi không xác định khi chạy retention.");
    throw error;
  } finally {
    await releaseLock(runId).catch(() => undefined);
  }
}
