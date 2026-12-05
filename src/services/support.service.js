import pool from '../config/db.js';
import { AppError } from '../middlewares/error.middleware.js';
import {
  APP_PLATFORMS,
  APP_VERSION_REGEX,
  ERROR_CODES,
  HTTP_STATUS,
  MAX_SUPPORT_TICKETS_PER_DAY,
  SUPPORT_CATEGORIES,
  SUPPORT_ERROR_CODE_REGEX,
  SUPPORT_TICKET_STATUSES,
} from '../constants/index.js';
import { isIdString, parsePagination, toIsoUtc, toStringId } from '../utils/apiResponse.js';
import { withTransaction } from '../utils/db.js';
import { FieldErrors, readString } from '../utils/validation.js';
import { lockUserRow } from './assignment.helpers.js';

export const formatTicket = (r) => ({
  id: toStringId(r.id),
  category: r.category,
  subject: r.subject,
  message: r.message,
  error_code: r.error_code ?? null,
  app_version: r.app_version ?? null,
  platform: r.platform ?? null,
  os_version: r.os_version ?? null,
  device_model: r.device_model ?? null,
  status: r.status,
  created_at: toIsoUtc(r.created_at),
  updated_at: toIsoUtc(r.updated_at),
});

const has = (body, k) => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined && body[k] !== null;

// Gövdede yoksa uygulama sürümü/platformu, sürüm kontrolü başlıklarından (X-App-*) alınır.
const readTicket = (body, headers) => {
  const e = new FieldErrors();
  if (!SUPPORT_CATEGORIES.includes(body.category)) e.add('category', `Geçerli değerler: ${SUPPORT_CATEGORIES.join(', ')}.`);
  const subject = readString(e, body, 'subject', { max: 150 });
  const message = readString(e, body, 'message', { max: 5000 });

  let errorCode = null;
  if (has(body, 'error_code')) {
    errorCode = typeof body.error_code === 'string' ? body.error_code.trim() : body.error_code;
    if (typeof errorCode !== 'string' || !SUPPORT_ERROR_CODE_REGEX.test(errorCode)) {
      e.add('error_code', '1-64 karakter; harf, rakam ve _ . : - içerebilir (ör. BLE_GATT_133, VALIDATION_ERROR).');
    }
  }

  const headerVersion = headers.version?.trim();
  let appVersion = has(body, 'app_version') ? body.app_version : headerVersion && APP_VERSION_REGEX.test(headerVersion) ? headerVersion : null;
  if (appVersion !== null) {
    appVersion = typeof appVersion === 'string' ? appVersion.trim() : appVersion;
    if (typeof appVersion !== 'string' || !APP_VERSION_REGEX.test(appVersion)) {
      e.add('app_version', 'MAJOR.MINOR.PATCH biçiminde olmalıdır (ör. 1.2.3 veya 1.2.3+45).');
    }
  }

  const headerPlatform = headers.platform?.trim().toLowerCase();
  let platform = has(body, 'platform') ? body.platform : APP_PLATFORMS.includes(headerPlatform) ? headerPlatform : null;
  if (platform !== null) {
    platform = typeof platform === 'string' ? platform.trim().toLowerCase() : platform;
    if (!APP_PLATFORMS.includes(platform)) e.add('platform', 'android veya ios olmalıdır.');
  }

  const osVersion = readString(e, body, 'os_version', { max: 50, optional: true });
  const deviceModel = readString(e, body, 'device_model', { max: 100, optional: true });
  e.throwIfAny('Destek talebi doğrulanamadı.');
  return { category: body.category, subject, message, errorCode, appVersion, platform, osVersion, deviceModel };
};

export class SupportService {
  static async createTicket(userId, body = {}, headers = {}) {
    const t = readTicket(body, headers);
    return withTransaction(async (conn) => {
      // Kullanıcı satırı kilidi günlük sınır sayımını eşzamanlı isteklerde tutarlı kılar.
      const user = await lockUserRow(conn, userId);
      if (!user || Number(user.is_active) !== 1) {
        throw new AppError('Hesap aktif değil.', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED);
      }
      const [[{ n }]] = await conn.execute(
        'SELECT COUNT(*) n FROM support_tickets WHERE user_id = ? AND created_at >= UTC_TIMESTAMP(3) - INTERVAL 1 DAY',
        [userId]
      );
      if (Number(n) >= MAX_SUPPORT_TICKETS_PER_DAY) {
        throw new AppError(
          `24 saatte en fazla ${MAX_SUPPORT_TICKETS_PER_DAY} destek talebi oluşturulabilir.`,
          HTTP_STATUS.TOO_MANY_REQUESTS,
          ERROR_CODES.TOO_MANY_REQUESTS
        );
      }
      const [ins] = await conn.execute(
        `INSERT INTO support_tickets (user_id, category, subject, message, error_code, app_version, platform, os_version, device_model)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [userId, t.category, t.subject, t.message, t.errorCode, t.appVersion, t.platform, t.osVersion, t.deviceModel]
      );
      const [[row]] = await conn.execute('SELECT * FROM support_tickets WHERE id = ?', [ins.insertId]);
      return { ticket: formatTicket(row) };
    });
  }

  static async listTickets(userId, query = {}) {
    const { page, limit, offset } = parsePagination(query);
    if (!Number.isSafeInteger(offset)) {
      throw new AppError('Sayfalama aralığı geçersiz.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
    }
    const where = ['user_id = ?'];
    const params = [userId];
    if (query.status !== undefined) {
      if (!SUPPORT_TICKET_STATUSES.includes(query.status)) {
        throw new AppError('Geçersiz status filtresi.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
      }
      where.push('status = ?');
      params.push(query.status);
    }
    const sql = where.join(' AND ');
    const [[{ total }]] = await pool.execute(`SELECT COUNT(*) total FROM support_tickets WHERE ${sql}`, params);
    const [rows] = await pool.query(
      `SELECT * FROM support_tickets WHERE ${sql} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );
    const t = Number(total);
    return {
      tickets: rows.map(formatTicket),
      pagination: { page, limit, total: t, total_pages: t === 0 ? 0 : Math.ceil(t / limit) },
    };
  }

  static async getTicket(userId, id) {
    if (!isIdString(id)) throw new AppError('Geçersiz talep kimliği.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
    const [[row]] = await pool.execute('SELECT * FROM support_tickets WHERE id = ? AND user_id = ?', [id, userId]);
    if (!row) throw new AppError('Destek talebi bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
    return { ticket: formatTicket(row) };
  }
}
