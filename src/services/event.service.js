import crypto from 'crypto';
import pool from '../config/db.js';
import { AppError } from '../middlewares/error.middleware.js';
import {
  ERROR_CODES,
  EVENT_STATUSES,
  HTTP_STATUS,
  PHONE_EVENT_TYPES,
  TEST_ACTIVITY_CODE,
} from '../constants/index.js';
import { env } from '../config/env.js';
import { isIdString, parsePagination, toBool, toIsoUtc, toNum, toStringId } from '../utils/apiResponse.js';
import { withTransaction } from '../utils/db.js';
import { FieldErrors, readActivityCode, readClientTimestamp, readString } from '../utils/validation.js';
import { lockUserRow } from './assignment.helpers.js';

export const formatEvent = (row) => ({
  id: toStringId(row.id),
  user_id: toStringId(row.user_id),
  device_id: toStringId(row.device_id),
  measurement_id: toStringId(row.measurement_id),
  event_key: row.event_key,
  event_type: row.event_type,
  activity_code: row.activity_code ?? null,
  is_test: toBool(row.is_test),
  status: row.status,
  detected_at: toIsoUtc(row.detected_at),
  countdown_seconds: toNum(row.countdown_seconds),
  deadline_at: toIsoUtc(row.deadline_at),
  resolved_at: toIsoUtc(row.resolved_at),
  resolution_reason: row.resolution_reason ?? null,
  created_at: toIsoUtc(row.created_at),
  updated_at: toIsoUtc(row.updated_at),
});

const EVENT_MESSAGES = {
  fall: 'Olası düşme algılandı.',
  manual_sos: 'Bileklikten SOS çağrısı gönderildi.',
  high_heart_rate: 'Kritik yüksek nabız algılandı.',
  low_heart_rate: 'Kritik düşük nabız algılandı.',
  low_spo2: 'Düşük kan oksijen (SpO2) seviyesi algılandı.',
  high_stress: 'Yüksek stres seviyesi algılandı.',
};

const EVENT_TITLES = {
  fall: 'Acil Durum: Düşme Algılandı',
  manual_sos: 'Acil Durum: SOS Çağrısı',
  high_heart_rate: 'Acil Durum: Yüksek Nabız',
  low_heart_rate: 'Acil Durum: Düşük Nabız',
  low_spo2: 'Acil Durum: Düşük Oksijen (SpO2)',
  high_stress: 'Acil Durum: Yüksek Stres',
};

// 64 karakteri aşan anahtarları kısaltır (events.event_key VARCHAR(64)).
export const buildServerEventKey = (sampleId, eventType) => {
  const raw = `srv-${sampleId}-${eventType}`;
  if (raw.length <= 64) return raw;
  const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16);
  return `srv-${hash}-${eventType}`.slice(0, 64);
};

// Olay escalated olduğunda: aktif acil kişilere (is_test değilse) ve kullanıcının kendisine emergency bildirimi.
// Aynı olay + alıcı + tür için ikinci bildirim oluşturulmaz.
export const enqueueEmergencyNotifications = async (conn, evt) => {
  const [[owner]] = await conn.execute('SELECT full_name FROM users WHERE id = ?', [evt.user_id]);
  const title = EVENT_TITLES[evt.event_type] || 'Acil Durum Uyarısı';
  const message = `${owner?.full_name ?? 'Kullanıcı'} için acil durum (${evt.event_type}). Lütfen durumunu kontrol edin.`;

  if (!toBool(evt.is_test)) {
    const [contacts] = await conn.execute(
      `SELECT id, linked_user_id, phone_number FROM contacts
       WHERE user_id = ? AND is_active = TRUE ORDER BY priority ASC, id ASC`,
      [evt.user_id]
    );
    for (const contact of contacts) {
      const [dup] = await conn.execute(
        `SELECT id FROM notifications WHERE event_id = ? AND recipient_contact_id = ? AND type = 'emergency' LIMIT 1`,
        [evt.id, contact.id]
      );
      if (dup.length > 0) continue;
      if (contact.linked_user_id) {
        await conn.execute(
          `INSERT INTO notifications (event_id, recipient_user_id, recipient_contact_id, title, message, type, channel, status)
           VALUES (?, ?, ?, ?, ?, 'emergency', 'push', 'queued')`,
          [evt.id, contact.linked_user_id, contact.id, title, message]
        );
      } else if (contact.phone_number) {
        await conn.execute(
          `INSERT INTO notifications (event_id, recipient_user_id, recipient_contact_id, title, message, type, channel, status)
           VALUES (?, NULL, ?, ?, ?, 'emergency', 'sms', 'queued')`,
          [evt.id, contact.id, title, message]
        );
      }
    }
  }

  const [selfDup] = await conn.execute(
    `SELECT id FROM notifications
     WHERE event_id = ? AND recipient_user_id = ? AND recipient_contact_id IS NULL AND type = 'emergency' LIMIT 1`,
    [evt.id, evt.user_id]
  );
  if (selfDup.length === 0) {
    await conn.execute(
      `INSERT INTO notifications (event_id, recipient_user_id, recipient_contact_id, title, message, type, channel, status)
       VALUES (?, ?, NULL, ?, ?, 'emergency', 'push', 'queued')`,
      [
        evt.id,
        evt.user_id,
        toBool(evt.is_test) ? `TEST: ${title}` : title,
        toBool(evt.is_test)
          ? 'Test modu (safe_fall_test): acil kişilere bildirim gönderilmedi.'
          : 'Acil durum yükseltildi; acil durum kişilerinize haber veriliyor.',
      ]
    );
  }
};

