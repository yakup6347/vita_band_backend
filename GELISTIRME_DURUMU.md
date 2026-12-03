# ÜLGEN Backend — Geliştirme Durumu ve Devir Notu

> Bu dosya, çalışmanın başka bir sohbette kaldığı yerden sürdürülebilmesi için hazırlandı.
> Son güncelleme: 2026-12-03 (yeni cihazda devam) · Kod sürümü: **1.12.0** · Bu cihazdaki DB'ler: v2 + geçişler **003–011**
>
> **Yeni sohbete başlarken:** Bu dosyayı ve endpoint.md dosyasını okuyun. Adım 1–9 tamam. Adım 10 backend ve bağımsız inceleme tamam; izole MySQL üzerinde 25/25 test ve 21/21 API sözleşmesi geçti. 011 iki gerçek DB üzerinde uygulandı (24 tablo); gerçek ulgen_test üzerinde 25/25 test ve 21/21 sözleşme doğrulandı. Sağlayıcı seçilmedi; gerçek Android/iOS teslim testleri bekliyor. Adım 10 bütünüyle tamamlandı sayılmamalı.

---

## Güncel çalışma — Adım 10: Push bildirimleri (v1.12)

**Backend, gerçek DB geçişi ve otomatik doğrulama tamamlandı; sağlayıcı/cihaz doğrulaması bekliyor.**

- [x] Notification.type: sos/fall/critical/warning; event_type ve severity anlık görüntüsü; countdown/emergency/warning ayrı delivery_stage.
- [x] event_id/profile_id ve event_detail navigasyonu; güncel yetkiyle listeleme/okundu kontrolü.
- [x] Sahip ve yalnız kabul edilmiş olay profili takipçileri; test/countdown yalnız sahip. Acil kişi kaydı tek başına alıcı yetkisi vermez; yeni SMS yok.
- [x] Olay/alıcı/aşama/kanal benzersizliği; her kurulum için ayrı teslim anahtarı. Birden çok Android/iOS kurulumuna gönderim.
- [x] GET/PUT /api/v1/me/notification-preferences: push, sos, fall, critical, warning, sound, vibration boolean tercihleri. Warning varsayılan kapalı; diğerleri açık. Kapatma bekleyen gönderimi iptal eder.
- [x] Kalıcı push_deliveries ve push_attempts; kesin geçici hata için en fazla 5 deneme; token yenileme, kuşak kontrolü, geçersiz ham token temizliği. Zaman aşımı/çökme sonrası belirsiz gönderim, token değişse bile otomatik tekrarlanmaz.
- [x] Sağlayıcıdan bağımsız Android/iOS payload sözleşmesi; varsayılan kapalı işçi ve boş adaptör kayıt defteri. Gerçek sağlayıcıya gönderim yapılmadı.
- [x] İzole MySQL 3308 ulgen_review_test: **25/25** entegrasyon ve **21/21** API sözleşmesi; eski 010 verisinden 011 dönüşüm testi başarılı. Tarihi kimlikler, eski aşamalar, nullable bilinmeyen tarihler, duplicate arşivi, yetkisiz/SMS/süresi dolmuş kuyruk iptali ve belirsiz eski sending korunması doğrulandı.
- [x] Bağımsız güvenlik incelemesi kapandı: kurulum başına anahtar, pasif token kuyruğu, token yenileme ile belirsiz gönderim tekrarı ve yetki iptali düzeltmeleri test edildi. Kalan backend bulgusu yok.
- [x] İki gerçek DB 011: **24 tablo**. Gerçek ulgen_test üzerinde **25/25** test ve **21/21** API sözleşmesi başarılı; ayrı geçici UPLOAD_DIR kullanıldı. ulgen üzerinde test çalıştırılmadı.
- [x] Yedekler: ~/ulgen_yedek/ulgen_20261203_170942.sql ve ulgen_test_20261203_170943.sql.
- [ ] Sağlayıcı seçimi ve gerçek adaptör bağlantısı.
- [ ] Fiziksel Android/iOS ön plan/arka plan/kapalı uygulama, sistem izinleri, ses/titreşim, tıklama ve token yenileme testleri. [Kontrol listesi](tests/ANDROID_IOS_PUSH_CHECKLIST.md).

**Sonraki işlem:** Sağlayıcı seçimi ve fiziksel Android/iOS kontrol listesi. Root şifresi ve tokenlar sohbete yazılmaz.

**Sınır:** sent sağlayıcı kabulüdür, cihaz teslim kanıtı değildir. Önceden kabul edilmiş mesaj geri çağrılamaz. Android/iOS sözleşme testleri fiziksel teslim testlerinin yerine geçmez.

