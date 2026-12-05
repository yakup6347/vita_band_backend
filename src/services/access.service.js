import pool from '../config/db.js';
import { AppError } from '../middlewares/error.middleware.js';
import { ERROR_CODES, HTTP_STATUS, MAX_PROFILES_PER_USER } from '../constants/index.js';
import { isIdString, toIsoUtc, toStringId } from '../utils/apiResponse.js';

import { withTransaction } from '../utils/db.js';
import { fieldError } from '../utils/validation.js';
import { lockUserRow } from './assignment.helpers.js';

export const formatAccessPermission = (row) => ({
  id: toStringId(row.id),
  owner_id: toStringId(row.owner_id),
  profile_id: toStringId(row.profile_id),
  viewer_id: toStringId(row.viewer_id),
  status: row.status,
  created_at: toIsoUtc(row.created_at),
  updated_at: toIsoUtc(row.updated_at),
  accepted_at: toIsoUtc(row.accepted_at),
  revoked_at: toIsoUtc(row.revoked_at),
});

export class AccessService {
  static async requestAccess(ownerId, { viewer_id, profile_id, profile_ids } = {}) {
    if (!isIdString(viewer_id) || String(viewer_id) === String(ownerId)) {
      throw fieldError('viewer_id', 'Geçerli ve farklı bir viewer_id zorunludur.');
    }
    const batch = profile_ids !== undefined;
    if (batch && (profile_id !== undefined || !Array.isArray(profile_ids) || profile_ids.length < 1 || profile_ids.length > MAX_PROFILES_PER_USER ||
        !profile_ids.every(isIdString) || new Set(profile_ids.map(String)).size !== profile_ids.length)) {
      throw fieldError('profile_ids', 'profile_ids 1-5 farklı pozitif profil kimliği içermeli; profile_id ile birlikte gönderilemez.');
    }
    if (!batch && profile_id !== undefined && !isIdString(profile_id)) {
      throw fieldError('profile_id', 'Geçerli profile_id zorunludur.');
    }
    return withTransaction(async conn => {
      const owner = await lockUserRow(conn, ownerId);
      if (!owner || Number(owner.is_active) !== 1) throw new AppError('Hesap aktif değil.', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED);
      const [viewers] = await conn.execute('SELECT id FROM users WHERE id = ? AND is_active = TRUE', [String(viewer_id)]);
      if (!viewers.length) throw new AppError('Hedef kullanıcı bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
      const [profiles] = await conn.execute('SELECT id FROM profiles WHERE user_id = ? AND deleted_at IS NULL ORDER BY id FOR SHARE', [ownerId]);
      const pid = profile_id === undefined && profiles.length === 1 ? String(profiles[0].id) : profile_id;
      if (!batch && pid === undefined) throw fieldError('profile_id', 'profile_id zorunludur; tek aktif profil varsa otomatik seçilir.');
      const selected = batch ? profile_ids.map(String) : [String(pid)];
      const owned = new Set(profiles.map(p=>String(p.id)));
      if (selected.some(id=>!owned.has(id))) throw new AppError('Profil bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
      const permissions = [];
      let created = 0, reissued = 0, unchanged = 0;
      // Tüm profiller doğrulandıktan sonra tek transaction: kısmi davet oluşmaz.
      for (const id of selected) {
        const [[current]] = await conn.execute('SELECT * FROM access_permissions WHERE profile_id = ? AND viewer_id = ? FOR UPDATE', [id, String(viewer_id)]);
        let permissionId;
        if (current) {
          permissionId = current.id;
          if (['pending','accepted'].includes(current.status)) {
            if (!batch) throw new AppError('Bu profil için zaten erişim kaydı var.', HTTP_STATUS.CONFLICT, ERROR_CODES.CONFLICT);
            unchanged++;
          } else {
            await conn.execute("UPDATE access_permissions SET status = 'pending', accepted_at = NULL, revoked_at = NULL WHERE id = ?", [permissionId]);
            reissued++;
          }
        } else {
          const [r] = await conn.execute("INSERT INTO access_permissions (owner_id, viewer_id, profile_id, status) VALUES (?, ?, ?, 'pending')", [ownerId, String(viewer_id), id]);
          permissionId = r.insertId; created++;
        }
        const [[row]] = await conn.execute('SELECT * FROM access_permissions WHERE id = ?', [permissionId]);
        permissions.push(formatAccessPermission(row));
      }
      return batch ? {permissions,created_count:created,reissued_count:reissued,unchanged_count:unchanged} : permissions[0];
    });
  }

  static async listMyAccess(userId) {
    const [incomingRows] = await pool.execute(
      `SELECT * FROM access_permissions
       WHERE viewer_id = ?
       ORDER BY created_at DESC, id DESC`,
      [userId]
    );

    const [outgoingRows] = await pool.execute(
      `SELECT * FROM access_permissions
       WHERE owner_id = ?
       ORDER BY created_at DESC, id DESC`,
      [userId]
    );

    return {
      incoming: incomingRows.map(formatAccessPermission),
      outgoing: outgoingRows.map(formatAccessPermission),
    };
  }

  static async respondToAccess(userId, accessId, { action } = {}) {
    if (!isIdString(accessId)) {
      throw new AppError('Geçersiz erişim izni kimliği.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
    }
    if (!['accept', 'reject'].includes(action)) {
      throw fieldError('action', "action alanı 'accept' veya 'reject' olmalıdır.");
    }
    const [initialRows] = await pool.execute('SELECT * FROM access_permissions WHERE id = ?', [accessId]);
    const initial = initialRows[0];
    if (!initial) throw new AppError('Erişim izni kaydı bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
    if (String(initial.viewer_id) !== String(userId)) {
      throw new AppError('Yalnızca davet edilen kişi bu isteği yanıtlayabilir.', HTTP_STATUS.FORBIDDEN, ERROR_CODES.FORBIDDEN);
    }
    return withTransaction(async conn => {
      // Silme, davet ve şifre sıfırlamayla ortak sıra: users → profiles → access_permissions.
      const owner = await lockUserRow(conn, initial.owner_id);
      let profile = null;
      if (initial.profile_id !== null) {
        const [[row]] = await conn.execute('SELECT id, deleted_at FROM profiles WHERE id = ? AND user_id = ? FOR SHARE', [initial.profile_id, initial.owner_id]);
        profile = row;
      }
      const [[current]] = await conn.execute('SELECT * FROM access_permissions WHERE id = ? FOR UPDATE', [accessId]);
      if (!current || current.status !== 'pending' || String(current.viewer_id) !== String(userId) ||
          String(current.owner_id) !== String(initial.owner_id) || String(current.profile_id) !== String(initial.profile_id)) {
        throw new AppError('Bu erişim isteği artık beklemede değil.', HTTP_STATUS.CONFLICT, ERROR_CODES.CONFLICT);
      }
      if (action === 'accept' && (!owner || Number(owner.is_active) !== 1 || !profile || profile.deleted_at !== null)) {
        throw new AppError('Bu profil için davet artık kabul edilemez.', HTTP_STATUS.CONFLICT, ERROR_CODES.CONFLICT);
      }
      if (action === 'accept') {
        await conn.execute("UPDATE access_permissions SET status = 'accepted', accepted_at = UTC_TIMESTAMP(3), revoked_at = NULL WHERE id = ?", [accessId]);
      } else {
        await conn.execute("UPDATE access_permissions SET status = 'rejected' WHERE id = ?", [accessId]);
      }
      const [[updated]] = await conn.execute('SELECT * FROM access_permissions WHERE id = ?', [accessId]);
      return formatAccessPermission(updated);
    });
  }

  static async revokeAccess(userId, accessId) {
    if (!isIdString(accessId)) {
      throw new AppError(
        'Geçersiz erişim izni kimliği.',
        HTTP_STATUS.BAD_REQUEST,
        ERROR_CODES.BAD_REQUEST
      );
    }

    const [rows] = await pool.execute(
      'SELECT * FROM access_permissions WHERE id = ? LIMIT 1',
      [accessId]
    );

    if (rows.length === 0) {
      throw new AppError(
        'Erişim izni kaydı bulunamadı.',
        HTTP_STATUS.NOT_FOUND,
        ERROR_CODES.NOT_FOUND
      );
    }

    const perm = rows[0];
    if (
      String(perm.owner_id) !== String(userId) &&
      String(perm.viewer_id) !== String(userId)
    ) {
      throw new AppError(
        'Bu erişim iznini iptal etme yetkiniz bulunmuyor.',
        HTTP_STATUS.FORBIDDEN,
        ERROR_CODES.FORBIDDEN
      );
    }

    if (perm.status === 'revoked') {
      throw new AppError(
        'Bu erişim izni zaten iptal edilmiş.',
        HTTP_STATUS.CONFLICT,
        ERROR_CODES.CONFLICT
      );
    }

    // Koşullu güncelleme: eşzamanlı iki iptalde (sahip + izleyici) yalnızca biri başarılı olur, diğeri 409 alır.
    const [res] = await pool.execute(
      `UPDATE access_permissions
       SET status = 'revoked', revoked_at = UTC_TIMESTAMP(3)
       WHERE id = ? AND status <> 'revoked'`,
      [accessId]
    );
    if (res.affectedRows === 0) {
      throw new AppError('Bu erişim izni zaten iptal edilmiş.', HTTP_STATUS.CONFLICT, ERROR_CODES.CONFLICT);
    }

    const [updated] = await pool.execute(
      'SELECT * FROM access_permissions WHERE id = ? LIMIT 1',
      [accessId]
    );
    return formatAccessPermission(updated[0]);
  }
}
