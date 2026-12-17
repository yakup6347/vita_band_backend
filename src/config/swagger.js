// OpenAPI 3.0 tanımı. Ayrıntılı alan kuralları ve örnekler için endpoint.md (v1.16) esas alınır.
import { FALL_ACTIVITY_CODES } from '../constants/index.js';

const bearer = [{ bearerAuth: [] }];
const ok = (description) => ({ description, content: { 'application/json': { schema: { $ref: '#/components/schemas/SuccessResponse' } } } });
const err = { description: 'Hata cevabı', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } };
const pathParam = (name, description, example = '1', extra = {}) => ({
  name,
  in: 'path',
  required: true,
  description,
  schema: { type: 'string', example, ...extra },
});
const query = (name, schema, description) => ({ name, in: 'query', required: false, schema, description });
const pagination = [query('page', { type: 'integer', minimum: 1, default: 1 }), query('limit', { type: 'integer', minimum: 1, maximum: 100, default: 20 })];
const activityParam = pathParam('activityCode', 'Aktivite kodu (general = firmware 255 yuvası)', 'slow_walk', { enum: FALL_ACTIVITY_CODES });

const measurementItemExample = {
  sample_id: '6f1c2a7e-2b9d-4c51-9b7e-0f3a1d2c4b5e',
  measured_at: '2026-12-02T12:30:15.250Z',
  activity_code: 'slow_walk',
  config_version: 3,
  heart_rate_bpm: 78,
  heart_rate_valid: true,
  spo2_percent: 98,
  spo2_valid: true,
  gsr_change_pct: 12,
  gsr_baseline_valid: true,
  fall_candidate: false,
  severity_level: 0,
  fall_detected: false,
  impact_g: 1.25,
  gsr_raw: 1500,
  gsr_valid: true,
  stress_index: 22.5,
  stress_valid: true,
  movement: 'walk',
  wear_detected: true,
};

