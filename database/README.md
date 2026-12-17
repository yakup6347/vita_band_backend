# ÜLGEN veritabanı

MySQL 8+ (yerelde 8.0.46 ve 9.4 ile doğrulandı). Tüm bağlantılar UTC kullanır (`time_zone = '+00:00'`). Güncel şema: **v2 (`schema.sql`) + migration `003`–`015`, 27 tablo**.

Bu dosya veritabanıyla ilgili tek kaynaktır: kurulum, migration listesi, veri kuralları ve doğrulama geçmişi. API alanları için [endpoint.md](../endpoint.md), proje durumu için [GELISTIRME_DURUMU.md](../GELISTIRME_DURUMU.md).

## 1. Dosyalar

| Dosya | Ne için |
|---|---|
| `schema.sql` | DB ekibinin v2 şeması (kayıt, `CREATE DATABASE`, `DROP` içermez). **Değiştirilmez**; boş kurulumda ilk adımdır |
| `migrations/001_…` | v1 şeması; yalnızca tarihçe |
| `migrations/002_…` | v1 → v2 birleşik geçişi (DB ekibi) |
| `migrations/003_…` – `015_…` | Backend geçişleri (aşağıdaki tablo) |
| `setup_local.sh` | Kurulum/güncelleme betiği (aşağıda) |
| `preflight.sql` | v1 → v2 öncesi salt okunur uyumluluk kontrolü |
| `sample_data.sql` | Yalnızca izole, boş kurulum için örnek veri. Asıl veritabanına yüklenmez; sahte hesaplar pasiftir |
| `queries.sql`, `audit.sql` | Örnek salt okunur sorgular ve v2 denetim çıktısı (karar üretmez, sayıları gösterir) |
| `examples/telemetry_v2_transaction.sql` | Yeni telemetri alanları örneği; sonunda ROLLBACK yapar |
| `activity_codes.json` | BLE ACT kimliği (0–8) ↔ `activity_code` eşlemesi |
| `tests/static_verification.json` | DB ekibinin statik doğrulama kaydı |

Migration doğrulama betikleri `tests/` altındadır: `profile-access-migration.check.mjs` (008), `profile-config-migration.check.mjs` (009), `event-lifecycle-migration.check.mjs` (010), `push-migration.check.mjs` (011). Her biri yalnız kendi oluşturduğu geçici veritabanını kullanır ve yönetici bağlantısını `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` değişkenlerinden alır.

## 2. Kurulum ve güncelleme

```bash
bash database/setup_local.sh
```

Betik MySQL root şifresini sorar (`read -s`; şifre hiçbir yere yazılmaz). `.env` içindeki `DB_NAME` ve test veritabanı `<DB_NAME>_test` için şunları yapar:
1. Durumu algılar: `none`, `empty`, `v1`, `v2`, `v21` (003 uygulanmış).
2. Değişiklikten önce dolu veritabanının yedeğini alır: `~/ulgen_yedek/<db>_<tarih>.sql`.
3. Eksik migration'ları uygular. 004 ve sonrası için `schema_migrations` tablosuna bakar; her migration dosyası kendi kaydını ekler.
4. Uygulama kullanıcısını (`DB_USER`) `.env` şifresiyle eşitler. Yetkiler yalnızca SELECT/INSERT/UPDATE/DELETE'tir.

`ENV_FILE` ve `HOME` ortam değişkenleriyle farklı bir `.env` veya yedek konumu verilebilir.

Elle uygulama sırası (her dosya **bir kez**):

| Veritabanı durumu | Uygulanacak dosyalar |
|---|---|
| Boş | `schema.sql` → `003` → `004` → … → `015` |
| v1 | `preflight.sql` (kontrol) → `002` → `003` → … → `015` |
| v2 (002 uygulanmış) | `003` → … → `015` |
| 003 veya sonrası | `schema_migrations` tablosunda olmayanlar, sırayla |

