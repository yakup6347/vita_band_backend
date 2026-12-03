-- ULGEN v2 -> v2.1 (API sözleşmesi v1.2 için ek alanlar)
-- Önkoşul: 002_activity_thresholds_and_telemetry.sql uygulanmış v2 veritabanı
--          veya boş kurulumda database/schema.sql (v2).
-- Mevcut veritabanına YALNIZCA BİR KEZ uygulayın; önce doğru veritabanını USE ile seçin.
-- Tablo/kolon/veri silinmez. DDL otomatik commit yapar; hata olursa durun, yeniden çalıştırmayın.
--
-- Eklenenler:
--   devices.active_activity_code   : Telefonun cihaza en son yazdığı aktivite modu (BLE ACT)
--   devices.applied_config_version : Cihazın CFG_OK ile onayladığı ayar sürümü
--   events.activity_code           : Olay anındaki aktivite modu
--   events.is_test                 : safe_fall_test sırasında oluşan olay; acil kişilere bildirim gitmez
--   events.countdown_seconds >= 0  : manual_sos geri sayımsız (0) kaydedilebilsin
--
-- Anlam değişikliği (VERİ GÜNCELLER):
--   devices.is_active v1'de "çevrimiçi" anlamındaydı (heartbeat ile TRUE olurdu, yeni cihaz FALSE başlardı).
--   API v1.2'de "cihaz kaydı kullanımda" anlamındadır; çevrimiçi bilgisi last_seen_at'ten hesaplanır.
--   v1'de cihaz pasifleştirme işlemi olmadığından mevcut tüm cihazlar kayıtlı kabul edilir ve TRUE yapılır.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

UPDATE devices SET is_active = TRUE WHERE is_active = FALSE;

ALTER TABLE devices
    ADD COLUMN active_activity_code VARCHAR(32) CHARACTER SET utf8mb4
        COLLATE utf8mb4_0900_as_cs NULL,
    ADD COLUMN applied_config_version INT UNSIGNED NULL,
    ADD CONSTRAINT chk_devices_v21_activity CHECK (
        active_activity_code IN (
            'rest', 'slow_walk', 'fast_walk', 'sit_stand',
            'carry_swing', 'stairs', 'soft_surface_drop',
            'sudden_direction_change', 'safe_fall_test'
        )
    ),
    ADD CONSTRAINT chk_devices_v21_config_version CHECK (applied_config_version >= 1);

ALTER TABLE events
    ADD COLUMN activity_code VARCHAR(32) CHARACTER SET utf8mb4
        COLLATE utf8mb4_0900_as_cs NULL,
    ADD COLUMN is_test BOOLEAN NOT NULL DEFAULT FALSE,
    ADD CONSTRAINT chk_events_v21_activity CHECK (
        activity_code IN (
            'rest', 'slow_walk', 'fast_walk', 'sit_stand',
            'carry_swing', 'stairs', 'soft_surface_drop',
            'sudden_direction_change', 'safe_fall_test'
        )
    ),
    ADD CONSTRAINT chk_events_v21_is_test CHECK (is_test IN (0, 1)),
    DROP CHECK chk_events_countdown,
    ADD CONSTRAINT chk_events_countdown CHECK (countdown_seconds >= 0),
    ADD INDEX idx_events_user_type_status (user_id, event_type, status);
