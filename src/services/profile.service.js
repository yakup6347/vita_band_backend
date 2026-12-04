import crypto from 'crypto';
import { initializeProfileConfig } from './profile-config.service.js';
import { readableProfile, profileVisibility } from './read-scope.js';
import fs from 'fs/promises';
import path from 'path';
import pool from '../config/db.js';
import { withTransaction } from '../utils/db.js';
import { env } from '../config/env.js';
import { AppError } from '../middlewares/error.middleware.js';
import { ERROR_CODES, HTTP_STATUS, MAX_PROFILES_PER_USER } from '../constants/index.js';
import { isIdString, toIsoUtc, toStringId } from '../utils/apiResponse.js';
import { detectImageType } from '../utils/imageType.js';
import { FieldErrors, charLength, hasLoneSurrogate } from '../utils/validation.js';
import { lockUserRow, unassignDevice } from './assignment.helpers.js';

export const PHOTO_DIR = path.join(env.UPLOAD_DIR, 'profile-photos');
const PHOTO_KEY_REGEX = /^[0-9a-f]{32}\.(jpg|png|webp)$/;

// photo_url veritabanında saklanmaz; fotoğraf bilgisinden üretilir. Kimlik doğrulama ister.
// ?v= parametresi fotoğraf değişince istemci önbelleğini geçersiz kılar.
const photoUrlOf = (row) =>
  row.photo_key ? `/api/v1/profiles/${row.id}/photo?v=${new Date(toIsoUtc(row.photo_updated_at)).getTime()}` : null;

export const formatProfile = (row) => ({
  id: toStringId(row.id),
  user_id: toStringId(row.user_id),
  first_name: row.first_name,
  last_name: row.last_name,
  description: row.description ?? null,
  photo_url: photoUrlOf(row),
  created_at: toIsoUtc(row.created_at),
  updated_at: toIsoUtc(row.updated_at),
});