**Uyarılar**
- DDL otomatik commit yapar. Migration dosyaları tek transaction değildir ve tekrar çalıştırılamaz.
- Uygulamadan önce yazma trafiğini durdurun ve yedek alın. Hata olursa dosyayı baştan çalıştırmayın; yedekten dönün.
- `mysql` istemcisini `--force` ile çalıştırmayın.
- Yeni migration önce geçici, izole bir MySQL örneğinde denenir, sonra `setup_local.sh` ile gerçek veritabanlarına uygulanır.

## 3. Migration listesi

| No | API sürümü | Özet |
|---|---|---|
| 001 | — | v1 şeması (tarihçe) |
| 002 | — | DB ekibi v2: uyarı/kritik eşikler, `fall_thresholds` (m/s²), telemetri alanları, `manual_sos`, birleşik FK'ler |
| 003 | 1.2 | `devices.active_activity_code`, `applied_config_version`; `events.activity_code`, `is_test`; `devices.is_active` = "kayıt kullanımda" |
| 004 | 1.3 | Rol (`monitored`/`follower`), `token_version`, `refresh_tokens`, `auth_tokens`, `schema_migrations` |
| 005 | 1.4 | `profiles` (yumuşak silme, fotoğraf bilgisi, `UNIQUE(id, user_id)`) |
| 006 | 1.5 | Bileklik–profil: `devices.profile_id`, `retired_at`, `active_device_code`; `device_assignments`, `device_transfers`; `measurements.profile_id` |
| 007 | 1.7 | `measurements.fall_detected`, `impact_g`; `movement` artık `NULL` varsayılanlı |
| 008 | 1.8 | `access_permissions.profile_id` (profil bazlı izin); olaylarda kalıcı `profile_id` |
| 009 | 1.9 | `profile_thresholds`, `profile_fall_thresholds`, `device_config_sync` (CFG_READY/OK/ERR) |
| 010 | 1.10 | Olay önemi/açıklaması/koşul tarihleri; `event_conditions`, `event_ingestions` |
| 011 | 1.12 | Push: bildirim kategorileri ve aşamaları, `notification_preferences`, `push_deliveries`, `push_attempts`, token kuşakları |
| 012 | 1.13 | BLE bağlantı durumu: `devices` durum sütunları, `device_connection_events` |
| 013 | 1.14 | Hesap silme (`users.deleted_at`, `data_purged_at`), `app_versions`, `support_tickets` |
| 014 | 1.15 | `devices.last_seen_at` → `DATETIME(3)`; `measurements.sample_id`, `users.email`, `device_transfers.to_email` harmanlaması `utf8mb4_0900_as_ci` |
| 015 | 1.16 | Firmware v4 genel düşme yuvası: dört aktivite CHECK'ine `general` eklenir; mevcut düşme satırı olan her hesap ve her profil için varsayılan `general` satırı (5.5 / 20.0 / 1.4 / 5000) |

### 3.1. v2 temel şeması (`schema.sql`, `002`)

- **`thresholds`:** uyarı ve kritik alanlar (`hr_*_bpm`, `spo2_*_percent`, `gsr_*_delta_pct`) ve `config_version`.
  - `is_enabled = 1` için 8 alanın hepsi dolu olmalıdır.
  - Eski `min/max_*`, `fall_impact_threshold_g`, `stress_threshold` sütunları korunur ama API kullanmaz.
- **`fall_thresholds`:** `(user_id, activity_code)` anahtarlıdır, birimi m/s²'dir.
- **`measurements`:** `activity_code`, `config_version`, `gsr_change_pct`, `gsr_baseline_valid`, `fall_candidate`, `severity_level` ve ivme alanları (`accel_*_mps2`).
  - Geçersiz bayrakla dolu değer ve `heart_rate_bpm <= 0` reddedilir.
  - `UNIQUE(device_id, sample_id)`.
