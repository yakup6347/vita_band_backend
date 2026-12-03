import { closeCancelledDeliveries } from '../services/notification.queue.js';
import pool from '../config/db.js';
import { env } from '../config/env.js';
import { withTransaction } from '../utils/db.js';
import { enqueueEmergencyNotifications } from '../services/event.service.js';

const sortBigIntIds = (ids) =>
  [...new Set(ids.map(String))].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));

// Süresi dolmuş pending olayları escalated yapar ve acil durum bildirimlerini kuyruğa ekler.
// Kilit sırası uygulama geneliyle aynıdır (users → events → notifications); böylece ölçüm/olay
// yazma işlemleriyle ters kilit sırası (deadlock) oluşmaz.
export const processExpiredPendingEvents = async () => {
  let escalatedCount = 0;

  try {
    const [candidates] = await pool.execute(
      `SELECT id, user_id, profile_id, is_test FROM events
       WHERE status = 'pending' AND severity = 'critical' AND deadline_at <= UTC_TIMESTAMP(3)
       ORDER BY deadline_at ASC, id ASC
       LIMIT 20`
    );

    for (const cand of candidates) {
      const [allowedViewers] = cand.profile_id!==null && Number(cand.is_test)!==1
        ? await pool.execute("SELECT DISTINCT viewer_id FROM access_permissions WHERE owner_id=? AND profile_id=? AND status='accepted' AND revoked_at IS NULL",[cand.user_id,cand.profile_id])
        : [[]];
      const userIdsToLock = sortBigIntIds([cand.user_id,...allowedViewers.map(v=>v.viewer_id)]);

      const didEscalate = await withTransaction(async (conn) => {
        for (const uid of userIdsToLock) {
          const mode = uid === String(cand.user_id) ? 'FOR UPDATE' : 'FOR SHARE';
          await conn.execute(`SELECT id FROM users WHERE id = ? ${mode}`, [uid]);
        }

        const [rows] = await conn.execute(
          `SELECT * FROM events
           WHERE id = ? AND status = 'pending' AND severity = 'critical' AND deadline_at <= UTC_TIMESTAMP(3)
           FOR UPDATE SKIP LOCKED`,
          [cand.id]
        );
        if (rows.length === 0) return false;

        const evt = rows[0];
        await conn.execute("UPDATE events SET status = 'escalated' WHERE id = ? AND status = 'pending'", [evt.id]);
        await conn.execute(
          `UPDATE notifications SET status = 'cancelled'
           WHERE event_id = ? AND delivery_stage = 'countdown' AND status = 'queued'`,
          [evt.id]
        );
        await closeCancelledDeliveries(conn,{eventId:evt.id},'EVENT_ESCALATED');
        await enqueueEmergencyNotifications(conn, evt);
        return true;
      });

      if (didEscalate) escalatedCount += 1;
    }

    return escalatedCount;
  } catch (err) {
    console.error('❌ [EventWorker] Hata:', err.message);
    return 0;
  }
};

let workerTimer = null;

export const startEventWorker = () => {
  if (!env.ENABLE_EVENT_WORKER || workerTimer) return;
  workerTimer = setInterval(() => {
    processExpiredPendingEvents().catch(() => {});
  }, env.EVENT_WORKER_INTERVAL_MS);
  workerTimer.unref();
  console.log(`⏱️  Acil durum geri sayım işçisi aktif (${env.EVENT_WORKER_INTERVAL_MS}ms).`);
};

export const stopEventWorker = () => {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
};