// [method, path, tag, summary, { params, body, status, auth }]
const ENDPOINTS = [
  ['get', '/health', 'Sistem', 'Servis sağlık kontrolü', { auth: false }],
  ['post', '/auth/register', 'Kimlik', 'Kullanıcı kaydı (role: monitored | follower)', { auth: false, status: 201, body: { full_name: 'Meryem Kılınç', email: 'meryem@example.com', password: 'StrongPassword123', role: 'monitored' } }],
  ['post', '/auth/login', 'Kimlik', 'Giriş: erişim + refresh token, rol bilgisi (eksik alan 422 + details)', { auth: false, body: { email: 'meryem@example.com', password: 'StrongPassword123' } }],
  ['post', '/auth/refresh', 'Kimlik', 'Oturumu yenile (refresh token rotasyonu)', { auth: false, body: { refresh_token: 'REFRESH_TOKEN' } }],
  ['post', '/auth/logout', 'Kimlik', 'Oturumu (veya tüm oturumları) sonlandır', { auth: false, body: { refresh_token: 'REFRESH_TOKEN', all_sessions: false } }],
  ['post', '/auth/verify-email', 'Kimlik', 'E-posta doğrulama kodunu onayla', { auth: false, body: { token: 'EPOSTADAKI_KOD' } }],
  ['post', '/auth/verify-email/resend', 'Kimlik', 'Doğrulama e-postasını yeniden gönder', { auth: false, body: { email: 'meryem@example.com' } }],
  ['post', '/auth/forgot-password', 'Kimlik', 'Şifre sıfırlama e-postası iste', { auth: false, body: { email: 'meryem@example.com' } }],
  ['post', '/auth/reset-password', 'Kimlik', 'Kod ile yeni şifre belirle (tüm oturumlar kapanır)', { auth: false, body: { token: 'EPOSTADAKI_KOD', new_password: 'YeniSifre456' } }],
  ['get', '/me', 'Kimlik', 'Oturumdaki kullanıcı (rol dahil)'],
  ['get', '/users/me', 'Kimlik', 'GET /me ile aynı (geriye dönük uyumluluk)'],
  ['delete', '/users/me', 'Hesap', 'Hesabı sil (şifre ile; kimlik anonimleşir, erişimler ve push tokenları kapanır, sağlık verisi temizlenir)', { body: { password: 'StrongPassword123' } }],
  ['get', '/app/version', 'Uygulama', 'Minimum desteklenen / en güncel uygulama sürümü', { auth: false, params: [query('platform', { type: 'string', enum: ['android', 'ios'] }, 'Zorunlu'), query('version', { type: 'string', example: '1.2.3+45' }, 'Uygulamanın sürümü (opsiyonel)')] }],
  ['post', '/support/tickets', 'Destek', 'Destek talebi oluştur (teknik hata kodu ve uygulama sürümü eklenebilir)', { status: 201, body: { category: 'bug', subject: 'Bileklik bağlantısı kopuyor', message: 'Yürüyüş sırasında bağlantı sık sık kopuyor.', error_code: 'BLE_GATT_133', app_version: '1.2.3+45', platform: 'android', os_version: 'Android 14', device_model: 'Pixel 7' } }],
  ['get', '/support/tickets', 'Destek', 'Kendi destek taleplerim', { params: [...pagination, query('status', { type: 'string', enum: ['open', 'in_progress', 'resolved', 'closed'] })] }],
  ['get', '/support/tickets/{id}', 'Destek', 'Destek talebi detayı', { params: [pathParam('id', 'Talep kimliği')] }],

  ['get', '/me/devices', 'Cihaz', 'Cihazları listele', { params: [query('include_inactive', { type: 'boolean' }, 'Pasif cihazlar da listelensin')] }],
  ['post', '/me/devices', 'Cihaz', 'Cihaz ekle (aynı kullanıcının pasif cihazı yeniden aktifleşir)', { status: 201, body: { device_code: 'GB-24A160B3C4D5', name: 'Ülgen Akıllı Bileklik', firmware_version: '1.0.0' } }],
  ['delete', '/me/devices/{deviceId}', 'Cihaz', 'Cihazı pasifleştir', { params: [pathParam('deviceId', 'Cihaz kimliği')] }],
  ['post', '/me/devices/{deviceId}/heartbeat', 'Cihaz', 'Cihaz durumu (telefon gönderir)', { params: [pathParam('deviceId', 'Cihaz kimliği')], body: { firmware_version: '1.0.0', battery_level: null, active_activity_code: 'slow_walk', applied_config_version: 3 } }],
  ['post', '/me/devices/{deviceId}/status', 'Cihaz', 'Bileklik durumu + BLE bağlantı olayları (Flutter, JWT; idempotent event_id)', { params: [pathParam('deviceId', 'Cihaz kimliği')], body: { battery_level: 87, firmware_version: '1.0.1', active_activity_code: 'slow_walk', connection_events: [{ event_id: 'c0b8e6a2-1f4e-4a59-9d1e-2a7c3b5d6e7f', event_type: 'disconnected', occurred_at: '2026-12-03T10:15:02.120Z', reason: 'link_lost', platform_code: 8 }, { event_id: '5d1f0c3e-7a2b-4e8d-b6f1-9c0a2e4d6b8a', event_type: 'connected', occurred_at: '2026-12-03T10:17:40.500Z' }] } }],
  ['get', '/me/devices/{deviceId}/status', 'Cihaz', 'Bileklik durumu: BLE (ble_status) ve aktarım (transfer_status) ayrı; son 24 saat kesinti sayısı', { params: [pathParam('deviceId', 'Cihaz kimliği')] }],
  ['get', '/me/devices/{deviceId}/connection-events', 'Cihaz', 'BLE bağlantı/kesinti geçmişi (yeni → eski)', { params: [pathParam('deviceId', 'Cihaz kimliği'), ...pagination, query('event_type', { type: 'string', enum: ['connected', 'disconnected'] }), query('unexpected', { type: 'boolean' }), query('start_date', { type: 'string', format: 'date-time' }), query('end_date', { type: 'string', format: 'date-time' })] }],
  ['post', '/me/devices/{deviceId}/measurements', 'Ölçüm', 'Ölçüm gönder (1-60 öğe, idempotent, v1.2)', { params: [pathParam('deviceId', 'Cihaz kimliği')], body: { measurements: [measurementItemExample] } }],
  ['post', '/measurements/batch', 'Ölçüm', 'Profil + bileklik toplu ölçüm gönderimi (1-100 öğe, kısmi başarı; level opsiyonel — gönderilmezse önemi sunucu hesaplar)', {
    body: {
      profile_id: '12',
      device_id: '5',
      measurements: [
        {
          sample_id: 'unique-id-001',
          measured_at: '2026-12-03T00:30:00.000Z',
          heart_rate: 78,
          spo2: 98,
          gsr_change: 12,
          fall_candidate: 0,
          activity_code: 'slow_walk',
          fall_detected: 0,
          impact_g: 1.25,
          gsr_raw: 1500,
          gsr_valid: 1,
          stress_index: 22.5,
          stress_valid: 1,
          movement: 'walk',
          wear_detected: 1,
        },
      ],
    },
  }],
  ['post', '/me/devices/{deviceId}/events', 'Olay', 'Telefondan olay oluştur (fall = E,FALL, manual_sos = E,SOS; activity_code null olabilir)', { status: 201, params: [pathParam('deviceId', 'Cihaz kimliği')], body: { event_key: 'c3a1e2d4-7b8f-4e6a-9d1c-2f3b4a5c6d7e', event_type: 'fall', detected_at: '2026-12-02T12:30:00.000Z', activity_code: 'slow_walk', measurement_sample_id: null } }],

  ['get', '/me/measurements/latest', 'Ölçüm', 'Son ölçüm ve son geçerli değerler'],
  ['get', '/me/measurements', 'Ölçüm', 'Ölçüm geçmişi', { params: [query('start_date', { type: 'string', format: 'date-time' }), query('end_date', { type: 'string', format: 'date-time' }), query('device_id', { type: 'string' }), ...pagination] }],
  ['get', '/me/summary', 'Ölçüm', 'Sağlık özeti'],

  ['get', '/me/thresholds', 'Eşik', 'Fizyolojik eşikler'],
  ['put', '/me/thresholds', 'Eşik', 'Fizyolojik eşikleri değiştir (tam değiştirme)', { body: { hr_critical_low_bpm: 50, hr_warning_low_bpm: 60, hr_warning_high_bpm: 100, hr_critical_high_bpm: 120, spo2_critical_low_percent: 91, spo2_warning_low_percent: 95, gsr_warning_delta_pct: 10, gsr_high_delta_pct: 20, is_enabled: true } }],
  ['get', '/me/fall-thresholds', 'Eşik', 'Tüm aktivitelerin düşme eşikleri (m/s²)'],
  ['get', '/me/fall-thresholds/{activityCode}', 'Eşik', 'Tek aktivitenin düşme eşiği', { params: [activityParam] }],
  ['put', '/me/fall-thresholds/{activityCode}', 'Eşik', 'Tek aktivitenin düşme eşiğini değiştir', { params: [activityParam], body: { freefall_threshold_mps2: 5.5, impact_threshold_mps2: 20.0, still_std_threshold_mps2: 1.4, still_duration_ms: 5000 } }],
  ['get', '/me/device-config/{activityCode}', 'Eşik', 'Cihaza yazılacak tam ayar paketi (7 düşme yuvası) ve BLE komutları; yol parametresi yalnız doğrulanır', { params: [activityParam] }],

  ['get', '/me/events', 'Olay', 'Olayları listele', { params: [query('status', { type: 'string', enum: ['pending', 'cancelled', 'escalated', 'resolved'] }), ...pagination] }],
  ['put', '/me/events/{id}', 'Olay', 'Olayı iptal et / çöz', { params: [pathParam('id', 'Olay kimliği')], body: { action: 'cancel', resolution_reason: 'Kullanıcı güvende olduğunu onayladı.' } }],

  ['get', '/me/contacts', 'Acil kişi', 'Acil kişileri listele'],
  ['post', '/me/contacts', 'Acil kişi', 'Acil kişi ekle (phone_number E.164, ör. +905551112233)', { status: 201, body: { linked_user_id: null, full_name: 'Ahmet Yılmaz', phone_number: '+905551112233', priority: 1 } }],
  ['delete', '/me/contacts/{contactId}', 'Acil kişi', 'Acil kişiyi pasifleştir', { params: [pathParam('contactId', 'Kişi kimliği')] }],

  ['post', '/me/access', 'Erişim izni', 'Yakına erişim daveti gönder', { status: 201, body: { viewer_id: '2', profile_id: '12' } }],
  ['get', '/me/access', 'Erişim izni', 'Gelen/giden izinler'],
  ['put', '/me/access/{id}', 'Erişim izni', 'Daveti kabul et / reddet', { params: [pathParam('id', 'İzin kimliği')], body: { action: 'accept' } }],
  ['delete', '/me/access/{id}', 'Erişim izni', 'İzni iptal et', { params: [pathParam('id', 'İzin kimliği')] }],

  ['post', '/me/push-tokens', 'Bildirim', 'Push token kaydet', { status: 201, body: { provider: 'fcm', platform: 'android', installation_id: 'APP-INSTALLATION-001', token: 'FCM_DEVICE_TOKEN' } }],
  ['delete', '/me/push-tokens/{id}', 'Bildirim', 'Push token pasifleştir', { params: [pathParam('id', 'Token kimliği')] }],
  ['get', '/me/notification-preferences', 'Bildirim', 'Kendi bildirim tercihlerini getir'],
  ['put', '/me/notification-preferences', 'Bildirim', 'Yedi boolean tercihi güncelle; kapatılan kuyruk iptal edilir', { body: {"push_enabled": true, "sos_enabled": true, "fall_enabled": true, "critical_enabled": true, "warning_enabled": false, "sound_enabled": true, "vibration_enabled": true} }],
  ['get', '/me/notifications', 'Bildirim', 'Bildirimleri listele', { params: pagination }],
  ['put', '/me/notifications/{id}/read', 'Bildirim', 'Okundu işaretle', { params: [pathParam('id', 'Bildirim kimliği')], body: {} }],

  ['post', '/profiles', 'Profil', 'Profil oluştur (hesap başına en fazla 5)', { status: 201, body: { first_name: 'Ayşe', last_name: 'Kılınç', description: 'Annem' } }],
  ['get', '/profiles', 'Profil', 'Profilleri listele'],
  ['get', '/profiles/{profileId}', 'Profil', 'Profil detayı', { params: [pathParam('profileId', 'Profil kimliği')] }],
  ['put', '/profiles/{profileId}', 'Profil', 'Profili güncelle (tam değiştirme)', { params: [pathParam('profileId', 'Profil kimliği')], body: { first_name: 'Ayşe', last_name: 'Kılınç', description: null } }],
  ['delete', '/profiles/{profileId}', 'Profil', 'Profili sil (yumuşak silme; ölçüm/olay kayıtları korunur)', { params: [pathParam('profileId', 'Profil kimliği')] }],
  ['get', '/profiles/{profileId}/photo', 'Profil', 'Profil fotoğrafı (görsel dosya)', { params: [pathParam('profileId', 'Profil kimliği')], binaryResponse: true }],
  ['put', '/profiles/{profileId}/photo', 'Profil', 'Profil fotoğrafı yükle/değiştir (JPEG/PNG/WebP, en fazla 2 MB)', { params: [pathParam('profileId', 'Profil kimliği')], multipart: true }],
  ['delete', '/profiles/{profileId}/photo', 'Profil', 'Profil fotoğrafını sil', { params: [pathParam('profileId', 'Profil kimliği')] }],

  ['post', '/profiles/{profileId}/devices', 'Bileklik eşleştirme', 'Bilekliği profile ata ({device_id} veya {device_code, name})', { status: 201, params: [pathParam('profileId', 'Profil kimliği')], body: { device_id: '5' } }],
  ['delete', '/profiles/{profileId}/devices/{deviceId}', 'Bileklik eşleştirme', 'Bilekliği profilden ayır', { params: [pathParam('profileId', 'Profil kimliği'), pathParam('deviceId', 'Cihaz kimliği')] }],
  ['put', '/devices/{deviceId}/transfer', 'Bileklik eşleştirme', 'Aktarım: move (başka profile) | initiate / accept / cancel (başka hesaba devir)', { params: [pathParam('deviceId', 'Cihaz kimliği')], body: { action: 'move', target_profile_id: '13' } }],

  ['get', '/users/{id}/measurements/latest', 'Yakın erişimi', 'Son ölçüm (sahip veya kabul edilmiş yakın)', { params: [pathParam('id', 'Veri sahibinin kullanıcı kimliği')] }],
  ['get', '/users/{id}/measurements', 'Yakın erişimi', 'Ölçüm geçmişi', { params: [pathParam('id', 'Veri sahibinin kullanıcı kimliği'), ...pagination] }],
  ['get', '/users/{id}/summary', 'Yakın erişimi', 'Sağlık özeti', { params: [pathParam('id', 'Veri sahibinin kullanıcı kimliği')] }],
  ['get', '/users/{id}/thresholds', 'Yakın erişimi', 'Eşikler (salt okuma)', { params: [pathParam('id', 'Veri sahibinin kullanıcı kimliği')] }],
  ['get', '/users/{id}/events', 'Yakın erişimi', 'Olaylar', { params: [pathParam('id', 'Veri sahibinin kullanıcı kimliği'), ...pagination] }],
  ['get', '/profiles/{profileId}/measurements/latest', 'Profil', 'İzinli profilin son ölçümü ve son geçerli değerleri', { params: [pathParam('profileId', 'Profil kimliği')] }],
  ['get', '/profiles/{profileId}/measurements', 'Profil', 'İzinli profilin ölçüm geçmişi', { params: [pathParam('profileId', 'Profil kimliği'), ...pagination, query('start_date', { type: 'string', format: 'date-time' }), query('end_date', { type: 'string', format: 'date-time' }), query('device_id', { type: 'string' })] }],
  ['get', '/profiles/{profileId}/summary', 'Profil', 'İzinli profilin sağlık özeti', { params: [pathParam('profileId', 'Profil kimliği')] }],
  ['post', '/profiles/{profileId}/access', 'Erişim', 'Profil için takip daveti gönder', { status: 201, params: [pathParam('profileId', 'Profil kimliği')], body: { viewer_id: '2' } }],
  ['get', '/profiles/{profileId}/thresholds', 'Profil eşikleri', 'İzinli profilin fizyolojik/düşme eşikleri ve CFG durumu', { params: [pathParam('profileId', 'Profil kimliği')] }],
  ['put', '/profiles/{profileId}/thresholds', 'Profil eşikleri', 'Profil eşiklerini ve activity_id (0-8, 255 = genel) yuvasının düşme eşiğini tam değiştir', { params: [pathParam('profileId', 'Profil kimliği')], body: {"hr_critical_low_bpm": 50, "hr_warning_low_bpm": 60, "hr_warning_high_bpm": 100, "hr_critical_high_bpm": 120, "spo2_critical_low_percent": 91, "spo2_warning_low_percent": 95, "gsr_warning_delta_pct": 10, "gsr_high_delta_pct": 20, "is_enabled": true, "activity_id": 0, "fall_thresholds": {"freefall_threshold_mps2": 5.5, "impact_threshold_mps2": 18, "still_std_threshold_mps2": 1.4, "still_duration_ms": 5000}} }],
  ['get', '/profiles/{profileId}/device-config', 'Profil eşikleri', 'Sahibi için firmware v4 BLE ayar paketi (BEGIN,<sürüm> … 7 yuva … COMMIT)', { params: [pathParam('profileId', 'Profil kimliği')] }],
  ['post', '/profiles/{profileId}/thresholds/sync', 'Profil eşikleri', 'CFG_READY başlat; dönen sync_id ile CFG_OK/CFG_ERR bildir (5 dakika)', { params: [pathParam('profileId', 'Profil kimliği')], body: { device_id: '5', config_version: 1, status: 'CFG_READY' } }],
  ['get', '/events/{eventId}', 'Olay', 'Sahip veya profil izniyle olay detayı', { params: [pathParam('eventId', 'Olay kimliği')] }],
  ['get', '/profiles/{profileId}/events', 'Olay', 'İzinli profilin olay geçmişi', { params: [pathParam('profileId', 'Profil kimliği'), ...pagination] }],
  ['post', '/users/{id}/access', 'Erişim izni', 'Kendi hesabından seçilen profiller için takip daveti (id: veri sahibi)', { status: 201, params: [pathParam('id','Token sahibi veri sahibinin kimliği')], body: { viewer_id: '2', profile_ids: ['12','13'] } }],
  ['put', '/access/{id}', 'Erişim izni', 'Yalnız davet alıcısı kabul/reddeder (/me/access uyum yolu)', { params: [pathParam('id','Erişim izni kimliği')], body: { action: 'accept' } }],
  ['delete', '/access/{id}', 'Erişim izni', 'Sahip veya ilgili takipçi izni iptal eder (/me/access uyum yolu)', { params: [pathParam('id','Erişim izni kimliği')] }],
];