---

## Güncel durum — Adım 9: Kullanıcı erişimi ve takip ilişkileri ✅ Tamamlandı (v1.11)

**Kullanıcının verdiği kapsam:**

- Erişim kabul edilince takip edenin canlı ölçümlere erişimini doğrula.
- Geçmiş ölçüm ve olay erişimini doğrula.
- İzin iptal edilince bütün ilgili API okumalarını anında engelle.
- Yalnız davet alıcısı kendi isteklerini kabul/reddedebilsin.
- Bir kullanıcı birden fazla takipçiye sahip olabilsin; bir takipçi birden fazla kişiyi takip edebilsin.
- Yalnız seçilen profiller görüntülenebilsin.
- İstenen yollar: `POST /api/v1/users/{id}/access`, `GET /api/v1/me/access`, `PUT /api/v1/access/{id}`, `DELETE /api/v1/access/{id}`. Önceden mevcut `/me/access`, `/me/access/:id` ve `/profiles/:id/access` yolları korunur.

**Uygulama:**

- `/users/{id}/access` içindeki id veri sahibidir (diğer `/users/:id` yollarıyla aynı). Yalnız token sahibi kendi hesabı adına, monitored rolüyle davet gönderebilir; viewer_id gövdedeki davet alıcısıdır. Başka sahibin hesabı 404; geçersiz kimlik 400; follower yazması 403.
- `profile_ids` ile 1–5 farklı profil atomik seçilebilir. `profile_id` ile birlikte gönderilemez. Tüm profillerin sahipliği yazmadan önce doğrulanır; geçersiz karma seçim hiçbir kısmi davet bırakmaz. Eski tek-profil yanıt/409 davranışı korunur.
- Çoklu seçim mevcut pending/accepted kayıtları değiştirmez ve kabulü yeniden istemez; rejected/revoked tekrar pending olur. Yanıtta permissions ve created_count/reissued_count/unchanged_count döner; tümü değişmeden kalmışsa HTTP200, yeni/yeniden davet varsa201.
- Yeni `/access/:id` PUT/DELETE mevcut controller/service yetkilerini paylaşır. Kabul/ret sadece viewer; iptal owner veya ilgili viewer. Listeler yalnız kendi incoming/outgoing kayıtlarıdır.
- Canlı okuma mevcut GET latest uçlarından yeni örneklerin sorgulanmasıyla çalışır. Her okumada kabul edilmiş profil izni DB'de kontrol edilir; izin JWT içine sabitlenmez. İptalin başarılı yanıtından sonraki yeni isteklerde aynı JWT ile erişim kesilir; önceden alınan veriyi istemciden geri silme iddiası yoktur.
- Kimlik doğrulamalı API yanıtları ve profil fotoğrafı `Cache-Control: private, no-store` ve `Vary: Authorization` kullanır. İstemci iptalde ekranındaki eski veriyi temizlemelidir; sağlık verileri HTTP cache'den yetki kontrolü atlanarak yeniden kullanılmamalı.
- Grup24: iki sahip/iki takipçi, çoklu seçim ve atomiklik, alıcı dışındaki ret/kabul yasağı, yeni canlı örnek, geçmiş/olay detayı, profil/legacy birleşim/son geçerli değer/özet/cihaz/eşik/fotoğraf kapsamı, aynı JWT ile kısmi/tam iptal, başka takipçi/hesap izinlerinin korunması, kabul/iptal yarışı ve conditional GET kontrolleri.
- Şema mevcut 010'dur; yeni SQL geçişi/root işlemi yok. Bağımsız inceleme yeni bulgu bildirmedi. Önce izole MySQL 9.4/3308 üzerinde **24/24**, ardından gerçek **ulgen_test** üzerinde **24/24** entegrasyon ve **20/20** sözleşme doğrulandı; `git diff --check` temiz. Paket/API/Swagger/endpoint.md v1.11, README güncel. **Adım 9 tamamlandı.**

---

## Önceki kapanış — Adım 8 (v1.10, 010)

