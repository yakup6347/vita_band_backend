# ÜLGEN Backend – Devir ve Yerel Kurulum Rehberi

Bu belge, backend geliştirmesini devralacak geliştirici içindir. Gizli bilgi içermez.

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

## 4. Firebase/FCM

Bildirim worker'ı başlangıçta kapalı kalmalıdır:

```env
ENABLE_PUSH_WORKER=false
```

Firebase servis hesabı anahtarı depo dışında güvenli bir konumdan okunmalıdır. Gerçek anahtar, token veya JWT paylaşılmamalıdır.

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

Mevcut backend eşleşmesi:

- SOS ve kritik olaylar: `ulgen_alerts_*`
- Uyarı olayları: `ulgen_warnings_*`

SOS için ayrı `ulgen_sos_*` kanallarına geçiş henüz uygulanmamıştır. Böyle bir değişiklik yapılırsa backend payload'ı ve Flutter Android kanal tanımları birlikte güncellenmelidir.

## 7. Güvenli çalışma kuralları

- Gerçek `ulgen` veritabanı yerine yerel `ulgen_dev_test` kullan.
- Worker'ı onay olmadan etkinleştirme.
- Migration dosyalarını tekrar tekrar çalıştırma; `schema_migrations` durumunu kontrol et.
- Gerçek kullanıcı, token, parola veya Firebase anahtarını repoya ekleme.
