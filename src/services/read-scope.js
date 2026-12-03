import pool from '../config/db.js';
import { AppError } from '../middlewares/error.middleware.js';
import { ERROR_CODES, HTTP_STATUS } from '../constants/index.js';
import { isIdString } from '../utils/apiResponse.js';

// Her veri sorgusunda EXISTS ile izin yeniden değerlendirilir; istemciden profil listesi alınmaz.
export const profileVisibility = (profileExpr, ownerExpr, viewerId) => ({
  sql: `EXISTS (SELECT 1 FROM profiles rp JOIN users ru ON ru.id = rp.user_id
    WHERE rp.id = ${profileExpr} AND rp.user_id = ${ownerExpr} AND rp.deleted_at IS NULL
      AND ru.is_active = TRUE AND (rp.user_id = ? OR EXISTS (
        SELECT 1 FROM access_permissions ra WHERE ra.profile_id = rp.id AND ra.owner_id = rp.user_id
          AND ra.viewer_id = ? AND ra.status = 'accepted' AND ra.revoked_at IS NULL)))`,
  params: [viewerId, viewerId],
});

export const readScope = (userId, scope = {}, { owner = 'd.user_id', profile = 'm.profile_id' } = {}) => {
  const parts = [`${owner} = ?`];
  const params = [userId];
  if (scope.profileId !== undefined) { parts.push(`${profile} = ?`); params.push(scope.profileId); }
  if (scope.profileId !== undefined || (scope.viewerId && String(scope.viewerId) !== String(userId))) {
    const visible = profileVisibility(profile, owner, scope.viewerId ?? userId);
    parts.push(visible.sql); params.push(...visible.params);
  }
  return { sql: parts.join(' AND '), params };
};

export const readableProfile = async (viewerId, profileId, conn = pool) => {
  if (!isIdString(profileId)) throw new AppError('Geçersiz profil kimliği.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
  const visible = profileVisibility('p.id', 'p.user_id', viewerId);
  const [rows] = await conn.execute(`SELECT p.* FROM profiles p WHERE p.id = ? AND ${visible.sql} LIMIT 1`, [profileId, ...visible.params]);
  if (!rows.length) throw new AppError('Profil bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
  return rows[0];
};
