import pool from '../config/db.js';

// Deadlock'ta InnoDB transaction'ı bütünüyle geri alır; aynı işlev güvenle baştan çalıştırılabilir.
// Yeni kullanıcıların boş aralıklarında (ör. ilk eşik/token/profil satırı) gap lock çakışmaları
// eşzamanlı kayıtlarda 409 döndürüyordu (QA R7c, R12, R14).
// Not: fn transaction dışına yan etki (dosya, e-posta, dış dizi) yazmamalıdır; yan etkiler commit sonrasına konur.
const DEADLOCK_RETRIES = 5;
const isDeadlock = (err) => err?.code === 'ER_LOCK_DEADLOCK' || err?.errno === 1213;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Ortak transaction yardımcısı. Rollback da hata verirse (ör. bağlantı koptu) ASIL hata korunur.
export const withTransaction = async (fn) => {
  for (let attempt = 1; ; attempt += 1) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const result = await fn(conn);
      await conn.commit();
      return result;
    } catch (err) {
      try {
        await conn.rollback();
      } catch (rollbackErr) {
        console.error('❌ Rollback başarısız:', rollbackErr.message);
      }
      if (isDeadlock(err) && attempt < DEADLOCK_RETRIES) {
        await sleep(5 + Math.floor(Math.random() * 20 * attempt));
        continue;
      }
      throw err;
    } finally {
      conn.release();
    }
  }
};
