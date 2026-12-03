import pool from '../config/db.js';

// Ortak transaction yardımcısı. Rollback da hata verirse (ör. bağlantı koptu) ASIL hata korunur.
export const withTransaction = async (fn) => {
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
    throw err;
  } finally {
    conn.release();
  }
};