- **`events`:** `manual_sos` türü vardır. Birleşik FK'ler iki şeyi garanti eder: olay sahibi cihaz sahibiyle aynıdır, olayın cihazı bağlı ölçümün cihazıyla aynıdır.

### 3.2. Backend migration'larının önemli kuralları

- **003:**
  - `is_active` artık "kayıt kullanımda" anlamındadır. Geçiş, mevcut tüm cihazları `TRUE` yapar.
  - v1'den gelen kullanıcıların boş v2 eşikleri sessizce doldurulmaz. Bu durumda `device-config` 409 döner; önce eşik PUT edilmelidir.
- **004:** Ham refresh token ve e-posta kodları saklanmaz; yalnızca SHA-256 hash tutulur.
- **005:** `photo_url` sütun değildir. Dosyalar `UPLOAD_DIR/profile-photos/` altında rastgele adla saklanır ve statik sunulmaz. Sahipsiz dosyaları saatlik görev siler.
- **006, sahiplik dönemi modeli:**
  - `fk_events_device_owner` (`ON UPDATE RESTRICT`) cihaz satırının sahibinin değişmesine izin vermez.
  - Bu yüzden başka hesaba devirde eski satır `retired_at` ile kapatılır ve yeni sahip için aynı `device_code` ile yeni satır açılır.
  - `device_code` yalnızca emekli olmayan kayıtlar arasında benzersizdir (`uq_devices_active_code`).
- **007:** Bilinmeyen değer uydurulmaz. Gönderilmeyen opsiyonel alanlar `NULL` kalır.
- **008:**
  - Mevcut izinler durum ve zamanlarıyla mevcut aktif profillere taşınır; kabul edilmiş izin yeniden onay istemez.
  - Yeni profiller paylaşılmaz.
  - Profilsiz eski izin `profile_id = NULL` ile tarihçe olarak kalır ve okuma yetkisi vermez.
  - Olayların profili yalnız güvenilir bağlı ölçümden doldurulur.
- **009:**
  - Hesap eşikleri aktif profillere NULL değerler, sürüm ve tarih korunarak kopyalanır. Eksik düşme aktivitelerine firmware varsayılanı eklenir.
  - `device_config_sync` yalnızca CFG_OK ile başarı kaydeder. Eski heartbeat sürüm beyanları geçişte temizlenir.
- **010:**
  - Eski olayların kimlik, durum, deadline, ölçüm bağı ve tarihleri korunur.
  - Bilinmeyen açıklama ve koşul bitişi `NULL` kalır.
  - İki olay anahtarı sütunu aynı binary collation'ı kullanır.
- **011:**
  - Bildirim türleri dört kategoriye taşınır; eski countdown/emergency aşaması `delivery_stage` olur.
  - Duplicate kayıtlar silinmez, arşivlenir.
  - Belirsiz eski `sending` kayıtları tekrar gönderilmez.
  - Yetkisiz, SMS veya süresi dolmuş kuyruk iptal edilir.
- **012:**
  - `last_data_received_at`, mevcut ölçümlerin en yeni `received_at` değerinden doldurulur.
  - Geçmiş BLE durumu bilinmediği için `NULL` kalır.
  - `updated_at` değişmez.
  - `device_connection_events` tablosunda `(device_id, client_event_id)` tekildir ve `is_unexpected` nedenle CHECK üzerinden tutarlıdır.
- **013:**
  - CHECK kuralları: `deleted_at` dolu ise hesap pasif olmalıdır; temizlik zamanı silme zamanını gerektirir.
  - `refresh_tokens.revoke_reason` ve `device_assignments.unassign_reason` listelerine `account_deleted` eklendi.
  - `app_versions` platform başına (`android`, `ios`) `1.0.0` ile başlar.
  - `support_tickets` tablosunda kategori, durum, hata kodu ve sürüm biçimi CHECK ile korunur.
