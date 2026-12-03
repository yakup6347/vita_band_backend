import crypto from 'crypto';
import pool from '../config/db.js';
import { env } from '../config/env.js';
import { AppError } from '../middlewares/error.middleware.js';
import { ERROR_CODES, HTTP_STATUS } from '../constants/index.js';
import { isIdString, toIsoUtc, toStringId } from '../utils/apiResponse.js';
import { withTransaction } from '../utils/db.js';
import { comparePassword } from '../utils/password.js';
import { assignDevice, cancelPendingTransfers, lockUserRow, unassignDevice } from './assignment.helpers.js';
import { formatDevice, getDeviceRow, readDeviceRegistration, registerDevice } from './device.service.js';

const MAX_TRANSFER_ATTEMPTS = 5;
// Karışabilecek karakterler (0/O, 1/I/L) yok; 10 karakter ≈ 50 bit
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const err = (message, status, code, details = null) => new AppError(message, status, code, details);
const notFound = (what) => err(`${what} bulunamadı.`, HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
const conflict = (message) => err(message, HTTP_STATUS.CONFLICT, ERROR_CODES.CONFLICT);
const invalid = (field, message) =>
  err(message, HTTP_STATUS.UNPROCESSABLE_ENTITY, ERROR_CODES.VALIDATION_ERROR, [{ field, reason: message }]);

const assertParamId = (value, label) => {
  if (!isIdString(value)) throw err(`Geçersiz ${label} kimliği.`, HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
};
const assertBodyId = (value, field) => {
  if (!isIdString(value)) throw invalid(field, `${field} pozitif bir kimlik olmalıdır.`);
};
const normalizeEmail = (email) => (typeof email === 'string' ? email.trim().toLowerCase() : '');

const generateTransferCode = () =>
  Array.from({ length: 10 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
const normalizeCode = (code) => (typeof code === 'string' ? code.toUpperCase().replace(/[\s-]/g, '') : '');
const formatCode = (code) => `${code.slice(0, 5)}-${code.slice(5)}`;
// Sunucu anahtarlı HMAC-SHA256 + device_id bağlamı (64 karakter küçük harf hex)
const hashTransferCode = (deviceId, code) =>
  crypto.createHmac('sha256', env.JWT_SECRET).update(`device-transfer:${String(deviceId)}:${code}`, 'utf8').digest('hex');

const sortBigIntIds = (ids) =>
  [...new Set(ids.map(String))].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));

// Kullanıcının aktif (pasif/emekli olmayan) bilekliği, kilitli
const lockOwnedDevice = async (conn, userId, deviceId) => {
  const [rows] = await conn.execute(
    'SELECT * FROM devices WHERE id = ? AND user_id = ? AND is_active = TRUE AND retired_at IS NULL FOR UPDATE',
    [deviceId, userId]
  );
  if (rows.length === 0) throw notFound('Bileklik');
  return rows[0];
};

// Kullanıcının silinmemiş profili, kilitli
const lockOwnedProfile = async (conn, userId, profileId) => {
  const [rows] = await conn.execute(
    'SELECT id FROM profiles WHERE id = ? AND user_id = ? AND deleted_at IS NULL FOR UPDATE',
    [profileId, userId]
  );
  if (rows.length === 0) throw notFound('Profil');
  return rows[0];
};

// Aynı kullanıcının bu profiline atanmış bileklik satırını kilitle (kilit sırası: devices → profiles)
const lockProfileOccupant = async (conn, userId, profileId) => {
  const [rows] = await conn.execute('SELECT id FROM devices WHERE profile_id = ? AND user_id = ? FOR UPDATE', [
    profileId,
    userId,
  ]);
  return rows[0] ?? null;
};

const formatTransfer = (row) => ({
  id: toStringId(row.id),
  device_id: toStringId(row.device_id),
  to_email: row.to_email,
  status: row.status,
  expires_at: toIsoUtc(row.expires_at),
  created_at: toIsoUtc(row.created_at),
});

export class PairingService {
  /**
   * POST /profiles/{profile_id}/devices — bilekliği profile atar.
   * Gövde: { device_id } (kayıtlı bileklik) veya { device_code, name, firmware_version? } (gerekirse kaydeder).
   */
  static async pair(userId, profileId, body = {}) {
    assertParamId(profileId, 'profil');
    const byId = body.device_id !== undefined && body.device_id !== null;
    if (byId) assertBodyId(body.device_id, 'device_id');
    const registration = byId ? null : readDeviceRegistration(body);

    return withTransaction(async (conn) => {
      await lockUserRow(conn, userId);
      let deviceId = body.device_id;
      if (!byId) deviceId = (await registerDevice(conn, userId, registration)).deviceId;
      const device = await lockOwnedDevice(conn, userId, deviceId);
      const occupant = await lockProfileOccupant(conn, userId, profileId);
      await lockOwnedProfile(conn, userId, profileId);

      if (String(device.profile_id) === String(profileId)) {
        return { created: false, device: formatDevice(await getDeviceRow(conn, deviceId)) };
      }
      if (device.profile_id !== null) {
        throw conflict('Bu bileklik başka bir profile atanmış; aktarmak için PUT /devices/{device_id}/transfer kullanın.');
      }
      if (occupant) {
        throw conflict('Bu profilin zaten bir bilekliği var; önce onu ayırın veya başka profile aktarın.');
      }
      await assignDevice(conn, { deviceId, userId, profileId });
      return { created: true, device: formatDevice(await getDeviceRow(conn, deviceId)) };
    });
  }

  // DELETE /profiles/{profile_id}/devices/{device_id} — bilekliği profilden ayırır (bileklik kayıtlı kalır).
  static async unpair(userId, profileId, deviceId) {
    assertParamId(profileId, 'profil');
    assertParamId(deviceId, 'cihaz');
    return withTransaction(async (conn) => {
      await lockUserRow(conn, userId);
      // Kilit sırası: users → devices → profiles
      const [rows] = await conn.execute(
        'SELECT id FROM devices WHERE id = ? AND user_id = ? AND profile_id = ? FOR UPDATE',
        [deviceId, userId, profileId]
      );
      await lockOwnedProfile(conn, userId, profileId);
      if (rows.length === 0) throw notFound('Bu profile atanmış bileklik');
      await unassignDevice(conn, deviceId, 'unpaired');
      return { device: formatDevice(await getDeviceRow(conn, deviceId)) };
    });
  }

  // PUT /devices/{device_id}/transfer — action: move (varsayılan) | initiate | accept | cancel
  static async transfer(user, deviceId, body = {}) {
    assertParamId(deviceId, 'cihaz');
    const action = body.action ?? 'move';
    switch (action) {
      case 'move':
        return this.move(user.id, deviceId, body);
      case 'initiate':
        return this.initiateOwnershipTransfer(user, deviceId, body);
      case 'accept':
        return this.acceptOwnershipTransfer(user, deviceId, body);
      case 'cancel':
        return this.cancelOwnershipTransfer(user.id, deviceId);
      default:
        throw invalid('action', 'action şu değerlerden biri olmalıdır: move, initiate, accept, cancel.');
    }
  }

  // Aynı hesaptaki başka profile aktarım: eski atama 'moved' ile kapanır. Eski ölçümler eski profilde kalır.
  static async move(userId, deviceId, { target_profile_id: targetProfileId }) {
    if (targetProfileId === undefined || targetProfileId === null) {
      throw invalid('target_profile_id', 'target_profile_id zorunludur.');
    }
    assertBodyId(targetProfileId, 'target_profile_id');
    return withTransaction(async (conn) => {
      await lockUserRow(conn, userId);
      const device = await lockOwnedDevice(conn, userId, deviceId);
      const occupant = await lockProfileOccupant(conn, userId, targetProfileId);
      await lockOwnedProfile(conn, userId, targetProfileId);
      if (String(device.profile_id) === String(targetProfileId)) {
        return { status: 'unchanged', device: formatDevice(await getDeviceRow(conn, deviceId)) };
      }
      if (occupant && String(occupant.id) !== String(deviceId)) {
        throw conflict('Bu profilin zaten bir bilekliği var; önce onu ayırın veya başka profile aktarın.');
      }
      if (device.profile_id !== null) await unassignDevice(conn, deviceId, 'moved');
      await assignDevice(conn, { deviceId, userId, profileId: targetProfileId });
      return { status: 'moved', device: formatDevice(await getDeviceRow(conn, deviceId)) };
    });
  }

  /**
   * Hesaplar arası devir — 1. adım (mevcut sahip): şifre ile doğrulama, tek kullanımlık kod üretimi.
   * Kod yalnızca bu yanıtta görünür; sahip kodu (ve device_id'yi) alıcıya kendisi iletir.
   * to_email'in kayıtlı olup olmadığı söylenmez; yalnızca o e-postaya sahip hesap kabul edebilir.
   */
  static async initiateOwnershipTransfer(user, deviceId, { to_email: toEmail, password }) {
    const cleanEmail = normalizeEmail(toEmail);
    if (!EMAIL_REGEX.test(cleanEmail) || cleanEmail.length > 254) throw invalid('to_email', 'Geçerli bir to_email zorunludur.');
    if (cleanEmail === normalizeEmail(user.email)) throw invalid('to_email', 'Bileklik kendi hesabınıza devredilemez.');
    if (typeof password !== 'string' || !password) throw invalid('password', 'Devir için şifrenizi girin.');

    // Önce bileklik sahipliğini kontrol et (geçersiz/başkasının device_id'si şifre deneme kâhini olmasın)
    const [preDev] = await pool.execute(
      'SELECT id FROM devices WHERE id = ? AND user_id = ? AND is_active = TRUE AND retired_at IS NULL LIMIT 1',
      [deviceId, user.id]
    );
    if (preDev.length === 0) throw notFound('Bileklik');

    if (Buffer.byteLength(password, 'utf8') > 72) {
      throw err('Şifre doğrulanamadı.', HTTP_STATUS.FORBIDDEN, ERROR_CODES.FORBIDDEN);
    }

    const [[me]] = await pool.execute('SELECT password_hash, is_active, token_version FROM users WHERE id = ?', [user.id]);
    const hasUsableHash = Boolean(me?.password_hash) && me.password_hash !== '!';
    if (!me || !hasUsableHash || Number(me.is_active) !== 1 || !(await comparePassword(password, me.password_hash))) {
      throw err('Şifre doğrulanamadı.', HTTP_STATUS.FORBIDDEN, ERROR_CODES.FORBIDDEN);
    }

    const code = generateTransferCode();
    const row = await withTransaction(async (conn) => {
      const freshUser = await lockUserRow(conn, user.id);
      if (
        !freshUser ||
        Number(freshUser.is_active) !== 1 ||
        freshUser.password_hash !== me.password_hash ||
        Number(freshUser.token_version) !== Number(me.token_version)
      ) {
        throw err('Şifre doğrulanamadı.', HTTP_STATUS.FORBIDDEN, ERROR_CODES.FORBIDDEN);
      }
      await lockOwnedDevice(conn, user.id, deviceId);
      await cancelPendingTransfers(conn, deviceId);
      const [ins] = await conn.execute(
        `INSERT INTO device_transfers (device_id, from_user_id, to_email, code_hash, expires_at)
         VALUES (?, ?, ?, ?, ?)`,
        [deviceId, user.id, cleanEmail, hashTransferCode(deviceId, code), new Date(Date.now() + env.DEVICE_TRANSFER_TTL_HOURS * 3600 * 1000)]
      );
      const [[created]] = await conn.execute('SELECT * FROM device_transfers WHERE id = ?', [ins.insertId]);
      return created;
    });
    return { created: true, transfer: formatTransfer(row), transfer_code: formatCode(code) };
  }

  /**
   * Hesaplar arası devir — 2. adım (alıcı): kod + e-posta eşleşmesi. Eski cihaz kaydı emekliye ayrılır
   * (eski ölçüm/olaylar eski sahipte kalır); alıcı için aynı device_code ile YENİ kayıt açılır.
   * 5 hatalı denemede devir kalıcı olarak 'failed' olur (yalnızca hedef alıcının denemeleri sayılır).
   */
  static async acceptOwnershipTransfer(user, deviceId, { transfer_code: transferCode, target_profile_id: targetProfileId }) {
    const code = normalizeCode(transferCode);
    if (code.length !== 10) throw invalid('transfer_code', 'Geçerli bir transfer_code zorunludur.');
    const hasTargetProfile = targetProfileId !== undefined && targetProfileId !== null;
    if (hasTargetProfile) assertBodyId(targetProfileId, 'target_profile_id');

    const [pending] = await pool.execute(
      'SELECT id, from_user_id, to_email FROM device_transfers WHERE pending_device_id = ? LIMIT 1',
      [deviceId]
    );
    if (pending.length === 0) throw notFound('Bekleyen devir');
    if (String(pending[0].from_user_id) === String(user.id)) {
      throw invalid('action', 'Kendi başlattığınız devri kabul edemezsiniz.');
    }
    // Hedef alıcı dışındaki hesaplar devrin varlığını göremez ve deneme hakkını tüketemez
    if (normalizeEmail(pending[0].to_email) !== normalizeEmail(user.email)) {
      throw notFound('Bekleyen devir');
    }

    const outcome = await withTransaction(async (conn) => {
      // Kilit sırası: iki kullanıcı satırı (artan BigInt ID sırası) → cihazlar → devir / profil
      const lockedUsers = new Map();
      for (const id of sortBigIntIds([pending[0].from_user_id, user.id])) {
        lockedUsers.set(id, await lockUserRow(conn, id));
      }
      const recipient = lockedUsers.get(String(user.id));
      const sender = lockedUsers.get(String(pending[0].from_user_id));
      if (!recipient || Number(recipient.is_active) !== 1) {
        return { error: err('Kullanıcı hesabı aktif değil.', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED) };
      }

      const [devRows] = await conn.execute('SELECT * FROM devices WHERE id = ? AND user_id = ? FOR UPDATE', [
        deviceId,
        pending[0].from_user_id,
      ]);
      const [[transfer]] = await conn.execute('SELECT * FROM device_transfers WHERE id = ? FOR UPDATE', [pending[0].id]);
      if (!transfer || transfer.status !== 'pending' || normalizeEmail(transfer.to_email) !== normalizeEmail(recipient.email)) {
        return { error: notFound('Bekleyen devir') };
      }

      if (!sender || Number(sender.is_active) !== 1) {
        await conn.execute("UPDATE device_transfers SET status = 'cancelled', completed_at = UTC_TIMESTAMP(3) WHERE id = ?", [transfer.id]);
        return { error: notFound('Bekleyen devir') };
      }

      if (new Date(toIsoUtc(transfer.expires_at)).getTime() <= Date.now()) {
        await conn.execute("UPDATE device_transfers SET status = 'expired', completed_at = UTC_TIMESTAMP(3) WHERE id = ?", [transfer.id]);
        return { error: err('Devir kodunun süresi dolmuş.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST) };
      }

      const codeMatches = crypto.timingSafeEqual(
        Buffer.from(transfer.code_hash),
        Buffer.from(hashTransferCode(deviceId, code))
      );
      if (!codeMatches) {
        const attempts = Number(transfer.failed_attempts) + 1;
        const exhausted = attempts >= MAX_TRANSFER_ATTEMPTS;
        await conn.execute(
          `UPDATE device_transfers SET failed_attempts = ?, status = ?, completed_at = ${exhausted ? 'UTC_TIMESTAMP(3)' : 'NULL'} WHERE id = ?`,
          [attempts, exhausted ? 'failed' : 'pending', transfer.id]
        );
        return {
          error: err(
            exhausted ? 'Çok fazla hatalı deneme; devir iptal edildi.' : 'Devir kodu geçersiz.',
            HTTP_STATUS.BAD_REQUEST,
            ERROR_CODES.BAD_REQUEST
          ),
        };
      }

      const oldDevice = devRows[0];
      if (!oldDevice || Number(oldDevice.is_active) !== 1 || oldDevice.retired_at !== null) {
        await conn.execute("UPDATE device_transfers SET status = 'cancelled', completed_at = UTC_TIMESTAMP(3) WHERE id = ?", [transfer.id]);
        return { error: notFound('Bileklik') };
      }

      if (hasTargetProfile) {
        const occupant = await lockProfileOccupant(conn, user.id, targetProfileId);
        await lockOwnedProfile(conn, user.id, targetProfileId);
        if (occupant) {
          throw conflict('Bu profilin zaten bir bilekliği var; önce onu ayırın veya başka profile aktarın.');
        }
      }

      // Eski sahiplik dönemini kapat
      await unassignDevice(conn, deviceId, 'ownership_transferred');
      await conn.execute('UPDATE devices SET is_active = FALSE, retired_at = UTC_TIMESTAMP(3) WHERE id = ?', [deviceId]);
      // Yeni sahip için yeni kayıt (eski veriler bu kayda bağlı değildir)
      const [ins] = await conn.execute(
        'INSERT INTO devices (user_id, device_code, name, firmware_version, is_active) VALUES (?, ?, ?, ?, TRUE)',
        [user.id, oldDevice.device_code, oldDevice.name, oldDevice.firmware_version]
      );
      if (hasTargetProfile) await assignDevice(conn, { deviceId: ins.insertId, userId: user.id, profileId: targetProfileId });
      await conn.execute(
        `UPDATE device_transfers SET status = 'accepted', to_user_id = ?, new_device_id = ?, completed_at = UTC_TIMESTAMP(3)
         WHERE id = ?`,
        [user.id, ins.insertId, transfer.id]
      );
      return { data: { status: 'ownership_transferred', device: formatDevice(await getDeviceRow(conn, ins.insertId)) } };
    });

    // Hatalı deneme sayacı / expired güncellemesi commit edilmiş olmalı; hata transaction dışında fırlatılır
    if (outcome.error) throw outcome.error;
    return outcome.data;
  }

  static async cancelOwnershipTransfer(userId, deviceId) {
    const outcome = await withTransaction(async (conn) => {
      await lockUserRow(conn, userId);
      const [own] = await conn.execute('SELECT id FROM devices WHERE id = ? AND user_id = ? FOR UPDATE', [deviceId, userId]);
      if (own.length === 0) return { error: notFound('Bekleyen devir') };
      const [rows] = await conn.execute(
        'SELECT id, expires_at FROM device_transfers WHERE pending_device_id = ? FOR UPDATE',
        [deviceId]
      );
      if (rows.length === 0) return { error: notFound('Bekleyen devir') };
      if (new Date(toIsoUtc(rows[0].expires_at)).getTime() <= Date.now()) {
        await conn.execute("UPDATE device_transfers SET status = 'expired', completed_at = UTC_TIMESTAMP(3) WHERE id = ?", [rows[0].id]);
        return { error: notFound('Bekleyen devir') };
      }
      await conn.execute("UPDATE device_transfers SET status = 'cancelled', completed_at = UTC_TIMESTAMP(3) WHERE id = ?", [rows[0].id]);
      return { data: { status: 'cancelled' } };
    });
    if (outcome.error) throw outcome.error;
    return outcome.data;
  }
}
