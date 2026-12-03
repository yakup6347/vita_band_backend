import { sendError } from '../utils/apiResponse.js';
import { ERROR_CODES, HTTP_STATUS } from '../constants/index.js';
import { env } from '../config/env.js';

export class AppError extends Error {
  constructor(
    message,
    statusCode = HTTP_STATUS.BAD_REQUEST,
    code = null,
    details = null
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code || AppError.defaultCodeForStatus(statusCode);
    this.details = details;
  }

  static defaultCodeForStatus(statusCode) {
    switch (statusCode) {
      case HTTP_STATUS.BAD_REQUEST:
        return ERROR_CODES.BAD_REQUEST;
      case HTTP_STATUS.UNAUTHORIZED:
        return ERROR_CODES.UNAUTHORIZED;
      case HTTP_STATUS.FORBIDDEN:
        return ERROR_CODES.FORBIDDEN;
      case HTTP_STATUS.NOT_FOUND:
        return ERROR_CODES.NOT_FOUND;
      case HTTP_STATUS.CONFLICT:
        return ERROR_CODES.CONFLICT;
      case HTTP_STATUS.PAYLOAD_TOO_LARGE:
        return ERROR_CODES.PAYLOAD_TOO_LARGE;
      case HTTP_STATUS.UNPROCESSABLE_ENTITY:
        return ERROR_CODES.VALIDATION_ERROR;
      default:
        // Diğer 4xx (ör. 405, 412, 415, 416) istemci hatasıdır; 5xx her zaman sunucu hatası
        return statusCode >= 400 && statusCode < 500 ? ERROR_CODES.BAD_REQUEST : ERROR_CODES.INTERNAL_SERVER_ERROR;
    }
  }
}

// Bizim fırlatmadığımız 4xx hatalar için (express, body-parser) Türkçe genel mesajlar
const GENERIC_MESSAGES = {
  [HTTP_STATUS.BAD_REQUEST]: 'Geçersiz istek.',
  [HTTP_STATUS.PAYLOAD_TOO_LARGE]: 'İstek gövdesi izin verilen boyutu aşıyor.',
  415: 'Desteklenmeyen içerik türü veya karakter kodlaması.',
};

export const errorHandler = (err, _req, res, _next) => {
  const isAppError = err instanceof AppError;
  const rawStatus = Number(err.statusCode || err.status);
  let statusCode = rawStatus >= 400 && rawStatus < 600 ? rawStatus : HTTP_STATUS.INTERNAL_SERVER_ERROR;
  // error.code yalnızca kendi hatalarımızdan alınır; Node/fs/mysql iç kodları (EACCES, ENOSPC...) sızdırılmaz
  let code = isAppError ? err.code : AppError.defaultCodeForStatus(statusCode);
  let message = isAppError
    ? err.message
    : statusCode < 500
      ? GENERIC_MESSAGES[statusCode] || 'İstek işlenemedi.'
      : err.message || 'Sunucu hatası meydana geldi.';
  let details = isAppError ? (err.details ?? null) : null;

  // Express JSON body syntax hatasi
  if (err.type === 'entity.parse.failed') {
    statusCode = HTTP_STATUS.BAD_REQUEST;
    code = ERROR_CODES.BAD_REQUEST;
    message = 'Geçersiz JSON formatı.';
  } else if (err.code === 'ER_DUP_ENTRY') {
    statusCode = HTTP_STATUS.CONFLICT;
    code = ERROR_CODES.CONFLICT;
    message = 'Mükerrer kayıt tespit edildi.';
  } else if (err.code === 'ER_CHECK_CONSTRAINT_VIOLATED') {
    statusCode = HTTP_STATUS.UNPROCESSABLE_ENTITY;
    code = ERROR_CODES.VALIDATION_ERROR;
    message = 'Veritabanı veri doğrulama kuralı ihlal edildi.';
  } else if (
    ['ER_WARN_DATA_OUT_OF_RANGE', 'ER_DATA_TOO_LONG', 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD'].includes(err.code)
  ) {
    // Güvenlik ağı: API doğrulamasından kaçan, sütun türüne sığmayan değer → 500 yerine 422
    statusCode = HTTP_STATUS.UNPROCESSABLE_ENTITY;
    code = ERROR_CODES.VALIDATION_ERROR;
    message = 'Bir alan değeri veritabanındaki izin verilen aralığın veya uzunluğun dışında.';
  } else if (err.code === 'ER_LOCK_DEADLOCK' || err.code === 'ER_LOCK_WAIT_TIMEOUT') {
    statusCode = HTTP_STATUS.CONFLICT;
    code = ERROR_CODES.CONFLICT;
    message = 'İşlem eşzamanlı başka bir işlemle çakıştı; lütfen tekrar deneyin.';
  } else if (err.code === 'ER_NO_REFERENCED_ROW_2') {
    statusCode = HTTP_STATUS.NOT_FOUND;
    code = ERROR_CODES.NOT_FOUND;
    message = 'İlişkili kayıt bulunamadı.';
  }

  if (statusCode >= 500) {
    code = ERROR_CODES.INTERNAL_SERVER_ERROR;
    console.error(`❌ [Hata] ${statusCode} - ${message}`);
    if (err.stack && !env.IS_PROD) {
      console.error(err.stack);
    }
    if (env.IS_PROD) {
      message = 'Sunucu hatası meydana geldi.';
      details = null;
    }
  }

  return sendError(res, message, statusCode, code, details);
};
