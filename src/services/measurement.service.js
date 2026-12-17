import pool from '../config/db.js';
import { readScope } from './read-scope.js';
import { AppError } from '../middlewares/error.middleware.js';
import {
  CRITICAL_PERSIST_MAX_GAP_MS,
  CRITICAL_PERSIST_MS,
  ERROR_CODES,
  HTTP_STATUS,
  MAX_CONFIG_VERSION,
  MAX_FLUTTER_MEASUREMENT_BATCH,
  MAX_IMPACT_G,
  MAX_MEASUREMENT_BATCH,
  MAX_STRESS_INDEX,
  MAX_UINT32,
  TIME_RULES,
} from '../constants/index.js';
import { isIdString, parsePagination, toBool, toIsoUtc, toNum, toStringId } from '../utils/apiResponse.js';
import { withTransaction } from '../utils/db.js';
import {
  FieldErrors,
  parseQueryDate,
  readActivityCode,
  readBinaryFlag,
  readBoolean,
  readClientTimestamp,
  readNullableSensorNumber,
  readNumber,
  readString,
  readValidatedValue,
} from '../utils/validation.js';
import { lockUserRow } from './assignment.helpers.js';
import { formatConnection, isConnected, touchDataReceived } from './device.service.js';
import { EventService, buildServerEventKey } from './event.service.js';

export const formatMeasurement = (row) => ({
  id: toStringId(row.id),
  device_id: toStringId(row.device_id),
  profile_id: toStringId(row.profile_id),
  sample_id: row.sample_id,
  measured_at: toIsoUtc(row.measured_at),
  received_at: toIsoUtc(row.received_at),
  activity_code: row.activity_code ?? null,
  config_version: toNum(row.config_version),
  heart_rate_bpm: toNum(row.heart_rate_bpm),
  heart_rate_valid: toBool(row.heart_rate_valid),
  spo2_percent: toNum(row.spo2_percent),
  spo2_valid: toBool(row.spo2_valid),
  gsr_change_pct: toNum(row.gsr_change_pct),
  gsr_baseline_valid: toBool(row.gsr_baseline_valid),
  gsr_raw: toNum(row.gsr_raw),
  gsr_valid: toBool(row.gsr_valid),
  stress_index: toNum(row.stress_index),
  stress_valid: toBool(row.stress_valid),
  fall_candidate: toBool(row.fall_candidate),
  fall_detected: toBool(row.fall_detected),
  impact_g: toNum(row.impact_g),
  severity_level: toNum(row.severity_level),
  movement: row.movement ?? null,
  wear_detected: toBool(row.wear_detected),
});

// DECIMAL sütunlarına yazılacak değerlerin veritabanı hassasiyetine yuvarlanması (-0 → 0)
const roundTo = (factor) => (v) => (v === null ? null : Math.round(v * factor) / factor || 0);
const round2 = roundTo(100);
const round3 = roundTo(1000);
const round4 = roundTo(10000);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;

// İsteğe bağlı geçerlilik bayrağı gönderildiyse değerle çelişmediğini doğrular
const verifyOptionalFlag = (errors, item, flagField, expectedValid, { allowNumeric, valueReady, label, index }) => {
  if (!hasOwn(item, flagField)) return;
  const given = readBinaryFlag(errors, item, flagField, { allowNumeric, index });
  if (given !== undefined && valueReady && given !== expectedValid) {
    errors.add(
      flagField,
      expectedValid
        ? `${label} dolu iken ${flagField} true olmalıdır.`
        : `${label} null iken ${flagField} false olmalıdır.`,
      index
    );
  }
};

