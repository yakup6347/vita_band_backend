// 008 → 009 dönüşümünü kendi geçici DB'sinde doğrular; mevcut uygulama DB'sini kullanmaz.
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
const conn = await mysql.createConnection({host:process.env.DB_HOST || '127.0.0.1',port:Number(process.env.DB_PORT || 3308),user:process.env.DB_USER || 'root',password:process.env.DB_PASSWORD || '',multipleStatements:true});
const db = `ulgen_config_migration_test_${Date.now()}`;
let created = false;
try {
  await conn.query(`CREATE DATABASE \`${db}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`); created = true;
  await conn.query(`USE \`${db}\``);
  for (const f of ['database/schema.sql', ...(await fs.readdir('database/migrations')).filter(f=>/^00[3-8]_.*\.sql$/.test(f)).sort().map(f=>`database/migrations/${f}`)]) await conn.query(await fs.readFile(f,'utf8'));
  await conn.query(`INSERT INTO users (id,full_name,email,password_hash) VALUES
    (1001,'Configured','config-mig-a@example.test','test'),(1003,'Partial','config-mig-b@example.test','test'),(1005,'Missing','config-mig-c@example.test','test');
    INSERT INTO profiles (id,user_id,first_name,last_name,deleted_at) VALUES
    (1001,1001,'A','C',NULL),(1002,1001,'B','C',NULL),(1003,1003,'Partial','C',NULL),(1004,1001,'Deleted','C',UTC_TIMESTAMP(3)),(1005,1005,'Missing','C',NULL);
    INSERT INTO thresholds (user_id,hr_critical_low_bpm,hr_warning_low_bpm,hr_warning_high_bpm,hr_critical_high_bpm,spo2_critical_low_percent,spo2_warning_low_percent,gsr_warning_delta_pct,gsr_high_delta_pct,is_enabled,config_version)
    VALUES (1001,50,60,100,160,91,95,10,20,1,7),(1003,50,NULL,NULL,NULL,NULL,NULL,0,20,0,3);
    INSERT INTO fall_thresholds (user_id,activity_code,freefall_threshold_mps2,impact_threshold_mps2,still_std_threshold_mps2,still_duration_ms,config_version)
    VALUES (1001,'stairs',2,22,1.2,1500,5);
    INSERT INTO devices (id,user_id,device_code,name,profile_id,paired_at,active_activity_code,applied_config_version,is_active)
    VALUES (1001,1001,'MIG-CFG-D','D',1001,UTC_TIMESTAMP(3),'stairs',7,1);
    INSERT INTO device_assignments (id,device_id,user_id,profile_id) VALUES (1001,1001,1001,1001);`);
  const [source] = await conn.query('SELECT * FROM thresholds ORDER BY user_id');
  const [sourceFall] = await conn.query('SELECT * FROM fall_thresholds');
  await conn.query(await fs.readFile('database/migrations/009_profile_thresholds_sync.sql','utf8'));
  const [profiles] = await conn.query('SELECT * FROM profile_thresholds ORDER BY profile_id');
  assert.equal(profiles.length,4);
  for (const id of [1001,1002]) {
    const p = profiles.find(r=>r.profile_id===id);
    for (const field of ['hr_critical_low_bpm','hr_warning_low_bpm','hr_warning_high_bpm','hr_critical_high_bpm','spo2_critical_low_percent','spo2_warning_low_percent','gsr_warning_delta_pct','gsr_high_delta_pct','is_enabled','config_version','created_at','updated_at']) assert.deepEqual(p[field],source[0][field],field);
    assert.equal(p.activity_code,id===1001?'stairs':'rest');
    const [[fall]] = await conn.query("SELECT * FROM profile_fall_thresholds WHERE profile_id = ? AND activity_code = 'stairs'",[id]);
    for (const field of ['freefall_threshold_mps2','impact_threshold_mps2','still_std_threshold_mps2','still_duration_ms','config_version','created_at','updated_at']) assert.deepEqual(fall[field],sourceFall[0][field],field);
  }
  const partial = profiles.find(r=>r.profile_id===1003);
  assert.equal(partial.hr_warning_low_bpm,null); assert.equal(partial.gsr_warning_delta_pct,'0.00'); assert.equal(partial.config_version,3);
  const missing = profiles.find(r=>r.profile_id===1005);
  assert.equal(missing.hr_critical_low_bpm,null); assert.equal(missing.config_version,1); assert.equal(missing.is_enabled,0);
  const [[{n}]] = await conn.query('SELECT COUNT(*) n FROM profile_fall_thresholds'); assert.equal(n,36);
  const [[device]] = await conn.query('SELECT applied_config_version,active_activity_code FROM devices WHERE id = 1001');
  assert.equal(device.applied_config_version,null); assert.equal(device.active_activity_code,'stairs');
  const [[{s}]] = await conn.query('SELECT COUNT(*) s FROM device_config_sync'); assert.equal(s,0);
  assert.deepEqual((await conn.query('SELECT * FROM thresholds ORDER BY user_id'))[0],source);
  assert.deepEqual((await conn.query('SELECT * FROM fall_thresholds'))[0],sourceFall);
  await assert.rejects(conn.query(`INSERT INTO device_config_sync (device_id,user_id,profile_id,assignment_id,sync_id,config_version,activity_code,status,expires_at)
    VALUES (1001,1001,1002,1001,REPEAT('a',32),7,'rest','CFG_READY',UTC_TIMESTAMP(3)+INTERVAL 5 MINUTE)`),e=>e.code==='ER_NO_REFERENCED_ROW_2');
  console.log('009 geçişi: mevcut/NULL eşikler, özel düşme ayarları, sürüm/zaman koruması, 9 aktivite varsayılanı, silinmiş profil, eski heartbeat temizliği ve atama FK kontrolleri geçti.');
} finally {
  if (created) await conn.query(`DROP DATABASE \`${db}\``);
  await conn.end();
}