for (const entry of ENDPOINTS) {
  if (/^\/me\/(thresholds|fall-thresholds|device-config)(\/|$)/.test(entry[1]) || entry[1] === '/users/{id}/thresholds') {
    entry[4] ??= {};
    entry[4].params = [...(entry[4].params || []),query('profile_id',{type:'string'},'Tek erişilebilir profilde opsiyonel; birden fazla profilde zorunlu.')];
  }
}

for (const entry of ENDPOINTS) {
  if (entry[0] === 'get' && ['/me/events','/users/{id}/events','/profiles/{profileId}/events'].includes(entry[1])) {
    entry[4] ??= {};
    const existing = entry[4].params || [];
    const extra = [query('status',{type:'string',enum:['pending','cancelled','escalated','resolved']}),query('event_type',{type:'string',enum:['fall','manual_sos','high_heart_rate','low_heart_rate','low_spo2','high_stress']}),query('severity',{type:'string',enum:['warning','critical']}),query('start_date',{type:'string'},'YYYY-MM-DD veya saat dilimli ISO 8601'),query('end_date',{type:'string'},'Dahil üst tarih sınırı')];
    entry[4].params = [...existing,...extra.filter(p=>!existing.some(e=>e.name===p.name))];
  }
}

const paths = {};
for (const [method, path, tag, summary, opts = {}] of ENDPOINTS) {
  const status = opts.status ?? 200;
  const op = {
    tags: [tag],
    summary,
    ...(opts.auth === false ? {} : { security: bearer }),
    ...(opts.params ? { parameters: opts.params } : {}),
    ...(opts.body !== undefined
      ? { requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' }, example: opts.body } } } }
      : {}),
    ...(opts.multipart
      ? {
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: { type: 'object', required: ['photo'], properties: { photo: { type: 'string', format: 'binary' } } },
              },
            },
          },
        }
      : {}),
    responses: {
      [status]: opts.binaryResponse
        ? {
            description: 'Görsel dosya',
            content: Object.fromEntries(['image/jpeg', 'image/png', 'image/webp'].map((m) => [m, { schema: { type: 'string', format: 'binary' } }])),
          }
        : ok(status === 201 ? 'Oluşturuldu' : 'Başarılı'),
      ...(opts.multipart ? { 413: err } : {}),
      400: err,
      401: err,
      403: err,
      404: err,
      409: err,
      422: err,
      500: err,
    },
  };
  if (method === 'post' && ['/me/access','/users/{id}/access'].includes(path)) {
    op.description = 'viewer_id + profile_id veya 1-5 farklı profile_ids. Çoklu seçim atomiktir; mevcut pending/accepted korunur. Tümü değişmeden kalırsa 200; yeni/yeniden davet varsa 201. Seçim dışı eski izinler DELETE olmadan iptal edilmez.';
    op.responses[200] = ok('Toplu seçimde bütün izinler zaten pending/accepted');
  }
  paths[`/api/v1${path}`] = { ...(paths[`/api/v1${path}`] || {}), [method]: op };
}