// Genişletilmiş (opsiyonel) ölçüm alanları: gönderilmeyen alan null kalır, bilinmeyen kalite uydurulmaz.
const readExtendedFields = (
  errors,
  item,
  { gsrBaselineValid, gsrChangePct, gsrReady, allowNumericFlags, index } = {}
) => {
  const fallDetected = readBinaryFlag(errors, item, 'fall_detected', {
    optional: true,
    allowNumeric: allowNumericFlags,
    index,
  });
  const impactRes = readNullableSensorNumber(errors, item, 'impact_g', {
    min: 0,
    max: MAX_IMPACT_G,
    optional: true,
    index,
  });
  const gsrRawRes = readNullableSensorNumber(errors, item, 'gsr_raw', {
    min: 0,
    max: MAX_UINT32,
    integer: true,
    optional: true,
    index,
  });
  const stressRes = readNullableSensorNumber(errors, item, 'stress_index', {
    min: 0,
    max: MAX_STRESS_INDEX,
    optional: true,
    index,
  });
  const movement = readString(errors, item, 'movement', { min: 1, max: 32, optional: true, index });
  const wearDetected = readBinaryFlag(errors, item, 'wear_detected', {
    optional: true,
    allowNumeric: allowNumericFlags,
    index,
  });

  const gsrRaw = gsrRawRes.value ?? null;
  const stressIndex = round3(stressRes.value ?? null);
  const gsrValid = gsrRaw !== null || Boolean(gsrBaselineValid && gsrChangePct !== null && gsrChangePct !== undefined);
  const stressValid = stressIndex !== null;

  verifyOptionalFlag(errors, item, 'gsr_valid', gsrValid, {
    allowNumeric: allowNumericFlags,
    valueReady: gsrRawRes.value !== undefined && gsrReady,
    label: 'gsr_raw/gsr_change',
    index,
  });
  verifyOptionalFlag(errors, item, 'stress_valid', stressValid, {
    allowNumeric: allowNumericFlags,
    valueReady: stressRes.value !== undefined,
    label: 'stress_index',
    index,
  });

  return {
    fallDetected: fallDetected ?? null,
    impactG: round4(impactRes.value ?? null),
    gsrRaw,
    gsrValid,
    stressIndex,
    stressValid,
    movement: movement ?? null,
    wearDetected: wearDetected ?? null,
  };
};

// v1.2 ucu (/me/devices/:deviceId/measurements): geçerlilik bayraklı tam doğrulama + opsiyonel genişletilmiş alanlar
const validateLegacyItem = (errors, item, index, now) => {
  if (!isPlainObject(item)) {
    errors.add('measurements', 'Her öğe bir JSON nesnesi olmalıdır.', index);
    return null;
  }
  const opt = { index };
  const sampleId = readString(errors, item, 'sample_id', { max: 64, index });
  const measuredAt = readClientTimestamp(errors, item, 'measured_at', { index, now });
  const activityCode = readActivityCode(errors, item, 'activity_code', opt);

  let configVersion = null;
  if (item.config_version === undefined) errors.add('config_version', 'Zorunlu alan (bilinmiyorsa null).', index);
  else if (item.config_version !== null) {
    configVersion = readNumber(errors, item, 'config_version', { min: 1, max: MAX_CONFIG_VERSION, integer: true, index });
  }

  const hr = readValidatedValue(errors, item, 'heart_rate_bpm', 'heart_rate_valid', { min: 30, max: 250, index });
  const spo2 = readValidatedValue(errors, item, 'spo2_percent', 'spo2_valid', { min: 0, max: 100, index });
  const gsr = readValidatedValue(errors, item, 'gsr_change_pct', 'gsr_baseline_valid', { min: 0, max: 999, index });
  const fallCandidate = readBoolean(errors, item, 'fall_candidate', opt);
  const severity = readNumber(errors, item, 'severity_level', { min: 0, max: 2, integer: true, index });
  const ext = readExtendedFields(errors, item, {
    gsrBaselineValid: gsr.valid,
    gsrChangePct: gsr.value,
    gsrReady: gsr.value !== undefined && gsr.valid !== undefined,
    allowNumericFlags: false,
    index,
  });

  return {
    sampleId,
    measuredAt,
    activityCode,
    configVersion,
    heartRateBpm: round2(hr.value ?? null),
    heartRateValid: hr.valid,
    spo2Percent: round2(spo2.value ?? null),
    spo2Valid: spo2.valid,
    gsrChangePct: round2(gsr.value ?? null),
    gsrBaselineValid: gsr.valid,
    fallCandidate,
    severityLevel: severity,
    ...ext,
  };
};

