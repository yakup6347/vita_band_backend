import { AppError } from '../middlewares/error.middleware.js';
import { ACTIVITY_CODES, ERROR_CODES, HTTP_STATUS, TIME_RULES } from '../constants/index.js';

// Alan hatalarını toplayıp tek seferde 422 VALIDATION_ERROR olarak fırlatır.
export class FieldErrors {
  constructor() {
    this.items = [];
  }

  add(field, reason, index) {
    this.items.push(index === undefined ? { field, reason } : { index, field, reason });
  }

  get hasErrors() {
    return this.items.length > 0;
  }

  throwIfAny(message = 'Veri doğrulanamadı.') {
    if (this.hasErrors) {
      throw new AppError(message, HTTP_STATUS.UNPROCESSABLE_ENTITY, ERROR_CODES.VALIDATION_ERROR, this.items);
    }
  }
}

// Tek alanlı 422 VALIDATION_ERROR; details her zaman alan adını taşır (endpoint.md §12).
export const fieldError = (field, message) =>
  new AppError(message, HTTP_STATUS.UNPROCESSABLE_ENTITY, ERROR_CODES.VALIDATION_ERROR, [{ field, reason: message }]);

// Metin uzunluğu Unicode kod noktası olarak (VARCHAR(n) utf8mb4 ile aynı ölçü); eşleşmemiş surrogate geçersiz sayılır.
export const hasLoneSurrogate = (s) => /[\uD800-\uDFFF]/u.test(s);
export const charLength = (s) => [...s].length;

// E.164: + ile başlar, ilk rakam 1-9, toplam 8-15 rakam (endpoint.md §8.2).
export const E164_REGEX = /^\+[1-9]\d{7,14}$/;

const isPlainNumber = (v) => typeof v === 'number' && Number.isFinite(v);

// Zorunlu JSON number; [min, max] kapsayıcı aralık.
export const readNumber = (errors, body, field, { min, max, integer = false, index } = {}) => {
  const v = body?.[field];
  if (v === undefined) {
    errors.add(field, 'Zorunlu alan.', index);
    return undefined;
  }
  if (!isPlainNumber(v)) {
    errors.add(field, 'JSON number olmalıdır.', index);
    return undefined;
  }
  if (integer && !Number.isInteger(v)) {
    errors.add(field, 'Tamsayı olmalıdır.', index);
    return undefined;
  }
  if ((min !== undefined && v < min) || (max !== undefined && v > max)) {
    errors.add(field, `${min ?? '-∞'} ile ${max ?? '∞'} arasında olmalıdır.`, index);
    return undefined;
  }
  return v;
};

// Zorunlu JSON boolean ("false" gibi metinler reddedilir).
export const readBoolean = (errors, body, field, { index, optional = false } = {}) => {
  const v = body?.[field];
  if (v === undefined && optional) return undefined;
  if (typeof v !== 'boolean') {
    errors.add(field, 'JSON boolean (true/false) olmalıdır.', index);
    return undefined;
  }
  return v;
};

export const readString = (errors, body, field, { min = 1, max, index, optional = false } = {}) => {
  const v = body?.[field];
  if ((v === undefined || v === null) && optional) return null;
  // Eşleşmemiş UTF-16 surrogate UTF-8 yazımında değişir; sample_id tekrar kontrolünü bozabilir.
  if (typeof v === 'string' && /[\uD800-\uDFFF]/u.test(v)) {
    errors.add(field, 'Geçerli Unicode metni olmalıdır.', index);
    return undefined;
  }
  const length = typeof v === 'string' ? [...v.trim()].length : 0;
  if (typeof v !== 'string' || length < min || (max !== undefined && length > max)) {
    errors.add(field, `${min}-${max ?? '∞'} karakterlik metin olmalıdır.`, index);
    return undefined;
  }
  return v.trim();
};

export const readActivityCode = (errors, body, field = 'activity_code', { index, optional = false } = {}) => {
  const v = body?.[field];
  if ((v === undefined || v === null) && optional) return null;
  if (!ACTIVITY_CODES.includes(v)) {
    errors.add(field, `Geçerli değerler: ${ACTIVITY_CODES.join(', ')}.`, index);
    return undefined;
  }
  return v;
};

const ISO_TS_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;

// Telefon zaman damgası: ISO 8601 (milisaniye/mikrosaniye dahil 1-9 kesir basamağı), geçerli takvim tarihi,
// en fazla 5 dk ileri, en fazla 7 gün geri.
export const readClientTimestamp = (errors, body, field, { index, now = Date.now() } = {}) => {
  const v = body?.[field];
  const m = typeof v === 'string' ? ISO_TS_REGEX.exec(v) : null;
  if (!m) {
    errors.add(field, 'ISO 8601 UTC tarih olmalıdır (ör. 2026-12-02T12:30:15.250Z).', index);
    return undefined;
  }
  const [, yStr, moStr, dStr, hStr, miStr, sStr, frac, tz, tzSign, tzHStr, tzMStr] = m;
  const [year, month, day, hour, minute, second] = [yStr, moStr, dStr, hStr, miStr, sStr].map(Number);
  const tzHour = tz === 'Z' ? 0 : Number(tzHStr);
  const tzMin = tz === 'Z' ? 0 : Number(tzMStr);

  // V8'in 2026-02-29 veya 24:00:00 gibi değerleri sessizce sonraki güne yuvarlamasını engelle
  const cal = new Date(Date.UTC(year, month - 1, day));
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    cal.getUTCFullYear() !== year ||
    cal.getUTCMonth() !== month - 1 ||
    cal.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    tzHour > 23 ||
    tzMin > 59
  ) {
    errors.add(field, 'Geçerli bir takvim tarihi ve saati olmalıdır.', index);
    return undefined;
  }

  const ms = frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0;
  const offsetMin = tz === 'Z' ? 0 : (tzSign === '+' ? 1 : -1) * (tzHour * 60 + tzMin);
  const d = new Date(Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMin * 60 * 1000);

  if (d.getTime() - now > TIME_RULES.MAX_FUTURE_SKEW_MS) {
    errors.add(field, 'Sunucu saatinden 5 dakikadan fazla ileride; telefon saati hatalı olabilir.', index);
    return undefined;
  }
  if (now - d.getTime() > TIME_RULES.MAX_BACKFILL_AGE_MS) {
    errors.add(field, '7 günden eski veri kabul edilmez.', index);
    return undefined;
  }
  return d;
};