export const swaggerSpec = {
  openapi: '3.0.3',
  info: {
    title: 'ÜLGEN IoT Akıllı Sağlık Bilekliği Backend API',
    version: '1.16.0',
    description:
      'ESP32 → BLE → Flutter → Node.js API → MySQL. Tüm istekler kullanıcı JWT\'si ile yapılır; ' +
      'yazma işlemleri yalnızca role=monitored ve veri sahibi için; profil okumaları kabul edilmiş profil izniyle de yapılabilir. ' +
      'Yakın erişimi /profiles/{profileId} veya izinli profillerin birleşimi /users/{id} altındadır. ' +
      'Erişim token\'ı süresi dolunca /auth/refresh kullanılır. Alan kuralları: endpoint.md v1.16.',
  },
  servers: [{ url: '/', description: 'Bu sunucu' }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    },
    schemas: {
      SuccessResponse: {
        type: 'object',
        properties: { success: { type: 'boolean', example: true }, message: { type: 'string' }, data: { type: 'object' } },
      },
      ErrorResponse: {
        type: 'object',
        properties: {
          success: { type: 'boolean', example: false },
          message: { type: 'string' },
          error: {
            type: 'object',
            properties: {
              code: { type: 'string', enum: ['BAD_REQUEST', 'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'CONFLICT', 'PAYLOAD_TOO_LARGE', 'VALIDATION_ERROR', 'INTERNAL_SERVER_ERROR'] },
              details: { nullable: true },
            },
          },
        },
      },
    },
  },
  paths,
};