- Kullanıcı Adım 8'e devam onayı verdi. Olaylara önem (`warning`/`critical`), açıklama, son anormal gözlem ve koşul bitişi eklendi. Profil bağı Adım 6'da vardı; tekrar eklenmedi. SOS zaten `manual_sos` olarak vardı; korunuyor.
- `010_event_lifecycle.sql`: olay alanları ve nullable warning deadline; `event_conditions` dönem/zaman imleci; `event_ingestions` kalıcı kaynak anahtarları. Mevcut kimlik/durum/deadline/ölçüm bağı/tarih korunur; eski olaylar önceki kritik davranışla taşınır, bilinmeyen açıklama/koşul bitişi null kalır. Son kapalı olayın koşulu kendiliğinden bitmiş sayılmaz.
- `GET /events/:eventId` sahibi veya halen izinli profil takipçisine olay detayı verir. `GET /profiles/:profileId/events` ve eski liste uçları `event_type`, `status`, `severity`, `start_date`, `end_date`, `page`, `limit` filtrelerini destekler. Geçersiz takvim/filtre/dizi/ters aralık/taşan sayfalama 400. Yetkisiz detay ve profil 404. Sahip silinmiş/profilsiz eski olaylarını okuyabilir; takipçi okuyamaz.
- Ölçüm değerlendirmesi profil eşikleriyle high/low HR ve low SpO2 warning üretir; kritik için sensör kritik eşiği ve önceki firmware kalıcılık sözleşmesindeki level=2 birlikte gerekir. Level tek başına olay üretmez. high_stress otomatik geri eklenmedi (eski karar korunuyor). fall_candidate warning; fall_detected veya telefon fall critical. SOS doğrudan escalated.
- Warning geri sayım/bildirim üretmez. Aynı koşul kritikleşince aynı ID'de sunucu geri sayımı başlar; paketler deadline'ı uzatmaz, dönem boyunca en yüksek önem korunur. Kapatılmış warning kritikleşirse aynı ID'de yeniden alarm açılır; kapatılmış critical devam eden koşulla tekrar açılmaz.
- Fiziksel koşul normalleşmesi kullanıcı kapatmasından ayrıdır. Geçerli normal sensör condition_cleared_at yazar; geçersiz/null sensör temizlemez. Normalleşmiş warning otomatik resolved olur. Kritik alarm tek normal sensör paketiyle iptal edilmez; kullanıcı/worker süreci korunur. Sonraki yeni anormal dönem yeni ID'dir. SOS çözüldükten sonraki yeni düğme anahtarı yeni çağrı açabilir.
- Zaman imleci profil/tür/test alanında (profilsiz cihazda cihaz/tür/test) özgün gözlem zamanıyla ilerler. Eski ölçüm saklanır ama koşulu değiştirmez; eşit zamanda önem yükseltilebilir, anormal gözlem normalle ezilmez. İleri saatli farklı örnekler now'a kırpılıp aynı zamana çökertilmez; mevcut en fazla 5 dk ileri toleransı korunur. Geri sayım daima sunucu kabul/kritikleşme zamanından başlar. 10 dk'dan eski ölçüm alarm açmaz veya koşulu temizlemez.
- Kalıcı aliases: Birleştirilmiş farklı telefon anahtarları dahil her cihaz+anahtar ilk olaya bağlı kalır; iyileşme veya kapanış sonrası replay yeni alarm oluşturmaz. Yeni telefon payload hash'i tür/zaman/aktivite/ölçüm/açıklama değişimini 409 ile reddeder; eski migration kayıtlarında hash bilinmez, tür doğrulanır. Anahtarlar binary/case-sensitive; srv- öneki yeni telefon kayıtlarında ayrılmıştır. İlgili ölçüm gönderilmişse bulunmalı (422) ve güncel profile ait olmalı (409); aynı mevcut isteğin taşıma sonrası tekrarı ilk olayı döndürür.
- Deadline sonrası pending critical cancel ve resolve 409; worker gecikmesiyle denetim aşılamaz. Kontrol kullanıcı/olay kilidinden sonra DB saatiyle yapılır. Terminal kullanıcı işlemi tüm queued bildirimleri kapatır. Worker yalnız severity=critical expired pending alır; paralel worker alıcı bildirimlerini çoğaltmaz. FCM/SMS sağlayıcı gönderimi hâlâ ayrı açık iştir.
- Bağımsız alt ajan incelemesindeki P2 Unicode anahtar collation bulgusu düzeltildi: events ve event_ingestions aynı utf8mb4_0900_bin kullanır. Eski tam srv- telefon anahtarı çakışması için sunucu rastgele yeni anahtar fallback'i de eklendi. Son tekrar incelemelerde ek bulgu yok.
- İzole MySQL 9.4/3308: **23/23** entegrasyon, **20/20** sözleşme. Grup 23: uyarı/critical aynı ID, tek timer, ack/koşul ayrımı, normalleşme/yeni dönem, null/eski/eşit/ileri saatli veriler, takip yetkisi, deadline, paralel worker, SOS, kalıcı replay, farklı payload, ölçüm/profil bağları, Unicode ve legacy srv- çakışma regresyonları.
- `tests/event-lifecycle-migration.check.mjs`: ayrı geçici DB'de schema+003–009→010; kimlik/durum/zaman/ölçüm bağı, bilinmeyen açıklama/iyileşme, son kapalı dönem, özgün ileri saatli tarih, alias/binary anahtar/FK/timer CHECK kontrolleri başarılı.
- Paket/API/Swagger 1.10, endpoint.md §7 ve README'ler güncel. Kullanıcı `setup_local.sh` ile **010** geçişini gerçek **ulgen ve ulgen_test** üzerine uyguladı. Her iki DB **21 tablo**, son geçiş **010_event_lifecycle**. Yedekler: `/Users/meryemiraygul/ulgen_yedek/ulgen_20261203_162834.sql` ve `ulgen_test_20261203_162834.sql`. Uygulama hesabı eşitlendi. Ardından ajan yalnızca gerçek **ulgen_test** üzerinde **23/23** entegrasyon ve **20/20** sözleşme sonucunu doğruladı. **Planlanan Adım 1–8 tamamlandı.**