// Flutter ucu (/measurements/batch): öğe bazında doğrulama, kısmi başarı için hata fırlatmaz
const validateFlutterBatchItem = (item, now) => {
  if (!isPlainObject(item)) {
    return { ok: false, sampleId: null, errors: [{ field: 'item', reason: 'Her öğe bir JSON nesnesi olmalıdır.' }] };
  }
  const rawSampleId =
    typeof item.sample_id === 'string' && item.sample_id.trim().length > 0 && [...item.sample_id.trim()].length <= 64
      ? item.sample_id.trim()
      : null;

  const e = new FieldErrors();
  const sampleId = readString(e, item, 'sample_id', { max: 64 });
  const measuredAt = readClientTimestamp(e, item, 'measured_at', { now });
  const activityCode = readActivityCode(e, item, 'activity_code', { optional: true });

  let configVersion = null;
  if (item.config_version !== undefined && item.config_version !== null) {
    configVersion = readNumber(e, item, 'config_version', { min: 1, max: MAX_CONFIG_VERSION, integer: true });
  }

  const hr = readNullableSensorNumber(e, item, 'heart_rate', { min: 30, max: 250 });
  const spo2 = readNullableSensorNumber(e, item, 'spo2', { min: 0, max: 100 });
  const gsr = readNullableSensorNumber(e, item, 'gsr_change', { min: 0, max: 999 });
  const fallCandidate = readBinaryFlag(e, item, 'fall_candidate');
  // Firmware v4 level göndermez: gönderilmezse/null ise önemi sunucu hesaplar (§7.2).
  const severity = item.level === undefined || item.level === null ? null : readNumber(e, item, 'level', { min: 0, max: 2, integer: true });

  verifyOptionalFlag(e, item, 'heart_rate_valid', hr.valid, {
    allowNumeric: true,
    valueReady: hr.value !== undefined,
    label: 'heart_rate',
  });
  verifyOptionalFlag(e, item, 'spo2_valid', spo2.valid, {
    allowNumeric: true,
    valueReady: spo2.value !== undefined,
    label: 'spo2',
  });
  verifyOptionalFlag(e, item, 'gsr_baseline_valid', gsr.valid, {
    allowNumeric: true,
    valueReady: gsr.value !== undefined,
    label: 'gsr_change',
  });

  const ext = readExtendedFields(e, item, {
    gsrBaselineValid: gsr.valid,
    gsrChangePct: gsr.value,
    gsrReady: gsr.value !== undefined,
    allowNumericFlags: true,
  });

  if (e.hasErrors) {
    return { ok: false, sampleId: rawSampleId, errors: e.items };
  }

  return {
    ok: true,
    value: {
      sampleId,
      measuredAt,
      activityCode,
      configVersion,
      heartRateBpm: round2(hr.value),
      heartRateValid: hr.valid,
      spo2Percent: round2(spo2.value),
      spo2Valid: spo2.valid,
      gsrChangePct: round2(gsr.value),
      gsrBaselineValid: gsr.valid,
      fallCandidate,
      severityLevel: severity,
      ...ext,
    },
  };
};

const sameTol = (tol) => (a, b) => (a === null || b === null ? a === b : Math.abs(Number(a) - Number(b)) < tol);
const sameNumber2 = sameTol(0.005);
const sameNumber3 = sameTol(0.0005);
const sameNumber4 = sameTol(0.00005);
const sameId = (a, b) =>
  (a === null || a === undefined ? null : String(a)) === (b === null || b === undefined ? null : String(b));

const isSamePayload = (row, m, profileId) =>
  sameId(row.profile_id, profileId) &&
  new Date(toIsoUtc(row.measured_at)).getTime() === m.measuredAt.getTime() &&
  (row.activity_code ?? null) === m.activityCode &&
  toNum(row.config_version) === m.configVersion &&
  sameNumber2(toNum(row.heart_rate_bpm), m.heartRateBpm) &&
  toBool(row.heart_rate_valid) === m.heartRateValid &&
  sameNumber2(toNum(row.spo2_percent), m.spo2Percent) &&
  toBool(row.spo2_valid) === m.spo2Valid &&
  sameNumber2(toNum(row.gsr_change_pct), m.gsrChangePct) &&
  toBool(row.gsr_baseline_valid) === m.gsrBaselineValid &&
  toNum(row.gsr_raw) === m.gsrRaw &&
  toBool(row.gsr_valid) === m.gsrValid &&
  sameNumber3(toNum(row.stress_index), m.stressIndex) &&
  toBool(row.stress_valid) === m.stressValid &&
  toBool(row.fall_candidate) === m.fallCandidate &&
  toBool(row.fall_detected) === m.fallDetected &&
  sameNumber4(toNum(row.impact_g), m.impactG) &&
  toNum(row.severity_level) === m.severityLevel &&
  (row.movement ?? null) === m.movement &&
  toBool(row.wear_detected) === m.wearDetected;

// Kritik eşik ölçütleri (ölçüm satırı veya doğrulanmış öğe için ortak)
const CRITICAL_TESTS = {
  high_heart_rate: (hr, _o2, t) => hr !== null && hr >= Number(t.hr_critical_high_bpm),
  low_heart_rate: (hr, _o2, t) => hr !== null && hr < Number(t.hr_critical_low_bpm),
  low_spo2: (_hr, o2, t) => o2 !== null && o2 <= Number(t.spo2_critical_low_percent),
};

