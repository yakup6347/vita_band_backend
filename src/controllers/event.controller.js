import { EventService } from '../services/event.service.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { HTTP_STATUS } from '../constants/index.js';
import { targetUserId } from './measurement.controller.js';

export class EventController {
  static async create(req, res, next) {
    try {
      const { created, data } = await EventService.createFromPhone(req.device, req.body || {});
      return sendSuccess(
        res,
        data,
        created ? 'Acil durum olayı oluşturuldu.' : 'Olay zaten kayıtlı; mevcut olay döndürüldü.',
        created ? HTTP_STATUS.CREATED : HTTP_STATUS.OK
      );
    } catch (error) {
      return next(error);
    }
  }

  static async list(req, res, next) {
    try {
      const data = await EventService.listUserEvents(targetUserId(req), req.query || {}, { viewerId: req.user.id });
      return sendSuccess(res, data, 'Acil durum kayıtları getirildi.');
    } catch (error) {
      return next(error);
    }
  }

  static async detail(req,res,next) {
    try { return sendSuccess(res,await EventService.detail(req.user.id,req.params.eventId),'Olay detayı getirildi.'); }
    catch (err) { next(err); }
  }

  static async profileList(req,res,next) {
    try { return sendSuccess(res,await EventService.profileEvents(req.user.id,req.params.profileId,req.query || {}),'Profil olayları getirildi.'); }
    catch (err) { next(err); }
  }

  static async update(req, res, next) {
    try {
      const data = await EventService.updateEventStatus(req.user.id, req.params.id, req.body || {});
      const message =
        req.body?.action === 'resolve' ? 'Acil durum olayı çözüldü.' : 'Acil durum geri sayımı iptal edildi.';
      return sendSuccess(res, data, message);
    } catch (error) {
      return next(error);
    }
  }
}