---

## Önceki kapanış — Adım 7 (v1.9, 009)

- Kullanıcı Adım 7'ye devam onayı verdi. Uygulanan karar: mevcut hesap eşikleri aktif profillere NULL/sürüm/tarih korunarak başlangıç kopyası olarak taşınır; sonraki profil değişiklikleri bağımsızdır. Yeni profiller hesap başlangıç ayarlarından kopya alır; eski bilinmeyen eşikler otomatik doldurulmaz.
- `009_profile_thresholds_sync.sql`: `profile_thresholds`, `profile_fall_thresholds`, `device_config_sync`; atama bağlamına birleşik FK için `device_assignments` ek unique indeksi. Eski hesap tabloları geriye uyum/başlangıç şablonu olarak kalır. Mevcut düşme ayarları korunur; eksik aktivite satırları firmware varsayılanıyla tamamlanır. Eski heartbeat `applied_config_version` beyanları geçişte temizlenir; CFG_OK uydurulmaz.
- `profile-config.service.js`: `GET/PUT /profiles/:id/thresholds` birleşik fizyolojik alanlar + seçili `activity_id` + `fall_thresholds` nesnesi. Profil başına sürüm; tam PUT bir artırır ve eski sync'i kapatır. Diğer aktivite eşikleri korunur. Değerler DB hassasiyetine yuvarlandıktan sonra mantıksal sıralama doğrulanır; üst sürüm sınırı 409/rollback.
- `GET /profiles/:id/device-config`: yalnızca sahip, seçili aktivite için BLE BEGIN/ACT/HR/O2/GS/F1/F2/COMMIT. NULL veya firmware aralığı dışındaki eski eşikler 409; önce PUT ile düzeltilmeli. `is_enabled` sunucu olay değerlendirmesini yönetir; firmware komut protokolünde enable komutu yoktur.
- `POST /profiles/:id/thresholds/sync`: sahibi, aktif cihaz ve güncel profil ataması zorunlu. READY, 5 dakika geçerli rastgele `sync_id` üretir. OK/ERR aynı profil/cihaz/atama/sürüm/aktivite/token için kabul edilir. Yalnız READY→OK başarıdır; aynı bitmiş sonuç idempotent; ERR→OK/OK→ERR için yeni READY gerekir. Yeni READY eskisini, PUT eski sürümü, taşıma/ayırma/devir/eski atama token'ı geçersizleştirir.
- Atama yardımcıları sync ve uygulanmış sürümü/aktiviteyi temizler. Heartbeat `applied_config_version` eski istemci alanını doğrular ama kaydetmez veya başarı üretmez. Onay sonrasında farklı/null aktivite bildirimi eski CFG_OK kaydını siler; eski aktiviteye dönüş başarıyı diriltmez. Profil GET ve heartbeat `config_up_to_date` kontrolü atama/sürüm/aktivite ile bağlı gerçek CFG_OK gerektirir.
- Eski eşik/konfigürasyon uçları silinmedi: tek erişilebilir aktif profil otomatik seçilir. Birden fazla profilde `?profile_id=...` gerekir (409); farklı profillerin farklı eşikleri tek nesnede birleştirilemez. Başka/izinsiz/silinmiş profil 404. Henüz profili olmayan sahibin eski uçları hesap başlangıç ayarlarıyla çalışır; yakına template açılmaz.
- Profil bağlı ölçümlerin sunucu eşik değerlendirmesi profil satırını kullanır; profilesiz legacy ölçümde hesap eşikleri korunur.
- İzole MySQL 9.4/3308: **22/22** entegrasyon, **18/18** sözleşme. Grup 22: bağımsız profiller/yeni profil başlangıcı, yetkiler, firmware aralık/yuvarlama, sürüm/paralel PUT, READY/ERR/OK/idempotency, TTL, eski token/sürüm/atama, aktivite sapması, MAX sürüm, ayırıp geri atama, doğru profil eşiğiyle sunucu olayı, diğer aktivite ve NULL eşik koruması.
- `tests/profile-config-migration.check.mjs`: kendi geçici DB'sinde 003–008→009 kurulumu; mevcut/NULL eşikler, özel düşme ayarları, 9 aktivite, sürüm/tarih koruması, silinmiş profil, eski heartbeat temizliği, atama bağlamı FK testleri başarılı. Önceki 008 migration testi de repo'da kalır.
- Bağımsız alt ajan incelemesi tamamlandı; engelleyici veri sızıntısı/veri bütünlüğü bulgusu yok. Aktivite sapması sonrası eski CFG_OK'nın tekrar geçerli olmaması önerisi uygulandı ve tekrar incelendi; ek bulgu yok.
- Paket/API/sunucu/Swagger v1.9; `endpoint.md` §16, README ve DB README güncel. Kullanıcı `setup_local.sh` ile **009** geçişini gerçek `ulgen` ve `ulgen_test` üzerine uyguladı. Her iki DB **19 tablo**, son geçiş `009_profile_thresholds_sync`. Yedekler: `/Users/meryemiraygul/ulgen_yedek/ulgen_20261203_160751.sql` ve `ulgen_test_20261203_160752.sql`. Uygulama hesabı eşitlendi. Ardından ajan yalnızca gerçek **ulgen_test** üzerinde **22/22** entegrasyon ve **18/18** sözleşme sonuçlarını doğruladı. **Adım 7 tamamlandı. Adım 8 başlamadı; kullanıcı onayı bekleniyor.**

