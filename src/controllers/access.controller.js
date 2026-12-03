import { AccessService } from '../services/access.service.js';
import { isIdString, sendSuccess } from '../utils/apiResponse.js';
import { AppError } from '../middlewares/error.middleware.js';
import { ERROR_CODES, HTTP_STATUS } from '../constants/index.js';

export class AccessController {
  static async requestAccess(req, res, next) {
    try {
      if (req.params.ownerId !== undefined) {
        if (!isIdString(req.params.ownerId)) throw new AppError('Geçersiz veri sahibi kimliği.', HTTP_STATUS.BAD_REQUEST, ERROR_CODES.BAD_REQUEST);
        if (String(req.params.ownerId) !== String(req.user.id)) throw new AppError('Veri sahibi bulunamadı.', HTTP_STATUS.NOT_FOUND, ERROR_CODES.NOT_FOUND);
      }
      const data = await AccessService.requestAccess(req.user.id, { ...(req.body || {}), ...(req.params.profileId ? { profile_id: req.params.profileId } : {}) });
      const status = data.permissions && data.created_count + data.reissued_count === 0 ? HTTP_STATUS.OK : HTTP_STATUS.CREATED;
      return sendSuccess(res, data, 'Erişim isteği gönderildi.', status);
    } catch (error) {
      return next(error);
    }
  }

  static async listMyAccess(req, res, next) {
    try {
      const data = await AccessService.listMyAccess(req.user.id);
      return sendSuccess(res, data, 'Erişim izinleri getirildi.', HTTP_STATUS.OK);
    } catch (error) {
      return next(error);
    }
  }

  static async respondToAccess(req, res, next) {
    try {
      const data = await AccessService.respondToAccess(
        req.user.id,
        req.params.id,
        req.body || {}
      );
      return sendSuccess(res, data, 'Erişim isteği güncellendi.', HTTP_STATUS.OK);
    } catch (error) {
      return next(error);
    }
  }

  static async revokeAccess(req, res, next) {
    try {
      const data = await AccessService.revokeAccess(req.user.id, req.params.id);
      return sendSuccess(res, data, 'Erişim izni iptal edildi.', HTTP_STATUS.OK);
    } catch (error) {
      return next(error);
    }
  }
}
