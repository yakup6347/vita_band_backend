import pool from '../config/db.js';
import { env } from '../config/env.js';
import { AppError } from '../middlewares/error.middleware.js';
import { APP_PLATFORMS, APP_VERSION_REGEX, ERROR_CODES, HTTP_STATUS } from '../constants/index.js';
import { toIsoUtc } from '../utils/apiResponse.js';

// Sürüm karşılaştırması yalnızca MAJOR.MINOR.PATCH üzerinden yapılır; +build yok sayılır.
export const parseAppVersion = (value) => {
  const m = typeof value === 'string' ? APP_VERSION_REGEX.exec(value.trim()) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

export const compareVersions = (a, b) => {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
};

let cache = null;
let cachedAt = 0;

export const clearAppVersionCache = () => {
  cache = null;
  cachedAt = 0;
};

// app_versions tablosu küçük ve nadiren değişir: bellekte APP_VERSION_CACHE_MS kadar tutulur.
const loadPolicies = async () => {
  if (cache && Date.now() - cachedAt < env.APP_VERSION_CACHE_MS) return cache;
  const [rows] = await pool.execute(
    'SELECT platform, minimum_version, latest_version, store_url, message, updated_at FROM app_versions'
  );
  cache = new Map(rows.map((r) => [r.platform, r]));
  cachedAt = Date.now();
  return cache;
};

const badRequest = (message) => new AppError(message, HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);

const evaluate = (policy, current) => {
  if (!current) return { update_required: null, update_available: null };
  return {
    update_required: compareVersions(current, parseAppVersion(policy.minimum_version)) < 0,
    update_available: compareVersions(current, parseAppVersion(policy.latest_version)) < 0,
  };
};

export class AppVersionService {
  // GET /app/version?platform=android&version=1.2.3
  static async getVersionInfo(query = {}) {
    const platform = typeof query.platform === 'string' ? query.platform.trim().toLowerCase() : '';
    if (!APP_PLATFORMS.includes(platform)) throw badRequest('platform android veya ios olmalıdır.');
    let current = null;
    if (query.version !== undefined) {
      current = parseAppVersion(query.version);
      if (!current) throw badRequest('version MAJOR.MINOR.PATCH biçiminde olmalıdır (ör. 1.2.3 veya 1.2.3+45).');
    }
    const policy = (await loadPolicies()).get(platform);
    if (!policy) throw new AppError('Bu platform için sürüm bilgisi tanımlı değil.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
    return {
      platform,
      current_version: current ? query.version.trim() : null,
      minimum_version: policy.minimum_version,
      latest_version: policy.latest_version,
      ...evaluate(policy, current),
      store_url: policy.store_url ?? null,
      message: policy.message ?? null,
      updated_at: toIsoUtc(policy.updated_at),
    };
  }
}

// Bu uçlar eski sürümde de çalışmalıdır: sürüm sorgusu, destek talebi ve hesap silme (KVKK silme hakkı).
const EXEMPT = [
  ['GET', '/health'],
  ['GET', '/app/version'],
  ['POST', '/support/tickets'],
  ['GET', '/support/tickets'],
  ['DELETE', '/users/me'],
];

/**
 * Uygulama sürümü kontrolü (endpoint.md §17.2). İstemci X-App-Platform ve X-App-Version başlıklarını
 * gönderirse minimum desteklenen sürümün altındaki istekler 426 APP_UPDATE_REQUIRED alır.
 * Başlık göndermeyen istemciler (eski istemciler, araçlar) etkilenmez.
 */
export const checkAppVersion = async (req, res, next) => {
  try {
    const rawPlatform = req.get('X-App-Platform');
    const rawVersion = req.get('X-App-Version');
    if (rawPlatform === undefined && rawVersion === undefined) return next();
    const path = req.path.replace(/\/+$/, '') || '/';
    if (EXEMPT.some(([m, p]) => m === req.method && p === path)) return next();
    const platform = (rawPlatform ?? '').trim().toLowerCase();
    if (!APP_PLATFORMS.includes(platform)) throw badRequest('X-App-Platform android veya ios olmalıdır.');
    const current = parseAppVersion(rawVersion);
    if (!current) throw badRequest('X-App-Version MAJOR.MINOR.PATCH biçiminde olmalıdır.');
    const policy = (await loadPolicies()).get(platform);
    if (policy && compareVersions(current, parseAppVersion(policy.minimum_version)) < 0) {
      throw new AppError(
        'Uygulama sürümünüz artık desteklenmiyor; lütfen güncelleyin.',
        HTTP_STATUS.UPGRADE_REQUIRED,
        ERROR_CODES.APP_UPDATE_REQUIRED,
        {
          platform,
          current_version: rawVersion.trim(),
          minimum_version: policy.minimum_version,
          latest_version: policy.latest_version,
          store_url: policy.store_url ?? null,
        }
      );
    }
    return next();
  } catch (err) {
    return next(err);
  }
};
