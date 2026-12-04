import pool from '../config/db.js';
import { AppError } from '../middlewares/error.middleware.js';
import {
  CONNECTION_EVENT_TYPES,
  DISCONNECT_REASONS,
  ERROR_CODES,
  HTTP_STATUS,
  INT32_MAX,
  INT32_MIN,
  MAX_CONFIG_VERSION,
  MAX_CONNECTION_EVENTS_PER_REQUEST,
  TIME_RULES,
} from '../constants/index.js';
import { isIdString, parsePagination, toBool, toIsoUtc, toNum, toStringId } from '../utils/apiResponse.js';
import { withTransaction } from '../utils/db.js';
import {
  FieldErrors,
  parseQueryDate,
  readActivityCode,
  readClientTimestamp,
  readNumber,
  readString,
} from '../utils/validation.js';
import { cancelPendingTransfers, lockUserRow, unassignDevice } from './assignment.helpers.js';
import { deviceSyncState } from './profile-config.service.js';

export const DEVICE_COLUMNS = `id, user_id, device_code, name, battery_level, firmware_version,
  active_activity_code, applied_config_version, profile_id, paired_at, last_seen_at, is_active,
  ble_state, ble_state_changed_at, last_ble_connected_at, last_ble_disconnected_at, last_disconnect_reason,
  last_status_at, last_data_received_at, created_at, updated_at`;

// is_connected saklanmaz: son görülme 60 sn içindeyse true.
export const isConnected = (lastSeenAt, now = Date.now()) => {
  const iso = toIsoUtc(lastSeenAt);
  return iso !== null && now - new Date(iso).getTime() <= TIME_RULES.DEVICE_CONNECTED_WINDOW_MS;
};

const withinMs = (value, windowMs, now) => {
  const iso = toIsoUtc(value);
  return iso !== null && now - new Date(iso).getTime() <= windowMs;
};
const latestDate = (...values) =>
  values.map(toIsoUtc).filter(Boolean).sort().pop() ?? null;

// BLE (telefon ↔ bileklik) ve backend aktarımı (telefon → sunucu) ayrı hesaplanır (endpoint.md §3.14).
// ble_status: unknown | connected | stale | disconnected; transfer_status: none | active | idle
export const formatConnection = (row, now = Date.now()) => {
  let bleStatus = 'unknown';
  if (row.ble_state === 'disconnected') bleStatus = 'disconnected';
  else if (row.ble_state === 'connected') {
    const lastContact = latestDate(row.last_status_at, row.last_data_received_at);
    bleStatus = withinMs(lastContact, TIME_RULES.BLE_STATUS_STALE_MS, now) ? 'connected' : 'stale';
  }
  const reason = row.last_disconnect_reason ?? null;
  return {
    ble_status: bleStatus,
    ble_state_changed_at: toIsoUtc(row.ble_state_changed_at),
    last_ble_connected_at: toIsoUtc(row.last_ble_connected_at),
    last_ble_disconnected_at: toIsoUtc(row.last_ble_disconnected_at),
    last_disconnect_reason: reason,
    last_disconnect_unexpected: reason === null ? null : reason !== 'user_requested',
    transfer_status:
      row.last_data_received_at == null
        ? 'none'
        : withinMs(row.last_data_received_at, TIME_RULES.TRANSFER_ACTIVE_WINDOW_MS, now)
          ? 'active'
          : 'idle',
    last_data_received_at: toIsoUtc(row.last_data_received_at),
    last_status_at: toIsoUtc(row.last_status_at),
  };
};

