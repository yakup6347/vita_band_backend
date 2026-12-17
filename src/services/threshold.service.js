import pool from '../config/db.js';
import { withTransaction } from '../utils/db.js';
import { AppError } from '../middlewares/error.middleware.js';
import {
  DEFAULT_THRESHOLDS,
  ERROR_CODES,
  FALL_ACTIVITY_CODES,
  FALL_FIELDS,
  FIRMWARE_FALL_SLOTS,
  HTTP_STATUS,
  MAX_CONFIG_VERSION,
  defaultFallThreshold,
} from '../constants/index.js';
import { toBool, toIsoUtc, toNum, toStringId } from '../utils/apiResponse.js';
import { FieldErrors, readBoolean, readNumber } from '../utils/validation.js';

export const THRESHOLD_FIELDS = Object.keys(DEFAULT_THRESHOLDS);
export { FALL_FIELDS };

export const formatThreshold = (row) => ({
  user_id: toStringId(row.user_id),
  hr_critical_low_bpm: toNum(row.hr_critical_low_bpm),
  hr_warning_low_bpm: toNum(row.hr_warning_low_bpm),
  hr_warning_high_bpm: toNum(row.hr_warning_high_bpm),
  hr_critical_high_bpm: toNum(row.hr_critical_high_bpm),
  spo2_critical_low_percent: toNum(row.spo2_critical_low_percent),
  spo2_warning_low_percent: toNum(row.spo2_warning_low_percent),
  gsr_warning_delta_pct: toNum(row.gsr_warning_delta_pct),
  gsr_high_delta_pct: toNum(row.gsr_high_delta_pct),
  is_enabled: toBool(row.is_enabled),
  config_version: toNum(row.config_version),
  created_at: toIsoUtc(row.created_at),
  updated_at: toIsoUtc(row.updated_at),
});

export const formatFallThreshold = (row, { withVersion = false } = {}) => ({
  activity_code: row.activity_code,
  freefall_threshold_mps2: toNum(row.freefall_threshold_mps2),
  impact_threshold_mps2: toNum(row.impact_threshold_mps2),
  still_std_threshold_mps2: toNum(row.still_std_threshold_mps2),
  still_duration_ms: toNum(row.still_duration_ms),
  ...(withVersion ? { config_version: toNum(row.config_version) } : {}),
  created_at: toIsoUtc(row.created_at),
  updated_at: toIsoUtc(row.updated_at),
});

const roundedRead = (factor) => (...args) => { const v = readNumber(...args); return v === undefined ? undefined : Math.round(v * factor) / factor; };
const read2 = roundedRead(100);
const read4 = roundedRead(10000);

// Firmware validConfig() ile aynı aralıklar (esp32_project/src/main.cpp)
export const validateThresholdBody = (body) => {
  const e = new FieldErrors();
  const cl = read2(e, body, 'hr_critical_low_bpm', { min: 30, max: 220 });
  const wl = read2(e, body, 'hr_warning_low_bpm', { min: 35, max: 220 });
  const wh = read2(e, body, 'hr_warning_high_bpm', { min: 35, max: 180 });
  const ch = read2(e, body, 'hr_critical_high_bpm', { min: 35, max: 220 });
  const scl = read2(e, body, 'spo2_critical_low_percent', { min: 70, max: 100 });
  const swl = read2(e, body, 'spo2_warning_low_percent', { min: 70, max: 100 });
  const gw = read2(e, body, 'gsr_warning_delta_pct', { min: 1, max: 999 });
  const gh = read2(e, body, 'gsr_high_delta_pct', { min: 1, max: 999 });
  const isEnabled = readBoolean(e, body, 'is_enabled');

  if (![cl, wl, wh, ch].includes(undefined) && !(cl < wl && wl < wh && wh < ch)) {
    e.add('hr_*', 'Sıra hr_critical_low < hr_warning_low < hr_warning_high < hr_critical_high olmalıdır.');
  }
  if (scl !== undefined && swl !== undefined && !(scl < swl)) {
    e.add('spo2_*', 'spo2_critical_low_percent < spo2_warning_low_percent olmalıdır.');
  }
  if (gw !== undefined && gh !== undefined && !(gw < gh)) {
    e.add('gsr_*', 'gsr_warning_delta_pct < gsr_high_delta_pct olmalıdır.');
  }
  e.throwIfAny('Eşik değerleri doğrulanamadı.');
  return {
    hr_critical_low_bpm: cl,
    hr_warning_low_bpm: wl,
    hr_warning_high_bpm: wh,
    hr_critical_high_bpm: ch,
    spo2_critical_low_percent: scl,
    spo2_warning_low_percent: swl,
    gsr_warning_delta_pct: gw,
    gsr_high_delta_pct: gh,
    is_enabled: isEnabled,
  };
};