- **014:**
  - `devices.last_seen_at` milisaniye tutar. Önceden saniyeye yuvarlandığı için `measured_at` değerinin ilerisine geçebiliyordu. Mevcut değerler korunur (kesir `.000`).
  - `measurements.sample_id` büyük/küçük harfe duyarsız, aksana duyarlı karşılaştırılır (`e` ≠ `é`). Yeni eşitlik eskisinden daha ince olduğu için mevcut satırlarda `uq_measurements_sample` çakışması oluşamaz.
  - `users.email` ve `device_transfers.to_email` aksana duyarlı olur: `josé@…` ile `jose@…` artık aynı hesap sayılmaz (önceden aksanlı adresle diğer hesaba giriş yapılabiliyordu). Adresler küçük harfle saklandığından büyük/küçük harf davranışı değişmez.
  - Yalnızca dört `ALTER TABLE ... MODIFY COLUMN`; tablo yeniden yazılır, büyük `measurements` tablosunda kısa süreli kilit beklenir.
- **015:**
  - `fall_thresholds`, `profile_fall_thresholds`, `profile_thresholds` ve `device_config_sync` aktivite CHECK'leri yeniden kurulur; liste `general` (firmware 255 yuvası) ile genişler.
  - `general` satırı yalnızca eksikse eklenir (`INSERT IGNORE`): `thresholds` satırı ve en az bir düşme satırı olan hesaba, her `profile_thresholds` satırı için profile. `config_version` sahibin güncel sürümünü alır; böylece cihaz onayı bayatlamaz.
  - Mevcut satırlar ve sürümler değişmez; bilinmeyen değer uydurulmaz, yalnız firmware varsayılanı yazılır.

### 3.3. Kişisel veri ve hesap silme (013)

Politika [endpoint.md §3.15](../endpoint.md) içinde. Veritabanı açısından:
- **Silme anında:** `users` satırı silinmez, anonimleşir (FK çapası olarak kalır). E-posta `deleted-<id>-<rastgele>@deleted.invalid` olur, şifre `'!'` (kullanılamaz) olur.
- **Temizlikte** (`src/services/account.service.js → purgeUserData`):
  - Ölçüm, olay, bildirim, token, acil kişi, eşik ve erişim kayıtları kalıcı silinir.
  - Profil ve bileklik satırları anonim kalır.
  - `device_assignments` ve `device_transfers` korunur.
- `ACCOUNT_DATA_RETENTION_DAYS` saklama süresini belirler (varsayılan 0 gün).
- Yedekten geri yükleme yapılırsa `deleted_at` dolu hesaplar için temizlik yeniden çalıştırılmalıdır.

## 4. Veri kuralları

**Birimler ve eşikler**
- **Nabız eşikleri:** `hr_critical_low < hr_warning_low < hr_warning_high < hr_critical_high`, hepsi pozitif.
- **SpO₂:** 0–100 arası; kritik alt değer uyarı alt değerinden küçüktür.
- **GSR:** Eşikler baz değere göre değişim yüzdesidir (`0 ≤ uyarı < yüksek`). GSR değişimi bir stres skoru değildir.
- **Düşme eşikleri:**
  - İvme alanları m/s², süre ms'dir.
  - `darbe > serbest düşüş > 0` ve hareketsizlik std'si `> 0` olmalıdır.
  - Eski `fall_impact_threshold_g` g birimindedir ve yeni alanlarla birbirinin yerine kullanılmaz.

**Metin karşılaştırma (harmanlama)**
- Tablolar varsayılan `utf8mb4_0900_ai_ci` kullanır (büyük/küçük harf ve aksan duyarsız).
- Kimlik niteliğindeki sütunlar daha sıkıdır:
  - `users.email`, `device_transfers.to_email`, `measurements.sample_id`: `utf8mb4_0900_as_ci` (aksan duyarlı, harf duyarsız; 014).
  - `events.event_key`, `event_ingestions.event_key`: `utf8mb4_0900_bin`; `device_connection_events.client_event_id`: `ascii_bin`.