const getEventRow = async (conn, id) => {
  const [rows] = await conn.execute('SELECT * FROM events WHERE id = ? LIMIT 1', [id]);
  return rows[0];
};

export class EventService {
  /**
   * Ortak olay oluşturma (telefon + sunucu). Çağıran transaction açmış olmalı.
   * Tekrar önleme: aynı (device_id, event_key) → mevcut olay; aynı kullanıcıda aynı türde açık olay → mevcut olay.
   * @returns {{ row, created: boolean }}
   */
  static async createEvent(
    conn,
    { userId, deviceId, measurementId = null, eventKey, eventType, detectedAt, activityCode = null }
  ) {
    // Kullanıcı başına olay oluşturmayı sıraya al (eşzamanlı isteklerde çift olay açılmasın)
    await conn.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [userId]);

    const [byKey] = await conn.execute('SELECT * FROM events WHERE device_id = ? AND event_key = ? LIMIT 1', [
      deviceId,
      eventKey,
    ]);
    if (byKey.length > 0) return { row: byKey[0], created: false };

    const isTest = activityCode === TEST_ACTIVITY_CODE;
    const [open] = await conn.execute(
      `SELECT * FROM events
       WHERE user_id = ? AND event_type = ? AND is_test = ? AND status IN ('pending', 'escalated')
       ORDER BY id DESC LIMIT 1`,
      [userId, eventType, isTest ? 1 : 0]
    );
    if (open.length > 0) return { row: open[0], created: false };

    const now = new Date();
    const isSos = eventType === 'manual_sos';
    const countdown = isSos ? 0 : env.EVENT_COUNTDOWN_SECONDS;
    const deadline = new Date(now.getTime() + countdown * 1000);

