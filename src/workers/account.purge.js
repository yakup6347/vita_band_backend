import pool from '../config/db.js';
import { env } from '../config/env.js';
import { purgeUserData } from '../services/account.service.js';

/**
 * Silinmiş hesapların saklama süresi (ACCOUNT_DATA_RETENTION_DAYS) dolan verilerini kalıcı siler (endpoint.md §3.15).
 * Her çalışmada en fazla `limit` hesap işlenir; yarıda kalan temizlik bir sonraki çalışmada kaldığı yerden devam eder.
 */
export const purgeDeletedAccounts = async ({ retentionDays = env.ACCOUNT_DATA_RETENTION_DAYS, limit = 5, batchSize } = {}) => {
  const [users] = await pool.query(
    `SELECT id FROM users
     WHERE deleted_at IS NOT NULL AND data_purged_at IS NULL AND deleted_at <= UTC_TIMESTAMP(3) - INTERVAL ? DAY
     ORDER BY deleted_at, id LIMIT ?`,
    [retentionDays, limit]
  );
  const results = [];
  for (const u of users) {
    try {
      results.push({ user_id: String(u.id), removed: await purgeUserData(u.id, { batchSize }) });
    } catch (err) {
      console.error(`❌ [AccountPurge] Kullanıcı ${u.id} temizlenemedi:`, err.message);
    }
  }
  return results;
};

let timer = null;

export const startAccountPurge = () => {
  if (!env.ENABLE_ACCOUNT_PURGE || timer) return;
  timer = setInterval(() => {
    purgeDeletedAccounts().catch((err) => console.error('❌ [AccountPurge] Hata:', err.message));
  }, env.ACCOUNT_PURGE_INTERVAL_MS);
  timer.unref();
};

export const stopAccountPurge = () => {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
};
