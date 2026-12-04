-- ULGEN 014: last_seen_at milisaniye hassasiyeti; sample_id ve e-posta aksan duyarlılığı (v1.15).
-- 013 sonrası, yalnızca bir kez. Yazma trafiğini durdurun ve yedek alın; DDL otomatik commit yapar.
--
--   devices.last_seen_at  : DATETIME → DATETIME(3). Önceden saniyeye yuvarlanıyordu; .500 ve üstü bir sonraki
--                           saniyeye çıkıp ölçümün measured_at değerinin ilerisine geçebiliyordu (endpoint.md §13).
--                           Mevcut değerler korunur (kesir .000 olur).
--   measurements.sample_id: utf8mb4_0900_ai_ci → utf8mb4_0900_as_ci. Benzersizlik büyük/küçük harfe duyarsız
--                           kalır, aksanlar ayrılır ('e' ≠ 'é'). as_ci, ai_ci'den daha ince bir eşitlik
--                           tanımladığından mevcut satırlarda uq_measurements_sample çakışması oluşamaz.
--   users.email,
--   device_transfers.to_email: utf8mb4_0900_ai_ci → utf8mb4_0900_as_ci. ai_ci'de 'josé@x' ile 'jose@x' aynı
--                           sayılıyordu: aksanlı adresle başka hesaba giriş yapılabiliyor, ayrı adres kaydı 409
--                           alıyordu. Adresler zaten küçük harfe çevrilerek saklanır. Daha ince eşitlik
--                           olduğundan uq_users_email çakışması oluşamaz.
SET NAMES utf8mb4;
SET time_zone = '+00:00';

ALTER TABLE devices
    MODIFY COLUMN last_seen_at DATETIME(3) NULL DEFAULT NULL;

ALTER TABLE measurements
    MODIFY COLUMN sample_id VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci NOT NULL;

ALTER TABLE users
    MODIFY COLUMN email VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci NOT NULL;

ALTER TABLE device_transfers
    MODIFY COLUMN to_email VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci NOT NULL;

INSERT INTO schema_migrations (version) VALUES ('014_precision_and_sample_collation');
