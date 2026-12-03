import multer from 'multer';
import { env } from '../config/env.js';
import { AppError } from './error.middleware.js';
import { ERROR_CODES, HTTP_STATUS } from '../constants/index.js';

// Dosya belleğe alınır; içerik doğrulanmadan diske yazılmaz (bkz. profile.service setPhoto).
const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: env.PROFILE_PHOTO_MAX_BYTES,
    files: 1,
    fields: 0,
    parts: 1,
    fieldNameSize: 32,
  },
}).single('photo');

// multer/busboy hatalarını API hata biçimine çevirir (aksi hâlde 500 olurdu).
export const uploadProfilePhoto = (req, res, next) => {
  photoUpload(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return next(
          new AppError(
            `Fotoğraf en fazla ${Math.floor(env.PROFILE_PHOTO_MAX_BYTES / 1024)} KB olabilir.`,
            HTTP_STATUS.PAYLOAD_TOO_LARGE,
            ERROR_CODES.PAYLOAD_TOO_LARGE,
            [{ field: 'photo', reason: 'Dosya çok büyük.' }]
          )
        );
      }
      return next(
        new AppError(
          "İstek yalnızca 'photo' adlı tek bir dosya içermelidir.",
          HTTP_STATUS.UNPROCESSABLE_ENTITY,
          ERROR_CODES.VALIDATION_ERROR,
          [{ field: err.field || 'photo', reason: err.code }]
        )
      );
    }
    return next(new AppError('Geçersiz multipart/form-data isteği.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST));
  });
};
