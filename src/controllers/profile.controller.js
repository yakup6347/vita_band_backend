import { ProfileService } from '../services/profile.service.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { HTTP_STATUS } from '../constants/index.js';

const handle = (fn, message, status = HTTP_STATUS.OK) => async (req, res, next) => {
  try {
    return sendSuccess(res, await fn(req), message, status);
  } catch (error) {
    return next(error);
  }
};

export const ProfileController = {
  create: handle((r) => ProfileService.create(r.user.id, r.body || {}), 'Profil oluşturuldu.', HTTP_STATUS.CREATED),
  list: handle((r) => ProfileService.list(r.user.id), 'Profiller getirildi.'),
  get: handle((r) => ProfileService.get(r.user.id, r.params.profileId), 'Profil getirildi.'),
  update: handle((r) => ProfileService.update(r.user.id, r.params.profileId, r.body || {}), 'Profil güncellendi.'),
  remove: handle((r) => ProfileService.remove(r.user.id, r.params.profileId), 'Profil silindi.'),
  setPhoto: handle((r) => ProfileService.setPhoto(r.user.id, r.params.profileId, r.file), 'Profil fotoğrafı güncellendi.'),
  removePhoto: handle((r) => ProfileService.removePhoto(r.user.id, r.params.profileId), 'Profil fotoğrafı silindi.'),

  // Fotoğrafın kendisi (JSON değil). Tüm hatalar başlıklar yazılmadan önce oluşur; Range ve koşullu
  // istek (If-Match vb.) işlenmez, her zaman tam dosya döner (en fazla 2 MB).
  async photo(req, res, next) {
    try {
      const { buffer, contentType } = await ProfileService.getPhoto(req.user.id, req.params.profileId);
      res.set({
        'Content-Type': contentType,
        'Content-Length': String(buffer.length),
        'Cache-Control': 'private, max-age=300',
        'Content-Disposition': 'inline',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      });
      return res.status(HTTP_STATUS.OK).end(buffer);
    } catch (error) {
      return next(error);
    }
  },

  // Dosya belleğe alınmadan önce: geçersiz kimlik 400, sahip olunmayan/silinmiş profil 404
  async assertOwned(req, res, next) {
    try {
      await ProfileService.assertOwned(req.user.id, req.params.profileId);
      return next();
    } catch (error) {
      return next(error);
    }
  },
};
