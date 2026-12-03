-- ULGEN 011: Yapılandırılmış push, tercihler, token kuşakları ve deneme günlüğü (v1.12).
-- 010 sonrası, bir kez; uygulama yazmalarını durdurun ve yedek alın. DDL otomatik commit yapar.
SET NAMES utf8mb4;
SET time_zone = '+00:00';
ALTER TABLE notifications
    DROP CHECK chk_notifications_type,
    MODIFY COLUMN type VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    ADD COLUMN delivery_stage VARCHAR(9) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN event_type VARCHAR(32) NULL,
    ADD COLUMN severity VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN expires_at DATETIME(3) NULL,
    ADD COLUMN next_attempt_at DATETIME(3) NULL,
    ADD COLUMN attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
    ADD COLUMN last_error_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN last_error_at DATETIME(3) NULL,
    ADD COLUMN created_at DATETIME(3) NULL DEFAULT NULL,
    ADD COLUMN updated_at DATETIME(3) NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP(3),
    ADD COLUMN recipient_key VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin
        GENERATED ALWAYS AS (IF(recipient_user_id IS NOT NULL,CONCAT('u:',recipient_user_id),CONCAT('c:',recipient_contact_id))) STORED,
    ADD COLUMN dedup_slot TINYINT UNSIGNED NULL DEFAULT 1;

CREATE TEMPORARY TABLE notification_backfill AS
SELECT n.id,n.type old_stage,e.event_type,e.created_at event_created_at,e.deadline_at
FROM notifications n JOIN events e ON e.id=n.event_id;
UPDATE notifications n JOIN notification_backfill b ON b.id=n.id SET
    n.delivery_stage=b.old_stage,n.event_type=b.event_type,n.severity='critical',
    n.type=CASE WHEN b.event_type='manual_sos' THEN 'sos' WHEN b.event_type='fall' THEN 'fall' ELSE 'critical' END,
    n.expires_at=CASE WHEN b.old_stage='countdown' THEN b.deadline_at ELSE DATE_ADD(b.event_created_at,INTERVAL 1 HOUR) END,
    n.updated_at=n.updated_at;
DROP TEMPORARY TABLE notification_backfill;

UPDATE notifications SET status='failed',last_error_code='LEGACY_DELIVERY_UNKNOWN',last_error_at=UTC_TIMESTAMP(3),updated_at=updated_at WHERE status='sending';

CREATE TEMPORARY TABLE duplicate_notifications AS
SELECT id FROM (SELECT id,ROW_NUMBER() OVER (PARTITION BY event_id,recipient_key,delivery_stage,channel ORDER BY id) n FROM notifications) ranked WHERE n>1;
UPDATE notifications n JOIN duplicate_notifications d ON d.id=n.id
SET n.dedup_slot=NULL,n.status=IF(n.status IN ('queued','sending'),'cancelled',n.status),n.updated_at=n.updated_at;
DROP TEMPORARY TABLE duplicate_notifications;

-- Yetkisiz/eski SMS veya kapanmış/süresi geçmiş kuyruk yeni push işçisine taşınmaz; geçmiş silinmez.
UPDATE notifications n JOIN events e ON e.id=n.event_id
LEFT JOIN users r ON r.id=n.recipient_user_id
SET n.status='cancelled',n.updated_at=n.updated_at
WHERE n.status IN ('queued','sending') AND (
    n.channel <> 'push' OR n.expires_at IS NULL OR n.expires_at <= UTC_TIMESTAMP(3) OR e.status IN ('cancelled','resolved') OR r.id IS NULL OR r.is_active=0
    OR (n.recipient_user_id <> e.user_id AND (
        e.is_test=1 OR e.profile_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM profiles p JOIN access_permissions a ON a.profile_id=p.id AND a.owner_id=p.user_id
            WHERE p.id=e.profile_id AND p.user_id=e.user_id AND p.deleted_at IS NULL
                AND a.viewer_id=n.recipient_user_id AND a.status='accepted' AND a.revoked_at IS NULL
        )
    ))
);
ALTER TABLE notifications
    MODIFY COLUMN delivery_stage VARCHAR(9) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    MODIFY COLUMN event_type VARCHAR(32) NOT NULL,
    MODIFY COLUMN severity VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    ADD UNIQUE KEY uq_notification_event_recipient_stage (event_id,recipient_key,delivery_stage,channel,dedup_slot),
    ADD INDEX idx_notification_dispatch (channel,status,next_attempt_at),
    ADD CONSTRAINT chk_notification_category CHECK (type IN ('sos','fall','critical','warning')),
    ADD CONSTRAINT chk_notification_stage CHECK (delivery_stage IN ('countdown','emergency','warning')),
    ADD CONSTRAINT chk_notification_severity CHECK (severity IN ('warning','critical')),
    ADD CONSTRAINT chk_notification_event_type CHECK (event_type IN ('fall','manual_sos','high_heart_rate','low_heart_rate','low_spo2','high_stress')),
    ADD CONSTRAINT chk_notification_category_matches CHECK (type=CASE WHEN event_type='manual_sos' THEN 'sos' WHEN event_type='fall' THEN 'fall' WHEN severity='warning' THEN 'warning' ELSE 'critical' END),
    ADD CONSTRAINT chk_notification_stage_severity CHECK ((delivery_stage='warning' AND severity='warning') OR (delivery_stage IN ('countdown','emergency') AND severity='critical')),
    ADD CONSTRAINT chk_notification_dedup CHECK (dedup_slot IS NULL OR dedup_slot=1);

