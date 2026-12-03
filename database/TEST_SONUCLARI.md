# Doğrulama kapsamı — 2 Aralık 2026

Kullanıcı MySQL 9.4.0 yerel test veritabanında altı adım dosyasını çalıştırdı. Kullanıcının paylaştığı çıktılar ve başarılı olduğunu belirttiği sonuçlara dayanır; API test koşusu değildir.

- V1 SQL yedeği ayrı test veritabanına yüklendi: 9 tablo, 3 ölçüm.
- Eşiklerde boş alanlarla etkinleştirme ve ters HR/GSR sırası ilgili CHECK'lerle reddedildi; diğer eşik testleri kullanıcı tarafından doğru sonuçlandı olarak bildirildi. Geçerli değer denemeleri ROLLBACK edildi.
- İki hareket ayarı ve birleşik anahtar/aktivite/ivme/süre testleri kullanıcı tarafından doğru sonuçlandı olarak bildirildi; geçici kayıtlar sonunda 0.
- GSR değişimi/raw NULL olumlu örnek ve geçersiz HR/kalibrasyon testleri kullanıcı tarafından doğru sonuçlandı olarak bildirildi; ölçüm sayısı 3.
- manual_sos CHECK listesi ENFORCED=YES çıktısı paylaşıldı; geçici SOS testi sonrası olay sayısı 1.
- Ölçüm UNIQUE(device_id,sample_id) indeksinin iki alanı ve Non_unique=0 çıktısı paylaşıldı. Tekrar ekleme testinin hata satırı ayrıca paylaşılmadı; kayıt sayısı 3 ve indeks yapısı doğrulandı.
- İlişki uyumsuzluk sayıları 0; birleşik FK'lerin negatif testleri kullanıcı tarafından doğru sonuçlandı olarak bildirildi.
- İvme eksen/magnitude testleri kullanıcı tarafından doğru sonuçlandı olarak bildirildi.
- Son audit çalışması sonrası kullanıcı devam edilmesini istedi; tüm listeler tek tek paylaşılmadı.
- Dışarı aktarılan schema.sql dosyası ayrıca incelendi: 10 tablo, yeni alanlar ve kurallar mevcut; kayıt INSERT'i yok.

## Birleşik migration ve asıl veritabanı sonucu

Kullanıcı eski SQL yedeğini yeni `ulgen_v2_package_test_20261202` veritabanına yükledi: 9 tablo, 3 ölçüm. Birleşik migration hata vermeden çalıştı; audit ekranında 55 CHECK ve 17 FK görüldü.

Asıl `ulgen` için preflight: doğru veritabanı/sürüm (9.4.0), v2 alanı/tablosu yok, etkin eski eşik ve uyumsuz kayıt sayıları 0, gerekli iki eski CHECK mevcut. Kullanıcı ardından asıl veritabanına migration uygulayıp TAM audit çıktısını paylaştı:

- 10 tablo; users=2, devices=1, measurements=3, access_permissions=1, thresholds=1, fall_thresholds=0, events=1, contacts=1, push_tokens=1, notifications=1.
- events=14, fall_thresholds=9, measurements=25, thresholds=18 alan.
- 55 CHECK, 17 FK; devre dışı CHECK=0.
- Üç yeni FK'nin beş alan eşleşmesi doğru; olay sahibi/ölçüm uyumsuzlukları=0.
- Eski 60/100/95 eşikleri korunmuş; yeni eşikler NULL, config_version=1, is_enabled=0.

Asıl veritabanının v2 güncellemesi bu çıktılarla doğrulandı. İşlemler kullanıcı tarafından MySQL istemcisinde çalıştırıldı. Bu sonuç API, mobil, cihaz veya Firebase entegrasyonunun çalıştığını göstermez. Yeni eşikler ve hareket ayarları gerçek kullanım için henüz doldurulmamıştır. Boş v2 kurulum + örnek veri yolu ayrıca çalıştırılarak doğrulanmış değildir.