**Ölçümler**
- **Geçersiz değer:** `NULL` ve ilgili `*_valid = false` ile saklanır; `-1` kabul edilmez.
- **`gsr_raw`:** Yalnızca gerçek ham ADC değeri varsa doldurulur. `gsr_change_pct` doluysa `gsr_baseline_valid` ve `gsr_valid` true olmalıdır.
- **`stress_index`:** Tanımlı bir algoritma yoksa `NULL` kalır; yüzde değişimi buraya kopyalanmaz.
- **`severity_level`:** 0 normal, 1 uyarı adayı, 2 kritik adayı, `NULL` bilinmiyor. SQL seviye hesaplamaz.
- **`activity_code`:** Kullanıcının seçtiği test modudur, cihazın tanıdığı hareket değildir. `movement` ayrı bir eski alandır.
- **İvme alanları:** `DECIMAL(10,4)`, m/s² cinsinden. Magnitude otomatik hesaplanmaz.
- **Tekrar gönderim:** Aynı `sample_id` farklı veriyle gelirse sessizce ezilmez; backend bunu `conflict` ya da `failed` olarak raporlar.

**Ayar sürümü:** `config_version` profil başına tek sayaçtır ve 1'den başlar. Ölçümde sürüm bilinmiyorsa `NULL` kalır. CFG_OK onayı `device_config_sync` tablosunda tutulur. Geçmiş ayar sürümlerinin anlık görüntüsü saklanmaz.

**JSON ve zaman**
- **Biçim:** API snake_case kullanır. Kimlikler string döner (BIGINT hassasiyeti korunur); eksik değer `null` olur.
- **Saklama:** DATETIME saat dilimi taşımaz, değerler UTC olarak yazılır. API ISO 8601 `Z` biçimiyle döndürür.
- **Zaman kaynakları:**
  - `measured_at` telefonun BLE alım zamanıdır.
  - `received_at`, `created_at`, deadline ve benzeri sunucu alanları istemciden kabul edilmez.

**Yetki:** FK'ler yetki sağlamaz. Erişim izni, token sahibi ve bildirim alıcısı kontrolleri backend'dedir.

## 5. Doğrulama geçmişi

- **2 Aralık 2026, DB ekibi (MySQL 9.4.0):**
  - v1 yedeği ayrı kopyaya yüklendi; birleşik `002` hatasız çalıştı (55 CHECK, 17 FK).
  - Asıl `ulgen` veritabanında preflight temiz çıktı. Migration sonrası audit'te kayıt sayıları korunmuştu, devre dışı CHECK ve olay ilişki uyumsuzluğu yoktu.
  - Bu doğrulama API, mobil veya cihaz entegrasyonunu kapsamaz.
- **Backend migration'ları (003–013):** Her biri önce izole bir MySQL örneğinde boş kurulumla (`schema.sql` + migration'lar) ve dolu bir kopyada denendi, sonra `setup_local.sh` ile gerçek `ulgen` ve `ulgen_test` veritabanlarına uygulandı. Adım bazlı sonuçlar [GELISTIRME_DURUMU.md](../GELISTIRME_DURUMU.md) içindedir.
- **015 (17 Aralık 2026):** İzole MySQL 8.0.46'da boş kurulumla ve örnek veriyle (özel eşikli hesap, düşme satırlı/satırsız profiller) denendi: yalnız eksik `general` satırları eklendi, mevcut satırlar ve sürümler değişmedi, geçersiz kod CHECK ile reddedildi. Tüm test ve QA paketleri 015 uygulanmış şemada geçti. **Gerçek veritabanlarına henüz uygulanmadı.**
- **014 (4 Aralık 2026):** İzole MySQL 8.0.46'da boş kurulumla ve QA yük testi verisiyle (~320 bin ölçüm) denendi; tüm test paketleri 014 uygulanmış şemada geçti. **Gerçek `ulgen` ve `ulgen_test` veritabanlarına henüz uygulanmadı** (`bash database/setup_local.sh` bekliyor).
