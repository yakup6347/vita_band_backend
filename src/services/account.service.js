import crypto from 'node:crypto';
import pool from '../config/db.js';
import { env } from '../config/env.js';
import { AppError } from '../middlewares/error.middleware.js';
import { ERROR_CODES, HTTP_STATUS, MAX_UINT32 } from '../constants/index.js';
import { toIsoUtc, toStringId } from '../utils/apiResponse.js';
import { withTransaction } from '../utils/db.js';
import { comparePassword } from '../utils/password.js';
import { cancelPendingTransfers, lockUserRow, unassignDevice } from './assignment.helpers.js';
import { closeCancelledDeliveries } from './notification.queue.js';
import { removePhotoFile } from './profile.service.js';

/*
 * Hesap silme ve kişisel veri politikası (endpoint.md §3.15).
 *
 * 1) DELETE /users/me — tek transaction, anında:
 *    - Kimlik anonimleşir (e-posta, ad, şifre), hesap pasifleşir; tüm oturum ve erişim token'ları geçersizdir.
 *    - Erişim ilişkileri (sahip ve takipçi tarafı) iptal edilir; başkalarının bu hesaba bağlı acil kişileri pasifleşir.
 *    - Push token'ları pasifleşir ve hassas değerleri silinir; kuyruktaki bildirimler iptal edilir.
 *    - Açık olaylar iptal edilir; bileklikler profilden ayrılır, emekliye ayrılır (kod başka hesaba eklenebilir).
 *    - Profiller silinir ve adları anonimleşir; fotoğraf dosyaları commit sonrası silinir.
 * 2) workers/account.purge.js — ACCOUNT_DATA_RETENTION_DAYS sonra, parça parça:
 *    sağlık verisi (ölçüm, olay, bağlantı günlüğü, eşikler), bildirim geçmişi, acil kişiler, token kayıtları ve
 *    erişim kayıtları kalıcı silinir; destek talebi metni silinir. Yalnızca kişisel veri içermeyen yapısal kayıtlar
 *    (anonim kullanıcı satırı, anonim profil/bileklik satırları, atama/devir geçmişi, talep teknik alanları) kalır.
 */

const DELETED_NAME = 'Silinmiş kullanıcı';
const UNUSABLE_PASSWORD = '!';
// Rastgele ek: bu adres önceden kaydedilip silme işlemi UNIQUE çakışmasıyla engellenemesin.
const deletedEmail = (userId) => `deleted-${userId}-${crypto.randomBytes(8).toString('hex')}@deleted.invalid`;

const invalidPassword = (reason) =>
  new AppError('Şifre doğrulanamadı.', HTTP_STATUS.UNPROCESSABLE_ENTITY, ERROR_CODES.VALIDATION_ERROR, [{ field: 'password', reason }]);

