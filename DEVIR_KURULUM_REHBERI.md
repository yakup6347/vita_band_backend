# ÜLGEN Backend – Devir ve Yerel Kurulum Rehberi

Bu belge, backend geliştirmesini devralacak geliştirici içindir. Gizli bilgi içermez.

## 0. Kaldığımız yer (2026-12-19)

- Kod v1.16.0, migration 003–015 `ulgen` ve `ulgen_test`'e uygulanmış. Testler 29/29, sözleşme kontrolü 26/0.
- SOS bildirimleri artık ayrı Android kanalını kullanır (`ulgen_sos_*`). Gerçek Android telefonda FCM ile SOS test bildirimi başarıyla alındı.
- Hiçbir sunucu, tünel veya izole MySQL açık bırakılmadı; işe başlarken aşağıdaki adımlarla açın.
- Ayrıntılı durum, açık işler ve test ortamı: `GELISTIRME_DURUMU.md` (başlık, §2, §5 "Güncel test ortamı", §6 "14 ek").
- Sıradaki işler: `GELISTIRME_DURUMU.md` §3 kontrol listesinin kalanı (düşme/kritik/uyarı bildirimleri, uygulama kapalı/arka plan durumları, bildirime tıklama), §2 madde 12'deki bildirim uçları eksikleri.

## 1. Repoyu al

```bash
git clone https://github.com/yakup6347/vita_band_backend.git
cd vita_band_backend
npm install
```

## 2. Yerel ortam dosyasını oluştur

```bash
cp .env.example .env
```

`.env` dosyasını her geliştirici kendi bilgisayarına göre doldurmalıdır:

```env
DB_HOST=127.0.0.1
DB_PORT=3306
DB_NAME=ulgen_dev
DB_USER=ulgen_app
DB_PASSWORD=<yerel-mysql-parolası>
ENABLE_PUSH_WORKER=false
```

`.env`, Firebase servis hesabı anahtarı ve FCM tokenları GitHub'a gönderilmez.

## 3. Veritabanını kur

MySQL çalışırken:

```bash
bash database/setup_local.sh
```

Bu betik `ulgen_dev` ve `ulgen_dev_test` veritabanlarını kurar; şema ile migration'ları (003–015) sırayla uygular ve yedek alır.

Test backend'i için:

```bash
DB_NAME=ulgen_dev_test PORT=3001 npm start
```

Sağlık kontrolü:

```bash
curl http://localhost:3001/api/v1/health
```

Uzak cihazdan (mobil uygulama) erişim için geçici tünel (`cloudflared` kurulu olmalı):

```bash
cloudflared tunnel --url http://localhost:3001
```

Çıktıdaki `https://….trycloudflare.com` adresi her açılışta değişir; mobil base URL `<adres>/api/v1` olur. Tünel açıkken API internete açıktır: yalnızca test sunucusu için açın, iş bitince `Ctrl+C` ile kapatın.

**Dikkat:** `npm test` hedef veritabanını boşaltır. Test sunucusunun veritabanında mobil QA verisi varsa `npm test`'i orada çalıştırmayın; izole MySQL kullanın (`GELISTIRME_DURUMU.md` §5).

## 4. Firebase/FCM

Bildirim worker'ı başlangıçta kapalı kalmalıdır:

```env
ENABLE_PUSH_WORKER=false
```

Firebase servis hesabı anahtarı depo dışında güvenli bir konumdan okunmalıdır. Gerçek anahtar, token veya JWT paylaşılmamalıdır.

`.env` içinde yalnızca dosya yolu tutulur (dosya izni `600` olmalı):

```env
GOOGLE_APPLICATION_CREDENTIALS=/depo/dışında/bir/yol/vita-band-firebase-adminsdk-….json
```

Sunucu açılışta "📨 FCM bildirimi etkin." yazar. Worker kapalıyken hiçbir bildirim gönderilmez.

Gerçek cihaz testi (yalnızca test veritabanında):
1. Test veritabanında `queued`/`sending` bildirim kalmadığını doğrulayın. Ayrıca süresi geçmiş `pending` kritik olay olmamalı; sunucu açılınca bunlar yükseltilip kuyruğa girer.
2. Worker'ı yalnızca test sunucusu sürecine verin; `.env`'yi değiştirmeyin:
   ```bash
   DB_NAME=ulgen_test PORT=3001 ENABLE_PUSH_WORKER=true npm start
   ```
3. Test hesabıyla `POST /me/devices/{device_id}/events` gönderin. Gövde: `event_type: "manual_sos"` veya `"fall"`, `activity_code: "safe_fall_test"`. Bu olay `is_test=true` olur ve bildirim yalnızca olay sahibine gider.
4. Bitince sunucuyu worker kapalı yeniden başlatın ve kuyruğun boş olduğunu doğrulayın.

## 5. Önemli dosyalar

- `src/` – API ve servis kodları
- `database/schema.sql` – temel veritabanı şeması
- `database/migrations/003_*.sql` … `015_*.sql` – sürümlü geçişler
- `database/setup_local.sh` – yerel kurulum/güncelleme
- `database/sample_data.sql` – yalnızca izole test veritabanı için örnek veri
- `endpoint.md` – API sözleşmesi
- `FCM_MOBIL_ENTEGRASYON_REHBERI.md` – Flutter/FCM entegrasyon rehberi
- `Firmware/main.cpp` – firmware v4 kaynak kodu

GitHub'dan `git pull` yapıldığında bu dosyaların tamamı ve aşağıdaki testler gelir:

- `tests/api.test.js` – API entegrasyon testleri
- `tests/fcm.transport.test.js` – FCM taşıma katmanı testleri
- `tests/contract.check.mjs` – API sözleşme kontrolü
- `tests/*-migration.check.mjs` – migration kontrolleri
- `tests/qa/` – QA test koşum araçları

Çalıştırılabilecek temel testler:

```bash
npm test
npm run test:fcm
```

Not: Testler çalışmadan önce `.env` ve yerel test veritabanı hazırlanmalıdır. Bizim bilgisayarımızdaki `ulgen_test` kayıtları GitHub'a dahil değildir; testler arkadaşının kendi yerel veritabanında çalışır.

## 6. Bildirim kanalları

Backend eşleşmesi (`src/services/push.payload.js`, endpoint.md §11):

- SOS (`manual_sos`): `ulgen_sos_*`
- Diğer kritik olaylar: `ulgen_alerts_*`
- Uyarı olayları: `ulgen_warnings_*`

Kanal eşleşmesi değişirse backend payload'ı ve Flutter Android kanal tanımları birlikte güncellenmelidir.

## 7. Güvenli çalışma kuralları

- Gerçek `ulgen` veritabanı yerine yerel `ulgen_dev_test` kullan.
- Worker'ı onay olmadan etkinleştirme.
- Migration dosyalarını tekrar tekrar çalıştırma; `schema_migrations` durumunu kontrol et.
- Gerçek kullanıcı, token, parola veya Firebase anahtarını repoya ekleme.
