-- ULGEN 010: Olay önem seviyesi, koşul dönemleri ve kalıcı tekrar anahtarları (v1.10).
-- 009 sonrası, yalnızca bir kez. Yazma trafiğini durdurun ve yedek alın; DDL otomatik commit yapar.
SET NAMES utf8mb4;
SET time_zone = '+00:00';
ALTER TABLE events
    MODIFY COLUMN event_key VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
    ADD COLUMN severity VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'critical',
    ADD COLUMN description VARCHAR(500) NULL,
    ADD COLUMN last_detected_at DATETIME(3) NULL,
    ADD COLUMN condition_cleared_at DATETIME(3) NULL,
    MODIFY COLUMN deadline_at DATETIME(3) NULL,
    ADD CONSTRAINT uq_events_id_owner UNIQUE (id,user_id),
    ADD INDEX idx_events_profile_type_time (profile_id,event_type,detected_at),
    ADD CONSTRAINT chk_events_severity CHECK (severity IN ('warning','critical')),
    ADD CONSTRAINT chk_events_warning_timer CHECK (
        (severity = 'warning' AND countdown_seconds = 0 AND deadline_at IS NULL)
        OR (severity = 'critical' AND deadline_at IS NOT NULL)
    );

CREATE TABLE event_conditions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id BIGINT UNSIGNED NOT NULL,
    device_id BIGINT UNSIGNED NOT NULL,
    profile_id BIGINT UNSIGNED NULL,
    scope_key VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin
        GENERATED ALWAYS AS (IF(profile_id IS NULL,CONCAT('d:',device_id),CONCAT('p:',profile_id))) STORED,
    event_type VARCHAR(32) NOT NULL,
    is_test BOOLEAN NOT NULL,
    event_id BIGINT UNSIGNED NULL,
    last_observed_at DATETIME(3) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_event_condition (scope_key,event_type,is_test),
    CONSTRAINT fk_event_condition_device FOREIGN KEY (device_id,user_id) REFERENCES devices(id,user_id) ON DELETE RESTRICT,
    CONSTRAINT fk_event_condition_profile FOREIGN KEY (profile_id,user_id) REFERENCES profiles(id,user_id) ON DELETE RESTRICT,
    CONSTRAINT fk_event_condition_event FOREIGN KEY (event_id,user_id) REFERENCES events(id,user_id) ON DELETE RESTRICT,
    CONSTRAINT chk_event_condition_test CHECK (is_test IN (0,1)),
    CONSTRAINT chk_event_condition_type CHECK (event_type IN ('fall','manual_sos','high_heart_rate','low_heart_rate','low_spo2','high_stress'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE event_ingestions (
    device_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    event_key VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL,
    event_id BIGINT UNSIGNED NOT NULL,
    source VARCHAR(6) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    payload_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    PRIMARY KEY (device_id,event_key),
    CONSTRAINT fk_event_ingestion_device FOREIGN KEY (device_id,user_id) REFERENCES devices(id,user_id) ON DELETE RESTRICT,
    CONSTRAINT fk_event_ingestion_event FOREIGN KEY (event_id,user_id) REFERENCES events(id,user_id) ON DELETE RESTRICT,
    CONSTRAINT chk_event_ingestion_source CHECK (source IN ('legacy','phone','server'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

START TRANSACTION;
-- Önceki backend yalnız kritik olay açıyordu. Bilinmeyen açıklama/koşul bitişi uydurulmaz.
UPDATE events SET last_detected_at = detected_at, updated_at = updated_at;
INSERT INTO event_ingestions (device_id,user_id,event_key,event_id,source,payload_hash)
SELECT device_id,user_id,event_key,id,'legacy',NULL FROM events;
-- Son bilinen dönem korunur; kapanmış olayın koşulunun bittiği varsayılmaz.
INSERT INTO event_conditions (user_id,device_id,profile_id,event_type,is_test,event_id,last_observed_at)
SELECT user_id,device_id,profile_id,event_type,is_test,id,last_detected_at FROM (
    SELECT e.*, ROW_NUMBER() OVER (
        PARTITION BY IF(profile_id IS NULL,CONCAT('d:',device_id),CONCAT('p:',profile_id)),event_type,is_test
        ORDER BY last_detected_at DESC,id DESC
    ) position FROM events e
) ranked WHERE position = 1;
INSERT INTO schema_migrations (version) VALUES ('010_event_lifecycle');
COMMIT;
