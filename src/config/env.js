import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

// Pozitif tamsayı ortam değişkeni; geçersizse uyarı verip varsayılanı kullanır
const positiveInt = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw.trim()) || parseInt(raw, 10) <= 0) {
    console.warn(`⚠️ ${name}="${raw}" geçersiz (pozitif tamsayı olmalı); varsayılan ${fallback} kullanılıyor.`);
    return fallback;
  }
  return parseInt(raw, 10);
};

// Sıfır veya pozitif tamsayı ortam değişkeni
const nonNegativeInt = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    console.warn(`⚠️ ${name}="${raw}" geçersiz (0 veya pozitif tamsayı olmalı); varsayılan ${fallback} kullanılıyor.`);
    return fallback;
  }
  return parseInt(raw, 10);
};

const jwtExpiresRaw = process.env.JWT_EXPIRES_IN || '3600';
const jwtExpiresSec = /^\d+$/.test(jwtExpiresRaw) ? parseInt(jwtExpiresRaw, 10) : 3600;

// Canlı ortamda sabit/varsayılan JWT sırrıyla çalışmak herkesin token üretebilmesi demektir: başlatmayı durdur.
if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) {
  throw new Error('NODE_ENV=production iken JWT_SECRET en az 32 karakter olarak tanımlanmalıdır.');
}

export const env = {
  PORT: parseInt(process.env.PORT || '3000', 10),
  NODE_ENV: process.env.NODE_ENV || 'development',
  DB: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    user: process.env.DB_USER || 'ulgen_app',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'ulgen',
  },
  JWT_SECRET: process.env.JWT_SECRET || 'ulgen_jwt_secret_key',
  JWT_EXPIRES_IN: jwtExpiresSec,
  EVENT_COUNTDOWN_SECONDS: parseInt(process.env.EVENT_COUNTDOWN_SECONDS || '30', 10),
  ENABLE_EVENT_WORKER: process.env.ENABLE_EVENT_WORKER !== 'false',
  EVENT_WORKER_INTERVAL_MS: parseInt(process.env.EVENT_WORKER_INTERVAL_MS || '2000', 10),
  CORS_ORIGIN: process.env.CORS_ORIGIN || '*',
  // Oturum ve hesap güvenliği (endpoint.md §3.8-§3.13)
  REFRESH_TOKEN_TTL_DAYS: parseInt(process.env.REFRESH_TOKEN_TTL_DAYS || '30', 10),
  EMAIL_VERIFICATION_TTL_HOURS: parseInt(process.env.EMAIL_VERIFICATION_TTL_HOURS || '24', 10),
  PASSWORD_RESET_TTL_MINUTES: parseInt(process.env.PASSWORD_RESET_TTL_MINUTES || '30', 10),
  MAIL_RESEND_COOLDOWN_SECONDS: parseInt(process.env.MAIL_RESEND_COOLDOWN_SECONDS || '60', 10),
  // E-postadaki bağlantılar için (ör. mobil uygulama deep link). Boşsa yalnızca kod gönderilir.
  APP_PUBLIC_URL: process.env.APP_PUBLIC_URL || '',
  MAIL_FROM: process.env.MAIL_FROM || 'ULGEN <no-reply@ulgen.local>',
  // Yüklenen dosyalar (profil fotoğrafları). Statik olarak SUNULMAZ; yalnızca yetkili uçtan okunur.
  UPLOAD_DIR: path.resolve(process.cwd(), process.env.UPLOAD_DIR || 'uploads'),
  // Yalnızca bayt cinsinden tamsayı; "2MB" gibi değerler sessizce 2 bayta dönüşmesin diye reddedilir
  PROFILE_PHOTO_MAX_BYTES: positiveInt('PROFILE_PHOTO_MAX_BYTES', 2 * 1024 * 1024),
  PHOTO_CLEANUP_INTERVAL_MS: positiveInt('PHOTO_CLEANUP_INTERVAL_MS', 60 * 60 * 1000),
  ENABLE_PHOTO_CLEANUP: process.env.ENABLE_PHOTO_CLEANUP !== 'false',
  // Hesaplar arası bileklik devri kodunun geçerlilik süresi (endpoint.md §15.4)
  DEVICE_TRANSFER_TTL_HOURS: positiveInt('DEVICE_TRANSFER_TTL_HOURS', 24),
  ENABLE_PUSH_WORKER: process.env.ENABLE_PUSH_WORKER === 'true',
  PUSH_WORKER_INTERVAL_MS: positiveInt('PUSH_WORKER_INTERVAL_MS',2000),
  PUSH_SEND_TIMEOUT_MS: positiveInt('PUSH_SEND_TIMEOUT_MS',10000),
  // Hesap silme sonrası sağlık/kişisel verinin kalıcı temizliği (endpoint.md §3.15). 0 = ilk çalışmada temizle.
  ACCOUNT_DATA_RETENTION_DAYS: nonNegativeInt('ACCOUNT_DATA_RETENTION_DAYS', 0),
  ENABLE_ACCOUNT_PURGE: process.env.ENABLE_ACCOUNT_PURGE !== 'false',
  ACCOUNT_PURGE_INTERVAL_MS: positiveInt('ACCOUNT_PURGE_INTERVAL_MS', 15 * 60 * 1000),
  // app_versions tablosu bellekte bu süre önbelleğe alınır (endpoint.md §17.1)
  APP_VERSION_CACHE_MS: positiveInt('APP_VERSION_CACHE_MS', 60 * 1000),
  IS_PROD: process.env.NODE_ENV === 'production',
};
