-- ÜLGEN yük sonrası veri bütünlüğü denetimi (salt okunur). Her "-- CHECK:" bloğu İHLAL eden satırları döndürür; beklenen: 0 satır.
-- Çalıştırma: QA_DB=qa_load_test node tests/qa/load/integrity.test.mjs   (veya mysql ... < audit.sql ile elle)

-- CHECK: A1 devices.profile_id dolu ama eşleşen açık atama yok
SELECT d.id AS device_id, d.profile_id FROM devices d
LEFT JOIN device_assignments a ON a.device_id = d.id AND a.unassigned_at IS NULL
WHERE d.profile_id IS NOT NULL AND (a.id IS NULL OR a.profile_id <> d.profile_id OR a.user_id <> d.user_id);

-- CHECK: A2 açık atama var ama devices.profile_id boş/farklı
SELECT a.id AS assignment_id, a.device_id, a.profile_id, d.profile_id AS device_profile FROM device_assignments a
JOIN devices d ON d.id = a.device_id
WHERE a.unassigned_at IS NULL AND (d.profile_id IS NULL OR d.profile_id <> a.profile_id);

-- CHECK: A3 emekli/pasif bilekliğin açık ataması veya profili var
SELECT d.id AS device_id FROM devices d
WHERE (d.retired_at IS NOT NULL OR d.is_active = 0)
  AND (d.profile_id IS NOT NULL OR EXISTS (SELECT 1 FROM device_assignments a WHERE a.device_id = d.id AND a.unassigned_at IS NULL));

-- CHECK: A4 silinmiş profilde açık atama veya atanmış bileklik var
SELECT p.id AS profile_id FROM profiles p
WHERE p.deleted_at IS NOT NULL AND (EXISTS (SELECT 1 FROM device_assignments a WHERE a.profile_id = p.id AND a.unassigned_at IS NULL)
  OR EXISTS (SELECT 1 FROM devices d WHERE d.profile_id = p.id));

-- CHECK: A5 kapalı atama için geçersiz sıra/neden dışında çakışan açık atama (bir profilde/bilekliğte birden fazla açık)
SELECT device_id, COUNT(*) n FROM device_assignments WHERE unassigned_at IS NULL GROUP BY device_id HAVING n > 1
UNION ALL
SELECT profile_id, COUNT(*) n FROM device_assignments WHERE unassigned_at IS NULL GROUP BY profile_id HAVING n > 1;

-- CHECK: B1 yetim ölçüm (cihaz yok) veya profili cihaz sahibine ait değil
SELECT m.id FROM measurements m LEFT JOIN devices d ON d.id = m.device_id LEFT JOIN profiles p ON p.id = m.profile_id
WHERE d.id IS NULL OR (m.profile_id IS NOT NULL AND (p.id IS NULL OR p.user_id <> d.user_id));

-- CHECK: B2 ölçüm, devir/emeklilik sonrası ölçüm: bileklik kaydı emekli iken received_at > retired_at
SELECT m.id, m.device_id FROM measurements m JOIN devices d ON d.id = m.device_id
WHERE d.retired_at IS NOT NULL AND m.received_at > d.retired_at;

-- CHECK: C1 olay sahibi ≠ cihaz sahibi
SELECT e.id FROM events e JOIN devices d ON d.id = e.device_id WHERE d.user_id <> e.user_id;

-- CHECK: C2 olayın ölçümü başka cihaza ait
SELECT e.id FROM events e JOIN measurements m ON m.id = e.measurement_id WHERE m.device_id <> e.device_id;

-- CHECK: C3 olay profili ile bağlı ölçümün profili uyuşmuyor (ikisi de dolu)
SELECT e.id, e.profile_id, m.profile_id AS m_profile FROM events e JOIN measurements m ON m.id = e.measurement_id
WHERE e.profile_id IS NOT NULL AND m.profile_id IS NOT NULL AND e.profile_id <> m.profile_id;

-- CHECK: C4 olay profili cihaz sahibinin profili değil
SELECT e.id FROM events e JOIN profiles p ON p.id = e.profile_id WHERE p.user_id <> e.user_id;

-- CHECK: C5 event_ingestions / event_conditions başka cihaz/sahipteki olaya bağlı
SELECT i.event_key, 'ingestion' src FROM event_ingestions i JOIN events e ON e.id = i.event_id WHERE e.device_id <> i.device_id OR e.user_id <> i.user_id
UNION ALL
SELECT c.scope_key, 'condition' FROM event_conditions c JOIN events e ON e.id = c.event_id WHERE e.user_id <> c.user_id OR e.event_type <> c.event_type OR e.is_test <> c.is_test;

