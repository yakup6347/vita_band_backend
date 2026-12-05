import pool from '../config/db.js';
import { verifyToken } from '../utils/jwt.js';
import { isIdString, sendError, toStringId } from '../utils/apiResponse.js';
import { ERROR_CODES, HTTP_STATUS } from '../constants/index.js';

// Bearer JWT ile kullanıcı doğrulama. Kullanıcı kimliği yalnızca token'dan alınır.
export const authenticateUser = async (req, res, next) => {
  // İzin iptalinden sonraki okumalar yetki denetimini atlayan HTTP önbelleğinden gelmemeli.
  res.set('Cache-Control','private, no-store');
  res.vary('Authorization');
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return sendError(
      res,
      'Yetkilendirme belirteci (token) eksik veya geçersiz format.',
      HTTP_STATUS.UNAUTHORIZED,
      ERROR_CODES.UNAUTHORIZED
    );
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return sendError(
      res,
      'Yetkilendirme belirteci boş olamaz.',
      HTTP_STATUS.UNAUTHORIZED,
      ERROR_CODES.UNAUTHORIZED
    );
  }

  let decoded;
  try {
    decoded = verifyToken(token);
  } catch {
    return sendError(
      res,
      'Oturum süresi dolmuş veya geçersiz token.',
      HTTP_STATUS.UNAUTHORIZED,
      ERROR_CODES.UNAUTHORIZED
    );
  }

  try {
    // Yalnızca sunucunun ürettiği biçim kabul edilir: userId + tamsayı tv + oturum ailesi fid + exp (endpoint.md §1, §3.9).
    // Sır sızsa bile süresiz veya oturumsuz token üretilip kullanılamaz.
    const userId = decoded.userId;
    if (
      !isIdString(userId) ||
      typeof decoded.exp !== 'number' ||
      !Number.isSafeInteger(decoded.tv) || decoded.tv < 0 ||
      typeof decoded.fid !== 'string' || !decoded.fid
    ) {
      return sendError(res, 'Geçersiz token.', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED);
    }
    const [users] = await pool.execute(
      'SELECT id, full_name, email, role, is_active, email_verified_at, token_version FROM users WHERE id = ? LIMIT 1',
      [userId]
    );

    // token_version: şifre sıfırlama veya tüm oturumları kapatma sonrası eski erişim token'ları geçersizdir
    if (
      users.length === 0 ||
      Number(users[0].is_active) !== 1 ||
      decoded.tv !== Number(users[0].token_version)
    ) {
      return sendError(
        res,
        'Kullanıcı hesabı bulunamadı veya aktif değil.',
        HTTP_STATUS.UNAUTHORIZED,
        ERROR_CODES.UNAUTHORIZED
      );
    }

    // Oturum (refresh token ailesi) kapatıldıysa (çıkış, çalıntı tespiti) erişim token'ı da geçersizdir
    {
      const [active] = await pool.execute(
        'SELECT 1 FROM refresh_tokens WHERE family_id = ? AND user_id = ? AND revoked_at IS NULL LIMIT 1',
        [decoded.fid, userId]
      );
      if (active.length === 0) {
        return sendError(res, 'Oturum sonlandırılmış; lütfen yeniden giriş yapın.', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED);
      }
    }

    const user = users[0];
    req.user = {
      id: toStringId(user.id),
      email: user.email,
      full_name: user.full_name,
      role: user.role,
      email_verified: user.email_verified_at !== null,
    };
    return next();
  } catch (err) {
    return next(err);
  }
};

// Rol kısıtı: ör. requireRole('monitored') — takip eden (follower) hesaplar veri sahibi işlemlerini yapamaz.
export const requireRole = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user?.role)) {
      return sendError(
        res,
        roles.includes('monitored')
          ? 'Bu işlem yalnızca takip edilen (monitored) hesaplar içindir.'
          : 'Bu işlem için hesap rolünüz yetkili değil.',
        HTTP_STATUS.FORBIDDEN,
        ERROR_CODES.FORBIDDEN
      );
    }
    return next();
  };
};

// /me/devices/:deviceId/... — cihaz token'daki kullanıcıya ait ve aktif olmalı; değilse 404.
export const loadOwnedDevice = (paramName = 'deviceId') => {
  return async (req, res, next) => {
    try {
      const deviceId = req.params[paramName];
      if (!isIdString(deviceId)) {
        return sendError(res, 'Geçersiz cihaz kimliği.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
      }

      const [rows] = await pool.execute(
        'SELECT id, user_id, device_code, name FROM devices WHERE id = ? AND user_id = ? AND is_active = TRUE AND retired_at IS NULL LIMIT 1',
        [deviceId, req.user.id]
      );

      if (rows.length === 0) {
        return sendError(res, 'Cihaz bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
      }

      req.device = {
        id: toStringId(rows[0].id),
        user_id: toStringId(rows[0].user_id),
        device_code: rows[0].device_code,
        name: rows[0].name,
      };
      return next();
    } catch (err) {
      return next(err);
    }
  };
};

// /users/:id/... — hedef kullanıcının kendisi VEYA kabul edilmiş, iptal edilmemiş izni olan yakını (salt okuma).
export const authorizeOwnerOrViewer = (paramName = 'id') => {
  return async (req, res, next) => {
    try {
      const targetUserId = String(req.params[paramName] ?? '');
      if (!isIdString(targetUserId)) {
        return sendError(res, 'Geçersiz kullanıcı kimliği.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
      }

      if (targetUserId === req.user.id) {
        // Kendi verisine erişim yalnızca veri sahibi rolüyle (rol kuralı /me ile aynı)
        if (req.user.role !== 'monitored') {
          return sendError(
            res,
            'Bu işlem yalnızca takip edilen (monitored) hesaplar içindir.',
            HTTP_STATUS.FORBIDDEN,
            ERROR_CODES.FORBIDDEN
          );
        }
        return next();
      }

      const [rows] = await pool.execute(
        `SELECT p.id
         FROM access_permissions p
         JOIN users owner_u ON p.owner_id = owner_u.id
         JOIN profiles rp ON rp.id = p.profile_id AND rp.user_id = p.owner_id AND rp.deleted_at IS NULL
         WHERE p.owner_id = ?
           AND p.viewer_id = ?
           AND p.status = 'accepted'
           AND p.revoked_at IS NULL
           AND owner_u.is_active = TRUE
         LIMIT 1`,
        [targetUserId, req.user.id]
      );

      if (rows.length === 0) {
        return sendError(
          res,
          'Bu veriye erişim izniniz bulunmuyor.',
          HTTP_STATUS.FORBIDDEN,
          ERROR_CODES.FORBIDDEN
        );
      }

      return next();
    } catch (err) {
      return next(err);
    }
  };
};
