# ÜLGEN Backend — Geliştirme Durumu ve Devir Notu

> Bu dosya, çalışmanın başka bir sohbette kaldığı yerden sürdürülebilmesi için hazırlandı.
> Son güncelleme: 2026-12-03 15:20 · Kod sürümü: **1.7.0** · Gerçek DB'ler: v2 + geçişler **003–006** (`007` henüz uygulanmadı)
>
> **Yeni sohbete başlarken:** Bu dosyayı ve `endpoint.md`'yi okuyun; sonra **"6. Son durum → Hemen yapılacaklar"** bölümünden devam edin. Adım 5 yarıda kaldı (kod ve testler hazır, güvenlik incelemesi ve gerçek DB geçişi bekliyor).

---

## 1. Proje ve ortam

| Konu | Bilgi |
|---|---|
| Proje klasörü | `/home/yakup/Desktop/yakup/dersler/IOT/Proje/vita_band_backend` |
| Mimari | ESP32 → BLE → Flutter → Node.js (Express, saf JS, ES Modules, mysql2) → MySQL 8 |
| ESP32 firmware | `/home/yakup/Documents/PlatformIO/Projects/esp32_project/src/main.cpp` (Wi-Fi yok, yalnızca BLE) |
| Flutter | `../vita_band` (henüz boş şablon) |
| API sözleşmesi | `endpoint.md` (v1.7) — tek doğruluk kaynağı |
| Veritabanı | Yerel MySQL 8.0.46, `127.0.0.1:3306`. Uygulama DB'si `ulgen`, test DB'si `ulgen_test` |
| Uygulama kullanıcısı | `ulgen_app` (yalnızca SELECT/INSERT/UPDATE/DELETE). Bilgiler `.env` içinde |
| MySQL root şifresi | Kullanıcıda (bu dosyaya **yazılmadı**). Geçiş uygulamak için gerekir |
| Yedekler | `~/ulgen_yedek/` (her geçişten önce `setup_local.sh` otomatik alır) |

### Sık kullanılan komutlar

```bash
# Veritabanı kurulumu / eksik geçişleri uygulama (root şifresi sorar, önce yedek alır)
bash database/setup_local.sh

# Testler — YALNIZCA test DB'sinde çalışır, başta tüm tabloları boşaltır
DB_NAME=ulgen_test NODE_ENV=test ENABLE_EVENT_WORKER=false npm test

# Belge–kod uyum kontrolü (testlerden sonra çalıştırın)
DB_NAME=ulgen_test NODE_ENV=test ENABLE_EVENT_WORKER=false node tests/contract.check.mjs

# Sunucu
npm start     # Swagger: http://localhost:3000/api-docs
```

### Çalışma yöntemi (kullanıcıyla kararlaştırıldı)

- Geliştirme **adım adım** ilerliyor; her adım sonunda rapor verilip kullanıcı onayı bekleniyor.
- Her adım: veritabanı geçişi (gerekirse) → kod → test → `endpoint.md` + Swagger + README → bağımsız güvenlik incelemesi (alt ajan) → bulguların düzeltilmesi → geçişin gerçek DB'ye `setup_local.sh` ile uygulanması.
- Geçişler önce geçici, izole bir MySQL örneğinde denenir; gerçek DB'ye sonra uygulanır. Port 3307 makinede dolu; **3308** kullanılıyor, veri dizini `/tmp/ulgen_scratch_mysql3308` (`mysqld --no-defaults --initialize-insecure`, iş bitince silinir). Komut şablonu için bu sohbette kullanılan betik: `schema.sql` → `003…007` uygula, `ulgen_app@127.0.0.1` / `testpass` kullanıcısı aç, `DB_PORT=3308 … npm test`.
- Gerçek DB'ye geçiş: `bash database/setup_local.sh` (root şifresini sorar; şifre dosyaya yazılmaz). Betik `schema_migrations` tablosuna bakıp yalnızca eksik geçişleri uygular ve önce `~/ulgen_yedek/` altına yedek alır.
- Her adımda sürüm bir artar (1.3 → 1.4 → 1.5 …): `package.json`, `src/app.js`, `src/routes/index.js`, `src/config/swagger.js`, testteki sürüm kontrolü, `endpoint.md` başlığı ve değişiklik özeti.
- Hiçbir şey **commit edilmedi** (kullanıcı istemedi). `ulgen_backend_v1.zip` silinmesi kullanıcıdan önce yapılmıştı.

