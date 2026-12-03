import crypto from 'node:crypto';
import pool from '../config/db.js';
import { withTransaction } from '../utils/db.js';
import { AppError } from '../middlewares/error.middleware.js';
import { ACTIVITY_CODES, DEFAULT_FALL_THRESHOLD, ERROR_CODES, HTTP_STATUS, MAX_CONFIG_VERSION } from '../constants/index.js';
import { isIdString, toIsoUtc, toStringId } from '../utils/apiResponse.js';
import { FieldErrors, readNumber } from '../utils/validation.js';
import { lockUserRow } from './assignment.helpers.js';
import { profileVisibility, readableProfile } from './read-scope.js';
import { THRESHOLD_FIELDS, FALL_FIELDS, ensureUserConfig, validateThresholdBody, validateFallBody, formatThreshold, formatFallThreshold, buildDeviceConfig } from './threshold.service.js';

const conflict = message => new AppError(message, HTTP_STATUS.CONFLICT, ERROR_CODES.CONFLICT);
const missing = () => new AppError('Profil bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
const validateProfileId = id => {
  if (!isIdString(id)) throw new AppError('Geçersiz profil kimliği.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
};
const ownProfile = async (conn, userId, profileId) => {
  validateProfileId(profileId);
  const [[row]] = await conn.execute('SELECT id FROM profiles WHERE id = ? AND user_id = ? AND deleted_at IS NULL FOR UPDATE', [profileId, userId]);
  if (!row) throw missing();
};
const lockOwner = async (conn, userId) => {
  const owner = await lockUserRow(conn, userId);
  if (!owner || Number(owner.is_active) !== 1) throw new AppError('Hesap aktif değil.', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED);
};

// Profil oluşturmanın transaction'ında çağrılır. Hesap ayarları başlangıç kopyasıdır; sonraki profil PUT'ları bağımsızdır.
export const initializeProfileConfig = async (conn, userId, profileId) => {
  await ensureUserConfig(conn, userId);
  await conn.execute(`INSERT INTO profile_thresholds (profile_id,user_id,${THRESHOLD_FIELDS.join(',')},is_enabled,config_version)
    SELECT ?,user_id,${THRESHOLD_FIELDS.join(',')},is_enabled,config_version FROM thresholds WHERE user_id = ?`, [profileId,userId]);
  await conn.execute(`INSERT INTO profile_fall_thresholds (profile_id,activity_code,${FALL_FIELDS.join(',')},config_version)
    SELECT ?,activity_code,${FALL_FIELDS.join(',')},config_version FROM fall_thresholds WHERE user_id = ?`, [profileId,userId]);
};

const rowsFor = async (conn, profileId) => {
  const [[t]] = await conn.execute('SELECT * FROM profile_thresholds WHERE profile_id = ?', [profileId]);
  if (!t) throw conflict('Profil eşikleri eksik; veritabanı geçişini kontrol edin.');
  const [falls] = await conn.execute('SELECT * FROM profile_fall_thresholds WHERE profile_id = ?', [profileId]);
  return { t, falls };
};

const formatSync = row => row ? {
  device_id: toStringId(row.device_id),
  profile_id: toStringId(row.profile_id),
  sync_id: row.sync_id,
  config_version: Number(row.config_version),
  activity_id: ACTIVITY_CODES.indexOf(row.activity_code),
  status: row.status,
  expires_at: toIsoUtc(row.expires_at),
  confirmed_at: toIsoUtc(row.confirmed_at),
  updated_at: toIsoUtc(row.updated_at),
} : null;

// Sadece eşleşen atama/sürüm/aktivite için CFG_OK başarıdır; heartbeat beyanı başarı üretemez.
export const deviceSyncState = async (conn, device) => {
  if (device.profile_id === null) return false;
  const [[row]] = await conn.execute(`SELECT 1 ok FROM device_config_sync s
    JOIN profile_thresholds t ON t.profile_id = s.profile_id AND t.user_id = s.user_id
    JOIN device_assignments a ON a.id = s.assignment_id AND a.device_id = s.device_id
      AND a.profile_id = s.profile_id AND a.user_id = s.user_id AND a.unassigned_at IS NULL
    JOIN profiles p ON p.id = s.profile_id AND p.user_id = s.user_id AND p.deleted_at IS NULL
    WHERE s.device_id = ? AND s.user_id = ? AND s.profile_id = ? AND s.status = 'CFG_OK'
      AND s.config_version = t.config_version AND s.activity_code = t.activity_code
      AND s.config_version = ? AND s.activity_code = ?`,
  [device.id,device.user_id,device.profile_id,device.applied_config_version,device.active_activity_code]);
  return Boolean(row);
};

const bumpVersion = async (conn, profileId) => {
  const [r] = await conn.execute('UPDATE profile_thresholds SET config_version = config_version + 1 WHERE profile_id = ? AND config_version < ?', [profileId,MAX_CONFIG_VERSION]);
  if (!r.affectedRows) throw conflict('Ayar sürümü üst sınırda.');
  await conn.execute('DELETE FROM device_config_sync WHERE profile_id = ?', [profileId]);
};

const validDeviceConfig = (t, f, activityCode) => {
  try { validateThresholdBody({...t,is_enabled:Number(t.is_enabled) === 1}); validateFallBody(f || {}); }
  catch (err) {
    if (err instanceof AppError) throw new AppError('Cihaz ayarları eksik veya firmware aralığı dışında; profil eşiklerini güncelleyin.', HTTP_STATUS.CONFLICT, ERROR_CODES.CONFLICT, err.details);
    throw err;
  }
  return buildDeviceConfig(t,f,activityCode);
};

export class ProfileConfigService {
  static async get(viewerId, profileId) {
    // Tek read-only snapshot: profil/izin ve birleşik eşik yanıtı tutarlı kalır.
    return withTransaction(async conn => {
      const p = await readableProfile(viewerId, profileId, conn);
      const {t,falls} = await rowsFor(conn,profileId);
      const [[sync]] = await conn.execute('SELECT * FROM device_config_sync WHERE profile_id = ?', [profileId]);
      const [[device]] = await conn.execute('SELECT * FROM devices WHERE profile_id = ? AND user_id = ? AND is_active = TRUE AND retired_at IS NULL',[profileId,p.user_id]);
      return {
        ...formatThreshold(t), profile_id: toStringId(p.id),
        activity_id: ACTIVITY_CODES.indexOf(t.activity_code), activity_code: t.activity_code,
        fall_thresholds: formatFallThreshold(falls.find(f => f.activity_code === t.activity_code)),
        sync: formatSync(sync), config_up_to_date: device ? await deviceSyncState(conn,device) : false,
      };
    });
  }

  static async put(userId, profileId, body = {}) {
    validateProfileId(profileId);
    const v = validateThresholdBody(body);
    const e = new FieldErrors();
    const activityId = readNumber(e,body,'activity_id',{min:0,max:ACTIVITY_CODES.length-1,integer:true});
    e.throwIfAny();
    const fall = validateFallBody(body.fall_thresholds || {});
    return withTransaction(async conn => {
      await lockOwner(conn,userId);
      await ownProfile(conn,userId,profileId);
      await bumpVersion(conn,profileId);
      await conn.execute(`UPDATE profile_thresholds SET ${THRESHOLD_FIELDS.map(f => `${f} = ?`).join(',')},is_enabled = ?,activity_code = ? WHERE profile_id = ?`, [...THRESHOLD_FIELDS.map(f => v[f]),v.is_enabled ? 1 : 0,ACTIVITY_CODES[activityId],profileId]);
      await conn.execute(`UPDATE profile_fall_thresholds SET ${FALL_FIELDS.map(f => `${f} = ?`).join(',')},config_version = (SELECT config_version FROM profile_thresholds WHERE profile_id = ?) WHERE profile_id = ? AND activity_code = ?`, [...FALL_FIELDS.map(f => fall[f]),profileId,profileId,ACTIVITY_CODES[activityId]]);
      const {t,falls} = await rowsFor(conn,profileId);
      return {...formatThreshold(t),profile_id:String(profileId),activity_id:activityId,activity_code:t.activity_code,fall_thresholds:formatFallThreshold(falls.find(f => f.activity_code === t.activity_code)),sync:null,config_up_to_date:false};
    });
  }

  static async deviceConfig(userId, profileId) {
    validateProfileId(profileId);
    return withTransaction(async conn => {
      await lockOwner(conn,userId);
      await ownProfile(conn,userId,profileId);
      const {t,falls} = await rowsFor(conn,profileId);
      return {profile_id:String(profileId),...validDeviceConfig(t,falls.find(f => f.activity_code === t.activity_code),t.activity_code)};
    });
  }

  static async sync(userId, profileId, body = {}) {
    validateProfileId(profileId);
    const e = new FieldErrors();
    if (!isIdString(body.device_id)) e.add('device_id','Pozitif cihaz kimliği zorunludur.');
    const version = readNumber(e,body,'config_version',{min:1,max:MAX_CONFIG_VERSION,integer:true});
    if (!['CFG_READY','CFG_OK','CFG_ERR'].includes(body.status)) e.add('status','CFG_READY, CFG_OK veya CFG_ERR olmalıdır.');
    if (body.status === 'CFG_READY' ? body.sync_id !== undefined : !/^[a-f0-9]{32}$/.test(typeof body.sync_id === 'string' ? body.sync_id : '')) e.add('sync_id','CFG_READY için gönderilmez; CFG_OK/CFG_ERR için dönen sync_id zorunludur.');
    e.throwIfAny('Senkronizasyon bilgisi doğrulanamadı.');
    return withTransaction(async conn => {
      await lockOwner(conn,userId);
      const [[device]] = await conn.execute('SELECT * FROM devices WHERE id = ? AND user_id = ? AND is_active = TRUE AND retired_at IS NULL FOR UPDATE',[String(body.device_id),userId]);
      if (!device) throw new AppError('Cihaz bulunamadı.',HTTP_STATUS.NOT_FOUND,ERROR_CODES.NOT_FOUND);
      await ownProfile(conn,userId,profileId);
      if (String(device.profile_id) !== String(profileId)) throw conflict('Cihaz bu profile atanmamış.');
      const {t,falls} = await rowsFor(conn,profileId);
      if (Number(t.config_version) !== version) throw conflict('Ayar sürümü güncel değil.');
      const [[assignment]] = await conn.execute('SELECT id FROM device_assignments WHERE device_id = ? AND profile_id = ? AND user_id = ? AND unassigned_at IS NULL',[device.id,profileId,userId]);
      if (!assignment) throw conflict('Aktif atama bulunamadı.');
      if (body.status === 'CFG_READY') {
        validDeviceConfig(t,falls.find(f => f.activity_code === t.activity_code),t.activity_code);
        const token = crypto.randomBytes(16).toString('hex');
        await conn.execute('DELETE FROM device_config_sync WHERE device_id = ?',[device.id]);
        await conn.execute(`INSERT INTO device_config_sync (device_id,user_id,profile_id,assignment_id,sync_id,config_version,activity_code,status,expires_at)
          VALUES (?,?,?,?,?,?,?,'CFG_READY',UTC_TIMESTAMP(3)+INTERVAL 5 MINUTE)`,[device.id,userId,profileId,assignment.id,token,version,t.activity_code]);
      } else {
        const [[current]] = await conn.execute('SELECT *, expires_at <= UTC_TIMESTAMP(3) expired FROM device_config_sync WHERE device_id = ? FOR UPDATE',[device.id]);
        if (!current || current.sync_id !== body.sync_id || String(current.assignment_id) !== String(assignment.id) || String(current.profile_id) !== String(profileId) || Number(current.config_version) !== version || current.activity_code !== t.activity_code) throw conflict('Senkronizasyon denemesi artık geçerli değil.');
        if (current.status !== 'CFG_READY' && current.status !== body.status) throw conflict('Tamamlanmış senkronizasyonun sonucu değiştirilemez.');
        if (current.status === 'CFG_READY') {
          if (Number(current.expired)) throw conflict('Senkronizasyon süresi doldu; yeniden CFG_READY gönderin.');
          await conn.execute(`UPDATE device_config_sync SET status = ?, confirmed_at = ${body.status === 'CFG_OK' ? 'UTC_TIMESTAMP(3)' : 'NULL'} WHERE device_id = ?`,[body.status,device.id]);
          if (body.status === 'CFG_OK') await conn.execute('UPDATE devices SET applied_config_version = ?,active_activity_code = ? WHERE id = ?',[version,t.activity_code,device.id]);
        }
      }
      const [[row]] = await conn.execute('SELECT * FROM device_config_sync WHERE device_id = ?',[device.id]);
      const [[currentDevice]] = await conn.execute('SELECT * FROM devices WHERE id = ?',[device.id]);
      return {sync:formatSync(row),config_up_to_date:await deviceSyncState(conn,currentDevice)};
    });
  }

  // Eski tek-profil yanıt şekilleri korunur. Çok profilde açık seçim gerekir; farklı eşikler birleştirilemez.
  static async legacyProfile(userId, viewerId, explicitId) {
    if (explicitId !== undefined) {
      validateProfileId(explicitId);
      const p = await readableProfile(viewerId,explicitId);
      if (String(p.user_id) !== String(userId)) throw missing();
      return String(p.id);
    }
    const visible = profileVisibility('p.id','p.user_id',viewerId);
    const [rows] = await pool.execute(`SELECT p.id FROM profiles p WHERE p.user_id = ? AND ${visible.sql} ORDER BY p.id`,[userId,...visible.params]);
    if (rows.length > 1) throw conflict('Birden fazla profil var; profile_id sorgu parametresi veya profil yolunu kullanın.');
    if (!rows.length && String(userId) !== String(viewerId)) throw new AppError('İzinli profil bulunamadı.',HTTP_STATUS.FORBIDDEN,ERROR_CODES.FORBIDDEN);
    return rows.length ? String(rows[0].id) : null;
  }

  static async legacyRead(viewerId, profileId, kind, activityCode) {
    return withTransaction(async conn => {
      await readableProfile(viewerId,profileId,conn);
      const {t,falls} = await rowsFor(conn,profileId);
      if (kind === 'thresholds') return formatThreshold(t);
      if (kind === 'fall-list') return {config_version:Number(t.config_version),fall_thresholds:ACTIVITY_CODES.map(c => falls.find(f => f.activity_code === c)).map(f => formatFallThreshold(f))};
      if (!ACTIVITY_CODES.includes(activityCode)) throw new AppError('Aktivite kodu bulunamadı.',HTTP_STATUS.NOT_FOUND,ERROR_CODES.NOT_FOUND);
      const f = falls.find(f => f.activity_code === activityCode);
      if (kind === 'fall') return formatFallThreshold({...f,config_version:t.config_version},{withVersion:true});
      // Salt GET farklı bir aktiviteyi uygulandı/başarılı olarak işaretlemez.
      return validDeviceConfig(t,f,activityCode);
    });
  }

  static async legacyWrite(userId, profileId, kind, body, activityCode) {
    const v = kind === 'thresholds' ? validateThresholdBody(body || {}) : validateFallBody(body || {});
    if (kind !== 'thresholds' && !ACTIVITY_CODES.includes(activityCode)) throw new AppError('Aktivite kodu bulunamadı.',HTTP_STATUS.NOT_FOUND,ERROR_CODES.NOT_FOUND);
    return withTransaction(async conn => {
      await lockOwner(conn,userId);
      await ownProfile(conn,userId,profileId);
      await bumpVersion(conn,profileId);
      if (kind === 'thresholds') {
        await conn.execute(`UPDATE profile_thresholds SET ${THRESHOLD_FIELDS.map(f=>`${f} = ?`).join(',')},is_enabled = ? WHERE profile_id = ?`,[...THRESHOLD_FIELDS.map(f=>v[f]),v.is_enabled?1:0,profileId]);
      } else {
        await conn.execute(`UPDATE profile_fall_thresholds SET ${FALL_FIELDS.map(f=>`${f} = ?`).join(',')},config_version = (SELECT config_version FROM profile_thresholds WHERE profile_id = ?) WHERE profile_id = ? AND activity_code = ?`,[...FALL_FIELDS.map(f=>v[f]),profileId,profileId,activityCode]);
      }
      const {t,falls}=await rowsFor(conn,profileId);
      return kind === 'thresholds' ? formatThreshold(t) : formatFallThreshold({...falls.find(f=>f.activity_code===activityCode),config_version:t.config_version},{withVersion:true});
    });
  }
}