---

## Önceki kapanış — Adım 6 (v1.8, 008)

**Kullanıcı kararları:** Mevcut takip izinleri yeniden onay istemeden mevcut profillere taşınacak. Eski `/users/:id/...` uçları yalnızca izinli profillerin birleşimiyle devam edecek. Adım 6 için devam onayı verildi.

- `008_profile_access.sql`: `access_permissions.profile_id`, profil+sahip birleşik FK, profil+viewer benzersizliği. Eski kaydın ID'si ilk aktif profilde korunur; diğer mevcut aktif profillere durum/tarih korunarak kopyalanır. Yeni profiller otomatik paylaşılmaz. Hiç aktif profili olmayan eski izin null/tarihçe kalır ve veri erişimi sağlamaz.
- Olaylarda kalıcı `profile_id`, eski olay listesi ve özetin yetkisiz veri sızdırmaması için Adım 8'den öne alındı. Geçmiş yalnızca bağlı ölçümün profilinden doldurulur; bilinmeyenler tahmin edilmez. Yeni olaylar kayıt anındaki cihaz/bağlı ölçüm profiline bağlanır; farklı profillerin açık olayları birleştirilmez. Diğer Adım 8 işleri yapılmadı.
- `read-scope.js`: Her veri sorgusunda profil ve kabul edilmiş izin EXISTS kontrolü. Son ölçüm, geçmiş, son geçerli değerler, özet cihazı ve olay sayısı aynı kapsamla okunur. Profil geçmişi cihazın güncel atamasından bağımsızdır.
- Yeni GET uçları: `/profiles/:profileId/measurements/latest`, `/measurements`, `/summary`. Eski `/me` hesap okumaları korunur; sahibi profilesiz/silinmiş profil geçmişini bu eski uçlardan okuyabilir. Yakın sadece izinli, silinmemiş profilleri okur.
- Profil listesi/detay/fotoğraf kabul edilmiş izinle okunabilir; yazma/silme/eşleştirme sadece sahibi. Profil silme ilgili bekleyen/kabul edilmiş izinleri iptal eder.
- Davet: `POST /profiles/:profileId/access` (`viewer_id`) veya `POST /me/access` (`viewer_id`, `profile_id`). Eski istemcide profil belirtilmemişse yalnızca tek aktif profil varsa otomatik seçilir; çok/sıfır profilde 422. İzin yanıtları `profile_id` içerir.
- Eşikler henüz ortak hesap ayarlarıdır; en az bir geçerli profil izniyle eski `/users/:id/thresholds` okunur. Profil eşikleri Adım 7'de yapılacak.
- Paket/sunucu/Swagger/API sürümü 1.8; `endpoint.md`, README ve `database/README.md` güncel. Grup 21, profil izolasyonunu, taşıma geçmişini, eski uçların birleşimini, yeni profilin kapalı kalmasını, izin iptalini/silmeyi ve tarih/sayfa filtrelerini doğrular.
- İzole MySQL 9.4 port 3308: **21/21** entegrasyon; **16/16** sözleşme. `tests/profile-access-migration.check.mjs`: ayrı geçici DB'de 007→008 izin ID/durum/zaman koruma, aktif profillere çoğaltma, silinmiş/yeni profil izolasyonu, profilsiz eski izin, olay backfill ve sahiplik FK testleri başarılı.
- Bağımsız alt ajan incelemesi tamamlandı. Yetki sızıntısı/veri bütünlüğü bulgusu yok. Düşük önem kilit sırası bulgusu düzeltildi: davet yanıtlama artık `users → profiles → access_permissions` sıralı transaction kullanır; profil silmeyle eşzamanlı kabul sonunda izin kapalı kalır (Grup 21 testi). Düzeltme sonrası tekrar incelemede ek bulgu yok. Son entegrasyon **21/21**, sözleşme **16/16**.
- Geçiş öncesi gerçek uygulama DB'si salt okunur kontrolde `007`, aktif profil sayısı 0, eski izin sayısı 1 idi. Profilsiz eski izin kaydı geçişte korunur fakat okuma yetkisi sağlamaz; reddedilebilir/iptal edilebilir, profilsiz kabul edilemez.
- Kullanıcı `setup_local.sh` ile **008** geçişini gerçek `ulgen` ve `ulgen_test` üzerine uyguladı. Her ikisi 16 tablo, son geçiş `008_profile_access`. Yedekler: `/Users/meryemiraygul/ulgen_yedek/ulgen_20261203_155546.sql` ve `ulgen_test_20261203_155547.sql`. Uygulama hesabı eşitlendi. Ardından ajan yalnızca gerçek **ulgen_test** üzerinde entegrasyon **21/21** ve sözleşme **16/16** sonuçlarını doğruladı. **Adım 6 tamamlandı. Adım 7 henüz başlamadı; onay bekleniyor.**

