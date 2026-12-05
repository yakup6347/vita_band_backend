import { AppVersionService } from '../services/appVersion.service.js';
import { sendSuccess } from '../utils/apiResponse.js';

export class AppController {
  static async getVersion(req, res, next) {
    try {
      const data = await AppVersionService.getVersionInfo(req.query);
      res.set('Cache-Control', 'public, max-age=60');
      return sendSuccess(res, data, 'Uygulama sürüm bilgisi getirildi.');
    } catch (error) {
      return next(error);
    }
  }
}
