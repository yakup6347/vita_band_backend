-- ULGEN v1 -> v2. Mevcut v1 veritabanina YALNIZCA BIR KEZ uygulayin.
-- Once dogru veritabanini USE ile secin; bu dosya veritabani adi dayatmaz.
-- Bos veritabani icin bunun yerine schema.sql kullanin; ikisini birlikte calistirmayin.
-- preflight.sql sonucunu kontrol edin ve guncel yedek alin.
-- Tablo/kolon/veri silinmez. DROP CHECK sadece mevcut kurali degistirir.
-- DDL otomatik commit yapar; butun dosya tek transaction degildir.
-- Hata olursa durun, yeniden calistirmayin; kismi uygulanan adimlari inceleyin.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- Kaynak adim: 002_01_thresholds_test.sql
ALTER TABLE thresholds
    ADD COLUMN hr_critical_low_bpm DECIMAL(6,2) NULL,
    ADD COLUMN hr_warning_low_bpm DECIMAL(6,2) NULL,
    ADD COLUMN hr_warning_high_bpm DECIMAL(6,2) NULL,
    ADD COLUMN hr_critical_high_bpm DECIMAL(6,2) NULL,
    ADD COLUMN spo2_critical_low_percent DECIMAL(5,2) NULL,
    ADD COLUMN spo2_warning_low_percent DECIMAL(5,2) NULL,
    ADD COLUMN gsr_warning_delta_pct DECIMAL(7,2) NULL,
    ADD COLUMN gsr_high_delta_pct DECIMAL(7,2) NULL,
    ADD COLUMN config_version INT UNSIGNED NOT NULL DEFAULT 1,
    ADD CONSTRAINT chk_thresholds_v2_hr_positive CHECK (
        hr_critical_low_bpm > 0 AND hr_warning_low_bpm > 0
        AND hr_warning_high_bpm > 0 AND hr_critical_high_bpm > 0
    ),
    ADD CONSTRAINT chk_thresholds_v2_hr_order CHECK (
        hr_critical_low_bpm < hr_warning_low_bpm
        AND hr_warning_low_bpm < hr_warning_high_bpm
        AND hr_warning_high_bpm < hr_critical_high_bpm
    ),
    ADD CONSTRAINT chk_thresholds_v2_spo2 CHECK (
        spo2_critical_low_percent BETWEEN 0 AND 100
        AND spo2_warning_low_percent BETWEEN 0 AND 100
        AND spo2_critical_low_percent < spo2_warning_low_percent
    ),
    ADD CONSTRAINT chk_thresholds_v2_gsr CHECK (
        gsr_warning_delta_pct >= 0
        AND gsr_high_delta_pct > gsr_warning_delta_pct
    ),
    ADD CONSTRAINT chk_thresholds_v2_version CHECK (config_version >= 1),
    ADD CONSTRAINT chk_thresholds_v2_enabled_complete CHECK (
        is_enabled = 0 OR (
            hr_critical_low_bpm IS NOT NULL
            AND hr_warning_low_bpm IS NOT NULL
            AND hr_warning_high_bpm IS NOT NULL
            AND hr_critical_high_bpm IS NOT NULL
            AND spo2_critical_low_percent IS NOT NULL
            AND spo2_warning_low_percent IS NOT NULL
            AND gsr_warning_delta_pct IS NOT NULL
            AND gsr_high_delta_pct IS NOT NULL
        )
    );