---

## Önceki kapanış — Adım 5 (tarihçe, 2026-12-03)

- Kullanıcı `database/setup_local.sh` betiğini yerel MySQL 9.4 üzerinde yönetici hesabıyla çalıştırdı. `ulgen` v2'den `003–007` ile güncellendi; `ulgen_test` sıfırdan kuruldu. Her iki DB: 16 tablo, son geçiş `007_measurement_extended_fields` (kullanıcının terminal çıktısı).
- Uygulama hesabı `.env` ile eşitlendi. Yedek: `/Users/meryemiraygul/ulgen_yedek/ulgen_20261203_154138.sql`.
- Kurulumdan sonra ajan yalnızca `ulgen_test` üzerinde `npm test` çalıştırdı: **20/20**. Ardından `contract.check.mjs`: **13/13**, uyumsuzluk yok. Gerçek uygulama verileri testlerle temizlenmedi.
- Adım 1–5 tamam. Adım 6 başlamadı; mevcut hesap izinlerinin profil izinlerine dönüşümü ve eski `/users/:id/...` sorgularının davranışı için kullanıcı kararı bekleniyor.
- Aşağıdaki yeni cihaz notları kurulum öncesi geçmişi anlatır; bağlantı ve geçiş engeli giderilmiştir.

---

## Yeni cihazdaki kurulum öncesi notlar (tarihçe, 2026-12-03)