CREATE TABLE notification_preferences (
    user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
    push_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    sos_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    fall_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    critical_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    warning_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    sound_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    vibration_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_notification_preferences_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
    CONSTRAINT chk_notification_preference_flags CHECK (push_enabled IN (0,1) AND sos_enabled IN (0,1) AND fall_enabled IN (0,1) AND critical_enabled IN (0,1) AND warning_enabled IN (0,1) AND sound_enabled IN (0,1) AND vibration_enabled IN (0,1))
) ENGINE=InnoDB;

ALTER TABLE push_tokens
    MODIFY COLUMN token TEXT NULL,
    MODIFY COLUMN token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN token_version INT UNSIGNED NOT NULL DEFAULT 1,
    ADD COLUMN invalidated_at DATETIME(3) NULL,
    ADD COLUMN last_error_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD CONSTRAINT chk_push_token_version CHECK (token_version>=1),
    ADD CONSTRAINT chk_active_push_token_present CHECK (is_active=0 OR (token IS NOT NULL AND token_hash IS NOT NULL AND CHAR_LENGTH(TRIM(token))>0));

CREATE TABLE push_deliveries (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    notification_id BIGINT UNSIGNED NOT NULL,
    push_token_id BIGINT UNSIGNED NOT NULL,
    recipient_user_id BIGINT UNSIGNED NOT NULL,
    token_version INT UNSIGNED NOT NULL,
    token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    platform VARCHAR(7) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    status VARCHAR(9) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'queued',
    attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
    claim_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
    claimed_at DATETIME(3) NULL,
    next_attempt_at DATETIME(3) NULL,
    last_attempt_at DATETIME(3) NULL,
    invalid_token BOOLEAN NOT NULL DEFAULT FALSE,
    last_error_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    provider_message_id VARCHAR(255) NULL,
    sent_at DATETIME(3) NULL,
    UNIQUE KEY uq_push_notification_installation (notification_id,push_token_id),
    CONSTRAINT fk_push_delivery_notification FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE RESTRICT,
    CONSTRAINT fk_push_delivery_token FOREIGN KEY (push_token_id) REFERENCES push_tokens(id) ON DELETE RESTRICT,
    CONSTRAINT fk_push_delivery_recipient FOREIGN KEY (recipient_user_id) REFERENCES users(id) ON DELETE RESTRICT,
    CONSTRAINT chk_push_delivery_invalid CHECK (invalid_token IN (0,1)),
    CONSTRAINT chk_push_delivery_platform CHECK (platform IN ('android','ios')),
    CONSTRAINT chk_push_delivery_status CHECK (status IN ('queued','sending','sent','failed','cancelled'))
) ENGINE=InnoDB;

CREATE TABLE push_attempts (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    delivery_id BIGINT UNSIGNED NOT NULL,
    claim_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    token_version INT UNSIGNED NOT NULL,
    attempt_no INT UNSIGNED NOT NULL,
    status VARCHAR(9) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    error_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    provider_message_id VARCHAR(255) NULL,
    started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    completed_at DATETIME(3) NULL,
    UNIQUE KEY uq_push_attempt_claim (claim_id),
    CONSTRAINT fk_push_attempt_delivery FOREIGN KEY (delivery_id) REFERENCES push_deliveries(id) ON DELETE RESTRICT,
    CONSTRAINT chk_push_attempt_status CHECK (status IN ('sending','sent','retry','failed','cancelled','unknown'))
) ENGINE=InnoDB;
INSERT INTO schema_migrations (version) VALUES ('011_push_notifications');
