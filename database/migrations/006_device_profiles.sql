-- ULGEN 006: Bileklik–profil eşleştirme, profil aktarımı ve hesaplar arası sahiplik devri
-- Önkoşul: 005_profiles.sql uygulanmış veritabanı. YALNIZCA BİR KEZ uygulayın.
-- Tablo/kolon/veri silinmez. DDL otomatik commit yapar; hata olursa durun, yeniden çalıştırmayın.
--
-- SAHİPLİK DÖNEMİ MODELİ
--   v2'deki fk_events_device_owner (events.device_id, user_id → devices.id, user_id) ON UPDATE RESTRICT
--   olduğu için, olayı olan bir cihaz kaydının user_id'si değiştirilemez (ve değiştirilmemelidir: eski
--   sahibin olayları yeni sahibe geçerdi). Bu yüzden her sahiplik dönemi ayrı bir devices satırıdır:
--   başka hesaba devirde eski satır emekliye ayrılır (retired_at), yeni sahip için aynı device_code ile
--   yeni satır açılır. Eski ölçüm ve olaylar eski satırda/eski sahipte kalır.
--   device_code benzersizliği yalnızca emekli olmayan satırlar arasındadır (active_device_code).
SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- devices
--   profile_id : Bilekliğin şu an atandığı profil (NULL = atanmamış). Profil aynı kullanıcıya ait olmalı.
--   paired_at  : Mevcut atamanın başladığı an.
--   retired_at : Sahiplik başka hesaba devredildi; satır kalıcı olarak kapalı.
ALTER TABLE devices
    ADD COLUMN profile_id BIGINT UNSIGNED NULL,
    ADD COLUMN paired_at DATETIME(3) NULL,
    ADD COLUMN retired_at DATETIME(3) NULL,
    ADD COLUMN active_device_code VARCHAR(64)
        GENERATED ALWAYS AS (IF(retired_at IS NULL, device_code, NULL)) STORED,
    ADD INDEX idx_devices_code (device_code),
    ADD CONSTRAINT uq_devices_active_code UNIQUE (active_device_code),
    -- Eski genel benzersizlik yerine yalnızca aktif (emekli olmayan) kayıtlar arasında benzersizlik
    DROP INDEX uq_devices_code,
    -- Bir profile aynı anda en fazla bir bileklik (bir bileklik zaten tek profile sahip olabilir: tek sütun)
    ADD CONSTRAINT uq_devices_profile UNIQUE (profile_id),
    ADD CONSTRAINT fk_devices_profile_owner FOREIGN KEY (profile_id, user_id)
        REFERENCES profiles (id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    ADD CONSTRAINT chk_devices_pairing CHECK ((profile_id IS NULL) = (paired_at IS NULL)),
    ADD CONSTRAINT chk_devices_active_profile CHECK (is_active = 1 OR profile_id IS NULL),
    ADD CONSTRAINT chk_devices_retired CHECK (retired_at IS NULL OR is_active = 0);

-- Eşleştirme geçmişi: hangi bileklik hangi profile, hangi aralıkta atanmıştı
CREATE TABLE device_assignments (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    device_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    profile_id BIGINT UNSIGNED NOT NULL,
    assigned_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    unassigned_at DATETIME(3) NULL,
    unassign_reason VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
    open_device_id BIGINT UNSIGNED GENERATED ALWAYS AS (IF(unassigned_at IS NULL, device_id, NULL)) STORED,
    open_profile_id BIGINT UNSIGNED GENERATED ALWAYS AS (IF(unassigned_at IS NULL, profile_id, NULL)) STORED,

    PRIMARY KEY (id),
    CONSTRAINT uq_device_assignments_open_device UNIQUE (open_device_id),
    CONSTRAINT uq_device_assignments_open_profile UNIQUE (open_profile_id),
    INDEX idx_device_assignments_device (device_id, assigned_at),
    INDEX idx_device_assignments_profile (profile_id, assigned_at),

    CONSTRAINT fk_device_assignments_device FOREIGN KEY (device_id, user_id)
        REFERENCES devices (id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_device_assignments_profile FOREIGN KEY (profile_id, user_id)
        REFERENCES profiles (id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT,

    CONSTRAINT chk_device_assignments_closed CHECK (
        (unassigned_at IS NULL AND unassign_reason IS NULL)
        OR (unassigned_at IS NOT NULL AND unassign_reason IN (
            'unpaired', 'moved', 'device_deactivated', 'profile_deleted', 'ownership_transferred'
        ))
    ),
    CONSTRAINT chk_device_assignments_order CHECK (unassigned_at IS NULL OR unassigned_at >= assigned_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Hesaplar arası sahiplik devri: gönderen şifresini doğrular, tek kullanımlık kod alır;
-- yalnızca to_email adresine sahip hesap bu kodla kabul edebilir. Kod yalnızca hash olarak saklanır.
CREATE TABLE device_transfers (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    device_id BIGINT UNSIGNED NOT NULL,
    from_user_id BIGINT UNSIGNED NOT NULL,
    to_email VARCHAR(254) NOT NULL,
    code_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'pending',
    failed_attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    expires_at DATETIME(3) NOT NULL,
    completed_at DATETIME(3) NULL,
    to_user_id BIGINT UNSIGNED NULL,
    new_device_id BIGINT UNSIGNED NULL,
    pending_device_id BIGINT UNSIGNED GENERATED ALWAYS AS (IF(status = 'pending', device_id, NULL)) STORED,

    PRIMARY KEY (id),
    -- Bir bileklik için aynı anda en fazla bir bekleyen devir
    CONSTRAINT uq_device_transfers_pending UNIQUE (pending_device_id),
    INDEX idx_device_transfers_device (device_id, created_at),

    CONSTRAINT fk_device_transfers_device FOREIGN KEY (device_id, from_user_id)
        REFERENCES devices (id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_device_transfers_to_user FOREIGN KEY (to_user_id) REFERENCES users (id) ON DELETE RESTRICT,
    CONSTRAINT fk_device_transfers_new_device FOREIGN KEY (new_device_id, to_user_id)
        REFERENCES devices (id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT,

    CONSTRAINT chk_device_transfers_status CHECK (status IN ('pending', 'accepted', 'cancelled', 'expired', 'failed')),
    CONSTRAINT chk_device_transfers_hash CHECK (CHAR_LENGTH(code_hash) = 64 AND code_hash NOT REGEXP '[^0-9a-f]'),
    CONSTRAINT chk_device_transfers_completed CHECK ((status = 'pending') = (completed_at IS NULL)),
    CONSTRAINT chk_device_transfers_accepted CHECK (
        (status = 'accepted') = (to_user_id IS NOT NULL AND new_device_id IS NOT NULL AND completed_at IS NOT NULL)
    ),
    CONSTRAINT chk_device_transfers_distinct_users CHECK (to_user_id IS NULL OR to_user_id <> from_user_id),
    CONSTRAINT chk_device_transfers_distinct_devices CHECK (new_device_id IS NULL OR new_device_id <> device_id),
    CONSTRAINT chk_device_transfers_attempts CHECK (failed_attempts <= 5)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Ölçüm hangi profile ait: kayıt anında bilekliğin atandığı profil yazılır ve sonradan DEĞİŞMEZ.
-- Bileklik başka profile aktarılsa da eski ölçümler eski profilde kalır. NULL = atanmamış bileklikten.
ALTER TABLE measurements
    ADD COLUMN profile_id BIGINT UNSIGNED NULL,
    ADD INDEX idx_measurements_profile_time (profile_id, measured_at),
    ADD CONSTRAINT fk_measurements_profile FOREIGN KEY (profile_id) REFERENCES profiles (id) ON DELETE RESTRICT;

INSERT INTO schema_migrations (version) VALUES ('006_device_profiles');
