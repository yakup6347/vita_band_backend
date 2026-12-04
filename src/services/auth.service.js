import crypto from 'crypto';
import pool from '../config/db.js';
import { withTransaction } from '../utils/db.js';
import { hashPassword, comparePassword } from '../utils/password.js';
import { generateToken } from '../utils/jwt.js';
import { AppError } from '../middlewares/error.middleware.js';
import { ERROR_CODES, HTTP_STATUS, USER_ROLES } from '../constants/index.js';
import { env } from '../config/env.js';
import { toBool, toIsoUtc, toStringId } from '../utils/apiResponse.js';
import { generateFamilyId, generateOpaqueToken, hashToken } from '../utils/tokens.js';
import { charLength, hasLoneSurrogate } from '../utils/validation.js';
import { sendPasswordResetMail, sendVerificationMail } from './mail.service.js';
import { ensureUserConfig } from './threshold.service.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 6;
const MAX_PASSWORD_LENGTH = 72; // bcrypt yalnızca ilk 72 baytı kullanır

export const USER_COLUMNS =
  'id, full_name, email, role, is_active, email_verified_at, created_at, updated_at';

export const formatUser = (row) => ({
  id: toStringId(row.id),
  full_name: row.full_name,
  email: row.email,
  role: row.role,
  is_active: toBool(row.is_active),
  email_verified: row.email_verified_at !== null && row.email_verified_at !== undefined,
  email_verified_at: toIsoUtc(row.email_verified_at),
  created_at: toIsoUtc(row.created_at),
  updated_at: toIsoUtc(row.updated_at),
});

const validationError = (message, field) =>
  new AppError(message, HTTP_STATUS.UNPROCESSABLE_ENTITY, ERROR_CODES.VALIDATION_ERROR, field ? [{ field, reason: message }] : null);

const normalizeEmail = (email) => (typeof email === 'string' ? email.trim().toLowerCase() : '');

const assertPassword = (password, field = 'password') => {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH || Buffer.byteLength(password) > MAX_PASSWORD_LENGTH || hasLoneSurrogate(password)) {
    throw validationError(`Şifre en az ${MIN_PASSWORD_LENGTH} karakter ve UTF-8 olarak en fazla ${MAX_PASSWORD_LENGTH} bayt olmalıdır.`, field);
  }
};

const invalidCredentials = () =>
  new AppError('E-posta veya şifre hatalı.', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED);

const invalidSession = () =>
  new AppError('Oturum geçersiz veya süresi dolmuş; lütfen yeniden giriş yapın.', HTTP_STATUS.UNAUTHORIZED, ERROR_CODES.UNAUTHORIZED);

const inactiveAccount = () =>
  new AppError('Kullanıcı hesabı aktif değil.', HTTP_STATUS.FORBIDDEN, ERROR_CODES.FORBIDDEN);


// Hesap yokken de bcrypt çalışsın diye sabit sahte hash (yanıt süresinden hesap varlığı anlaşılmasın)
let dummyHashPromise = null;
const getDummyHash = () => {
  dummyHashPromise ??= hashPassword(crypto.randomBytes(16).toString('hex'));
  return dummyHashPromise;
};

// E-posta gönderimi yanıtı bekletmez (süre farkından hesap varlığı anlaşılmasın)
const sendInBackground = (promise) => {
  promise.catch((err) => console.error('❌ E-posta gönderilemedi:', err.message));
};

const userAgentOf = (ua) => (typeof ua === 'string' && ua.trim() ? ua.trim().slice(0, 255) : null);

/*
 * KİLİT SIRASI (deadlock önleme): her akışta önce users satırı (FOR UPDATE), sonra
 * refresh_tokens / auth_tokens satırları kilitlenir. Token'dan kullanıcıya ulaşmak gerekiyorsa
 * token önce kilitsiz okunur, kullanıcı kilitlenir, token kilitlenerek yeniden okunur.
 */
