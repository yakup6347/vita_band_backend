# ÜLGEN — Akıllı Sağlık Bilekliği Backend API (v1.15)

ÜLGEN akıllı sağlık bilekliği projesinin backend'i: Node.js (saf JavaScript, ES Modules) + Express + MySQL (`mysql2/promise`).

```text
ESP32 bileklik ──BLE──▶ Flutter uygulaması ──HTTPS + JWT──▶ Node.js API ──▶ MySQL
```

ESP32'de Wi-Fi yoktur. Bütün istekleri oturum açmış kullanıcının telefonu, kullanıcı JWT'siyle gönderir. Roller: `monitored` (takip edilen, veri sahibi) ve `follower` (takip eden).

## Dokümanlar

| Dosya | İçerik |
|---|---|
| [endpoint.md](endpoint.md) | **API sözleşmesi**: tüm uçlar, alanlar, örnekler, hata kodları. Tek doğruluk kaynağı |
| [database/README.md](database/README.md) | Veritabanı: kurulum, migration listesi (001–014), veri kuralları |
| [GELISTIRME_DURUMU.md](GELISTIRME_DURUMU.md) | Durum: adımlar, açık işler, kararlar, push kontrol listesi, sürüm geçmişi |
| [AGENTS.md](AGENTS.md) | Ajan ve geliştirici kuralları (güvenlik, test, değişiklik akışı) |

## Kurulum

Gereksinimler: Node.js 18+ ve MySQL 8+ (`mysql` ve `mysqldump` komutları PATH'te olmalı).

```bash
npm ci
cp .env.example .env               # DB_* ve JWT_SECRET değerlerini düzenleyin
bash database/setup_local.sh       # MySQL root şifresini sorar; yedek alır, eksik migration'ları uygular
npm start                          # http://localhost:3000
```

Swagger UI: `http://localhost:3000/api-docs` · OpenAPI JSON: `/api-docs.json` · Base URL: `http://localhost:3000/api/v1`

## Test

Testler bağlandıkları veritabanındaki **tüm kayıtları siler**. Adında `test` geçmeyen bir veritabanında çalışmayı reddederler.

```bash
TEST_UPLOAD_DIR=$(mktemp -d)
export DB_NAME=ulgen_test NODE_ENV=test ENABLE_EVENT_WORKER=false ENABLE_PHOTO_CLEANUP=false \
       ENABLE_PUSH_WORKER=false ENABLE_ACCOUNT_PURGE=false UPLOAD_DIR="$TEST_UPLOAD_DIR"
npm test                          # entegrasyon testleri (28 grup)
node tests/contract.check.mjs     # endpoint.md GET örnekleri ↔ canlı yanıt (testlerden sonra; 26 uç)
```

Migration doğrulama betikleri: `tests/*-migration.check.mjs` (ayrıntı: database/README.md §1).

**Uç sözleşme testleri (QA):** `tests/qa/` izole bir MySQL'de (varsayılan port 3307) çalışır; gerçek sunucuya (3306) bağlanmayı reddeder. Her paket kendi `qa_<alan>_test` veritabanını kurar:

```bash
bash tests/qa/reset-db.sh qa_ep_auth_test
QA_DB=qa_ep_auth_test node tests/qa/endpoints/auth.test.mjs   # auth, devices, measurements, thresholds, events, profiles
```

## Ortam değişkenleri

Tam liste ve varsayılanlar: [.env.example](.env.example) ve `src/config/env.js`. Önemli olanlar:

| Değişken | Varsayılan | Anlamı |
|---|---|---|
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | `127.0.0.1`, `3306`, `ulgen_app`, —, `ulgen` | MySQL bağlantısı |
| `JWT_SECRET`, `JWT_EXPIRES_IN` | —, `3600` | Erişim token'ı. `NODE_ENV=production` iken `JWT_SECRET` en az 32 karakter olmalı, yoksa sunucu başlamaz |
| `UPLOAD_DIR` | `uploads` | Profil fotoğrafları (statik sunulmaz) |
| `ENABLE_EVENT_WORKER` | `true` | Acil durum geri sayım işçisi |
| `ENABLE_PUSH_WORKER` | `false` | Push gönderimi (sağlayıcı adaptörü bağlanınca açılır) |
| `ENABLE_PHOTO_CLEANUP` | `true` | Sahipsiz fotoğraf temizliği |
| `ENABLE_ACCOUNT_PURGE`, `ACCOUNT_DATA_RETENTION_DAYS` | `true`, `0` | Silinen hesapların verisinin kalıcı temizliği |
| `APP_VERSION_CACHE_MS` | `60000` | `app_versions` önbelleği |

## Kod yapısı

```text
src/
  app.js, server.js        Express uygulaması ve sunucu (işçileri başlatır)
  config/                  env, db havuzu, swagger
  constants/               HTTP/hata kodları, sabitler, sınırlar
  routes/                  /auth /me /users /profiles /devices /measurements /events /access /app /support
  controllers/             İnce HTTP katmanı
  services/                İş kuralları ve SQL (transaction, kilit sırası, yetki)
  middlewares/             JWT doğrulama, rol, dosya yükleme, hata eşleme
  workers/                 event (geri sayım), push, photo.cleanup, account.purge
  utils/                   doğrulama, yanıt biçimi, token, db yardımcıları
database/                  schema.sql, migrations/, setup_local.sh
tests/                     api.test.js, contract.check.mjs, migration kontrolleri
  qa/                      İzole MySQL'de QA paketleri: endpoints/ (uç sözleşmesi), güvenlik, yük, sağlamlık
```

## Uç grupları (özet)

Ayrıntılar endpoint.md'dedir.

- **Kimlik:** `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/verify-email`, `/auth/forgot-password`, `/auth/reset-password`, `GET /me`, `DELETE /users/me`.
- **Profiller ve eşleştirme:** `/profiles`, `/profiles/:id/photo`, `/profiles/:id/devices`, `PUT /devices/:id/transfer`.
- **Cihaz:** `/me/devices`, `.../heartbeat`, `.../status`, `.../connection-events`.
- **Ölçüm:** `POST /measurements/batch`, `POST /me/devices/:id/measurements`, `GET /me/measurements…`, `GET /profiles/:id/measurements…`, özetler.
- **Eşik ve cihaz ayarı:** `/me/thresholds`, `/me/fall-thresholds`, `/profiles/:id/thresholds`, `.../device-config`, `.../thresholds/sync`.
- **Olay ve bildirim:**
  - Olaylar: `POST /me/devices/:id/events`, `/me/events`, `/events/:id`, `/profiles/:id/events`.
  - Bildirimler: `/me/notifications`, `/me/notification-preferences`, `/me/push-tokens`.
- **Erişim ve acil kişiler:** `/me/access`, `/access/:id`, `/users/:id/access`, `/me/contacts`.
- **Uygulama ve destek:** `GET /app/version`, `POST/GET /support/tickets`.
