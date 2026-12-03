-- Izole test veritabaninda sample_data.sql sonrasinda calistirin.
-- Bildirim worker'lari kapali olmali. Kalici veri birakmaz.
SET time_zone = '+00:00';
SET @v2_owner=(SELECT id FROM users WHERE email='test.kullanici@example.com');
SET @v2_device=(SELECT id FROM devices WHERE device_code='ULGEN-001');
START TRANSACTION;
UPDATE thresholds SET hr_critical_low_bpm=50, hr_warning_low_bpm=60,
 hr_warning_high_bpm=100, hr_critical_high_bpm=120,
 spo2_critical_low_percent=90, spo2_warning_low_percent=95,
 gsr_warning_delta_pct=10, gsr_high_delta_pct=20, config_version=1, is_enabled=0
WHERE user_id=@v2_owner;
INSERT INTO fall_thresholds (user_id,activity_code,freefall_threshold_mps2,
 impact_threshold_mps2,still_std_threshold_mps2,still_duration_ms,config_version)
VALUES (@v2_owner,'slow_walk',3,18,1.4,2000,1),
       (@v2_owner,'stairs',2.5,20,1.2,3000,1);
INSERT INTO measurements (device_id,sample_id,measured_at,heart_rate_bpm,spo2_percent,
 heart_rate_valid,spo2_valid,gsr_change_pct,gsr_baseline_valid,gsr_valid,
 fall_candidate,severity_level,activity_code,config_version,
 accel_x_mps2,accel_y_mps2,accel_z_mps2,accel_magnitude_mps2)
VALUES (@v2_device,'TEST-V2-EXAMPLE-0001',UTC_TIMESTAMP(3),78,97,
 1,1,12.5,1,1,0,1,'slow_walk',1,-3,4,0,5);
SELECT sample_id,gsr_raw,gsr_change_pct,stress_index,activity_code,config_version,
 accel_x_mps2,accel_y_mps2,accel_z_mps2,accel_magnitude_mps2
FROM measurements WHERE device_id=@v2_device AND sample_id='TEST-V2-EXAMPLE-0001';
SELECT activity_code,impact_threshold_mps2 FROM fall_thresholds WHERE user_id=@v2_owner;
ROLLBACK;
