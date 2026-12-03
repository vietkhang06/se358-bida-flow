import { getRawDb, queryAll, queryOne } from "@/lib/server";

export type AuditRetentionPolicy = {
  retentionDays: number;
  batchSize?: number;
  maxBatches?: number;
  dryRun?: boolean;
  confirmDelete?: boolean;
  exemptActions?: string[];
  now?: Date;
};

export type AuditRetentionResult = {
  status: "completed" | "skipped_overlap";
  dryRun: boolean;
  cutoffIso: string;
  matchedCount: number;
  deletedCount: number;
  batchesProcessed: number;
  durationMs: number;
  exemptActions: string[];
  errors: string[];
};

const LOCK_KEY = "audit_retention_run_lock";
const LOCK_TTL_MS = 5 * 60 * 1000;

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
  const dryRun = policy.dryRun !== false;
  if (!dryRun && policy.confirmDelete !== true) {
    throw new Error("Thực thi xóa audit yêu cầu confirmDelete: true.");
  }
  const now = policy.now ?? new Date();
  if (!Number.isFinite(now.getTime())) {
    throw new Error("Thời điểm đánh giá retention không hợp lệ.");
  }
  const exemptActions = [...new Set((policy.exemptActions ?? []).map((a) => a.trim()).filter(Boolean))];
  return { retentionDays: policy.retentionDays, batchSize, maxBatches, dryRun, exemptActions, now };
}

async function acquireLock(runId: string, nowIso: string, staleBeforeIso: string): Promise<boolean> {
  const db = getRawDb();
  const payload = JSON.stringify({ runId, acquiredAt: nowIso });
  const existing = await queryOne<{ value: string }>("SELECT value FROM app_settings WHERE key = ?", LOCK_KEY);
  if (!existing) {
    const res = await db
      .prepare("INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)")
      .bind(LOCK_KEY, payload, nowIso)
      .run();
    return Boolean(res.meta.changes);
  }
  let acquiredAt = "";
  try {
    acquiredAt = String((JSON.parse(existing.value) as { acquiredAt?: unknown }).acquiredAt ?? "");
  } catch {
    acquiredAt = "";
  }
  if (acquiredAt && acquiredAt > staleBeforeIso) {
    return false;
  }
  const res = await db
    .prepare("UPDATE app_settings SET value = ?, updated_at = ? WHERE key = ? AND value = ?")
    .bind(payload, nowIso, LOCK_KEY, existing.value)
    .run();
  return Boolean(res.meta.changes);
}

async function releaseLock(runId: string) {
  const existing = await queryOne<{ value: string }>("SELECT value FROM app_settings WHERE key = ?", LOCK_KEY);
  if (!existing) return;
  try {
    const parsed = JSON.parse(existing.value) as { runId?: unknown };
    if (parsed.runId !== runId) return;
  } catch {
    return;
  }
  await getRawDb().prepare("DELETE FROM app_settings WHERE key = ? AND value = ?").bind(LOCK_KEY, existing.value).run();
}

export async function runAuditRetention(policy: AuditRetentionPolicy): Promise<AuditRetentionResult> {
  const startedAt = Date.now();
  const { retentionDays, batchSize, maxBatches, dryRun, exemptActions, now } = validatePolicy(policy);
  const cutoffIso = new Date(now.getTime() - retentionDays * 86_400_000).toISOString();
  const nowIso = now.toISOString();
  const staleBeforeIso = new Date(now.getTime() - LOCK_TTL_MS).toISOString();
  const runId = crypto.randomUUID();

  const locked = await acquireLock(runId, nowIso, staleBeforeIso);
  if (!locked) {
    return {
      status: "skipped_overlap",
      dryRun,
      cutoffIso,
      matchedCount: 0,
      deletedCount: 0,
      batchesProcessed: 0,
      durationMs: Date.now() - startedAt,
      exemptActions,
      errors: ["Một tiến trình retention khác đang chạy."],
    };
  }

  const errors: string[] = [];
  let deletedCount = 0;
  let batchesProcessed = 0;

  try {
    const db = getRawDb();
    const exemptClause = exemptActions.length
      ? ` AND action NOT IN (${exemptActions.map(() => "?").join(",")})`
      : "";
    const countRow = await queryOne<{ count: number }>(
      `SELECT COUNT(*) AS count FROM audit_logs WHERE julianday(created_at) < julianday(?)${exemptClause}`,
      cutoffIso,
      ...exemptActions,
    );
    const matchedCount = Number(countRow?.count ?? 0);

    if (!dryRun && matchedCount > 0) {
      let cursorCreatedAt = "";
      let cursorId = "";
      while (batchesProcessed < maxBatches) {
        const cursorClause = cursorCreatedAt
          ? " AND (created_at > ? OR (created_at = ? AND id > ?))"
          : "";
        const cursorArgs = cursorCreatedAt ? [cursorCreatedAt, cursorCreatedAt, cursorId] : [];
        const rows = await queryAll<{ id: string; created_at: string }>(
          `SELECT id, created_at FROM audit_logs
           WHERE julianday(created_at) < julianday(?)${exemptClause}${cursorClause}
           ORDER BY created_at ASC, id ASC
           LIMIT ?`,
          cutoffIso,
          ...exemptActions,
          ...cursorArgs,
          batchSize,
        );
        if (!rows.length) break;
        const last = rows[rows.length - 1];
        cursorCreatedAt = last.created_at;
        cursorId = last.id;

        const ids = rows.map((r) => r.id);
        const delRes = await db
          .prepare(`DELETE FROM audit_logs WHERE id IN (${ids.map(() => "?").join(",")})`)
          .bind(...ids)
          .run();
        deletedCount += Number(delRes.meta.changes ?? 0);
        batchesProcessed += 1;
        if (rows.length < batchSize) break;
      }
    }

    return {
      status: "completed",
      dryRun,
      cutoffIso,
      matchedCount,
      deletedCount,
      batchesProcessed,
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
