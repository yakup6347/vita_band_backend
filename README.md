# ÜLGEN - Akıllı Sağlık Bilekliği Backend API (v1.12)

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
mysql -u root -p ulgen < database/migrations/008_profile_access.sql
mysql -u root -p ulgen < database/migrations/009_profile_thresholds_sync.sql
mysql -u root -p ulgen < database/migrations/010_event_lifecycle.sql
mysql -u root -p ulgen < database/migrations/011_push_notifications.sql
npm start
```

Gereken veritabanı sürümü: v2 şeması + `003` … `011`. Boş veritabanında `database/schema.sql` ve ardından `database/migrations/003_api_v1_2_device_event_fields.sql`; v1 veritabanında `preflight.sql` → `002` → `003` (her biri **bir kez**). Yerel kurulum için `bash database/setup_local.sh` durumu algılayıp doğru dosyaları uygular. Ayrıntılar: [database/README.md](database/README.md).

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

Tam sözleşme: [endpoint.md](endpoint.md) (v1.12).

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

Profil okumaları: `GET /profiles/:id/measurements/latest`, `/measurements`, `/summary`. Profil izni için `POST /profiles/:id/access` (`viewer_id`) veya `POST /me/access` (`viewer_id`, `profile_id`). Yalnızca tek aktif profil varsa eski istemcinin eksik `profile_id` alanı otomatik tamamlanır. Takipçiler yalnızca izinli profilleri listeler ve okur; eski `/users/:id/...` uçları izinli profillerin birleşimini gösterir. Mevcut izinler `008` ile mevcut aktif profillere yeniden onay olmadan taşınır; yeni profiller paylaşılmaz.

Profil eşikleri: `GET/PUT /profiles/:id/thresholds` (fizyolojik alanlar + `activity_id` + `fall_thresholds`), `GET /profiles/:id/device-config`, `POST /profiles/:id/thresholds/sync`. READY yanıtındaki `sync_id`, OK/ERR bildiriminde zorunludur. Başarı yalnız CFG_OK; heartbeat onay oluşturmaz. Profil/atama/sürüm değişikliği eski denemeyi kapatır. Eski eşik uçlarında çok profil varsa `?profile_id=...` seçilmelidir.

Olay yönetimi: `GET /events/:id`, `GET /profiles/:id/events`; geçmişte `status`, `event_type`, `severity`, `start_date`, `end_date` filtreleri. Warning varsayılan tercihte bildirim üretmez; kritikleşme aynı olay kimliğinde timer başlatır. Koşulun normale dönmesi ile kullanıcı kapatması ayrı tutulur; eski paket/anahtar yeni alarm yaratmaz. Deadline geçmiş pending kritik olay cancel/resolve ile iptal edilemez; worker escalated yapar. Telefon olay anahtarında `srv-` öneki ayrılmıştır, anahtarlar binary karşılaştırılır.

Adım 9 (v1.11): `POST /users/:id/access` yolunda id token sahibini gösterir; gövdede viewer_id ve tek profile_id veya atomik profile_ids seçimi bulunur. `PUT/DELETE /access/:id` eski `/me/access/:id` yollarıyla aynı yetkileri kullanır. N:M takip ilişkisi desteklenir. Kabul edilmiş seçimi tekrar göndermek onayı bozmaz; iptal sonrası yeniden davet pending olur. Kimlik doğrulamalı API'ler/fotoğraflar private,no-store kullanır; iptal sonrası aynı JWT ile yeni okumalar anında engellenir. DB migration yok, 010 yeterli.


## Adım 10 — Push backend (v1.12)

Migration `011_push_notifications.sql` gereklidir (24 tablo). SOS/Düşme/Kritik/Uyarı kategorileri; olay detayı navigasyonu; kabul edilmiş profil iznine göre alıcılar; kurulum başına teslim ve deneme takibi; token kuşakları ve geçersiz token temizleme hazırdır. `GET/PUT /me/notification-preferences` yedi boolean alanı yönetir; warning varsayılan kapalıdır. Yeni SMS gönderimi yoktur.

Sağlayıcı henüz seçilmedi. İşçi varsayılan kapalıdır; sunucuda güvenilir adaptör `pushTransports` kayıt defterine bağlanmalı, ardından ENABLE_PUSH_WORKER açılmalıdır. Adaptör `send({provider,platform,token,payload,signal,idempotencyKey,deliveryId})` sözleşmesini uygular ve AbortSignal'a uyar. Payload sağlayıcıdan bağımsızdır; doğrudan FCM/APNs tel gövdesi değildir. Anahtar teslim kimliği ve token kuşağına özeldir. Kesin geçici hatalar en çok 5 kez denenir; belirsiz gönderim yeniden denenmez. Cihaz da notification_id ile tekrarları ayıklamalıdır.

İzole sağlayıcı taklidi testleri gerçek teslim kanıtı değildir. [Android/iOS kontrol listesi](tests/ANDROID_IOS_PUSH_CHECKLIST.md) gerçek sağlayıcı ve cihazlarla tamamlanmalıdır.
