# Android/iOS push doğrulaması — Adım 10

Durum: sağlayıcı seçilmedi; gerçek teslim testleri bekliyor. Backend test grubu 25, sağlayıcı taklidiyle mesaj sözleşmesini ve hata yollarını doğrular.

## Adaptör ve uygulama sözleşmesi

- Sağlayıcı adaptörü `src/workers/push.worker.js` içindeki kayıt defterine sunucu tarafında bağlanır. HTTP isteği sağlayıcı seçimi/yürütülebilir kod belirleyemez. Kimlik bilgileri kaynak koduna veya sohbete yazılmaz.
- `payload.data` string alanları: notification_id, event_id, profile_id, event_type, type, severity, delivery_stage, screen, route. Tıklama event_detail ekranını açar; uygulama `/api/v1/events/{event_id}` ile güncel yetkiyi doğrular. İzin iptal edilmişse detay göstermez.
- Android: kritik high, uyarı normal; private görünürlük, event_ID etiketi. Uygulama 8 kanalı oluşturur: `ulgen_{alerts|warnings}_{sound|silent}_{vibrate|still}`. Kullanıcının sistem kanal ayarları üstün gelir.
- iOS: alert türü, kritik priority 10 / uyarı 5; ULGEN_EVENT kategorisi, event_ID thread/collapse kimliği; sound default veya null. vibration_enabled uygulama niyetidir; iOS titreşimini APNs alanıyla bağımsız garanti etmez.
- Sağlayıcı kabulü cihaz teslimi değildir. notification_id cihazda kalıcı tekrar kontrolü için kullanılır; olay aşamaları aynı olay altında güncellenir. Çökme/zaman aşımında sonucu belirsiz gönderim otomatik tekrarlanmaz.

## Gerçek cihazda yapılacaklar

Aşağıdaki maddeler henüz çalıştırılmadı. Android ve iOS için cihaz/OS/uygulama sürümü, sağlayıcı mesaj kimliği ve gözlenen sonucu kaydedin; ham tokenları rapora koymayın.

- [ ] Sağlayıcı adaptörü, kimlik bilgileri, Android kanalları ve iOS bildirim yetkileri kurulumu.
- [ ] SOS, Düşme, Kritik ve isteğe bağlı Uyarı: ön planda, arka planda, uygulama kapalıyken teslim ve gösterim.
- [ ] İzin verilmiş/reddedilmiş sistem bildirimi, sessiz mod, ses/titreşim tercihleri ve sistem kanal ayarları.
- [ ] Tıklamayla doğru olay/profil detayına gitme; soğuk açılış, oturum süresi dolması ve erişim iptali.
- [ ] Aynı olay tekrar paketi, aşama yükselmesi, iki cihazda aynı hesap ve çevrimdışı cihazın süre dolunca açılması.
- [ ] Token yenilenmesi, yeniden kurulum, hesap değiştirme, çıkış; eski kuşağın cevabı yeni tokenı pasifleştirmemeli.
- [ ] Sağlayıcının kesin geçici/permanent hatası ve geçersiz token cevabı gerçek adaptörle doğru sınıflandırılmalı; payload hatası tokenı silmemeli.
- [ ] Gönderim sırasında erişim/tercih iptali; sağlayıcının önceden kabul ettiği mesajın geri çağrılamadığı sınır kaydedilmeli.

Resmî platform başvuruları: [Android bildirim kanalları](https://developer.android.com/develop/ui/views/notifications/channels), [Apple bildirim payload'u](https://developer.apple.com/documentation/usernotifications/generating-a-remote-notification).
