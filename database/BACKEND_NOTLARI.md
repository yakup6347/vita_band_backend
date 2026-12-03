# Backend için alan ve veri kuralları

## Kişisel eşikler

Yeni HR alanları BPM: hr_critical_low_bpm < hr_warning_low_bpm < hr_warning_high_bpm < hr_critical_high_bpm. Hepsi pozitif.
SpO₂: 0–100 ve kritik alt < uyarı alt. GSR eşikleri baz değere göre değişim yüzdesidir; 0 <= uyarı < yüksek. GSR değişimi stres skoru değildir.
is_enabled=1 için sekiz yeni eşik de dolu olmalı. Disabled iken NULL taslağa izin vardır; verilen değerlerin sırası/aralığı yine kontrol edilir.
Eski min/max/stress_threshold/fall_impact_threshold_g korunur. Yeni alanlara sessiz kopyalama yapılmaz. Eski fall_impact_threshold_g birimi g; yeni fall_thresholds birimi m/s². Değerler doğrudan birbirinin yerine kullanılmaz.

## Hareket/düşme ayarları

fall_thresholds PK=(user_id,activity_code); kodlar activity_codes.json içindedir ve küçük harflidir. Seçilen deney etiketi, cihazın hareketi tanıdığı iddiası değildir. İvmeler m/s²; süre ms. 1..60000 ms teknik prototip sınırı seçilmiştir; bu bir deney/klinik eşik önerisi değildir. Darbe > serbest düşüş > 0 ve hareketsizlik std > 0.

## Ölçümler

- Geçersiz HR/SpO₂: NULL ve ilgili valid=false. -1 kabul edilmez. HR pozitif, SpO₂ 0..100.
- gsr_raw: gerçek ham ADC varsa; yoksa NULL. gsr_change_pct: baz değerinden yüzde değişimi. Negatif veya 100'ün üstünde değişim mümkün; DECIMAL(7,2) kapasitesi geçerlidir.
- gsr_change_pct doluysa gsr_baseline_valid=true ve gsr_valid=true olmalı. gsr_valid=true, ham ADC veya geçerli kalibrasyona dayanan değişim değeri gerektirir. Yalnız ham ADC ile geçerli GSR eski biçimi de desteklenir.
- Tanımlı stres algoritması yoksa stress_index=NULL, stress_valid=false. Yüzde değişimini stress_index'e kopyalamayın.
- fall_candidate boolean; severity_level=0 normal,1 uyarı adayı,2 kritik adayı veya NULL bilinmiyor. SQL seviye/düşme hesabı yapmaz.
- activity_code seçilen deney kodudur; mevcut movement ayrı bir eski alandır, sayısal ACT id'si ikisine de karışık yazılmaz.
- accel_x/y/z_mps2 işaretli DECIMAL(10,4), magnitude aynı tipte ama negatif olamaz. Alanlar nullable. Magnitude otomatik hesaplanmaz ve vektörle eşitliği CHECK ile doğrulanmaz; gönderen/backend hesaplamalıdır. Değerler m/s² olarak gelmeli, ADC sayımı/g birimi sessizce kaydedilmemelidir.
- Bu alanlar ölçüm başına ivme içindir. Yüksek frekanslı ham ivme akışı için ayrı saklama/örnekleme planı yapılmadan sınırsız kayıt akıtılmamalıdır.
- UNIQUE(device_id,sample_id) korunur. Tekrar gönderimi backend tutarlı şekilde ele almalı; farklı payload'ı aynı sample_id ile sessizce ezmemelidir.

## Ayar sürümü

thresholds ve fall_thresholds.config_version başlangıçta 1, measurements.config_version bilinmiyorsa NULL'dır. Sayaçlar SQL tarafından otomatik artırılmaz; CFG_OK onayı SQL tarafından izlenmez. Eski ölçümleri 1 diye etiketlemeyin.
Telemetrideki tek config_version'ın hangi etkin HR+GSR+hareket ayar paketini temsil ettiği backend/Flutter/ESP32 arasında netleştirilmelidir. Sayaçlar tablolarda bağımsızdır; veritabanı bunların eşitliğini veya cihazın ayarı aldığını garanti etmez. Geçmiş ayar sürümlerinin anlık görüntüleri bu şemada tutulmaz; mevcut ayar güncellenirse eski sürümün tüm değerleri sonradan bu tablolardan çıkarılamaz.

## Olaylar ve yetki

manual_sos eklenmiştir. Mevcut countdown_seconds>0 ve deadline kuralları korunur. Gerçek SOS'un hemen iletilmesi/geri sayım politikası backend/ekip kararıdır; bu migration bu politikayı belirlemez.
escalated olay durumu bildirim teslimi değildir; notifications.status ayrı izlenir.
Birleşik FK'ler olayın kullanıcısı=cihaz sahibi ve olayın cihazı=bağlı ölçümün cihazı koşullarını korur. measurement_id=NULL kabul edilir.
Bildirimdeki kişinin olay sahibinin aktif acil kişisi olması, erişim izinleri, token sahibinin durumu ve kimlik doğrulama backend tarafından kontrol edilmeye devam eder. DB'deki FK'ler bu yetkileri sağlamaz. Kabul edilmiş görüntüleme izni yazma/ayar değiştirme yetkisi anlamına otomatik gelmez.
device_key_hash için yeni UNIQUE eklenmedi: cihaz kimliği device_code üzerinden bulunur; anahtar hash doğrulaması backend'dedir. Tuzlu hash'ler aynı ham anahtar için farklı olabilir; bu sütuna UNIQUE eklemek ham anahtar benzersizliğini tek başına sağlamaz. Ham anahtar saklanmaz.

## JSON ve zaman

Önceki endpoint.md sözleşmesindeki alan adlarıyla birlikte yeni alanlar karşılıklı kararlaştırılmalı. Bu paket yeni endpoint uygulaması veya Node.js kodu içermez; eski endpointlerin yeni alanları kabul ettiği varsayılmamalıdır.
JSON: snake_case, id'ler string, ölçümler number, boolean'lar true/false, eksik değer null. mysql2 gibi sürücülerde BIGINT'i JS Number'a zorlayıp hassasiyet kaybetmeyin; DECIMAL dönüşümünü bilinçli yapın.
DATETIME saat dilimi saklamaz. Her bağlantıda UTC kullanın, API zamanlarını ISO8601 Z olarak döndürün. measured_at cihaz/telefon zaman eşlemesine dayanır; received_at sunucu zamanıdır. BLE cihazında doğru saat yoksa telefon zaman eşlemesi açıkça tanımlanmalıdır. created_at/received_at/deadline gibi sunucu alanlarını istemciden güvenerek kabul etmeyin.
