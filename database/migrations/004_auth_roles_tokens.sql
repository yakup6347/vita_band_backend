-- ULGEN 004: Hesap rolü, e-posta doğrulama, oturum (refresh token) ve şifre sıfırlama
-- Önkoşul: 003_api_v1_2_device_event_fields.sql uygulanmış veritabanı.
-- YALNIZCA BİR KEZ uygulayın; önce doğru veritabanını USE ile seçin.
-- Tablo/kolon/veri silinmez. DDL otomatik commit yapar; hata olursa durun, yeniden çalıştırmayın.
--
-- Bu dosyadan itibaren uygulanan geçişler schema_migrations tablosuna kaydedilir;
-- database/setup_local.sh bu tabloya bakarak eksik geçişleri sırayla uygular.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Önceki geçişlerin geriye dönük kaydı (bu dosyanın önkoşulu oldukları için uygulanmış kabul edilir)
INSERT IGNORE INTO schema_migrations (version) VALUES
    ('002_activity_thresholds_and_telemetry'),
    ('003_api_v1_2_device_event_fields');

-- users
--   role              : 'monitored' (takip edilen; profil/bileklik/ölçüm sahibi) veya 'follower' (takip eden)
--                       Mevcut hesaplar 'monitored' kabul edilir (v1.2'de tüm hesaplar veri sahibiydi).
--   email_verified_at : NULL = doğrulanmamış. Doğrulama şimdilik girişi engellemez (endpoint.md §3.13).
--   token_version     : Şifre sıfırlama / tüm oturumları kapatma sonrası eski erişim token'larını geçersiz kılar.
ALTER TABLE users
    ADD COLUMN role VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'monitored',
    ADD COLUMN email_verified_at DATETIME(3) NULL,
    ADD COLUMN password_changed_at DATETIME(3) NULL,
    ADD COLUMN token_version INT UNSIGNED NOT NULL DEFAULT 0,
    ADD CONSTRAINT chk_users_role CHECK (role IN ('monitored', 'follower'));

-- Refresh token'lar: ham değer saklanmaz (SHA-256 hex). Her yenilemede token döner (rotation);
-- aynı oturum (family_id) içinde iptal edilmiş bir token tekrar kullanılırsa tüm oturum kapatılır.
-- token_version: token verildiği andaki users.token_version; farklıysa (şifre sıfırlandı / tüm oturumlar
-- kapatıldı) token kullanılamaz. Sıfırlama ile eşzamanlı verilmiş token'ların hayatta kalmasını önler.
CREATE TABLE refresh_tokens (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id BIGINT UNSIGNED NOT NULL,
    family_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    token_version INT UNSIGNED NOT NULL,
    token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    expires_at DATETIME(3) NOT NULL,
    revoked_at DATETIME(3) NULL,
    revoke_reason VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
    replaced_by_id BIGINT UNSIGNED NULL,
    user_agent VARCHAR(255) NULL,

    PRIMARY KEY (id),
    CONSTRAINT uq_refresh_tokens_hash UNIQUE (token_hash),
    INDEX idx_refresh_tokens_user (user_id, revoked_at),
    INDEX idx_refresh_tokens_family (family_id, revoked_at),

    CONSTRAINT fk_refresh_tokens_user FOREIGN KEY (user_id)
        REFERENCES users(id) ON DELETE RESTRICT,
    CONSTRAINT fk_refresh_tokens_replaced_by FOREIGN KEY (replaced_by_id)
        REFERENCES refresh_tokens(id) ON DELETE RESTRICT,

    CONSTRAINT chk_refresh_tokens_hash CHECK (
        CHAR_LENGTH(token_hash) = 64 AND token_hash NOT REGEXP '[^0-9a-f]'
    ),
    CONSTRAINT chk_refresh_tokens_family CHECK (
        CHAR_LENGTH(family_id) = 32 AND family_id NOT REGEXP '[^0-9a-f]'
    ),
    CONSTRAINT chk_refresh_tokens_revoked CHECK (
        (revoked_at IS NULL AND revoke_reason IS NULL)
        OR (revoked_at IS NOT NULL AND revoke_reason IN (
            'rotated', 'logout', 'logout_all', 'reuse_detected', 'password_reset', 'account_inactive',
            'stale_version'
        ))
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Tek kullanımlık e-posta kodları (doğrulama ve şifre sıfırlama). Ham değer saklanmaz.
CREATE TABLE auth_tokens (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id BIGINT UNSIGNED NOT NULL,
    purpose VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    expires_at DATETIME(3) NOT NULL,
    used_at DATETIME(3) NULL,

    PRIMARY KEY (id),
    CONSTRAINT uq_auth_tokens_hash UNIQUE (token_hash),
    INDEX idx_auth_tokens_user_purpose (user_id, purpose, used_at),

    CONSTRAINT fk_auth_tokens_user FOREIGN KEY (user_id)
        REFERENCES users(id) ON DELETE RESTRICT,

    CONSTRAINT chk_auth_tokens_purpose CHECK (purpose IN ('email_verification', 'password_reset')),
    CONSTRAINT chk_auth_tokens_hash CHECK (
        CHAR_LENGTH(token_hash) = 64 AND token_hash NOT REGEXP '[^0-9a-f]'
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO schema_migrations (version) VALUES ('004_auth_roles_tokens');