// Sunucunun bu bileklikten başarılı veri aldığı an (ölçüm/olay transaction'ı içinde çağrılır).
export const touchDataReceived = (conn, deviceId) =>
  conn.execute('UPDATE devices SET last_data_received_at = UTC_TIMESTAMP(3) WHERE id = ?', [deviceId]);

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
  connection: formatConnection(row),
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
    assertJsonObject(body);
    const e = new FieldErrors();
    const snapshot = readStatusSnapshot(e, body);
    e.throwIfAny('Cihaz durumu doğrulanamadı.');

    const row = await withTransaction(async (conn) => {
      await lockActiveDevice(conn, device);
      await applyStatusSnapshot(conn, device.id, snapshot);
      const current = await getDeviceRow(conn, device.id);
      return { ...current, config_up_to_date: await deviceSyncState(conn, current) };
    });

    return {
      device_id: toStringId(row.id),
      battery_level: toNum(row.battery_level),
      firmware_version: row.firmware_version ?? null,
      active_activity_code: row.active_activity_code ?? null,
      applied_config_version: toNum(row.applied_config_version),
      config_up_to_date: row.config_up_to_date,
      last_seen_at: toIsoUtc(row.last_seen_at),
      is_connected: isConnected(row.last_seen_at),
      connection: formatConnection(row),
      created_at: toIsoUtc(row.created_at),
      updated_at: toIsoUtc(row.updated_at),
    };
  }

  // POST /me/devices/:deviceId/status (endpoint.md §3.14): anlık durum + BLE bağlantı olayları.
  static async reportStatus(device, body = {}) {
    assertJsonObject(body);
    const e = new FieldErrors();
    const snapshot = readStatusSnapshot(e, body);
    const events = readConnectionEvents(e, body);
    e.throwIfAny('Cihaz durumu doğrulanamadı.');

    return withTransaction(async (conn) => {
      const dev = await lockActiveDevice(conn, device);
      await applyStatusSnapshot(conn, device.id, snapshot);

      const results = [];
      for (const ev of events) {
        const [[existing]] = await conn.execute(
          'SELECT * FROM device_connection_events WHERE device_id = ? AND client_event_id = ?',
          [device.id, ev.eventId]
        );
        if (existing) {
          const same =
            existing.event_type === ev.type &&
            toIsoUtc(existing.occurred_at) === ev.occurredAt.toISOString() &&
            (existing.reason ?? null) === ev.reason &&
            (existing.platform_code === null ? null : Number(existing.platform_code)) === ev.platformCode;
          results.push(
            same
              ? { event_id: ev.eventId, status: 'duplicate', connection_event_id: toStringId(existing.id) }
              : {
                  event_id: ev.eventId,
                  status: 'conflict',
                  connection_event_id: toStringId(existing.id),
                  error: [{ field: 'event_id', reason: 'Aynı event_id farklı bağlantı verisiyle zaten kayıtlı.' }],
                }
          );
          continue;
        }
        const [ins] = await conn.execute(
          `INSERT INTO device_connection_events
             (device_id, user_id, profile_id, client_event_id, event_type, reason, is_unexpected, platform_code, occurred_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            device.id,
            device.user_id,
            dev.profile_id,
            ev.eventId,
            ev.type,
            ev.reason,
            ev.type === 'disconnected' && ev.reason !== 'user_requested' ? 1 : 0,
            ev.platformCode,
            ev.occurredAt,
          ]
        );
        results.push({ event_id: ev.eventId, status: 'saved', connection_event_id: toStringId(ins.insertId) });
      }

      if (results.some((r) => r.status === 'saved')) await recomputeBleState(conn, device.id);

      const current = await getDeviceRow(conn, device.id);
      const count = (st) => results.filter((r) => r.status === st).length;
      return {
        device: formatDevice(current),
        config_up_to_date: await deviceSyncState(conn, current),
        connection_events: {
          saved_count: count('saved'),
          duplicate_count: count('duplicate'),
          conflict_count: count('conflict'),
          results,
        },
      };
    });
  }

  // GET /me/devices/:deviceId/status — sahibin kendi cihaz kayıtları (pasif/emekli dahil).
  static async getStatus(userId, deviceId) {
    const row = await getOwnedDeviceRow(userId, deviceId);
    const [[counts]] = await pool.execute(
      `SELECT COUNT(*) AS disconnects, COALESCE(SUM(is_unexpected), 0) AS unexpected
       FROM device_connection_events
       WHERE device_id = ? AND event_type = 'disconnected' AND occurred_at >= UTC_TIMESTAMP(3) - INTERVAL 1 DAY`,
      [row.id]
    );
    return {
      device: formatDevice(row),
      config_up_to_date: await deviceSyncState(pool, row),
      last_24h: {
        disconnect_count: Number(counts.disconnects),
        unexpected_disconnect_count: Number(counts.unexpected),
      },
    };
  }

  // GET /me/devices/:deviceId/connection-events — yeni → eski; offline_duration_ms yeniden bağlanmalarda dolar.
  static async listConnectionEvents(userId, deviceId, query = {}) {
    const row = await getOwnedDeviceRow(userId, deviceId);
    const { page, limit, offset } = parsePagination(query);
    if (!Number.isSafeInteger(offset)) {
      throw new AppError('Sayfalama aralığı geçersiz.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
    }
    const where = [];
    const params = [];
    if (query.event_type !== undefined) {
      if (!CONNECTION_EVENT_TYPES.includes(query.event_type)) {
        throw new AppError('Geçersiz event_type filtresi.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
      }
      where.push('x.event_type = ?');
      params.push(query.event_type);
    }
    if (query.unexpected !== undefined) {
      if (!['true', 'false'].includes(query.unexpected)) {
        throw new AppError('unexpected true veya false olmalıdır.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
      }
      where.push('x.is_unexpected = ?');
      params.push(query.unexpected === 'true' ? 1 : 0);
    }
    const start = parseQueryDate(query, 'start_date');
    const end = parseQueryDate(query, 'end_date');
    if (start && end && start > end) {
      throw new AppError('start_date end_date sonrasında olamaz.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
    }
    if (start) { where.push('x.occurred_at >= ?'); params.push(start); }
    if (end) { where.push('x.occurred_at <= ?'); params.push(end); }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    // Kesinti süresi filtrelemeden önce tüm cihaz geçmişi üzerinden hesaplanır.
    const base = `SELECT c.*, LAG(c.event_type) OVER w AS prev_type, LAG(c.occurred_at) OVER w AS prev_at
      FROM device_connection_events c WHERE c.device_id = ? WINDOW w AS (ORDER BY c.occurred_at, c.id)`;

    const [[summary]] = await pool.query(
      `SELECT COUNT(*) AS total,
         COALESCE(SUM(x.event_type = 'disconnected'), 0) AS disconnects,
         COALESCE(SUM(x.is_unexpected), 0) AS unexpected
       FROM (${base}) x ${whereSql}`,
      [row.id, ...params]
    );
    const [rows] = await pool.query(
      `SELECT x.* FROM (${base}) x ${whereSql} ORDER BY x.occurred_at DESC, x.id DESC LIMIT ? OFFSET ?`,
      [row.id, ...params, limit, offset]
    );
    const total = Number(summary.total);
    return {
      device_id: toStringId(row.id),
      events: rows.map(formatConnectionEvent),
      summary: {
        disconnect_count: Number(summary.disconnects),
        unexpected_disconnect_count: Number(summary.unexpected),
      },
      pagination: { page, limit, total, total_pages: total === 0 ? 0 : Math.ceil(total / limit) },
    };
  }
}

const formatConnectionEvent = (r) => ({
  id: toStringId(r.id),
  device_id: toStringId(r.device_id),
  profile_id: toStringId(r.profile_id),
  event_id: r.client_event_id,
  event_type: r.event_type,
  reason: r.reason ?? null,
  is_unexpected: toBool(r.is_unexpected),
  platform_code: r.platform_code === null ? null : Number(r.platform_code),
  occurred_at: toIsoUtc(r.occurred_at),
  received_at: toIsoUtc(r.received_at),
  offline_duration_ms:
    r.event_type === 'connected' && r.prev_type === 'disconnected'
      ? new Date(toIsoUtc(r.occurred_at)).getTime() - new Date(toIsoUtc(r.prev_at)).getTime()
      : null,
});

const getOwnedDeviceRow = async (userId, deviceId) => {
  if (!isIdString(deviceId)) {
    throw new AppError('Geçersiz cihaz kimliği.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
  }
  const [rows] = await pool.execute(`SELECT ${DEVICE_COLUMNS} FROM devices WHERE id = ? AND user_id = ? LIMIT 1`, [
    deviceId,
    userId,
  ]);
  if (rows.length === 0) throw new AppError('Cihaz bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
  return rows[0];
};

// Kilit sırası users → devices; pasif/emekli cihaza durum yazılamaz (404).
const lockActiveDevice = async (conn, device) => {
  const owner = await lockUserRow(conn, device.user_id);
  if (!owner || Number(owner.is_active) !== 1) {
    throw new AppError('Hesap aktif değil.', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED);
  }
  const [[dev]] = await conn.execute(
    'SELECT id, profile_id FROM devices WHERE id = ? AND user_id = ? AND is_active = TRUE AND retired_at IS NULL FOR UPDATE',
    [device.id, device.user_id]
  );
  if (!dev) throw new AppError('Cihaz bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
  return dev;
};

// Heartbeat ve /status için ortak anlık durum alanları; gönderilmeyen alan değişmez.
const readStatusSnapshot = (e, body) => {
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
  const activityChanged = has('active_activity_code');
  if (activityChanged) {
    const ac = readActivityCode(e, body, 'active_activity_code', { optional: true });
    sets.push('active_activity_code = ?');
    params.push(ac ?? null);
  }
  if (has('applied_config_version') && body.applied_config_version !== null) {
    // Eski istemci alanı doğrulanır; yalnız CFG_OK kayıtlı uygulama sürümünü değiştirebilir.
    readNumber(e, body, 'applied_config_version', { min: 1, max: MAX_CONFIG_VERSION, integer: true });
  }
  return { sets, params, activityChanged };
};

const applyStatusSnapshot = async (conn, deviceId, { sets, params, activityChanged }) => {
  await conn.execute(
    `UPDATE devices SET ${[...sets, 'last_seen_at = UTC_TIMESTAMP()', 'last_status_at = UTC_TIMESTAMP(3)'].join(', ')} WHERE id = ?`,
    [...params, deviceId]
  );
  // Onaydan sonra farklı/ bilinmeyen aktivite bildirilirse eski onay tekrar dirilmez.
  if (activityChanged) {
    await conn.execute(
      `DELETE s FROM device_config_sync s JOIN devices d ON d.id = s.device_id
       WHERE s.device_id = ? AND s.status = 'CFG_OK' AND NOT (s.activity_code <=> d.active_activity_code)`,
      [deviceId]
    );
  }
};

// Gövde dizi veya ilkel değer olamaz (POST /measurements ile aynı kural, endpoint.md §1).
const assertJsonObject = (body) => {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('İstek gövdesi bir JSON nesnesi olmalıdır.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
  }
};

const EVENT_ID_REGEX = /^[\x21-\x7E]{1,64}$/;
const readConnectionEvents = (e, body) => {
  if (!Object.prototype.hasOwnProperty.call(body, 'connection_events') || body.connection_events === undefined) return [];
  const list = body.connection_events;
  if (!Array.isArray(list) || list.length > MAX_CONNECTION_EVENTS_PER_REQUEST) {
    e.add('connection_events', `En fazla ${MAX_CONNECTION_EVENTS_PER_REQUEST} öğeli bir dizi olmalıdır.`);
    return [];
  }
  const seen = new Set();
  return list.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      e.add('connection_events', 'Her öğe bir JSON nesnesi olmalıdır.', index);
      return null;
    }
    const eventId = item.event_id; // Kırpılmaz: baş/son boşluk regex ile reddedilir (sessiz normalleştirme yok)
    if (typeof eventId !== 'string' || !EVENT_ID_REGEX.test(eventId)) {
      e.add('event_id', '1-64 karakter, boşluksuz ASCII olmalıdır.', index);
    } else if (seen.has(eventId)) {
      e.add('event_id', 'Aynı istekte tekrar eden event_id.', index);
    } else {
      seen.add(eventId);
    }
    const type = item.event_type;
    if (!CONNECTION_EVENT_TYPES.includes(type)) e.add('event_type', `Geçerli değerler: ${CONNECTION_EVENT_TYPES.join(', ')}.`, index);
    const occurredAt = readClientTimestamp(e, item, 'occurred_at', { index });
    let reason = item.reason ?? null;
    if (type === 'connected' && reason !== null) {
      e.add('reason', 'connected olayında reason gönderilmez (null).', index);
    } else if (type === 'disconnected' && !DISCONNECT_REASONS.includes(reason)) {
      e.add('reason', `disconnected için zorunlu; geçerli değerler: ${DISCONNECT_REASONS.join(', ')}.`, index);
    }
    if (type !== 'disconnected') reason = null;
    const pc = item.platform_code ?? null;
    if (pc !== null && (!Number.isInteger(pc) || pc < INT32_MIN || pc > INT32_MAX)) {
      e.add('platform_code', 'null veya 32 bit tamsayı olmalıdır.', index);
    }
    return { eventId, type, occurredAt, reason, platformCode: pc };
  });
};

// Cihazın güncel BLE durumu, zaman sırasına göre en yeni olaydan türetilir (geç gelen eski olay durumu ezmez).
const recomputeBleState = async (conn, deviceId) => {
  const [[latest]] = await conn.execute(
    `SELECT event_type, occurred_at FROM device_connection_events WHERE device_id = ?
     ORDER BY occurred_at DESC, id DESC LIMIT 1`,
    [deviceId]
  );
  const [[lastDisconnect]] = await conn.execute(
    `SELECT occurred_at, reason FROM device_connection_events WHERE device_id = ? AND event_type = 'disconnected'
     ORDER BY occurred_at DESC, id DESC LIMIT 1`,
    [deviceId]
  );
  const [[lastConnect]] = await conn.execute(
    `SELECT MAX(occurred_at) AS at FROM device_connection_events WHERE device_id = ? AND event_type = 'connected'`,
    [deviceId]
  );
  await conn.execute(
    `UPDATE devices SET ble_state = ?, ble_state_changed_at = ?, last_ble_connected_at = ?,
       last_ble_disconnected_at = ?, last_disconnect_reason = ? WHERE id = ?`,
    [
      latest.event_type,
      latest.occurred_at,
      lastConnect.at ?? null,
      lastDisconnect?.occurred_at ?? null,
      lastDisconnect?.reason ?? null,
      deviceId,
    ]
  );
};
