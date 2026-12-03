-- ULGEN 005: Profil yönetimi
-- Önkoşul: 004_auth_roles_tokens.sql uygulanmış veritabanı. YALNIZCA BİR KEZ uygulayın.
-- Tablo/kolon/veri silinmez. DDL otomatik commit yapar; hata olursa durun, yeniden çalıştırmayın.
--
-- Bir hesap (role = monitored) en fazla 5 aktif profil açabilir; bu kural backend'de uygulanır
-- (kullanıcı satırı kilitlenerek sayılır). Profil silme YUMUŞAKTIR: deleted_at dolar, satır kalır.
-- Böylece ileride profile bağlanacak ölçüm/olay kayıtları (ON DELETE RESTRICT) asla silinmez.
--
-- Fotoğraf dosyası diskte saklanır (UPLOAD_DIR/profile-photos/<photo_key>); veritabanında yalnızca
-- dosya anahtarı ve türü tutulur. API'deki photo_url bu alanlardan üretilir ve kimlik doğrulama ister.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

CREATE TABLE profiles (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id BIGINT UNSIGNED NOT NULL,
    first_name VARCHAR(100) NOT NULL,
    last_name VARCHAR(100) NOT NULL,
    description VARCHAR(500) NULL,
    photo_key CHAR(37) CHARACTER SET ascii COLLATE ascii_bin NULL,
    photo_content_type VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL,
    photo_updated_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    deleted_at DATETIME(3) NULL,

    PRIMARY KEY (id),
    -- Sonraki adımlarda (cihaz/ölçüm/olay) "profil bu kullanıcıya ait" birleşik FK'si için
    CONSTRAINT uq_profiles_id_user UNIQUE (id, user_id),
    INDEX idx_profiles_user_active (user_id, deleted_at, created_at),

    CONSTRAINT fk_profiles_user FOREIGN KEY (user_id)
        REFERENCES users(id) ON DELETE RESTRICT,

    CONSTRAINT chk_profiles_first_name CHECK (CHAR_LENGTH(TRIM(first_name)) > 0),
    CONSTRAINT chk_profiles_last_name CHECK (CHAR_LENGTH(TRIM(last_name)) > 0),
    CONSTRAINT chk_profiles_description CHECK (description IS NULL OR CHAR_LENGTH(TRIM(description)) > 0),
    -- Fotoğraf alanları birlikte dolu ya da birlikte boş
    CONSTRAINT chk_profiles_photo_complete CHECK (
        (photo_key IS NULL AND photo_content_type IS NULL AND photo_updated_at IS NULL)
        OR (photo_key IS NOT NULL AND photo_content_type IS NOT NULL AND photo_updated_at IS NOT NULL)
    ),
    -- Dosya adı sunucuda üretilir: 32 hex + uzantı (yol enjeksiyonu mümkün değil)
    CONSTRAINT chk_profiles_photo_key CHECK (
        photo_key IS NULL OR photo_key REGEXP '^[0-9a-f]{32}[.](jpg|png|webp)$'
    ),
    CONSTRAINT chk_profiles_photo_type CHECK (
        photo_content_type IS NULL OR photo_content_type IN ('image/jpeg', 'image/png', 'image/webp')
    ),
    -- Silinmiş profilde fotoğraf kalmaz (kişisel veri)
    CONSTRAINT chk_profiles_deleted_photo CHECK (deleted_at IS NULL OR photo_key IS NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT INTO schema_migrations (version) VALUES ('005_profiles');