-- Kaynak adim: 002_02_fall_thresholds_test.sql
CREATE TABLE fall_thresholds (
    user_id BIGINT UNSIGNED NOT NULL,
    activity_code VARCHAR(32) CHARACTER SET utf8mb4
        COLLATE utf8mb4_0900_as_cs NOT NULL,
    freefall_threshold_mps2 DECIMAL(10,4) NOT NULL,
    impact_threshold_mps2 DECIMAL(10,4) NOT NULL,
    still_std_threshold_mps2 DECIMAL(10,4) NOT NULL,
    still_duration_ms INT UNSIGNED NOT NULL,
    config_version INT UNSIGNED NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
        ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (user_id, activity_code),
    CONSTRAINT fk_fall_thresholds_user FOREIGN KEY (user_id)
        REFERENCES users(id) ON DELETE RESTRICT,
    CONSTRAINT chk_fall_thresholds_activity CHECK (
        activity_code IN (
            'rest', 'slow_walk', 'fast_walk', 'sit_stand',
            'carry_swing', 'stairs', 'soft_surface_drop',
            'sudden_direction_change', 'safe_fall_test'
        )
    ),
    CONSTRAINT chk_fall_thresholds_accel CHECK (
        freefall_threshold_mps2 > 0
        AND impact_threshold_mps2 > freefall_threshold_mps2
        AND still_std_threshold_mps2 > 0
    ),
    CONSTRAINT chk_fall_thresholds_duration CHECK (
        still_duration_ms BETWEEN 1 AND 60000
    ),
    CONSTRAINT chk_fall_thresholds_version CHECK (config_version >= 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Kaynak adim: 002_03_measurements_test.sql
ALTER TABLE measurements
    ADD COLUMN gsr_change_pct DECIMAL(7,2) NULL,
    ADD COLUMN gsr_baseline_valid BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN fall_candidate BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN severity_level TINYINT UNSIGNED NULL,
    ADD COLUMN activity_code VARCHAR(32) CHARACTER SET utf8mb4
        COLLATE utf8mb4_0900_as_cs NULL,
    ADD COLUMN config_version INT UNSIGNED NULL,
    DROP CHECK chk_measurements_valid_values,
    ADD CONSTRAINT chk_measurements_valid_values CHECK (
        (heart_rate_valid = 0 OR heart_rate_bpm IS NOT NULL)
        AND (spo2_valid = 0 OR spo2_percent IS NOT NULL)
        AND (gsr_valid = 0 OR gsr_raw IS NOT NULL
            OR (gsr_change_pct IS NOT NULL AND gsr_baseline_valid = 1))
        AND (stress_valid = 0 OR stress_index IS NOT NULL)
    ),
    ADD CONSTRAINT chk_measurements_v2_hr CHECK (
        (heart_rate_bpm IS NULL OR heart_rate_bpm > 0)
        AND (heart_rate_valid = 1 OR heart_rate_bpm IS NULL)
    ),
    ADD CONSTRAINT chk_measurements_v2_spo2_validity CHECK (
        spo2_valid = 1 OR spo2_percent IS NULL
    ),
    ADD CONSTRAINT chk_measurements_v2_flags CHECK (
        gsr_baseline_valid IN (0, 1) AND fall_candidate IN (0, 1)
    ),
    ADD CONSTRAINT chk_measurements_v2_gsr_change CHECK (
        gsr_change_pct IS NULL OR (gsr_baseline_valid = 1 AND gsr_valid = 1)
    ),
    ADD CONSTRAINT chk_measurements_v2_severity CHECK (
        severity_level IN (0, 1, 2)
    ),
    ADD CONSTRAINT chk_measurements_v2_activity CHECK (
        activity_code IN (
            'rest', 'slow_walk', 'fast_walk', 'sit_stand',
            'carry_swing', 'stairs', 'soft_surface_drop',
            'sudden_direction_change', 'safe_fall_test'
        )
    ),
    ADD CONSTRAINT chk_measurements_v2_version CHECK (config_version >= 1);

-- Kaynak adim: 002_04_events_manual_sos_test.sql
ALTER TABLE events
    DROP CHECK chk_events_type,
    ADD CONSTRAINT chk_events_type CHECK (
        event_type IN (
            'fall', 'high_heart_rate', 'low_heart_rate',
            'low_spo2', 'high_stress', 'manual_sos'
        )
    );

-- Kaynak adim: 002_05_event_relationships_test.sql
ALTER TABLE devices
    ADD CONSTRAINT uq_devices_id_user UNIQUE (id, user_id);

ALTER TABLE measurements
    ADD CONSTRAINT uq_measurements_id_device UNIQUE (id, device_id);

ALTER TABLE events
    ADD INDEX idx_events_device_user (device_id, user_id),
    ADD INDEX idx_events_measurement_device (measurement_id, device_id),
    ADD CONSTRAINT fk_events_device_owner
        FOREIGN KEY (device_id, user_id)
        REFERENCES devices (id, user_id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    ADD CONSTRAINT fk_events_measurement_device
        FOREIGN KEY (measurement_id, device_id)
        REFERENCES measurements (id, device_id)
        ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Kaynak adim: 002_06_acceleration_test.sql
ALTER TABLE measurements
    ADD COLUMN accel_x_mps2 DECIMAL(10,4) NULL,
    ADD COLUMN accel_y_mps2 DECIMAL(10,4) NULL,
    ADD COLUMN accel_z_mps2 DECIMAL(10,4) NULL,
    ADD COLUMN accel_magnitude_mps2 DECIMAL(10,4) NULL,
    ADD CONSTRAINT chk_measurements_v2_accel_magnitude CHECK (
        accel_magnitude_mps2 >= 0
    );
