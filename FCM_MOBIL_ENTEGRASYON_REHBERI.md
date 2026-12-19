# ÜLGEN FCM – Mobil Entegrasyon Rehberi

Bu belge, Flutter uygulaması ile ÜLGEN Backend API v1.16 arasındaki push bildirim sözleşmesidir.

## 1. Genel akış

1. Flutter Firebase Messaging ile cihaz FCM token'ını alır.
2. Kullanıcı oturum açtıktan sonra token'ı `POST /api/v1/me/push-tokens` ile kaydeder.
3. Backend olayı ve alıcıları kontrol ederek bildirim kuyruğu oluşturur.
4. FCM worker, aktif Android token'larına bildirimi gönderir.
5. Çıkışta uygulama token kaydını `DELETE /api/v1/me/push-tokens/:id` ile pasifleştirir.

Firebase service-account JSON dosyası yalnızca backend sunucusunda tutulur; Flutter uygulamasına veya GitHub'a eklenmez.

## 2. FCM token kaydı

### `POST /api/v1/me/push-tokens`

JWT gerekir. İstek gövdesi:

```json
{
  "provider": "fcm",
  "platform": "android",
  "installation_id": "APP-INSTALLATION-001",
  "token": "FCM_DEVICE_TOKEN"
}
```

`installation_id` bileklik kimliği değildir; uygulamanın telefondaki kurulum kimliğidir.
Mobil taraf, başarılı yanıttaki `id` değerini logout için saklamalıdır.

### `DELETE /api/v1/me/push-tokens/:id`

Logout sırasında çağrılır ve token'ı fiziksel olarak silmek yerine pasifleştirir. İnternet yoksa istek yerel kuyruğa alınarak daha sonra yeniden denenebilir.

## 3. Bildirim payload sözleşmesi

FCM mesajı Android için `notification` ve `data` alanlarını birlikte taşır. FCM `data` değerleri mobilde String olarak okunmalıdır.

```json
{
  "notification": {
    "title": "Acil Durum Uyarısı",
    "body": "Acil durum algılandı."
  },
  "data": {
    "notification_id": "100",
    "event_id": "25",
    "profile_id": "12",
    "event_type": "manual_sos",
    "type": "sos",
    "severity": "critical",
    "delivery_stage": "emergency",
    "screen": "event_detail",
    "route": "/events/25"
  },
  "android": {
    "priority": "high",
    "channel_id": "ulgen_sos_sound_vibrate",
    "tag": "event_25",
    "visibility": "private"
  }
}
```

### Alanların anlamı

| Alan | Tip | Açıklama |
|---|---|---|
| `notification_id` | string | Backend bildirim kaydı |
| `event_id` | string | ÜLGEN olay kaydı |
| `profile_id` | string | İlgili profil; yoksa boş string |
| `event_type` | string | `manual_sos`, `fall`, `high_heart_rate` vb. |
| `type` | string | `sos`, `fall`, `critical` veya `warning` |
| `severity` | string | `critical` veya `warning` |
| `delivery_stage` | string | `countdown`, `emergency` veya `warning` |
| `screen` | string | Flutter'da açılacak ekran: `event_detail` |
| `route` | string | Örn. `/events/25` |

Mobil uygulama bildirime dokunulduğunda `screen`, `route`, `event_id` ve `profile_id` ile ilgili olay ekranını açmalıdır.

## 4. Android kanal kimlikleri

Kanal kalıbı: `ulgen_<grup>_<sound|silent>_<vibrate|still>`

| Olay | Kanal grubu |
|---|---|
| `event_type = manual_sos` | `sos` |
| Kritik düşme, nabız ve SpO₂ (geri sayım ve acil aşamaları) | `alerts` |
| Uyarı seviyesindeki olaylar (`severity = warning`) | `warnings` |

Backend aşağıdaki 12 sabit kanal kimliğini kullanır:

