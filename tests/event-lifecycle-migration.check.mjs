// 009 → 010 veri dönüşümünü yalnız kendisinin oluşturduğu geçici DB'de doğrular.
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
const conn = await mysql.createConnection({host:process.env.DB_HOST || '127.0.0.1',port:Number(process.env.DB_PORT || 3308),user:process.env.DB_USER || 'root',password:process.env.DB_PASSWORD || '',multipleStatements:true});
const db = `ulgen_event_migration_test_${Date.now()}`;
let created=false;
try {
  await conn.query(`CREATE DATABASE \`${db}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);created=true;
  await conn.query(`USE \`${db}\``);
  for (const f of ['database/schema.sql',...(await fs.readdir('database/migrations')).filter(f=>/^00[3-9]_.*\.sql$/.test(f)).sort().map(f=>`database/migrations/${f}`)]) await conn.query(await fs.readFile(f,'utf8'));
  await conn.query(`INSERT INTO users (id,full_name,email,password_hash) VALUES (1001,'A','event-mig-a@example.test','test'),(1002,'B','event-mig-b@example.test','test');
    INSERT INTO profiles (id,user_id,first_name,last_name) VALUES (1001,1001,'A','E'),(1002,1001,'B','E');
    INSERT INTO devices (id,user_id,device_code,name) VALUES (1001,1001,'EVENT-MIG-A','A'),(1002,1001,'EVENT-MIG-B','B'),(1003,1002,'EVENT-MIG-C','C');
    INSERT INTO measurements (id,device_id,profile_id,sample_id,measured_at) VALUES (1001,1001,1001,'EVENT-MIG-M','2026-12-01 10:00:00');
    INSERT INTO events (id,user_id,device_id,profile_id,measurement_id,event_key,event_type,status,detected_at,countdown_seconds,deadline_at,resolved_at,created_at,updated_at)
    VALUES
    (1001,1001,1001,1001,1001,'EVENT-OLD-1','high_heart_rate','pending','2026-12-01 10:00:00',30,'2026-12-01 10:00:30',NULL,'2026-12-01 10:00:00','2026-12-01 10:00:01'),
    (1002,1001,1001,1001,NULL,'EVENT-OLD-2','high_heart_rate','cancelled','2026-12-02 11:00:00',30,'2026-12-02 11:00:30','2026-12-02 11:00:10','2026-12-02 11:00:00','2026-12-02 11:00:10'),
    (1003,1001,1001,1001,NULL,'śrv-LEGACY-fall','fall','pending','2026-12-02 12:00:00',30,'2026-12-02 12:00:30',NULL,'2026-12-02 12:00:00','2026-12-02 12:00:00'),
    (1004,1001,1002,NULL,NULL,'EVENT-OLD-4','manual_sos','escalated','2026-12-02 13:00:00',0,'2026-12-02 13:00:00',NULL,'2026-12-02 13:00:00','2026-12-02 13:00:00'),
    (1005,1002,1003,NULL,NULL,'EVENT-OLD-5','high_heart_rate','resolved','2026-12-02 14:00:00',30,'2026-12-02 14:00:30','2026-12-02 15:00:00','2026-12-02 14:00:00','2026-12-02 15:00:00');`);
  await conn.query("INSERT INTO events (id,user_id,device_id,profile_id,event_key,event_type,status,detected_at,countdown_seconds,deadline_at) VALUES (1006,1001,1001,1001,'EVENT-FUTURE','low_spo2','pending',UTC_TIMESTAMP(3)+INTERVAL 2 MINUTE,30,UTC_TIMESTAMP(3)+INTERVAL 30 SECOND)");
  const [before] = await conn.query('SELECT * FROM events ORDER BY id');
  await conn.query(await fs.readFile('database/migrations/010_event_lifecycle.sql','utf8'));
  const [after] = await conn.query('SELECT * FROM events ORDER BY id');assert.equal(after.length,before.length);
  for (const original of before) {
    const current=after.find(r=>r.id===original.id);
    for (const [k,v] of Object.entries(original)) assert.deepEqual(current[k],v,k);
    assert.equal(current.severity,'critical');assert.equal(current.description,null);
    assert.deepEqual(current.last_detected_at,original.detected_at);assert.equal(current.condition_cleared_at,null);
  }
  const [aliases] = await conn.query('SELECT * FROM event_ingestions ORDER BY event_id');assert.equal(aliases.length,6);
  assert.ok(aliases.every(a=>a.source==='legacy' && a.payload_hash===null));
  const [states] = await conn.query('SELECT * FROM event_conditions ORDER BY id');assert.equal(states.length,5);
  const hr=states.find(s=>s.scope_key==='p:1001' && s.event_type==='high_heart_rate');assert.equal(hr.event_id,1002,'kapatılmış son olayın koşulu bitti sayılmaz');
  assert.ok(states.some(s=>s.scope_key==='d:1002' && s.event_id===1004));
  const [cols] = await conn.query("SELECT TABLE_NAME,COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('events','event_ingestions') AND COLUMN_NAME='event_key'",[db]);
  assert.equal(cols.length,2);assert.ok(cols.every(c=>c.COLLATION_NAME==='utf8mb4_0900_bin'));
  const [[{n}]]=await conn.query("SELECT COUNT(*) n FROM event_ingestions WHERE event_key='srv-LEGACY-fall'");assert.equal(n,0,'accent anahtarı ASCII sunucu anahtarına eşit değildir');
  const [newRow]=await conn.query(`INSERT INTO events (user_id,device_id,profile_id,event_key,event_type,severity,status,detected_at,countdown_seconds,deadline_at)
    VALUES (1001,1001,1001,'srv-LEGACY-fall','fall','critical','pending',UTC_TIMESTAMP(3),30,UTC_TIMESTAMP(3)+INTERVAL 30 SECOND)`);
  await conn.query("INSERT INTO event_ingestions (device_id,user_id,event_key,event_id,source) VALUES (1001,1001,'srv-LEGACY-fall',?,'server')",[newRow.insertId]);
  await assert.rejects(conn.query('UPDATE event_conditions SET event_id=1005 WHERE id=?',[hr.id]),e=>e.code==='ER_NO_REFERENCED_ROW_2');
  await assert.rejects(conn.query(`INSERT INTO events (user_id,device_id,event_key,event_type,severity,detected_at,countdown_seconds,deadline_at)
    VALUES (1001,1001,'BAD-WARNING','fall','warning',UTC_TIMESTAMP(3),30,UTC_TIMESTAMP(3)+INTERVAL 30 SECOND)`),e=>e.code==='ER_CHECK_CONSTRAINT_VIOLATED');
  console.log('010 geçişi: olay/ölçüm/kimlik/durum/zaman koruması, bilinmeyen açıklama/iyileşme, dönem imleci, kalıcı alias, binary anahtarlar ve sahiplik/timer CHECK testleri geçti.');
} finally {
  if (created) await conn.query(`DROP DATABASE \`${db}\``);
  await conn.end();
}
