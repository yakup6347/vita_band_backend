-- ULGEN 013: Hesap silme, uygulama sürüm kontrolü ve destek talepleri (v1.14).
-- 012 sonrası, yalnızca bir kez. Yazma trafiğini durdurun ve yedek alın; DDL otomatik commit yapar.
--
--   users.deleted_at       : Hesabın silindiği an. Kimlik bilgileri aynı transaction'da anonimleştirilir, hesap pasifleşir.
--   users.data_purged_at   : Sağlık ve kişisel verilerin kalıcı temizliğinin bittiği an (workers/account.purge.js).
--   app_versions           : Platform başına minimum desteklenen ve en güncel uygulama sürümü.
--   support_tickets        : Destek talepleri; teknik hata kodu ve uygulama sürümü eklenebilir.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE users
    ADD COLUMN deleted_at DATETIME(3) NULL,
    ADD COLUMN data_purged_at DATETIME(3) NULL,
    ADD INDEX idx_users_purge (deleted_at, data_purged_at),
    ADD CONSTRAINT chk_users_deleted_inactive CHECK (deleted_at IS NULL OR is_active = 0),
    ADD CONSTRAINT chk_users_purge_order CHECK (data_purged_at IS NULL OR deleted_at IS NOT NULL);

ALTER TABLE refresh_tokens
    DROP CHECK chk_refresh_tokens_revoked,
    ADD CONSTRAINT chk_refresh_tokens_revoked CHECK (
        (revoked_at IS NULL AND revoke_reason IS NULL)
        OR (revoked_at IS NOT NULL AND revoke_reason IN
            ('rotated','logout','logout_all','reuse_detected','password_reset','account_inactive','stale_version','account_deleted'))
    );

ALTER TABLE device_assignments
    DROP CHECK chk_device_assignments_closed,
    ADD CONSTRAINT chk_device_assignments_closed CHECK (
        (unassigned_at IS NULL AND unassign_reason IS NULL)
        OR (unassigned_at IS NOT NULL AND unassign_reason IN
            ('unpaired','moved','device_deactivated','profile_deleted','ownership_transferred','account_deleted'))
    );

CREATE TABLE app_versions (
    platform VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    minimum_version VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    latest_version VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    store_url VARCHAR(500) NULL,
    message VARCHAR(500) NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT chk_app_versions_platform CHECK (platform IN ('android','ios')),
    CONSTRAINT chk_app_versions_minimum CHECK (REGEXP_LIKE(minimum_version, '^[0-9]{1,4}[.][0-9]{1,4}[.][0-9]{1,4}$')),
    CONSTRAINT chk_app_versions_latest CHECK (REGEXP_LIKE(latest_version, '^[0-9]{1,4}[.][0-9]{1,4}[.][0-9]{1,4}$')),
    CONSTRAINT chk_app_versions_store_url CHECK (store_url IS NULL OR store_url LIKE 'https://%')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT INTO app_versions (platform, minimum_version, latest_version) VALUES ('android','1.0.0','1.0.0'), ('ios','1.0.0','1.0.0');

CREATE TABLE support_tickets (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    category VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    subject VARCHAR(150) NOT NULL,
    message TEXT NOT NULL,
    error_code VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    app_version VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
    platform VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NULL,
    os_version VARCHAR(50) NULL,
    device_model VARCHAR(100) NULL,
    status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'open',
    content_deleted_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    KEY idx_support_tickets_user_time (user_id, created_at),
    KEY idx_support_tickets_status_time (status, created_at),
    CONSTRAINT fk_support_tickets_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT,
    CONSTRAINT chk_support_tickets_category CHECK (category IN
        ('bug','account','device','measurement','notification','feature_request','other')),
    CONSTRAINT chk_support_tickets_status CHECK (status IN ('open','in_progress','resolved','closed')),
    CONSTRAINT chk_support_tickets_platform CHECK (platform IS NULL OR platform IN ('android','ios')),
    CONSTRAINT chk_support_tickets_error_code CHECK (error_code IS NULL OR REGEXP_LIKE(error_code, '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$', 'c')),
    CONSTRAINT chk_support_tickets_app_version CHECK (app_version IS NULL OR REGEXP_LIKE(app_version, '^[0-9]{1,4}[.][0-9]{1,4}[.][0-9]{1,4}([+][0-9]{1,9})?$'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT INTO schema_migrations (version) VALUES ('013_account_app_support');
