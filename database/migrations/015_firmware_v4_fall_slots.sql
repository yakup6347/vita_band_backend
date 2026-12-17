-- ULGEN 015: firmware v4 (2026-12-16 "v4-ble-eslesme") düşme yuvaları (v1.16).
-- 014 sonrası, yalnızca bir kez. Yazma trafiğini durdurun ve yedek alın; DDL otomatik commit yapar.
--
-- Firmware artık aktiviteyi kendisi sınıflandırıyor (0-5) ve emin olmadığında 255 ("belirsiz") bildiriyor.
-- Cihaz 7 düşme eşiği yuvasını birlikte tutar: 0-5 ve 255. 255 yuvası için yeni 'general' kodu eklenir.
--
--   fall_thresholds, profile_fall_thresholds : activity_code listesine 'general' eklenir. Her mevcut hesap ve
--                                              profil için 'general' satırı firmware varsayılanıyla
--                                              (5.5 / 20 / 1.4 / 5000) ve mevcut config_version ile oluşturulur.
--                                              Mevcut 9 satır DEĞİŞTİRİLMEZ (kullanıcı verisi korunur).
--   profile_thresholds.activity_code,
--   device_config_sync.activity_code         : 'general' de kabul edilir (profil PUT activity_id = 255).
--
-- measurements/events/devices activity_code listeleri değişmez: cihazın 255 bildirdiği ölçümde activity_code NULL.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE fall_thresholds
    DROP CHECK chk_fall_thresholds_activity,
    ADD CONSTRAINT chk_fall_thresholds_activity CHECK (activity_code IN ('rest','slow_walk','fast_walk','sit_stand','carry_swing','stairs','soft_surface_drop','sudden_direction_change','safe_fall_test','general'));

ALTER TABLE profile_fall_thresholds
    DROP CHECK chk_profile_fall_activity,
    ADD CONSTRAINT chk_profile_fall_activity CHECK (activity_code IN ('rest','slow_walk','fast_walk','sit_stand','carry_swing','stairs','soft_surface_drop','sudden_direction_change','safe_fall_test','general'));

ALTER TABLE profile_thresholds
    DROP CHECK chk_profile_threshold_activity,
    ADD CONSTRAINT chk_profile_threshold_activity CHECK (activity_code IN ('rest','slow_walk','fast_walk','sit_stand','carry_swing','stairs','soft_surface_drop','sudden_direction_change','safe_fall_test','general'));

ALTER TABLE device_config_sync
    DROP CHECK chk_device_sync_activity,
    ADD CONSTRAINT chk_device_sync_activity CHECK (activity_code IN ('rest','slow_walk','fast_walk','sit_stand','carry_swing','stairs','soft_surface_drop','sudden_direction_change','safe_fall_test','general'));

-- Hesap başlangıç ayarı olan (en az bir düşme satırı bulunan) kullanıcılar
INSERT IGNORE INTO fall_thresholds
    (user_id, activity_code, freefall_threshold_mps2, impact_threshold_mps2, still_std_threshold_mps2, still_duration_ms, config_version)
SELECT t.user_id, 'general', 5.5, 20.0, 1.4, 5000, COALESCE(t.config_version, 1)
FROM thresholds t
WHERE EXISTS (SELECT 1 FROM fall_thresholds f WHERE f.user_id = t.user_id);

INSERT IGNORE INTO profile_fall_thresholds
    (profile_id, activity_code, freefall_threshold_mps2, impact_threshold_mps2, still_std_threshold_mps2, still_duration_ms, config_version)
SELECT pt.profile_id, 'general', 5.5, 20.0, 1.4, 5000, COALESCE(pt.config_version, 1)
FROM profile_thresholds pt;

INSERT INTO schema_migrations (version) VALUES ('015_firmware_v4_fall_slots');
