# ÜLGEN Backend — Geliştirme durumu

> **Son güncelleme:** 2026-12-19
> **Kod:** v1.16.0 · **Şema:** `schema.sql` + `003`–`015` (27 tablo; `ulgen` ve `ulgen_test`'e uygulandı) · **Testler:** 29/29 · **Sözleşme kontrolü:** 26/26 · **QA:** tüm paketler geçiyor (yük testi L5/L7 hariç, §2 madde 10)
>
> Adım 1–14 tamam. 2026-12-19: SOS için ayrı Android kanalı (`ulgen_sos_*`) eklendi ve gerçek Android cihazda FCM ile SOS test bildirimi başarıyla alındı (§6 "14 ek"). Devralan geliştirici önce §5 "Güncel test ortamı" ve `DEVIR_KURULUM_REHBERI.md` dosyasını okumalı. Öncelikli açık işler: §3 kontrol listesinin kalanı (Adım 10), bildirim uçlarındaki eksikler (§2 madde 12).

Bu dosya projenin durumunu, kararları, açık işleri ve sürüm geçmişini tutar. Diğer dokümanlar:
- [README.md](README.md): kurulum ve komutlar.
- [AGENTS.md](AGENTS.md): ajan ve geliştirici kuralları.
- [endpoint.md](endpoint.md): API sözleşmesi.
- [database/README.md](database/README.md): veritabanı.

## 1. Adımlar

| Adım | Konu | Sürüm | Migration | Durum |
|---|---|---|---|---|
| — | BLE eşlemesi, v2 DB'ye geçiş, `/me` yolları | 1.2 | 003 | ✅ |
| 1 | Roller, refresh/logout, e-posta doğrulama, şifre sıfırlama | 1.3 | 004 | ✅ |
| 2 | Profiller ve fotoğraf | 1.4 | 005 | ✅ |
| 3 | Bileklik–profil eşleştirme, aktarım, devir | 1.5 | 006 | ✅ |
| 4 | `POST /measurements/batch` (kısmi başarı) | 1.6 | — | ✅ |
| 5 | Genişletilmiş ölçüm modeli | 1.7 | 007 | ✅ |
| 6 | Profil bazlı sorgular ve takip izni | 1.8 | 008 | ✅ |
| 7 | Profil eşikleri ve CFG senkronizasyonu | 1.9 | 009 | ✅ |
| 8 | Olay yaşam döngüsü | 1.10 | 010 | ✅ |
| 9 | Çoklu takip ilişkileri, anında iptal | 1.11 | — | ✅ |
| 10 | Push bildirimleri | 1.12 | 011 | ⚠️ FCM bağlı; gerçek Android'de SOS test bildirimi alındı (2026-12-19). §3 kontrol listesinin kalanı bekliyor |
| 11 | Bileklik bağlantı durumu (BLE / aktarım ayrımı) | 1.13 | 012 | ✅ |
| 12 | Hesap silme, uygulama sürümü, destek talepleri | 1.14 | 013 | ✅ |
| 13 | QA turu (alt ajanlarla uç sözleşme testleri) ve düzeltmeler | 1.15 | 014 | ✅ |
| 14 | Firmware v4 uyumu (7 düşme yuvası, `general`/255, `level` opsiyonel, E paketleri); SOS Android kanalı | 1.16 | 015 | ✅ |

Her adımın kapanışında:
- yeni migration önce izole bir MySQL'de, sonra `setup_local.sh` ile gerçek `ulgen` ve `ulgen_test` veritabanlarına uygulandı (önce yedek alınarak);
- testler yalnızca `ulgen_test` üzerinde çalıştırıldı.

## 2. Açık işler

1. **Push (Adım 10):**
   - FCM taşıyıcısı eklendi (`src/push/fcm.transport.js`, `GOOGLE_APPLICATION_CREDENTIALS` varsa `src/server.js` bağlar). Yalnızca Android hedefleniyor.
   - Bu cihazda `.env` içinde `GOOGLE_APPLICATION_CREDENTIALS` repo dışındaki Firebase servis hesabı dosyasını gösterir (proje `vita-band`, dosya izni 600). Dosya ve yolu repoya girmez; başka cihazda her geliştirici kendi kopyasını ve yolunu tanımlar.
   - `ENABLE_PUSH_WORKER` `.env`'de yoktur (kapalı). Gerçek gönderim testinde yalnızca test sunucusu sürecine verilir: `DB_NAME=ulgen_test PORT=3001 ENABLE_PUSH_WORKER=true npm start`. Açmadan önce `ulgen_test`'te `queued`/`sending` bildirim kalmadığı doğrulanmalı; test bitince worker kapalı yeniden başlatılır.
   - 2026-12-19: `manual_sos` + `safe_fall_test` (is_test) olayı gerçek Android telefona `ulgen_sos_sound_vibrate` kanalıyla ulaştı (yalnız olay sahibine, ilk denemede `sent`). §3'teki diğer maddeler bekliyor.
2. **E-posta sağlayıcısı:** Yok. Geliştirmede kodlar sunucu günlüğüne yazılıyor (`src/services/mail.service.js`).
3. **Hız sınırlama:** Şu uçlar için IP veya hesap bazlı sınır gerekli:
   - `/auth/login`, `/auth/forgot-password`, `/auth/verify-email/resend`;
   - devir başlatma ve kabul (`PUT /devices/:id/transfer`);
   - bağlantı olayı uçları.

   Destek talebinde yalnızca hesap başına günlük 20 sınırı var.
4. **Uçtan uca test:** ESP32 → BLE → Flutter → API zinciri gerçek donanımla hiç denenmedi.
5. **Firmware işleri (v4 ile büyük ölçüde çözüldü):**
   - BLE bonding (Just Works, şifreli, tek kayıtlı telefon) ve kalıcı E paketi kuyruğu + ACK firmware v4'te var.
   - `level` M paketinden kaldırıldı; backend v1.16'da opsiyonel, kalıcılık kuralıyla değerlendirir.
   - Cihaz kimliği: yayın adı hâlâ herkes için `GuardianBand`; Android'de `device_code` = `GB-` + BLE adresi (endpoint.md §3.4). Firmware'e seri numarası okuma karakteristiği eklenmesi önerilir.
   - Aktivite yuvası 6–8 (`soft_surface_drop`, `sudden_direction_change`, `safe_fall_test`) firmware'de yok; bu kodların eşikleri saklanır ama cihaz paketine girmez.
6. **Yönetim uçları yok:**
   - Destek talebi durumu ve `app_versions` şimdilik SQL ile güncelleniyor.
   - İleride bir yönetici rolü ve uçları gerekebilir.
7. **Hukuki teyit:** Hesap silme ve saklama politikası (endpoint.md §3.15) bir hukuk danışmanıyla teyit edilmeli.
8. **Kapsam dışı bırakılanlar** (istenirse sonraki adım):
   - beklenmedik BLE kesintisi için push;
   - takipçinin bağlantı geçmişini görmesi;
   - giriş yapamayan kullanıcı için kimliksiz destek talebi.
9. **Migration 014 ve 015:** 2026-12-19'da `setup_local.sh` ile `ulgen` ve `ulgen_test`'e uygulandı. Başka cihazda kurulumda betik eksikleri kendisi uygular. **015 olmadan v1.16 kodu çalıştırılmamalı.**
10. **Performans (QA L5/L7, kısmen çözüldü):** 300 bin ölçümlü bileklikte "son ölçüm", "son geçerli değerler" ve özet 0,5–3,4 sn'den birkaç ms'ye indi (sabit profil/bileklik kimliğiyle indeks ters taraması, `measurement.service.js` `newestRow`). Açık kalan: geçmiş listesinde `COUNT(*)` toplamı ve çok bileklikli kullanıcı kapsamı (ilk sayfa ~560 ms, profil kapsamı ~200 ms). Çözüm seçenekleri: `measurements.user_id` + `(user_id, measured_at)` indeksi (migration) veya toplamı yaklaşık/önbellekli vermek. QA L5/L7 bu yüzden kırmızıdır.
11. **Güvenlik notu:** MySQL root/sudo şifresi sohbette paylaşıldı; değiştirilmesi önerildi. Şifre hiçbir dosyaya yazılmadı.
12. **Bildirim uçlarındaki eksikler** (2026-12-19 incelemesi; geliştirilmedi): `GET /me/notifications` için okunmamış/tür/profil/tarih filtresi yok; okunmamış sayısı yok; toplu okundu işaretleme yok; silme/arşiv yok; bildirim görünümünde `is_test` ve Android `channel_id` yok (mobil QA kanalı API'den göremez); SOS için ayrı ses/titreşim tercihi yok.
13. **Sürüm kararı:** SOS kanal ayrımı bir davranış değişikliğidir ama mobil ekiple v1.16 olarak anlaşıldığı için sürüm 1.16.0'da bırakıldı. Sonraki değişiklikte 1.17.0'a geçilebilir.
14. **Test verisi notu:** `ulgen_test`'teki QA hesabı ve verisi `npm test` ile silinir (§5 "Güncel test ortamı"). `npm test` ve QA paketleri izole MySQL'de (3307) çalıştırılmalı.
15. **Sunucu açılışında eski olaylar:** Geri sayım işçisi açılışta süresi geçmiş `pending` kritik olayları `escalated` yapar ve bildirim kuyruğuna ekler. `ulgen_test` gibi eski test verisi olan bir veritabanıyla sunucu açmadan önce bekleyen kritik olaylar kontrol edilmeli (2026-12-19'da 7 eski test olayı bu yolla yükseldi; alıcılarında FCM token'ı olmadığı için gönderim olmadı, 25 eski queued kayıt elle `cancelled` yapıldı).

## 3. Push: Android/iOS kontrol listesi

**Adaptör ve uygulama sözleşmesi** (backend hazır, sağlayıcı taklidiyle test 25 doğrular)
- **Adaptör kaydı:** Adaptör, `push.worker.js` kayıt defterine sunucu tarafında bağlanır. HTTP isteği sağlayıcı seçemez. Kimlik bilgileri koda ya da sohbete yazılmaz.
- **Adaptör sözleşmesi:** `send({provider, platform, token, payload, signal, idempotencyKey, deliveryId})`. Adaptör AbortSignal'a uyar. Kesin geçici hata en çok 5 kez denenir; sonucu belirsiz gönderim tekrarlanmaz.
- **`payload.data` alanları** (string): `notification_id`, `event_id`, `profile_id`, `event_type`, `type`, `severity`, `delivery_stage`, `screen`, `route`.
  - Tıklama `event_detail` ekranını açar.
  - Uygulama `/api/v1/events/{event_id}` ile güncel yetkiyi doğrular.
- **Android:**
  - Öncelik: kritik high, uyarı normal; görünürlük private; etiket `event_ID`.
  - Uygulama 12 kanal oluşturur: `ulgen_{sos|alerts|warnings}_{sound|silent}_{vibrate|still}`. `manual_sos` → `sos`, diğer kritik → `alerts`, uyarı → `warnings` (endpoint.md §11).
- **iOS:**
  - Öncelik: kritik 10, uyarı 5; kategori `ULGEN_EVENT`; thread/collapse kimliği `event_ID`.
  - Ses `default` veya `null`. Titreşim APNs ile ayrıca garanti edilmez.
- **Teslim:** Sağlayıcının kabulü cihaza teslim anlamına gelmez. Cihaz tekrarları `notification_id` ile ayıklamalıdır.

**Gerçek cihazda yapılacaklar** (Android ve iOS için cihaz, OS ve uygulama sürümü, sağlayıcı mesaj kimliği ve sonucu kaydedin; ham token rapora konmaz)
- [x] Android: FCM adaptörü ve kimlik bilgisi (2026-12-19). [ ] Uygulamada 12 kanalın oluşturulması doğrulanmalı; iOS yok.
- [ ] SOS, Düşme, Kritik ve isteğe bağlı Uyarı bildirimleri: ön planda, arka planda ve uygulama kapalıyken. (SOS test bildirimi bir kez alındı: 2026-12-19, olay 212; hangi uygulama durumunda olduğu ve kanal kaydı ayrıca not edilmeli.)
- [ ] Bildirim izni verilmiş ve reddedilmiş durumlar; sessiz mod, ses ve titreşim tercihleri, sistem kanal ayarları.
- [ ] Tıklayınca doğru olay ekranına gitme: soğuk açılış, oturum süresi dolması, erişim iptali.
- [ ] Tekrar paketi, aşama yükselmesi, aynı hesap iki cihazda, çevrimdışı cihaz.
- [ ] Token yenilenmesi, yeniden kurulum, hesap değiştirme ve çıkış: eski kuşağın yanıtı yeni token'ı pasifleştirmemeli.
- [ ] Sağlayıcı hata sınıflandırması: payload hatası token'ı silmemeli.
- [ ] Gönderim sırasında erişim veya tercih iptali.

Kaynaklar: [Android bildirim kanalları](https://developer.android.com/develop/ui/views/notifications/channels), [Apple bildirim payload'u](https://developer.apple.com/documentation/usernotifications/generating-a-remote-notification).

## 4. Kullanıcı kararları

| Konu | Karar |
|---|---|
| Veri yolu | ESP32 → BLE → Flutter → API. Cihaz anahtarı yok; tüm istekler kullanıcı JWT'siyle |
| İvme birimi | m/s² (API, DB, firmware) |
| Hesap rolü | Sabit, kayıtta seçilir: `monitored` (veri sahibi) / `follower` (takip eden) |
| Takip izni | Profil bazlı. Mevcut izinler 008 ile yeniden onaysız taşındı. Eski `/users/:id/...` uçları izinli profillerin birleşimini gösterir |
| E-posta doğrulama | Zorunlu değil; hiçbir işlemi engellemez |
| Hesap silme | Şifre ile onaylanır. Kimlik anında anonimleşir; sağlık verisi `ACCOUNT_DATA_RETENTION_DAYS` (varsayılan 0) sonra kalıcı silinir |
| Sürüm kontrolü | `X-App-*` başlıklarını göndermeyen istemci etkilenmez. Sürüm sorgusu, destek talebi ve hesap silme eski sürümde de çalışır |
| Çalışma şekli | Adım adım ilerlenir; her adım sonunda rapor verilir. Rutin işlerde tekrar izin istenmez; kapsamı kullanıcı verir. Commit yalnızca istenince yapılır |

## 5. Ortam

- **Güncel cihaz:** Linux, proje `/home/yakup/Desktop/yakup/dersler/IOT/Proje/vita_band_backend`, MySQL 8.0.46, Node 20.
  - Önceki cihazlar: macOS (MySQL 9.4) ve başka bir Linux.
- **Diğer projeler:**
  - ESP32 firmware: `~/Documents/PlatformIO/Projects/esp32_project/src/main.cpp` (Wi-Fi yok, yalnızca BLE). Aynı dosyanın kopyası depoda `Firmware/main.cpp` (v4, "v4-ble-eslesme").
  - Flutter uygulaması bu depoda değil.
- **Veritabanları:** `ulgen` (uygulama) ve `ulgen_test` (testler; her test çalışmasında boşaltılır). Uygulama hesabı `ulgen_app`, bilgileri `.env` içinde.
- **Yedekler:** `~/ulgen_yedek/` (`setup_local.sh` her migration'dan önce otomatik alır). Bu cihazdaki son yedekler:
  - 011: `*_20261203_180013/180014.sql`
  - 012: `*_20261203_182455.sql`
  - 013: `*_20261203_184521/184522.sql`
- **İzole test MySQL'i:** Gerçek veritabanlarına dokunmadan migration denemek için kullanılır:

  ```bash
  mysqld --no-defaults --initialize-insecure --datadir=<geçici dizin>
  mysqld --no-defaults --datadir=<geçici dizin> --port=3307 --socket=<kısa yol>.sock --mysqlx=OFF --default-time-zone=+00:00
  ```

  Sonra `schema.sql` ve `003…` dosyaları uygulanır, `ulgen_app` kullanıcısı açılır ve testler `DB_PORT=3307 DB_NAME=<ad>_test …` ile çalıştırılır.
  - QA paketleri (`tests/qa/`) bu örneği bekler: `127.0.0.1:3307`, root soketi `QA_MYSQL_SOCKET` (varsayılan `/tmp/claude-1000/u3307.sock`), uygulama kullanıcısı `ulgen_app` / `QA_DB_PASSWORD` (varsayılan `testpass`, yalnızca bu atılabilir örnek için). `bash tests/qa/reset-db.sh qa_<alan>_test` veritabanını `schema.sql` + `003`–`015` ile kurar; 3306'ya bağlanmayı reddeder.
  - Socket yolu 107 karakteri aşmamalıdır.
  - İş bitince veri dizini silinir.
- **Güncel test ortamı (2026-12-19, devir notu):**
  - İş bırakılırken tüm sunucular (3000, 3001), trycloudflare tünelleri ve izole MySQL (3307) kapatıldı. Hiçbir arka plan süreci çalışmıyor.
  - Test sunucusu: `DB_NAME=ulgen_test PORT=3001 npm start` (gerçek `ulgen` sunucusu 3000'de `npm start`). `.env`'deki değerleri süreç ortamı ezer; `.env` değiştirilmez.
  - Uzaktan erişim: `cloudflared` kurulu (2026.12.2). `cloudflared tunnel --url http://localhost:3001` her çalıştırmada yeni bir `https://….trycloudflare.com` adresi verir; mobil base URL `<adres>/api/v1`. Eski adresler artık geçersizdir. Tünel açıkken API internete açıktır; gerçek `ulgen` (3000) için tünel açılmamalı.
  - `ulgen_test` içeriği: 3 Aralık otomatik test fikstürleri (44 kullanıcı) + mobil QA hesabı `qa.mobil.1219@example.com` (user 250; şifre ekipte, repoya yazılmaz), profil 221, test bilekliği 173 (`QA-FCM-TEST-250-01`), FCM token kaydı 52, test SOS olayı 212 (`is_test`, `escalated`, açık bırakıldı; `PUT /me/events/212` `{"action":"resolve"}` ile kapatılabilir). Kuyrukta `queued`/`sending` bildirim yok.
  - `ulgen_test` üzerinde `npm test` çalıştırılırsa bu QA verisi silinir. Testler için izole MySQL kullanılır (aşağıda); `tests/qa/reset-db.sh qa_<ad>_test` ile kurulup `DB_HOST=127.0.0.1 DB_PORT=3307 DB_NAME=qa_<ad>_test DB_USER=ulgen_app DB_PASSWORD=testpass npm test` ile çalıştırılır.
- **Cihazlar arası aktarım (2026-12-03):**
  - Kaynak kod GitHub'dan gelir. Özel paket (`vitaband-OZEL-aktarim.zip`) gerçek `.env`, veritabanı yedeği ve yüklenen dosyaları içerir; GitHub'a yüklenmez ve yalnızca güvenilir kanaldan aktarılır.
  - Bu cihaza aktarımda `.env` birebir aynıydı. Dökümde yalnızca DB ekibinin örnek verisi vardı; yüklenmedi, migration ile ilerlendi. 5 sahipsiz test fotoğrafı kopyalanmadı.

## 6. Adım notları (tasarım kararları)

**v1.2 temel**
- Firmware incelemesine göre şunlar belirlendi:
  - BLE CSV paketi `hr,spo2,gsrDelta,fall,level`; `-1` → `null` + geçerlilik bayrağı.
  - ACT 0–8 aktivite kodları.
  - Ayar protokolü: BEGIN/ACT/HR/O2/GS/F1/F2/COMMIT.
  - `fall=1` 8 sn sürer; telefon olayı yükselen kenarda bir kez gönderir.
- Ölçüm ve olay zamanını telefon damgalar (ESP32'de RTC yok).

**1 — Oturum:**
- Refresh token rotasyonu yapılır; tekrar kullanılan token oturum ailesini kapatır.
- JWT `tv` (token sürümü) ve `fid` (oturum ailesi) taşır.
- Şifre sıfırlama tüm oturumları kapatır ve push token'larını pasifler.
- Kilit sırası her yerde `users` → diğer tablolar.
- Zamanlama sızıntısına karşı sahte bcrypt kullanılır.

**2 — Profiller:**
- Hesap başına en fazla 5 profil; silme yumuşaktır.
- Fotoğraf (multer 2.5.0, en fazla 2 MB) türü içerikten tespit edilir. Dosya statik sunulmaz, yalnızca Bearer token ile okunur.

**3 — Eşleştirme:**
- Sahiplik dönemi modeli: başka hesaba devirde eski cihaz satırı emekliye ayrılır, yeni satır açılır (database/README §3.2).
- Devir kodu HMAC ile saklanır; 5 deneme hakkı ve 24 saat geçerlilik vardır.

**4–5 — Ölçüm:**
- İki uç vardır: v1.2 ucu (tümü ya da hiçbiri) ve `/measurements/batch` (kısmi başarı). İkisi aynı çekirdeği paylaşır.
- Bilinmeyen değer uydurulmaz.
- Aynı `sample_id` aynı veriyle gelirse `duplicate`, farklı veriyle gelirse `conflict` ya da `failed` olur.

**6 — Profil izni:**
- Her okumada izin veritabanında `EXISTS` ile kontrol edilir; izin JWT'ye gömülmez.
- Ölçümün profili kayıt anında sabitlenir.

**7 — Profil eşikleri:**
- Sürüm profil başına tutulur.
- Başarı yalnızca READY→OK ile oluşur; heartbeat onay üretemez.
- Aktivite değişirse eski onay geçersiz olur.

**8 — Olaylar:**
- Uyarı ve kritik aynı olay kimliğinde ilerler; tek geri sayım çalışır.
- Koşulun normale dönmesi ile kullanıcının kapatması ayrı tutulur.
- Kalıcı tekrar anahtarları vardır ve binary karşılaştırılır.
- Deadline geçmiş kritik olay iptal edilemez.

**9 — Takip:**
- N:M takip desteklenir. `profile_ids` ile atomik çoklu davet yapılabilir.
- Yanıtlar `private, no-store` ve `Vary: Authorization` taşır.

**10 — Push:**
- Bildirim kategorileri: sos, fall, critical, warning.
- Her kurulum için ayrı teslim kaydı tutulur. Token kuşakları vardır; geçersiz token temizlenir.
- Belirsiz gönderim tekrarlanmaz.
- İşçi varsayılan olarak kapalıdır.

**11 — Bağlantı durumu:**
- `POST /me/devices/:id/status` anlık durumu ve idempotent BLE olaylarını alır.
- `ble_status` (`unknown`/`connected`/`stale` 3 dk/`disconnected`) ile `transfer_status` (`none`/`active` 2 dk/`idle`) ayrıdır.
- Geç gelen eski olay güncel durumu ezmez.
- `offline_duration_ms` pencere fonksiyonuyla hesaplanır.

**12 — Hesap, sürüm, destek:**
- `DELETE /users/me` şifre ister ve tek transaction'da anonimleştirir.
  - Kapsadığı işler: oturumlar, erişimler, push, açık olaylar, profiller, bileklikler, acil kişiler.
  - Kalıcı temizliği `workers/account.purge.js` parça parça yapar.
  - Silinen hesabın e-postası rastgele ek taşır; böylece önceden kaydedilip silme engellenemez.
- `GET /app/version` ve `checkAppVersion` ara katmanı: minimum sürümün altında 426 `APP_UPDATE_REQUIRED` döner.
- Destek talebi hata kodu ve uygulama sürümü taşır; sürüm `X-App-Version` başlığından da alınabilir.

**v1.15 QA turu (Adım 13)**
- 6 Sonnet alt ajanı uçları endpoint.md'ye karşı alan alan test etti (`tests/qa/endpoints/`, 629 vaka). Her paket kendi izole veritabanında çalışır: `bash tests/qa/reset-db.sh qa_ep_<alan>_test` ve `QA_DB=qa_ep_<alan>_test node tests/qa/endpoints/<dosya>.test.mjs`.
- Kod düzeltmeleri:
  - Tüm 422'ler `details[].field` taşır (`fieldError` yardımcısı): acil kişi, push token, olay `action`/`measurement_sample_id`, erişim daveti.
  - Giriş eksik alan: 400 → 422 + details.
  - Acil kişi `phone_number` E.164 doğrulanır.
  - Ölçüm geçmişi: taşan sayfa 400 (önce 500), tarih filtresi `parseQueryDate` (30 Şubat ve saat dilimsiz tarih-saat 400).
  - Profilsiz hesapta `GET /me/fall-thresholds/:code` güncel tek sayacı döndürür.
  - Profil adı/açıklaması, kayıt `full_name` ve acil kişi adı Unicode kod noktası sayar; eşleşmemiş surrogate 422.
  - `/status` ve `/heartbeat` dizi gövdeyi 400 ile reddeder; `event_id` kırpılmaz.
  - `GET /me/device-config/:code` mesajı sözleşmeyle eşitlendi.
- Önceki QA turunun (rate limit nedeniyle doğrulanmadan kalan) paketleri çalıştırıldı; bulunan ek sorunlar:
  - **Kritik — kimliksiz DoS:** Eşleşmemiş surrogate içeren şifre bcryptjs içinde V8'i çökertiyordu (`POST /auth/login` tek istekle süreci düşürüyordu). `utils/password.js` artık bcrypt'e yalnızca düzgün metin verir.
  - **Güvenlik:**
    - Canlı ortamda `JWT_SECRET` yoksa koddaki sabit sır kullanılıyordu; artık başlatma durur.
    - `exp`, `tv` veya `fid` içermeyen ya da yalnız `sub` taşıyan token kabul ediliyordu; artık 401.
    - 72 bayttan uzun şifre bcrypt kesmesiyle eşleşiyordu; artık 401.
    - `users.email` ve `device_transfers.to_email` aksan duyarsızdı (`josé@` ile `jose@` hesabına giriş); 014 ile `as_ci`.
  - Deadlock: `withTransaction` `ER_LOCK_DEADLOCK`'ta işlemi en fazla 5 kez yeniden dener (eşzamanlı kayıt/profil/eşik 409'ları). Kayıtta kök neden de giderildi: yeni kullanıcı için `auth_tokens` boş aralık `UPDATE`'i (gap lock) atlanır.
  - Okuma performansı: son ölçüm/son geçerli değer/özet sorguları kullanıcının tüm ölçümlerini sıralamak yerine bileklik veya profil indeksini ters tarar (300 bin satırda 3,4 sn → birkaç ms).
  - Erişim iptali koşullu güncellemeyle yapılır: sahip ve izleyici aynı anda iptal ederse biri 200, diğeri 409 alır (önce ikisi de 200).
  - Acil kişi: `priority` ve `phone_number` tür zorlaması kaldırıldı (`"2"`, `true`, `[2]` 422); numara değişince `phone_verified_at` sıfırlanır (önce CHECK ihlali 422 veriyordu).
  - `event_key` kırpılmaz (boşluklu anahtar 422); yalnız tarihli `end_date` günün tamamını kapsar; ölçüm geçmişinde boş tarih parametresi 400.
  - Biçimsiz refresh token 422 yerine 401 (bilinmeyen token gibi).
  - Fotoğraf: türün en küçük başlığından kısa (kesik) dosya 422. Dosya sonu bilinçli olarak denetlenmez (bazı telefon JPEG'leri EOI sonrasına veri yazar).
  - Tüm `/api/v1` yanıtları varsayılan `private, no-store` (gövde ayrıştırma hataları dahil).
- Migration 014: `devices.last_seen_at` `DATETIME(3)`; `measurements.sample_id`, `users.email`, `device_transfers.to_email` `utf8mb4_0900_as_ci`.
- Doküman: şifre sınırı 72 bayt; genel sayfalama kuralı (sınıra çekme, taşan sayfa 400); §1 `/profiles` yetki satırı §14 ile uyumlu; başkasının kişi/token/bildirim kaydı 403; `platform` büyük/küçük harf duyarsız, `+build` 1–9 rakam.

**14 — Firmware v4 uyumu (v1.16):**
- Kaynak: firmware v4 (`Firmware/main.cpp`). Protokol değiştirilmedi; backend firmware'e uyarlandı.
- Düşme eşikleri: firmware 7 yuva taşır (ACT 0–5 ve 255 = genel). Yeni kod `general` (migration 015 CHECK'leri genişletir, mevcut her kullanıcı/profil için varsayılan `general` satırı ekler; eski satırlara dokunmaz). Liste 10 satır.
- Varsayılanlar ve aralıklar firmware'le aynı: freefall 5.5 (0.5–8), impact aktiviteye göre 18–24 (10–60, impact > freefall+5), std 1.4 (0.1–5), quiet 5000 ms (300–10000).
- Cihaz paketi: `BEGIN,<v>`, HR, O2, GS, 7×F1, 7×F2, `COMMIT` (ACT komutu yok). Paket seçili aktiviteden bağımsızdır; geçersiz satır 409 (`fall_thresholds.<kod>.<alan>`).
- Aktiviteyi cihaz algılar: heartbeat/CFG_OK aktiviteyi değiştirmez, sync onayı yalnızca `config_version`'a bağlı. Profil `activity_id` 0–8 veya 255.
- Ölçüm: `level` opsiyonel. `level` yoksa kritik eşik aşımı ≥5 sn kesintisiz (paket arası ≤2,5 sn) sürerse critical, yoksa warning. `fall_candidate` yalnızca saklanır, olay açmaz; düşme olayı `E,FALL` → `POST …/events` ile gelir.
- Olay: telefon `activity_code` opsiyonel (255 → null). Telefonun fall ve manual_sos bildirimleri ayrıktır: gecikmeli (kuyruktan gelen) E,FALL daha yeni gözleme rağmen açılır; kapatılan fall olayından sonra yeni düşme yeni olay açar.
- Migration 015 izole MySQL'de mevcut veriyle denendi: yalnız `general` satırları eklendi, eski satırlar ve sürümler değişmedi.

**14 ek — SOS Android kanalı ve gerçek cihaz FCM testi (2026-12-19, v1.16):**
- `src/services/push.payload.js`: `android.channel_id` grubu `manual_sos` → `sos`, diğer kritik → `alerts`, uyarı → `warnings`. Ses/titreşim son eki ve payload'ın diğer alanları değişmedi. Toplam 12 kanal (endpoint.md §11, `FCM_MOBIL_ENTEGRASYON_REHBERI.md` §4).
- Testler: `tests/fcm.transport.test.js` (veritabanısız; SOS dört tercih kombinasyonu, kritik/uyarı türleri, kanal dışı alanların değişmediği), `tests/api.test.js` grup 25 (SOS kanalı, kritik düşme/nabız alerts, `safe_fall_test` yalnız sahibine). İzole MySQL'de 29/29, sözleşme 26/0, QA events/notifications 113/113, events/events 71/71, endpoints/events 86/86.
- endpoint.md §7.1 alıcı ifadesi §11 ile tutarlı hâle getirildi (sahip + kabul edilmiş takipçi; test olayında yalnız sahip; acil kişi kaydı bildirim almaz).
- Gerçek cihaz testi: `ulgen_test`, 3001 test sunucusu yalnız süreç ortamında `ENABLE_PUSH_WORKER=true`. User 250 ile `POST /me/devices/173/events` (`manual_sos`, `safe_fall_test`) → 201, `is_test=true`, `escalated`; tek bildirim (user 250, "TEST: SOS Çağrısı") FCM'e ilk denemede `sent`, telefonda alındı. Takipçi/acil kişi bildirimi 0. Test sonrası worker kapalı yeniden başlatıldı, kuyruk boş.

## 7. Sürüm geçmişi (API)

| Sürüm | Değişiklik |
|---|---|
| 1.16 | Firmware v4 uyumu: `general` düşme yuvası (015), 7 yuvalı BLE paketi (ACT yok), yeni eşik aralıkları ve varsayılanlar, `level` opsiyonel + 5 sn kalıcılık kuralı, `fall_candidate` olay açmaz, telefon olayında `activity_code` opsiyonel, telefon fall ayrık olay, sync aktiviteden bağımsız; Android SOS kanalı `ulgen_sos_*` (2026-12-19) |
| 1.15 | QA düzeltmeleri: surrogate şifre çökmesi (DoS) kapatıldı; JWT claim'leri zorunlu, canlıda `JWT_SECRET` zorunlu; >72 bayt şifre 401; e-posta aksan duyarlı (014); deadlock yeniden deneme; 422 yanıtlarında her zaman `details`; giriş eksik alan 422; `phone_number` E.164; ölçüm geçmişinde tarih/sayfa doğrulaması; `last_seen_at` milisaniye, `sample_id` aksan duyarlı (014); karakter sayımı kod noktası; dizi gövde 400 |
| 1.14 | `DELETE /users/me` ve kişisel veri politikası; `GET /app/version` ve `X-App-*` sürüm kontrolü (426); `POST/GET /support/tickets`; yeni hata kodları `APP_UPDATE_REQUIRED` (426) ve `TOO_MANY_REQUESTS` (429) |
| 1.13 | `POST/GET /me/devices/:id/status`, `GET /me/devices/:id/connection-events`; cihaz nesnelerine `connection` eklendi; heartbeat `last_status_at` alanını tazeler |
| 1.12 | Push kategorileri, `GET/PUT /me/notification-preferences`, teslim ve deneme takibi, Android/iOS payload sözleşmesi |
| 1.11 | `POST /users/:id/access`, `PUT/DELETE /access/:id`, çoklu `profile_ids`; no-store önbellek kuralı |
| 1.10 | Olay `severity`, `description`, koşul tarihleri; `GET /events/:id`, `GET /profiles/:id/events`, filtreler |
| 1.9 | `GET/PUT /profiles/:id/thresholds`, `GET /profiles/:id/device-config`, `POST /profiles/:id/thresholds/sync` |
| 1.8 | Profil okumaları (`/profiles/:id/measurements…`, `/summary`); profil bazlı davet |
| 1.7 | Ölçümde `fall_detected`, `impact_g`; opsiyonel eski alanlar okunur ve yazılır |
| 1.6 | `POST /measurements/batch` |
| 1.5 | `POST/DELETE /profiles/:id/devices`, `PUT /devices/:id/transfer` |
| 1.4 | `/profiles` ve profil fotoğrafı |
| 1.3 | Roller, `/auth/refresh`, `/auth/logout`, e-posta doğrulama, şifre sıfırlama |
| 1.2 | Cihaz anahtarı kaldırıldı (JWT + sahiplik), `/me` yolları, BLE alanları, uyarı/kritik eşikler (m/s²), `manual_sos`, toplu ölçüm |
