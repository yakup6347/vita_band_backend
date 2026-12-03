# ÜLGEN veritabanı v2 — backend teslim paketi

Backend: Node.js / JavaScript. Mobil: Flutter. Kalıcı kayıt: MySQL.
ESP32 → BLE → Flutter → Node.js API → MySQL. Firebase canlı veri yazımı bu SQL paketinin kapsamında değildir.

## Hangi dosya kullanılacak?

- Boş bir veritabanını kurmak: `schema.sql`. İçinde kayıt, CREATE DATABASE, USE veya DROP TABLE yoktur. Önce boş hedef veritabanını seçin. V1 üzerinde çalıştırmayın.
- Mevcut, henüz güncellenmemiş v1 veritabanı: `preflight.sql`, ardından `migrations/002_activity_thresholds_and_telemetry.sql`. Schema dosyasını ayrıca yüklemeyin.
- `sample_data.sql`: yalnızca izole, boş kurulumun örnek verileri. Asıl veritabanına veya mevcut test kayıtlarının üstüne yüklemeyin. Sahte hesaplar/cihaz/token pasiftir; bildirim worker'ları kapalı tutulmalıdır.
- `queries.sql`: örnek verilere göre salt okunur sorgular.
- `audit.sql`: seçilen v2 veritabanını okur; örnek kayıt sayıları yalnızca temel örnek veri için geçerlidir.
- `examples/telemetry_v2_transaction.sql`: yeni alanların örneği; sonunda ROLLBACK yapar. Sayılar deneysel test değerleridir.
- `activity_codes.json`: BLE ACT ile SQL hareket kodu eşlemesi.
- `BACKEND_NOTLARI.md`: birimler, alan anlamları ve backend sorumlulukları.
- `TEST_SONUCLARI.md`: doğrulamanın kapsamı ve sınırları.

## Mevcut v1'i güncelleme

1. Yazma işlemlerini durdurun ve güncel yedek alın. Önce ayrı test kopyasında deneyin.
2. MySQL'e şema değiştirme yetkili hesapla bağlanın; doğru v1 veritabanını USE ile seçin.
3. `preflight.sql` çalıştırın. V2 sütunu/tablosu sayıları ve uyumsuzluk sayıları 0 olmalı. İki eski CHECK adı listelenmeli. Etkin eski eşikler varsa bunları otomatik kapatmayın veya yeni sınırları tahmin etmeyin; ekipçe dönüşüm kararı verin.
4. Birleşik migration dosyasını bir kez çalıştırın. mysql istemcisini batch modunda hata durumunda duran şekilde kullanın; `--force` kullanmayın. SOURCE ile çalıştırılırken de hata görülürse sonraki adımları durdurun ve kısmi sonucu inceleyin.
5. `audit.sql` ile kontrol edin. Bu dosya kayıt sayıları dahil sonuçları gösterir; kendiliğinden başarılı/başarısız kararı üretmez.

DDL otomatik commit yapar. Dosyanın tamamı tek transaction değildir; ROLLBACK bütün migration'ı geri almaz. Hata sonrası dosyanın tamamını yeniden çalıştırmayın. Migration tekrar çalıştırılabilir/idempotent değildir. Geri dönüş için yedek ve planlı geri yükleme gerekir; otomatik geri dönüş dosyası verilmemiştir.

## Değişiklikler

10 tablo. `thresholds`: 18 alan; `fall_thresholds`: 9; `measurements`: 25; `events`: 14.
Eski kolonlar/veriler korunur; eşikler otomatik kopyalanmaz. Yeni eşiklerde NULL, config_version=1; eski ölçümlerde bilinmeyen activity_code/config_version/ivmeler NULL.
Kolonlar eklenmiştir ancak bazı veri kuralları sıkılaşmıştır: eski API'nin -1 nabız, geçersiz bayrakla dolu nabız/SpO₂ veya eksik ayarlarla is_enabled=1 yazması reddedilir. Backend eş zamanlı uyarlanmalıdır.

## Çalışma klasörü

Bu klasördeki `*_test.sql` adım dosyaları ve `tests/002_final_audit_test.sql` yerel çalışma geçmişidir; sabit yerel test veritabanına yönelir. Teslim ZIP'ine dahil edilmezler. Teslim için birleşik migration ve genel audit dosyası kullanılır.

## Mevcut durum

V2 şeması 2 Aralık 2026 tarihinde yerel test veritabanından dışarı aktarılmıştır. Adım dosyaları test edildikten sonra birleşik migration ayrı v1 kopyasına uygulanmıştır. Ardından asıl `ulgen` veritabanında preflight kontrolleri geçmiş ve migration uygulanmıştır. Kullanıcının paylaştığı tam son audit: 10 tablo, 55 CHECK, 17 FK; devre dışı CHECK ve olay ilişki uyumsuzlukları 0; önceki kayıt sayıları korunmuş. Bu veritabanlarında migration tekrar çalıştırılmamalıdır. Node.js API/Flutter/ESP32/Firebase uçtan uca entegrasyonu ve schema.sql + sample_data.sql ile ayrı boş kurulum ayrıca doğrulanmış sayılmaz.
MySQL 9.4.0 üzerinde çalışılmıştır; başka sürümde çalıştırma bu pakette doğrulanmamıştır. Bağlantı bilgileri/şifreler pakete dahil değildir.