```text
ulgen_sos_sound_vibrate
ulgen_sos_sound_still
ulgen_sos_silent_vibrate
ulgen_sos_silent_still
ulgen_alerts_sound_vibrate
ulgen_alerts_sound_still
ulgen_alerts_silent_vibrate
ulgen_alerts_silent_still
ulgen_warnings_sound_vibrate
ulgen_warnings_sound_still
ulgen_warnings_silent_vibrate
ulgen_warnings_silent_still
```

- `sound` / `silent` ve `vibrate` / `still` bölümleri alıcının bildirim tercihlerinden (`sound_enabled`, `vibration_enabled`) üretilir. Ayrı bir SOS tercihi yoktur; SOS da aynı ses/titreşim tercihlerini kullanır.
- Test olayları (`is_test = true`, `safe_fall_test`) kanal grubunu değiştirmez; yalnızca olay sahibine gönderilir (§5).
- Mobil uygulama 12 kanalın tamamını aynı kimliklerle önceden oluşturmalıdır. Kanal oluşturulduktan sonra Android ses/titreşim özelliklerini değiştirmediği için kanal kimlikleri değiştirilmemelidir.
- v1.16 öncesinde SOS bildirimleri `ulgen_alerts_*` kanallarını kullanıyordu. Payload'daki diğer alanlar değişmedi; yalnızca `channel_id` eşleşmesi güncellendi.

## 5. Alıcı ve olay kuralları

- Olay sahibi kendi SOS/FALL bildirimini alabilir.
- Takipçiler yalnızca kabul edilmiş ve iptal edilmemiş erişim ilişkisi varsa alıcı olur.
- Acil kişi kaydı tek başına sağlık verisi erişimi veya bildirim yetkisi oluşturmaz.
- Countdown ve test olayları yalnızca olay sahibine gönderilir.
- `manual_sos` en yüksek öncelikli olaydır.
- Bildirim gönderim durumu (`queued`, `sent`, `failed`, `cancelled`) olayın `escalated` durumundan ayrıdır.

## 6. Token yaşam döngüsü

- Aynı `provider + installation_id` tekrar gönderilirse mevcut kurulum güncellenir.
- Başka bir hesabın aktif kurulumunu devralmak için mevcut token doğrulaması gerekir; aksi durumda API `409` döndürebilir.
- FCM geçersiz token bildirirse backend token'ı pasifleştirir ve ham token'ı loglamaz.
- Ağ/zaman aşımı hatalarında mobil veya worker tekrar deneme yapabilir; ham token loglara yazılmaz.
- Logout isteği başarısız olursa mobil uygulama bunu yerel kuyrukta saklayıp daha sonra tekrar denemelidir.

## 7. Mobil uygulama davranışı

- Foreground bildirimi için uygulama kendi UI uyarısını gösterebilir.
- Background/terminated durumda FCM `notification` alanı sistem bildirimini gösterir.
- Bildirime tıklanınca `data` alanındaki `route` ve kimliklerle olay ayrıntısı açılır.
- Aynı `event_id` için `tag` değeri `event_<event_id>` biçimindedir; uygulama aynı olayı tek olay olarak göstermelidir.

## 8. Kapsam notu

Mevcut FCM transport Android gönderimini destekler. iOS için APNs/FCM transport ayrıca etkinleştirilmelidir.
Bu belge FCM bildirim sözleşmesini kapsar; BLE ölçüm ve `E,SOS`/`E,FALL` olay eşlemesi ayrı mobil-backend sözleşmesinde ele alınır.

## 9. Yerel test

Backend `.env` içinde service-account yolu tanımlı olmalı:

```env
GOOGLE_APPLICATION_CREDENTIALS=/Users/<kullanıcı>/.secrets/ulgen-firebase.json
ENABLE_PUSH_WORKER=true
```

Firebase özel anahtarı repoya commit edilmemelidir. Gerçek bildirim testi için önce Flutter token'ı kaydedilmeli, ardından test olayı oluşturulmalıdır.
