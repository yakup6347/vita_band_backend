-- ULGEN 012: Bileklik BLE bağlantı durumu, veri aktarım zamanı ve bağlantı olay günlüğü (v1.13).
-- 011 sonrası, yalnızca bir kez. Yazma trafiğini durdurun ve yedek alın; DDL otomatik commit yapar.
--
-- Mimari: ESP32 yalnızca BLE kullanır; durum bilgisini Flutter, kullanıcı JWT'siyle bildirir.
--   devices.ble_state                 : Telefonun bildirdiği en yeni BLE durumu (connected/disconnected), bilinmiyorsa NULL
--   devices.ble_state_changed_at      : Bu durumun telefondaki geçiş anı
--   devices.last_ble_connected_at     : En son BLE bağlantısının kurulduğu an (telefon saati)
--   devices.last_ble_disconnected_at  : En son BLE kesintisinin olduğu an (telefon saati)
--   devices.last_disconnect_reason    : En son kesintinin nedeni
--   devices.last_status_at            : Telefonun son durum/heartbeat bildiriminin sunucuya ulaştığı an
--   devices.last_data_received_at     : Sunucunun bu bileklikten son başarılı veri (ölçüm/olay) aldığı an
-- BLE bağlantısı (telefon ↔ bileklik) ile backend aktarımı (telefon → sunucu) ayrı alanlarda tutulur.
-- Geçmiş BLE durumu bilinmediği için uydurulmaz (NULL kalır). last_data_received_at, mevcut ölçümlerin
-- received_at değerinden doldurulur.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE devices
    ADD COLUMN ble_state VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN ble_state_changed_at DATETIME(3) NULL,
    ADD COLUMN last_ble_connected_at DATETIME(3) NULL,
    ADD COLUMN last_ble_disconnected_at DATETIME(3) NULL,
    ADD COLUMN last_disconnect_reason VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN last_status_at DATETIME(3) NULL,
    ADD COLUMN last_data_received_at DATETIME(3) NULL,
    ADD CONSTRAINT chk_devices_ble_state CHECK (ble_state IS NULL OR ble_state IN ('connected','disconnected')),
    ADD CONSTRAINT chk_devices_ble_state_time CHECK ((ble_state IS NULL) = (ble_state_changed_at IS NULL)),
    ADD CONSTRAINT chk_devices_disconnect_reason CHECK (last_disconnect_reason IS NULL OR last_disconnect_reason IN
        ('user_requested','bluetooth_off','link_lost','device_terminated','app_terminated','unknown'));

UPDATE devices d
JOIN (SELECT device_id, MAX(received_at) received FROM measurements GROUP BY device_id) m ON m.device_id = d.id
SET d.last_data_received_at = m.received, d.updated_at = d.updated_at;

CREATE TABLE device_connection_events (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    device_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    profile_id BIGINT UNSIGNED NULL,
    client_event_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    event_type VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    reason VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
    is_unexpected BOOLEAN NOT NULL,
    platform_code INT NULL,
    occurred_at DATETIME(3) NOT NULL,
    received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_connection_event_client (device_id, client_event_id),
    KEY idx_connection_event_device_time (device_id, occurred_at, id),
    KEY idx_connection_event_profile_time (profile_id, occurred_at),
    CONSTRAINT fk_connection_event_device_owner FOREIGN KEY (device_id, user_id)
        REFERENCES devices (id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_connection_event_profile_owner FOREIGN KEY (profile_id, user_id)
        REFERENCES profiles (id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT chk_connection_event_type CHECK (event_type IN ('connected','disconnected')),
    CONSTRAINT chk_connection_event_reason CHECK (
        (event_type = 'connected' AND reason IS NULL AND is_unexpected = 0)
        OR (event_type = 'disconnected'
            AND reason IN ('user_requested','bluetooth_off','link_lost','device_terminated','app_terminated','unknown')
            AND is_unexpected = (reason <> 'user_requested'))
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT INTO schema_migrations (version) VALUES ('012_device_connection_status');
