-- ULGEN 008: Profil bazlı izinler ve okuma kapsamı (v1.8).
-- 007 sonrası, yalnızca bir kez; yazma trafiği durdurulmalı ve önce yedek alınmalı.
-- Eski kayıt kimliği ilk aktif profilde korunur; diğer mevcut aktif profillere kopyalanır.
-- Profili olmayan eski izin NULL kalır ve hiçbir veri okuma yetkisi sağlamaz.
SET NAMES utf8mb4;
SET time_zone = '+00:00';
ALTER TABLE access_permissions
    ADD COLUMN profile_id BIGINT UNSIGNED NULL,
    DROP INDEX uq_access_owner_viewer,
    ADD CONSTRAINT uq_access_profile_viewer UNIQUE (profile_id, viewer_id),
    ADD INDEX idx_access_owner_viewer (owner_id, viewer_id, status),
    ADD CONSTRAINT fk_access_profile_owner FOREIGN KEY (profile_id, owner_id)
        REFERENCES profiles (id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Legacy olay okumaları için profil kimliği sabitlenir; bilinmeyen geçmiş tahmin edilmez.
ALTER TABLE events
    ADD COLUMN profile_id BIGINT UNSIGNED NULL,
    ADD INDEX idx_events_profile_time (profile_id, detected_at, id),
    ADD CONSTRAINT fk_events_profile_owner FOREIGN KEY (profile_id, user_id)
        REFERENCES profiles (id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TEMPORARY TABLE legacy_profile_permissions AS
SELECT a.*, p.id AS target_profile_id,
       (SELECT MIN(p2.id) FROM profiles p2 WHERE p2.user_id = a.owner_id AND p2.deleted_at IS NULL) AS first_profile_id
FROM access_permissions a JOIN profiles p ON p.user_id = a.owner_id AND p.deleted_at IS NULL;

START TRANSACTION;
UPDATE access_permissions a JOIN legacy_profile_permissions t
    ON t.id = a.id AND t.target_profile_id = t.first_profile_id
SET a.profile_id = t.target_profile_id, a.updated_at = t.updated_at;
INSERT INTO access_permissions (owner_id, viewer_id, profile_id, status, created_at, updated_at, accepted_at, revoked_at)
SELECT owner_id, viewer_id, target_profile_id, status, created_at, updated_at, accepted_at, revoked_at
FROM legacy_profile_permissions WHERE target_profile_id <> first_profile_id;
UPDATE events e JOIN measurements m ON m.id = e.measurement_id AND m.device_id = e.device_id
JOIN profiles p ON p.id = m.profile_id AND p.user_id = e.user_id
SET e.profile_id = m.profile_id, e.updated_at = e.updated_at;
INSERT INTO schema_migrations (version) VALUES ('008_profile_access');
COMMIT;
DROP TEMPORARY TABLE legacy_profile_permissions;