// Liste filtreleri için sorgu tarihi: YYYY-MM-DD veya saat dilimli ISO 8601; geçersiz takvim/saat 400.
const QUERY_DATE_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2})))?$/;
export const parseQueryDate = (query, key) => {
  const raw = query?.[key];
  if (raw === undefined) return null;
  const invalid = () => new AppError(`Geçersiz ${key}.`, HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
  if (typeof raw !== 'string' || !raw.trim()) throw invalid();
  const d = new Date(raw);
  const m = QUERY_DATE_REGEX.exec(raw);
  if (!m || !Number.isFinite(d.getTime()) || d.getUTCFullYear() < 1000 || d.getUTCFullYear() > 9999) throw invalid();
  const cal = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (
    cal.getUTCFullYear() !== Number(m[1]) ||
    cal.getUTCMonth() + 1 !== Number(m[2]) ||
    cal.getUTCDate() !== Number(m[3]) ||
    Number(m[4] || 0) > 23 ||
    Number(m[5] || 0) > 59 ||
    Number(m[6] || 0) > 59 ||
    Number(m[7] || 0) > 23 ||
    Number(m[8] || 0) > 59
  ) {
    throw invalid();
  }
  // Yalnız tarih verilen end_date o günün tamamını kapsar (UTC 23:59:59.999; sınırlar dahil).
  if (key === 'end_date' && m[4] === undefined) return new Date(d.getTime() + 24 * 60 * 60 * 1000 - 1);
  return d;
};

// Değer/geçerlilik bayrağı çifti: valid=true ⇒ değer aralıkta, valid=false ⇒ değer null. -1 asla kabul edilmez.
export const readValidatedValue = (errors, body, valueField, validField, { min, max, index }) => {
  const valid = readBoolean(errors, body, validField, { index });
  const v = body?.[valueField];
  if (v === undefined) {
    errors.add(valueField, 'Zorunlu alan (geçersizse null gönderin).', index);
    return { value: undefined, valid };
  }
  if (valid === undefined) return { value: undefined, valid };
  if (!valid) {
    if (v !== null) {
      errors.add(
        valueField,
        `${validField}=false iken null olmalıdır (-1 veya başka bir değer kabul edilmez).`,
        index
      );
    }
    return { value: null, valid: false };
  }
  if (!isPlainNumber(v) || v < min || v > max) {
    errors.add(valueField, `${validField}=true iken ${min}-${max} arasında JSON number olmalıdır.`, index);
    return { value: undefined, valid };
  }
  return { value: v, valid: true };
};

// Bayraksız sensör alanı (/measurements/batch): null = geçersiz ölçüm; sayı ise [min, max] aralığında olmalı. -1 kabul edilmez.
// optional=true ise alan hiç gönderilmediğinde null döner (bilinmeyen değer uydurulmaz).
export const readNullableSensorNumber = (
  errors,
  body,
  field,
  { min, max, integer = false, optional = false, index } = {}
) => {
  if (!Object.prototype.hasOwnProperty.call(body ?? {}, field) || body[field] === undefined) {
    if (optional) return { value: null, valid: false };
    errors.add(field, 'Zorunlu alan (geçersiz ölçüm için null gönderin).', index);
    return { value: undefined, valid: false };
  }
  const v = body[field];
  if (v === null) return { value: null, valid: false };
  if (v === -1) {
    errors.add(field, '-1 kabul edilmez; geçersiz ölçüm için null gönderin.', index);
    return { value: undefined, valid: false };
  }
  if (!isPlainNumber(v) || (integer && !Number.isInteger(v)) || v < min || v > max) {
    const kind = integer ? 'tamsayı' : 'JSON number';
    errors.add(field, `null veya ${min}-${max} arasında ${kind} olmalıdır.`, index);
    return { value: undefined, valid: false };
  }
  return { value: v, valid: true };
};

// 0/1 veya boolean bayrak (/measurements/batch fall_candidate, opsiyonel fall_detected/wear_detected/*_valid)
// optional=true ise undefined veya null gönderildiğinde null döner (bilinmeyen durum false uydurulmaz).
export const readBinaryFlag = (errors, body, field, { index, optional = false, allowNumeric = true } = {}) => {
  if (!Object.prototype.hasOwnProperty.call(body ?? {}, field) || body[field] === undefined) {
    if (optional) return null;
    errors.add(field, allowNumeric ? '0, 1 veya JSON boolean olmalıdır.' : 'JSON boolean (true/false) olmalıdır.', index);
    return undefined;
  }
  const v = body[field];
  if (v === null && optional) return null;
  if (v === false || (allowNumeric && v === 0)) return false;
  if (v === true || (allowNumeric && v === 1)) return true;
  errors.add(
    field,
    optional
      ? allowNumeric
        ? 'null, 0, 1 veya JSON boolean olmalıdır.'
        : 'null veya JSON boolean (true/false) olmalıdır.'
      : allowNumeric
        ? '0, 1 veya JSON boolean olmalıdır.'
        : 'JSON boolean (true/false) olmalıdır.',
    index
  );
  return undefined;
};
