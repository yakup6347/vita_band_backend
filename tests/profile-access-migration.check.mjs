// Yalnızca kendisinin oluşturduğu geçici DB'de 007 → 008 veri dönüşümünü doğrular.
// Yönetici bağlantısı DB_HOST/DB_PORT/DB_USER/DB_PASSWORD ortam değişkenlerinden alınır.
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';

const conn = await mysql.createConnection({
  host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3308),
  user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '',
  multipleStatements: true,
});
const db = `ulgen_profile_migration_test_${Date.now()}`;
let created = false;
try {
  await conn.query(`CREATE DATABASE \`${db}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`); created = true;
  await conn.query(`USE \`${db}\``);
  for (const f of ['database/schema.sql', ...(await fs.readdir('database/migrations')).filter(f => /^00[3-7]_.*\.sql$/.test(f)).sort().map(f => `database/migrations/${f}`)]) {
    await conn.query(await fs.readFile(f, 'utf8'));
  }
  await conn.query(`INSERT INTO users (id,full_name,email,password_hash) VALUES
    (1001,'Owner','migration-owner@example.test','test'), (1002,'Viewer','migration-viewer@example.test','test'),
    (1003,'Dormant','migration-dormant@example.test','test'), (1004,'Pending','migration-pending@example.test','test'),
    (1005,'Revoked','migration-revoked@example.test','test');
    INSERT INTO profiles (id,user_id,first_name,last_name,deleted_at) VALUES
    (1001,1001,'A','A',NULL), (1002,1001,'B','B',NULL), (1003,1001,'Deleted','D',UTC_TIMESTAMP(3));
    INSERT INTO access_permissions (id,owner_id,viewer_id,status,accepted_at,revoked_at) VALUES
    (1001,1001,1002,'accepted','2026-12-01 10:00:00.000',NULL),
    (1002,1003,1002,'accepted','2026-12-01 10:00:00.000',NULL),
    (1003,1001,1004,'pending',NULL,NULL),
    (1004,1001,1005,'revoked','2026-12-01 10:00:00.000','2026-12-02 10:00:00.000');
    INSERT INTO devices (id,user_id,device_code,name) VALUES (1001,1001,'MIGRATION-D','D');
    INSERT INTO measurements (id,device_id,profile_id,sample_id,measured_at) VALUES (1001,1001,1001,'MIGRATION-M',UTC_TIMESTAMP(3));
    INSERT INTO events (id,user_id,device_id,measurement_id,event_key,event_type,detected_at,deadline_at,countdown_seconds)
    VALUES (1001,1001,1001,1001,'MIGRATION-E1','fall',UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)+INTERVAL 1 MINUTE,30),
           (1002,1001,1001,NULL,'MIGRATION-E2','fall',UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)+INTERVAL 1 MINUTE,30);`);
  const [before] = await conn.query('SELECT * FROM access_permissions ORDER BY id');
  await conn.query(await fs.readFile('database/migrations/008_profile_access.sql', 'utf8'));
  const [after] = await conn.query('SELECT * FROM access_permissions ORDER BY id');
  assert.equal(after.length, 7);
  for (const original of before) {
    const current = after.find(r => r.id === original.id);
    for (const field of ['status','created_at','updated_at','accepted_at','revoked_at','owner_id','viewer_id']) assert.deepEqual(current[field], original[field], field);
    assert.equal(current.profile_id, original.owner_id === 1003 ? null : 1001);
  }
  for (const viewer of [1002,1004,1005]) assert.deepEqual(after.filter(r => r.owner_id === 1001 && r.viewer_id === viewer).map(r => r.profile_id).sort(), [1001,1002]);
  const [events] = await conn.query('SELECT profile_id FROM events ORDER BY id');
  assert.deepEqual(events.map(e => e.profile_id), [1001,null]);
  await conn.query("INSERT INTO profiles (id,user_id,first_name,last_name) VALUES (1004,1001,'New','N')");
  const [[{n}]] = await conn.query('SELECT COUNT(*) n FROM access_permissions WHERE profile_id = 1004'); assert.equal(n,0);
  await assert.rejects(conn.query('UPDATE access_permissions SET profile_id = 1004 WHERE id = 1002'), e => e.code === 'ER_NO_REFERENCED_ROW_2');
  console.log('008 geçişi: izin kimlikleri/durumları/zamanları, profil çoğaltma, silinmiş/yeni profil izolasyonu, dormant izin ve olay backfill kontrolleri geçti.');
} finally {
  if (created) await conn.query(`DROP DATABASE \`${db}\``);
  await conn.end();
}
