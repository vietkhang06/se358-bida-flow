import { AppError, assertSameOrigin, auditStatement, getRawDb, jsonNoStore, nowIso, requireUser, responseError } from "@/lib/server";

const GRACE_MINUTES = 10;

type OverdueReservation = { id: string; code: string; table_name: string };

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser(request);
    if (user.roleCode !== "ADMIN" && !user.permissions.some((permission) => ["RESERVATIONS_MANAGE", "SESSIONS_MANAGE"].includes(permission))) {
      throw new AppError("Bạn không có quyền cập nhật lịch đặt bàn.", 403, "FORBIDDEN");
    }

    const db = getRawDb();
    const at = nowIso();
    const overdue = await db.prepare(`SELECT r.id, r.code, bt.name AS table_name
      FROM reservations r JOIN billiard_tables bt ON bt.id=r.table_id
      WHERE r.status IN ('PENDING','CONFIRMED')
        AND julianday(r.starts_at)<=julianday(?,'-${GRACE_MINUTES} minutes')
        AND NOT EXISTS (SELECT 1 FROM play_sessions ps WHERE ps.reservation_id=r.id)
      ORDER BY r.starts_at LIMIT 100`).bind(at).all<OverdueReservation>();

    const expired: OverdueReservation[] = [];
    for (const reservation of overdue.results ?? []) {
      const results = await db.batch([
        db.prepare(`UPDATE reservations SET status='NO_SHOW', updated_at=?
          WHERE id=? AND status IN ('PENDING','CONFIRMED')
            AND julianday(starts_at)<=julianday(?,'-${GRACE_MINUTES} minutes')
            AND NOT EXISTS (SELECT 1 FROM play_sessions ps WHERE ps.reservation_id=reservations.id)`)
          .bind(at, reservation.id, at),
        auditStatement(request, user.id, "RESERVATION_AUTO_NO_SHOW", "RESERVATION", reservation.id,
          "Tự chuyển lịch đặt sang không đến sau 10 phút quá giờ hẹn", { code: reservation.code, table: reservation.table_name },
          { sql: "EXISTS (SELECT 1 FROM reservations WHERE id=? AND status='NO_SHOW' AND updated_at=?)", bindings: [reservation.id, at] }),
      ]);
      if (Number(results[0]?.meta?.changes ?? 0) > 0) expired.push(reservation);
    }

    return jsonNoStore({ ok: true, data: { expired, graceMinutes: GRACE_MINUTES } });
  } catch (error) {
    return responseError(error);
  }
}