- Çalışma dizini: `/Users/meryemiraygul/vitaband/vita_band_backend` (macOS). Aşağıdaki Linux yolları ve gerçek DB durumu **önceki cihazın** bilgileridir; burada doğrulanmış değildir.
- Kullanıcının indirdiği `Downloads/.env` proje dizinine 600 izinleriyle alındı; Git tarafından yok sayılıyor. Hedef yerel 3306, `ulgen` / `ulgen_app`. MySQL yanıt veriyor ancak uygulama hesabıyla `ER_ACCESS_DENIED_ERROR` alınıyor; şifresiz root da reddediliyor. Kullanıcının `bash database/setup_local.sh` komutunu kendi terminalinde MySQL yönetici şifresiyle çalıştırması gerekiyor. Gerçek DB şeması henüz okunamadı ve hiçbir geçiş uygulanmadı.
- `npm ci` tamamlandı. Kurulu MySQL **9.4.0**; önceki cihazdaki MySQL 8 doğrulamasının yerini tutmaz.
- Raporda istenen bağımsız alt ajan incelemesi tamamlandı. Sayısal doğrulamada CHECK/DECIMAL ihlali bulunmadı; Unicode metninin UTF-8 yazımında değişip idempotency'yi bozması, emoji uzunluk hesabı ve eksik Swagger örnekleri düzeltildi.
- `readString`: eşleşmemiş UTF-16 surrogate reddedilir; uzunluk Unicode kod noktasıyla sayılır. `sample_id` hata yanıtındaki uzunluk kontrolü de hizalandı. Swagger iki ölçüm ucunda yeni opsiyonel alanları gösterir; `endpoint.md` uzunluk kuralları güncellendi.
- Grup 20'ye sıfır/üst sınır yuvarlama, 32/33 emoji, geçersiz Unicode (`movement` ve `sample_id`), null geçerlilik bayrağı, genişletilmiş alanlarla uçlar arası tekrar ve DB'de saklanan değer kontrolleri eklendi.
- Geçici, izole MySQL: port `3308`, socket `/tmp/ulgen_review_mysql.sock`, veri dizini `/tmp/ulgen_review_mysql_retry`, yalnızca test DB'si `ulgen_review_test`. `schema.sql` + `003–007` başarıyla uygulandı. Bu örnek gerçek uygulama ortamı değildir; `.env` oluşturulmadı.
- Sonuç: **npm test 20/20**, **contract.check.mjs 13/13**, `git diff --check` temiz. Test fotoğrafları `/tmp/ulgen-review-uploads` altında.
- Sonraki iş: hedef DB seçimi netleşince uygun bağlantı/kurulumla yedekli `007` geçişini tamamla ve hedef test DB'sinde doğrula. Adım 5 bu yüzden henüz ✅ değildir; Adım 6 başlatılmadı. Önceki hesap bazlı izinlerin dönüşümü ve eski `/users/:id/...` okuma uçlarının davranışı için kullanıcı kararı hâlâ gerekli.

---

## 1. Proje ve ortam

| Konu | Bilgi |
|---|---|
| Proje klasörü | `/Users/meryemiraygul/vitaband/vita_band_backend` (güncel macOS cihazı) |
| Mimari | ESP32 → BLE → Flutter → Node.js (Express, saf JS, ES Modules, mysql2) → MySQL 8 |
| ESP32 firmware | `/home/yakup/Documents/PlatformIO/Projects/esp32_project/src/main.cpp` (Wi-Fi yok, yalnızca BLE) |
| Flutter | Önceki cihaz devir notunda `../vita_band`; bu oturumda gerçek mobil/donanım entegrasyonu doğrulanmadı |
| API sözleşmesi | `endpoint.md` (v1.11) — tek doğruluk kaynağı |
| Veritabanı | Yerel MySQL 9.4.0, `127.0.0.1:3306`. Uygulama DB'si `ulgen`, test DB'si `ulgen_test` |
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
| Takip izni kapsamı | **Profil bazlı** (Adım 6, 008 ile tamamlandı) |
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

### 3.6. Adım 5 — Ölçüm veri modelinin genişletilmesi (v1.7, geçiş `007`) ✅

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

**Kapanış:** bağımsız inceleme ve düzeltmeler tamamlandı; kullanıcı yerel kurulum betiğini çalıştırdı. `ulgen` ve `ulgen_test` üzerinde `007` uygulandı. Gerçek `ulgen_test` üzerinde 20/20 test ve 13/13 sözleşme kontrolü geçti.

---

## 4. Dokuz adımdan sonra kalan işler

Adım 1–9 tamamlandı. Profil sorguları/izinler (008), profil eşikleri/CFG senkronizasyonu (009) ve olay yaşam döngüsü (010) gerçek DB'lerde. Adım 9 çoklu takip/yol uyumu ve anında iptal doğrulamasını ekler; şema değişmez. Adım 9 kapanışında API sözleşmesi v1.11, gerçek DB doğrulaması 24/24 entegrasyon ve 20/20 sözleşmeydi. Güncel v1.12 için üstteki Adım 10 bölümüne bakın. Bu sonuçlar API/MySQL davranışını doğrular; gerçek ESP32–BLE–Flutter donanım akışı veya dış sağlayıcıya teslim doğrulaması değildir.

### Diğer açık işler