-- CHECK: C6 olayın kendi event_key'i için alias yok (her olay en az bir ingestion kaydına sahip)
SELECT e.id FROM events e LEFT JOIN event_ingestions i ON i.event_id = e.id WHERE i.event_id IS NULL;

-- CHECK: C7 açık (pending/escalated) olay kapanmış koşul/zaman durumuyla çelişiyor: resolved_at dolu iken açık, ya da kapalı iken resolved_at boş
SELECT id, status, resolved_at FROM events
WHERE (status IN ('pending','escalated') AND resolved_at IS NOT NULL) OR (status IN ('resolved','cancelled') AND resolved_at IS NULL);

-- CHECK: C8 aynı (profil/cihaz, tür, test) için birden fazla koşul satırı
SELECT scope_key, event_type, is_test, COUNT(*) n FROM event_conditions GROUP BY scope_key, event_type, is_test HAVING n > 1;

-- CHECK: D1 last_data_received_at son ölçümün received_at değerinden eski veya ölçüm var ama NULL
SELECT d.id, d.last_data_received_at, x.max_recv FROM devices d
JOIN (SELECT device_id, MAX(received_at) max_recv FROM measurements GROUP BY device_id) x ON x.device_id = d.id
WHERE d.last_data_received_at IS NULL OR d.last_data_received_at < x.max_recv - INTERVAL 1 SECOND;

-- CHECK: D2 last_seen_at en yeni ölçüm zamanının (gelecek ise received_at ile kırpılmış) gerisinde
SELECT d.id, d.last_seen_at, x.mx FROM devices d
JOIN (SELECT device_id, MAX(LEAST(measured_at, received_at)) mx FROM measurements GROUP BY device_id) x ON x.device_id = d.id
WHERE d.last_seen_at IS NULL OR d.last_seen_at < x.mx - INTERVAL 1 SECOND;

-- CHECK: D3 last_seen_at / last_data_received_at gelecekte (> şimdi + 2 sn)
SELECT id FROM devices WHERE last_seen_at > UTC_TIMESTAMP() + INTERVAL 2 SECOND OR last_data_received_at > UTC_TIMESTAMP(3) + INTERVAL 2 SECOND;

-- CHECK: D4 ble_state en yeni bağlantı olayıyla uyuşmuyor (olay varsa)
SELECT d.id, d.ble_state, l.event_type FROM devices d
JOIN device_connection_events l ON l.id = (SELECT id FROM device_connection_events WHERE device_id = d.id ORDER BY occurred_at DESC, id DESC LIMIT 1)
WHERE d.ble_state IS NULL OR d.ble_state <> l.event_type OR d.ble_state_changed_at <> l.occurred_at;

-- CHECK: D5 bağlantı olayı sahibi/profili cihaz sahibiyle uyuşmuyor
SELECT c.id FROM device_connection_events c JOIN devices d ON d.id = c.device_id WHERE d.user_id <> c.user_id;

-- CHECK: E1 bildirim: olay türü/önemi olayla uyuşmuyor
SELECT n.id FROM notifications n JOIN events e ON e.id = n.event_id WHERE n.event_type <> e.event_type;

-- CHECK: E2 bildirim alıcısı sahibi değil ve bu profilde hiç erişim kaydı yok
SELECT n.id, n.recipient_user_id FROM notifications n JOIN events e ON e.id = n.event_id
WHERE n.recipient_user_id IS NOT NULL AND n.recipient_user_id <> e.user_id
  AND NOT EXISTS (SELECT 1 FROM access_permissions a WHERE a.owner_id = e.user_id AND a.viewer_id = n.recipient_user_id AND a.profile_id = e.profile_id);

-- CHECK: E3 test olayı veya countdown aşaması takipçiye gitmiş (yalnız sahibi alır)
SELECT n.id FROM notifications n JOIN events e ON e.id = n.event_id
WHERE n.recipient_user_id <> e.user_id AND (e.is_test = 1 OR n.delivery_stage = 'countdown');

