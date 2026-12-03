-- ULGEN 007: Ölçüm veri modelinin genişletilmesi (v1.7)
-- Önkoşul: 006_device_profiles.sql uygulanmış veritabanı. YALNIZCA BİR KEZ uygulayın.
-- Tablo/kolon/veri silinmez. DDL otomatik commit yapar; hata olursa durun, yeniden çalıştırmayın.
--
-- Eklenenler ve değişiklikler:
--   measurements.fall_detected : Kesinleşmiş düşme tespiti (NULL = gönderilmedi/bilinmiyor, 0/1)
--   measurements.impact_g      : Darbe büyüklüğü (g cinsinden, NULL = gönderilmedi/bilinmiyor, >= 0)
--   measurements.movement      : NOT NULL DEFAULT 'unknown' yerine NULL DEFAULT NULL yapıldı;
--                                böylece gönderilmeyen hareket için yapay 'unknown' uydurulmaz.
--   Ek CHECK kısıtları         : gsr_raw, stress_index, fall_detected, impact_g ve movement tutarlılığı.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE measurements
    ADD COLUMN fall_detected BOOLEAN NULL,
    ADD COLUMN impact_g DECIMAL(10,4) NULL,
    MODIFY COLUMN movement VARCHAR(32) NULL DEFAULT NULL,
    ADD CONSTRAINT chk_measurements_fall_detected CHECK (fall_detected IS NULL OR fall_detected IN (0, 1)),
    ADD CONSTRAINT chk_measurements_impact_g CHECK (impact_g IS NULL OR impact_g >= 0),
    ADD CONSTRAINT chk_measurements_gsr_raw_validity CHECK (gsr_raw IS NULL OR gsr_valid = 1),
    ADD CONSTRAINT chk_measurements_stress_validity CHECK (
        stress_index IS NULL OR (stress_index >= 0 AND stress_valid = 1)
    ),
    ADD CONSTRAINT chk_measurements_movement_nonempty CHECK (
        movement IS NULL OR CHAR_LENGTH(TRIM(movement)) > 0
    );

INSERT INTO schema_migrations (version) VALUES ('007_measurement_extended_fields');