const lockUser = async (conn, userId) => {
  const [[row]] = await conn.execute(
    `SELECT ${USER_COLUMNS}, password_hash, token_version FROM users WHERE id = ? FOR UPDATE`,
    [userId]
  );
  return row;
};

// Yeni refresh token (aynı oturum ailesinde veya yeni oturum) + erişim token'ı.
// Erişim token'ı oturum ailesini (fid) taşır: oturum kapanınca erişim token'ı da geçersiz olur.
const issueSession = async (conn, user, { familyId = generateFamilyId(), userAgent = null } = {}) => {
  const refreshToken = generateOpaqueToken();
  const ttlMs = env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
  const [ins] = await conn.execute(
    `INSERT INTO refresh_tokens (user_id, family_id, token_version, token_hash, expires_at, user_agent)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [user.id, familyId, Number(user.token_version), hashToken(refreshToken), new Date(Date.now() + ttlMs), userAgentOf(userAgent)]
  );
  return {
    refreshTokenId: ins.insertId,
    tokens: {
      access_token: generateToken({ userId: toStringId(user.id), tv: Number(user.token_version), fid: familyId }),
      token_type: 'Bearer',
      expires_in: env.JWT_EXPIRES_IN,
      refresh_token: refreshToken,
      refresh_expires_in: Math.floor(ttlMs / 1000),
    },
  };
};

const revokeFamily = (conn, familyId, reason) =>
  conn.execute(
    'UPDATE refresh_tokens SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = ? WHERE family_id = ? AND revoked_at IS NULL',
    [reason, familyId]
  );

const revokeAllForUser = (conn, userId, reason) =>
  conn.execute(
    'UPDATE refresh_tokens SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = ? WHERE user_id = ? AND revoked_at IS NULL',
    [reason, userId]
  );

const isExpired = (value) => new Date(toIsoUtc(value)).getTime() <= Date.now();

// Tek kullanımlık e-posta kodu oluşturur; aynı amaçlı önceki kullanılmamış kodları geçersiz kılar.
// Son kod MAIL_RESEND_COOLDOWN_SECONDS içinde üretildiyse null döner (e-posta bombardımanına karşı).
// Çağıran users satırını kilitlemiş olmalıdır.
// newUser: aynı transaction'da az önce oluşturulan kullanıcı. Önceki kod olamayacağı için tarama/iptal atlanır;
// boş aralıktaki UPDATE gap lock alıp eşzamanlı kayıtlarda deadlock üretiyordu (QA R12).
const createAuthToken = async (conn, userId, purpose, ttlMs, { newUser = false } = {}) => {
  if (!newUser) {
    const [recent] = await conn.execute(
      `SELECT id FROM auth_tokens
       WHERE user_id = ? AND purpose = ? AND created_at > UTC_TIMESTAMP(3) - INTERVAL ? SECOND
       LIMIT 1`,
      [userId, purpose, env.MAIL_RESEND_COOLDOWN_SECONDS]
    );
    if (recent.length > 0) return null;

    await conn.execute(
      'UPDATE auth_tokens SET used_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND purpose = ? AND used_at IS NULL',
      [userId, purpose]
    );
  }
  const token = generateOpaqueToken();
  await conn.execute('INSERT INTO auth_tokens (user_id, purpose, token_hash, expires_at) VALUES (?, ?, ?, ?)', [
    userId,
    purpose,
    hashToken(token),
    new Date(Date.now() + ttlMs),
  ]);
  return token;
};

// Geçerli (kullanılmamış, süresi dolmamış) e-posta kodunu tüketir; kilitli kullanıcı satırını döndürür.
const consumeAuthToken = async (conn, rawToken, purpose) => {
  if (typeof rawToken !== 'string' || rawToken.length < 16 || rawToken.length > 128) return null;
  const [found] = await conn.execute('SELECT id, user_id FROM auth_tokens WHERE token_hash = ? AND purpose = ? LIMIT 1', [
    hashToken(rawToken),
    purpose,
  ]);
  if (found.length === 0) return null;

  const user = await lockUser(conn, found[0].user_id);
  const [valid] = await conn.execute(
    'SELECT id FROM auth_tokens WHERE id = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP(3) FOR UPDATE',
    [found[0].id]
  );
  if (valid.length === 0 || !user) return null;
  await conn.execute('UPDATE auth_tokens SET used_at = UTC_TIMESTAMP(3) WHERE id = ?', [found[0].id]);
  return user;
};

const refreshTokenRequired = () =>
  new AppError('refresh_token zorunludur.', HTTP_STATUS.UNPROCESSABLE_ENTITY, ERROR_CODES.VALIDATION_ERROR, [
    { field: 'refresh_token', reason: 'Zorunlu alan.' },
  ]);

export class AuthService {
  static async register({ full_name, email, password, role } = {}) {
    const cleanName = typeof full_name === 'string' ? full_name.trim() : '';
    const cleanEmail = normalizeEmail(email);
    const cleanRole = role === undefined || role === null ? 'monitored' : role;

    if (!cleanName || charLength(cleanName) > 150 || hasLoneSurrogate(cleanName)) {
      throw validationError('Ad soyad (full_name) zorunludur ve en fazla 150 karakter olabilir.', 'full_name');
    }
    if (!cleanEmail || cleanEmail.length > 254 || !EMAIL_REGEX.test(cleanEmail)) {
      throw validationError('Geçerli bir e-posta adresi giriniz.', 'email');
    }
    assertPassword(password);
    if (!USER_ROLES.includes(cleanRole)) {
      throw validationError(`role şu değerlerden biri olmalıdır: ${USER_ROLES.join(', ')}.`, 'role');
    }

    const [existing] = await pool.execute('SELECT id FROM users WHERE email = ? LIMIT 1', [cleanEmail]);
    if (existing.length > 0) {
      throw new AppError('Bu e-posta adresi ile kayıtlı bir kullanıcı zaten var.', HTTP_STATUS.CONFLICT, ERROR_CODES.CONFLICT);
    }

    const passwordHash = await hashPassword(password);
    const { user, verificationToken } = await withTransaction(async (conn) => {
      const [result] = await conn.execute(
        'INSERT INTO users (full_name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, TRUE)',
        [cleanName, cleanEmail, passwordHash, cleanRole]
      );
      // Yalnızca veri sahibi hesaplar için varsayılan eşikler
      if (cleanRole === 'monitored') await ensureUserConfig(conn, result.insertId);
      const token = await createAuthToken(
        conn,
        result.insertId,
        'email_verification',
        env.EMAIL_VERIFICATION_TTL_HOURS * 3600 * 1000,
        { newUser: true }
      );
      const [[row]] = await conn.execute(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`, [result.insertId]);
      return { user: row, verificationToken: token };
    });

    if (verificationToken) sendInBackground(sendVerificationMail(user.email, user.full_name, verificationToken));
    return { user: formatUser(user) };
  }

  /**
   * Giriş kuralları (endpoint.md §3.13):
   *  - e-posta yok veya şifre yanlış → 401 (hangisi olduğu söylenmez; süre de aynıdır)
   *  - şifre doğru ama hesap pasif → 403
   *  - e-posta doğrulanmamış → giriş serbest (email_verified=false döner)
   */
  static async login({ email, password } = {}, { userAgent } = {}) {
    const cleanEmail = normalizeEmail(email);
    // Eksik/yanlış türde alan diğer uçlar gibi 422 + details (endpoint.md §3.2, §12)
    const missing = [];
    if (!cleanEmail) missing.push({ field: 'email', reason: 'Zorunlu metin alanı.' });
    if (typeof password !== 'string' || !password) missing.push({ field: 'password', reason: 'Zorunlu metin alanı.' });
    if (missing.length) {
      throw new AppError('E-posta ve şifre zorunludur.', HTTP_STATUS.UNPROCESSABLE_ENTITY, ERROR_CODES.VALIDATION_ERROR, missing);
    }

    const [users] = await pool.execute(
      `SELECT ${USER_COLUMNS}, password_hash, token_version FROM users WHERE email = ? LIMIT 1`,
      [cleanEmail]
    );
    const user = users[0];
    const hasUsableHash = Boolean(user?.password_hash) && user.password_hash !== '!';
    const matched = await comparePassword(password, hasUsableHash ? user.password_hash : await getDummyHash());
    if (!user || !hasUsableHash || !matched) throw invalidCredentials();
    if (Number(user.is_active) !== 1) throw inactiveAccount();

    // bcrypt sırasında şifre sıfırlanmış/oturumlar kapatılmış olabilir: kilitleyip yeniden doğrula
    const tokens = await withTransaction(async (conn) => {
      const fresh = await lockUser(conn, user.id);
      if (
        !fresh ||
        fresh.password_hash !== user.password_hash ||
        Number(fresh.token_version) !== Number(user.token_version)
      ) {
        return { error: invalidCredentials() };
      }
      if (Number(fresh.is_active) !== 1) return { error: inactiveAccount() };
      return { data: (await issueSession(conn, fresh, { userAgent })).tokens };
    });
    if (tokens.error) throw tokens.error;
    return { ...tokens.data, user: formatUser(user) };
  }

  // Refresh token rotasyonu: eski token iptal edilir, aynı oturumda yenisi verilir.
  // İptal edilmiş (rotated) bir token tekrar gelirse token çalınmış sayılır ve oturumun tamamı kapatılır.
  static async refresh({ refresh_token: refreshToken } = {}, { userAgent } = {}) {
    if (typeof refreshToken !== 'string' || !refreshToken) throw refreshTokenRequired();
    // Biçimsiz (çok kısa/uzun) token da "bilinmeyen token" sayılır: 401 (endpoint.md §3.8)
    if (refreshToken.length < 16 || refreshToken.length > 128) throw invalidSession();
    const tokenHash = hashToken(refreshToken);

    const outcome = await withTransaction(async (conn) => {
      const [found] = await conn.execute('SELECT user_id FROM refresh_tokens WHERE token_hash = ? LIMIT 1', [tokenHash]);
      if (found.length === 0) return { error: invalidSession() };

      const user = await lockUser(conn, found[0].user_id);
      const [[current]] = await conn.execute('SELECT * FROM refresh_tokens WHERE token_hash = ? FOR UPDATE', [tokenHash]);

      if (current.revoked_at !== null) {
        if (current.revoke_reason === 'rotated') await revokeFamily(conn, current.family_id, 'reuse_detected');
        return { error: invalidSession() };
      }
      if (isExpired(current.expires_at)) return { error: invalidSession() };
      if (!user || Number(user.is_active) !== 1) {
        await revokeFamily(conn, current.family_id, 'account_inactive');
        return { error: inactiveAccount() };
      }
      // Şifre sıfırlama / tüm oturumları kapatma sonrası verilmiş eski sürüm token
      if (Number(current.token_version) !== Number(user.token_version)) {
        await revokeFamily(conn, current.family_id, 'stale_version');
        return { error: invalidSession() };
      }

      const { refreshTokenId, tokens } = await issueSession(conn, user, { familyId: current.family_id, userAgent });
      await conn.execute(
        `UPDATE refresh_tokens SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'rotated', replaced_by_id = ? WHERE id = ?`,
        [refreshTokenId, current.id]
      );
      return { data: { ...tokens, user: formatUser(user) } };
    });

    // İptal işlemleri commit edilmiş olmalı; hata transaction dışında fırlatılır.
    if (outcome.error) throw outcome.error;
    return outcome.data;
  }

  /**
   * Bu oturumu (veya all_sessions=true ise tüm oturumları) kapatır. Bilinmeyen token için de 200 döner.
   * all_sessions yalnızca AKTİF (iptal edilmemiş, süresi dolmamış) bir token ile çalışır; eski/çalınmış
   * bir token ile kullanıcının yeni oturumları kapatılamaz.
   */
  static async logout({ refresh_token: refreshToken, all_sessions: allSessions = false } = {}) {
    if (typeof refreshToken !== 'string' || !refreshToken || refreshToken.length > 128) throw refreshTokenRequired();
    if (typeof allSessions !== 'boolean') {
      throw new AppError('all_sessions boolean olmalıdır.', HTTP_STATUS.UNPROCESSABLE_ENTITY, ERROR_CODES.VALIDATION_ERROR, [
        { field: 'all_sessions', reason: 'JSON boolean olmalıdır.' },
      ]);
    }
    const tokenHash = hashToken(refreshToken);

    return withTransaction(async (conn) => {
      const [found] = await conn.execute('SELECT user_id FROM refresh_tokens WHERE token_hash = ? LIMIT 1', [tokenHash]);
      if (found.length === 0) return { revoked_sessions: 0, all_sessions: allSessions };

      await lockUser(conn, found[0].user_id);
      const [[current]] = await conn.execute('SELECT * FROM refresh_tokens WHERE token_hash = ? FOR UPDATE', [tokenHash]);
      const isActive = current.revoked_at === null && !isExpired(current.expires_at);

      if (allSessions) {
        if (!isActive) return { revoked_sessions: 0, all_sessions: true };
        const [[{ families }]] = await conn.execute(
          'SELECT COUNT(DISTINCT family_id) AS families FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL',
          [current.user_id]
        );
        await revokeAllForUser(conn, current.user_id, 'logout_all');
        // Henüz süresi dolmamış erişim token'larını da geçersiz kıl
        await conn.execute('UPDATE users SET token_version = token_version + 1 WHERE id = ?', [current.user_id]);
        return { revoked_sessions: Number(families), all_sessions: true };
      }
      const [res] = await revokeFamily(conn, current.family_id, 'logout');
      return { revoked_sessions: res.affectedRows > 0 ? 1 : 0, all_sessions: false };
    });
  }

  static async verifyEmail({ token } = {}) {
    const result = await withTransaction(async (conn) => {
      const user = await consumeAuthToken(conn, token, 'email_verification');
      if (!user) return null;
      await conn.execute(
        'UPDATE users SET email_verified_at = COALESCE(email_verified_at, UTC_TIMESTAMP(3)) WHERE id = ?',
        [user.id]
      );
      const [[row]] = await conn.execute(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`, [user.id]);
      return row;
    });
    if (!result) {
      throw new AppError('Doğrulama kodu geçersiz, kullanılmış veya süresi dolmuş.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
    }
    return { user: formatUser(result) };
  }

  // Hesap varlığını ifşa etmemek için her durumda aynı cevap döner.
  static async resendVerification({ email } = {}) {
    const cleanEmail = normalizeEmail(email);
    if (!EMAIL_REGEX.test(cleanEmail)) throw validationError('Geçerli bir e-posta adresi giriniz.', 'email');

    const sent = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        'SELECT id, full_name, email FROM users WHERE email = ? AND is_active = TRUE AND email_verified_at IS NULL LIMIT 1 FOR UPDATE',
        [cleanEmail]
      );
      if (rows.length === 0) return null;
      const token = await createAuthToken(conn, rows[0].id, 'email_verification', env.EMAIL_VERIFICATION_TTL_HOURS * 3600 * 1000);
      return token ? { user: rows[0], token } : null;
    });
    if (sent) sendInBackground(sendVerificationMail(sent.user.email, sent.user.full_name, sent.token));
    return { accepted: true };
  }

  // Hesap varlığını ifşa etmemek için her durumda aynı cevap döner.
  static async forgotPassword({ email } = {}) {
    const cleanEmail = normalizeEmail(email);
    if (!EMAIL_REGEX.test(cleanEmail)) throw validationError('Geçerli bir e-posta adresi giriniz.', 'email');

    const sent = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        'SELECT id, full_name, email FROM users WHERE email = ? AND is_active = TRUE LIMIT 1 FOR UPDATE',
        [cleanEmail]
      );
      if (rows.length === 0) return null;
      const token = await createAuthToken(conn, rows[0].id, 'password_reset', env.PASSWORD_RESET_TTL_MINUTES * 60 * 1000);
      return token ? { user: rows[0], token } : null;
    });
    if (sent) sendInBackground(sendPasswordResetMail(sent.user.email, sent.user.full_name, sent.token));
    return { accepted: true };
  }

  /**
   * Şifreyi değiştirir. Her zaman: tüm oturumlar kapanır, eski erişim token'ları geçersiz olur,
   * push token'lar pasifleşir (uygulama girişte yeniden kaydeder).
   * Hesap daha önce HİÇ doğrulanmamışsa (başkası bu e-postayla önceden kayıt olup hesaba izin/kişi
   * bırakmış olabilir): verilmiş erişim izinleri iptal edilir ve acil kişiler pasifleştirilir.
   */
  static async resetPassword({ token, new_password: newPassword } = {}) {
    assertPassword(newPassword, 'new_password');
    const passwordHash = await hashPassword(newPassword);

    const outcome = await withTransaction(async (conn) => {
      const user = await consumeAuthToken(conn, token, 'password_reset');
      if (!user) return { error: 'invalid' };
      if (Number(user.is_active) !== 1) return { error: 'inactive' };
      const wasUnverified = user.email_verified_at === null;

      await conn.execute(
        `UPDATE users SET password_hash = ?, password_changed_at = UTC_TIMESTAMP(3),
                token_version = token_version + 1,
                email_verified_at = COALESCE(email_verified_at, UTC_TIMESTAMP(3))
         WHERE id = ?`,
        [passwordHash, user.id]
      );
      await conn.execute(
        `UPDATE auth_tokens SET used_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND purpose = 'password_reset' AND used_at IS NULL`,
        [user.id]
      );
      await revokeAllForUser(conn, user.id, 'password_reset');
      const [push] = await conn.execute(
        'UPDATE push_tokens SET is_active = FALSE, revoked_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND is_active = TRUE',
        [user.id]
      );
      await conn.execute(
        `UPDATE device_transfers
         SET status = IF(expires_at <= UTC_TIMESTAMP(3), 'expired', 'cancelled'),
             completed_at = UTC_TIMESTAMP(3)
         WHERE from_user_id = ? AND status = 'pending'`,
        [user.id]
      );

      let accessRevoked = 0;
      let contactsDeactivated = 0;
      if (wasUnverified) {
        const [acc] = await conn.execute(
          `UPDATE access_permissions SET status = 'revoked', revoked_at = UTC_TIMESTAMP(3)
           WHERE owner_id = ? AND status IN ('pending', 'accepted')`,
          [user.id]
        );
        const [con] = await conn.execute('UPDATE contacts SET is_active = FALSE WHERE user_id = ? AND is_active = TRUE', [
          user.id,
        ]);
        accessRevoked = acc.affectedRows;
        contactsDeactivated = con.affectedRows;
      }
      return {
        data: {
          password_reset: true,
          push_tokens_deactivated: push.affectedRows,
          access_permissions_revoked: accessRevoked,
          contacts_deactivated: contactsDeactivated,
        },
      };
    });

    if (outcome.error === 'invalid') {
      throw new AppError('Sıfırlama kodu geçersiz, kullanılmış veya süresi dolmuş.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
    }
    if (outcome.error === 'inactive') throw inactiveAccount();
    return outcome.data;
  }
}
