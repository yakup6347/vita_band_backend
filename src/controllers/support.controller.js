import { SupportService } from '../services/support.service.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { HTTP_STATUS } from '../constants/index.js';

export class SupportController {
  static async create(req, res, next) {
    try {
      const data = await SupportService.createTicket(req.user.id, req.body || {}, {
        version: req.get('X-App-Version'),
        platform: req.get('X-App-Platform'),
      });
      return sendSuccess(res, data, 'Destek talebi oluşturuldu.', HTTP_STATUS.CREATED);
    } catch (error) {
      return next(error);
    }
  }

  static async list(req, res, next) {
    try {
      return sendSuccess(res, await SupportService.listTickets(req.user.id, req.query), 'Destek talepleri getirildi.');
    } catch (error) {
      return next(error);
    }
  }

  static async detail(req, res, next) {
    try {
      return sendSuccess(res, await SupportService.getTicket(req.user.id, req.params.id), 'Destek talebi getirildi.');
    } catch (error) {
      return next(error);
    }
  }
}
