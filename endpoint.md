# ÜLGEN API SÖZLEŞMESİ
**Versiyon:** 1.16
**Backend:** Node.js – Express, saf JavaScript (ES Modules), mysql2
**Mobil uygulama:** Flutter
**Bileklik:** ESP32-WROOM-32 (MPU6050, MAX30102, analog GSR) – yalnızca BLE
**Veritabanı:** MySQL 8

**Veri yolu:**

```text
ESP32 ──BLE──▶ Flutter uygulaması ──HTTPS + JWT──▶ Node.js API ──▶ MySQL
```

ESP32'de Wi-Fi yoktur; backend'e hiçbir istek doğrudan cihazdan gelmez. Tüm istekleri oturum açmış kullanıcının telefonu gönderir.

Bu dosya yalnızca API sözleşmesidir; koddaki `endpoint.md §x` yorumları bu bölüm numaralarına başvurur.
- Sürüm geçmişi ve adım notları: [GELISTIRME_DURUMU.md](GELISTIRME_DURUMU.md).
- Veritabanı ve migration ayrıntıları: [database/README.md](database/README.md).

---

## 1. Genel API standartları

**Base URL**

| Ortam | Adres |
|---|---|
| Yerel geliştirme | `http://localhost:3000/api/v1` |
| Test | `https://api-test.ulgen.example/api/v1` (yer tutucu, kesinleştirilecek) |
| Canlı | `https://api.ulgen.example/api/v1` (yer tutucu, kesinleştirilecek) |

Test ve canlı ortamda yalnızca HTTPS kullanılır. HTTP yalnızca yerel geliştirme içindir.

**Başarılı cevap formatı**

```json
{
  "success": true,
  "message": "İşlem başarılı.",
  "data": {}
}
```

**Hatalı cevap formatı**

```json
{
  "success": false,
  "message": "İşlem gerçekleştirilemedi.",
  "error": {
    "code": "VALIDATION_ERROR",
    "details": null
  }
}
```