const notFound = () => new AppError('Profil bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);


const readName = (errors, body, field) => {
  const v = body?.[field];
  if (typeof v !== 'string' || !v.trim() || charLength(v.trim()) > 100 || hasLoneSurrogate(v)) {
    errors.add(field, '1-100 karakterlik metin olmalıdır.');
    return undefined;
  }
  return v.trim();
};

// description: zorunlu anahtar (PUT tam değiştirme), değer null veya en fazla 500 karakter. Boş metin null sayılır.
const readDescription = (errors, body, { required }) => {
  if (!Object.prototype.hasOwnProperty.call(body ?? {}, 'description')) {
    if (required) errors.add('description', 'Zorunlu alan (açıklama yoksa null gönderin).');
    return null;
  }
  const v = body.description;
  if (v === null) return null;
  if (typeof v !== 'string' || charLength(v.trim()) > 500 || hasLoneSurrogate(v)) {
    errors.add('description', 'null veya en fazla 500 karakterlik metin olmalıdır.');
    return undefined;
  }
  return v.trim() || null;
};

const validateBody = (body, { requireAll }) => {
  const errors = new FieldErrors();
  const firstName = readName(errors, body, 'first_name');
  const lastName = readName(errors, body, 'last_name');
  const description = readDescription(errors, body, { required: requireAll });
  errors.throwIfAny('Profil bilgileri doğrulanamadı.');
  return { firstName, lastName, description };
};

const assertProfileId = (profileId) => {
  if (!isIdString(profileId)) {
    throw new AppError('Geçersiz profil kimliği.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
  }
};

// Sahibine ait ve silinmemiş profil; değilse 404 (başkasının profilinin varlığı da ifşa edilmez).
const getOwnedRow = async (conn, userId, profileId, { lock = false } = {}) => {
  assertProfileId(profileId);
  const [rows] = await conn.execute(
    `SELECT * FROM profiles WHERE id = ? AND user_id = ? AND deleted_at IS NULL LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [profileId, userId]
  );
  if (rows.length === 0) throw notFound();
  return rows[0];
};


const photoPath = (key) => {
  if (!PHOTO_KEY_REGEX.test(key)) throw new Error('Geçersiz fotoğraf anahtarı');
  return path.join(PHOTO_DIR, key);
};

// Dosya silme hatası işlemi bozmasın (ör. dosya zaten yok); yalnızca günlüğe yazılır.
// Silinemeyen dosyaları saatlik temizlik görevi toplar (workers/photo.cleanup.js).
export const removePhotoFile = async (key) => {
  if (!key) return;
  try {
    await fs.unlink(photoPath(key));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('❌ Profil fotoğrafı silinemedi:', err.message);
  }
};

// Yükleme başarısız olduysa yeni dosyayı sil; ANCAK commit sonucu belirsizse (bağlantı koptu) kayıt
// bu dosyayı gösteriyor olabilir. Veritabanına sorulamazsa dosya bırakılır: sahipsiz dosya, kırık
// referanstan iyidir ve temizlik görevi sonradan toplar. EEXIST: dosya bize ait değil, dokunulmaz.
const discardUnreferencedPhoto = async (key, err) => {
  if (err?.code === 'EEXIST') return;
  try {
    const [rows] = await pool.execute('SELECT 1 FROM profiles WHERE photo_key = ? LIMIT 1', [key]);
    if (rows.length === 0) await removePhotoFile(key);
  } catch {
    // Belirsiz: dosyayı bırak
  }
};

export class ProfileService {
  // Hesap başına en fazla MAX_PROFILES_PER_USER aktif profil. Kullanıcı satırı kilitlenerek sayılır,
  // böylece eşzamanlı isteklerle sınır aşılamaz.
  static async create(userId, body = {}) {
    const v = validateBody(body, { requireAll: false });
    const row = await withTransaction(async (conn) => {
      await conn.execute('SELECT id FROM users WHERE id = ? FOR UPDATE', [userId]);
      const [[{ n }]] = await conn.execute(
        'SELECT COUNT(*) AS n FROM profiles WHERE user_id = ? AND deleted_at IS NULL FOR SHARE',
        [userId]
      );
      if (Number(n) >= MAX_PROFILES_PER_USER) {
        throw new AppError(
          `Bir hesapta en fazla ${MAX_PROFILES_PER_USER} profil olabilir.`,
          HTTP_STATUS.CONFLICT,
          ERROR_CODES.CONFLICT,
          [{ field: 'profiles', reason: 'Profil sınırına ulaşıldı.', max: MAX_PROFILES_PER_USER }]
        );
      }
      const [ins] = await conn.execute(
        'INSERT INTO profiles (user_id, first_name, last_name, description) VALUES (?, ?, ?, ?)',
        [userId, v.firstName, v.lastName, v.description]
      );
      await initializeProfileConfig(conn,userId,ins.insertId);
      const [[created]] = await conn.execute('SELECT * FROM profiles WHERE id = ?', [ins.insertId]);
      return created;
    });
    return { profile: formatProfile(row) };
  }

  static async list(userId) {
    const visible = profileVisibility('p.id', 'p.user_id', userId);
    const [rows] = await pool.execute(
      `SELECT p.* FROM profiles p WHERE ${visible.sql} ORDER BY p.created_at ASC, p.id ASC`,
      visible.params
    );
    return {
      profiles: rows.map(formatProfile),
      max_profiles: MAX_PROFILES_PER_USER,
      remaining_slots: Math.max(0, MAX_PROFILES_PER_USER - rows.filter(r => String(r.user_id) === String(userId)).length),
    };
  }

  static async get(userId, profileId) {
    return { profile: formatProfile(await readableProfile(userId, profileId)) };
  }

  // PUT = tam değiştirme: first_name, last_name ve description anahtarı zorunlu (description null olabilir).
  static async update(userId, profileId, body = {}) {
    assertProfileId(profileId);
    const v = validateBody(body, { requireAll: true });
    const row = await withTransaction(async (conn) => {
      await getOwnedRow(conn, userId, profileId, { lock: true });
      await conn.execute('UPDATE profiles SET first_name = ?, last_name = ?, description = ? WHERE id = ?', [
        v.firstName,
        v.lastName,
        v.description,
        profileId,
      ]);
      const [[updated]] = await conn.execute('SELECT * FROM profiles WHERE id = ?', [profileId]);
      return updated;
    });
    return { profile: formatProfile(row) };
  }

  // Yumuşak silme: satır kalır (ölçüm/olay kayıtları korunur), fotoğraf silinir, bağlı bileklik ayrılır.
  static async remove(userId, profileId) {
    assertProfileId(profileId);
    const { row, oldKey } = await withTransaction(async (conn) => {
      await lockUserRow(conn, userId);
      // Kilit sırası: users → devices → profiles
      const [paired] = await conn.execute('SELECT id FROM devices WHERE profile_id = ? AND user_id = ? FOR UPDATE', [
        profileId,
        userId,
      ]);
      const current = await getOwnedRow(conn, userId, profileId, { lock: true });
      for (const d of paired) await unassignDevice(conn, d.id, 'profile_deleted');
      await conn.execute(
        `UPDATE profiles SET deleted_at = UTC_TIMESTAMP(3),
                photo_key = NULL, photo_content_type = NULL, photo_updated_at = NULL
         WHERE id = ?`,
        [profileId]
      );
      await conn.execute("UPDATE access_permissions SET status = 'revoked', revoked_at = UTC_TIMESTAMP(3) WHERE profile_id = ? AND status IN ('pending', 'accepted')", [profileId]);
      const [[updated]] = await conn.execute('SELECT * FROM profiles WHERE id = ?', [profileId]);
      return { row: updated, oldKey: current.photo_key };
    });
    await removePhotoFile(oldKey);
    return { id: toStringId(row.id), deleted_at: toIsoUtc(row.deleted_at) };
  }

  // Fotoğraf yükleme/değiştirme. Tür, istemcinin bildirdiğine değil dosya içeriğine göre belirlenir.
  static async setPhoto(userId, profileId, file) {
    assertProfileId(profileId);
    if (!file || !Buffer.isBuffer(file.buffer)) {
      throw new AppError(
        "Fotoğraf dosyası 'photo' alanında multipart/form-data olarak gönderilmelidir.",
        HTTP_STATUS.UNPROCESSABLE_ENTITY,
        ERROR_CODES.VALIDATION_ERROR,
        [{ field: 'photo', reason: 'Zorunlu dosya.' }]
      );
    }
    const type = detectImageType(file.buffer);
    if (!type) {
      throw new AppError(
        'Yalnızca JPEG, PNG veya WebP fotoğraf yüklenebilir.',
        HTTP_STATUS.UNPROCESSABLE_ENTITY,
        ERROR_CODES.VALIDATION_ERROR,
        [{ field: 'photo', reason: 'Desteklenmeyen dosya türü.' }]
      );
    }

    // Önce sahiplik (dosyayı boşuna diske yazmamak için), sonra yaz, sonra kaydı güncelle
    await getOwnedRow(pool, userId, profileId);
    const newKey = `${crypto.randomBytes(16).toString('hex')}.${type.ext}`;

    let result;
    try {
      await fs.mkdir(PHOTO_DIR, { recursive: true, mode: 0o700 });
      await fs.writeFile(photoPath(newKey), file.buffer, { flag: 'wx', mode: 0o600 });
      result = await withTransaction(async (conn) => {
        const current = await getOwnedRow(conn, userId, profileId, { lock: true });
        await conn.execute(
          'UPDATE profiles SET photo_key = ?, photo_content_type = ?, photo_updated_at = UTC_TIMESTAMP(3) WHERE id = ?',
          [newKey, type.contentType, profileId]
        );
        const [[updated]] = await conn.execute('SELECT * FROM profiles WHERE id = ?', [profileId]);
        return { row: updated, oldKey: current.photo_key };
      });
    } catch (err) {
      await discardUnreferencedPhoto(newKey, err);
      throw err;
    }
    await removePhotoFile(result.oldKey);
    return { profile: formatProfile(result.row) };
  }

  static async removePhoto(userId, profileId) {
    const result = await withTransaction(async (conn) => {
      const current = await getOwnedRow(conn, userId, profileId, { lock: true });
      await conn.execute(
        'UPDATE profiles SET photo_key = NULL, photo_content_type = NULL, photo_updated_at = NULL WHERE id = ?',
        [profileId]
      );
      const [[updated]] = await conn.execute('SELECT * FROM profiles WHERE id = ?', [profileId]);
      return { row: updated, oldKey: current.photo_key };
    });
    await removePhotoFile(result.oldKey);
    return { profile: formatProfile(result.row) };
  }

  // Fotoğrafın içeriği (en fazla PROFILE_PHOTO_MAX_BYTES). Dosya tamamen okunur; böylece yanıt
  // başlıkları yazılmadan önce tüm hatalar (dosya yok, erişim yok) yakalanır.
  static async getPhoto(userId, profileId) {
    const row = await readableProfile(userId, profileId);
    const missing = () => new AppError('Bu profilin fotoğrafı yok.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
    if (!row.photo_key) throw missing();
    try {
      return { buffer: await fs.readFile(photoPath(row.photo_key)), contentType: row.photo_content_type };
    } catch (err) {
      if (err.code === 'ENOENT') throw missing();
      throw err;
    }
  }

  // Dosya belleğe alınmadan önce çalışan sahiplik kontrolü (upload ara katmanı için)
  static async assertOwned(userId, profileId) {
    await getOwnedRow(pool, userId, profileId);
  }
}
