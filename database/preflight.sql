-- Salt okunur: v1 veritabanini USE ile secin. Sorun sayilari 0 olmali.
SELECT DATABASE() AS selected_database, VERSION() AS mysql_version;
SELECT COUNT(*) AS existing_v2_column_count FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='thresholds' AND COLUMN_NAME='config_version';
SELECT COUNT(*) AS existing_fall_thresholds_table_count FROM information_schema.TABLES
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='fall_thresholds';
SELECT COUNT(*) AS enabled_legacy_threshold_count FROM thresholds WHERE is_enabled=1;
SELECT COUNT(*) AS incompatible_measurement_count FROM measurements
WHERE (heart_rate_bpm IS NOT NULL AND (heart_rate_bpm<=0 OR heart_rate_valid=0))
   OR (spo2_percent IS NOT NULL AND spo2_valid=0);
SELECT COUNT(*) AS incompatible_event_owner_count FROM events e
JOIN devices d ON d.id=e.device_id WHERE e.user_id<>d.user_id;
SELECT COUNT(*) AS incompatible_event_measurement_count FROM events e
JOIN measurements m ON m.id=e.measurement_id WHERE e.device_id<>m.device_id;
SELECT CONSTRAINT_NAME, CONSTRAINT_TYPE FROM information_schema.TABLE_CONSTRAINTS
WHERE TABLE_SCHEMA=DATABASE() AND CONSTRAINT_NAME IN
('chk_measurements_valid_values','chk_events_type') ORDER BY CONSTRAINT_NAME;
