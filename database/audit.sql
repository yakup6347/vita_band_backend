-- Once USE ile kontrol edilecek V2 veritabanini secin. Salt okunur.
-- Yalnizca bilgi okur; kayit/tablo degistirmez.
SELECT DATABASE() AS selected_database;

-- 1. Beklenen: 10 tablo.
SHOW TABLES;

-- 2. Test islemlerinden onceki kayit sayilari korunmus olmali.
SELECT 'users' AS table_name, COUNT(*) AS row_count FROM users
UNION ALL SELECT 'devices', COUNT(*) FROM devices
UNION ALL SELECT 'measurements', COUNT(*) FROM measurements
UNION ALL SELECT 'access_permissions', COUNT(*) FROM access_permissions
UNION ALL SELECT 'thresholds', COUNT(*) FROM thresholds
UNION ALL SELECT 'fall_thresholds', COUNT(*) FROM fall_thresholds
UNION ALL SELECT 'events', COUNT(*) FROM events
UNION ALL SELECT 'contacts', COUNT(*) FROM contacts
UNION ALL SELECT 'push_tokens', COUNT(*) FROM push_tokens
UNION ALL SELECT 'notifications', COUNT(*) FROM notifications;

-- 3. Beklenen: events=14, fall_thresholds=9, measurements=25, thresholds=18.
SELECT TABLE_NAME, COUNT(*) AS column_count
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME IN ('thresholds','fall_thresholds','measurements','events')
GROUP BY TABLE_NAME ORDER BY TABLE_NAME;

-- 4. Beklenen: 0; her CHECK etkin olmali.
SELECT COUNT(*) AS not_enforced_check_count
FROM information_schema.TABLE_CONSTRAINTS
WHERE TABLE_SCHEMA = DATABASE()
  AND CONSTRAINT_TYPE = 'CHECK' AND ENFORCED <> 'YES';

-- 5. Beklenen: 5 satir; 3 FK'nin alanlari.
SELECT TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME,
       REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
FROM information_schema.KEY_COLUMN_USAGE
WHERE TABLE_SCHEMA = DATABASE()
  AND CONSTRAINT_NAME IN (
      'fk_fall_thresholds_user',
      'fk_events_device_owner',
      'fk_events_measurement_device'
  )
ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION;

-- 6. Beklenen: her biri 0.
SELECT 'event_owner' AS check_name, COUNT(*) AS incompatible_count
FROM events e JOIN devices d ON d.id=e.device_id
WHERE e.user_id <> d.user_id
UNION ALL
SELECT 'event_measurement', COUNT(*)
FROM events e JOIN measurements m ON m.id=e.measurement_id
WHERE e.device_id <> m.device_id;

-- 7. Eski esikler korunmus; yeni esikler NULL, surum=1, enabled=0 olmali.
SELECT user_id, min_heart_rate_bpm, max_heart_rate_bpm, min_spo2_percent,
       hr_critical_low_bpm, hr_warning_low_bpm,
       hr_warning_high_bpm, hr_critical_high_bpm,
       spo2_critical_low_percent, spo2_warning_low_percent,
       gsr_warning_delta_pct, gsr_high_delta_pct,
       config_version, is_enabled
FROM thresholds;

-- Yapisal toplam: CHECK=55, FOREIGN KEY=17 beklenir.
SELECT CONSTRAINT_TYPE, COUNT(*) AS constraint_count
FROM information_schema.TABLE_CONSTRAINTS
WHERE TABLE_SCHEMA=DATABASE() AND CONSTRAINT_TYPE IN ('CHECK','FOREIGN KEY')
GROUP BY CONSTRAINT_TYPE ORDER BY CONSTRAINT_TYPE;
