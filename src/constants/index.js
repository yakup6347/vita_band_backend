export const HTTP_STATUS = {
  OK: 200,
  CREATED: 201,
  NO_CONTENT: 204,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNPROCESSABLE_ENTITY: 422,
  UPGRADE_REQUIRED: 426,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_SERVER_ERROR: 500,
};

export const ERROR_CODES = {
  BAD_REQUEST: 'BAD_REQUEST',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  APP_UPDATE_REQUIRED: 'APP_UPDATE_REQUIRED',
  TOO_MANY_REQUESTS: 'TOO_MANY_REQUESTS',
  INTERNAL_SERVER_ERROR: 'INTERNAL_SERVER_ERROR',
};

// BLE ACT kimliği (dizi sırası) → activity_code. Kaynak: database/activity_codes.json ve firmware activityName().
export const ACTIVITY_CODES = [
  'rest',
  'slow_walk',
  'fast_walk',
  'sit_stand',
  'carry_swing',
  'stairs',
  'soft_surface_drop',
  'sudden_direction_change',
  'safe_fall_test',
];

export const TEST_ACTIVITY_CODE = 'safe_fall_test';

// Veritabanının izin verdiği tüm olay türleri
export const EVENT_TYPES = [
  'fall',
  'high_heart_rate',
  'low_heart_rate',
  'low_spo2',
  'high_stress',
  'manual_sos',
];

// v1.2 sözleşmesi: telefonun POST ile oluşturabildiği türler. Diğerlerini sunucu ölçümden üretir.
export const PHONE_EVENT_TYPES = ['fall', 'manual_sos'];

export const EVENT_STATUSES = ['pending', 'cancelled', 'escalated', 'resolved'];
export const OPEN_EVENT_STATUSES = ['pending', 'escalated'];

export const ACCESS_STATUSES = ['pending', 'accepted', 'rejected', 'revoked'];

// Firmware (esp32_project/src/main.cpp) AlgorithmConfig varsayılanları
export const DEFAULT_THRESHOLDS = {
  hr_critical_low_bpm: 50,
  hr_warning_low_bpm: 60,
  hr_warning_high_bpm: 100,
  hr_critical_high_bpm: 120,
  spo2_critical_low_percent: 91,
  spo2_warning_low_percent: 95,
  gsr_warning_delta_pct: 10,
  gsr_high_delta_pct: 20,
};

// Firmware v4 (2026-12-16): cihaz aktiviteyi kendisi sınıflandırır (0-5); emin değilse 255 bildirir.
// 255 yuvasının düşme eşikleri 'general' kodunda tutulur (migration 015). Ölçüm/olayda 255 → activity_code null.
export const GENERAL_FALL_CODE = 'general';
export const FALL_ACTIVITY_CODES = [...ACTIVITY_CODES, GENERAL_FALL_CODE];
// Cihazın tuttuğu 7 düşme yuvası: [BLE kimliği, kod]. 6-8 numaralı kodların cihazda yuvası yoktur.
export const FIRMWARE_FALL_SLOTS = [
  [0, 'rest'],
  [1, 'slow_walk'],
  [2, 'fast_walk'],
  [3, 'sit_stand'],
  [4, 'carry_swing'],
  [5, 'stairs'],
  [255, GENERAL_FALL_CODE],
];
export const fallActivityId = (code) => (code === GENERAL_FALL_CODE ? 255 : ACTIVITY_CODES.indexOf(code));
export const fallCodeFromId = (id) => (id === 255 ? GENERAL_FALL_CODE : ACTIVITY_CODES[id]);

export const FALL_FIELDS = ['freefall_threshold_mps2', 'impact_threshold_mps2', 'still_std_threshold_mps2', 'still_duration_ms'];

// Firmware v4 defaultConfig(): serbest düşüş 5.5, darbe sınıfa göre, hareketsizlik 1.4 / 5000 ms.
const FIRMWARE_IMPACT_MPS2 = { rest: 18, slow_walk: 20, fast_walk: 24, sit_stand: 20, carry_swing: 20, stairs: 24 };
export const defaultFallThreshold = (code) => ({
  freefall_threshold_mps2: 5.5,
  impact_threshold_mps2: FIRMWARE_IMPACT_MPS2[code] ?? 20,
  still_std_threshold_mps2: 1.4,
  still_duration_ms: 5000,
});

// Sunucu tarafı kritik kalıcılığı (level gönderilmediğinde, endpoint.md §7.2)
export const CRITICAL_PERSIST_MS = 5000;
export const CRITICAL_PERSIST_MAX_GAP_MS = 2500;

// Zaman kuralları (endpoint.md §13)
export const TIME_RULES = {
  MAX_FUTURE_SKEW_MS: 5 * 60 * 1000,
  MAX_BACKFILL_AGE_MS: 7 * 24 * 60 * 60 * 1000,
  EVENT_FRESHNESS_MS: 10 * 60 * 1000,
  DEVICE_CONNECTED_WINDOW_MS: 60 * 1000,
  // BLE "connected" bildirimi, telefondan bu süre içinde durum/veri gelmezse "stale" sayılır.
  BLE_STATUS_STALE_MS: 3 * 60 * 1000,
  // Sunucuya son başarılı veri aktarımı bu süre içindeyse aktarım "active" sayılır.
  TRANSFER_ACTIVE_WINDOW_MS: 2 * 60 * 1000,
};

// Bileklik BLE bağlantı olayları (endpoint.md §3.14)
export const CONNECTION_EVENT_TYPES = ['connected', 'disconnected'];
// user_requested dışındaki tüm nedenler beklenmedik kesinti sayılır.
export const DISCONNECT_REASONS = ['user_requested', 'bluetooth_off', 'link_lost', 'device_terminated', 'app_terminated', 'unknown'];
export const MAX_CONNECTION_EVENTS_PER_REQUEST = 50;
export const INT32_MIN = -2147483648;
export const INT32_MAX = 2147483647;

export const MAX_MEASUREMENT_BATCH = 60;
export const MAX_FLUTTER_MEASUREMENT_BATCH = 100;

// Sütun türü sınırları (veritabanı INT UNSIGNED / SMALLINT UNSIGNED)
export const MAX_CONFIG_VERSION = 4294967295;
export const MAX_UINT32 = 4294967295;
export const MAX_IMPACT_G = 1000;
export const MAX_STRESS_INDEX = 1000;

// Hesap rolleri (endpoint.md §3.13): monitored = takip edilen (veri sahibi), follower = takip eden
export const USER_ROLES = ['monitored', 'follower'];

// Profil yönetimi (endpoint.md §14)
export const MAX_PROFILES_PER_USER = 5;

// Uygulama sürümü ve destek (endpoint.md §17)
export const APP_PLATFORMS = ['android', 'ios'];
// Flutter sürümü: MAJOR.MINOR.PATCH, isteğe bağlı +build (build numarası karşılaştırmada kullanılmaz)
export const APP_VERSION_REGEX = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})(?:\+(\d{1,9}))?$/;
export const SUPPORT_CATEGORIES = ['bug', 'account', 'device', 'measurement', 'notification', 'feature_request', 'other'];
export const SUPPORT_TICKET_STATUSES = ['open', 'in_progress', 'resolved', 'closed'];
export const SUPPORT_ERROR_CODE_REGEX = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
export const MAX_SUPPORT_TICKETS_PER_DAY = 20;
