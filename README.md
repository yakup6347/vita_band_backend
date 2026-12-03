# ÜLGEN - Akıllı Sağlık Bilekliği Backend API (v1.7)

**ÜLGEN** IoT akıllı sağlık bilekliği projesinin Node.js (Saf JavaScript ES Modules) + Express + MySQL (`mysql2/promise`) tabanlı backend servisidir. Veritabanı şeması [database/schema.sql](database/schema.sql) (v2, ayrıntılar: [database/README.md](database/README.md)) ve API sözleşmesi [endpoint.md](endpoint.md) esas alınarak geliştirilmiştir.

## Teknoloji Yığını

- **Runtime:** Node.js (v18+)
- **Dil:** Saf JavaScript (ES Modules)
- **Web Framework:** Express.js
- **Veritabanı:** MySQL 8+ (`mysql2/promise`, tüm bağlantılarda `SET time_zone = '+00:00'`)
- **Kimlik Doğrulama:** Kullanıcı JWT'si (`Authorization: Bearer`, 1 saat) + dönen refresh token (30 gün). Roller: `monitored` (takip edilen) / `follower` (takip eden). Bileklik verisi BLE ile telefona, telefondan API'ye gelir (ESP32 → BLE → Flutter → API).

## Kurulum ve Çalıştırma

```bash
npm install
cp .env.example .env
# .env içindeki DB_* ve JWT_SECRET değerlerini düzenleyin
mysql -u root -p -e "CREATE DATABASE ulgen CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
mysql -u root -p ulgen < database/schema.sql
mysql -u root -p ulgen < database/migrations/003_api_v1_2_device_event_fields.sql
mysql -u root -p ulgen < database/migrations/004_auth_roles_tokens.sql
mysql -u root -p ulgen < database/migrations/005_profiles.sql
mysql -u root -p ulgen < database/migrations/006_device_profiles.sql
mysql -u root -p ulgen < database/migrations/007_measurement_extended_fields.sql
npm start
```

Gereken veritabanı sürümü: v2 şeması + `003` … `007`. Boş veritabanında `database/schema.sql` ve ardından `database/migrations/003_api_v1_2_device_event_fields.sql`; v1 veritabanında `preflight.sql` → `002` → `003` (her biri **bir kez**). Yerel kurulum için `bash database/setup_local.sh` durumu algılayıp doğru dosyaları uygular. Ayrıntılar: [database/README.md](database/README.md).

Varsayılan Base URL: `http://localhost:3000/api/v1`

## Swagger / OpenAPI Dokümantasyonu

Sunucu çalışırken tarayıcı üzerinden Swagger UI sayfasına erişebilirsiniz:

- Swagger UI: `http://localhost:3000/api-docs` (alternatif: `http://localhost:3000/api/v1/docs`)
- OpenAPI 3.0 JSON: `http://localhost:3000/api-docs.json`

## Test

Testler bağlandıkları veritabanındaki **tüm kayıtları siler** ve yalnızca adında `test` geçen bir veritabanında çalışır:

```bash
DB_NAME=ulgen_test npm test
```

## Başlıca Endpoint'ler

Tam sözleşme: [endpoint.md](endpoint.md) (v1.7).

- **Kimlik ve oturum:** `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `POST /auth/verify-email`, `POST /auth/verify-email/resend`, `POST /auth/forgot-password`, `POST /auth/reset-password`, `GET /me` (`GET /users/me` da çalışır)
- **Profiller:** `POST/GET /profiles`, `GET/PUT/DELETE /profiles/:profile_id`, `PUT/GET/DELETE /profiles/:profile_id/photo` (hesap başına en fazla 5 profil; fotoğraflar `UPLOAD_DIR` altında saklanır, herkese açık sunulmaz)
- **Bileklik–profil:** `POST /profiles/:profile_id/devices`, `DELETE /profiles/:profile_id/devices/:device_id`, `PUT /devices/:device_id/transfer` (başka profile taşıma veya kodla başka hesaba devir)
- **Cihaz:** `GET/POST /me/devices`, `DELETE /me/devices/:deviceId`, `POST /me/devices/:deviceId/heartbeat`
- **Ölçüm:** `POST /measurements/batch` (1–100 öğe, profil + bileklik, kısmi başarı), `POST /me/devices/:deviceId/measurements` (1–60 öğe, v1.2 uyumlu), `GET /me/measurements/latest`, `GET /me/measurements`, `GET /me/summary`
- **Eşik ve cihaz ayarı:** `GET/PUT /me/thresholds`, `GET /me/fall-thresholds`, `GET/PUT /me/fall-thresholds/:activity_code`, `GET /me/device-config/:activity_code`
- **Olaylar:** `POST /me/devices/:deviceId/events` (`fall`, `manual_sos`), `GET /me/events`, `PUT /me/events/:id`
- **Acil kişiler:** `GET/POST /me/contacts`, `DELETE /me/contacts/:contactId`
- **Erişim izinleri:** `POST/GET /me/access`, `PUT/DELETE /me/access/:id`
- **Push token ve bildirim:** `POST /me/push-tokens`, `DELETE /me/push-tokens/:id`, `GET /me/notifications`, `PUT /me/notifications/:id/read`
- **Yakın (salt okuma):** `GET /users/:id/measurements/latest`, `/measurements`, `/summary`, `/thresholds`, `/events`