export class AccountService {
  static async deleteAccount(userId, body = {}) {
    const password = body?.password;
    if (typeof password !== 'string' || !password) throw invalidPassword('Hesabı silmek için şifrenizi girin.');

    // bcrypt transaction dışında; aşağıda kilitli satırla tekrar karşılaştırılır.
    const [[me]] = await pool.execute('SELECT password_hash, token_version, is_active FROM users WHERE id = ?', [userId]);
    if (!me || Number(me.is_active) !== 1) {
      throw new AppError('Kullanıcı hesabı bulunamadı veya aktif değil.', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED);
    }
    const usable = Boolean(me.password_hash) && me.password_hash !== UNUSABLE_PASSWORD;
    if (Buffer.byteLength(password, 'utf8') > 72 || !usable || !(await comparePassword(password, me.password_hash))) {
      throw new AppError('Şifre doğrulanamadı.', HTTP_STATUS.FORBIDDEN, ERROR_CODES.FORBIDDEN);
    }

    const { row, photoKeys } = await withTransaction(async (conn) => {
      // Kilit sırası: users → devices → profiles / diğer tablolar (uygulama geneliyle aynı).
      const user = await lockUserRow(conn, userId);
      if (!user || Number(user.is_active) !== 1) {
        throw new AppError('Kullanıcı hesabı bulunamadı veya aktif değil.', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED);
      }
      if (user.password_hash !== me.password_hash || Number(user.token_version) !== Number(me.token_version)) {
        throw new AppError('Hesap bilgileri bu sırada değişti; lütfen tekrar deneyin.', HTTP_STATUS.CONFLICT, ERROR_CODES.CONFLICT);
      }
      const oldEmail = user.email;

      // Oturumlar ve tek kullanımlık kodlar
      await conn.execute(
        "UPDATE refresh_tokens SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'account_deleted' WHERE user_id = ? AND revoked_at IS NULL",
        [userId]
      );
      await conn.execute('DELETE FROM auth_tokens WHERE user_id = ?', [userId]);

      // Bileklikler: profilden ayır, bekleyen devri kapat, emekliye ayır (device_code serbest kalır)
      const [devices] = await conn.execute('SELECT id FROM devices WHERE user_id = ? AND retired_at IS NULL FOR UPDATE', [userId]);
      for (const d of devices) {
        await unassignDevice(conn, d.id, 'account_deleted');
        await cancelPendingTransfers(conn, d.id);
      }
      await conn.execute(
        `UPDATE devices SET is_active = FALSE, retired_at = UTC_TIMESTAMP(3), name = 'Silinmiş bileklik', battery_level = NULL
         WHERE user_id = ? AND retired_at IS NULL`,
        [userId]
      );
      // Bu hesaba gönderilmiş, henüz kabul edilmemiş devirler kapanır; devir kayıtlarında e-posta anonimleşir.
      await conn.execute(
        `UPDATE device_transfers SET status = IF(expires_at <= UTC_TIMESTAMP(3), 'expired', 'cancelled'), completed_at = UTC_TIMESTAMP(3)
         WHERE to_email = ? AND status = 'pending'`,
        [oldEmail]
      );
      const tombstoneEmail = deletedEmail(userId);
      await conn.execute('UPDATE device_transfers SET to_email = ? WHERE to_email = ? OR to_user_id = ?', [
        tombstoneEmail,
        oldEmail,
        userId,
      ]);

      // Profiller: silinir, kişisel alanlar anonimleşir; fotoğraf dosyaları commit sonrası silinir.
      const [profiles] = await conn.execute('SELECT id, photo_key FROM profiles WHERE user_id = ? FOR UPDATE', [userId]);
      await conn.execute(
        `UPDATE profiles SET first_name = 'Silinmiş', last_name = 'Profil', description = NULL,
           photo_key = NULL, photo_content_type = NULL, photo_updated_at = NULL,
           deleted_at = COALESCE(deleted_at, UTC_TIMESTAMP(3))
         WHERE user_id = ?`,
        [userId]
      );

      // Erişim ilişkileri: veri sahibi ve takipçi tarafındaki tüm bekleyen/kabul edilmiş izinler iptal
      const [access] = await conn.execute(
        `UPDATE access_permissions SET status = 'revoked', revoked_at = COALESCE(revoked_at, UTC_TIMESTAMP(3))
         WHERE (owner_id = ? OR viewer_id = ?) AND status IN ('pending', 'accepted')`,
        [userId, userId]
      );

      // Açık olaylar iptal; bu hesabın olaylarına ve bu hesaba gidecek bildirimler kuyruktan çıkar.
      await conn.execute(
        `UPDATE events SET status = 'cancelled', resolved_at = UTC_TIMESTAMP(3), resolution_reason = 'account_deleted',
           condition_cleared_at = COALESCE(condition_cleared_at, UTC_TIMESTAMP(3))
         WHERE user_id = ? AND status IN ('pending', 'escalated')`,
        [userId]
      );
      await conn.execute('UPDATE event_conditions SET event_id = NULL WHERE user_id = ?', [userId]);
      await conn.execute(
        `UPDATE notifications n JOIN events e ON e.id = n.event_id SET n.status = 'cancelled'
         WHERE e.user_id = ? AND n.status IN ('queued', 'sending')`,
        [userId]
      );
      await conn.execute(
        `UPDATE push_deliveries d JOIN notifications n ON n.id = d.notification_id JOIN events e ON e.id = n.event_id
         SET d.status = 'cancelled', d.last_error_code = 'ACCOUNT_DELETED'
         WHERE e.user_id = ? AND n.status = 'cancelled' AND d.status IN ('queued', 'sending')`,
        [userId]
      );
      await conn.execute(
        `UPDATE push_attempts a JOIN push_deliveries d ON d.id = a.delivery_id JOIN notifications n ON n.id = d.notification_id
         JOIN events e ON e.id = n.event_id
         SET a.status = 'cancelled', a.error_code = 'ACCOUNT_DELETED', a.completed_at = UTC_TIMESTAMP(3)
         WHERE e.user_id = ? AND n.status = 'cancelled' AND a.status = 'sending'`,
        [userId]
      );
      await conn.execute(
        "UPDATE notifications SET status = 'cancelled' WHERE recipient_user_id = ? AND status IN ('queued', 'sending')",
        [userId]
      );
      await closeCancelledDeliveries(conn, { recipientId: userId }, 'ACCOUNT_DELETED');

      // Push token'ları: pasif, token ve hash silinir, kuşak artar (geç gelen sağlayıcı yanıtı etkisiz kalır).
      const [push] = await conn.execute(
        `UPDATE push_tokens SET token_version = IF(is_active = 1 AND token_version < ?, token_version + 1, token_version),
           is_active = FALSE, token = NULL, token_hash = NULL, revoked_at = COALESCE(revoked_at, UTC_TIMESTAMP(3))
         WHERE user_id = ?`,
        [MAX_UINT32, userId]
      );

      // Acil kişiler: kendi listesi ve başkalarının bu hesaba bağlı kişi kayıtları pasif
      await conn.execute('UPDATE contacts SET is_active = FALSE WHERE user_id = ? OR linked_user_id = ?', [userId, userId]);
      await conn.execute('DELETE FROM notification_preferences WHERE user_id = ?', [userId]);

      // Kimlik anonimleştirme: e-posta serbest kalır, şifre kullanılamaz, eski JWT'ler token_version ile düşer.
      await conn.execute(
        `UPDATE users SET email = ?, full_name = ?, password_hash = ?, email_verified_at = NULL, is_active = FALSE,
           token_version = IF(token_version < ?, token_version + 1, token_version), deleted_at = UTC_TIMESTAMP(3)
         WHERE id = ?`,
        [tombstoneEmail, DELETED_NAME, UNUSABLE_PASSWORD, MAX_UINT32, userId]
      );
      const [[updated]] = await conn.execute('SELECT id, deleted_at FROM users WHERE id = ?', [userId]);
      return {
        row: { ...updated, revokedAccess: access.affectedRows, deactivatedPushTokens: push.affectedRows },
        photoKeys: profiles.map((p) => p.photo_key).filter(Boolean),
      };
    });

    for (const key of photoKeys) await removePhotoFile(key);

    const deletedAt = toIsoUtc(row.deleted_at);
    return {
      user_id: toStringId(row.id),
      deleted_at: deletedAt,
      data_purge_after: new Date(new Date(deletedAt).getTime() + env.ACCOUNT_DATA_RETENTION_DAYS * 86400000).toISOString(),
      revoked_access_count: row.revokedAccess,
      deactivated_push_token_count: row.deactivatedPushTokens,
    };
  }
}