---

## 2. Kullanıcının verdiği kararlar

| Konu | Karar |
|---|---|
| Veri yolu | ESP32 → BLE → Telefon → API (cihaz anahtarı yok; tüm istekler kullanıcı JWT'si ile) |
| İvme birimi | m/s² (API, DB, firmware) |
| Hesap rolü | Sabit: `monitored` (takip edilen, veri sahibi) / `follower` (takip eden). Kayıtta seçilir |
| Takip izni kapsamı | **Profil bazlı** (henüz uygulanmadı → 6. adım) |
| E-posta doğrulama | Şimdilik **zorunlu değil** (girişi ve işlemleri engellemez) |
| İlerleme | Her adımdan sonra dur ve onay bekle |

---

## 3. Tamamlanan işler

### 3.1. Önceki turlar (v1.1 → v1.2)

- İlk analiz ve doğrulama: `endpoint.md` v1.1 ile kod karşılaştırıldı, 12 hata bulundu.
- Dış inceleme önerileri ESP32 firmware'iyle karşılaştırılarak değerlendirildi; `endpoint.md` v1.2 yazıldı. Başlıca değişiklikler:
  - BLE eşlemesi ve ACT 0–8 aktivite kodları,
  - uyarı/kritik eşikler ve m/s² birimi,
  - `manual_sos` olay türü,
  - `/me` yolları,
  - zaman kuralları.
- Veritabanı ekibinin **v2 paketi** (`database/`) projeye dahil edildi. `003` geçişi yazıldı: `devices.active_activity_code`, `applied_config_version`, `events.activity_code`, `is_test`, `countdown >= 0`.
- Backend v1.2'ye göre yeniden yazıldı. Başlıca değişiklikler:
  - toplu ölçüm ve tekrar kontrolü,
  - telefondan gelen olaylar,
  - sunucunun ölçümden ürettiği olaylarda tekrar önleme,
  - profil yerine şimdilik kullanıcı bazlı eşikler ve `device-config`.
- Önceki doğrulamada bulunan hataların hepsi düzeltildi.
- Ayrıca 5 adet "veritabanı sütun sınırı yüzünden 500" açığı kapatıldı.
- `database/setup_local.sh` yazıldı. Durumu algılar, yedek alır, `schema_migrations` tablosuna göre eksik geçişleri uygular ve uygulama kullanıcısını oluşturur.

### 3.2. Adım 1 — Rol ve oturum yönetimi (v1.3, geçiş `004`) ✅

- `users`: `role`, `email_verified_at`, `password_changed_at`, `token_version`.
- Yeni tablolar: `refresh_tokens` (oturum aileleri), `auth_tokens` (tek kullanımlık e-posta kodları), `schema_migrations`.
- Uçlar: `POST /auth/refresh`, `/logout`, `/verify-email`, `/verify-email/resend`, `/forgot-password`, `/reset-password`.
- `GET /me` ve giriş yanıtında rol var; `GET /users/me` geriye dönük uyumluluk için geri getirildi.
- Refresh token rotasyonu: tekrar kullanılırsa oturum ailesi kapanır.
- JWT içinde `tv` (token sürümü) ve `fid` (oturum ailesi) var; çıkışta erişim token'ı da hemen geçersiz oluyor.
- Şifre sıfırlama:
  - tüm oturumları kapatır ve push token'ları pasifler,
  - hesap hiç doğrulanmamışsa erişim izinlerini ve acil kişileri de temizler.
- Takip eden (`follower`) hesap, veri sahibi uçlarında 403 alır (`/users/<kendi id>` dahil).
- E-posta sağlayıcısı yok: geliştirmede kodlar sunucu günlüğüne yazılıyor (`src/services/mail.service.js`).
- Güvenlik incelemesindeki 2 orta ve 5 düşük önemli bulgunun hepsi düzeltildi. Bunlar:
  - sıfırlama yarışı,
  - eski token ile tüm oturumları kapatma,
  - zamanlama sızıntısı,
  - kilit sırası,
  - JWT oturum kimliği,
  - önceden ele geçirme.

### 3.3. Adım 2 — Profil yönetimi (v1.4, geçiş `005`) ✅

- `profiles` tablosu: ad, soyad, açıklama, fotoğraf bilgisi, `deleted_at` (yumuşak silme), `UNIQUE(id, user_id)`.
- Uçlar: `POST/GET /profiles`, `GET/PUT/DELETE /profiles/{id}`, `PUT/GET/DELETE /profiles/{id}/photo`.
- Hesap başına en fazla 5 profil; kural eşzamanlı isteklerde de korunuyor.
- PUT tam değiştirme olarak çalışıyor.
- Silme yumuşak; fotoğraf dosyası siliniyor.
- Fotoğraflar:
  - `multer` 2.5.0 ile yükleniyor (daha eski sürümlerde bilinen açıklar var),
  - tür dosya içeriğinden tespit ediliyor, en fazla 2 MB,
  - `uploads/profile-photos/` altında saklanıyor ve **statik sunulmuyor**,
  - yalnızca Bearer token ile okunuyor.
- Sahipsiz fotoğraflar saatlik görevle temizleniyor (`src/workers/photo.cleanup.js`).
- Güvenlik incelemesindeki 6 düşük önemli bulgunun hepsi düzeltildi. Bunlar:
  - fotoğraf yanıt başlıkları,
  - hata kodlarının (`error.code`) eşlenmesi,
  - yarım yazılmış dosya,
  - commit sonucu belirsiz kalan yazma,
  - sahipsiz dosya temizliği,
  - dosya okunmadan önce sahiplik kontrolü.
- Ortak `src/utils/db.js` `withTransaction` yardımcısı eklendi; rollback hatası asıl hatayı gizlemiyor.

### 3.4. Adım 3 — Bileklik–profil eşleştirme (v1.5, geçiş `006`) ✅

- `devices`: `profile_id`, `paired_at`, `retired_at`, `active_device_code` (oluşturulan sütun).
  - `UNIQUE(profile_id)` ve `(profile_id, user_id) → profiles` yabancı anahtarı var.
  - Eski `uq_devices_code` kaldırıldı; yerine `uq_devices_active_code` geldi.
- **Sahiplik dönemi modeli:** v2'deki `fk_events_device_owner` (`ON UPDATE RESTRICT`) cihaz kaydının sahibinin değiştirilmesine izin vermiyor. Bu yüzden başka hesaba devirde eski kayıt emekliye ayrılıyor, yeni sahip için aynı `device_code` ile yeni kayıt açılıyor. Eski veriler eski sahipte kalıyor.
- Yeni tablolar: `device_assignments` (atama geçmişi) ve `device_transfers` (devir; HMAC-SHA256 kod hash'i, 5 deneme sınırı, 24 saat).
- `measurements.profile_id` kayıt anında yazılıyor ve değişmiyor. Bu iş 5. adımdan öne alındı.
- Uçlar: `POST /profiles/{id}/devices` (`device_id` ya da `device_code` ile), `DELETE /profiles/{id}/devices/{device_id}`, `PUT /devices/{device_id}/transfer` (`action`: `move` | `initiate` | `accept` | `cancel`).
- Profil silme, cihaz pasifleştirme ve şifre sıfırlama ilgili atamayı/bekleyen devri kapatıyor.
- Kilit sırası her yerde `users` → `devices` → `profiles`. Ölçüm, olay ve heartbeat kaydı da önce kullanıcı satırını kilitleyip cihaz aktifliğini yeniden doğruluyor.
- Güvenlik incelemesindeki 1 kritik, 3 yüksek, 4 orta ve 4 düşük bulgunun tamamı düzeltildi.
- `006_device_profiles.sql` gerçek `ulgen` ve `ulgen_test` veritabanlarına uygulandı; testler 18/18, sözleşme uyumu 13/13 geçiyor.

### 3.5. Adım 4 — Flutter üzerinden toplu ölçüm gönderimi (v1.6, şema değişikliği yok) ✅

- Yeni uç: `POST /api/v1/measurements/batch` (`src/routes/measurement.routes.js`).
- Geriye dönük uyumluluk: `POST /me/devices/:deviceId/measurements` (v1.2) korundu; iki uç aynı çekirdek fonksiyonları (`persistMeasurementItem`, `touchDeviceLastSeen`) paylaşıyor.
- Zarf kuralları: `profile_id`, `device_id`, 1–100 öğe; `users → devices → profiles` kilit sırası; sahiplik kontrolü (404), bilekliğin o an ilgili profile atanmış olması zorunluluğu (409), `follower` rol kısıtı (403) ve aktif hesap kontrolü (401).
- Öğe bazında kısmi başarı (`saved` / `duplicate` / `failed` + `error` dizisi); bayraksız sensör alanları (`heart_rate`, `spo2`, `gsr_change`, `fall_candidate` 0/1/boolean, `level` 0/1/2; `null` = geçersiz).
- Bağımsız güvenlik incelemesindeki 1 yüksek, 2 orta ve 2 düşük bulgunun tamamı düzeltildi:
  - Flutter/Dart 6 haneli mikrosaniye ISO-8601 zaman damgası desteği (`1–9` kesir basamağı) ve geçersiz takvim tarihlerinin (`2026-02-29` vb.) sessizce sonraki güne yuvarlanmasının engellenmesi,
  - `isSamePayload` içine `profile_id` karşılaştırması eklenmesi (farklı profile taşındıktan sonra eski `sample_id` yanlış `duplicate` sayılmaz),
  - `EventWorker` (`processExpiredPendingEvents`) kilit sırasının `users → events → notifications` olarak hizalanması (InnoDB deadlock önleme),
  - Dizi/nesne ID enjeksiyonuna karşı `isIdString` sertleştirmesi, sözleşme ve test kapsamı tamamlamaları.
- Testler **19/19**, sözleşme uyumu **13/13** geçiyor.

### 3.6. Adım 5 — Ölçüm veri modelinin genişletilmesi (v1.7, geçiş `007`) ⏳ YARIDA

**Kullanıcının isteği:** `profile_id`, `gsr_change`, `fall_candidate`, `level` eklenecek; `fall_detected`, `impact_g`, `gsr_raw`, `stress_index`, hareket ve geçerlilik alanları korunacak; geçersiz veri `null` saklanacak, bilinmeyen kalite uydurulmayacak; ölçümün profili kalıcı saklanacak.

**Kullanıcının onayladığı yaklaşım (2026-12-03, "evet"):**
- Yinelenen sütun açılmadı. `profile_id` (Adım 3), `gsr_change_pct`, `fall_candidate`, `severity_level` zaten vardı; API adları eşleniyor (`gsr_change` → `gsr_change_pct`, `level` → `severity_level`).
- `fall_detected` ve `impact_g` DB'de yoktu → `007` ile **yeni nullable sütun** olarak eklendi.
- Mevcut `gsr_raw`, `stress_index`, `movement`, `wear_detected`, `gsr_valid`, `stress_valid` opsiyonel olarak yazılabilir ve okunur hâle getirildi.

**Yapılanlar (kod tamam, izole DB'de doğrulandı):**
- `database/migrations/007_measurement_extended_fields.sql`:
  - `measurements.fall_detected BOOLEAN NULL`, `impact_g DECIMAL(10,4) NULL`,
  - `movement` → `VARCHAR(32) NULL DEFAULT NULL` (eskiden `NOT NULL DEFAULT 'unknown'`; artık uydurma yok),
  - CHECK'ler: `chk_measurements_fall_detected`, `chk_measurements_impact_g` (≥ 0), `chk_measurements_gsr_raw_validity` (`gsr_raw` doluysa `gsr_valid = 1`), `chk_measurements_stress_validity` (`stress_index` ≥ 0 ve `stress_valid = 1`), `chk_measurements_movement_nonempty`,
  - `schema_migrations`'a `007_measurement_extended_fields` kaydı.
  - Ön kontrol: gerçek `ulgen` (0 ölçüm) ve `ulgen_test` (117 ölçüm) yeni CHECK'leri ihlal eden satır içermiyor. `sample_data.sql` dolu DB'de de geçiş sorunsuz denendi.
- `src/utils/validation.js`: `readNullableSensorNumber` (`integer`, `optional` seçenekleri), `readBinaryFlag` (`optional`, `allowNumeric` seçenekleri).
- `src/constants/index.js`: `MAX_UINT32`, `MAX_IMPACT_G = 1000`, `MAX_STRESS_INDEX = 1000`.
- `src/services/measurement.service.js`:
  - `readExtendedFields` + `verifyOptionalFlag`: opsiyonel alanlar; gönderilmeyen alan `null`; gönderilen `*_valid` bayrağı değerle çelişirse hata. `gsr_valid` = `gsr_raw` dolu **veya** (`gsr_baseline_valid` ve `gsr_change_pct` dolu). `stress_valid` = `stress_index` dolu.
  - Hem v1.2 ucu (`/me/devices/:id/measurements`, bayraklar yalnızca boolean) hem `/measurements/batch` (0/1/boolean) genişletilmiş alanları kabul ediyor. v1.2 ucunda `gsr_raw` artık "rezerve" değil.
  - `INSERT` 22 sütuna genişletildi; `isSamePayload` tüm yeni alanları (yuvarlama toleranslarıyla) ve `profile_id`'yi karşılaştırıyor.
  - `formatMeasurement` artık `profile_id`, `gsr_raw`, `gsr_valid`, `stress_index`, `stress_valid`, `fall_detected`, `impact_g`, `movement`, `wear_detected` döndürüyor; `getHealthSummary.latest_measurement` `profile_id`, `fall_detected`, `impact_g` döndürüyor.
- Sürüm **1.7.0**: `package.json`, `package-lock.json`, `src/app.js`, `src/routes/index.js`, `src/config/swagger.js`, `README.md` (geçiş listesine `007` eklendi), testteki sürüm kontrolü.
- `endpoint.md` v1.7: v1.6→v1.7 özeti; §4.1 alan tablosu (yeni opsiyonel alanlar, eski "rezerve/kaldırıldı" notları çıkarıldı); §4.2, §4.3, §5 yanıt örnekleri; §4.4 öğe tablosu; Ek A (`003…007`, v1.7 bölümü, `npm test: 20/20`).
- `tests/api.test.js`: Grup [10] ve [11] yeni davranışa göre güncellendi (`movement` artık `null`, `gsr_raw: -1` ve `gsr_raw` + `gsr_valid:false` çelişkisi 422). Yeni **Grup [20]**: tüm genişletilmiş alanlar, gönderilmeyen alanların `null` kalması, çelişkili bayraklar, sınır dışı değerler, ondalıklı tekrar → `duplicate`, tek alan değişince `failed`, v1.2 ucundan genişletilmiş kayıt, profil taşıma sonrası `profile_id` kalıcılığı, özet çıktısı.
- **İzole MySQL 8 (port 3308) sonucu:** `schema.sql` + `003…007` temiz kurulum ✅, `npm test` **20/20** ✅, `contract.check.mjs` **13/13** ✅.

**Eksik kalanlar (bkz. 6. bölüm):** bağımsız güvenlik incelemesi (alt ajan kota hatasıyla düştü), bulguların düzeltilmesi, `007`'nin gerçek DB'lere uygulanması, gerçek `ulgen_test` üzerinde son test, kullanıcıya rapor.

---

## 4. Kalan adımlar (kullanıcının özgün istekleri + tasarım notları)

### Adım 6 — Profil bazlı ölçüm sorguları + takip izni

**İstek:** `GET /profiles/{id}/measurements/latest`, `GET /profiles/{id}/measurements`, `GET /profiles/{id}/summary`.
- Tarih aralığı ve sayfalama korunacak.
- Her sorguda yetki kontrolü yapılacak; profil değişince başka profilin verisi dönmeyecek.
- Kullanıcı bazlı eski uçlar **silinmeyecek** (geriye dönük uyumluluk).

**Tasarım notları:**
- Sorgular `measurements.profile_id` üzerinden yapılmalı.
- **Profil bazlı takip izni burada uygulanmalı** (kullanıcı kararı):
  - `access_permissions` tablosuna `profile_id` eklenecek,
  - davet profil için gönderilecek,
  - `follower` yalnızca izinli profilleri görebilecek: `GET /profiles` ve detay için de.
- Mevcut hesap bazlı izinler hesaptaki **tüm** profilleri kapsıyor; geçişte ne olacağına karar verilmeli.
- `/users/:id/...` uçlarının profil izniyle nasıl birlikte çalışacağı netleştirilmeli.

### Adım 7 — Sağlık eşikleri ve bileklik konfigürasyonu (profil bazlı)

**İstek:** `GET/PUT /profiles/{id}/thresholds`.
- Eşikler kullanıcı yerine **profile** bağlanacak.
- HR kritik/uyarı alt ve üst sınırları, SpO₂ kritik/uyarı alt sınırları, GSR uyarı ve yüksek yüzdeleri olacak.
- Düşme eşikleri: serbest düşüş, darbe, hareketsizlik std ve süre; ayrıca aktivite ID.
- Mantıksal kontroller ve varsayılanlar backend'de olacak.
- Senkronizasyon bilgisi `CFG_READY` / `CFG_OK` / `CFG_ERR` durumlarıyla tutulacak; başarı yalnızca **CFG_OK** ile kabul edilecek.

**Tasarım notları:**
- Bugün `thresholds` (kullanıcı başına) ve `fall_thresholds` (kullanıcı + aktivite) var; firmware aralıkları `threshold.service.js` içinde.
- Bunlar `profile_id`'ye taşınmalı; geçişte mevcut kullanıcı eşikleriyle ne yapılacağına karar verilmeli.
- Önerilen birleşik görünüm: GET/PUT, fizyolojik eşikleri + seçili aktivitenin (`activity_id`) düşme eşiklerini birlikte döndürsün.
- Senkronizasyon için bir uç önerilir: `POST /profiles/{id}/thresholds/sync` ile `{config_version, device_id, status}`. Bugün `heartbeat.applied_config_version` var.

### Adım 8 — Olay yönetimi ve backend değerlendirmesi

**İstek:**
- `events.profile_id` eklenecek; SOS türü olacak; önem seviyesi ve açıklama saklanacak.
- İlgili ölçüm bağlantısı korunacak.
- `GET /events/{event_id}` eklenecek.
- Olay geçmişine tarih, tür ve durum filtreleri eklenecek; profil bazlı listeleme olacak.
- Takip eden yalnızca yetkili olduğu olayları görecek.
- Geri sayım backend'de yönetilecek; "iyiyim" işlemi backend'de doğrulanacak.
- Kritik ölçümde olay backend'de oluşturulacak.
- Mükerrer olay olmayacak; seviye değişince mevcut olay güncellenecek; olay bitip tekrar oluşursa yeni olay açılacak.

**Tasarım notları:**
- SOS türü **zaten var**: `manual_sos`. "SOS bulunmuyor" ifadesi eski modele ait; kullanıcıya bildirilmeli.
- Bugün `status` filtreli `GET /me/events` var; tarih ve tür filtreleri eklenecek.
- "İyiyim" = `PUT /me/events/{id}` `cancel`. Sunucu tarafında `deadline_at` geçmişse reddedilmeli (bugün yalnızca `pending` kontrolü var).
- **"Olay bitip tekrar oluşma"** için olayın durumundan ayrı bir "koşul sürüyor" takibi gerekir: ör. `last_detected_at` ve `condition_cleared_at`. Bugün tekrar önleme yalnızca açık olay üzerinden çalışıyor.
- Önerilen `severity`: `warning` (seviye 1, bildirim yok) / `critical` (seviye 2, geri sayım). Seviye yükselince aynı olay güncellenir.

### Diğer açık işler

- Bildirim gönderimi (FCM/SMS işçisi). Bildirimler şu an yalnızca `queued` olarak kaydediliyor.
- E-posta sağlayıcısı (SMTP).
- Hız sınırlama: `/auth/login`, `/auth/forgot-password`, `/auth/verify-email/resend`, devir başlatma.
- Firmware işleri:
  - tekil cihaz kimliği yayınlanmalı (tüm bileklikler `GuardianBand` adıyla yayın yapıyor),
  - BLE bonding,
  - "ölçüm yetersiz" için ayrı `level` kodu.
- Güvenlik: kullanıcı sudo/MySQL root şifresini sohbette (iki kez) paylaştı; **değiştirmesi önerildi**. Şifre bu dosyaya veya koda yazılmadı; yeni sohbette gerekirse kullanıcıdan istenmeli ya da kullanıcı `setup_local.sh`'ı kendisi çalıştırmalı.

---

## 5. Önemli dosyalar

| Dosya | İçerik |
|---|---|
| `endpoint.md` | API sözleşmesi v1.7. 4.1: v1.2 ölçüm ucu, 4.4: toplu ölçüm, 14: profiller, 15: eşleştirme, Ek A: DB sürümü ve geçişler |
| `database/migrations/` | `001` (v1, tarihçe), `002` (DB ekibi v2), `003`–`007` (backend) |
| `src/routes/measurement.routes.js` | `POST /measurements/batch` |
| `src/workers/event.worker.js` | Geri sayım işçisi (kilit sırası `users → events → notifications`) |
| `database/setup_local.sh` | Kurulum ve eksik geçişleri uygulama (`ENV_FILE`, `HOME` ile yönlendirilebilir) |
| `database/schema.sql` | DB ekibinin v2 dökümü (**değiştirilmedi**; boş kurulum = `schema.sql` + `003…`) |
| `src/services/auth.service.js` | Oturum, refresh, e-posta kodları |
| `src/services/profile.service.js` | Profiller ve fotoğraflar |
| `src/services/pairing.service.js` | Eşleştirme, aktarım, devir |
| `src/services/assignment.helpers.js` | Atama geçmişi yardımcıları |
| `src/services/measurement.service.js` | Toplu ölçüm (`/measurements/batch` + v1.2 ucu), okuma uçları, sunucu olayları |
| `src/services/event.service.js` | Olay oluşturma, tekrar önleme, bildirim kuyruğu |
| `src/middlewares/auth.middleware.js` | JWT, `tv`/`fid`, `requireRole`, `authorizeOwnerOrViewer` |
| `src/utils/validation.js` | Alan doğrulama (`FieldErrors` → 422 `details`) |
| `tests/api.test.js` | Entegrasyon testleri (20 grup) |
| `tests/contract.check.mjs` | `endpoint.md` ↔ canlı yanıt anahtar karşılaştırması |

---

## 6. Son durum

### Özet tablo

| Adım | Sürüm | Geçiş | Durum |
|---|---|---|---|
| 1 — Rol ve oturum | 1.3 | `004` | ✅ Gerçek DB'de |
| 2 — Profiller | 1.4 | `005` | ✅ Gerçek DB'de |
| 3 — Bileklik–profil eşleştirme | 1.5 | `006` | ✅ Gerçek DB'de |
| 4 — `POST /measurements/batch` | 1.6 | — | ✅ Tamam (19/19) |
| **5 — Ölçüm veri modeli** | **1.7** | **`007`** | ⏳ **Kod + izole test tamam; inceleme ve gerçek DB geçişi bekliyor** |
| 6 — Profil bazlı sorgular + takip izni | 1.8 | (yeni) | Başlanmadı |
| 7 — Profil bazlı eşikler + cihaz ayarı senkronu | 1.9 | (yeni) | Başlanmadı |
| 8 — Olay yönetimi | 1.10 | (yeni) | Başlanmadı |

**Önemli:** Kod şu an `007` sütunlarını (`fall_detected`, `impact_g`) kullanıyor. Gerçek `ulgen` / `ulgen_test` DB'leri hâlâ `006`'da. Bu yüzden `007` uygulanmadan **`npm start` ve gerçek `ulgen_test` üzerinde `npm test` ölçüm uçlarında hata verir.** İlk iş `007`'yi uygulamak olmalı.

### Hemen yapılacaklar (Adım 5'i kapatmak için, sırayla)

1. **Bağımsız güvenlik / veri bütünlüğü incelemesi** (alt ajan `research`). Önceki deneme kota hatasıyla (`429 RESOURCE_EXHAUSTED`) düştü; hiçbir bulgu gelmedi. Odak noktaları:
   - Uygulama doğrulamasından geçip MySQL CHECK'ine (`ER_CHECK_CONSTRAINT_VIOLATED`) veya `DECIMAL` sınırına takılarak `/measurements/batch` kısmi başarısını bozan kombinasyon var mı? Denenecekler: `stress_index: 0`, `impact_g: 0` / `999.99999`, `stress_index: 999.9999`, `heart_rate: 250/30`, `spo2: 100`, `gsr_change` dolu + `gsr_valid: 0`, `gsr_raw` dolu + `gsr_change: null` (v1.2 ve v1.6 uçlarında), `movement` içinde boşluk/kontrol karakteri/emoji, `heart_rate_valid: null`.
   - Gönderilmeyen alanlardan herhangi biri `false` / `0` / `'unknown'` olarak uyduruluyor mu?
   - `isSamePayload`: 24 alanın tamamı ve yuvarlama toleransları; çapraz uç idempotency genişletilmiş alanlarla.
   - Sözleşme, Swagger, sürüm numaraları ve test boşlukları.
2. Bulguları düzelt; izole MySQL'de (port 3308) yeniden doğrula: `schema.sql` + `003…007`, `npm test` (20/20 beklenir), `contract.check.mjs` (13/13).
3. `007`'yi gerçek DB'lere uygula: `bash database/setup_local.sh` (root şifresi gerekir; kullanıcıdan iste veya kendisi çalıştırsın). Beklenen çıktı: `ulgen` ve `ulgen_test` için "son geçiş: 007_measurement_extended_fields".
4. Gerçek `ulgen_test`'te: `DB_NAME=ulgen_test NODE_ENV=test ENABLE_EVENT_WORKER=false npm test` ve `contract.check.mjs`.
5. Bu dosyada Adım 5'i ✅ yap, kullanıcıya rapor ver ve **Adım 6 için onay iste.** Adım 6'ya başlamadan önce sorulacak kararlar:
   - Mevcut hesap bazlı `access_permissions` kayıtları geçişte ne olacak (tüm profillere mi yayılsın, iptal mi edilsin)?
   - `/users/:id/...` uçları profil izniyle nasıl çalışacak (izinli profillerin birleşimi mi, kaldırılacak mı)?

### Bu sohbette yapılanların kısa kronolojisi

1. `GELISTIRME_DURUMU.md` okundu; Adım 3'ün bağımsız incelemesi yapıldı (1 kritik, 3 yüksek, 4 orta, 4 düşük) ve tamamı düzeltildi. `006` gerçek DB'lere uygulandı (yedek: `~/ulgen_yedek/*_20261203_142036.sql`). 18/18.
2. Adım 4 (`POST /measurements/batch`, v1.6) yazıldı; inceleme (1 yüksek, 2 orta, 2 düşük) düzeltildi. 19/19.
3. Kullanıcı Adım 5 yaklaşımını onayladı; `007` + kod + belge + Grup [20] testleri yazıldı. İzole DB'de 20/20. İnceleme alt ajanı kota nedeniyle durdu → Adım 5 burada kaldı.
