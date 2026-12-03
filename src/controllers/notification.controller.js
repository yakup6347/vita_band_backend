import { NotificationPreferencesService } from '../services/notification-preferences.service.js';
import { NotificationService } from '../services/notification.service.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { HTTP_STATUS } from '../constants/index.js';

export class NotificationController {
  static async getPreferences(req,res,next) { try { return sendSuccess(res,await NotificationPreferencesService.get(req.user.id),'Bildirim tercihleri getirildi.'); } catch(e) {next(e);} }
  static async putPreferences(req,res,next) { try { return sendSuccess(res,await NotificationPreferencesService.put(req.user.id,req.body || {}),'Bildirim tercihleri güncellendi.'); } catch(e) {next(e);} }

  static async listMyNotifications(req, res, next) {
    try {
      const data = await NotificationService.listMyNotifications(req.user.id, req.query || {});
      return sendSuccess(res, data, 'Bildirimler getirildi.', HTTP_STATUS.OK);
    } catch (error) {
      return next(error);
    }
  }

  static async markAsRead(req, res, next) {
    try {
      const data = await NotificationService.markAsRead(req.user.id, req.params.id);
      return sendSuccess(res, data, 'Bildirim okundu olarak işaretlendi.', HTTP_STATUS.OK);
    } catch (error) {
      return next(error);
    }
  }
}
