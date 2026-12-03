-- ULGEN 009: Profil eşikleri ve CFG onay takibi (v1.9).
-- 008 sonrası, bir kez; uygulama yazmalarını durdurun ve önce yedek alın.
-- Hesap tabloları geriye uyum/başlangıç şablonu olarak korunur; NULL eski değerler uydurulmaz.
SET NAMES utf8mb4;
SET time_zone = '+00:00';
CREATE TABLE profile_thresholds (
    profile_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    hr_critical_low_bpm DECIMAL(6,2) NULL,
    hr_warning_low_bpm DECIMAL(6,2) NULL,
    hr_warning_high_bpm DECIMAL(6,2) NULL,
    hr_critical_high_bpm DECIMAL(6,2) NULL,
    spo2_critical_low_percent DECIMAL(6,2) NULL,
    spo2_warning_low_percent DECIMAL(6,2) NULL,
    gsr_warning_delta_pct DECIMAL(7,2) NULL,
    gsr_high_delta_pct DECIMAL(7,2) NULL,
    is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    activity_code VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_cs NOT NULL DEFAULT 'rest',
    config_version INT UNSIGNED NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (profile_id),
    CONSTRAINT fk_profile_threshold_owner FOREIGN KEY (profile_id,user_id) REFERENCES profiles(id,user_id) ON DELETE RESTRICT,
    CONSTRAINT chk_profile_threshold_flags CHECK (is_enabled IN (0,1)),
    CONSTRAINT chk_profile_threshold_version CHECK (config_version >= 1),
    CONSTRAINT chk_profile_threshold_activity CHECK (activity_code IN ('rest','slow_walk','fast_walk','sit_stand','carry_swing','stairs','soft_surface_drop','sudden_direction_change','safe_fall_test')),
    CONSTRAINT chk_profile_threshold_hr CHECK (hr_critical_low_bpm < hr_warning_low_bpm AND hr_warning_low_bpm < hr_warning_high_bpm AND hr_warning_high_bpm < hr_critical_high_bpm),
    CONSTRAINT chk_profile_threshold_o2 CHECK (spo2_critical_low_percent < spo2_warning_low_percent AND spo2_critical_low_percent >= 0 AND spo2_warning_low_percent <= 100),
    CONSTRAINT chk_profile_threshold_gsr CHECK (gsr_warning_delta_pct < gsr_high_delta_pct),
    CONSTRAINT chk_profile_threshold_complete CHECK (is_enabled = 0 OR (hr_critical_low_bpm IS NOT NULL AND hr_warning_low_bpm IS NOT NULL AND hr_warning_high_bpm IS NOT NULL AND hr_critical_high_bpm IS NOT NULL AND spo2_critical_low_percent IS NOT NULL AND spo2_warning_low_percent IS NOT NULL AND gsr_warning_delta_pct IS NOT NULL AND gsr_high_delta_pct IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE profile_fall_thresholds (
    profile_id BIGINT UNSIGNED NOT NULL,
    activity_code VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_cs NOT NULL,
    freefall_threshold_mps2 DECIMAL(10,4) NOT NULL,
    impact_threshold_mps2 DECIMAL(10,4) NOT NULL,
    still_std_threshold_mps2 DECIMAL(10,4) NOT NULL,
    still_duration_ms SMALLINT UNSIGNED NOT NULL,
    config_version INT UNSIGNED NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (profile_id,activity_code),
    CONSTRAINT fk_profile_fall_profile FOREIGN KEY (profile_id) REFERENCES profile_thresholds(profile_id) ON DELETE RESTRICT,
    CONSTRAINT chk_profile_fall_activity CHECK (activity_code IN ('rest','slow_walk','fast_walk','sit_stand','carry_swing','stairs','soft_surface_drop','sudden_direction_change','safe_fall_test')),
    CONSTRAINT chk_profile_fall_accel CHECK (freefall_threshold_mps2 > 0 AND impact_threshold_mps2 > freefall_threshold_mps2 AND still_std_threshold_mps2 > 0),
    CONSTRAINT chk_profile_fall_duration CHECK (still_duration_ms BETWEEN 1 AND 60000),
    CONSTRAINT chk_profile_fall_version CHECK (config_version >= 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE device_assignments ADD CONSTRAINT uq_assignment_config_context UNIQUE (id,device_id,profile_id,user_id);

CREATE TABLE device_config_sync (
    device_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    profile_id BIGINT UNSIGNED NOT NULL,
    assignment_id BIGINT UNSIGNED NOT NULL,
    sync_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    config_version INT UNSIGNED NOT NULL,
    activity_code VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_cs NOT NULL,
    status VARCHAR(9) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    expires_at DATETIME(3) NOT NULL,
    confirmed_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (device_id),
    UNIQUE KEY uq_device_sync_id (sync_id),
    CONSTRAINT fk_device_sync_device FOREIGN KEY (device_id,user_id) REFERENCES devices(id,user_id) ON DELETE RESTRICT,
    CONSTRAINT fk_device_sync_profile FOREIGN KEY (profile_id,user_id) REFERENCES profiles(id,user_id) ON DELETE RESTRICT,
    CONSTRAINT fk_device_sync_assignment FOREIGN KEY (assignment_id,device_id,profile_id,user_id) REFERENCES device_assignments(id,device_id,profile_id,user_id) ON DELETE RESTRICT,
    CONSTRAINT chk_device_sync_version CHECK (config_version >= 1),
    CONSTRAINT chk_device_sync_activity CHECK (activity_code IN ('rest','slow_walk','fast_walk','sit_stand','carry_swing','stairs','soft_surface_drop','sudden_direction_change','safe_fall_test')),
    CONSTRAINT chk_device_sync_status CHECK (status IN ('CFG_READY','CFG_OK','CFG_ERR')),
    CONSTRAINT chk_device_sync_confirmed CHECK ((status = 'CFG_OK') = (confirmed_at IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

START TRANSACTION;
INSERT INTO profile_thresholds (profile_id,user_id,hr_critical_low_bpm,hr_warning_low_bpm,hr_warning_high_bpm,hr_critical_high_bpm,spo2_critical_low_percent,spo2_warning_low_percent,gsr_warning_delta_pct,gsr_high_delta_pct,is_enabled,activity_code,config_version,created_at,updated_at)
SELECT p.id,p.user_id,t.hr_critical_low_bpm,t.hr_warning_low_bpm,t.hr_warning_high_bpm,t.hr_critical_high_bpm,t.spo2_critical_low_percent,t.spo2_warning_low_percent,t.gsr_warning_delta_pct,t.gsr_high_delta_pct,COALESCE(t.is_enabled,0),COALESCE(d.active_activity_code,'rest'),COALESCE(t.config_version,1),COALESCE(t.created_at,p.created_at),COALESCE(t.updated_at,p.updated_at)
FROM profiles p LEFT JOIN thresholds t ON t.user_id = p.user_id LEFT JOIN devices d ON d.profile_id = p.id AND d.user_id = p.user_id
WHERE p.deleted_at IS NULL;
INSERT INTO profile_fall_thresholds (profile_id,activity_code,freefall_threshold_mps2,impact_threshold_mps2,still_std_threshold_mps2,still_duration_ms,config_version,created_at,updated_at)
SELECT pt.profile_id,f.activity_code,f.freefall_threshold_mps2,f.impact_threshold_mps2,f.still_std_threshold_mps2,f.still_duration_ms,f.config_version,f.created_at,f.updated_at
FROM profile_thresholds pt JOIN fall_thresholds f ON f.user_id = pt.user_id;
-- Eksik aktivite satırlarında firmware varsayılanı; mevcut satır asla değiştirilmez.
INSERT IGNORE INTO profile_fall_thresholds (profile_id,activity_code,freefall_threshold_mps2,impact_threshold_mps2,still_std_threshold_mps2,still_duration_ms,config_version)
SELECT pt.profile_id,a.code,3.0,18.0,1.4,1000,pt.config_version FROM profile_thresholds pt CROSS JOIN (
SELECT 'rest' AS code UNION ALL SELECT 'slow_walk' AS code UNION ALL SELECT 'fast_walk' AS code UNION ALL SELECT 'sit_stand' AS code UNION ALL SELECT 'carry_swing' AS code UNION ALL SELECT 'stairs' AS code UNION ALL SELECT 'soft_surface_drop' AS code UNION ALL SELECT 'sudden_direction_change' AS code UNION ALL SELECT 'safe_fall_test' AS code
) a;
-- Eski heartbeat sürüm beyanları, yeni CFG_OK kanıtı yerine geçmez.
UPDATE devices SET applied_config_version = NULL, updated_at = updated_at;
INSERT INTO schema_migrations (version) VALUES ('009_profile_thresholds_sync');
COMMIT;