// level gönderilmediğinde firmware'in eski "5 sn kritik aralıkta kaldı" kuralını sunucu uygular: aynı bileklik ve
// profilde, aralarında 2,5 sn'den uzun boşluk olmayan kesintisiz geçerli kritik gözlemler en az 5 sn sürmeli.
// Geçersiz (null) veya kritik olmayan geçerli ölçüm diziyi böler. Önceki satırlar aynı transaction'da da görünür.
const criticalPersisted = async (conn, { deviceId, profileId }, m, t, eventType) => {
  const test = CRITICAL_TESTS[eventType];
  const end = m.measuredAt.getTime();
  const [rows] = await conn.execute(
    `SELECT measured_at, heart_rate_bpm, heart_rate_valid, spo2_percent, spo2_valid FROM measurements
     WHERE device_id = ? AND profile_id <=> ? AND measured_at >= ? AND measured_at < ?
     ORDER BY measured_at DESC, id DESC LIMIT 200`,
    [deviceId, profileId, new Date(end - CRITICAL_PERSIST_MS - CRITICAL_PERSIST_MAX_GAP_MS), m.measuredAt]
  );
  let previous = end;
  for (const r of rows) {
    const at = new Date(toIsoUtc(r.measured_at)).getTime();
    if (previous - at > CRITICAL_PERSIST_MAX_GAP_MS) return false;
    const hr = toBool(r.heart_rate_valid) ? toNum(r.heart_rate_bpm) : null;
    const o2 = toBool(r.spo2_valid) ? toNum(r.spo2_percent) : null;
    if (!test(hr, o2, t)) return false;
    if (end - at >= CRITICAL_PERSIST_MS) return true;
    previous = at;
  }
  return false;
};

// Geçerli sensörün normale dönmesi ayrı bir gözlemdir; geçersiz/null veri koşulu temizlemez.
// v1.16: fall_candidate yalnızca saklanır, olay açmaz (firmware v4 düşmeyi E,FALL ile bildirir; telefon §7.1).
// Aday penceresindeki (~8 sn) ölçüm düşme koşuluna hiç dokunmaz: ne açar ne temizler; sonraki normal ölçüm temizler.
const serverConditionsFor = async (conn, ctx, m, t) => {
  const observations = m.fallDetected === true ? [{eventType:'fall',severity:'critical'}]
    : m.fallCandidate ? [] : [{eventType:'fall',severity:null}];
  if (!t || Number(t.is_enabled) !== 1) return observations;
  const hr = m.heartRateValid ? m.heartRateBpm : null;
  const o2 = m.spo2Valid ? m.spo2Percent : null;
  const classify = async (eventType, warn) => {
    if (CRITICAL_TESTS[eventType](hr, o2, t)) {
      if (m.severityLevel === 2) return 'critical';
      if (m.severityLevel === null && await criticalPersisted(conn, ctx, m, t, eventType)) return 'critical';
      return 'warning';
    }
    return warn ? 'warning' : null;
  };
  if (m.heartRateValid && t.hr_warning_high_bpm !== null && t.hr_critical_high_bpm !== null) {
    observations.push({eventType:'high_heart_rate',severity:await classify('high_heart_rate',m.heartRateBpm >= Number(t.hr_warning_high_bpm))});
  }
  if (m.heartRateValid && t.hr_warning_low_bpm !== null && t.hr_critical_low_bpm !== null) {
    observations.push({eventType:'low_heart_rate',severity:await classify('low_heart_rate',m.heartRateBpm < Number(t.hr_warning_low_bpm))});
  }
  if (m.spo2Valid && t.spo2_warning_low_percent !== null && t.spo2_critical_low_percent !== null) {
    observations.push({eventType:'low_spo2',severity:await classify('low_spo2',m.spo2Percent <= Number(t.spo2_warning_low_percent))});
  }
  return observations;
};

