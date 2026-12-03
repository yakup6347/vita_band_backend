import pool from '../config/db.js';
import { AppError } from '../middlewares/error.middleware.js';
import { ERROR_CODES, HTTP_STATUS, MAX_CONFIG_VERSION, TIME_RULES } from '../constants/index.js';
import { isIdString, toBool, toIsoUtc, toNum, toStringId } from '../utils/apiResponse.js';
import { withTransaction } from '../utils/db.js';
import { FieldErrors, readActivityCode, readNumber, readString } from '../utils/validation.js';
import { cancelPendingTransfers, lockUserRow, unassignDevice } from './assignment.helpers.js';
import { deviceSyncState } from './profile-config.service.js';

export const DEVICE_COLUMNS = `id, user_id, device_code, name, battery_level, firmware_version,
  active_activity_code, applied_config_version, profile_id, paired_at, last_seen_at, is_active,
  created_at, updated_at`;

// is_connected saklanmaz: son görülme 60 sn içindeyse true.
export const isConnected = (lastSeenAt, now = Date.now()) => {
  const iso = toIsoUtc(lastSeenAt);
  return iso !== null && now - new Date(iso).getTime() <= TIME_RULES.DEVICE_CONNECTED_WINDOW_MS;
};

export const formatDevice = (row) => ({
  id: toStringId(row.id),
  user_id: toStringId(row.user_id),
  device_code: row.device_code,
  name: row.name,
  profile_id: toStringId(row.profile_id),
  paired_at: toIsoUtc(row.paired_at),
  battery_level: toNum(row.battery_level),
  firmware_version: row.firmware_version ?? null,
  active_activity_code: row.active_activity_code ?? null,
  applied_config_version: toNum(row.applied_config_version),
  last_seen_at: toIsoUtc(row.last_seen_at),
  is_connected: isConnected(row.last_seen_at),
  is_active: toBool(row.is_active),
  created_at: toIsoUtc(row.created_at),
  updated_at: toIsoUtc(row.updated_at),
});

export const getDeviceRow = async (conn, deviceId) => {
  const [rows] = await conn.execute(`SELECT ${DEVICE_COLUMNS} FROM devices WHERE id = ? LIMIT 1`, [deviceId]);
  return rows[0];
};

export const readDeviceRegistration = (body) => {
  const e = new FieldErrors();
  const code = readString(e, body, 'device_code', { max: 64 });
  const name = readString(e, body, 'name', { max: 100 });
  const fw = readString(e, body, 'firmware_version', { max: 50, optional: true });
  e.throwIfAny('Cihaz bilgileri doğrulanamadı.');
  return { code, name, fw };
};

/**
 * Cihazı kaydeder veya aynı kullanıcının pasif kaydını yeniden aktifleştirir.
 * device_code yalnızca emekli olmayan (retired_at IS NULL) kayıtlar arasında benzersizdir; başka hesabın
 * aktif ya da pasif kaydı varsa 409. Çağıran transaction açmış ve users satırını kilitlemiş olmalıdır.
 */
export const registerDevice = async (conn, userId, { code, name, fw }) => {
  const [existing] = await conn.execute(
    'SELECT id, user_id, is_active FROM devices WHERE active_device_code = ? LIMIT 1 FOR UPDATE',
    [code]
  );
  if (existing.length > 0) {
    const dev = existing[0];
    if (String(dev.user_id) !== String(userId)) {
      throw new AppError('Bu bileklik başka bir hesaba kayıtlı.', HTTP_STATUS.CONFLICT, ERROR_CODES.CONFLICT);
    }
    if (Number(dev.is_active) === 1) return { deviceId: dev.id, created: false, reactivated: false };
    // Aynı kullanıcının pasif cihazı: yeniden aktifleştir (endpoint.md §3.6)
    await conn.execute(
      'UPDATE devices SET name = ?, firmware_version = COALESCE(?, firmware_version), is_active = TRUE WHERE id = ?',
      [name, fw, dev.id]
    );
    return { deviceId: dev.id, created: false, reactivated: true };
  }
  const [result] = await conn.execute(
    'INSERT INTO devices (user_id, device_code, name, firmware_version, is_active) VALUES (?, ?, ?, ?, TRUE)',
    [userId, code, name, fw]
  );
  return { deviceId: result.insertId, created: true, reactivated: false };
};

export class DeviceService {
  static async addDevice(userId, body) {
    const reg = readDeviceRegistration(body);
    return withTransaction(async (conn) => {
      await lockUserRow(conn, userId);
      const r = await registerDevice(conn, userId, reg);
      if (!r.created && !r.reactivated) {
        throw new AppError('Bu device_code ile kayıtlı bir cihaz zaten var.', HTTP_STATUS.CONFLICT, ERROR_CODES.CONFLICT);
      }
      return { created: r.created, device: formatDevice(await getDeviceRow(conn, r.deviceId)) };
    });
  }

