import crypto from 'crypto';
import pool from '../config/db.js';
import { closeCancelledDeliveries,enqueueEventNotifications } from './notification.queue.js';
import { profileVisibility, readableProfile, readScope } from './read-scope.js';
import { AppError } from '../middlewares/error.middleware.js';
import {
  ERROR_CODES,
  EVENT_STATUSES,
  EVENT_TYPES,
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
  profile_id: toStringId(row.profile_id),
  measurement_id: toStringId(row.measurement_id),
  event_key: row.event_key,
  event_type: row.event_type,
  severity: row.severity,
  description: row.description ?? null,
  last_detected_at: toIsoUtc(row.last_detected_at),
  condition_cleared_at: toIsoUtc(row.condition_cleared_at),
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
  high_heart_rate: 'Yüksek nabız algılandı.',
  low_heart_rate: 'Düşük nabız algılandı.',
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

// Push alıcıları kabul edilmiş profil izinlerinden seçilir; acil kişi olmak tek başına push izni vermez.
export const enqueueEmergencyNotifications = (conn,event) => enqueueEventNotifications(conn,event,'emergency');

const getEventRow = async (conn, id) => {
  const [rows] = await conn.execute('SELECT * FROM events WHERE id = ? LIMIT 1', [id]);
  return rows[0];
};

const conflict = message => new AppError(message,HTTP_STATUS.CONFLICT,ERROR_CODES.CONFLICT);
const getAlias = async (conn,deviceId,eventKey) => {
  const [[alias]] = await conn.execute('SELECT * FROM event_ingestions WHERE device_id = ? AND event_key = ?',[deviceId,eventKey]);
  return alias;
};
const attachAlias = (conn,input,eventId) => conn.execute(
  'INSERT INTO event_ingestions (device_id,user_id,event_key,event_id,source,payload_hash) VALUES (?,?,?,?,?,?)',
  [input.deviceId,input.userId,input.eventKey,eventId,input.source || 'server',input.payloadHash ?? null]);

const queueCountdown = (conn,event) => enqueueEventNotifications(conn,event,'countdown');
const criticalTimer = (eventType,now) => {
  const configured = env.EVENT_COUNTDOWN_SECONDS;
  const seconds = eventType === 'manual_sos' ? 0 : Number.isInteger(configured) && configured >= 0 && configured <= 65535 ? configured : 30;
  return {seconds,deadline:new Date(now.getTime()+seconds*1000),status:seconds===0?'escalated':'pending'};
};

export class EventService {
  // Çağıran kullanıcı satırını kilitler. Zaman imleci her profil/tür/test alanında tek yönlü ilerler.
  static async observeCondition(conn,input) {
    const {userId,deviceId,profileId,eventType,activityCode=null,severity,measurementId=null} = input;
    // Önceki sürümde ayrılmış srv- öneki yoktu. Eski bir telefon anahtarı gelecekteki
    // ölçüm anahtarıyla çakışsa bile farklı olayın alias'ı sunucu olayını yutamaz.
    if (input.source === 'server' && severity !== null) {
      while (await getAlias(conn,deviceId,input.eventKey)) {
        input = {...input,eventKey:`srv-${crypto.randomBytes(16).toString('hex')}-${eventType}`};
      }
    }
    const isTest = activityCode === TEST_ACTIVITY_CODE;
    const scopeKey = profileId === null ? `d:${deviceId}` : `p:${profileId}`;
    const [[clock]] = await conn.execute('SELECT UTC_TIMESTAMP(3) now');
    const now = clock.now;
    // Sıralama özgün gözlem zamanıyla yapılır; kırpma farklı gelecek örneklerini eşitlememeli.
    // Kabul edilen saat sapması readClientTimestamp tarafından en fazla 5 dakika ile sınırlanır.
    const observedAt = input.observedAt;
    const [[state]] = await conn.execute('SELECT * FROM event_conditions WHERE scope_key = ? AND event_type = ? AND is_test = ? FOR UPDATE',[scopeKey,eventType,isTest?1:0]);
    if (state && eventType !== 'manual_sos' && observedAt.getTime() < new Date(toIsoUtc(state.last_observed_at)).getTime()) {
      if (input.source === 'phone') throw conflict('Daha yeni bir koşul gözlemi var; eski olay yeni alarm başlatamaz.');
      return {row:state.event_id ? await getEventRow(conn,state.event_id) : null,created:false,ignored:true};
    }
    const prior = state?.event_id ? await getEventRow(conn,state.event_id) : null;
    if (state && eventType !== 'manual_sos' && observedAt.getTime() === new Date(toIsoUtc(state.last_observed_at)).getTime()) {
      if (!prior || severity === null) {
        if (input.source === 'phone') throw conflict('Aynı zamanda daha önce işlenmiş normal gözlem var.');
        return {row:prior,created:false,ignored:true};
      }
      // Eşit zamanda yalnız önem yükseltilebilir; normal gözlemle alarm geri alınmaz.
      if (!(prior.severity === 'warning' && severity === 'critical')) {
        if (!await getAlias(conn,deviceId,input.eventKey)) await attachAlias(conn,input,prior.id);
        return {row:prior,created:false};
      }
    }

    if (severity === null) {
      if (prior && prior.condition_cleared_at === null) {
        await conn.execute('UPDATE events SET condition_cleared_at = ? WHERE id = ?',[observedAt,prior.id]);
        // Uyarı dönemi normal değerle kapanır. Kritik alarmı sensör tek başına iptal etmez.
        if (prior.severity === 'warning' && prior.status === 'pending') {
          await conn.execute("UPDATE events SET status = 'resolved',resolved_at = UTC_TIMESTAMP(3),resolution_reason = 'Koşul normale döndü.' WHERE id = ?",[prior.id]);
          await conn.execute("UPDATE notifications SET status='cancelled' WHERE event_id=? AND status IN ('queued','sending')",[prior.id]);
          await closeCancelledDeliveries(conn,{eventId:prior.id},'EVENT_CLOSED');
        }
      }
      await this.saveCondition(conn,state,input,null,observedAt,isTest);
      return {row:null,created:false};
    }
    const alias = await getAlias(conn,deviceId,input.eventKey);
    if (alias) return {row:await getEventRow(conn,alias.event_id),created:false};
    let row;
    let created = false;
    const description = input.description ?? `${severity === 'warning' ? 'Uyarı' : 'Kritik'}: ${EVENT_MESSAGES[eventType] || eventType}`;
    if (prior) {
      // Dönem sürerken kapatılmış kritik olay yeni paketle açılmaz; uyarı→kritik aynı ID'de yükselir.
      if (prior.severity === 'warning' && severity === 'critical') {
        await conn.execute("UPDATE notifications SET status='cancelled' WHERE event_id=? AND delivery_stage='warning' AND status IN ('queued','sending')",[prior.id]);
        await closeCancelledDeliveries(conn,{eventId:prior.id},'EVENT_PROMOTED');
        const timer = criticalTimer(eventType,now);
        await conn.execute(`UPDATE events SET severity = 'critical',description = ?,last_detected_at = ?,
          countdown_seconds = ?,deadline_at = ?,status = ?,resolved_at = NULL,resolution_reason = NULL WHERE id = ?`,
        [description,observedAt,timer.seconds,timer.deadline,timer.status,prior.id]);
        row = await getEventRow(conn,prior.id);
        if (timer.status === 'escalated') await enqueueEmergencyNotifications(conn,row);
        else await queueCountdown(conn,row);
      } else {
        await conn.execute('UPDATE events SET last_detected_at = GREATEST(COALESCE(last_detected_at,?),?) WHERE id = ?',[observedAt,observedAt,prior.id]);
        row = await getEventRow(conn,prior.id);
      }
    } else {
      const timer = severity === 'warning' ? {seconds:0,deadline:null,status:'pending'} : criticalTimer(eventType,now);
      const [insert] = await conn.execute(`INSERT INTO events
        (user_id,device_id,profile_id,measurement_id,event_key,event_type,activity_code,is_test,severity,description,last_detected_at,status,detected_at,countdown_seconds,deadline_at,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [userId,deviceId,profileId,measurementId,input.eventKey,eventType,activityCode,isTest?1:0,severity,description,observedAt,timer.status,input.observedAt,timer.seconds,timer.deadline,now,now]);
      row = await getEventRow(conn,insert.insertId); created = true;
      if (severity === 'warning') await enqueueEventNotifications(conn,row,'warning');
      if (severity === 'critical') {
        if (timer.status === 'escalated') await enqueueEmergencyNotifications(conn,row);
        else await queueCountdown(conn,row);
      }
    }
    await attachAlias(conn,input,row.id);
    await this.saveCondition(conn,state,input,row.id,observedAt,isTest);
    return {row,created};
  }

  static async saveCondition(conn,state,input,eventId,observedAt,isTest) {
    if (state) {
      await conn.execute('UPDATE event_conditions SET device_id = ?,event_id = ?,last_observed_at = GREATEST(last_observed_at,?) WHERE id = ?',[input.deviceId,eventId,observedAt,state.id]);
    } else {
      await conn.execute('INSERT INTO event_conditions (user_id,device_id,profile_id,event_type,is_test,event_id,last_observed_at) VALUES (?,?,?,?,?,?,?)',[input.userId,input.deviceId,input.profileId,input.eventType,isTest?1:0,eventId,observedAt]);
    }
  }

  static async createFromPhone(device,body = {}) {
    const e = new FieldErrors();
    const eventKey = readString(e,body,'event_key',{max:64});
    if (typeof eventKey === 'string' && /^srv-/i.test(eventKey)) e.add('event_key','srv- öneki sunucu ölçüm olayları için ayrılmıştır.');
    if (!PHONE_EVENT_TYPES.includes(body.event_type)) e.add('event_type',`Telefon yalnızca ${PHONE_EVENT_TYPES.join(', ')} gönderebilir.`);
    const detectedAt = readClientTimestamp(e,body,'detected_at');
    const activityCode = readActivityCode(e,body,'activity_code');
    const sampleId = readString(e,body,'measurement_sample_id',{max:64,optional:true});
    const description = readString(e,body,'description',{max:500,optional:true});
    e.throwIfAny('Olay verisi doğrulanamadı.');
    const hash = crypto.createHash('sha256').update(JSON.stringify([body.event_type,detectedAt.toISOString(),activityCode,sampleId,description])).digest('hex');
    return withTransaction(async conn => {
      const owner = await lockUserRow(conn,device.user_id);
      if (!owner || Number(owner.is_active) !== 1) throw new AppError('Hesap aktif değil.',HTTP_STATUS.UNAUTHORIZED,ERROR_CODES.UNAUTHORIZED);
      const [[dev]] = await conn.execute('SELECT * FROM devices WHERE id = ? AND user_id = ? AND is_active = TRUE AND retired_at IS NULL FOR UPDATE',[device.id,device.user_id]);
      if (!dev) throw new AppError('Cihaz bulunamadı.',HTTP_STATUS.NOT_FOUND,ERROR_CODES.NOT_FOUND);
      const alias = await getAlias(conn,dev.id,eventKey);
      if (alias) {
        const row = await getEventRow(conn,alias.event_id);
        if (row.event_type !== body.event_type || (alias.payload_hash !== null && alias.payload_hash !== hash)) throw conflict('Aynı event_key farklı olay verisiyle kayıtlı.');
        return {created:false,data:{deduplicated:true,event:formatEvent(row)}};
      }
      let measurementId = null;
      if (sampleId !== null) {
        const [[m]] = await conn.execute('SELECT id,profile_id FROM measurements WHERE device_id = ? AND sample_id = ?',[dev.id,sampleId]);
        if (!m) throw new AppError('İlgili ölçüm bulunamadı.',HTTP_STATUS.UNPROCESSABLE_ENTITY,ERROR_CODES.VALIDATION_ERROR);
        if (String(m.profile_id) !== String(dev.profile_id)) throw conflict('İlgili ölçüm cihazın güncel profiline ait değil.');
        measurementId = m.id;
      }
      const result = await this.observeCondition(conn,{userId:device.user_id,deviceId:dev.id,profileId:dev.profile_id,eventType:body.event_type,activityCode,measurementId,eventKey,observedAt:detectedAt,severity:'critical',description,source:'phone',payloadHash:hash});
      return {created:result.created,data:{deduplicated:!result.created,event:formatEvent(result.row)}};
    });
  }

  static async listUserEvents(userId,query = {},scope = {}) {
    const {page,limit,offset} = parsePagination(query);
    if (!Number.isSafeInteger(offset)) throw new AppError('Sayfalama aralığı geçersiz.',HTTP_STATUS.BAD_REQUEST,ERROR_CODES.BAD_REQUEST);
    const scoped = readScope(userId,scope,{owner:'e.user_id',profile:'e.profile_id'});
    const where = [scoped.sql], params = [...scoped.params];
    for (const [key,allowed] of [['status',EVENT_STATUSES],['event_type',EVENT_TYPES],['severity',['warning','critical']]]) {
      if (query[key] !== undefined) {
        if (!allowed.includes(query[key])) throw new AppError(`Geçersiz ${key} filtresi.`,HTTP_STATUS.BAD_REQUEST,ERROR_CODES.BAD_REQUEST);
        where.push(`e.${key} = ?`); params.push(query[key]);
      }
    }
    const date = key => {
      if (query[key] === undefined) return null;
      if (typeof query[key] !== 'string' || !query[key].trim()) throw new AppError(`Geçersiz ${key}.`,HTTP_STATUS.BAD_REQUEST,ERROR_CODES.BAD_REQUEST);
      const d = new Date(query[key]);
      const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-](\d{2}):(\d{2})))?$/.exec(query[key]);
      const validCalendar = match && new Date(Date.UTC(Number(match[1]),Number(match[2])-1,Number(match[3])));
      if (!Number.isFinite(d.getTime()) || d.getUTCFullYear() < 1000 || d.getUTCFullYear() > 9999 || !match || validCalendar.getUTCFullYear() !== Number(match[1]) || validCalendar.getUTCMonth()+1 !== Number(match[2]) || validCalendar.getUTCDate() !== Number(match[3]) || Number(match[4] || 0) > 23 || Number(match[5] || 0) > 59 || Number(match[6] || 0) > 59 || Number(match[7] || 0) > 23 || Number(match[8] || 0) > 59) throw new AppError(`Geçersiz ${key}.`,HTTP_STATUS.BAD_REQUEST,ERROR_CODES.BAD_REQUEST);
      return d;
    };
    const start = date('start_date'), end = date('end_date');
    if (start && end && start > end) throw new AppError('start_date end_date sonrasında olamaz.',HTTP_STATUS.BAD_REQUEST,ERROR_CODES.BAD_REQUEST);
    if (start) { where.push('e.detected_at >= ?'); params.push(start); }
    if (end) { where.push('e.detected_at <= ?'); params.push(end); }
    const sql = where.join(' AND ');
    const [[{total}]] = await pool.execute(`SELECT COUNT(*) total FROM events e WHERE ${sql}`,params);
    const [rows] = await pool.query(`SELECT e.* FROM events e WHERE ${sql} ORDER BY detected_at DESC,id DESC LIMIT ? OFFSET ?`,[...params,limit,offset]);
    return {events:rows.map(formatEvent),pagination:{page,limit,total:Number(total),total_pages:Number(total) ? Math.ceil(Number(total)/limit) : 0}};
  }

  static async detail(viewerId,eventId) {
    if (!isIdString(eventId)) throw new AppError('Geçersiz olay kimliği.',HTTP_STATUS.BAD_REQUEST,ERROR_CODES.BAD_REQUEST);
    const visible = profileVisibility('e.profile_id','e.user_id',viewerId);
    const [[row]] = await pool.execute(`SELECT e.* FROM events e JOIN users u ON u.id = e.user_id AND u.is_active = TRUE
      WHERE e.id = ? AND (e.user_id = ? OR ${visible.sql}) LIMIT 1`,[eventId,viewerId,...visible.params]);
    if (!row) throw new AppError('Olay bulunamadı.',HTTP_STATUS.NOT_FOUND,ERROR_CODES.NOT_FOUND);
    return {event:formatEvent(row)};
  }

  static async profileEvents(viewerId,profileId,query) {
    const p = await readableProfile(viewerId,profileId);
    return this.listUserEvents(String(p.user_id),query,{profileId:String(p.id),viewerId});
  }

  static async updateEventStatus(userId,eventId,{action,resolution_reason} = {}) {
    if (!isIdString(eventId)) throw new AppError('Geçersiz olay kimliği.',HTTP_STATUS.BAD_REQUEST,ERROR_CODES.BAD_REQUEST);
    if (!['cancel','resolve'].includes(action)) throw new AppError("action 'cancel' veya 'resolve' olmalıdır.",HTTP_STATUS.UNPROCESSABLE_ENTITY,ERROR_CODES.VALIDATION_ERROR);
    const e = new FieldErrors();
    const reason = readString(e,{resolution_reason},'resolution_reason',{max:255,optional:true}); e.throwIfAny();
    return withTransaction(async conn => {
      const owner = await lockUserRow(conn,userId);
      if (!owner || Number(owner.is_active) !== 1) throw new AppError('Hesap aktif değil.',HTTP_STATUS.UNAUTHORIZED,ERROR_CODES.UNAUTHORIZED);
      const [[row]] = await conn.execute(`SELECT * FROM events WHERE id = ? AND user_id = ? FOR UPDATE`,[eventId,userId]);
      if (!row) throw new AppError('Olay bulunamadı.',HTTP_STATUS.NOT_FOUND,ERROR_CODES.NOT_FOUND);
      const allowed = action === 'cancel' ? ['pending'] : ['pending','escalated'];
      if (!allowed.includes(row.status)) throw conflict('Olay bu durumda kapatılamaz.');
      const [[clock]] = await conn.execute('SELECT UTC_TIMESTAMP(3) now');
      if (row.status === 'pending' && row.severity === 'critical' && new Date(toIsoUtc(row.deadline_at)).getTime() <= clock.now.getTime()) throw conflict('Geri sayım süresi doldu; olay artık iptal edilemez.');
      await conn.execute('UPDATE events SET status = ?,resolved_at = UTC_TIMESTAMP(3),resolution_reason = ? WHERE id = ?',[action==='cancel'?'cancelled':'resolved',reason,eventId]);
      await conn.execute("UPDATE notifications SET status = 'cancelled' WHERE event_id = ? AND status IN ('queued','sending')",[eventId]);
      await closeCancelledDeliveries(conn,{eventId},'EVENT_CLOSED');
      // SOS ayrı bir düğme çağrısıdır. Kapatıldıktan sonraki yeni anahtar yeni çağrı açabilir.
      if (row.event_type === 'manual_sos') {
        await conn.execute('UPDATE events SET condition_cleared_at = UTC_TIMESTAMP(3) WHERE id = ?',[eventId]);
        await conn.execute('UPDATE event_conditions SET event_id = NULL WHERE event_id = ?',[eventId]);
      }
      const updated = await getEventRow(conn,eventId);
      return {id:toStringId(updated.id),status:updated.status,resolved_at:toIsoUtc(updated.resolved_at),resolution_reason:updated.resolution_reason??null,created_at:toIsoUtc(updated.created_at),updated_at:toIsoUtc(updated.updated_at)};
    });
  }
}