// Ortak ölçüm kaydetme çekirdeği: her iki toplu gönderim ucu aynı kural ve olay mantığını paylaşır.
const persistMeasurementItem = async (conn, { userId, deviceId, profileId, thresholds, now }, m) => {
  const [existing] = await conn.execute(
    'SELECT * FROM measurements WHERE device_id = ? AND sample_id = ? LIMIT 1',
    [deviceId, m.sampleId]
  );
  if (existing.length > 0) {
    const row = existing[0];
    return { kind: isSamePayload(row, m, profileId) ? 'duplicate' : 'conflict', row };
  }

  const [ins] = await conn.execute(
    `INSERT INTO measurements (
       device_id, profile_id, sample_id, measured_at, activity_code, config_version,
       heart_rate_bpm, heart_rate_valid, spo2_percent, spo2_valid,
       gsr_change_pct, gsr_baseline_valid, gsr_raw, gsr_valid,
       stress_index, stress_valid, fall_candidate, fall_detected, impact_g,
       severity_level, movement, wear_detected
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      deviceId,
      profileId,
      m.sampleId,
      m.measuredAt,
      m.activityCode,
      m.configVersion,
      m.heartRateBpm,
      m.heartRateValid ? 1 : 0,
      m.spo2Percent,
      m.spo2Valid ? 1 : 0,
      m.gsrChangePct,
      m.gsrBaselineValid ? 1 : 0,
      m.gsrRaw,
      m.gsrValid ? 1 : 0,
      m.stressIndex,
      m.stressValid ? 1 : 0,
      m.fallCandidate ? 1 : 0,
      m.fallDetected === null ? null : m.fallDetected ? 1 : 0,
      m.impactG,
      m.severityLevel,
      m.movement,
      m.wearDetected === null ? null : m.wearDetected ? 1 : 0,
    ]
  );
  const [[saved]] = await conn.execute('SELECT id, measured_at, received_at FROM measurements WHERE id = ?', [
    ins.insertId,
  ]);

  // 10 dakikadan eski (tamponlanmış) ölçümler olay üretmez
  if (now - m.measuredAt.getTime() <= TIME_RULES.EVENT_FRESHNESS_MS) {
    for (const {eventType,severity} of await serverConditionsFor(conn,{deviceId,profileId},m,thresholds)) {
      await EventService.observeCondition(conn, {
        userId,
        deviceId,
        profileId,
        severity,
        source: 'server',
        measurementId: ins.insertId,
        eventKey: buildServerEventKey(m.sampleId, eventType),
        eventType,
        observedAt: m.measuredAt,
        activityCode: m.activityCode,
      });
    }
  }
  return { kind: 'created', row: saved };
};

// last_seen_at yalnızca ileri gider; gelecek zaman damgası şimdiye kırpılır
const touchDeviceLastSeen = async (conn, deviceId, maxMeasured, now) => {
  if (maxMeasured === null) return;
  const seen = new Date(Math.min(maxMeasured.getTime(), now));
  await conn.execute('UPDATE devices SET last_seen_at = GREATEST(COALESCE(last_seen_at, ?), ?) WHERE id = ?', [
    seen,
    seen,
    deviceId,
  ]);
};

// --- Okuma sorgu planları (QA L5/L7: 300 bin satırlı bileklikte 'son ölçüm' 3,4 sn sürüyordu) ---
// devices üzerinden JOIN edilince MySQL kullanıcının tüm ölçümlerini okuyup sıralıyor (filesort).
// Sabit profile_id / device_id ile (measured_at) indeksi ters taranır ve LIMIT anında durur.
const ORDER_NEWEST = 'ORDER BY m.measured_at DESC, m.id DESC';
const fromByProfile = 'measurements m FORCE INDEX (idx_measurements_profile_time) STRAIGHT_JOIN devices d ON m.device_id = d.id';
const fromByDevice = 'measurements m FORCE INDEX (idx_measurements_device_time) STRAIGHT_JOIN devices d ON m.device_id = d.id';

const userDeviceIds = async (userId) => {
  const [rows] = await pool.execute('SELECT id FROM devices WHERE user_id = ? ORDER BY id', [userId]);
  return rows.map((r) => String(r.id));
};

// Kapsamdaki en yeni satır (extraSql: ek filtre, ör. geçerli değer). Profil kapsamı tek ters tarama;
// kullanıcı kapsamı bileklik başına bir ters tarama + UNION ALL ile birleşir.
const newestRow = async (userId, scope, columns, extraSql = 'TRUE') => {
  const scoped = readScope(userId, scope);
  if (scope.profileId !== undefined) {
    const [rows] = await pool.execute(
      `SELECT ${columns} FROM ${fromByProfile} WHERE ${scoped.sql} AND ${extraSql} ${ORDER_NEWEST} LIMIT 1`,
      scoped.params
    );
    return rows[0];
  }
  const ids = await userDeviceIds(userId);
  if (ids.length === 0) return undefined;
  const part = `(SELECT ${columns}, m.id AS __id FROM ${fromByDevice} WHERE m.device_id = ? AND ${scoped.sql} AND ${extraSql} ${ORDER_NEWEST} LIMIT 1)`;
  const [rows] = await pool.execute(
    `SELECT * FROM (${ids.map(() => part).join(' UNION ALL ')}) x ORDER BY x.measured_at DESC, x.__id DESC LIMIT 1`,
    ids.flatMap((id) => [id, ...scoped.params])
  );
  return rows[0];
};

export class MeasurementService {
  // POST /me/devices/:deviceId/measurements (endpoint.md §4.1 — v1.2 geriye dönük uyumlu uç)
  static async recordBatch(device, body = {}) {
    const list = body?.measurements;
    if (!Array.isArray(list) || list.length < 1 || list.length > MAX_MEASUREMENT_BATCH) {
      throw new AppError(
        `measurements 1-${MAX_MEASUREMENT_BATCH} öğeli bir dizi olmalıdır.`,
        HTTP_STATUS.UNPROCESSABLE_ENTITY,
        ERROR_CODES.VALIDATION_ERROR,
        [{ field: 'measurements', reason: 'Dizi boyutu geçersiz.' }]
      );
    }

    const now = Date.now();
    const errors = new FieldErrors();
    const items = list.map((item, index) => validateLegacyItem(errors, item, index, now));
    errors.throwIfAny('Sensör verisi doğrulanamadı.');

    return withTransaction(async (conn) => {
      // Kilit sırası users → devices: eşleştirme/aktarım işlemleriyle tutarlı.
      const userRow = await lockUserRow(conn, device.user_id);
      if (!userRow || Number(userRow.is_active) !== 1) {
        throw new AppError('Kullanıcı hesabı aktif değil.', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED);
      }
      const [deviceNow] = await conn.execute(
        'SELECT profile_id FROM devices WHERE id = ? AND user_id = ? AND is_active = TRUE AND retired_at IS NULL FOR UPDATE',
        [device.id, device.user_id]
      );
      if (deviceNow.length === 0) {
        throw new AppError('Cihaz bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
      }
      const profileId = deviceNow[0].profile_id;
      const [thresholdRows] = await conn.execute(profileId === null ? 'SELECT * FROM thresholds WHERE user_id = ? LIMIT 1' : 'SELECT * FROM profile_thresholds WHERE profile_id = ? AND user_id = ? LIMIT 1', profileId === null ? [device.user_id] : [profileId,device.user_id]);
      const thresholds = thresholdRows[0];

      const results = [];
      let maxMeasured = null;
      for (const m of items) {
        const { kind, row } = await persistMeasurementItem(
          conn,
          { userId: device.user_id, deviceId: device.id, profileId, thresholds, now },
          m
        );
        results.push({
          sample_id: m.sampleId,
          status: kind,
          measurement_id: toStringId(row.id),
          measured_at: toIsoUtc(row.measured_at),
          received_at: toIsoUtc(row.received_at),
        });
        if (kind === 'created' && (maxMeasured === null || m.measuredAt > maxMeasured)) {
          maxMeasured = m.measuredAt;
        }
      }

      await touchDeviceLastSeen(conn, device.id, maxMeasured, now);
      // Yeni veya tekrar gönderilmiş (duplicate) öğe: telefon → sunucu aktarımı başarılı.
      if (results.some((r) => r.status === 'created' || r.status === 'duplicate')) await touchDataReceived(conn, device.id);
      const count = (s) => results.filter((r) => r.status === s).length;
      return {
        device_id: device.id,
        created_count: count('created'),
        duplicate_count: count('duplicate'),
        conflict_count: count('conflict'),
        results,
      };
    });
  }

  // POST /measurements/batch (endpoint.md §4.4 — Flutter toplu ölçüm, kısmi başarı)
  static async recordProfileBatch(userId, body = {}) {
    if (!isPlainObject(body)) {
      throw new AppError('İstek gövdesi bir JSON nesnesi olmalıdır.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
    }

    const e = new FieldErrors();
    if (body.profile_id === undefined || body.profile_id === null) e.add('profile_id', 'Zorunlu alan.');
    else if (!isIdString(body.profile_id)) e.add('profile_id', 'Pozitif bir kimlik olmalıdır.');

    if (body.device_id === undefined || body.device_id === null) e.add('device_id', 'Zorunlu alan.');
    else if (!isIdString(body.device_id)) e.add('device_id', 'Pozitif bir kimlik olmalıdır.');

    if (
      !Array.isArray(body.measurements) ||
      body.measurements.length < 1 ||
      body.measurements.length > MAX_FLUTTER_MEASUREMENT_BATCH
    ) {
      e.add('measurements', `1-${MAX_FLUTTER_MEASUREMENT_BATCH} öğeli bir dizi olmalıdır.`);
    }
    e.throwIfAny('Toplu ölçüm isteği doğrulanamadı.');

    const profileId = String(body.profile_id);
    const deviceId = String(body.device_id);
    const now = Date.now();
    const parsedItems = body.measurements.map((item) => validateFlutterBatchItem(item, now));

    return withTransaction(async (conn) => {
      // Kilit sırası: users → devices → profiles
      const userRow = await lockUserRow(conn, userId);
      if (!userRow || Number(userRow.is_active) !== 1) {
        throw new AppError('Kullanıcı hesabı aktif değil.', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED);
      }

      const [devRows] = await conn.execute(
        'SELECT id, profile_id FROM devices WHERE id = ? AND user_id = ? AND is_active = TRUE AND retired_at IS NULL FOR UPDATE',
        [deviceId, userId]
      );
      if (devRows.length === 0) {
        throw new AppError('Bileklik bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
      }

      const [profRows] = await conn.execute(
        'SELECT id FROM profiles WHERE id = ? AND user_id = ? AND deleted_at IS NULL FOR SHARE',
        [profileId, userId]
      );
      if (profRows.length === 0) {
        throw new AppError('Profil bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
      }

      if (devRows[0].profile_id === null || String(devRows[0].profile_id) !== profileId) {
        throw new AppError(
          'Bu bileklik belirtilen profile atanmış değil.',
          HTTP_STATUS.CONFLICT,
          ERROR_CODES.CONFLICT
        );
      }

      const [thresholdRows] = await conn.execute('SELECT * FROM profile_thresholds WHERE profile_id = ? AND user_id = ? LIMIT 1', [profileId,userId]);
      const thresholds = thresholdRows[0];

      const results = [];
      let maxMeasured = null;
      for (const parsed of parsedItems) {
        if (!parsed.ok) {
          results.push({
            sample_id: parsed.sampleId,
            status: 'failed',
            measurement_id: null,
            error: parsed.errors,
          });
          continue;
        }
        const m = parsed.value;
        const { kind, row } = await persistMeasurementItem(
          conn,
          { userId, deviceId, profileId, thresholds, now },
          m
        );
        if (kind === 'created') {
          results.push({
            sample_id: m.sampleId,
            status: 'saved',
            measurement_id: toStringId(row.id),
          });
          if (maxMeasured === null || m.measuredAt > maxMeasured) maxMeasured = m.measuredAt;
        } else if (kind === 'duplicate') {
          results.push({
            sample_id: m.sampleId,
            status: 'duplicate',
            measurement_id: toStringId(row.id),
          });
        } else {
          results.push({
            sample_id: m.sampleId,
            status: 'failed',
            measurement_id: toStringId(row.id),
            error: [
              {
                field: 'sample_id',
                reason: 'Aynı sample_id farklı ölçüm verisiyle veya farklı profil altında zaten kayıtlı.',
              },
            ],
          });
        }
      }

      await touchDeviceLastSeen(conn, deviceId, maxMeasured, now);
      if (results.some((r) => r.status === 'saved' || r.status === 'duplicate')) await touchDataReceived(conn, deviceId);
      const count = (s) => results.filter((r) => r.status === s).length;
      return {
        profile_id: profileId,
        device_id: deviceId,
        total_count: results.length,
        saved_count: count('saved'),
        duplicate_count: count('duplicate'),
        failed_count: count('failed'),
        results,
      };
    });
  }

  static async getLastValidValues(userId, scope = {}) {
    const pick = async (valueCol, validCol) => {
      const row = await newestRow(userId, scope, `m.${valueCol} AS value, m.measured_at`, `m.${validCol} = TRUE AND m.${valueCol} IS NOT NULL`);
      return row ? { value: toNum(row.value), measured_at: toIsoUtc(row.measured_at) } : null;
    };
    return {
      heart_rate_bpm: await pick('heart_rate_bpm', 'heart_rate_valid'),
      spo2_percent: await pick('spo2_percent', 'spo2_valid'),
      gsr_change_pct: await pick('gsr_change_pct', 'gsr_baseline_valid'),
    };
  }

  static async getLatestRow(userId, scope = {}) {
    const row = await newestRow(userId, scope, 'm.*');
    if (row) delete row.__id;
    return row;
  }

  static async getLatestMeasurement(userId, scope = {}) {
    const latest = await this.getLatestRow(userId, scope);
    return {
      measurement: latest ? formatMeasurement(latest) : null,
      last_valid: await this.getLastValidValues(userId, scope),
    };
  }

  static async getMeasurementHistory(userId, query = {}, scope = {}) {
    const { page, limit, offset } = parsePagination(query);
    if (!Number.isSafeInteger(offset)) {
      throw new AppError('Sayfalama aralığı geçersiz.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
    }
    const scoped = readScope(userId, scope);
    const where = [scoped.sql];
    const params = [...scoped.params];

    // Takvim ve saat dilimi doğrulaması ortak (30 Şubat, saat dilimsiz tarih-saat → 400)
    const start = parseQueryDate(query, 'start_date');
    const end = parseQueryDate(query, 'end_date');
    if (start && end && start > end) {
      throw new AppError('start_date, end_date değerinden sonra olamaz.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
    }
    if (start) {
      where.push('m.measured_at >= ?');
      params.push(start);
    }
    if (end) {
      where.push('m.measured_at <= ?');
      params.push(end);
    }
    if (query.device_id !== undefined) {
      if (!isIdString(query.device_id)) {
        throw new AppError('Geçersiz device_id parametresi.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
      }
      where.push('m.device_id = ?');
      params.push(query.device_id);
    }
    // Plan seçimi (yukarıdaki not): profil kapsamı profil indeksi; tek bileklik (filtre veya kullanıcının tek
    // bilekliği) bileklik indeksi. Çok bileklikli kullanıcı kapsamı birleşik sıralama gerektirir (GELISTIRME_DURUMU §2).
    let from = 'measurements m JOIN devices d ON m.device_id = d.id';
    if (scope.profileId !== undefined) {
      from = fromByProfile;
    } else if (query.device_id !== undefined) {
      from = fromByDevice;
    } else {
      const ids = await userDeviceIds(userId);
      if (ids.length === 1) {
        where.push('m.device_id = ?');
        params.push(ids[0]);
        from = fromByDevice;
      }
    }
    const whereSql = where.join(' AND ');

    const [[{ total }]] = await pool.execute(`SELECT COUNT(*) AS total FROM ${from} WHERE ${whereSql}`, params);
    const [rows] = await pool.query(
      `SELECT m.* FROM ${from} WHERE ${whereSql} ${ORDER_NEWEST} LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const totalNum = Number(total);
    return {
      measurements: rows.map(formatMeasurement),
      pagination: { page, limit, total: totalNum, total_pages: totalNum === 0 ? 0 : Math.ceil(totalNum / limit) },
    };
  }

  static async getHealthSummary(userId, scope = {}) {
    const deviceScope = readScope(userId, scope, { owner: 'd.user_id', profile: 'd.profile_id' });
    const eventScope = readScope(userId, scope, { owner: 'e.user_id', profile: 'e.profile_id' });
    const latest = await this.getLatestRow(userId, scope);
    const [deviceRows] = await pool.execute(
      `SELECT id, name, battery_level, active_activity_code, last_seen_at, ble_state, ble_state_changed_at,
         last_ble_connected_at, last_ble_disconnected_at, last_disconnect_reason, last_status_at,
         last_data_received_at, created_at, updated_at
       FROM devices d WHERE ${deviceScope.sql} AND is_active = TRUE AND retired_at IS NULL
       ORDER BY last_seen_at IS NULL, last_seen_at DESC, id DESC LIMIT 1`,
      deviceScope.params
    );
    const [[{ active_count: activeCount }]] = await pool.execute(
      `SELECT COUNT(*) AS active_count FROM events e
       WHERE ${eventScope.sql} AND is_test = FALSE AND status IN ('pending', 'escalated')`,
      eventScope.params
    );
    const dev = deviceRows[0];

    return {
      user_id: toStringId(userId),
      latest_measurement: latest
        ? {
            profile_id: toStringId(latest.profile_id),
            heart_rate_bpm: toNum(latest.heart_rate_bpm),
            heart_rate_valid: toBool(latest.heart_rate_valid),
            spo2_percent: toNum(latest.spo2_percent),
            spo2_valid: toBool(latest.spo2_valid),
            gsr_change_pct: toNum(latest.gsr_change_pct),
            gsr_baseline_valid: toBool(latest.gsr_baseline_valid),
            fall_candidate: toBool(latest.fall_candidate),
            fall_detected: toBool(latest.fall_detected),
            impact_g: toNum(latest.impact_g),
            severity_level: toNum(latest.severity_level),
            activity_code: latest.activity_code ?? null,
            measured_at: toIsoUtc(latest.measured_at),
            received_at: toIsoUtc(latest.received_at),
          }
        : null,
      last_valid: await this.getLastValidValues(userId, scope),
      device: dev
        ? {
            id: toStringId(dev.id),
            name: dev.name,
            battery_level: toNum(dev.battery_level),
            active_activity_code: dev.active_activity_code ?? null,
            last_seen_at: toIsoUtc(dev.last_seen_at),
            is_connected: isConnected(dev.last_seen_at),
            connection: formatConnection(dev),
            created_at: toIsoUtc(dev.created_at),
            updated_at: toIsoUtc(dev.updated_at),
          }
        : null,
      active_event_count: Number(activeCount),
    };
  }
}
