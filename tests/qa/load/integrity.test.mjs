// Veri bütünlüğü denetimi: audit.sql içindeki her blok 0 satır döndürmeli; ayrıca CHECK sayısı ve FK'ler doğrulanır.
// Önce yük/yarış testleri çalıştırılmış olmalıdır:  QA_DB=qa_load_test node tests/qa/load/integrity.test.mjs
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { q, qOne, assert, runSuite } from './lib.mjs';

const sql = fs.readFileSync(fileURLToPath(new URL('./audit.sql', import.meta.url)), 'utf8');
const blocks = sql.split(/^-- CHECK: /m).slice(1).map((b) => {
  const nl = b.indexOf('\n');
  return { name: b.slice(0, nl).trim(), sql: b.slice(nl + 1).split('\n').filter((l) => !l.startsWith('--')).join('\n').trim().replace(/;$/, '') };
});

const cases = blocks.map((b) => [`${b.name}`, async () => {
  const rows = await q(b.sql);
  assert.equal(rows.length, 0, `${rows.length} ihlal, örnek: ${JSON.stringify(rows.slice(0, 3))}`);
}]);

cases.push(['I2 CHECK kısıtları: ≥ 100 adet ve hepsi ENFORCED', async () => {
  const [{ n, e }] = await q("SELECT COUNT(*) n, SUM(ENFORCED='YES') e FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND CONSTRAINT_TYPE='CHECK'");
  console.log(`      (bilgi) ${n} CHECK, ${e} ENFORCED`);
  assert.ok(Number(n) >= 100, `CHECK sayısı ${n}`);
  assert.equal(Number(e), Number(n));
}]);
cases.push(['I3 veritabanı ölçeği (bilgi): satır sayıları', async () => {
  const t = await q("SELECT TABLE_NAME t, TABLE_ROWS r FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_ROWS > 0 ORDER BY TABLE_ROWS DESC");
  console.log('      ' + t.map((x) => `${x.t}=${x.r}`).join(' '));
  const sm = await qOne('SELECT MAX(version) v FROM schema_migrations');
  assert.equal(sm.v, '014_precision_and_sample_collation');
}]);

cases.push(['I4 negatif kontrol: denetim sorguları bilerek bozulan veriyi yakalar (transaction, geri alınır)', async () => {
  const { pool } = await import('./lib.mjs');
  const conn = await pool.getConnection();
  const run = (name) => blocks.find((b) => b.name.startsWith(name)).sql;
  try {
    await conn.beginTransaction();
    const [[d]] = await conn.query('SELECT d.id FROM devices d JOIN device_assignments a ON a.device_id=d.id AND a.unassigned_at IS NULL JOIN measurements m ON m.device_id=d.id LIMIT 1');
    if (!d) return;
    await conn.query('UPDATE devices SET last_data_received_at = NULL, last_seen_at = NULL WHERE id=?', [d.id]);
    assert.ok((await conn.query(run('D1')))[0].length >= 1, 'D1 bozuk last_data_received_at yakalamadı');
    assert.ok((await conn.query(run('D2')))[0].length >= 1, 'D2 bozuk last_seen_at yakalamadı');
    await conn.query('SET FOREIGN_KEY_CHECKS=0');
    await conn.query('UPDATE devices SET profile_id = NULL, paired_at = NULL WHERE id=?', [d.id]);
    assert.ok((await conn.query(run('A2')))[0].length >= 1, 'A2 atama/profil tutarsızlığını yakalamadı');
  } finally {
    await conn.rollback();
    conn.release();
  }
}]);

await runSuite('integrity', cases);