- Gerçek push sağlayıcısı ve fiziksel cihaz doğrulaması bekliyor. Adım 10 sağlayıcıdan bağımsız push işçisi hazır; yeni SMS gönderimi yok.
- E-posta sağlayıcısı (SMTP).
- Hız sınırlama: `/auth/login`, `/auth/forgot-password`, `/auth/verify-email/resend`, devir başlatma.
- Flutter–BLE–ESP32 ile gerçek cihaz üzerinde uçtan uca test henüz yapılmadı.
- Firmware işleri (önceki cihazın devir notundan kalan, bu cihazda tamamlanmış sayılmayanlar):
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
| `tests/api.test.js` | Entegrasyon testleri (24 grup) |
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
| **5 — Ölçüm veri modeli** | **1.7** | **`007`** | ✅ **İnceleme, gerçek DB geçişi, 20/20 test ve 13/13 sözleşme kontrolü tamam** |
| 6 — Profil bazlı sorgular + takip izni | 1.8 | `008` | ✅ Gerçek DB 008, test 21/21, sözleşme 16/16 |
| 7 — Profil bazlı eşikler + cihaz ayarı senkronu | 1.9 | `009` | ✅ Gerçek DB 009, test 22/22, sözleşme 18/18 |
| 8 — Olay yönetimi | 1.10 | `010` | ✅ Gerçek DB 010, test 23/23, sözleşme 20/20 |
| 9 — Kullanıcı erişimi ve takip ilişkileri | 1.11 | — (010 yeterli) | ✅ İnceleme tamam, gerçek test DB 24/24, sözleşme 20/20 |

| 10 — Push bildirimleri | 1.12 | `011` | Backend incelemesi, gerçek DB 011 ve 25/25 + 21/21 tamam; sağlayıcı ve cihaz testleri bekliyor |

**Güncel:** Kod v1.12.0, iki gerçek DB 011 (24 tablo); gerçek ulgen_test 25/25 ve sözleşme 21/21 başarılı.

### Hemen yapılacaklar

1. Backend ve gerçek DB doğrulaması tamamlandı. Sağlayıcı seçimi sonrası adaptör ve fiziksel Android/iOS kontrol listesi tamamlanacak.
2. Bu sonuçlar gelmeden Adım 10 bütünüyle kapanmaz.

### Bu sohbette yapılanların kısa kronolojisi

1. `GELISTIRME_DURUMU.md` okundu; Adım 3'ün bağımsız incelemesi yapıldı (1 kritik, 3 yüksek, 4 orta, 4 düşük) ve tamamı düzeltildi. `006` gerçek DB'lere uygulandı (yedek: `~/ulgen_yedek/*_20261203_142036.sql`). 18/18.
2. Adım 4 (`POST /measurements/batch`, v1.6) yazıldı; inceleme (1 yüksek, 2 orta, 2 düşük) düzeltildi. 19/19.
3. Kullanıcı Adım 5 yaklaşımını onayladı; `007` + kod + belge + Grup [20] testleri yazıldı. İzole DB'de 20/20. İnceleme alt ajanı kota nedeniyle durdu → Adım 5 burada kaldı.

4. Yeni macOS cihazında Adım 5 bağımsız incelemesi tamamlandı; Unicode/idempotency ve Swagger eksikleri düzeltildi. .env indirilen dosyadan alındı. Kullanıcı 007'yi yerel DB'lere uyguladı; gerçek test DB'de 20/20 ve sözleşme 13/13 geçti.
5. Kullanıcının mevcut izinleri yeniden onaysız taşıma/eski uçları sürdürme kararıyla Adım 6 (v1.8, 008) yapıldı. İnceleme ve kilit sırası düzeltmesi tamamlandı; gerçek DB geçişi sonrasında 21/21 ve 16/16 doğrulandı.
6. Adım 7 (v1.9, 009): bağımsız profil eşikleri, CFG deneme/atama/sürüm/aktivite bağı ve yalnız CFG_OK ile başarı uygulandı. Gerçek geçiş sonrasında 22/22 ve 18/18 doğrulandı.
7. Adım 8 (v1.10, 010): olay detayı/filtreler, önem yükselmesi, koşul dönemleri, kalıcı replay, deadline kuralları ve worker tamamlandı. İncelemedeki Unicode anahtar çakışması kapatıldı. Gerçek 010 geçişi ve yedeklerden sonra yalnız ulgen_test'te 23/23, sözleşme 20/20 doğrulandı. Sekiz adım kapandı; bölüm 4'teki sağlayıcı/entegrasyon işleri açık kaldı.

8. Kullanıcı Adım 9'u ekledi: N:M takip ve seçili profil kapsamı, istenen kullanıcı/access yolları, çoklu atomik profil daveti ve aynı JWT ile tüm okumalarda iptal uygulandı. No-store/Vary koruması eklendi. Bağımsız incelemede yeni bulgu yok; izole ve gerçek ulgen_test üzerinde 24/24, sözleşme 20/20. Yeni migration yok; v1.11 kodu mevcut 010 şemasını kullanır. Adım 9 tamamlandı.