  static async getUserDevices(userId, { includeInactive = false } = {}) {
    const [rows] = await pool.execute(
      `SELECT ${DEVICE_COLUMNS} FROM devices
       WHERE user_id = ? AND retired_at IS NULL ${includeInactive ? '' : 'AND is_active = TRUE'}
       ORDER BY created_at DESC, id DESC`,
      [userId]
    );
    return { devices: rows.map(formatDevice) };
  }

  // Pasifleştirme: bileklik profilden ayrılır, bekleyen devir iptal edilir; kayıt ve geçmiş korunur.
  static async deactivateDevice(userId, deviceId) {
    if (!isIdString(deviceId)) {
      throw new AppError('Geçersiz cihaz kimliği.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
    }
    const row = await withTransaction(async (conn) => {
      await lockUserRow(conn, userId);
      const [rows] = await conn.execute(
        'SELECT id FROM devices WHERE id = ? AND user_id = ? AND is_active = TRUE AND retired_at IS NULL FOR UPDATE',
        [deviceId, userId]
      );
      if (rows.length === 0) throw new AppError('Cihaz bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
      await unassignDevice(conn, deviceId, 'device_deactivated');
      await cancelPendingTransfers(conn, deviceId);
      await conn.execute('UPDATE devices SET is_active = FALSE WHERE id = ?', [deviceId]);
      return getDeviceRow(conn, deviceId);
    });
    return {
      id: toStringId(row.id),
      is_active: toBool(row.is_active),
      created_at: toIsoUtc(row.created_at),
      updated_at: toIsoUtc(row.updated_at),
    };
  }

  // Tüm alanlar opsiyonel; gönderilmeyen alan değişmez (endpoint.md §3.7).
  static async heartbeat(device, body = {}) {
    const e = new FieldErrors();
    const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
    const sets = [];
    const params = [];

    if (has('firmware_version')) {
      const fw = readString(e, body, 'firmware_version', { max: 50, optional: true });
      sets.push('firmware_version = ?');
      params.push(fw ?? null);
    }
    if (has('battery_level')) {
      const bl = body.battery_level === null ? null : readNumber(e, body, 'battery_level', { min: 0, max: 100, integer: true });
      sets.push('battery_level = ?');
      params.push(bl ?? null);
    }
    if (has('active_activity_code')) {
      const ac = readActivityCode(e, body, 'active_activity_code', { optional: true });
      sets.push('active_activity_code = ?');
      params.push(ac ?? null);
    }
    if (has('applied_config_version')) {
      const cv =
        body.applied_config_version === null
          ? null
          : readNumber(e, body, 'applied_config_version', { min: 1, max: MAX_CONFIG_VERSION, integer: true });
      // Eski istemci alanı doğrulanır; yalnız CFG_OK kayıtlı uygulama sürümünü değiştirebilir.
      void cv;
    }
    e.throwIfAny('Cihaz durumu doğrulanamadı.');

    sets.push('last_seen_at = UTC_TIMESTAMP()');
    const row = await withTransaction(async (conn) => {
      await lockUserRow(conn, device.user_id);
      const [res] = await conn.execute(
        `UPDATE devices SET ${sets.join(', ')} WHERE id = ? AND user_id = ? AND is_active = TRUE AND retired_at IS NULL`,
        [...params, device.id, device.user_id]
      );
      if (res.affectedRows === 0) {
        throw new AppError('Cihaz bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
      }
      // Onaydan sonra farklı/ bilinmeyen aktivite bildirilirse eski onay tekrar dirilmez.
      if (has('active_activity_code')) await conn.execute(`DELETE s FROM device_config_sync s JOIN devices d ON d.id = s.device_id
        WHERE s.device_id = ? AND s.status = 'CFG_OK' AND NOT (s.activity_code <=> d.active_activity_code)`,[device.id]);
      const current = await getDeviceRow(conn,device.id);
      return {...current,config_up_to_date:await deviceSyncState(conn,current)};
    });

    const applied = toNum(row.applied_config_version);

    return {
      device_id: toStringId(row.id),
      battery_level: toNum(row.battery_level),
      firmware_version: row.firmware_version ?? null,
      active_activity_code: row.active_activity_code ?? null,
      applied_config_version: applied,
      config_up_to_date: row.config_up_to_date,
      last_seen_at: toIsoUtc(row.last_seen_at),
      is_connected: isConnected(row.last_seen_at),
      created_at: toIsoUtc(row.created_at),
      updated_at: toIsoUtc(row.updated_at),
    };
  }
}