// Firmware v4 validFall() ile aynı aralıklar
export const validateFallBody = (body) => {
  const e = new FieldErrors();
  const ff = read4(e, body, 'freefall_threshold_mps2', { min: 0.5, max: 8.0 });
  const imp = read4(e, body, 'impact_threshold_mps2', { min: 10.0, max: 60.0 });
  const still = read4(e, body, 'still_std_threshold_mps2', { min: 0.1, max: 5.0 });
  const ms = read4(e, body, 'still_duration_ms', { min: 300, max: 10000, integer: true });
  if (ff !== undefined && imp !== undefined && !(imp > ff + 5)) {
    e.add('impact_threshold_mps2', 'impact_threshold_mps2 > freefall_threshold_mps2 + 5 olmalıdır.');
  }
  e.throwIfAny('Düşme eşiği doğrulanamadı.');
  return {
    freefall_threshold_mps2: ff,
    impact_threshold_mps2: imp,
    still_std_threshold_mps2: still,
    still_duration_ms: ms,
  };
};

const assertActivityCode = (code) => {
  if (!FALL_ACTIVITY_CODES.includes(code)) {
    throw new AppError('Aktivite kodu bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
  }
};

// Eksik eşik satırlarını firmware varsayılanlarıyla oluşturur. Mevcut satırlara dokunmaz
// (v1'den taşınan kullanıcıların NULL v2 alanları sessizce doldurulmaz; database/README.md §4).
export const ensureUserConfig = async (conn, userId) => {
  await conn.execute(
    `INSERT IGNORE INTO thresholds (user_id, ${THRESHOLD_FIELDS.join(', ')}, is_enabled, config_version)
     VALUES (?, ${THRESHOLD_FIELDS.map(() => '?').join(', ')}, FALSE, 1)`,
    [userId, ...THRESHOLD_FIELDS.map((f) => DEFAULT_THRESHOLDS[f])]
  );
  const [[t]] = await conn.execute('SELECT config_version FROM thresholds WHERE user_id = ?', [userId]);
  const values = FALL_ACTIVITY_CODES.map(() => `(?, ?, ${FALL_FIELDS.map(() => '?').join(', ')}, ?)`).join(', ');
  const params = FALL_ACTIVITY_CODES.flatMap((code) => [
    userId,
    code,
    ...FALL_FIELDS.map((f) => defaultFallThreshold(code)[f]),
    t.config_version,
  ]);
  await conn.execute(
    `INSERT IGNORE INTO fall_thresholds (user_id, activity_code, ${FALL_FIELDS.join(', ')}, config_version)
     VALUES ${values}`,
    params
  );
};


// Kullanıcı başına tek ayar sürümü: thresholds.config_version. Her PUT bir artırır.
const bumpConfigVersion = async (conn, userId) => {
  const [r] = await conn.execute('UPDATE thresholds SET config_version = config_version + 1 WHERE user_id = ? AND config_version < ?', [userId, MAX_CONFIG_VERSION]);
  if (!r.affectedRows) throw new AppError('Ayar sürümü üst sınırda.', HTTP_STATUS.CONFLICT, ERROR_CODES.CONFLICT);
  const [[row]] = await conn.execute('SELECT config_version FROM thresholds WHERE user_id = ?', [userId]);
  return Number(row.config_version);
};

// Firmware v4 ayar protokolü (endpoint.md §2.4): BEGIN,<sürüm> · HR · O2 · GS · 7 yuva için F1/F2 · COMMIT.
// falls: activity_code → satır. Cihaz CFG_OK,<sürüm> ile aynı sürümü geri bildirir.
export const buildDeviceConfig = (t, falls) => {
  const n = (x) => String(Number(x));
  const mps2 = (x) => (Number.isInteger(Number(x)) ? Number(x).toFixed(1) : String(Number(x)));
  const version = Number(t.config_version);
  return {
    config_version: version,
    ble_commands: [
      `BEGIN,${version}`,
      `HR,${n(t.hr_critical_low_bpm)},${n(t.hr_warning_low_bpm)},${n(t.hr_warning_high_bpm)},${n(t.hr_critical_high_bpm)}`,
      `O2,${n(t.spo2_critical_low_percent)},${n(t.spo2_warning_low_percent)}`,
      `GS,${n(t.gsr_warning_delta_pct)},${n(t.gsr_high_delta_pct)}`,
      ...FIRMWARE_FALL_SLOTS.map(([id, code]) => `F1,${id},${mps2(falls[code].freefall_threshold_mps2)},${mps2(falls[code].impact_threshold_mps2)}`),
      ...FIRMWARE_FALL_SLOTS.map(([id, code]) => `F2,${id},${mps2(falls[code].still_std_threshold_mps2)},${n(falls[code].still_duration_ms)}`),
      'COMMIT',
    ],
  };
};

// Cihaza yazılacak tüm alanlar firmware aralığında mı? Değilse 409 (alan adları ayrıntıda).
export const assertDeviceConfigValid = (t, fallRows) => {
  const details = [];
  try { validateThresholdBody({ ...t, is_enabled: Number(t.is_enabled) === 1 }); }
  catch (err) { if (!(err instanceof AppError)) throw err; details.push(...(err.details || [])); }
  const falls = {};
  for (const [, code] of FIRMWARE_FALL_SLOTS) {
    const row = fallRows.find((r) => r.activity_code === code);
    if (!row) { details.push({ field: `fall_thresholds.${code}`, reason: 'Tanımlı değil.' }); continue; }
    try { validateFallBody(row); }
    catch (err) {
      if (!(err instanceof AppError)) throw err;
      details.push(...(err.details || []).map((d) => ({ ...d, field: `fall_thresholds.${code}.${d.field}` })));
    }
    falls[code] = row;
  }
  if (details.length) {
    throw new AppError(
      'Cihaz ayarları eksik veya firmware aralığı dışında; eşikleri güncelleyin.',
      HTTP_STATUS.CONFLICT,
      ERROR_CODES.CONFLICT,
      details
    );
  }
  return buildDeviceConfig(t, falls);
};

export class ThresholdService {
  static async getThresholds(userId, { ensure = true } = {}) {
    if (ensure) await withTransaction((conn) => ensureUserConfig(conn, userId));
    const [rows] = await pool.execute('SELECT * FROM thresholds WHERE user_id = ? LIMIT 1', [userId]);
    if (rows.length === 0) {
      throw new AppError('Eşik değerleri tanımlanmamış.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
    }
    return formatThreshold(rows[0]);
  }

  static async getConfigVersion(userId) {
    const [rows] = await pool.execute('SELECT config_version FROM thresholds WHERE user_id = ?', [userId]);
    return rows.length ? Number(rows[0].config_version) : null;
  }

  // Tam değiştirme: tüm alanlar zorunlu (endpoint.md §6.2).
  static async putThresholds(userId, body) {
    const v = validateThresholdBody(body || {});
    await withTransaction(async (conn) => {
      await ensureUserConfig(conn, userId);
      await conn.execute(
        `UPDATE thresholds SET ${THRESHOLD_FIELDS.map((f) => `${f} = ?`).join(', ')}, is_enabled = ?
         WHERE user_id = ?`,
        [...THRESHOLD_FIELDS.map((f) => v[f]), v.is_enabled ? 1 : 0, userId]
      );
      await bumpConfigVersion(conn, userId);
    });
    return this.getThresholds(userId, { ensure: false });
  }

  static async listFallThresholds(userId) {
    await withTransaction((conn) => ensureUserConfig(conn, userId));
    const [rows] = await pool.execute('SELECT * FROM fall_thresholds WHERE user_id = ?', [userId]);
    const byCode = new Map(rows.map((r) => [r.activity_code, r]));
    return {
      config_version: await this.getConfigVersion(userId),
      fall_thresholds: FALL_ACTIVITY_CODES.filter((c) => byCode.has(c)).map((c) => formatFallThreshold(byCode.get(c))),
    };
  }

  static async getFallThreshold(userId, activityCode) {
    assertActivityCode(activityCode);
    await withTransaction((conn) => ensureUserConfig(conn, userId));
    const [rows] = await pool.execute(
      'SELECT * FROM fall_thresholds WHERE user_id = ? AND activity_code = ? LIMIT 1',
      [userId, activityCode]
    );
    // config_version kullanıcı başına tek sayaçtır (§6.5); satırdaki değer son PUT anının sürümüdür.
    const configVersion = await this.getConfigVersion(userId);
    return formatFallThreshold({ ...rows[0], config_version: configVersion }, { withVersion: true });
  }

  static async putFallThreshold(userId, activityCode, body) {
    assertActivityCode(activityCode);
    const v = validateFallBody(body || {});
    await withTransaction(async (conn) => {
      await ensureUserConfig(conn, userId);
      const version = await bumpConfigVersion(conn, userId);
      await conn.execute(
        `UPDATE fall_thresholds SET ${FALL_FIELDS.map((f) => `${f} = ?`).join(', ')}, config_version = ?
         WHERE user_id = ? AND activity_code = ?`,
        [...FALL_FIELDS.map((f) => v[f]), version, userId, activityCode]
      );
    });
    return this.getFallThreshold(userId, activityCode);
  }

  // Cihaza yazılacak tam ayar paketi + BLE komutları (endpoint.md §2.4, §6.5). Yol parametresi eski
  // istemciler için doğrulanır; firmware v4 tüm yuvaları birlikte aldığından paket aktiviteden bağımsızdır.
  static async getDeviceConfig(userId, activityCode) {
    assertActivityCode(activityCode);
    await withTransaction((conn) => ensureUserConfig(conn, userId));
    const [[t]] = await pool.execute('SELECT * FROM thresholds WHERE user_id = ?', [userId]);
    const [falls] = await pool.execute('SELECT * FROM fall_thresholds WHERE user_id = ?', [userId]);

    const missing = THRESHOLD_FIELDS.filter((k) => t[k] === null);
    if (missing.length > 0) {
      throw new AppError(
        'Fizyolojik eşikler eksik; önce PUT /me/thresholds ile tüm alanları tanımlayın.',
        HTTP_STATUS.CONFLICT,
        ERROR_CODES.CONFLICT,
        missing.map((field) => ({ field, reason: 'Tanımlı değil.' }))
      );
    }

    return assertDeviceConfigValid(t, falls);
  }
}