-- CHECK: E4 push kanalında alıcı kullanıcı yok / sms kanalı / acil kişi alıcı başkasına ait
SELECT n.id FROM notifications n JOIN events e ON e.id = n.event_id
LEFT JOIN contacts c ON c.id = n.recipient_contact_id
WHERE (n.channel = 'push' AND n.recipient_user_id IS NULL) OR n.channel = 'sms' OR (c.id IS NOT NULL AND c.user_id <> e.user_id);

-- CHECK: E5 pasif/silinmiş hesabın olayından kuyrukta bildirim
SELECT n.id FROM notifications n JOIN events e ON e.id = n.event_id JOIN users u ON u.id = e.user_id
WHERE u.is_active = 0 AND n.status IN ('queued','sending');

-- CHECK: F1 profil sınırı: hesap başına 5'ten fazla aktif profil
SELECT user_id, COUNT(*) n FROM profiles WHERE deleted_at IS NULL GROUP BY user_id HAVING n > 5;

-- CHECK: F2 aktif profilin eşik satırı eksik veya 9 düşme satırı yok
SELECT p.id FROM profiles p
LEFT JOIN profile_thresholds t ON t.profile_id = p.id
WHERE p.deleted_at IS NULL AND (t.profile_id IS NULL OR (SELECT COUNT(*) FROM profile_fall_thresholds f WHERE f.profile_id = p.id) <> 9);

-- CHECK: F3 düşme satırı sürümü profil sürümünden büyük / uygulanan sürüm profil sürümünden büyük
SELECT f.profile_id FROM profile_fall_thresholds f JOIN profile_thresholds t ON t.profile_id = f.profile_id WHERE f.config_version > t.config_version
UNION ALL
SELECT d.profile_id FROM devices d JOIN profile_thresholds t ON t.profile_id = d.profile_id WHERE d.applied_config_version > t.config_version;

-- CHECK: F4 device_config_sync kaydı açık atamaya bağlı değil
SELECT s.device_id FROM device_config_sync s
LEFT JOIN device_assignments a ON a.id = s.assignment_id AND a.unassigned_at IS NULL AND a.device_id = s.device_id AND a.profile_id = s.profile_id
WHERE a.id IS NULL;

-- CHECK: G1 erişim izni tutarsızlığı (accepted ama revoked_at dolu / accepted_at boş; revoked ama revoked_at boş)
SELECT id, status FROM access_permissions
WHERE (status = 'accepted' AND (revoked_at IS NOT NULL OR accepted_at IS NULL)) OR (status = 'revoked' AND revoked_at IS NULL)
   OR (status IN ('pending','rejected') AND (accepted_at IS NOT NULL AND status = 'pending'));

-- CHECK: G2 erişim izni profili sahibine ait değil
SELECT a.id FROM access_permissions a JOIN profiles p ON p.id = a.profile_id WHERE p.user_id <> a.owner_id;

-- CHECK: H1 silinmiş hesap tutarsızlığı (aktif, açık atama, açık olay, aktif refresh, accepted izin)
SELECT u.id FROM users u WHERE u.deleted_at IS NOT NULL AND (u.is_active = 1
  OR EXISTS (SELECT 1 FROM refresh_tokens r WHERE r.user_id = u.id AND r.revoked_at IS NULL)
  OR EXISTS (SELECT 1 FROM events e WHERE e.user_id = u.id AND e.status IN ('pending','escalated'))
  OR EXISTS (SELECT 1 FROM device_assignments a WHERE a.user_id = u.id AND a.unassigned_at IS NULL)
  OR EXISTS (SELECT 1 FROM access_permissions a WHERE (a.owner_id = u.id OR a.viewer_id = u.id) AND a.status IN ('pending','accepted'))
  OR EXISTS (SELECT 1 FROM push_tokens t WHERE t.user_id = u.id AND t.is_active = 1));

-- CHECK: H2 aynı refresh ailesinde birden fazla aktif token
SELECT family_id, COUNT(*) n FROM refresh_tokens WHERE revoked_at IS NULL GROUP BY family_id HAVING n > 1;

-- CHECK: H3 aktif cihaz kodu tekil değil (emekli olmayan aynı device_code)
SELECT device_code, COUNT(*) n FROM devices WHERE retired_at IS NULL GROUP BY device_code HAVING n > 1;

-- CHECK: I1 ENFORCED olmayan CHECK kısıtı
SELECT tc.TABLE_NAME, tc.CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS tc
WHERE tc.TABLE_SCHEMA = DATABASE() AND tc.CONSTRAINT_TYPE = 'CHECK' AND tc.ENFORCED = 'NO';