// Tek kullanıcının kalan verisini kalıcı siler. Her adım kendi başına tamamlanır ve tekrar çalıştırılabilir;
// büyük tablolar parça parça silinir (uzun kilit tutulmaz). Hesap pasif olduğu için yeni yazma gelmez.
export const purgeUserData = async (userId, { batchSize = 2000 } = {}) => {
  const removed = {};
  const run = async (key, sql, params) => {
    const [r] = await pool.query(sql, params);
    removed[key] = (removed[key] ?? 0) + r.affectedRows;
    return r.affectedRows;
  };
  const runBatched = async (key, sql, params) => {
    while ((await run(key, `${sql} LIMIT ${batchSize}`, params)) === batchSize);
  };
  const ownNotification = `(n.recipient_user_id = ? OR n.event_id IN (SELECT id FROM events WHERE user_id = ?))`;

  await run('push_attempts', `DELETE a FROM push_attempts a JOIN push_deliveries d ON d.id = a.delivery_id
    JOIN notifications n ON n.id = d.notification_id WHERE ${ownNotification} OR d.recipient_user_id = ?`, [userId, userId, userId]);
  await run('push_deliveries', `DELETE d FROM push_deliveries d JOIN notifications n ON n.id = d.notification_id
    WHERE ${ownNotification} OR d.recipient_user_id = ?`, [userId, userId, userId]);
  await run('notifications', `DELETE n FROM notifications n WHERE ${ownNotification}`, [userId, userId]);
  await run('event_ingestions', 'DELETE FROM event_ingestions WHERE user_id = ?', [userId]);
  await run('event_conditions', 'DELETE FROM event_conditions WHERE user_id = ?', [userId]);
  await runBatched('events', 'DELETE FROM events WHERE user_id = ?', [userId]);
  await runBatched('device_connection_events', 'DELETE FROM device_connection_events WHERE user_id = ?', [userId]);
  await run('device_config_sync', 'DELETE FROM device_config_sync WHERE user_id = ?', [userId]);
  await runBatched('measurements', 'DELETE FROM measurements WHERE device_id IN (SELECT id FROM devices WHERE user_id = ?)', [userId]);
  await run('profile_fall_thresholds', 'DELETE FROM profile_fall_thresholds WHERE profile_id IN (SELECT id FROM profiles WHERE user_id = ?)', [userId]);
  await run('profile_thresholds', 'DELETE FROM profile_thresholds WHERE user_id = ?', [userId]);
  await run('fall_thresholds', 'DELETE FROM fall_thresholds WHERE user_id = ?', [userId]);
  await run('thresholds', 'DELETE FROM thresholds WHERE user_id = ?', [userId]);
  await run('contacts', 'DELETE FROM contacts WHERE user_id = ?', [userId]);
  await run('push_tokens', 'DELETE FROM push_tokens WHERE user_id = ?', [userId]);
  await pool.query('UPDATE refresh_tokens SET replaced_by_id = NULL WHERE user_id = ?', [userId]);
  await run('refresh_tokens', 'DELETE FROM refresh_tokens WHERE user_id = ?', [userId]);
  await run('auth_tokens', 'DELETE FROM auth_tokens WHERE user_id = ?', [userId]);
  await run('notification_preferences', 'DELETE FROM notification_preferences WHERE user_id = ?', [userId]);
  await run('access_permissions', 'DELETE FROM access_permissions WHERE owner_id = ? OR viewer_id = ?', [userId, userId]);
  await run('support_ticket_contents', `UPDATE support_tickets SET subject = '[silindi]', message = '[silindi]',
    os_version = NULL, device_model = NULL, content_deleted_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND content_deleted_at IS NULL`, [userId]);
  await pool.query('UPDATE users SET data_purged_at = UTC_TIMESTAMP(3) WHERE id = ? AND deleted_at IS NOT NULL', [userId]);
  return removed;
};
