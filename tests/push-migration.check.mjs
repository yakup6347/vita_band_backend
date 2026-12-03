// 010→011 dönüşümünü kendi geçici DB'sinde doğrular. Gerçek uygulama DB'sini değiştirmez.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import mysql from 'mysql2/promise';
const conn=await mysql.createConnection({host:process.env.DB_HOST || '127.0.0.1',port:Number(process.env.DB_PORT || 3308),user:process.env.DB_USER || 'root',password:process.env.DB_PASSWORD || '',multipleStatements:true});
const db=`ulgen_push_migration_test_${Date.now()}`;let created=false;
try{
  await conn.query(`CREATE DATABASE \`${db}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);created=true;await conn.query(`USE \`${db}\``);
  for(const file of ['database/schema.sql',...(await fs.readdir('database/migrations')).filter(f=>/^\d{3}_.*\.sql$/.test(f) && Number(f.slice(0,3))>=3 && Number(f.slice(0,3))<=10).sort().map(f=>`database/migrations/${f}`)])await conn.query(await fs.readFile(file,'utf8'));
  await conn.query(`INSERT INTO users (id,full_name,email,password_hash) VALUES (1001,'Owner','push-mig-o@example.test','test'),(1002,'Follower','push-mig-f@example.test','test'),(1003,'Other','push-mig-x@example.test','test');
    INSERT INTO profiles (id,user_id,first_name,last_name) VALUES (1001,1001,'A','P'),(1002,1001,'B','P');
    INSERT INTO devices (id,user_id,device_code,name) VALUES (1001,1001,'PUSH-MIG-D','D');
    INSERT INTO access_permissions (owner_id,viewer_id,profile_id,status,accepted_at) VALUES (1001,1002,1001,'accepted',UTC_TIMESTAMP(3)),(1001,1003,1002,'accepted',UTC_TIMESTAMP(3));
    INSERT INTO contacts (id,user_id,linked_user_id,full_name,priority,is_active) VALUES (1003,1001,1003,'Unpermitted',1,1);
    INSERT INTO contacts (id,user_id,phone_number,full_name,priority,is_active) VALUES (1004,1001,'+905550000004','Phone',2,1);
    INSERT INTO events (id,user_id,device_id,profile_id,event_key,event_type,status,severity,is_test,detected_at,countdown_seconds,deadline_at,created_at)
    VALUES (1001,1001,1001,1001,'PUSH-MIG-FALL','fall','pending','critical',0,UTC_TIMESTAMP(3),30,UTC_TIMESTAMP(3)+INTERVAL 30 SECOND,UTC_TIMESTAMP(3)),
      (1002,1001,1001,1001,'PUSH-MIG-SOS','manual_sos','escalated','critical',0,UTC_TIMESTAMP(3),0,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3)),
      (1003,1001,1001,1002,'PUSH-MIG-CRIT','high_heart_rate','escalated','critical',0,UTC_TIMESTAMP(3),30,UTC_TIMESTAMP(3)+INTERVAL 30 SECOND,UTC_TIMESTAMP(3)),
      (1004,1001,1001,1001,'PUSH-MIG-OLD','manual_sos','escalated','critical',0,UTC_TIMESTAMP(3)-INTERVAL 2 HOUR,0,UTC_TIMESTAMP(3)-INTERVAL 2 HOUR,UTC_TIMESTAMP(3)-INTERVAL 2 HOUR),
      (1005,1001,1001,1001,'PUSH-MIG-TEST','fall','escalated','critical',1,UTC_TIMESTAMP(3),0,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3));
    INSERT INTO notifications (id,event_id,recipient_user_id,recipient_contact_id,title,message,type,channel,status,sent_at,provider_message_id)
    VALUES (1001,1001,1001,NULL,'Countdown','M','countdown','push','queued',NULL,NULL),
      (1002,1001,1001,NULL,'Duplicate','M','countdown','push','queued',NULL,NULL),
      (1003,1002,1002,NULL,'Accepted','M','emergency','push','queued',NULL,NULL),
      (1004,1002,1003,1003,'Unpermitted','M','emergency','push','queued',NULL,NULL),
      (1005,1002,NULL,1004,'SMS','M','emergency','sms','queued',NULL,NULL),
      (1006,1002,1003,1003,'Historical','M','emergency','push','sent',UTC_TIMESTAMP(3)-INTERVAL 1 HOUR,'historical-id'),
      (1007,1003,1001,NULL,'Failed','M','emergency','push','failed',NULL,NULL),
      (1008,1004,1001,NULL,'Expired','M','emergency','push','queued',NULL,NULL),
      (1009,1005,1002,NULL,'Test follower','M','emergency','push','queued',NULL,NULL),
      (1010,1005,1001,NULL,'Test owner','M','emergency','push','queued',NULL,NULL),
      (1011,1002,1001,NULL,'Old sending','M','emergency','push','sending',NULL,NULL);
    INSERT INTO push_tokens (id,user_id,provider,platform,installation_id,token,token_hash,is_active)
    VALUES (1001,1002,'test','android','PUSH-MIG-I','legacy-device-token',SHA2('legacy-device-token',256),1);`);
  const [before]=await conn.query('SELECT * FROM notifications ORDER BY id');const [[tokenBefore]]=await conn.query('SELECT * FROM push_tokens WHERE id=1001');
  await conn.query(await fs.readFile('database/migrations/011_push_notifications.sql','utf8'));
  const [after]=await conn.query('SELECT * FROM notifications ORDER BY id');assert.equal(after.length,before.length);
  for(const old of before){const n=after.find(n=>n.id===old.id);for(const field of ['id','event_id','recipient_user_id','recipient_contact_id','title','message','channel','sent_at','read_at','provider_message_id'])assert.deepEqual(n[field],old[field],field);assert.equal(n.delivery_stage,old.type);assert.equal(n.severity,'critical');assert.equal(n.created_at,null);assert.equal(n.updated_at,null);}
  const row=id=>after.find(n=>n.id===id);
  assert.equal(row(1001).type,'fall');assert.equal(row(1001).status,'queued');assert.equal(row(1001).dedup_slot,1);
  assert.equal(row(1002).status,'cancelled');assert.equal(row(1002).dedup_slot,null);
  assert.equal(row(1003).type,'sos');assert.equal(row(1003).event_type,'manual_sos');assert.equal(row(1003).status,'queued');
  for(const id of [1004,1005,1008,1009])assert.equal(row(id).status,'cancelled');
  assert.equal(row(1006).status,'sent');assert.equal(row(1007).type,'critical');assert.equal(row(1007).status,'failed');assert.equal(row(1010).status,'queued');
  assert.equal(row(1011).status,'failed');assert.equal(row(1011).last_error_code,'LEGACY_DELIVERY_UNKNOWN');
  const [[tokenAfter]]=await conn.query('SELECT * FROM push_tokens WHERE id=1001');for(const [key,value]of Object.entries(tokenBefore))assert.deepEqual(tokenAfter[key],value,key);assert.equal(tokenAfter.token_version,1);assert.equal(tokenAfter.invalidated_at,null);
  await assert.rejects(conn.query("UPDATE push_tokens SET token=NULL WHERE id=1001"),e=>e.code==='ER_CHECK_CONSTRAINT_VIOLATED');
  await conn.query('UPDATE push_tokens SET is_active=FALSE,token=NULL,token_hash=NULL WHERE id=1001');
  await assert.rejects(conn.query("INSERT INTO notifications (event_id,recipient_user_id,title,message,type,event_type,severity,delivery_stage,channel,status) VALUES (1001,1001,'Duplicate','M','fall','fall','critical','countdown','push','queued')"),e=>e.code==='ER_DUP_ENTRY');
  await assert.rejects(conn.query("UPDATE notifications SET type='emergency' WHERE id=1003"),e=>e.code==='ER_CHECK_CONSTRAINT_VIOLATED');
  await assert.rejects(conn.query("UPDATE notifications SET severity='warning' WHERE id=1003"),e=>e.code==='ER_CHECK_CONSTRAINT_VIOLATED');
  const [[{n:prefs}]]=await conn.query('SELECT COUNT(*) n FROM notification_preferences');assert.equal(prefs,0,'eski bilinmeyen tercih değişiklik zamanı uydurulmaz');
  console.log('011 geçişi: kimlik/aşama/tarih koruması, kategori dönüşümü, yetkili profil alıcısı, SMS/test/expiry iptali, duplicate arşivi, eski sending belirsizliği, token koruması ve CHECK/unique kuralları geçti.');
}finally{if(created)await conn.query(`DROP DATABASE \`${db}\``);await conn.end();}