**Genel kurallar**
- JSON alanları `snake_case` formatındadır.
- ID değerleri string olarak gönderilir.
- Tarihler UTC ve ISO 8601 formatındadır (`2026-12-02T12:30:15.250Z`).
- Sayısal ölçümler JSON number'dır.
- Boş listeler `[]`, boş değerler `null` olur. **Geçersiz sensör değeri için `-1` veya `0` kullanılmaz; `null` gönderilir.**
- `created_at`, `updated_at` ve bölüm 13'teki sunucu zamanları backend tarafından yönetilir.
- Şifre hash'leri ve push token değerleri API cevaplarında bulunmaz.
- Eşiklerdeki ivme birimi her yerde **m/s²**'dir (API, veritabanı, ESP32 ayar protokolü).
- Metin uzunlukları aksi belirtilmedikçe Unicode karakter (kod noktası) olarak sayılır; bir emoji 1 karakterdir. Eşleşmemiş UTF-16 surrogate içeren metin 422 alır.
- `POST`/`PUT` gövdesi bir JSON nesnesi olmalıdır; dizi veya ilkel değer 400, bozuk JSON 400, 100 KB üstü gövde 413 döner.
- Alan doğrulama hataları her zaman 422 `VALIDATION_ERROR` döner ve `error.details` en az bir `{ "field", "reason" }` öğesi içerir (12).
- **Tarih filtreleri (tüm liste uçları):** `start_date`, `end_date` YYYY-MM-DD veya saat dilimli ISO 8601 olur. Yalnız tarih verilen `end_date` o günün tamamını kapsar (UTC 23:59:59.999'a kadar). Boş, saat dilimsiz tarih-saat veya geçersiz takvim tarihi 400 döner.
- **Sayfalama (tüm liste uçları):** `page` 1 veya üstü tamsayı, varsayılan 1. `limit` 1–100 tamsayı, varsayılan 20. Sayı olmayan veya 1'den küçük değer varsayılana döner, 100'den büyük `limit` 100'e indirilir; bu durumlar hata vermez. Sonuç boşsa `total_pages` 0'dır. Taşan sayfa (ör. `page=99999999999999999999`) 400 döner.

**Kimlik doğrulama**

Tüm uçlar (`/auth/*` hariç):

```http
Authorization: Bearer ACCESS_TOKEN
Content-Type: application/json
```

Erişim token'ı 1 saat geçerlidir. Süresi dolunca (401) uygulama `POST /auth/refresh` ile yeni token alır (3.8).

Token yalnızca sunucunun ürettiği biçimde kabul edilir: HS256 imza, `exp`, `userId`, `tv` (token sürümü) ve açık bir oturum ailesine ait `fid` zorunludur. Eksik veya farklı türde claim içeren token 401 alır. Canlı ortamda (`NODE_ENV=production`) `JWT_SECRET` en az 32 karakter tanımlı değilse sunucu başlamaz.

Tüm `/api/v1` yanıtları varsayılan olarak `Cache-Control: private, no-store` taşır (gövde ayrıştırma hataları dahil); yalnızca `GET /app/version` kısa süre önbelleklenebilir.

**Yetki modeli**

| Yol | Kim erişir | İzin |
|---|---|---|
| `/me`, `/me/access`, `/me/push-tokens`, `/me/notifications` | Token'daki kullanıcı (her rol) | Kendi hesabı |
| Diğer `/me/...` | Token'daki kullanıcı, `role = monitored` | Kendi verisi üzerinde okuma/yazma. `follower` için 403 (3.13) |
| `/profiles/...` | Token'daki kullanıcı | Okuma (liste, detay, fotoğraf, ölçüm, olay, eşik): profil sahibi veya kabul edilmiş profil izni olan kullanıcı (her rol). Yazma, silme, eşleştirme ve senkronizasyon: yalnızca sahibi (`role = monitored`); `follower` için 403. Başkasının, izinsiz veya silinmiş profil için 404 (14) |
| `/devices/{device_id}/transfer` | Token'daki kullanıcı, `role = monitored` | Taşıma ve devir başlatma/iptal: bilekliğin sahibi. Devri kabul: yalnızca devirde belirtilen e-postaya sahip hesap + geçerli kod (15.4) |
| `/measurements/batch` | Token'daki kullanıcı, `role = monitored` | `profile_id` ve `device_id` kullanıcıya ait, aktif olmalı ve bileklik o an bu profile atanmış olmalı (aksi hâlde 404 / 409). `follower` için 403 |
| `/me/devices/:deviceId/...` | Token'daki kullanıcı | Cihaz `user_id`'si token'daki kullanıcıya ait ve cihaz aktif olmalı; aksi hâlde 404 |
| `/users/:id/...` | Token'daki kullanıcı | `:id` kendisi **veya** `access_permissions` içinde `status = accepted` ve `revoked_at IS NULL` olan bir izin var. Yalnızca GET. Aksi hâlde 403 |

Kullanıcı kimliği hiçbir yazma işleminde URL'den veya gövdeden alınmaz; token'dan belirlenir.

---

## 2. BLE → API eşlemesi

Bu bölüm ESP32 firmware'i ile Flutter ve backend arasındaki ortak sözleşmedir. Kaynak: `esp32_project/src/main.cpp`, **firmware v4** ("2026-12-16 v4-ble-eslesme"). v1.16 öncesindeki sözleşme (`hr,spo2,gsr,fall,level` paketi, `ACT` komutu, düz `SOS` metni) bu firmware'le geçersizdir.

### 2.1. BLE servisi ve bağlantı

| Karakteristik | UUID | Yön | İçerik |
|---|---|---|---|
| Servis | `6e400001-b5a3-f393-e0a9-e50e24dcca9e` | — | Yayında ilan edilir |
| Veri | `6e400003-b5a3-f393-e0a9-e50e24dcca9e` | Cihaz → telefon (notify) | `M,…` ölçüm, `E,…` olay, `D,…` tanı paketleri |
| Ayar | `6e400002-b5a3-f393-e0a9-e50e24dcca9e` | Telefon → cihaz (write) | Ayar ve `ACK` komutları (2.4, 2.5) |
| Durum | `6e400004-b5a3-f393-e0a9-e50e24dcca9e` | Cihaz → telefon (notify) | `CFG_READY,<sürüm>`, `CFG_OK,<sürüm>`, `CFG_ERR,<sebep>`, `GSR_CAL_STARTED`, `BOOT,<sebep>,<çalışma_sn>` |

- Bluetooth açılışta **kapalıdır**; bileklikteki BLE düğmesine (GPIO26) kısa basış açar/kapatır. SOS basıldığında Bluetooth otomatik açılır.
- Bağlantı **şifrelidir** (LE Secure Connections, Just Works, kalıcı eşleşme). İlk eşleşen telefon kaydedilir; sonra yalnızca o telefon kabul edilir. BLE düğmesine 10 sn basılı tutmak kayıtlı telefonu siler. 15 sn içinde şifrelenmeyen bağlantı koparılır.
- Telefon bağlanınca **MTU 185** istemeli (olay paketleri 20 bayttan uzundur) ve veri ile durum karakteristiklerine abone olmalıdır. Cihaz abonelikten 1,5 sn sonra veri gönderir.
- Yayın adı tüm bilekliklerde `GuardianBand`'dir; tekil kimlik yayınlanmaz. Android'de `device_code` olarak bilekliğin BLE adresi kullanılır (3.4).

### 2.2. Ölçüm paketi (`M`) → ölçüm JSON'u

Cihaz bağlıyken saniyede bir gönderir:

```text
M,<hr>,<spo2>,<gsrDelta>,<fall>,<act>      örnek: M,78,98,12,0,1
```

| BLE alanı | Değer | API alanı (`POST /measurements/batch`, 4.4) | Dönüşüm |
|---|---|---|---|
| `hr` | Tamsayı BPM, geçersizse `-1` | `heart_rate` | `-1` → `null` |
| `spo2` | Tamsayı %, geçersizse `-1` | `spo2` | `-1` → `null` |
| `gsrDelta` | Kişisel baza göre **mutlak** değişim %, 0–999; baz hazır değilse `-1` | `gsr_change` | `-1` → `null` |
| `fall` | `0` / `1` | `fall_candidate` | Doğrudan |
| `act` | Cihazın algıladığı aktivite 0–5, emin değilse `255` | `activity_code` | 2.3 tablosu; `255` → `null` |
| — | Telefonun paketi aldığı an | `measured_at` | Bölüm 13 |
| — | Telefonun ürettiği UUID | `sample_id` | Bölüm 4 |
| — | Cihazın en son `CFG_OK` verdiği ayar sürümü | `config_version` | 2.4; bilinmiyorsa `null` |

**Önemli notlar**
- Paket **`level` taşımaz.** Fizyolojik önemi sunucu profil eşikleriyle hesaplar (7.2). `level` gönderilmez.
- `fall=1`, cihaz düşmeyi doğruladıktan sonra **8 saniye** boyunca 1 kalır. Düşme olayı aynı anda `E,FALL` paketiyle ayrıca gelir (2.5). Ölçümdeki `fall_candidate` yalnızca saklanır, olay açmaz.
- `gsr_change` bir stres skoru değildir ve değişimin yönünü taşımaz.
- Pakette zaman damgası, ham GSR, pil, temas bilgisi ve RMSSD yoktur; bu alanlar gönderilmez veya `null` kalır.

### 2.3. Aktivite kodları

Firmware v4 aktiviteyi ivmeölçer/jiroskop verisinden **kendisi sınıflandırır** ve o sınıfın düşme eşiklerini kullanır. Telefon aktivite seçmez; `ACT` komutu kaldırılmıştır.

| BLE `act` | `activity_code` | Açıklama | Cihazda düşme yuvası |
|---|---|---|---|
| 0 | `rest` | Dinlenme | Var |
| 1 | `slow_walk` | Yavaş yürüme | Var |
| 2 | `fast_walk` | Hızlı yürüme | Var |
| 3 | `sit_stand` | Otur-kalk | Var |
| 4 | `carry_swing` | Kol sallama / elde taşıma | Var |
| 5 | `stairs` | Merdiven | Var |
| 255 | ölçüm/olayda `null`; eşiklerde `general` | Belirsiz (sınıflandırıcı emin değil) | Var (genel yuva) |
| — | `soft_surface_drop` | Yumuşak zemine bırakma (test senaryosu) | Yok |
| — | `sudden_direction_change` | Ani yön değişimi | Yok |
| — | `safe_fall_test` | Güvenli düşme denemesi | Yok |

- API her zaman metin kodu kullanır; sayısal değer yalnızca BLE'de ve profil eşiği PUT'unda (`activity_id`, 16.1) geçer. Listede olmayan kod 422 döner.
- `general` yalnızca düşme eşiği kodudur (`/me/fall-thresholds/general`, `activity_id: 255`); ölçüm ve olaylarda kullanılmaz.
- **`safe_fall_test` cihaz verisinden asla türetilmez.** Bu kodla gönderilen olay test sayılır (`is_test = true`) ve takipçilere bildirim gitmez. Yalnızca kullanıcı uygulamada test modunu elle seçtiğinde olay `activity_code` alanında kullanılır.

### 2.4. Ayar protokolü ↔ eşik API alanları

Telefon cihaza yazacağı paketi `GET /profiles/{profile_id}/device-config` (16.2) ile alır ve `ble_commands` dizisini sırayla ayar karakteristiğine yazar:

```text
BEGIN,<config_version>
HR,<hr_critical_low_bpm>,<hr_warning_low_bpm>,<hr_warning_high_bpm>,<hr_critical_high_bpm>
O2,<spo2_critical_low_percent>,<spo2_warning_low_percent>
GS,<gsr_warning_delta_pct>,<gsr_high_delta_pct>
F1,<act>,<freefall_threshold_mps2>,<impact_threshold_mps2>       × 7 (act = 0,1,2,3,4,5,255)
F2,<act>,<still_std_threshold_mps2>,<still_duration_ms>          × 7
COMMIT
```

- Paket 19 komuttur. Her komut ayrı yazılabilir ya da tek yazımda `\n` veya `;` ile ayrılabilir (komut başına en fazla 71 karakter).
- `BEGIN` sürümsüz gönderilirse cihaz `CFG_ERR,NO_VERSION` döner. Cihaz `CFG_READY,<sürüm>` ile hazır olduğunu, `CFG_OK,<sürüm>` ile uyguladığını bildirir.
- 17 satırın (HR, O2, GS, 7 × F1, 7 × F2) hepsi gelmeden `COMMIT` yapılırsa `CFG_ERR,MISSING`; aralık dışı değerde `CFG_ERR,RANGE` döner ve cihaz eski ayarı korur. Bilinmeyen yuva `CFG_ERR,ACTIVITY`, bilinmeyen komut `CFG_ERR,COMMAND` döner. Backend aynı aralıkları uygular (6.2, 6.4).
- `CFG_READY`, `CFG_OK` ve `CFG_ERR` telefon tarafından 16.3'e bildirilir. `CFG_OK` sonrası ölçümlerde `config_version` bu sürümle gönderilir.
- İsteğe bağlı `SB,<ms>` (SOS düğmesinde "İYİYİM" için basılı tutma süresi, 2000–15000) backend paketinde yoktur; gönderilmezse cihaz mevcut değeri korur.
- Diğer komutlar: `GCAL` GSR baz seviyesini yeniden ölçtürür (30 sn, bu sürede `gsrDelta = -1`); `STATUS` ayarı seri porta yazar; `DEBUG,1`/`DEBUG,0` `D,…` tanı paketlerini açar/kapatır; `QCLEAR` yalnızca testte kullanılır.

### 2.5. Olay paketleri (`E`) ve onay (`ACK`)

Cihaz olayları kalıcı bir kuyrukta (en fazla 12) tutar ve telefon `ACK,<id>` gönderene kadar 3 saniyede bir yeniden gönderir. SOS önceliklidir.

```text
E,SOS,<id>,<çalışma_ms>,<gecikmeli>,<act>
E,FALL,<id>,<çalışma_ms>,<gecikmeli>,<act>
E,OK,<id>,<çalışma_ms>,<gecikmeli>,<act>,<ref_id>
```

| Alan | Anlamı |
|---|---|
| `id` | Cihazın olay numarası (kalıcı sayaç, yeniden başlatmada sıfırlanmaz) |
| `çalışma_ms` | Olayın cihaz açılışından itibaren milisaniye cinsinden zamanı |
| `gecikmeli` | `1`: olay bağlantı yokken veya önceki açılışta oluştu |
| `act` | Olay anındaki aktivite (2.3) |
| `ref_id` | `OK` için kapatılan olayın `id`'si |

| Paket | Telefonun yapacağı |
|---|---|
| `E,SOS` | `POST /me/devices/{device_id}/events` ile `event_type: "manual_sos"` (7.1) |
| `E,FALL` | Aynı uç ile `event_type: "fall"` (7.1) |
| `E,OK` | "İYİYİM": SOS düğmesine basılı tutularak açık olay kapatıldı. `ref_id`'ye karşılık gelen olay `pending` ise `PUT /me/events/{id}` `{"action":"cancel"}`, `escalated` ise `{"action":"resolve"}` (7.4). SOS her zaman `escalated` olduğundan `resolve` gerekir |

- **`event_key`:** Telefon her yeni cihaz olayı için bir UUID üretir ve eşlemeyi kalıcı saklar. Eşlemenin anahtarı bileklik + `(id, tür, çalışma_ms)` üçlüsüdür; değeri `event_key`, gönderilen `detected_at`/`activity_code` ve sunucunun döndürdüğü olay `id`'sidir. Cihaz yeniden gönderimde aynı üçlüyü yollar; telefon aynı UUID'yi **ve aynı gövdeyi** gönderir, sunucu tekrarı ikinci olay olarak kaydetmez. Aynı `id` farklı tür veya `çalışma_ms` ile gelirse cihaz belleği silinmiş ve numaralar baştan başlamıştır: yeni UUID üretilir. Cihaz `id`'si doğrudan anahtar yapılmaz.
- **`ACK,<id>`:** Olay telefonda kalıcı kuyruğa yazılınca gönderilir. Sunucuya ulaşmayı beklemek gerekmez, ama kayıt yapılmadan ACK gönderilmez; aksi hâlde olay kaybolur.
- **`detected_at`:** Paketin telefona **ilk** ulaştığı an; yeniden gönderimlerde değişmez. `gecikmeli = 1` olsa da geriye dönük zaman hesaplanmaz. Sebep: `BOOT,<sebep>,<çalışma_sn>` (her bağlantıda bir kez, birim **saniye**) yalnızca o anki açılışın süresini verir. Olay paketi açılış kimliği taşımadığından önceki açılıştan kalan olay, bu açılışta bağlantısız oluşan olaydan ayırt edilemez. Kesin zaman için firmware'in olay paketine açılış sayacı eklemesi gerekir; eklenirse bu kural geriye uyumlu biçimde genişletilir. Geri sayım zaten sunucu kabul anından başladığından alarm akışı etkilenmez. Telefon düşme ve SOS olayları, daha yeni ölçümler işlenmiş olsa da reddedilmez (7.1).
- `act = 255` ise `activity_code: null` gönderilir.

> **Güvenlik notu:** Eşleşme Just Works'tür (PIN yok). Bluetooth açıkken ve kayıtlı telefon yokken menzildeki ilk telefon eşleşebilir. Kayıtlı telefon varsa yabancı eşleşmeler reddedilir.

---

## 3. Hesap, oturum ve cihaz işlemleri

Alt bölümler: kayıt ve giriş (3.1–3.3), cihazlar (3.4–3.7), oturum ve hesap güvenliği (3.8–3.13).

### 3.1. Kullanıcı kaydı

**POST** `/auth/register`

Request:

```json
{
  "full_name": "Meryem Kılınç",
  "email": "meryem@example.com",
  "password": "StrongPassword123",
  "role": "monitored"
}
```

| Alan | Kural |
|---|---|
| `full_name` | 1–150 karakter |
| `email` | Geçerli e-posta, en fazla 254 karakter; küçük harfe çevrilir; benzersiz (aksi hâlde 409). Karşılaştırma aksan duyarlıdır: `josé@…` ile `jose@…` farklı hesaplardır (migration 014) |
| `password` | En az 6 karakter, UTF-8 olarak en fazla 72 bayt (bcrypt sınırı). ASCII karakterler 1, `ş`, `ğ`, `ı` gibi harfler 2 bayttır; bu yüzden yalnızca Türkçe harflerden oluşan şifre en fazla 36 karakter olabilir. Aşılırsa 422 |
| `role` | Opsiyonel, varsayılan `monitored`. `monitored` veya `follower`; başka değer 422. Kayıttan sonra değiştirilemez |

Response – HTTP 201:

```json
{
  "success": true,
  "message": "Kullanıcı başarıyla oluşturuldu.",
  "data": {
    "user": {
      "id": "1",
      "full_name": "Meryem Kılınç",
      "email": "meryem@example.com",
      "role": "monitored",
      "is_active": true,
      "email_verified": false,
      "email_verified_at": null,
      "created_at": "2026-12-02T12:00:00.000Z",
      "updated_at": "2026-12-02T12:00:00.000Z"
    }
  }
}
```

- `role = monitored` ise varsayılan fizyolojik eşikler (6.1, `is_enabled = false`) ve her aktivite için varsayılan düşme eşikleri (6.3) oluşturulur. `follower` hesaplarda eşik oluşturulmaz.
- Kayıttan sonra doğrulama kodu e-postayla gönderilir (3.10). Kayıt yanıtı oturum açmaz; ardından `POST /auth/login` çağrılır.

### 3.2. Kullanıcı girişi

**POST** `/auth/login`

Request:

```json
{
  "email": "meryem@example.com",
  "password": "StrongPassword123"
}
```

Response:

```json
{
  "success": true,
  "message": "Giriş başarılı.",
  "data": {
    "access_token": "JWT_ACCESS_TOKEN",
    "token_type": "Bearer",
    "expires_in": 3600,
    "refresh_token": "OPAQUE_REFRESH_TOKEN",
    "refresh_expires_in": 2592000,
    "user": {
      "id": "1",
      "full_name": "Meryem Kılınç",
      "email": "meryem@example.com",
      "role": "monitored",
      "is_active": true,
      "email_verified": false,
      "email_verified_at": null,
      "created_at": "2026-12-02T12:00:00.000Z",
      "updated_at": "2026-12-02T12:00:00.000Z"
    }
  }
}
```

- `refresh_token` uygulamada güvenli depoda (Android Keystore / iOS Keychain) saklanır; ham değeri sunucuda tutulmaz.
- Her giriş yeni bir oturum açar; diğer cihazlardaki oturumlar etkilenmez.
- `email` veya `password` eksik, boş ya da metin değilse 422 `VALIDATION_ERROR` döner; `details` eksik alanları listeler (`[{ "field": "password", "reason": "Zorunlu metin alanı." }]`).
- Diğer hata durumları için 3.13.

### 3.3. Kullanıcı bilgilerini getirme

**GET** `/me`
**GET** `/users/me` (geriye dönük uyumluluk; aynı yanıt)

Response:

```json
{
  "success": true,
  "message": "Kullanıcı bilgileri getirildi.",
  "data": {
    "id": "1",
    "full_name": "Meryem Kılınç",
    "email": "meryem@example.com",
    "role": "monitored",
    "is_active": true,
    "email_verified": false,
    "email_verified_at": null,
    "created_at": "2026-12-02T12:00:00.000Z",
    "updated_at": "2026-12-02T12:00:00.000Z"
  }
}
```

### 3.4. Cihaz ekleme

**POST** `/me/devices`

Request:

```json
{
  "device_code": "GB-24A160B3C4D5",
  "name": "Ülgen Akıllı Bileklik",
  "firmware_version": "1.0.0"
}
```

`device_code` bilekliği tekil olarak tanımlayan koddur (1–64 karakter, sistemde benzersiz).

**Android'de `device_code` kuralı (v1.16):** Tüm bileklikler aynı adla (`GuardianBand`) yayın yapar. Firmware v4 BLE gizliliğini (rastgele adres) açmadığından ESP32 sabit bir BLE adresiyle görünür ve Android bu adresi gerçek değeriyle verir (`ScanResult.device.address`). `device_code` = `GB-` + adres, iki nokta üst üste olmadan ve büyük harfle: `24:A1:60:B3:C4:D7` → `GB-24A160B3C4D7`.

> **Sınırlar:** iOS bu adresi vermez (telefona özel UUID gösterir). Firmware ileride BLE gizliliği açarsa adres değişir. Firmware'e kimlik eklenecekse yayın adına aynı değer yazılmalıdır: `esp_read_mac(..., ESP_MAC_BT)` ile **BT MAC'i** (eFuse taban MAC'i değil), böylece mevcut kayıtlar eşleşmeye devam eder.

Response – HTTP 201:

```json
{
  "success": true,
  "message": "Cihaz başarıyla eklendi.",
  "data": {
    "device": {
      "id": "1",
      "user_id": "1",
      "device_code": "GB-24A160B3C4D5",
      "name": "Ülgen Akıllı Bileklik",
      "profile_id": null,
      "paired_at": null,
      "battery_level": null,
      "firmware_version": "1.0.0",
      "active_activity_code": null,
      "applied_config_version": null,
      "last_seen_at": null,
      "is_connected": false,
      "connection": {
        "ble_status": "unknown",
        "ble_state_changed_at": null,
        "last_ble_connected_at": null,
        "last_ble_disconnected_at": null,
        "last_disconnect_reason": null,
        "last_disconnect_unexpected": null,
        "transfer_status": "none",
        "last_data_received_at": null,
        "last_status_at": null
      },
      "is_active": true,
      "created_at": "2026-12-02T12:00:00.000Z",
      "updated_at": "2026-12-02T12:00:00.000Z"
    }
  }
}
```

- `is_active`: Cihaz kaydı kullanımda mı? Pasifleştirilince (3.6) `false` olur.
- `is_connected`: Veritabanında saklanmaz. `last_seen_at` son **60 saniye** içindeyse `true` olarak hesaplanır.
- `connection`: BLE bağlantı durumu ile sunucuya veri aktarım durumu, birbirinden ayrı olarak (3.14). Yeni istemciler bağlantı göstergesi için `is_connected` yerine bu nesneyi kullanmalıdır. `is_connected` geriye dönük uyumluluk için korunur.
- `profile_id`, `paired_at`: Bilekliğin atandığı profil ve atama zamanı; atanmamışsa ikisi de `null` (15).
- v1.2'de `device_key` üretilmez ve döndürülmez.

### 3.5. Kullanıcının cihazlarını listeleme

**GET** `/me/devices`

Response:

```json
{
  "success": true,
  "message": "Cihazlar getirildi.",
  "data": {
    "devices": [
      {
        "id": "1",
        "user_id": "1",
        "device_code": "GB-24A160B3C4D5",
        "name": "Ülgen Akıllı Bileklik",
        "profile_id": "12",
        "paired_at": "2026-12-03T10:10:00.000Z",
        "battery_level": null,
        "firmware_version": "1.0.0",
        "active_activity_code": "slow_walk",
        "applied_config_version": 3,
        "last_seen_at": "2026-12-02T12:30:00.000Z",
        "is_connected": true,
        "connection": {
          "ble_status": "connected",
          "ble_state_changed_at": "2026-12-02T12:10:00.000Z",
          "last_ble_connected_at": "2026-12-02T12:10:00.000Z",
          "last_ble_disconnected_at": "2026-12-02T12:08:30.000Z",
          "last_disconnect_reason": "link_lost",
          "last_disconnect_unexpected": true,
          "transfer_status": "active",
          "last_data_received_at": "2026-12-02T12:30:16.100Z",
          "last_status_at": "2026-12-02T12:30:00.000Z"
        },
        "is_active": true,
        "created_at": "2026-12-02T12:00:00.000Z",
        "updated_at": "2026-12-02T12:30:00.000Z"
      }
    ]
  }
}
```

Varsayılan olarak yalnızca `is_active = true` cihazlar döner. `?include_inactive=true` ile pasifler de listelenir.

### 3.6. Cihazı pasifleştirme

**DELETE** `/me/devices/:deviceId`

Response:

```json
{
  "success": true,
  "message": "Cihaz pasifleştirildi.",
  "data": {
    "id": "1",
    "is_active": false,
    "created_at": "2026-12-02T12:00:00.000Z",
    "updated_at": "2026-12-02T13:00:00.000Z"
  }
}
```

Kayıt silinmez; geçmiş ölçüm ve olaylar korunur. Pasif cihaza ölçüm, olay ve heartbeat gönderilemez (404). Aynı `device_code` yeniden eklenirse kayıt aynı kullanıcı için tekrar aktifleşir. Başka kullanıcıya aitse 409 döner.

### 3.7. Cihaz durumu (heartbeat)

**POST** `/me/devices/:deviceId/heartbeat`

Telefon, BLE bağlantısı kurulduğunda, ayar yazıldıktan sonra ve bağlantı sürdükçe en fazla dakikada bir gönderir.

Request:

```json
{
  "firmware_version": "1.0.0",
  "battery_level": null,
  "active_activity_code": "slow_walk",
  "applied_config_version": 3
}
```

Tüm alanlar opsiyoneldir. Gönderilmeyen alan değişmez. Mevcut firmware pil ölçmediği için `battery_level` `null` gönderilir (0–100 tamsayı veya null). `applied_config_version`: 1–4294967295 tamsayı veya null (eski istemci alanı; CFG_OK yerine geçmez); `active_activity_code`: cihazın son algıladığı aktivite (2.3 tablosu; `act = 255` ise null).

Response:

```json
{
  "success": true,
  "message": "Cihaz durumu güncellendi.",
  "data": {
    "device_id": "1",
    "battery_level": null,
    "firmware_version": "1.0.0",
    "active_activity_code": "slow_walk",
    "applied_config_version": 3,
    "config_up_to_date": true,
    "last_seen_at": "2026-12-02T12:30:00.000Z",
    "is_connected": true,
    "connection": {
      "ble_status": "connected",
      "ble_state_changed_at": "2026-12-02T12:10:00.000Z",
      "last_ble_connected_at": "2026-12-02T12:10:00.000Z",
      "last_ble_disconnected_at": "2026-12-02T12:08:30.000Z",
      "last_disconnect_reason": "link_lost",
      "last_disconnect_unexpected": true,
      "transfer_status": "active",
      "last_data_received_at": "2026-12-02T12:30:16.100Z",
      "last_status_at": "2026-12-02T12:30:00.000Z"
    },
    "created_at": "2026-12-02T12:00:00.000Z",
    "updated_at": "2026-12-02T12:30:00.000Z"
  }
}
```

`config_up_to_date` yalnızca mevcut profil, cihaz, açık atama ve ayar sürümüyle eşleşen kayıtlı **CFG_OK** varsa `true` olur. Heartbeat ile onay oluşturulmaz; `applied_config_version` gönderimi yalnızca tür/aralık açısından doğrulanır ve onaylı sürümü değiştirmez. v1.16: Firmware v4 tüm aktivite yuvalarını tek pakette aldığından onay aktiviteye bağlı değildir; `active_activity_code` değişmesi onayı silmez. Profilsiz cihazda bu alan daima `false` olur.

v1.13: Heartbeat korunur. Her çağrı `last_status_at` alanını (telefonun son bildirimi) tazeler ve yanıtta `connection` nesnesi döner. BLE bağlantı/kesinti olaylarını bildirmek için 3.14'teki `POST /me/devices/:deviceId/status` kullanılır. Bu uç heartbeat alanlarını da kabul eder, yani yeni istemci yalnızca onu çağırabilir.

### 3.8. Oturumu yenileme

**POST** `/auth/refresh`

Kimlik doğrulama başlığı gerekmez; refresh token gövdede gönderilir.

Request:

```json
{
  "refresh_token": "OPAQUE_REFRESH_TOKEN"
}
```

Response: 3.2'deki giriş yanıtıyla aynı yapı (yeni `access_token`, **yeni** `refresh_token`, `user`).

**Rotasyon kuralları**
- Her başarılı yenilemede eski refresh token iptal edilir ve yenisi verilir. Uygulama her seferinde yeni token'ı saklamalıdır.
- İptal edilmiş (daha önce kullanılmış) bir refresh token tekrar gönderilirse token çalınmış kabul edilir: o oturumun tüm refresh token'ları **ve o oturuma ait erişim token'ları** hemen geçersiz olur, 401 döner. Kullanıcı yeniden giriş yapmalıdır.
- Token verildikten sonra şifre sıfırlandıysa veya tüm oturumlar kapatıldıysa, o token artık kullanılamaz (401; oturum kapatılır).
- Uygulama aynı anda birden fazla yenileme isteği göndermemelidir (istekler sıraya alınmalı); aksi hâlde ikinci istek bu kurala takılır.

| Durum | HTTP |
|---|---|
| Başarılı | 200 |
| `refresh_token` eksik, boş veya metin değil | 422 |
| Biçimsiz (16 karakterden kısa, 128'den uzun), bilinmeyen, süresi dolmuş, iptal edilmiş, tekrar kullanılmış ya da şifre sıfırlama öncesine ait token | 401 |
| Hesap pasif | 403 (oturum da kapatılır) |

### 3.9. Oturumu sonlandırma (logout)

**POST** `/auth/logout`

Kimlik doğrulama başlığı gerekmez (erişim token'ı süresi dolmuş olabilir).

Request:

```json
{
  "refresh_token": "OPAQUE_REFRESH_TOKEN",
  "all_sessions": false
}
```

Response:

```json
{
  "success": true,
  "message": "Oturum sonlandırıldı.",
  "data": {
    "revoked_sessions": 1,
    "all_sessions": false
  }
}
```

- `all_sessions = false` (varsayılan): yalnızca bu oturum kapanır; bu oturumun erişim token'ı da **hemen** geçersiz olur. Diğer cihazlardaki oturumlar etkilenmez.
- `all_sessions = true`: kullanıcının tüm cihazlardaki oturumları kapanır ve süresi dolmamış tüm erişim token'ları da hemen geçersiz olur. `revoked_sessions` kapatılan oturum sayısıdır.
- `all_sessions = true` yalnızca **aktif** (iptal edilmemiş, süresi dolmamış) bir refresh token ile çalışır. Eski veya çalınmış bir token ile kullanıcının yeni oturumları kapatılamaz; bu durumda `revoked_sessions: 0` döner.
- Bilinmeyen veya zaten kapatılmış token için de 200 döner (`revoked_sessions: 0`). Uygulama çıkışı her durumda yerel olarak tamamlar.

### 3.10. E-posta doğrulama

**POST** `/auth/verify-email`

Request:

```json
{
  "token": "EPOSTADAKI_KOD"
}
```

Response:

```json
{
  "success": true,
  "message": "E-posta adresi doğrulandı.",
  "data": {
    "user": {
      "id": "1",
      "full_name": "Meryem Kılınç",
      "email": "meryem@example.com",
      "role": "monitored",
      "is_active": true,
      "email_verified": true,
      "email_verified_at": "2026-12-02T12:05:00.000Z",
      "created_at": "2026-12-02T12:00:00.000Z",
      "updated_at": "2026-12-02T12:05:00.000Z"
    }
  }
}
```

- Kod kayıt sırasında e-postayla gönderilir, 24 saat geçerlidir ve tek kullanımlıktır.
- Geçersiz, kullanılmış veya süresi dolmuş kod: 400 `BAD_REQUEST`.

**POST** `/auth/verify-email/resend`

Request:

```json
{
  "email": "meryem@example.com"
}
```

Response (her durumda aynı):

```json
{
  "success": true,
  "message": "Bu e-posta adresi kayıtlıysa ve işlem uygunsa bir e-posta gönderildi.",
  "data": {
    "accepted": true
  }
}
```

- Yeni kod gönderilince önceki kodlar geçersiz olur.
- Aynı hesaba 60 saniyede en fazla bir e-posta gönderilir.
- Hesabın var olup olmadığı, doğrulanmış olup olmadığı cevaptan anlaşılmaz.

### 3.11. Şifremi unuttum

**POST** `/auth/forgot-password`

Request:

```json
{
  "email": "meryem@example.com"
}
```

Response: 3.10'daki yeniden gönderme yanıtıyla aynı (her durumda 200, aynı mesaj).

- Aktif bir hesap varsa 30 dakika geçerli, tek kullanımlık bir sıfırlama kodu e-postayla gönderilir. Önceki sıfırlama kodları geçersiz olur.
- Aynı hesaba 60 saniyede en fazla bir e-posta gönderilir.
- Bu istek şifreyi değiştirmez ve mevcut oturumları etkilemez.

### 3.12. Şifre sıfırlama

**POST** `/auth/reset-password`

Request:

```json
{
  "token": "EPOSTADAKI_KOD",
  "new_password": "YeniSifre456"
}
```

Response:

```json
{
  "success": true,
  "message": "Şifre güncellendi; tüm oturumlar kapatıldı.",
  "data": {
    "password_reset": true,
    "push_tokens_deactivated": 1,
    "access_permissions_revoked": 0,
    "contacts_deactivated": 0
  }
}
```

- Başarılı sıfırlamadan sonra:
  - kullanıcının **tüm oturumları** kapanır ve süresi dolmamış erişim token'ları geçersiz olur; uygulama yeniden giriş ister,
  - push token'lar pasifleşir; uygulama yeniden girişte token'ı tekrar kaydeder (10.1),
  - kullanıcının başlattığı bekleyen bileklik devirleri iptal edilir (15.4),
  - kalan sıfırlama kodları geçersiz olur,
  - e-posta adresi doğrulanmış sayılır (kodu e-postadan aldığı için).
- Hesap daha önce **hiç doğrulanmamışsa**, başka biri bu e-posta adresiyle önceden kayıt olup hesaba kendi izinlerini veya acil kişilerini bırakmış olabilir. Bu yüzden ek olarak:
  - hesabın verdiği bekleyen ve kabul edilmiş erişim izinleri iptal edilir,
  - acil kişiler pasifleştirilir.
  Sayılar yanıtta döner; kullanıcı gerekirse bunları yeniden ekler.
- `new_password` §3.1'deki şifre kuralına (en az 6 karakter, en fazla 72 bayt) uymuyorsa 422; kod geçersiz, kullanılmış veya süresi dolmuşsa 400; hesap pasifse 403.

### 3.13. Roller ve giriş kuralları

**Roller** (`users.role`, kayıtta seçilir, API ile değiştirilemez)

| Rol | Anlamı | Yapabildikleri |
|---|---|---|
| `monitored` | Takip edilen kişi (veri sahibi) | Tüm `/me/...` uçları: cihaz, ölçüm, eşik, olay, acil kişi, erişim daveti gönderme. Ayrıca izin verilen başka hesapları da okuyabilir |
| `follower` | Takip eden kişi | `GET /me`, erişim davetlerini görme/kabul/ret/iptal (`/me/access` GET, PUT, DELETE), push token, bildirimler ve izin verilen profillerin verisini okuma (`/profiles/{profile_id}/...`, `/users/:id/...`). Diğer `/me/...` uçlarında **403** |

**Hesap durumuna göre davranış**

| Durum | `POST /auth/login` | `POST /auth/refresh` | Bearer token ile istekler |
|---|---|---|---|
| `email` veya `password` eksik | 422 (`details` alan listesi) | — | — |
| E-posta kayıtlı değil veya şifre yanlış (72 bayttan uzun şifre dahil) | 401 (ikisi ayırt edilmez) | — | — |
| Hesap pasif (`is_active = false`), şifre doğru | 403 | 403, oturum kapatılır | 401 |
| E-posta doğrulanmamış | **İzinli** (`email_verified: false` döner) | İzinli | İzinli |
| Şifre sıfırlandı veya `all_sessions` ile çıkış yapıldı | Yeni şifreyle izinli | Eski token'lar 401 | Eski erişim token'ları 401 |
| Tek oturum çıkışı veya çalınan token tespiti | İzinli | O oturumun token'ları 401 | O oturumun erişim token'ı 401 |

E-posta doğrulaması şimdilik hiçbir işlemi engellemez. Uygulama `email_verified: false` iken kullanıcıya hatırlatma gösterebilir. İleride zorunlu yapılırsa bu tablo güncellenecektir.

**E-posta gönderimi:** Projede henüz e-posta sağlayıcısı yoktur. Geliştirme ortamında e-postalar (kodlar dahil) sunucu günlüğüne yazılır; canlı ortamda sağlayıcı bağlanana kadar e-posta gönderilmez. Kodlar veritabanında yalnızca SHA-256 olarak saklanır.

### 3.14. Bileklik bağlantı durumu ve telefon üzerinden aktarım

ESP32'de Wi-Fi yoktur; bilekliğin durumunu sunucuya **Flutter, kullanıcının JWT'siyle** bildirir. Cihaz anahtarı kullanılmaz. Durum iki ayrı bağlantıdan oluşur:

| Bağlantı | Alan | Kim belirler |
|---|---|---|
| Bileklik ↔ telefon (BLE) | `ble_status`, `ble_state_changed_at`, `last_ble_connected_at`, `last_ble_disconnected_at`, `last_disconnect_reason` | Telefonun bildirdiği bağlantı olayları (telefon saati) |
| Telefon → sunucu (veri aktarımı) | `transfer_status`, `last_data_received_at` | Sunucu. Ölçüm veya olay başarıyla kabul edildiğinde (yeni ya da tekrar gönderim) sunucu saatiyle güncellenir |

Bu ayrım şu durumları birbirinden ayırır:
- **BLE bağlı ama aktarım durmuş:** telefonun interneti yok ve veri tamponda bekliyor.
- **BLE kopmuş ama aktarım yakın zamanda yapılmış:** tampon boşaltılmış, bileklik ise menzil dışında.

#### 3.14.1. Durum ve bağlantı olaylarını bildirme

**POST** `/me/devices/:deviceId/status`

Telefon bu ucu şu durumlarda çağırır:
- BLE bağlantısı kurulduğunda ve kesildiğinde (olay ile birlikte),
- bağlantı sürdükçe en fazla dakikada bir (canlılık ve pil),
- uygulama yeniden açıldığında (tamponlanmış olaylarla).

Request:

```json
{
  "battery_level": 87,
  "firmware_version": "1.0.1",
  "active_activity_code": "slow_walk",
  "connection_events": [
    {
      "event_id": "c0b8e6a2-1f4e-4a59-9d1e-2a7c3b5d6e7f",
      "event_type": "disconnected",
      "occurred_at": "2026-12-03T10:15:02.120Z",
      "reason": "link_lost",
      "platform_code": 8
    },
    {
      "event_id": "5d1f0c3e-7a2b-4e8d-b6f1-9c0a2e4d6b8a",
      "event_type": "connected",
      "occurred_at": "2026-12-03T10:17:40.500Z"
    }
  ]
}
```

Tüm alanlar opsiyoneldir; gönderilmeyen alan değişmez. Boş gövde (`{}`) yalnızca canlılık bildirimidir.

- `battery_level`, `firmware_version`, `active_activity_code`, `applied_config_version`: heartbeat (3.7) ile aynı kurallar.
  - Mevcut firmware pil ölçmez; `battery_level: null` gönderilir.
  - v1.16: Aktivite değişikliği CFG_OK onayını silmez (16.3).
- `connection_events`: 0–50 öğeli dizi. Her öğe:

| Alan | Kural |
|---|---|
| `event_id` | Zorunlu. 1–64 karakter, boşluksuz ASCII; baş veya sonda boşluk varsa kırpılmaz, 422 döner. Telefon üretir (UUID önerilir). Cihaz başına tekildir ve tekrar gönderimde aynı kalmalıdır |
| `event_type` | Zorunlu: `connected` veya `disconnected` |
| `occurred_at` | Zorunlu. BLE geçişinin telefondaki anı (ISO 8601). En fazla 5 dk ileri, en fazla 7 gün geri (§13) |
| `reason` | `disconnected` için zorunlu, `connected` için `null`/gönderilmez. Değerler aşağıdaki tabloda |
| `platform_code` | Opsiyonel. Ham platform kodu, 32 bit tamsayı veya `null`. Örnek: Android GATT durumu 8 (bağlantı zaman aşımı), 19 (karşı taraf kapattı); iOS CBError kodu. Yalnızca tanı amaçlıdır |

| `reason` | Anlamı | Beklenmedik mi? |
|---|---|---|
| `user_requested` | Kullanıcı veya uygulama bağlantıyı bilerek kapattı (cihazı ayırma, çıkış yapma) | Hayır |
| `bluetooth_off` | Telefonda Bluetooth kapatıldı | Evet |
| `link_lost` | Bağlantı zaman aşımı veya menzil dışı (Android GATT 8, iOS bağlantı zaman aşımı) | Evet |
| `device_terminated` | Bileklik bağlantıyı kapattı (yeniden başlama, pil bitmesi) | Evet |
| `app_terminated` | Uygulama bağlıyken kapandı ya da öldürüldü. Bir sonraki açılışta, bilinen son bağlantı anıyla bildirilir | Evet |
| `unknown` | Neden belirlenemedi | Evet |

`user_requested` dışındaki her kesinti **beklenmedik kesinti** (`is_unexpected = true`) olarak kaydedilir.

Response:

```json
{
  "success": true,
  "message": "Bileklik durumu güncellendi.",
  "data": {
    "device": {
      "id": "1",
      "user_id": "1",
      "device_code": "GB-24A160B3C4D5",
      "name": "Ülgen Akıllı Bileklik",
      "profile_id": "12",
      "paired_at": "2026-12-03T10:10:00.000Z",
      "battery_level": 87,
      "firmware_version": "1.0.1",
      "active_activity_code": "slow_walk",
      "applied_config_version": 3,
      "last_seen_at": "2026-12-03T10:17:41.000Z",
      "is_connected": true,
      "connection": {
        "ble_status": "connected",
        "ble_state_changed_at": "2026-12-03T10:17:40.500Z",
        "last_ble_connected_at": "2026-12-03T10:17:40.500Z",
        "last_ble_disconnected_at": "2026-12-03T10:15:02.120Z",
        "last_disconnect_reason": "link_lost",
        "last_disconnect_unexpected": true,
        "transfer_status": "idle",
        "last_data_received_at": "2026-12-03T10:14:58.900Z",
        "last_status_at": "2026-12-03T10:17:41.210Z"
      },
      "is_active": true,
      "created_at": "2026-12-02T12:00:00.000Z",
      "updated_at": "2026-12-03T10:17:41.000Z"
    },
    "config_up_to_date": false,
    "connection_events": {
      "saved_count": 2,
      "duplicate_count": 0,
      "conflict_count": 0,
      "results": [
        {
          "event_id": "c0b8e6a2-1f4e-4a59-9d1e-2a7c3b5d6e7f",
          "status": "saved",
          "connection_event_id": "41"
        },
        {
          "event_id": "5d1f0c3e-7a2b-4e8d-b6f1-9c0a2e4d6b8a",
          "status": "saved",
          "connection_event_id": "42"
        }
      ]
    }
  }
}
```

**Kurallar**
- **Idempotency:**
  - Aynı `event_id` aynı içerikle tekrar gönderilirse `duplicate` olur; yeni kayıt açılmaz.
  - Aynı `event_id` farklı içerikle (tür, zaman, neden veya kod) gönderilirse o öğe `conflict` olur ve `error` alanı döner.
  - Diğer öğeler yine kaydedilir; HTTP 200 döner.
  - Telefon, sunucu 200 döndürene kadar olayları tamponda tutmalı ve aynı `event_id` ile yeniden göndermelidir.
- **Doğrulama:** Herhangi bir öğe geçersizse istek bütünüyle 422 olur ve hiçbir alan ya da olay yazılmaz. Aynı istekte tekrar eden `event_id` de 422'dir.
- **Sıra bağımsızlığı:** Güncel BLE durumu, sunucuya varış sırasına göre değil **`occurred_at`'e göre en yeni olaydan** türetilir. Çevrimdışı tampondan geç gelen eski bir olay günlüğe yazılır ama güncel durumu ezmez.
- **Yeniden bağlanma:** Yeni bir `connected` olayı durumu `connected` yapar. Son kesinti bilgisi (`last_ble_disconnected_at`, `last_disconnect_reason`) korunur. Kesintinin süresi geçmişte `offline_duration_ms` olarak görünür (3.14.3). Pil ve firmware aynı istekte güncellenmelidir.
- **Profil:** Olay, kayıt anında bilekliğin atandığı profille saklanır.
- Her çağrı `last_status_at` (sunucu saati) ve geriye uyum için `last_seen_at` alanlarını tazeler.
- **Yetki ve cihaz durumu:**
  - Yalnızca cihazın sahibi çağırabilir. `follower` rolü 403 alır.
  - Başka hesabın cihazı, pasif veya emekli cihaz 404 döner.

**Hesaplanan durumlar** (veritabanında saklanmaz)

| Alan | Değer | Koşul |
|---|---|---|
| `ble_status` | `unknown` | Telefon hiç bağlantı olayı bildirmedi |
| | `connected` | Son olay `connected` ve telefondan son **3 dakika** içinde durum bildirimi veya veri geldi |
| | `stale` | Son olay `connected` ama telefon 3 dakikadır sessiz (telefon kapanmış, internet yok veya uygulama öldürülmüş olabilir); gerçek durum bilinmiyor |
| | `disconnected` | Son olay `disconnected` |
| `transfer_status` | `none` | Sunucu bu bileklikten hiç veri almadı |
| | `active` | Son başarılı veri aktarımı son **2 dakika** içinde |
| | `idle` | Son başarılı veri aktarımı 2 dakikadan eski |
| `last_disconnect_unexpected` | `true` / `false` / `null` | Son kesinti `user_requested` değilse `true`; kesinti yoksa `null` |

#### 3.14.2. Güncel durumu getirme

**GET** `/me/devices/:deviceId/status`

Response:

```json
{
  "success": true,
  "message": "Bileklik durumu getirildi.",
  "data": {
    "device": {
      "id": "1",
      "user_id": "1",
      "device_code": "GB-24A160B3C4D5",
      "name": "Ülgen Akıllı Bileklik",
      "profile_id": "12",
      "paired_at": "2026-12-03T10:10:00.000Z",
      "battery_level": 87,
      "firmware_version": "1.0.1",
      "active_activity_code": "slow_walk",
      "applied_config_version": 3,
      "last_seen_at": "2026-12-03T10:17:41.000Z",
      "is_connected": true,
      "connection": {
        "ble_status": "connected",
        "ble_state_changed_at": "2026-12-03T10:17:40.500Z",
        "last_ble_connected_at": "2026-12-03T10:17:40.500Z",
        "last_ble_disconnected_at": "2026-12-03T10:15:02.120Z",
        "last_disconnect_reason": "link_lost",
        "last_disconnect_unexpected": true,
        "transfer_status": "active",
        "last_data_received_at": "2026-12-03T10:17:45.300Z",
        "last_status_at": "2026-12-03T10:17:41.210Z"
      },
      "is_active": true,
      "created_at": "2026-12-02T12:00:00.000Z",
      "updated_at": "2026-12-03T10:17:41.000Z"
    },
    "config_up_to_date": false,
    "last_24h": {
      "disconnect_count": 3,
      "unexpected_disconnect_count": 2
    }
  }
}
```

`last_24h`, `occurred_at`'i son 24 saat içinde olan kesintileri sayar. Sahibin pasif veya emekli cihaz kayıtları da okunabilir (geçmiş korunur). Başka hesabın cihazı 404 döner.

#### 3.14.3. Bağlantı geçmişi

**GET** `/me/devices/:deviceId/connection-events`

Sorgu parametreleri:
- `page`, `limit`: §1 sayfalama kuralı (`limit` 1–100, varsayılan 20).
- `event_type`: `connected` veya `disconnected`.
- `unexpected`: `true` veya `false`.
- `start_date`, `end_date`: `occurred_at` aralığı. Biçim §7.3 ile aynıdır; geçersiz veya ters aralık 400 döner.

Response:

```json
{
  "success": true,
  "message": "Bağlantı geçmişi getirildi.",
  "data": {
    "device_id": "1",
    "events": [
      {
        "id": "42",
        "device_id": "1",
        "profile_id": "12",
        "event_id": "5d1f0c3e-7a2b-4e8d-b6f1-9c0a2e4d6b8a",
        "event_type": "connected",
        "reason": null,
        "is_unexpected": false,
        "platform_code": null,
        "occurred_at": "2026-12-03T10:17:40.500Z",
        "received_at": "2026-12-03T10:17:41.210Z",
        "offline_duration_ms": 158380
      },
      {
        "id": "41",
        "device_id": "1",
        "profile_id": "12",
        "event_id": "c0b8e6a2-1f4e-4a59-9d1e-2a7c3b5d6e7f",
        "event_type": "disconnected",
        "reason": "link_lost",
        "is_unexpected": true,
        "platform_code": 8,
        "occurred_at": "2026-12-03T10:15:02.120Z",
        "received_at": "2026-12-03T10:17:41.210Z",
        "offline_duration_ms": null
      }
    ],
    "summary": {
      "disconnect_count": 1,
      "unexpected_disconnect_count": 1
    },
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 2,
      "total_pages": 1
    }
  }
}
```

- Sıralama `occurred_at` azalan.
- `offline_duration_ms`: Bir `connected` olayından hemen önceki olay (zamana göre, tüm geçmişte) `disconnected` ise aradaki süre; değilse `null`. Filtreden önce hesaplanır.
- `summary`: Filtrelenmiş kümedeki kesinti sayıları.
- `received_at`: Olayın sunucuya ulaştığı an. `occurred_at` ile farkı, olayın ne kadar süre tamponda beklediğini gösterir.

**Flutter akışı (öneri)**
1. **BLE bağlandığında:** yeni `event_id` ile `connected` olayını, pil ve firmware bilgisiyle gönder.
2. **Bağlantı sürerken:** dakikada bir `{}` veya pil bilgisiyle `POST /status` çağır. Ölçüm gönderimi `last_data_received_at`'i zaten günceller.
3. **Kesinti olduğunda:** platformun bağlantı durumu callback'inden nedeni eşle ve `disconnected` olayını gönder. İnternet yoksa olayı yerel tampona yaz.
4. **Uygulama açıldığında:** önceki oturum bağlıyken kapandıysa (yerelde "bağlı" olarak kalmışsa) `app_terminated` ile bilinen son anı gönder. Ardından tampondaki olayları sırayla gönder.

> Bu sürümde bağlantı kesintisi bildirim (push) üretmez ve takipçiler (`follower`) geçmişi göremez. Takipçiler, profil özetindeki (§5, §14.7) `device.connection` alanıyla güncel durumu görür.

### 3.15. Hesap silme

**DELETE** `/users/me`

Ayarlar ekranındaki "Hesabımı sil" işlemidir. Her rol (`monitored`, `follower`) kullanabilir. Uygulama sürümü eski olsa da çalışır (§17.2).

Request:

```json
{
  "password": "StrongPassword123"
}
```

Response:

```json
{
  "success": true,
  "message": "Hesabınız silindi.",
  "data": {
    "user_id": "1",
    "deleted_at": "2026-12-03T15:40:00.000Z",
    "data_purge_after": "2026-12-03T15:40:00.000Z",
    "revoked_access_count": 2,
    "deactivated_push_token_count": 1
  }
}
```

| Durum | HTTP |
|---|---|
| `password` yok veya boş | 422 |
| Şifre yanlış | 403 (hiçbir şey değişmez) |
| Token geçersiz veya hesap zaten silinmiş | 401 |
| Şifre veya oturum bu sırada değişti | 409 (tekrar denenebilir) |

Başarılı yanıttan sonra kullanılan erişim ve refresh token'ları geçersizdir. Uygulama yerel oturumu, push token'ını ve tamponlanmış verileri silmeli, giriş ekranına dönmelidir.

**Kişisel veri politikası**

Silme iki aşamalıdır.

**1. Anında (tek transaction, geri alınamaz)**

| Veri | İşlem |
|---|---|
| Kimlik | E-posta `deleted-<id>-<rastgele>@deleted.invalid`, ad "Silinmiş kullanıcı", şifre kullanılamaz yapılır. Hesap pasifleşir. E-posta adresi yeni kayıt için serbest kalır |
| Oturumlar | Tüm refresh token'lar iptal edilir (`account_deleted`), erişim token'ları geçersizleşir. E-posta doğrulama ve şifre sıfırlama kodları silinir |
| Erişim ilişkileri | Veri sahibi ve takipçi tarafındaki tüm bekleyen ve kabul edilmiş izinler `revoked` olur. Takipçiler veriye hemen erişemez |
| Push | Tüm token'lar pasifleşir; token ve hash silinir. Bu hesaba gidecek ve bu hesabın olaylarından doğan kuyruktaki bildirimler iptal edilir |
| Olaylar | Açık (`pending`, `escalated`) olaylar `cancelled` olur (`resolution_reason = account_deleted`). Geri sayım işçisi yükseltme yapmaz |
| Profiller | Silinir. Ad `Silinmiş Profil` olur, açıklama ve fotoğraf kaldırılır; fotoğraf dosyası diskten silinir |
| Bileklikler | Profilden ayrılır (`account_deleted`), bekleyen devirler kapanır, kayıt emekliye ayrılır. Aynı `device_code` başka hesaba eklenebilir. Bu hesaba gönderilmiş bekleyen devirler de kapanır; devir kayıtlarındaki e-posta anonimleşir |
| Acil kişiler | Kendi listesi ve başkalarının bu hesaba bağlı kişi kayıtları pasifleşir |
| Bildirim tercihleri | Silinir |

**2. Kalıcı temizlik** (`workers/account.purge.js`, `deleted_at + ACCOUNT_DATA_RETENTION_DAYS` sonrası)

Varsayılan saklama 0 gündür: temizlik işçinin ilk çalışmasında yapılır (varsayılan aralık 15 dk, `ACCOUNT_PURGE_INTERVAL_MS`). Büyük tablolar parça parça silinir. Temizlik yarıda kalırsa bir sonraki çalışmada devam eder. Silinen veriler:
- ölçümler, olaylar, olay koşulları ve tekrar anahtarları;
- bileklik bağlantı günlüğü ve ayar senkronizasyon kayıtları;
- hesap ve profil eşikleri;
- bildirimler (bu hesabın olayları ve bu hesaba gönderilenler) ile teslim ve deneme günlükleri;
- acil kişiler, push token'ları, refresh token'ları ve erişim kayıtları.

Destek taleplerinin konu ve mesaj metni silinir (`[silindi]`), işletim sistemi ve cihaz modeli temizlenir.

**Kalan kayıtlar** (kişisel veri içermez)
- Anonim kullanıcı satırı: `deleted_at`, `data_purged_at`.
- Anonim profil ve bileklik satırları.
- Bileklik atama ve devir geçmişi (yalnızca kimlikler ve zamanlar).
- Destek taleplerinin kategori, hata kodu, uygulama sürümü, platform ve tarihleri.

Bu kayıtlar başka hesapların geçmişindeki yabancı anahtarları ve hata istatistiklerini korumak için tutulur.

**Yasal saklama değerlendirmesi**

Bu bölüm hukuki görüş değildir; canlıya çıkmadan önce bir hukuk danışmanıyla teyit edilmelidir.

- **Sağlık verisi (KVKK m.6, özel nitelikli):** İşleme amacı hesapla birlikte sona erer. Uygulama bir sağlık hizmet sunucusu değildir ve hasta kaydı tutma yükümlülüğü yoktur. Bu yüzden varsayılan saklama 0 gündür ve veri kalıcı silinir.
  - Bir uyuşmazlık, resmî talep veya klinik çalışma protokolü saklama gerektirirse `ACCOUNT_DATA_RETENTION_DAYS` ile süre uzatılabilir.
  - Bu sürede veriye hiçbir API ucundan erişilemez (hesap pasif, izinler iptal).
- **Ticari ve vergi kayıtları (VUK, TTK):** Uygulamada ödeme ya da fatura olmadığı için kapsam dışıdır. Ücretli özellik eklenirse fatura kayıtları ayrı tutulmalı ve bu akışla silinmemelidir.
- **Trafik ve erişim kayıtları (5651):** Altyapı (sunucu/proxy günlükleri) düzeyinde tutulur. Uygulama veritabanında IP veya erişim günlüğü yoktur.
- **Güvenlik ve uyuşmazlık:** Yalnızca anonim silme kaydı (`users.deleted_at`) tutulur; kim olduğu bilgisi tutulmaz.
- **Yedekler:** Veritabanı yedeklerinde silinen veri, yedeğin saklama süresi dolana kadar kalır. Yedekten geri yükleme yapılırsa `deleted_at` dolu hesaplar için temizlik yeniden çalıştırılmalıdır.

---

## 4. Sensör ölçümleri

### 4.1. Sensör verisi gönderme (tekli veya toplu)

**POST** `/me/devices/:deviceId/measurements`

Telefon BLE paketlerini biriktirip gönderebilir. Bir istekte en az 1, en fazla 60 ölçüm gönderilir. Bağlantı yoksa telefon paketleri tamponlar ve bağlantı gelince sırayla gönderir.

> **v1.16:** Bu uç eski firmware'in `level` alanlı paketine göre korunur; `severity_level` burada zorunludur. Firmware v4 (`M` paketi, `level` yok) için 4.4'teki `POST /measurements/batch` kullanılır. Olay değerlendirmesi (7.2) iki uçta aynıdır.

Request:

```json
{
  "measurements": [
    {
      "sample_id": "6f1c2a7e-2b9d-4c51-9b7e-0f3a1d2c4b5e",
      "measured_at": "2026-12-02T12:30:15.250Z",
      "activity_code": "slow_walk",
      "config_version": 3,
      "heart_rate_bpm": 78,
      "heart_rate_valid": true,
      "spo2_percent": 98,
      "spo2_valid": true,
      "gsr_change_pct": 12,
      "gsr_baseline_valid": true,
      "fall_candidate": false,
      "severity_level": 0
    },
    {
      "sample_id": "0b7d4e1a-93c2-4f8e-a1d6-5c2b9e7f3a10",
      "measured_at": "2026-12-02T12:30:16.251Z",
      "activity_code": "slow_walk",
      "config_version": 3,
      "heart_rate_bpm": null,
      "heart_rate_valid": false,
      "spo2_percent": null,
      "spo2_valid": false,
      "gsr_change_pct": null,
      "gsr_baseline_valid": false,
      "fall_candidate": false,
      "severity_level": 0
    }
  ]
}
```

**Alan kuralları**

| Alan | Tür | Zorunlu | Kural |
|---|---|---|---|
| `sample_id` | string | Evet | 1–64 Unicode kod noktası; eşleşmemiş surrogate reddedilir. Telefon üretir (küçük harf UUID v4 önerilir; benzersizlik büyük/küçük harf duyarsız, aksan duyarlıdır: `ABC` = `abc`, `e` ≠ `é`). Cihaz başına benzersiz; yeniden gönderimde değişmez |
| `measured_at` | ISO 8601 UTC | Evet | Bölüm 13 |
| `activity_code` | string | Evet | 2.3 tablosundaki kodlardan biri |
| `config_version` | integer \| null | Evet | Cihaza uygulanmış ayar sürümü (1–4294967295 tamsayı); bilinmiyorsa `null` |
| `heart_rate_bpm` | number \| null | Evet | `heart_rate_valid = true` ise 30–250 arası, değilse `null` |
| `heart_rate_valid` | boolean | Evet | JSON boolean; `"false"` gibi metinler 422 alır |
| `spo2_percent` | number \| null | Evet | `spo2_valid = true` ise 0–100, değilse `null` |
| `spo2_valid` | boolean | Evet | |
| `gsr_change_pct` | number \| null | Evet | `gsr_baseline_valid = true` ise 0–999, değilse `null` |
| `gsr_baseline_valid` | boolean | Evet | |
| `fall_candidate` | boolean | Evet | |
| `severity_level` | integer | Evet | `0`, `1` veya `2` |
| `fall_detected` | boolean \| null | Hayır | Kesinleşmiş düşme tespiti; gönderilmezse `null` (bilinmeyen durum `false` uydurulmaz) |
| `impact_g` | number \| null | Hayır | Darbe büyüklüğü (g cinsinden, 0–1000); gönderilmezse `null` (`-1` kabul edilmez) |
| `gsr_raw` | integer \| null | Hayır | Ham GSR ADC değeri (0–4294967295 tamsayı); gönderilmezse `null` |
| `gsr_valid` | boolean | Hayır | Gönderilirse `gsr_raw` / `gsr_change_pct` ile tutarlı olmalıdır; gönderilmezse otomatik belirlenir |
| `stress_index` | number \| null | Hayır | Stres indeksi (0–1000); gönderilmezse `null` |
| `stress_valid` | boolean | Hayır | Gönderilirse `stress_index` ile tutarlı olmalıdır; gönderilmezse otomatik belirlenir |
| `movement` | string \| null | Hayır | Hareket etiketi (1–32 Unicode kod noktası); gönderilmezse `null` (`'unknown'` uydurulmaz) |
| `wear_detected` | boolean \| null | Hayır | Bileklik takılı bilgisi; gönderilmezse `null` |

- Herhangi bir öğede `-1`, aralık dışı değer, eksik zorunlu alan veya geçerlilik bayrağıyla çelişen değer varsa **istek bütünüyle 422** döner. `error.details` hatalı öğelerin sırasını (`index`) ve alanını listeler.

Response – HTTP 200:

```json
{
  "success": true,
  "message": "Sensör verileri işlendi.",
  "data": {
    "device_id": "1",
    "created_count": 1,
    "duplicate_count": 1,
    "conflict_count": 0,
    "results": [
      {
        "sample_id": "6f1c2a7e-2b9d-4c51-9b7e-0f3a1d2c4b5e",
        "status": "created",
        "measurement_id": "501",
        "measured_at": "2026-12-02T12:30:15.250Z",
        "received_at": "2026-12-02T12:30:17.020Z"
      },
      {
        "sample_id": "0b7d4e1a-93c2-4f8e-a1d6-5c2b9e7f3a10",
        "status": "duplicate",
        "measurement_id": "502",
        "measured_at": "2026-12-02T12:30:16.251Z",
        "received_at": "2026-12-02T12:30:16.900Z"
      }
    ]
  }
}
```

**Tekrar (idempotency) kuralları**

| `status` | Anlamı | Telefonun yapacağı |
|---|---|---|
| `created` | Yeni kaydedildi | Tampondan sil |
| `duplicate` | Aynı `sample_id` aynı içerikle zaten var | Tampondan sil |
| `conflict` | Aynı `sample_id` farklı içerikle var; yeni veri **kaydedilmedi** | Tampondan sil, hata günlüğüne yaz |

- İçerik karşılaştırması, değerler veritabanı hassasiyetine yuvarlandıktan sonra yapılır. Böylece fazla ondalıklı değerler tekrar gönderildiğinde yanlış `conflict` oluşmaz.
- Ölçüm kaydedilince cihazın `last_seen_at` alanı güncellenir (yalnızca `measured_at` mevcut `last_seen_at`'ten yeniyse).
- Sunucu yaşamsal değer olaylarını bu uçta üretir (bölüm 7.2).

### 4.2. Son ölçümü getirme

**GET** `/me/measurements/latest`
**GET** `/users/:id/measurements/latest` (yakın)

Response:

```json
{
  "success": true,
  "message": "Son ölçüm getirildi.",
  "data": {
    "measurement": {
      "id": "501",
      "device_id": "1",
      "profile_id": "12",
      "sample_id": "6f1c2a7e-2b9d-4c51-9b7e-0f3a1d2c4b5e",
      "measured_at": "2026-12-02T12:30:15.250Z",
      "received_at": "2026-12-02T12:30:17.020Z",
      "activity_code": "slow_walk",
      "config_version": 3,
      "heart_rate_bpm": 78,
      "heart_rate_valid": true,
      "spo2_percent": 98,
      "spo2_valid": true,
      "gsr_change_pct": 12,
      "gsr_baseline_valid": true,
      "gsr_raw": null,
      "gsr_valid": true,
      "stress_index": null,
      "stress_valid": false,
      "fall_candidate": false,
      "fall_detected": null,
      "impact_g": null,
      "severity_level": 0,
      "movement": null,
      "wear_detected": null
    },
    "last_valid": {
      "heart_rate_bpm": {
        "value": 78,
        "measured_at": "2026-12-02T12:30:15.250Z"
      },
      "spo2_percent": {
        "value": 98,
        "measured_at": "2026-12-02T12:30:15.250Z"
      },
      "gsr_change_pct": {
        "value": 12,
        "measured_at": "2026-12-02T12:30:15.250Z"
      }
    }
  }
}
```

- `measurement`: `measured_at`'e göre en yeni paket. Hiç ölçüm yoksa `null`.
- `last_valid`: En son paket geçersiz olsa bile her sensörün son geçerli değeri. Uygulama ekranda "son geçerli nabız" göstermek için bunu kullanır. Değer yoksa ilgili alan `null` olur.

### 4.3. Ölçüm geçmişi

**GET** `/me/measurements?start_date=2026-12-01T00:00:00.000Z&end_date=2026-12-02T23:59:59.999Z&device_id=1&page=1&limit=50`
**GET** `/users/:id/measurements?...` (yakın)

| Parametre | Zorunlu | Kural |
|---|---|---|
| `start_date`, `end_date` | Hayır | YYYY-MM-DD veya saat dilimli ISO 8601 (`Z` ya da `+03:00`); `measured_at` üzerinde kapsayıcı filtre. Saat dilimi olmayan tarih-saat, geçersiz takvim tarihi (ör. 30 Şubat) veya `start_date > end_date` 400 |
| `device_id` | Hayır | Yalnızca o cihaz |
| `page` | Hayır | Varsayılan 1; §1 sayfalama kuralı, taşan sayfa 400 |
| `limit` | Hayır | Varsayılan 20, en fazla 100 (§1) |

Sıralama: `measured_at DESC, id DESC`.

Response:

```json
{
  "success": true,
  "message": "Ölçüm geçmişi getirildi.",
  "data": {
    "measurements": [
      {
        "id": "501",
        "device_id": "1",
        "profile_id": "12",
        "sample_id": "6f1c2a7e-2b9d-4c51-9b7e-0f3a1d2c4b5e",
        "measured_at": "2026-12-02T12:30:15.250Z",
        "received_at": "2026-12-02T12:30:17.020Z",
        "activity_code": "slow_walk",
        "config_version": 3,
        "heart_rate_bpm": 78,
        "heart_rate_valid": true,
        "spo2_percent": 98,
        "spo2_valid": true,
        "gsr_change_pct": 12,
        "gsr_baseline_valid": true,
        "gsr_raw": null,
        "gsr_valid": true,
        "stress_index": null,
        "stress_valid": false,
        "fall_candidate": false,
        "fall_detected": null,
        "impact_g": null,
        "severity_level": 0,
        "movement": null,
        "wear_detected": null
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 50,
      "total": 1,
      "total_pages": 1
    }
  }
}
```

`measurements` tablosunda `created_at` ve `updated_at` yoktur; ölçüm kayıtlarında `measured_at` ve `received_at` kullanılır.

### 4.4. Profil ve bileklik ile toplu ölçüm gönderme (kısmi başarı)

**POST** `/measurements/batch`

Flutter uygulamasının BLE üzerinden biriktirdiği ölçümleri seçili profil ve eşleşmiş bileklik bağlamında topluca göndermesi için birincil uçtur. Tek istekte **1–100** ölçüm gönderilebilir. 4.1'deki `/me/devices/:deviceId/measurements` ucu geriye dönük uyumluluk için korunur ve aynı çekirdek kayıt/tekrar/olay mantığını kullanır.

Request:

```json
{
  "profile_id": "12",
  "device_id": "5",
  "measurements": [
    {
      "sample_id": "unique-id-001",
      "measured_at": "2026-12-03T00:30:00.000Z",
      "heart_rate": 78,
      "spo2": 98,
      "gsr_change": 12,
      "fall_candidate": 0,
      "activity_code": "slow_walk",
      "config_version": 4
    },
    {
      "sample_id": "unique-id-002",
      "measured_at": "2026-12-03T00:30:01.000Z",
      "heart_rate": null,
      "spo2": null,
      "gsr_change": null,
      "fall_candidate": 0,
      "activity_code": null,
      "config_version": 4
    }
  ]
}
```

**Zarf (üst düzey) kuralları** (ihlalinde tüm istek hata döner):
- `profile_id` ve `device_id`: pozitif kimlik (string `"12"` veya tamsayı `12` kabul edilir; yanıtta string döner). Eksik/geçersiz biçim → 422.
- `measurements`: 1–100 öğeli dizi; aksi hâlde → 422.
- `follower` rolü → 403; pasif hesap → 401.
- Bileklik veya profil bu kullanıcıya ait değilse, bileklik pasif/emekli ise ya da profil silinmişse → 404.
- Bileklik **şu an** belirtilen `profile_id` profiline atanmış değilse (atanmamış veya başka profile atanmışsa) → 409 `CONFLICT`.

**Öğe kuralları** (ihlalinde yalnızca ilgili öğe `failed` olur, diğer geçerli öğeler kaydedilir):

| Alan | Tür | Zorunlu | Veritabanı karşılığı ve kural |
|---|---|---|---|
| `sample_id` | string | Evet | 1–64 Unicode kod noktası; eşleşmemiş surrogate reddedilir. Bileklik başına benzersiz (küçük harf UUID v4 önerilir; büyük/küçük harf duyarsız, aksan duyarlıdır; yeniden gönderimde aynı kalır) |
| `measured_at` | ISO 8601 UTC | Evet | Bölüm 13 (milisaniye/mikrosaniye dahil 1–9 kesir basamağı kabul edilir; en fazla 5 dk ileri, en fazla 7 gün geri); `received_at` sunucuda yazılır |
| `heart_rate` | number \| null | Evet | `heart_rate_bpm` (30–250) + `heart_rate_valid` (`null` ise `false`, `-1` kabul edilmez) |
| `spo2` | number \| null | Evet | `spo2_percent` (0–100) + `spo2_valid` (`null` ise `false`, `-1` kabul edilmez) |
| `gsr_change` | number \| null | Evet | `gsr_change_pct` (0–999) + `gsr_baseline_valid` (`null` ise `false`, `-1` kabul edilmez) |
| `fall_candidate` | `0` \| `1` \| boolean | Evet | `fall_candidate` (`1` / `true` → `true`, `0` / `false` → `false`). Yalnızca saklanır; olay açmaz (7.2) |
| `level` | integer \| null | Hayır | `severity_level` (`0`, `1` veya `2`). Firmware v4 göndermez: gönderilmez veya `null` ise `null` kaydedilir ve önemi sunucu hesaplar (7.2). Gönderilirse kritik kararı için o kullanılır |
| `activity_code` | string \| null | Hayır | Gönderilirse 2.3 tablosundaki kodlardan biri (`general` hariç); gönderilmezse veya cihaz `act = 255` bildirdiyse `null` |
| `config_version` | integer \| null | Hayır | Gönderilirse 1–4294967295 tamsayı; gönderilmezse `null` |
| `fall_detected` | `0` \| `1` \| boolean \| null | Hayır | Kesinleşmiş düşme tespiti (`fall_detected`); gönderilmezse `null` |
| `impact_g` | number \| null | Hayır | Darbe büyüklüğü (`impact_g`, 0–1000 g); gönderilmezse `null` (`-1` kabul edilmez) |
| `gsr_raw` | integer \| null | Hayır | Ham GSR ADC değeri (`gsr_raw`, 0–4294967295 tamsayı); gönderilmezse `null` |
| `stress_index` | number \| null | Hayır | Stres indeksi (`stress_index`, 0–1000); gönderilmezse `null` |
| `movement` | string \| null | Hayır | Hareket etiketi (`movement`, 1–32 Unicode kod noktası); gönderilmezse `null` (yapay `'unknown'` uydurulmaz) |
| `wear_detected` | `0` \| `1` \| boolean \| null | Hayır | Bileklik temas/takılı bilgisi (`wear_detected`); gönderilmezse `null` |
| `*_valid` (`heart_rate_valid`, `spo2_valid`, `gsr_baseline_valid`, `gsr_valid`, `stress_valid`) | `0` \| `1` \| boolean | Hayır | Gönderilmezse ilgili sensör değerinin dolu olup olmadığından otomatik belirlenir; gönderilirse değerle çelişmemelidir |

Response – HTTP 200:

```json
{
  "success": true,
  "message": "Toplu ölçüm verileri işlendi.",
  "data": {
    "profile_id": "12",
    "device_id": "5",
    "total_count": 3,
    "saved_count": 1,
    "duplicate_count": 1,
    "failed_count": 1,
    "results": [
      {
        "sample_id": "unique-id-001",
        "status": "saved",
        "measurement_id": "501"
      },
      {
        "sample_id": "unique-id-002",
        "status": "duplicate",
        "measurement_id": "500"
      },
      {
        "sample_id": "unique-id-003",
        "status": "failed",
        "measurement_id": null,
        "error": [
          {
            "field": "heart_rate",
            "reason": "-1 kabul edilmez; geçersiz ölçüm için null gönderin."
          }
        ]
      }
    ]
  }
}
```

**Öğe sonuç durumları (`status`)**

| `status` | Anlamı | Uygulamanın yapacağı |
|---|---|---|
| `saved` | Yeni ölçüm kaydedildi (`profile_id` ile birlikte) | Tampondan sil |
| `duplicate` | Aynı `sample_id` aynı profil ve içerikle zaten kayıtlı; ikinci kayıt oluşturulmadı | Tampondan sil |
| `failed` | Alan doğrulama hatası (`measurement_id: null`) veya aynı `sample_id` farklı içerik/farklı profil altında kayıtlı (`measurement_id` dolu); `error` dizisi nedenleri listeler | Tampondan sil, hata günlüğüne yaz |

- Cihazın `last_seen_at` alanı yalnızca en az bir öğe `saved` olduğunda güncellenir.
- 10 dakikadan yeni geçerli ölçümler, 4.1 ile aynı çekirdekle sunucu yaşamsal değer olaylarını üretir (7.2). `level` gönderilmeyen ölçümde kritik kalıcılığını sunucu hesaplar.

---

## 5. Sağlık özeti

**GET** `/me/summary`
**GET** `/users/:id/summary` (yakın)

Response:

```json
{
  "success": true,
  "message": "Sağlık özeti getirildi.",
  "data": {
    "user_id": "1",
    "latest_measurement": {
      "profile_id": "12",
      "heart_rate_bpm": 78,
      "heart_rate_valid": true,
      "spo2_percent": 98,
      "spo2_valid": true,
      "gsr_change_pct": 12,
      "gsr_baseline_valid": true,
      "fall_candidate": false,
      "fall_detected": null,
      "impact_g": null,
      "severity_level": 0,
      "activity_code": "slow_walk",
      "measured_at": "2026-12-02T12:30:15.250Z",
      "received_at": "2026-12-02T12:30:17.020Z"
    },
    "last_valid": {
      "heart_rate_bpm": {
        "value": 78,
        "measured_at": "2026-12-02T12:30:15.250Z"
      },
      "spo2_percent": {
        "value": 98,
        "measured_at": "2026-12-02T12:30:15.250Z"
      },
      "gsr_change_pct": {
        "value": 12,
        "measured_at": "2026-12-02T12:30:15.250Z"
      }
    },
    "device": {
      "id": "1",
      "name": "Ülgen Akıllı Bileklik",
      "battery_level": null,
      "active_activity_code": "slow_walk",
      "last_seen_at": "2026-12-02T12:30:15.250Z",
      "is_connected": true,
      "connection": {
        "ble_status": "connected",
        "ble_state_changed_at": "2026-12-02T12:10:00.000Z",
        "last_ble_connected_at": "2026-12-02T12:10:00.000Z",
        "last_ble_disconnected_at": "2026-12-02T12:08:30.000Z",
        "last_disconnect_reason": "link_lost",
        "last_disconnect_unexpected": true,
        "transfer_status": "active",
        "last_data_received_at": "2026-12-02T12:30:16.100Z",
        "last_status_at": "2026-12-02T12:30:00.000Z"
      },
      "created_at": "2026-12-02T12:00:00.000Z",
      "updated_at": "2026-12-02T12:30:15.250Z"
    },
    "active_event_count": 0
  }
}
```

- `device`: Kullanıcının en son görülen aktif cihazı. Cihaz yoksa `null`.
- `active_event_count`: `pending` veya `escalated` durumundaki, `is_test = false` olayların sayısı.

---

## 6. Eşik değerleri ve cihaz ayarı

**Geriye uyum:** Bu bölümdeki eski `/me/...` eşik/konfigürasyon uçları ile `/users/:id/thresholds` için tek erişilebilir aktif profil varsa o profil kullanılır. Birden fazla profilde `profile_id` sorgu parametresi zorunludur (409); başka/izinsiz/silinmiş profil 404. Yeni uygulamalar doğrudan §16 profil yollarını kullanmalıdır. Profil oluşturulmamışsa yalnızca sahibi eski hesap başlangıç ayarlarını okuyup güncelleyebilir.

### 6.1. Fizyolojik eşikleri getirme

**GET** `/me/thresholds`
**GET** `/users/:id/thresholds` (yakın, salt okuma)

Response:

```json
{
  "success": true,
  "message": "Eşik değerleri getirildi.",
  "data": {
    "user_id": "1",
    "hr_critical_low_bpm": 50,
    "hr_warning_low_bpm": 60,
    "hr_warning_high_bpm": 100,
    "hr_critical_high_bpm": 120,
    "spo2_critical_low_percent": 91,
    "spo2_warning_low_percent": 95,
    "gsr_warning_delta_pct": 10,
    "gsr_high_delta_pct": 20,
    "is_enabled": false,
    "config_version": 1,
    "created_at": "2026-12-02T12:00:00.000Z",
    "updated_at": "2026-12-02T12:00:00.000Z"
  }
}
```

Örnekteki değerler firmware varsayılanlarıdır ve kayıtta bu değerlerle oluşturulur. Klinik olarak doğrulanmış kişisel eşikler değildir.

**Firmware ile aynı karşılaştırma kuralları**

| Durum | Uyarı | Kritik |
|---|---|---|
| Nabız düşük | `hr < hr_warning_low_bpm` | `hr < hr_critical_low_bpm` |
| Nabız yüksek | `hr > hr_warning_high_bpm` | `hr >= hr_critical_high_bpm` |
| SpO₂ düşük | `spo2_critical_low_percent < spo2 <= spo2_warning_low_percent` | `spo2 <= spo2_critical_low_percent` |
| GSR | `gsr_change_pct >= gsr_warning_delta_pct` | `gsr_change_pct >= gsr_high_delta_pct` (yalnızca bilgi; olay üretmez) |

### 6.2. Fizyolojik eşikleri güncelleme

**PUT** `/me/thresholds`

**Tam değiştirme:** Tüm alanlar zorunludur. Eksik alan 422 döner, `null`'a çevrilmez.

Request:

```json
{
  "hr_critical_low_bpm": 50,
  "hr_warning_low_bpm": 60,
  "hr_warning_high_bpm": 100,
  "hr_critical_high_bpm": 120,
  "spo2_critical_low_percent": 91,
  "spo2_warning_low_percent": 95,
  "gsr_warning_delta_pct": 10,
  "gsr_high_delta_pct": 20,
  "is_enabled": true
}
```

**Geçerlilik aralıkları** (firmware `validConfig()` ile aynı; aksi hâlde cihaz `CFG_ERR,RANGE` döner):

| Kural |
|---|
| `30 <= hr_critical_low_bpm < hr_warning_low_bpm` |
| `35 <= hr_warning_low_bpm < hr_warning_high_bpm` |
| `hr_warning_high_bpm <= 180` ve `hr_warning_high_bpm < hr_critical_high_bpm <= 220` |
| `70 <= spo2_critical_low_percent < spo2_warning_low_percent <= 100` |
| `1 <= gsr_warning_delta_pct < gsr_high_delta_pct <= 999` |
| `is_enabled`: JSON boolean |

Response: 6.1 ile aynı yapı, `config_version` bir artmış olarak döner.

`is_enabled = false` iken sunucu yaşamsal değer olayı üretmez (7.2). Firmware v4 fizyolojik eşikleri yalnızca saklar; değerlendirmeyi sunucu yapar.

### 6.3. Düşme eşiklerini listeleme

**GET** `/me/fall-thresholds`

Response:

```json
{
  "success": true,
  "message": "Düşme eşikleri getirildi.",
  "data": {
    "config_version": 1,
    "fall_thresholds": [
      {
        "activity_code": "rest",
        "freefall_threshold_mps2": 5.5,
        "impact_threshold_mps2": 18.0,
        "still_std_threshold_mps2": 1.4,
        "still_duration_ms": 5000,
        "created_at": "2026-12-02T12:00:00.000Z",
        "updated_at": "2026-12-02T12:00:00.000Z"
      }
    ]
  }
}
```

Liste her zaman 10 satır içerir: 2.3'teki 9 aktivite ve cihazın 255 yuvası için `general`. Yeni hesap ve profillerde satırlar firmware v4 varsayılanlarıyla oluşturulur: serbest düşüş 5.5, hareketsizlik 1.4 / 5000 ms; darbe `rest` 18, `slow_walk` 20, `fast_walk` 24, `sit_stand` 20, `carry_swing` 20, `stairs` 24, diğerleri ve `general` 20. v1.16 öncesinde oluşturulmuş satırlar (3.0 / 18.0 / 1.4 / 1000) değiştirilmez. Cihaza yalnızca 7 yuva yazılır (2.4); `soft_surface_drop`, `sudden_direction_change` ve `safe_fall_test` satırları cihaza gönderilmez.

| Alan | Birim | Anlamı (firmware düşme durum makinesi) |
|---|---|---|
| `freefall_threshold_mps2` | m/s² | İvme büyüklüğü bunun altına inerse serbest düşüş adayı |
| `impact_threshold_mps2` | m/s² | Serbest düşüşten sonra 1,5 sn içinde bunun üstüne çıkarsa darbe |
| `still_std_threshold_mps2` | m/s² | Darbeden sonra 0,4 sn'lik ivme standart sapması bunun altındaysa hareketsiz |
| `still_duration_ms` | ms | Darbeden sonra kesintisiz hareketsizlik bu süreye ulaşınca düşme doğrulanır (`E,FALL`) |

### 6.4. Tek aktivitenin düşme eşiğini getirme / güncelleme

**GET** `/me/fall-thresholds/:activity_code`
**PUT** `/me/fall-thresholds/:activity_code`

`activity_code`: 2.3'teki 9 kod veya `general` (cihazın 255 yuvası).

PUT request (tam değiştirme, tüm alanlar zorunlu):

```json
{
  "freefall_threshold_mps2": 5.5,
  "impact_threshold_mps2": 20.0,
  "still_std_threshold_mps2": 1.4,
  "still_duration_ms": 5000
}
```

**Geçerlilik aralıkları** (firmware v4 `validFall()` ile aynı; aksi hâlde cihaz `CFG_ERR,RANGE` döner):

| Kural |
|---|
| `0.5 <= freefall_threshold_mps2 <= 8.0` |
| `10.0 <= impact_threshold_mps2 <= 60.0` ve `impact_threshold_mps2 > freefall_threshold_mps2 + 5` |
| `0.1 <= still_std_threshold_mps2 <= 5.0` |
| `300 <= still_duration_ms <= 10000` (tamsayı) |

Response:

```json
{
  "success": true,
  "message": "Düşme eşiği güncellendi.",
  "data": {
    "activity_code": "slow_walk",
    "freefall_threshold_mps2": 5.5,
    "impact_threshold_mps2": 20.0,
    "still_std_threshold_mps2": 1.4,
    "still_duration_ms": 5000,
    "config_version": 4,
    "created_at": "2026-12-02T12:00:00.000Z",
    "updated_at": "2026-12-02T12:45:00.000Z"
  }
}
```

`config_version` kullanıcı/profil başına tek sayacın güncel değeridir (6.5); hangi aktivite güncellenmiş olursa olsun GET ve PUT aynı güncel değeri döndürür.

Geçersiz `activity_code` 404 döner.

### 6.5. Cihaza yazılacak ayarı getirme

**GET** `/me/device-config/:activity_code`

Fizyolojik eşikleri ve cihazın 7 düşme yuvasının eşiklerini firmware v4 ayar paketi olarak (2.4) döndürür. v1.16: Paket aktiviteden bağımsızdır; yol parametresi eski istemciler için yalnızca doğrulanır (geçersiz kod 404). Yanıttan `activity_code` ve `activity_id` kaldırıldı. Yeni istemciler 16.2'yi kullanır.

Response:

```json
{
  "success": true,
  "message": "Cihaz ayarı hazırlandı.",
  "data": {
    "config_version": 4,
    "ble_commands": [
      "BEGIN,4",
      "HR,50,60,100,120",
      "O2,91,95",
      "GS,10,20",
      "F1,0,5.5,18.0",
      "F1,1,5.5,20.0",
      "F1,2,5.5,24.0",
      "F1,3,5.5,20.0",
      "F1,4,5.5,20.0",
      "F1,5,5.5,24.0",
      "F1,255,5.5,20.0",
      "F2,0,1.4,5000",
      "F2,1,1.4,5000",
      "F2,2,1.4,5000",
      "F2,3,1.4,5000",
      "F2,4,1.4,5000",
      "F2,5,1.4,5000",
      "F2,255,1.4,5000",
      "COMMIT"
    ]
  }
}
```

Fizyolojik eşiklerden biri tanımsızsa veya cihaza yazılacak 7 yuvadan biri firmware aralığı dışındaysa 409 döner; `error.details` alanı gösterir (ör. `fall_thresholds.stairs.impact_threshold_mps2`). v1.16 öncesi kayıtlarda darbe eşiği 10'un altında olabilir; önce 6.4 ile güncellenmelidir.

**`config_version` kuralı:** Profil başına tek sayaçtır. Fizyolojik eşik, aktivite veya düşme eşiği güncelleyen her başarılı PUT sayacı bir artırır; eşzamanlı güncellemeler sıraya alınır. Üst sınır 4294967295'tir; aşılması 409 döner ve değişiklik yapılmaz. Telefon ayarı BLE ile uygulayıp CFG_OK alınca §16.3 uçuna bildirir. Ölçümlerde kullanılan `config_version` gönderilir; heartbeat sürüm bildirimi onay sayılmaz. Henüz profili olmayan eski istemcilerde hesap başlangıç ayarı sayacı korunur.

---

## 7. Acil durum olayları

### Olay türleri ve kaynakları

| `event_type` | Kaynak | Önem/geri sayım |
|---|---|---|
| `fall` | Telefon: firmware `E,FALL` (2.5); ölçüm: yalnızca `fall_detected = true` (eski istemci alanı) | Critical ve geri sayım. v1.16: `fall_candidate` olay açmaz |
| `manual_sos` | Telefon: firmware `E,SOS` (2.5) | Daima critical; doğrudan escalated, geri sayım yok |
| `high_heart_rate` | Sunucu, geçerli nabız ve profil eşikleri | warning/critical |
| `low_heart_rate` | Sunucu, geçerli nabız ve profil eşikleri | warning/critical |
| `low_spo2` | Sunucu, geçerli SpO₂ ve profil eşikleri | warning/critical |

`high_stress` otomatik yeniden eklenmedi; eski kayıtlar okunabilir ve bu türle filtrelenebilir.

**Durumlar:** `pending`, `cancelled`, `escalated`, `resolved`.

- Warning: `pending`, `countdown_seconds: 0`, `deadline_at: null`; hiçbir bildirim üretilmez. Geçerli normal değer uyarıyı resolved yapar.
- Critical: pending ve sunucu deadline'ı; süresi dolunca worker escalated yapar. SOS doğrudan escalated olur. `EVENT_COUNTDOWN_SECONDS=0` ayarlanırsa diğer kritikler de hemen escalated olur.
- Warning → critical aynı olay kimliğinde gerçekleşir. Geri sayım kritikleşme anında sunucu saatinden başlar. Yeniden gelen paketler deadline'ı uzatmaz, önem devam eden dönem içinde düşürülmez.
- Kullanıcının iptal/çözme işlemi fiziksel koşulun normale döndüğünün kanıtı değildir. Kapalı kritik olay aynı koşul sürerken yeniden açılmaz. Kapatılmış bir warning gerçekten kritikleşirse aynı ID kritik olarak yeniden pending/escalated yapılır; kritik uyarı bastırılmaz.
- Koşulun normalleşmesi `condition_cleared_at` ile ayrı tutulur. Kritik alarm sensörün tek normal paketiyle iptal edilmez; mevcut alarm kullanıcı/worker akışını korur. Koşul daha sonra tekrar başlarsa yeni ID açılır; önceki alarmın kullanıcı durumu ayrıca saklanır.
- Dönem kapsamı profil + tür + test modudur. Profilsiz legacy cihazlarda cihaz + tür + test modu kullanılır.
- **Ayrık cihaz olayları (v1.16):** Telefonun gönderdiği `manual_sos` ve `fall` sürekli bir koşul değil, cihazın doğruladığı tekil olaylardır. Açık bir olay varken gelen yeni anahtar o olayla birleşir. Kullanıcı olayı kapattıktan sonra (iptal/çözme; firmware'de "İYİYİM" `E,OK`) yeni anahtar **yeni alarm** açar.

**Kalıcı tekrar önleme:** Cihaz + olay anahtarı her zaman ilk bağlandığı olaya gider; açık bir olayla birleştirilen farklı telefon anahtarları da kaydedilir. Normalleşme/kapatma sonrası bu eski anahtarlar yeni alarm üretmez. `event_key` iki tabloda aynı binary, büyük/küçük harfe duyarlı karşılaştırmayı kullanır. Telefon aynı yeniden gönderimde anahtarı birebir korumalıdır. `srv-` öneki (ASCII, büyük/küçük harf fark etmeksizin) yeni telefon anahtarlarında ayrılmıştır. Önceki sürümden kalan tam sunucu anahtarı çakışmasında sunucu farklı, rastgele anahtar kullanır; eski telefon kaydı yeni sunucu olayını bastıramaz.

### 7.1. Telefondan olay oluşturma

**POST** `/me/devices/:deviceId/events`

Telefonun gönderebileceği türler: `fall`, `manual_sos`. Diğer türler 422 döner, çünkü sunucu onları ölçümlerden kendisi üretir. Böylece aynı olay iki kez açılmaz.

Request:

```json
{
  "event_key": "c3a1e2d4-7b8f-4e6a-9d1c-2f3b4a5c6d7e",
  "event_type": "fall",
  "detected_at": "2026-12-02T12:30:00.000Z",
  "activity_code": "slow_walk",
  "measurement_sample_id": "6f1c2a7e-2b9d-4c51-9b7e-0f3a1d2c4b5e"
}
```

| Alan | Zorunlu | Kural |
|---|---|---|
| `event_key` | Evet | Telefonun ürettiği UUID, 1–64 Unicode kod noktası. Cihaz başına benzersiz ve binary karşılaştırılır; `srv-` öneki ayrılmıştır; yeniden gönderimde birebir aynı kalır. Baş veya sonda boşluk varsa kırpılmaz, 422 döner |
| `event_type` | Evet | `fall` veya `manual_sos` |
| `detected_at` | Evet | Telefonun BLE olayını aldığı an (gecikmeli olay için 2.5); bölüm 13'teki zaman kuralları geçerli |
| `activity_code` | Hayır | 2.3 tablosu (`general` hariç). v1.16: cihaz `act = 255` bildirdiyse `null` veya gönderilmez. `safe_fall_test` olayı test yapar |
| `measurement_sample_id` | Hayır | Gönderilmez/null ise bağ yok. Gönderilirse cihazın mevcut profiline ait ölçüm bulunmalıdır; bulunmazsa 422, başka profil geçmişindeyse 409. İlk tetikleyen ölçüm bağı korunur |
| `description` | Hayır | null veya 1–500 Unicode kod noktası. Gönderilmezse olay türünden açıklama üretilir; eski bilinmeyen kayıtlar null kalır |

Response – yeni olay HTTP 201, aynı dönem veya aynı `event_key` HTTP 200. Aynı anahtar farklı tür/zaman/aktivite/ölçüm/açıklamayla gönderilirse 409; eski geçiş kayıtlarında yalnız mevcut tür doğrulanabilir. Aynı istek profil taşıması sonrası tekrarlandığında da ilk olay döner, yeni profilde kayıt açılmaz:

```json
{
  "success": true,
  "message": "Acil durum olayı oluşturuldu.",
  "data": {
    "deduplicated": false,
    "event": {
      "id": "25",
      "user_id": "1",
      "device_id": "1",
      "measurement_id": "501",
      "event_key": "c3a1e2d4-7b8f-4e6a-9d1c-2f3b4a5c6d7e",
      "event_type": "fall",
      "activity_code": "slow_walk",
      "is_test": false,
      "status": "pending",
      "detected_at": "2026-12-02T12:30:00.000Z",
      "countdown_seconds": 30,
      "deadline_at": "2026-12-02T12:30:31.000Z",
      "resolved_at": null,
      "resolution_reason": null,
      "created_at": "2026-12-02T12:30:01.000Z",
      "updated_at": "2026-12-02T12:30:01.000Z",
      "profile_id": null,
      "severity": "critical",
      "description": "Kritik: Olası düşme algılandı.",
      "last_detected_at": "2026-12-02T12:30:00.000Z",
      "condition_cleared_at": null
    }
  }
}
```

- `deadline_at` = sunucunun olayı kabul ettiği an + `countdown_seconds`. `detected_at`'e göre hesaplanmaz; geç gelen olayın geri sayımı kısalmaz.
- `manual_sos`: `countdown_seconds = 0`, `deadline_at = created_at`, `status = escalated`. Bildirimler hemen kuyruğa girer; alıcılar olay sahibi ve olayın profiline kabul edilmiş, iptal edilmemiş izni olan takipçilerdir (§11). Acil kişi kaydı (§8) tek başına bildirim almaz.
- `activity_code = safe_fall_test` ise `is_test = true` olur. Geri sayım ve durum geçişleri normal işler (uygulama testi için), ancak bildirim **yalnızca olay sahibine** gider, takipçilere gitmez (§11) ve olay `active_event_count`'a sayılmaz. Bu kural `manual_sos` için de geçerlidir.

### 7.2. Sunucunun ölçümden koşul değerlendirmesi

Profil bağlı ölçüm kendi profil eşiklerini kullanır; profilesiz legacy ölçüm hesap eşiklerini kullanır. Fizyolojik değerlendirme için `is_enabled = true` gerekir. İstemcinin level alanı tek başına olay üretmez.

| Tür | Warning eşiği | Critical eşiği |
|---|---|---|
| `high_heart_rate` | Geçerli nabız ≥ `hr_warning_high_bpm` | Geçerli nabız ≥ `hr_critical_high_bpm` ve **kalıcılık** |
| `low_heart_rate` | Geçerli nabız < `hr_warning_low_bpm` | Geçerli nabız < `hr_critical_low_bpm` ve **kalıcılık** |
| `low_spo2` | Geçerli SpO₂ ≤ `spo2_warning_low_percent` | Geçerli SpO₂ ≤ `spo2_critical_low_percent` ve **kalıcılık** |
| `fall` | — (v1.16: `fall_candidate` olay açmaz) | `fall_detected = true` veya telefonun fall bildirimi (7.1) |

**Kalıcılık:** Kritik değer tek pakette kritik olay açmaz; en az 5 sn sürmelidir.
- **`level` gönderilmediyse veya `null` ise (firmware v4):** Sunucu, aynı bileklik ve profilde bu ölçümle biten kesintisiz kritik gözlem dizisinin en az 5 sn sürdüğünü denetler. Dizideki ardışık ölçümler arasında en fazla 2,5 sn boşluk olabilir. Geçersiz (`null`) değer veya kritik olmayan geçerli değer diziyi böler. Önceki ölçümler o anki profil eşikleriyle değerlendirilir; dizi aynı istekteki önceki öğeleri de kapsar.
- **`level` gönderildiyse (eski firmware):** Kritik için `level = 2` gerekir. Değer kritik eşiği aşsa da level 2 değilse warning olarak tutulur.
- Level 2 ama normal sensör değeri olay açmaz. Düşme fizyolojik `is_enabled` ayarından bağımsızdır.
- **`fall_candidate`** ölçümde yalnızca saklanır. Bu bayrağın 1 olduğu ölçüm düşme koşuluna dokunmaz: olay açmaz, açık olayı veya koşulu temizlemez, zaman imlecini ilerletmez. Bayrak 0 olan sonraki ölçüm düşme koşulunu normal sayar.
- Her türün geçerli normal değeri koşulu temizler; null/geçersiz sensör normal sayılmaz. Eksik eşik veya kapalı fizyolojik değerlendirme iyileşme olarak yorumlanmaz.
- Her dönem için zaman imleci tutulur. Daha eski ölçüm geçmişe kaydedilir fakat koşulu/alarmları değiştirmez. Eşit zamanda mevcut anormal gözlem normalle ezilmez; önem yükseltilebilir. Daha önce aynı zamanda normal gözlem işlenmişse ikinci çelişkili gözlem yeni alarm açmaz.
- Sıralama özgün gözlem zamanıyla yapılır; gelecekteki iki farklı örnek aynı sunucu zamanına kırpılıp eşitlenmez. Bölüm 13'teki en fazla 5 dakikalık ileri saat toleransı korunur; geri sayım yine sunucu kabul/kritikleşme anından başlar.
- `measured_at` 10 dakikadan eskiyse ölçüm sadece saklanır; yeni olay açmaz, mevcut koşulu da temizlemez.
- Sunucu anahtarı normalde `srv-<sample_id>-<event_type>` (uzunsa hash) biçimindedir. İlk kaynak ölçüm bağlanır; uyarıdan kritiğe geçişte bu bağ değiştirilmez, son gözlem `last_detected_at` ile belirtilir.
- Ayrık telefon olayları (`manual_sos`, `fall`) bu zaman imleci kuralına takılmaz: daha yeni bir ölçüm işlenmiş olsa da kabul edilir (bağlantı kopukken cihaz kuyruğunda bekleyen `E,FALL`). İmleç geri gitmez. Önceden kaydedilmiş anahtarın idempotent tekrarı eski olayı döndürür.

### 7.3. Olayları listeleme

**GET** `/me/events?status=pending&page=1&limit=20`
**GET** `/users/:id/events?page=1&limit=20` (yakın)

Tüm liste uçlarında opsiyonel filtreler: `status`, `event_type`, `severity`, `start_date`, `end_date`, `page`, `limit`. Tarihler `detected_at` üzerine uygulanır (sınırlar dahil); YYYY-MM-DD veya saat dilimli ISO 8601 kabul edilir. Geçersiz takvim tarihi, filtre dizisi/türü, ters aralık veya taşan sayfalama 400 döner. Sıralama: `detected_at DESC, id DESC`. Tarih aralığı yalnızca 7 günle sınırlı değildir; geçmiş veriler sorgulanabilir.

`/users/:id/events` takipçi için yalnız izinli profillerin birleşimidir; profil parametresiyle kapsam genişletilemez. Profili bilinmeyen veya silinmiş profil kayıtları takipçiye açılmaz.

Response:

```json
{
  "success": true,
  "message": "Acil durum kayıtları getirildi.",
  "data": {
    "events": [
      {
        "id": "25",
        "user_id": "1",
        "device_id": "1",
        "measurement_id": "501",
        "event_key": "c3a1e2d4-7b8f-4e6a-9d1c-2f3b4a5c6d7e",
        "event_type": "fall",
        "activity_code": "slow_walk",
        "is_test": false,
        "status": "pending",
        "detected_at": "2026-12-02T12:30:00.000Z",
        "countdown_seconds": 30,
        "deadline_at": "2026-12-02T12:30:31.000Z",
        "resolved_at": null,
        "resolution_reason": null,
        "created_at": "2026-12-02T12:30:01.000Z",
        "updated_at": "2026-12-02T12:30:01.000Z",
        "profile_id": null,
        "severity": "critical",
        "description": "Kritik: Olası düşme algılandı.",
        "last_detected_at": "2026-12-02T12:30:00.000Z",
        "condition_cleared_at": null
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 1,
      "total_pages": 1
    }
  }
}
```

### 7.4. Olayı iptal etme / çözme

**PUT** `/me/events/:id`

Request:

```json
{
  "action": "cancel",
  "resolution_reason": "Kullanıcı güvende olduğunu onayladı."
}
```

| `action` | İzin verilen durum | Sonuç |
|---|---|---|
| `cancel` | warning pending veya deadline öncesi critical pending | `cancelled`; tüm queued bildirimler cancelled |
| `resolve` | warning pending, deadline öncesi critical pending veya escalated | `resolved`; tüm queued bildirimler cancelled |

Başka durumdaki veya süresi dolmuş pending kritik olay 409 döner. Worker gecikmesi cancel/resolve yoluyla aşılamaz; server saati kilit alındıktan sonra kontrol edilir. `resolution_reason` opsiyoneldir, null veya en fazla 255 Unicode kod noktasıdır; uzun değer sessizce kesilmez (422). Yalnızca olayın sahibi işlem yapabilir; yakın kişiler v1.2'de olayı değiştiremez.

Response:

```json
{
  "success": true,
  "message": "Acil durum geri sayımı iptal edildi.",
  "data": {
    "id": "25",
    "status": "cancelled",
    "resolved_at": "2026-12-02T12:30:10.000Z",
    "resolution_reason": "Kullanıcı güvende olduğunu onayladı.",
    "created_at": "2026-12-02T12:30:01.000Z",
    "updated_at": "2026-12-02T12:30:10.000Z"
  }
}
```

Geri sayım backend tarafından yönetilir. Mobil uygulama kapalı olsa bile sunucu `deadline_at` geçen `pending` olayları `escalated` yapar ve bildirimleri gönderir (bölüm 11).

**Bileklikten "İYİYİM" (`E,OK`, 2.5):** Telefon `ref_id`'nin karşılığı olan olayın güncel durumuna bakar.
- `pending` ve geri sayım sürüyorsa `cancel` gönderir.
- `escalated` ise (SOS daima böyledir) `resolve` gönderir.
- 409 alırsa olayı yeniden okuyup duruma göre tekrar dener. Deadline geçmiş ama worker henüz `escalated` yapmamışsa ikisi de 409 döner; birkaç saniye sonra `resolve` geçerli olur.
- `ACK` yalnızca işlem telefonda kalıcı kuyruğa yazıldıktan sonra gönderilir.

---

### 7.5. Profil olay geçmişi

**GET** `/profiles/{profile_id}/events`

Sahibi veya kabul edilmiş profil izni olan kullanıcı okuyabilir. Yetkisiz/silinmiş profil 404. Filtreler ve sayfalama §7.3 ile aynıdır.

```json
{
  "success": true,
  "message": "Profil olayları getirildi.",
  "data": {
    "events": [
      {
        "id": "25",
        "user_id": "1",
        "device_id": "1",
        "measurement_id": "501",
        "event_key": "c3a1e2d4-7b8f-4e6a-9d1c-2f3b4a5c6d7e",
        "event_type": "fall",
        "activity_code": "slow_walk",
        "is_test": false,
        "status": "pending",
        "detected_at": "2026-12-02T12:30:00.000Z",
        "countdown_seconds": 30,
        "deadline_at": "2026-12-02T12:30:31.000Z",
        "resolved_at": null,
        "resolution_reason": null,
        "created_at": "2026-12-02T12:30:01.000Z",
        "updated_at": "2026-12-02T12:30:01.000Z",
        "profile_id": "12",
        "severity": "critical",
        "description": "Kritik: Olası düşme algılandı.",
        "last_detected_at": "2026-12-02T12:30:00.000Z",
        "condition_cleared_at": null
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 1,
      "total_pages": 1
    }
  }
}
```

### 7.6. Olay detayı

**GET** `/events/{event_id}`

Sahibi veya olayın profiline halen izinli kullanıcı okuyabilir. Geçersiz kimlik 400; bulunmayan, izinsiz veya başka hesaba ait olay 404. Sahip silinmiş/profilsiz geçmişi okuyabilir; takipçi okuyamaz. Profil silinmesi veya izin iptali sonraki okumayı kapatır.

```json
{
  "success": true,
  "message": "Olay detayı getirildi.",
  "data": {
    "event": {
      "id": "25",
      "user_id": "1",
      "device_id": "1",
      "measurement_id": "501",
      "event_key": "c3a1e2d4-7b8f-4e6a-9d1c-2f3b4a5c6d7e",
      "event_type": "fall",
      "activity_code": "slow_walk",
      "is_test": false,
      "status": "pending",
      "detected_at": "2026-12-02T12:30:00.000Z",
      "countdown_seconds": 30,
      "deadline_at": "2026-12-02T12:30:31.000Z",
      "resolved_at": null,
      "resolution_reason": null,
      "created_at": "2026-12-02T12:30:01.000Z",
      "updated_at": "2026-12-02T12:30:01.000Z",
      "profile_id": "12",
      "severity": "critical",
      "description": "Kritik: Olası düşme algılandı.",
      "last_detected_at": "2026-12-02T12:30:00.000Z",
      "condition_cleared_at": null
    }
  }
}
```

Alanlar: `severity` dönem içinde görülen en yüksek önem; `description` kayıtlı açıklama; `last_detected_at` son anormal gözlem zamanı; `condition_cleared_at` koşulun son normalleşmesi veya kapatılmış SOS için sunucu bitişi. Kullanıcı `status` alanı bu koşul bilgisinden bağımsızdır. Warning olayında `deadline_at` null'dır.

---

## 8. Acil durum kişileri

### 8.1. Kişileri listeleme

**GET** `/me/contacts`

Response:

```json
{
  "success": true,
  "message": "Acil durum kişileri getirildi.",
  "data": {
    "contacts": [
      {
        "id": "10",
        "user_id": "1",
        "linked_user_id": "2",
        "full_name": "Ahmet Yılmaz",
        "phone_number": "+905551112233",
        "priority": 1,
        "is_active": true,
        "phone_verified_at": null,
        "created_at": "2026-12-02T12:00:00.000Z",
        "updated_at": "2026-12-02T12:00:00.000Z"
      }
    ]
  }
}
```

Yalnızca aktif kişiler, `priority ASC, id ASC` sırasıyla döner.

### 8.2. Kişi ekleme

**POST** `/me/contacts`

Request:

```json
{
  "linked_user_id": null,
  "full_name": "Ahmet Yılmaz",
  "phone_number": "+905551112233",
  "priority": 1
}
```

- `linked_user_id` (uygulama kullanıcısı, push alır) veya `phone_number` (SMS alır) alanlarından en az biri zorunludur.
- `phone_number` E.164 biçiminde olmalıdır: `+` ile başlar, ardından ilki 0 olmayan 8–15 rakam gelir (`+905551112233`). Boşluk, tire, başta `0` veya `+` olmadan yazılan numara 422 (`field: phone_number`) alır.
- Doğrulama hatalarında `details` ilgili alanı (`full_name`, `phone_number`, `linked_user_id`, `priority`) belirtir.
- `priority` 1–65535 arası JSON tamsayısıdır (`"2"`, `true`, `[2]` 422); 1 en yüksek önceliktir. `phone_number` metin veya `null` olmalıdır.
- Pasif kişi yeniden eklenince numara değiştiyse `phone_verified_at` sıfırlanır.

Response – HTTP 201: 8.1'deki tek kişi nesnesi.

### 8.3. Kişiyi pasifleştirme

**DELETE** `/me/contacts/:contactId`

Response:

```json
{
  "success": true,
  "message": "Acil durum kişisi pasifleştirildi.",
  "data": {
    "id": "10",
    "is_active": false,
    "created_at": "2026-12-02T12:00:00.000Z",
    "updated_at": "2026-12-02T13:00:00.000Z"
  }
}
```

- Başka kullanıcıya ait kişi 403, bulunamayan kişi 404 döner.

Acil kişi olmak veri görüntüleme izni vermez. Görüntüleme için bölüm 9 gerekir.

---

## 9. Kullanıcılar arası erişim izinleri

Veri sahibi (`owner`) bir yakınını (`viewer`) davet eder. Yakın kabul edince yalnızca ilgili profilin verisini `/profiles/{profile_id}/...` uçlarından veya izinli profillerin birleşimini `/users/:id/...` uçlarından **yalnızca okuyabilir**.

### 9.1. Erişim daveti gönderme

**POST** `/me/access`

Aynı işlem için **POST** `/users/{id}/access` de kullanılabilir. Bu yoldaki `id` veri sahibidir, davet alıcısı değildir. Token sahibi bu id ile aynı olmalı ve monitored rolünde olmalıdır; başka hesaba yazma 404, geçersiz id 400, follower yazması 403. Davet alıcısı `viewer_id` ile belirtilir.

Request:

```json
{
  "viewer_id": "2",
  "profile_id": "12"
}
```

Response – HTTP 201:

```json
{
  "success": true,
  "message": "Erişim isteği gönderildi.",
  "data": {
    "id": "15",
    "owner_id": "1",
    "profile_id": "12",
    "viewer_id": "2",
    "status": "pending",
    "created_at": "2026-12-02T12:45:00.000Z",
    "updated_at": "2026-12-02T12:45:00.000Z",
    "accepted_at": null,
    "revoked_at": null
  }
}
```

`owner_id` token'dan alınır. `profile_id` zorunludur; geriye uyum için yalnızca tek aktif profil varsa gönderilmediğinde o profil seçilir (aksi halde 422). Başkasının/silinmiş profilinde 404. Aynı profil + kişiye `pending` veya `accepted` bir kayıt varsa 409 döner. `rejected` veya `revoked` kayıt varsa yeniden `pending` yapılır.

**POST** `/profiles/{profile_id}/access` aynı işlemin profil yoludur; gövdede yalnızca `viewer_id` yeterlidir. Yoldaki profil esas alınır.

#### Birden fazla profil seçme

`POST /users/{id}/access` veya `POST /me/access` gövdesinde `profile_ids` kullanılır:

```json
{
  "viewer_id": "2",
  "profile_ids": ["12", "13"]
}
```

- 1–5 farklı, pozitif profil kimliği; `profile_id` ile birlikte gönderilemez. Boş/null liste, dizi/nesne öğesi veya tekrar eden kimlik 422.
- Tüm profiller token sahibine ait ve silinmemiş olmalıdır. Herhangi biri uygun değilse 404; hiçbir kısmi davet yazılmaz.
- Her seçilen profile ayrı erişim kaydı döner. Her kaydı yalnız ilgili viewer kabul/reddedebilir. Profil başına iptal bağımsızdır; diğer takipçiler veya diğer profiller etkilenmez.
- Çoklu seçim mevcut pending/accepted kayıtları değiştirmez; kabul edilmiş profil için yeniden onay gerekmez. Rejected/revoked kayıt yeniden pending olur ve viewer tekrar kabul etmeden veri açılmaz.
- Çoklu seçimin dışında bırakılan eski izin kendiliğinden silinmez; kaldırmak için ilgili kayda DELETE gerekir. Seçim yeni davet kapsamıdır, tüm izinleri değiştiren PUT değildir.
- Yeni/yeniden davet varsa HTTP201, tüm kayıtlar zaten pending/accepted ise HTTP200. Tek `profile_id` kullanan eski istekte mevcut pending/accepted için 409 davranışı korunur.

Çoklu yanıt (`data.permissions` tek profil isteğindeki kayıtlarla aynı alanları içerir):

```json
{
  "success": true,
  "message": "Erişim isteği gönderildi.",
  "data": {
    "permissions": [
      {
        "id": "15",
        "owner_id": "1",
        "profile_id": "12",
        "viewer_id": "2",
        "status": "pending",
        "created_at": "2026-12-03T13:00:00.000Z",
        "updated_at": "2026-12-03T13:00:00.000Z",
        "accepted_at": null,
        "revoked_at": null
      },
      {
        "id": "16",
        "owner_id": "1",
        "profile_id": "13",
        "viewer_id": "2",
        "status": "pending",
        "created_at": "2026-12-03T13:00:00.000Z",
        "updated_at": "2026-12-03T13:00:00.000Z",
        "accepted_at": null,
        "revoked_at": null
      }
    ],
    "created_count": 2,
    "reissued_count": 0,
    "unchanged_count": 0
  }
}
```

### 9.2. Erişim izinlerini listeleme

**GET** `/me/access`

Response:

```json
{
  "success": true,
  "message": "Erişim izinleri getirildi.",
  "data": {
    "incoming": [
      {
        "id": "15",
        "owner_id": "1",
        "profile_id": "12",
        "viewer_id": "2",
        "status": "pending",
        "created_at": "2026-12-02T12:45:00.000Z",
        "updated_at": "2026-12-02T12:45:00.000Z",
        "accepted_at": null,
        "revoked_at": null
      }
    ],
    "outgoing": []
  }
}
```

- `incoming`: Kullanıcının viewer olduğu kayıtlar.
- `outgoing`: Kullanıcının owner olduğu kayıtlar.
- Her kayıt tek profile aittir. Geçişte hiç aktif profili bulunmayan eski kayıtta `profile_id: null` kalabilir; bu kayıt hiçbir veriye erişim sağlamaz.
- Profil silinince bekleyen/kabul edilmiş izinler iptal edilir. Silinmiş profil daveti kabul edilemez.

### 9.3. Daveti kabul etme veya reddetme

**PUT** `/me/access/:id`

Uyum yolu: **PUT** `/access/{id}` (aynı viewer ve durum denetimleri).

Request (`accept` veya `reject`):

```json
{
  "action": "accept"
}
```

Yalnızca davet edilen viewer yanıtlayabilir (aksi hâlde 403). Yalnızca `pending` durumundaki kayıt yanıtlanabilir (aksi hâlde 409).

Response:

```json
{
  "success": true,
  "message": "Erişim isteği güncellendi.",
  "data": {
    "id": "15",
    "owner_id": "1",
    "profile_id": "12",
    "viewer_id": "2",
    "status": "accepted",
    "created_at": "2026-12-02T12:45:00.000Z",
    "updated_at": "2026-12-02T12:50:00.000Z",
    "accepted_at": "2026-12-02T12:50:00.000Z",
    "revoked_at": null
  }
}
```

### 9.4. Erişim iznini iptal etme

**DELETE** `/me/access/:id`

Uyum yolu: **DELETE** `/access/{id}` (aynı owner/viewer yetkileri).

Owner veya viewer iptal edebilir. Response:

```json
{
  "success": true,
  "message": "Erişim izni iptal edildi.",
  "data": {
    "id": "15",
    "owner_id": "1",
    "profile_id": "12",
    "viewer_id": "2",
    "status": "revoked",
    "created_at": "2026-12-02T12:45:00.000Z",
    "updated_at": "2026-12-02T13:00:00.000Z",
    "accepted_at": "2026-12-02T12:50:00.000Z",
    "revoked_at": "2026-12-02T13:00:00.000Z"
  }
}
```

İzin her veri isteğinde yeniden kontrol edilir; iptalden sonraki ilk istek 403 alır.

---

### 9.5. Canlı okuma, çoklu takip ve iptal kapsamı

- Canlı görüntüleme, `GET /profiles/{profile_id}/measurements/latest` veya `GET /users/:id/measurements/latest` üzerinden yeni örneklerin sorgulanmasıyla çalışır. Kabul sonrası aynı JWT yeni ölçümleri okuyabilir; token yenileme gerekmez.
- Bir profile birden fazla viewer, aynı viewer'a birden fazla owner/profil izni verilebilir. `GET /me/access` yalnız kendi incoming/outgoing kayıtlarını gösterir.
- İptal sonrasında aynı JWT ile ilgili profil detayı, latest/history/last_valid, summary/cihaz/olay sayısı, thresholds, fotoğraf, olay geçmişi ve olay detayı yeniden engellenir. Yeni profil okumaları 404; sahibi hiç izinli profil kalmayan legacy kullanıcı okumaları 403 döner. Diğer izinler varsa legacy uçlar yalnız kalan profilleri birleştirir.
- İptalin başarılı yanıtından sonra başlayan yeni istekler kapsamı DB'den denetler. Kimlik doğrulamalı API yanıtları ve fotoğraflar `Cache-Control: private, no-store` ve `Vary: Authorization` taşır. İstemci 403/404 veya izin iptalinde ekranda tuttuğu eski veriyi temizlemelidir; önceden alınmış veriyi uzaktan silme iddiası yoktur.
- İzin tarihçesi kendi `/me/access` listesinde görünür kalır; bu, sağlık verisine erişim sağlamaz. Acil kişi/bildirim alıcısı ilişkisi bölüm 8'deki ayrı ilişkidir; erişim izniyle eşit sayılmaz.

---

## 10. Push bildirim token işlemleri

### 10.1. Token kaydetme

**POST** `/me/push-tokens`

Request:

```json
{
  "provider": "fcm",
  "platform": "android",
  "installation_id": "APP-INSTALLATION-001",
  "token": "FCM_DEVICE_TOKEN"
}
```

- `platform`: `android` veya `ios`.
- `installation_id`: Uygulama kurulumunun kimliğidir, bileklik kimliği değildir. `provider` (1–32) ve `installation_id` (1–64) yalnızca boşluksuz ASCII karakter içerebilir.
- Aynı `provider + installation_id` güncellenir. Başka hesabın aktif kurulumunu farklı token ile devralmak 409; mevcut token doğrulaması gerekir. Gerçek token/hesap/platform değişiminde token_version artar. Token 1–4096 bayt boşluksuz ASCII olmalıdır; yanıtta ham token/hash bulunmaz.

Response – HTTP 201:

```json
{
  "success": true,
  "message": "Bildirim tokenı kaydedildi.",
  "data": {
    "id": "30",
    "user_id": "1",
    "provider": "fcm",
    "platform": "android",
    "installation_id": "APP-INSTALLATION-001",
    "is_active": true,
    "created_at": "2026-12-02T12:00:00.000Z",
    "updated_at": "2026-12-02T12:00:00.000Z",
    "last_registered_at": "2026-12-02T12:00:00.000Z",
    "last_used_at": null,
    "revoked_at": null,
    "token_version": 1,
    "invalidated_at": null,
    "last_error_code": null
  }
}
```

### 10.2. Tokenı pasifleştirme

**DELETE** `/me/push-tokens/:id`

Response:

```json
{
  "success": true,
  "message": "Bildirim tokenı pasifleştirildi.",
  "data": {
    "id": "30",
    "is_active": false,
    "created_at": "2026-12-02T12:00:00.000Z",
    "updated_at": "2026-12-02T13:00:00.000Z",
    "last_registered_at": "2026-12-02T12:00:00.000Z",
    "last_used_at": null,
    "revoked_at": "2026-12-02T13:00:00.000Z",
    "user_id": "1",
    "provider": "fcm",
    "platform": "android",
    "installation_id": "APP-INSTALLATION-001",
    "token_version": 2,
    "invalidated_at": null,
    "last_error_code": null
  }
}
```

Çıkış yapılırken uygulama bu ucu çağırır. Başka kullanıcıya ait token 403, bulunamayan token 404 döner.

Kayıtta (10.1) doğrulama hatası `details` içinde ilgili alanı (`provider`, `platform`, `installation_id`, `token`) belirtir.

---

## 11. Bildirimler

### Gönderim kuralları (v1.12, migration 011)

- `type`: `sos` (manual_sos), `fall` (düşme), `critical` veya `warning`. `event_type` özgün olay türü; `severity` warning/critical önemidir. Eski countdown/emergency değerleri artık `delivery_stage` alanındadır; warning aşaması da vardır.
- Sahip kendi bildirimini alabilir. Takipçiler yalnız olay profilinde kabul edilmiş, iptal edilmemiş erişimle alıcı olur; acil kişi kaydı tek başına yetki sağlamaz. Countdown ve test olayları yalnız sahibine gider. Yeni SMS kuyruğu oluşturulmaz.
- Uyarılar varsayılan kapalıdır. Açıldığında warning olayları kuyruğa alınır; düşme uyarısında hem fall hem warning tercihi gerekir. Kritikleşme aynı olayda yeni aşamadır.
- **Android bildirim kanalı** (`android.channel_id`): `ulgen_<grup>_<sound|silent>_<vibrate|still>`. Grup: `event_type = manual_sos` → `sos`; diğer kritik olaylar (düşme, nabız, SpO₂; geri sayım ve acil aşamaları) → `alerts`; uyarı seviyesi → `warnings`. Son ek alıcının `sound_enabled` / `vibration_enabled` tercihinden gelir. Toplam 12 kanal; uygulama hepsini önceden oluşturur. Test olayı (`is_test`) kanal grubunu değiştirmez. v1.16: `sos` grubu eklendi; önceden SOS `alerts` kanallarını kullanıyordu.
- Olay/alıcı/aşama/kanal benzersizdir. Her aktif kurulum için ayrı teslim kaydı vardır. Warning→countdown→emergency aşamaları meşru güncellemelerdir; tek olay kimliğinde gruplanır.
- İşçi gönderimden hemen önce erişimi, aktif hesabı, tercihi, token kuşağını ve süreyi yeniden doğrular. İptal sonrası yeni gönderim ve geçmiş bildirim okuması engellenir. Sağlayıcının önceden kabul ettiği mesaj geri çağrılamaz.
- Kesin geçici hata en çok 5 denemeyle geri çekilir. Zaman aşımı/sonucu belirsiz gönderim otomatik tekrarlanmaz; token yenilemek de bu yasağı kaldırmaz. Kesin geçersiz token yalnız aynı kuşakla eşleşirse pasifleştirilip ham değeri temizlenir.
- `sent` sağlayıcının kabulünü gösterir; cihaz teslimi/okunması değildir. Çok kurulumda sayaçlar kısmi sonucu gösterir. Tarihi created_at/updated_at bilinmiyorsa null korunur.
- Sağlayıcı seçilmedi: `pushTransports` boş, `ENABLE_PUSH_WORKER=false`. Token kaydı sağlayıcıyı bağlamaz. Otomatik testler sağlayıcı taklididir.

### 11.1. Bildirimleri listeleme

**GET** `/me/notifications?page=1&limit=20`

Response:

```json
{
  "success": true,
  "message": "Bildirimler getirildi.",
  "data": {
    "notifications": [
      {
        "id": "100",
        "event_id": "25",
        "profile_id": "12",
        "recipient_user_id": "1",
        "recipient_contact_id": null,
        "title": "Acil Durum Uyarısı",
        "message": "Acil durum algılandı.",
        "type": "sos",
        "event_type": "manual_sos",
        "severity": "critical",
        "delivery_stage": "emergency",
        "navigation": {
          "screen": "event_detail",
          "event_id": "25",
          "profile_id": "12",
          "route": "/events/25"
        },
        "channel": "push",
        "status": "sent",
        "sent_at": "2026-12-03T12:31:00.000Z",
        "read_at": null,
        "provider_message_id": "PROVIDER-MESSAGE-001",
        "created_at": "2026-12-03T12:30:00.000Z",
        "updated_at": "2026-12-03T12:31:00.000Z",
        "expires_at": "2026-12-03T13:30:00.000Z",
        "delivery": {
          "attempt_count": 1,
          "sent_count": 1,
          "failed_count": 0,
          "pending_count": 0,
          "last_error_code": null,
          "last_error_at": null
        }
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 1,
      "total_pages": 1
    }
  }
}
```

### 11.2. Okundu olarak işaretleme

**PUT** `/me/notifications/:id/read`

Request: `{}`. Tekrar çağrılırsa ilk read_at korunur. Başkasının bildirimi 403; artık izin verilmeyen kendi bildirimi 404.

```json
{
  "success": true,
  "message": "Bildirim okundu olarak işaretlendi.",
  "data": {
    "id": "100",
    "read_at": "2026-12-03T12:35:00.000Z"
  }
}
```

### 11.3. Bildirim tercihleri

**GET** `/me/notification-preferences`

Response (henüz kaydedilmemiş varsayılanlar):

```json
{
  "success": true,
  "message": "Bildirim tercihleri getirildi.",
  "data": {
    "user_id": "1",
    "push_enabled": true,
    "sos_enabled": true,
    "fall_enabled": true,
    "critical_enabled": true,
    "warning_enabled": false,
    "sound_enabled": true,
    "vibration_enabled": true,
    "updated_at": null
  }
}
```

**PUT** `/me/notification-preferences`

Yedi alanın tamamı JSON boolean olarak zorunludur (eksik/metin değer 422). Her iki rol yalnız kendi tercihini yönetir.

Request:

```json
{
  "push_enabled": true,
  "sos_enabled": true,
  "fall_enabled": true,
  "critical_enabled": true,
  "warning_enabled": false,
  "sound_enabled": true,
  "vibration_enabled": true
}
```

Yanıt GET ile aynı alanları taşır; updated_at kayıt zamanıdır. Kapatmak bekleyen gönderimleri de iptal eder; yeniden açmak iptal edilmiş bildirimleri yeniden göndermez.

Android/iOS mesaj ve gerçek cihaz kontrol listesi: [GELISTIRME_DURUMU.md → Push: Android/iOS kontrol listesi](GELISTIRME_DURUMU.md#3-push-androidios-kontrol-listesi).

---

## 12. HTTP durum kodları ve hata kodları

| HTTP | `error.code` | Açıklama |
|---|---|---|
| 200 | — | İşlem başarılı (tekrar gönderim dahil) |
| 201 | — | Yeni kayıt oluşturuldu |
| 400 | `BAD_REQUEST` | Hatalı istek (geçersiz JSON, gövde JSON nesnesi değil, geçersiz tarih filtresi, taşan sayfa, yolda geçersiz kimlik) |
| 401 | `UNAUTHORIZED` | Token yok, geçersiz veya süresi dolmuş |
| 403 | `FORBIDDEN` | Erişim izni yok |
| 404 | `NOT_FOUND` | Kayıt bulunamadı veya kullanıcıya ait değil. İstisna: acil kişi (8.3), push token (10.2) ve bildirim (11.2) kayıtlarında başkasına ait kayıt 403 döner |
| 413 | `PAYLOAD_TOO_LARGE` | Yüklenen dosya (14.6) veya JSON gövdesi (100 KB) izin verilen boyutu aşıyor |
| 415 | `BAD_REQUEST` | Desteklenmeyen `Content-Encoding` veya JSON karakter kodlaması (UTF-8 dışı) |
| 409 | `CONFLICT` | Mükerrer kayıt, durum çakışması veya eşzamanlı işlem çakışması (tekrar denenebilir). Veritabanı kilitlenmesi (deadlock) sunucuda en fazla 5 kez otomatik yeniden denenir; ancak sonra 409 döner |
| 422 | `VALIDATION_ERROR` | Alan doğrulama hatası. `details` her zaman en az bir `{ field, reason }` öğesi içerir; toplu isteklerde `index` de bulunur |
| 426 | `APP_UPDATE_REQUIRED` | Uygulama sürümü minimum desteklenen sürümün altında (§17.2); `details` güncel sürüm bilgisini içerir |
| 429 | `TOO_MANY_REQUESTS` | Sınır aşıldı (ör. 24 saatte 20 destek talebi, §17.3) |
| 431 | — | İstek satırı veya başlıklar çok büyük (Node HTTP katmanı; gövde JSON zarfı değildir) |
| 500 | `INTERNAL_SERVER_ERROR` | Sunucu hatası |

### Örnek doğrulama hatası

```json
{
  "success": false,
  "message": "Sensör verisi doğrulanamadı.",
  "error": {
    "code": "VALIDATION_ERROR",
    "details": [
      {
        "index": 0,
        "field": "heart_rate_bpm",
        "reason": "-1 kabul edilmez; geçersiz değer için null ve heart_rate_valid=false gönderin."
      }
    ]
  }
}
```

---

## 13. Zaman kuralları

| Alan | Anlamı | Kim belirler |
|---|---|---|
| `measured_at` | Telefonun BLE paketini aldığı an | Telefon |
| `received_at` | Ölçümün sunucuya ulaştığı an | Backend |
| `detected_at` | Telefon olaylarında BLE olayının alındığı an; sunucu olaylarında ölçümün `measured_at`'i | Telefon / backend |
| `deadline_at` | Geri sayımın bitişi = sunucu kabul anı + `countdown_seconds` | Backend |
| `created_at`, `updated_at` | Kayıt zamanları | Backend / veritabanı |
| `last_seen_at` | Cihazdan gelen en yeni verinin `measured_at`'i veya heartbeat anı; milisaniye hassasiyetinde saklanır (migration 014) | Backend |
| `occurred_at` (bağlantı olayı) | BLE bağlantısının kurulduğu/kesildiği an (3.14) | Telefon |
| `ble_state_changed_at`, `last_ble_connected_at`, `last_ble_disconnected_at` | `occurred_at`'e göre en yeni ilgili bağlantı olayının anı | Telefon (backend türetir) |
| `last_status_at` | Telefonun son durum/heartbeat bildiriminin sunucuya ulaştığı an | Backend |
| `last_data_received_at` | Sunucunun bu bileklikten son başarılı ölçüm/olay kabul ettiği an | Backend |
| `resolved_at`, `accepted_at`, `revoked_at`, `last_registered_at`, `last_used_at`, `sent_at`, `read_at` | İlgili işlem anı | Backend |

**Cihaz saati:** ESP32'de gerçek zaman saati yoktur ve BLE paketi zaman damgası taşımaz. Bu yüzden tüm ölçüm ve olay zamanlarını telefon, paketi aldığı anda kendi UTC saatiyle damgalar. Tamponlanmış veride damga, paketin gönderildiği an değil **alındığı an** olmalıdır.

**Saat farkı kuralları (backend)**

| Durum | Davranış |
|---|---|
| `measured_at` / `detected_at`, sunucu saatinden **5 dakikadan fazla ileride** | 422 (telefon saati hatalı) |
| `measured_at`, **7 günden eski** | 422 (tampon süresi aşıldı) |
| `measured_at`, 10 dakikadan eski (ama 7 günden yeni) | Kaydedilir, olay üretmez (7.2) |
| Diğer | Normal işlenir |

Request gövdesinde `created_at`, `updated_at`, `received_at` veya yukarıdaki backend alanları gönderilirse yok sayılır.

---

## 14. Profil yönetimi

Profil, bilekliği takan ve ölçümleri izlenen kişidir (ör. "Annem", "Babam"). Bir hesap (`role = monitored`) birden fazla kişiyi profil olarak yönetebilir.

**Kurallar**
- Hesap başına en fazla **5 aktif profil** olabilir. Sınır backend'de, eşzamanlı isteklerde de aşılamayacak şekilde uygulanır. 6. profil 409 alır.
- Profil silme **yumuşaktır**: kayıt veritabanında kalır, yalnızca listelerden ve uçlardan kaybolur. İleride profile bağlanacak ölçüm ve olay kayıtları bu yüzden hiçbir zaman silinmez. Silinen profil sınırdan düşer.
- Profil fotoğrafı kişisel veridir: profil silinince fotoğraf dosyası da silinir.
- `photo_url` sunucu tarafından üretilir; istemci gönderemez.
- **Aktif profil** (uygulamada o an seçili kişi) sunucuda tutulmaz; mobil uygulama seçili `profile_id`'yi kendisi saklar ve profile bağlı isteklerde yolda gönderir. Liste sırası sabittir (oluşturulma sırası), bu yüzden uygulama varsayılan olarak ilk profili seçebilir. Seçili profil silinmişse istekler 404 döner; uygulama listeyi yenileyip başka profil seçmelidir.
- Profil listesi, detay, fotoğraf ve ölçüm okumaları sahibine veya kabul edilmiş profil izni olan kullanıcıya açıktır. Yazma/silme/eşleştirme yalnızca profil sahibine açıktır; `follower` yazamaz.

**Profil nesnesi**

| Alan | Açıklama |
|---|---|
| `id` | Profil kimliği |
| `user_id` | Profili oluşturan kullanıcı |
| `first_name` | Ad (1–100 karakter) |
| `last_name` | Soyad (1–100 karakter) |
| `description` | İsteğe bağlı açıklama (en fazla 500 karakter) veya `null` |
| `photo_url` | Fotoğraf varsa `/api/v1/profiles/{id}/photo?v=...`, yoksa `null`. Bearer token ile okunur |
| `created_at`, `updated_at` | Oluşturulma / güncellenme zamanı |

### 14.1. Profil oluşturma

**POST** `/profiles`

Request:

```json
{
  "first_name": "Ayşe",
  "last_name": "Kılınç",
  "description": "Annem"
}
```

`description` opsiyoneldir; boş metin `null` kaydedilir. Ad ve soyadın başındaki/sonundaki boşluklar kırpılır.

Response – HTTP 201:

```json
{
  "success": true,
  "message": "Profil oluşturuldu.",
  "data": {
    "profile": {
      "id": "12",
      "user_id": "1",
      "first_name": "Ayşe",
      "last_name": "Kılınç",
      "description": "Annem",
      "photo_url": null,
      "created_at": "2026-12-03T10:00:00.000Z",
      "updated_at": "2026-12-03T10:00:00.000Z"
    }
  }
}
```

Profil sınırı dolmuşsa – HTTP 409:

```json
{
  "success": false,
  "message": "Bir hesapta en fazla 5 profil olabilir.",
  "error": {
    "code": "CONFLICT",
    "details": [
      {
        "field": "profiles",
        "reason": "Profil sınırına ulaşıldı.",
        "max": 5
      }
    ]
  }
}
```

### 14.2. Profilleri listeleme

**GET** `/profiles`

Response:

```json
{
  "success": true,
  "message": "Profiller getirildi.",
  "data": {
    "profiles": [
      {
        "id": "12",
        "user_id": "1",
        "first_name": "Ayşe",
        "last_name": "Kılınç",
        "description": "Annem",
        "photo_url": "/api/v1/profiles/12/photo?v=1796292300000",
        "created_at": "2026-12-03T10:00:00.000Z",
        "updated_at": "2026-12-03T10:05:00.000Z"
      }
    ],
    "max_profiles": 5,
    "remaining_slots": 4
  }
}
```

Yalnızca silinmemiş, sahibi olunan veya kabul edilmiş izinle paylaşılan profiller oluşturulma sırasıyla döner. `remaining_slots` yalnızca kendi profillerini sayar; takip edilen profiller kotayı tüketmez. `follower` bu değerleri görse de profil oluşturamaz.

### 14.3. Profil detayı

**GET** `/profiles/{profile_id}`

Response: `data.profile` (14.1 ile aynı yapı). Profil için sahiplik/kabul edilmiş izin yoksa veya silinmişse 404; `profile_id` sayı değilse 400.

### 14.4. Profil güncelleme

**PUT** `/profiles/{profile_id}`

**Tam değiştirme:** `first_name`, `last_name` ve `description` anahtarlarının üçü de gönderilmelidir (`description` `null` olabilir). Eksik anahtar 422 döner; böylece gönderilmeyen alan yanlışlıkla silinmez.

Request:

```json
{
  "first_name": "Ayşe",
  "last_name": "Kılınç",
  "description": null
}
```

Response: `data.profile`. Fotoğraf bu uçla değişmez (14.6).

### 14.5. Profil silme

**DELETE** `/profiles/{profile_id}`

Response:

```json
{
  "success": true,
  "message": "Profil silindi.",
  "data": {
    "id": "12",
    "deleted_at": "2026-12-03T11:00:00.000Z"
  }
}
```

- Kayıt silinmez, gizlenir (yumuşak silme). Silinen profil geri getirilemez; aynı kişi için yeni profil açılabilir.
- Fotoğraf dosyası silinir.
- Silinen profil için tüm `/profiles/{profile_id}...` istekleri 404 döner.

### 14.6. Profil fotoğrafı

**PUT** `/profiles/{profile_id}/photo` — yükleme veya değiştirme

- `Content-Type: multipart/form-data`, tek dosya, alan adı **`photo`**. Başka alan veya ikinci dosya 422.
- Yalnızca **JPEG, PNG, WebP**. Tür, dosya adına veya bildirilen MIME türüne değil **dosya içeriğine** bakılarak belirlenir; uymayan dosya 422. Türün en küçük başlığından kısa dosya (ör. IHDR öbeği eksik 20 baytlık PNG) 422 alır. Tam görüntü çözümlemesi yapılmaz.
- En fazla **2 MB** (`PROFILE_PHOTO_MAX_BYTES`); aşarsa **413** `PAYLOAD_TOO_LARGE`.
- Yeni fotoğraf yüklenince eskisi diskten silinir. Response: `data.profile` (yeni `photo_url` ile).

Flutter örneği:

```text
final req = http.MultipartRequest('PUT', Uri.parse('$base/profiles/$id/photo'))
  ..headers['Authorization'] = 'Bearer $token'
  ..files.add(await http.MultipartFile.fromPath('photo', file.path));
```

**GET** `/profiles/{profile_id}/photo` — fotoğrafın kendisi

- JSON değil, görsel döner (`Content-Type: image/jpeg | image/png | image/webp`).
- `Authorization: Bearer` zorunludur; fotoğraflar herkese açık bir adresten sunulmaz. Flutter'da `Image.network(url, headers: {'Authorization': 'Bearer $token'})`.
- `Cache-Control: private, no-store`, `Vary: Authorization`. Fotoğraf sağlık/profil yetkisinin HTTP önbelleğiyle atlanmaması için saklanmamalıdır. `photo_url` içindeki `?v=` fotoğraf değişimini belirtir; her okuma Bearer yetkisine tabidir.
- Kısmi indirme (`Range`) ve koşullu istekler (`If-Match`, `If-None-Match` vb.) desteklenmez; her zaman dosyanın tamamı 200 ile döner.
- Güvenlik başlıkları: `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`.
- Fotoğraf yoksa 404.
- Yükleme isteğinde profil kimliği ve sahiplik, dosya okunmadan önce kontrol edilir (geçersiz kimlik 400, başkasının profili 404).

**DELETE** `/profiles/{profile_id}/photo` — fotoğrafı kaldırma

Response: `data.profile` (`photo_url: null`). Dosya diskten silinir.

---

### 14.7. Profil bazlı ölçüm okumaları

Tüm uçlar Bearer token ister. Silinmiş/izinsiz profil 404, geçersiz profil kimliği 400 döner. Ölçümü olmayan profil boş liste veya `null` ölçüm döndürür.

**GET** `/profiles/{profile_id}/measurements/latest`

```json
{
  "success": true,
  "message": "Profil verisi getirildi.",
  "data": {
    "measurement": {
      "id": "501",
      "device_id": "1",
      "profile_id": "12",
      "sample_id": "6f1c2a7e-2b9d-4c51-9b7e-0f3a1d2c4b5e",
      "measured_at": "2026-12-02T12:30:15.250Z",
      "received_at": "2026-12-02T12:30:17.020Z",
      "activity_code": "slow_walk",
      "config_version": 3,
      "heart_rate_bpm": 78,
      "heart_rate_valid": true,
      "spo2_percent": 98,
      "spo2_valid": true,
      "gsr_change_pct": 12,
      "gsr_baseline_valid": true,
      "gsr_raw": null,
      "gsr_valid": true,
      "stress_index": null,
      "stress_valid": false,
      "fall_candidate": false,
      "fall_detected": null,
      "impact_g": null,
      "severity_level": 0,
      "movement": null,
      "wear_detected": null
    },
    "last_valid": {
      "heart_rate_bpm": {
        "value": 78,
        "measured_at": "2026-12-02T12:30:15.250Z"
      },
      "spo2_percent": {
        "value": 98,
        "measured_at": "2026-12-02T12:30:15.250Z"
      },
      "gsr_change_pct": {
        "value": 12,
        "measured_at": "2026-12-02T12:30:15.250Z"
      }
    }
  }
}
```

**GET** `/profiles/{profile_id}/measurements`

```json
{
  "success": true,
  "message": "Profil verisi getirildi.",
  "data": {
    "measurements": [
      {
        "id": "501",
        "device_id": "1",
        "profile_id": "12",
        "sample_id": "6f1c2a7e-2b9d-4c51-9b7e-0f3a1d2c4b5e",
        "measured_at": "2026-12-02T12:30:15.250Z",
        "received_at": "2026-12-02T12:30:17.020Z",
        "activity_code": "slow_walk",
        "config_version": 3,
        "heart_rate_bpm": 78,
        "heart_rate_valid": true,
        "spo2_percent": 98,
        "spo2_valid": true,
        "gsr_change_pct": 12,
        "gsr_baseline_valid": true,
        "gsr_raw": null,
        "gsr_valid": true,
        "stress_index": null,
        "stress_valid": false,
        "fall_candidate": false,
        "fall_detected": null,
        "impact_g": null,
        "severity_level": 0,
        "movement": null,
        "wear_detected": null
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 50,
      "total": 1,
      "total_pages": 1
    }
  }
}
```

**GET** `/profiles/{profile_id}/summary`

```json
{
  "success": true,
  "message": "Profil verisi getirildi.",
  "data": {
    "user_id": "1",
    "latest_measurement": {
      "profile_id": "12",
      "heart_rate_bpm": 78,
      "heart_rate_valid": true,
      "spo2_percent": 98,
      "spo2_valid": true,
      "gsr_change_pct": 12,
      "gsr_baseline_valid": true,
      "fall_candidate": false,
      "fall_detected": null,
      "impact_g": null,
      "severity_level": 0,
      "activity_code": "slow_walk",
      "measured_at": "2026-12-02T12:30:15.250Z",
      "received_at": "2026-12-02T12:30:17.020Z"
    },
    "last_valid": {
      "heart_rate_bpm": {
        "value": 78,
        "measured_at": "2026-12-02T12:30:15.250Z"
      },
      "spo2_percent": {
        "value": 98,
        "measured_at": "2026-12-02T12:30:15.250Z"
      },
      "gsr_change_pct": {
        "value": 12,
        "measured_at": "2026-12-02T12:30:15.250Z"
      }
    },
    "device": {
      "id": "1",
      "name": "Ülgen Akıllı Bileklik",
      "battery_level": null,
      "active_activity_code": "slow_walk",
      "last_seen_at": "2026-12-02T12:30:15.250Z",
      "is_connected": true,
      "connection": {
        "ble_status": "connected",
        "ble_state_changed_at": "2026-12-02T12:10:00.000Z",
        "last_ble_connected_at": "2026-12-02T12:10:00.000Z",
        "last_ble_disconnected_at": "2026-12-02T12:08:30.000Z",
        "last_disconnect_reason": "link_lost",
        "last_disconnect_unexpected": true,
        "transfer_status": "active",
        "last_data_received_at": "2026-12-02T12:30:16.100Z",
        "last_status_at": "2026-12-02T12:30:00.000Z"
      },
      "created_at": "2026-12-02T12:00:00.000Z",
      "updated_at": "2026-12-02T12:30:15.250Z"
    },
    "active_event_count": 0
  }
}
```

Geçmiş sorgusunda `start_date`, `end_date`, `device_id`, `page`, `limit` filtreleri §4.3 ile aynıdır. Tarih aralığı ters veya geçersizse 400. Profil filtresi daima kayıt anındaki profile uygulanır; cihazın güncel profili geçmişi değiştirmez. `last_valid`, cihaz bilgisi ve `active_event_count` de aynı profil kapsamındadır.

---

## 15. Bileklik–profil eşleştirme

Bileklik (cihaz) hesaba aittir; profile **atanır**. Ölçüm ve olaylar, bilekliğin o an atandığı profile kaydedilir.

**Kurallar** (veritabanında da benzersizlik ve yabancı anahtar kısıtlarıyla korunur)
- Bir hesabın birden fazla bilekliği olabilir.
- Bir bileklik aynı anda **en fazla bir** profile atanır.
- Bir profilin aynı anda **en fazla bir** bilekliği olur.
- Bileklik yalnızca aynı hesabın, silinmemiş bir profiline atanabilir. Başka hesaba kayıtlı bileklik atanamaz (404 veya 409).
- Ölçüm kaydedilirken bilekliğin o anki `profile_id`'si ölçüme yazılır ve **sonradan değişmez**. Bileklik başka profile aktarılsa da eski ölçümler eski profilde kalır. Atanmamış bileklikten gelen ölçümün `profile_id`'si `null`'dır.
- Bileklik pasifleştirilince (3.6) veya profil silinince (14.5) atama otomatik kapanır.
- Her atama değişikliği geçmişe yazılır (`device_assignments`: hangi bileklik, hangi profil, hangi aralık, neden kapandı).

### 15.1. Bilekliği profile atama

**POST** `/profiles/{profile_id}/devices`

İki biçim kabul edilir:

```json
{
  "device_id": "5"
}
```

```json
{
  "device_code": "GB-24A160B3C4D5",
  "name": "Ülgen Akıllı Bileklik",
  "firmware_version": "1.0.0"
}
```

İkinci biçimde bileklik henüz kayıtlı değilse kaydedilir (3.4 ile aynı kurallar), sonra atanır. BLE taramasından sonra tek istekte "kaydet ve eşleştir" için kullanılır.

Response – HTTP 201 (yeni atama) veya 200 (zaten bu profile atanmış):

```json
{
  "success": true,
  "message": "Bileklik profile atandı.",
  "data": {
    "device": {
      "id": "5",
      "user_id": "1",
      "device_code": "GB-24A160B3C4D5",
      "name": "Ülgen Akıllı Bileklik",
      "profile_id": "12",
      "paired_at": "2026-12-03T10:10:00.000Z",
      "battery_level": null,
      "firmware_version": "1.0.0",
      "active_activity_code": null,
      "applied_config_version": null,
      "last_seen_at": null,
      "is_connected": false,
      "connection": {
        "ble_status": "unknown",
        "ble_state_changed_at": null,
        "last_ble_connected_at": null,
        "last_ble_disconnected_at": null,
        "last_disconnect_reason": null,
        "last_disconnect_unexpected": null,
        "transfer_status": "none",
        "last_data_received_at": null,
        "last_status_at": null
      },
      "is_active": true,
      "created_at": "2026-12-03T10:00:00.000Z",
      "updated_at": "2026-12-03T10:10:00.000Z"
    }
  }
}
```

| Durum | HTTP |
|---|---|
| Profil veya bileklik bu hesaba ait değil, silinmiş veya pasif | 404 |
| `device_code` başka hesaba kayıtlı | 409 |
| Bileklik başka bir profile atanmış (aktarım için 15.3) | 409 |
| Profilin zaten bir bilekliği var | 409 |

### 15.2. Bilekliği profilden ayırma

**DELETE** `/profiles/{profile_id}/devices/{device_id}`

Bileklik kayıtlı ve aktif kalır, yalnızca profilden ayrılır. Response: `data.device` (`profile_id: null`). Bileklik bu profile atanmış değilse 404.

### 15.3. Aynı hesapta başka profile aktarma

**PUT** `/devices/{device_id}/transfer`

```json
{
  "action": "move",
  "target_profile_id": "13"
}
```

`action` verilmezse `move` kabul edilir. Response: `data.status` (`moved` veya zaten oradaysa `unchanged`) ve `data.device`.

- Hedef profil aynı hesaba ait, silinmemiş ve bilekliksiz olmalıdır (aksi hâlde 404 / 409).
- Bileklik atanmamışsa bu işlem doğrudan atama yapar.
- Aktarımdan önceki ölçümler eski profilde kalır; sonrakiler yeni profile yazılır.

### 15.4. Başka hesaba sahiplik devri

Bileklik başka bir hesaba (ör. bileklik satıldı veya bir yakına verildi) iki adımda devredilir. Doğrulama üç şarta dayanır: gönderenin şifresi, tek kullanımlık kod ve alıcının e-posta adresi.

**1. Gönderen başlatır** — **PUT** `/devices/{device_id}/transfer`

```json
{
  "action": "initiate",
  "to_email": "alici@example.com",
  "password": "StrongPassword123"
}
```

Response – HTTP 201:

```json
{
  "success": true,
  "message": "Devir başlatıldı. Kodu ve bileklik kimliğini alıcıya iletin.",
  "data": {
    "created": true,
    "transfer": {
      "id": "7",
      "device_id": "5",
      "to_email": "alici@example.com",
      "status": "pending",
      "expires_at": "2026-12-04T10:00:00.000Z",
      "created_at": "2026-12-03T10:00:00.000Z"
    },
    "transfer_code": "K7MPQ-X3RTA"
  }
}
```

- Şifre yanlışsa 403. Kendi e-postanıza devir 422.
- `transfer_code` **yalnızca bu yanıtta** görünür (sunucuda hash olarak saklanır), 24 saat geçerlidir (`DEVICE_TRANSFER_TTL_HOURS`). Gönderen kodu ve `device_id`'yi alıcıya kendisi iletir.
- `to_email` adresinin kayıtlı bir hesap olup olmadığı söylenmez.
- Aynı bileklik için yeni bir devir başlatmak öncekini iptal eder. Bileklik pasifleştirilirse veya gönderen şifresini sıfırlarsa bekleyen devir de iptal olur.

**2. Alıcı kabul eder** — **PUT** `/devices/{device_id}/transfer` (alıcının oturumuyla)

```json
{
  "action": "accept",
  "transfer_code": "K7MPQ-X3RTA",
  "target_profile_id": "21"
}
```

- Yalnızca `to_email` adresine sahip, `monitored` rolündeki hesap kabul edebilir. Kod büyük/küçük harf ve tire duyarsızdır.
- `target_profile_id` opsiyoneldir; verilirse bileklik alıcının bu profiline atanır.
- Bu bileklik için hesabınıza ait bekleyen devir yoksa (veya başka bir e-postaya aitse): 404. Başka hesapların denemeleri devrin varlığını ifşa etmez ve deneme hakkını tüketmez.
- Yanlış kod veya süresi dolmuş kod: 400. Hedef alıcının **5 hatalı denemesinde** devir kalıcı olarak düşer; gönderenin yeniden başlatması gerekir.
- Response: `data.status = "ownership_transferred"` ve `data.device` (yeni sahibin cihaz kaydı).

**Devirde veriye ne olur:**
- Her sahiplik dönemi ayrı bir cihaz kaydıdır. Gönderenin kaydı kapatılır (artık listelerde görünmez, ona veri gönderilemez); alıcı için **aynı `device_code` ile yeni bir kayıt ve yeni bir `device_id`** oluşturulur.
- Devirden önceki ölçüm ve olaylar gönderende (eski kayıt ve eski profilde) kalır. Alıcı bunları hiçbir uçtan göremez; gönderen kendi geçmişini görmeye devam eder.
- Alıcı uygulaması devirden sonra yeni `device_id`'yi kullanmalıdır.

**Gönderen iptal eder** — **PUT** `/devices/{device_id}/transfer` ile `{"action": "cancel"}`. Süresi geçmemiş bekleyen devir yoksa 404.

---

## 16. Profil eşikleri ve cihaz senkronizasyonu

### 16.1. Birleşik profil eşikleri

**GET** `/profiles/{profile_id}/thresholds`

Profil sahibi veya kabul edilmiş profil izni olan kullanıcı okuyabilir. Yetkisiz/silinmiş profil 404. Veri uydurulmaz: geçmişte bilinmeyen eşikler `null` kalır. `sync` hiç deneme yoksa veya geçersizleştiyse `null` olur.

```json
{
  "success": true,
  "message": "Profil eşikleri getirildi.",
  "data": {
    "user_id": "1",
    "hr_critical_low_bpm": 50,
    "hr_warning_low_bpm": 60,
    "hr_warning_high_bpm": 100,
    "hr_critical_high_bpm": 120,
    "spo2_critical_low_percent": 91,
    "spo2_warning_low_percent": 95,
    "gsr_warning_delta_pct": 10,
    "gsr_high_delta_pct": 20,
    "is_enabled": false,
    "config_version": 1,
    "created_at": "2026-12-03T12:00:00.000Z",
    "updated_at": "2026-12-03T12:00:00.000Z",
    "profile_id": "12",
    "activity_id": 0,
    "activity_code": "rest",
    "fall_thresholds": {
      "activity_code": "rest",
      "freefall_threshold_mps2": 5.5,
      "impact_threshold_mps2": 18,
      "still_std_threshold_mps2": 1.4,
      "still_duration_ms": 5000,
      "created_at": "2026-12-03T12:00:00.000Z",
      "updated_at": "2026-12-03T12:00:00.000Z"
    },
    "sync": null,
    "config_up_to_date": false
  }
}
```

**PUT** `/profiles/{profile_id}/thresholds`

Yalnızca profil sahibi (`monitored`) yazabilir. Tam değiştirme: aşağıdaki alanların tamamı zorunludur. `activity_id` 0–8 veya 255 tamsayıdır (§2.3; 255 = `general` yuvası). Yalnız bu aktivitenin düşme satırı güncellenir, diğer dokuz satır korunur. Seçilen aktivite GET yanıtında `activity_id`/`activity_code`/`fall_thresholds` olarak döner; yalnızca hangi satırın gösterildiğini belirler, cihazın kullandığı aktiviteyi seçmez (firmware v4 aktiviteyi kendisi algılar). Tüm satırlar için `GET /me/fall-thresholds?profile_id=…` (6.3). `is_enabled` JSON boolean olmalıdır. Birimler ve sayısal aralıklar §6.2/§6.4 ile aynıdır. Fizyolojik değerler 2, ivme eşikleri 4 ondalığa yuvarlandıktan sonra sıralama kuralları tekrar denetlenir; eşitlenen alt/üst sınırlar 422 döner.

```json
{
  "hr_critical_low_bpm": 50,
  "hr_warning_low_bpm": 60,
  "hr_warning_high_bpm": 100,
  "hr_critical_high_bpm": 120,
  "spo2_critical_low_percent": 91,
  "spo2_warning_low_percent": 95,
  "gsr_warning_delta_pct": 10,
  "gsr_high_delta_pct": 20,
  "is_enabled": true,
  "activity_id": 0,
  "fall_thresholds": {
    "freefall_threshold_mps2": 5.5,
    "impact_threshold_mps2": 18,
    "still_std_threshold_mps2": 1.4,
    "still_duration_ms": 5000
  }
}
```

Yanıt GET ile aynı yapıdır; `config_version` bir artar, eski senkronizasyon kaydı silinir ve `config_up_to_date: false` olur. Profil başına ayar ve sürüm bağımsızdır. `is_enabled` sunucunun yaşamsal değer olay değerlendirmesini yönetir; BLE komutları firmware sözleşmesindeki eşikleri taşır.

### 16.2. BLE ayar paketini alma

**GET** `/profiles/{profile_id}/device-config`

Yalnızca sahibi alabilir; takipçi için 403. Profilin güncel sürümündeki fizyolojik eşikleri ve cihazın 7 düşme yuvasını firmware v4 ayar paketi olarak döndürür (§2.4). Eski NULL veya firmware aralığı dışındaki eşik varsa 409 döner, `error.details` alanı gösterir (ör. `fall_thresholds.stairs.impact_threshold_mps2`); önce profil PUT veya 6.4 ile düzeltilmelidir. Cihazda yuvası olmayan 3 aktivite (`soft_surface_drop`, `sudden_direction_change`, `safe_fall_test`) denetlenmez. Salt GET herhangi bir onay oluşturmaz. v1.16: yanıttan `activity_code` ve `activity_id` kaldırıldı.

```json
{
  "success": true,
  "message": "Profil cihaz ayarları getirildi.",
  "data": {
    "profile_id": "12",
    "config_version": 1,
    "ble_commands": [
      "BEGIN,1",
      "HR,50,60,100,120",
      "O2,91,95",
      "GS,10,20",
      "F1,0,5.5,18.0",
      "F1,1,5.5,20.0",
      "F1,2,5.5,24.0",
      "F1,3,5.5,20.0",
      "F1,4,5.5,20.0",
      "F1,5,5.5,24.0",
      "F1,255,5.5,20.0",
      "F2,0,1.4,5000",
      "F2,1,1.4,5000",
      "F2,2,1.4,5000",
      "F2,3,1.4,5000",
      "F2,4,1.4,5000",
      "F2,5,1.4,5000",
      "F2,255,1.4,5000",
      "COMMIT"
    ]
  }
}
```

### 16.3. CFG durumunu bildirme

**POST** `/profiles/{profile_id}/thresholds/sync`

Yalnızca sahibi; cihaz aynı kullanıcıya ait, aktif ve şu an bu profile atanmış olmalıdır. Başkasının/pasif/emekli cihazı 404; profile atanmamış cihaz 409. `config_version` profilin güncel sürümüyle eşleşmelidir. Durum, firmware BLE yanıtını alan telefon tarafından bildirilir.

1. Telefon ayar paketini alır ve BLE yazımını başlatır. Firmware `CFG_READY` yanıtını alınca aşağıdaki isteği gönderir.
2. Sunucu profil/cihaz/atama/sürüme bağlı, 5 dakika geçerli yeni `sync_id` üretir. Yeni READY önceki denemeyi geçersizleştirir.
3. Firmware `CFG_OK` veya `CFG_ERR` verince telefon aynı sürüm ve dönen `sync_id` ile sonucu bildirir.

CFG_READY isteği (`sync_id` gönderilmez):

```json
{
  "device_id": "5",
  "config_version": 1,
  "status": "CFG_READY"
}
```

CFG_OK veya CFG_ERR isteği:

```json
{
  "device_id": "5",
  "config_version": 1,
  "status": "CFG_OK",
  "sync_id": "0123456789abcdef0123456789abcdef"
}
```

Yanıt:

```json
{
  "success": true,
  "message": "Ayar senkronizasyonu güncellendi.",
  "data": {
    "sync": {
      "device_id": "5",
      "profile_id": "12",
      "sync_id": "0123456789abcdef0123456789abcdef",
      "config_version": 1,
      "status": "CFG_OK",
      "expires_at": "2026-12-03T12:05:00.000Z",
      "confirmed_at": "2026-12-03T12:00:03.000Z",
      "updated_at": "2026-12-03T12:00:03.000Z"
    },
    "config_up_to_date": true
  }
}
```

- READY başarı değildir; ERR başarı değildir. Yalnızca geçerli READY → OK geçişi cihazın `applied_config_version` alanını onaylı sürümle günceller. v1.16: `active_activity_code` cihazın algıladığı aktivitedir; CFG_OK onu değiştirmez ve yanıttaki `sync` nesnesinde `activity_id` yoktur.
- Aynı bitmiş denemenin aynı sonucu idempotenttir; ERR → OK veya OK → ERR için yeni READY gerekir. Süresi dolmuş bekleyen deneme, eski token/sürüm/atama 409 döner. Hatalı durum/eksik token/sınır dışı sürüm 422.
- Eşik PUT, profil taşıma, ayırma, devir, pasifleştirme ve profil silme eski denemeyi geçersizleştirir. Taşıma/ayırma uygulanmış sürümü de temizler. Aynı profile geri dönmek eski token'ı diriltmez.
- Onay aktiviteye bağlı değildir: heartbeat/status ile bildirilen `active_activity_code` değişimi onayı silmez (v1.16). Gönderilmeyen heartbeat alanı bir değişiklik/onay anlamına gelmez.
- `GET /profiles/{profile_id}/thresholds` içindeki `sync` son geçerli denemeyi, `config_up_to_date` güncel cihaz/atama/ayar uyumunu gösterir. Profilin aktif cihazı yoksa `false`.

---

## 17. Uygulama sürümü ve destek

### 17.1. Uygulama sürümünü sorgulama

**GET** `/app/version?platform=android&version=1.2.3+45`

Kimlik doğrulama gerektirmez. Uygulama açılışta (girişten önce) çağırır.
- `platform` (zorunlu): `android` veya `ios`; büyük/küçük harf duyarsızdır (`ANDROID` kabul edilir). Aynı kural `X-App-Platform` başlığı için de geçerlidir.
- `version` (opsiyonel): Uygulamanın sürümü. Biçim `MAJOR.MINOR.PATCH` (her parça 0–9999) ve isteğe bağlı `+build` (1–9 rakam). Build numarası karşılaştırmada kullanılmaz.
- Karşılaştırma sayısaldır (`1.10.0 > 1.4.0`). `+build` karşılaştırmada kullanılmaz.

Response:

```json
{
  "success": true,
  "message": "Uygulama sürüm bilgisi getirildi.",
  "data": {
    "platform": "android",
    "current_version": "1.1.9+7",
    "minimum_version": "1.2.0",
    "latest_version": "1.4.0",
    "update_required": true,
    "update_available": true,
    "store_url": "https://play.google.com/store/apps/details?id=com.ulgen",
    "message": "Yeni sürüm hazır",
    "updated_at": "2026-12-03T15:00:00.000Z"
  }
}
```

- `update_required`: `version` minimum sürümün altındaysa `true`. Uygulama zorunlu güncelleme ekranı göstermelidir.
- `update_available`: `version` en güncel sürümün altındaysa `true`. İsteğe bağlı güncelleme önerisi gösterilir.
- `version` gönderilmezse `current_version`, `update_required` ve `update_available` `null` döner.
- Geçersiz `platform` veya `version` 400 döner.

Sürümler `app_versions` tablosunda platform başına tutulur (yönetim ucu yok; SQL ile güncellenir). Sunucu tabloyu 60 sn önbelleğe alır (`APP_VERSION_CACHE_MS`). Yanıt `Cache-Control: public, max-age=60` taşır.

```sql
UPDATE app_versions SET minimum_version = '1.2.0', latest_version = '1.4.0',
  store_url = 'https://play.google.com/store/apps/details?id=com.ulgen', message = 'Yeni sürüm hazır'
WHERE platform = 'android';
```

### 17.2. Uygulama sürümü kontrolü

Flutter her API isteğine iki başlık ekler:

```text
X-App-Platform: android
X-App-Version: 1.2.3+45
```

- **Sürüm minimum desteklenenin altındaysa:** istek işlenmez, `426 APP_UPDATE_REQUIRED` döner. Uygulama bu yanıtta zorunlu güncelleme ekranına geçmelidir.
- **Başlıklar gönderilmezse:** kontrol yapılmaz. Bu, eski istemciler ve araçlar için geriye uyumluluk sağlar.
- **Başlıklardan yalnız biri veya geçersiz değer gelirse:** 400 döner.
- **Muaf uçlar:** `GET /health`, `GET /app/version`, `POST` ve `GET /support/tickets`, `DELETE /users/me`. Eski sürümdeki kullanıcı destek talebi açabilir ve hesabını silebilir.

```json
{
  "success": false,
  "message": "Uygulama sürümünüz artık desteklenmiyor; lütfen güncelleyin.",
  "error": {
    "code": "APP_UPDATE_REQUIRED",
    "details": {
      "platform": "android",
      "current_version": "1.1.9+40",
      "minimum_version": "1.2.0",
      "latest_version": "1.4.0",
      "store_url": "https://play.google.com/store/apps/details?id=com.ulgen"
    }
  }
}
```

### 17.3. Destek talepleri

**POST** `/support/tickets`

Oturum açmış her rol talep oluşturabilir. Giriş yapamayan kullanıcı için şifre sıfırlama akışı (§3.11) kullanılır.

Request:

```json
{
  "category": "bug",
  "subject": "Bileklik bağlantısı kopuyor",
  "message": "Yürüyüş sırasında bağlantı sık sık kopuyor.",
  "error_code": "BLE_GATT_133",
  "app_version": "1.2.3+45",
  "platform": "android",
  "os_version": "Android 14",
  "device_model": "Pixel 7"
}
```

| Alan | Kural |
|---|---|
| `category` | Zorunlu: `bug`, `account`, `device`, `measurement`, `notification`, `feature_request`, `other` |
| `subject` | Zorunlu, 1–150 karakter |
| `message` | Zorunlu, 1–5000 karakter |
| `error_code` | Opsiyonel teknik hata kodu: 1–64 karakter, harf/rakam ile başlar, `A-Z a-z 0-9 _ . : -` içerir. Örnekler: API `error.code` değeri (`VALIDATION_ERROR`), BLE/platform kodu (`BLE_GATT_133`), uygulama hata kimliği |
| `app_version` | Opsiyonel, §17.1 biçimi. Gönderilmezse geçerli `X-App-Version` başlığı kullanılır |
| `platform` | Opsiyonel `android`/`ios`. Gönderilmezse geçerli `X-App-Platform` başlığı kullanılır |
| `os_version` | Opsiyonel, 1–50 karakter |
| `device_model` | Opsiyonel, 1–100 karakter |

Response – HTTP 201:

```json
{
  "success": true,
  "message": "Destek talebi oluşturuldu.",
  "data": {
    "ticket": {
      "id": "7",
      "category": "bug",
      "subject": "Bileklik bağlantısı kopuyor",
      "message": "Yürüyüş sırasında bağlantı sık sık kopuyor.",
      "error_code": "BLE_GATT_133",
      "app_version": "1.2.3+45",
      "platform": "android",
      "os_version": "Android 14",
      "device_model": "Pixel 7",
      "status": "open",
      "created_at": "2026-12-03T15:45:00.000Z",
      "updated_at": "2026-12-03T15:45:00.000Z"
    }
  }
}
```

- Hesap başına 24 saatte en fazla 20 talep açılabilir; aşılırsa 429 döner.
- Geçersiz alan 422 döner.
- Talep `status` değerleri: `open`, `in_progress`, `resolved`, `closed`. Durumu destek ekibi değiştirir; bu sürümde yönetim ucu yoktur.
- Hesap silinince talep metni silinir, teknik alanlar kalır (§3.15).

**GET** `/support/tickets`

Kendi talepleri, yeniden eskiye. Sorgu parametreleri: `page`, `limit`, `status`.

Response:

```json
{
  "success": true,
  "message": "Destek talepleri getirildi.",
  "data": {
    "tickets": [
      {
        "id": "7",
        "category": "bug",
        "subject": "Bileklik bağlantısı kopuyor",
        "message": "Yürüyüş sırasında bağlantı sık sık kopuyor.",
        "error_code": "BLE_GATT_133",
        "app_version": "1.2.3+45",
        "platform": "android",
        "os_version": "Android 14",
        "device_model": "Pixel 7",
        "status": "open",
        "created_at": "2026-12-03T15:45:00.000Z",
        "updated_at": "2026-12-03T15:45:00.000Z"
      }
    ],
    "pagination": {
      "page": 1,
      "limit": 20,
      "total": 1,
      "total_pages": 1
    }
  }
}
```

**GET** `/support/tickets/{ticket_id}`

Başkasının talebi 404 döner.

Response:

```json
{
  "success": true,
  "message": "Destek talebi getirildi.",
  "data": {
    "ticket": {
      "id": "7",
      "category": "bug",
      "subject": "Bileklik bağlantısı kopuyor",
      "message": "Yürüyüş sırasında bağlantı sık sık kopuyor.",
      "error_code": "BLE_GATT_133",
      "app_version": "1.2.3+45",
      "platform": "android",
      "os_version": "Android 14",
      "device_model": "Pixel 7",
      "status": "open",
      "created_at": "2026-12-03T15:45:00.000Z",
      "updated_at": "2026-12-03T15:45:00.000Z"
    }
  }
}
```

---

## Ek A. Veritabanı sürümü

Backend v1.16 bu sözleşmeyi uygular. Gereken veritabanı: **v2 şeması (`schema.sql`) + `003` … `015`**.
- Kurulum ve güncelleme: `bash database/setup_local.sh`. Betik durumu algılar, yedek alır ve eksik migration'ları uygular.
- Migration listesi, tablo değişiklikleri ve veri kuralları: [database/README.md](database/README.md).
- Bu sözleşmede yer alan her alan bir migration ile veritabanında bulunur. Migration uygulanmadan hiçbir alan API yanıtına eklenmez.