    const [result] = await conn.execute(
      `INSERT INTO events (
         user_id, device_id, measurement_id, event_key, event_type, activity_code, is_test,
         status, detected_at, countdown_seconds, deadline_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        userId,
        deviceId,
        measurementId,
        eventKey,
        eventType,
        activityCode,
        isTest ? 1 : 0,
        isSos ? 'escalated' : 'pending',
        detectedAt ?? now,
        countdown,
        deadline,
        now,
        now,
      ]
    );
    const row = await getEventRow(conn, result.insertId);

    if (isSos) {
      await enqueueEmergencyNotifications(conn, row);
    } else {
      const alertText = EVENT_MESSAGES[eventType] || 'Acil durum algılandı.';
      await conn.execute(
        `INSERT INTO notifications (event_id, recipient_user_id, recipient_contact_id, title, message, type, channel, status)
         VALUES (?, ?, NULL, ?, ?, 'countdown', 'push', 'queued')`,
        [
          row.id,
          userId,
          isTest ? 'TEST: Acil Durum Geri Sayımı' : 'Acil Durum Geri Sayımı',
          `${alertText} ${countdown} saniye içinde iptal edilmezse acil durum kişilerinize haber verilecek.`,
        ]
      );
    }
    return { row, created: true };
  }

  // POST /me/devices/:deviceId/events (endpoint.md §7.1)
  static async createFromPhone(device, body = {}) {
    const e = new FieldErrors();
    const eventKey = readString(e, body, 'event_key', { max: 64 });
    if (!PHONE_EVENT_TYPES.includes(body.event_type)) {
      e.add('event_type', `Telefon yalnızca ${PHONE_EVENT_TYPES.join(', ')} gönderebilir; diğer türleri sunucu üretir.`);
    }
    const detectedAt = readClientTimestamp(e, body, 'detected_at');
    const activityCode = readActivityCode(e, body, 'activity_code');
    const sampleId = readString(e, body, 'measurement_sample_id', { max: 64, optional: true });
    e.throwIfAny('Olay verisi doğrulanamadı.');

    return withTransaction(async (conn) => {
      // Kilit sırası users → devices: pasifleştirme/devir ile TOCTOU yarışını engeller
      await lockUserRow(conn, device.user_id);
      const [devRows] = await conn.execute(
        'SELECT id FROM devices WHERE id = ? AND user_id = ? AND is_active = TRUE AND retired_at IS NULL FOR UPDATE',
        [device.id, device.user_id]
      );
      if (devRows.length === 0) {
        throw new AppError('Cihaz bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
      }

      let measurementId = null;
      if (sampleId) {
        const [m] = await conn.execute('SELECT id FROM measurements WHERE device_id = ? AND sample_id = ? LIMIT 1', [
          device.id,
          sampleId,
        ]);
        measurementId = m[0]?.id ?? null;
      }
      const { row, created } = await this.createEvent(conn, {
        userId: device.user_id,
        deviceId: device.id,
        measurementId,
        eventKey,
        eventType: body.event_type,
        detectedAt,
        activityCode,
      });
      return { created, data: { deduplicated: !created, event: formatEvent(row) } };
    });
  }

  static async listUserEvents(userId, query = {}) {
    const { page, limit, offset } = parsePagination(query);
    const where = ['user_id = ?'];
    const params = [userId];
    if (query.status !== undefined) {
      if (!EVENT_STATUSES.includes(query.status)) {
        throw new AppError(
          `status şu değerlerden biri olmalıdır: ${EVENT_STATUSES.join(', ')}.`,
          HTTP_STATUS.BAD_REQUEST,
          ERROR_CODES.BAD_REQUEST
        );
      }
      where.push('status = ?');
      params.push(query.status);
    }
    const whereSql = where.join(' AND ');

    const [[{ total }]] = await pool.execute(`SELECT COUNT(*) AS total FROM events WHERE ${whereSql}`, params);
    const [rows] = await pool.query(
      `SELECT * FROM events WHERE ${whereSql} ORDER BY detected_at DESC, id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const totalNum = Number(total);
    return {
      events: rows.map(formatEvent),
      pagination: { page, limit, total: totalNum, total_pages: totalNum === 0 ? 0 : Math.ceil(totalNum / limit) },
    };
  }

  // PUT /me/events/:id — yalnızca olay sahibi (endpoint.md §7.4)
  static async updateEventStatus(userId, eventId, { action, resolution_reason } = {}) {
    if (!isIdString(eventId)) {
      throw new AppError('Geçersiz olay kimliği.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
    }
    if (!['cancel', 'resolve'].includes(action)) {
      throw new AppError(
        "action alanı 'cancel' veya 'resolve' olmalıdır.",
        HTTP_STATUS.UNPROCESSABLE_ENTITY,
        ERROR_CODES.VALIDATION_ERROR
      );
    }
    const reason =
      typeof resolution_reason === 'string' && resolution_reason.trim()
        ? resolution_reason.trim().slice(0, 255)
        : null;

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.execute('SELECT * FROM events WHERE id = ? AND user_id = ? FOR UPDATE', [
        eventId,
        userId,
      ]);
      if (rows.length === 0) {
        throw new AppError('Acil durum olayı bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
      }
      const event = rows[0];
      const allowed = action === 'cancel' ? ['pending'] : ['pending', 'escalated'];
      if (!allowed.includes(event.status)) {
        throw new AppError(
          `Bu işlem '${event.status}' durumundaki olaya uygulanamaz.`,
          HTTP_STATUS.CONFLICT,
          ERROR_CODES.CONFLICT
        );
      }

      const newStatus = action === 'cancel' ? 'cancelled' : 'resolved';
      await conn.execute('UPDATE events SET status = ?, resolved_at = ?, resolution_reason = ? WHERE id = ?', [
        newStatus,
        new Date(),
        reason,
        eventId,
      ]);
      if (action === 'cancel') {
        await conn.execute(`UPDATE notifications SET status = 'cancelled' WHERE event_id = ? AND status = 'queued'`, [
          eventId,
        ]);
      }

      const row = await getEventRow(conn, eventId);
      await conn.commit();
      return {
        id: toStringId(row.id),
        status: row.status,
        resolved_at: toIsoUtc(row.resolved_at),
        resolution_reason: row.resolution_reason ?? null,
        created_at: toIsoUtc(row.created_at),
        updated_at: toIsoUtc(row.updated_at),
      };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }
}
