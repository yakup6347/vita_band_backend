import { UserService } from '../services/user.service.js';
import { AccountService } from '../services/account.service.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { HTTP_STATUS } from '../constants/index.js';

export class UserController {
  static async getMe(req, res, next) {
    try {
      const user = await UserService.getMe(req.user.id);
      return sendSuccess(res, user, 'Kullanıcı bilgileri getirildi.', HTTP_STATUS.OK);
    } catch (error) {
      return next(error);
    }
  }

  static async deleteMe(req, res, next) {
    try {
      const data = await AccountService.deleteAccount(req.user.id, req.body || {});
      return sendSuccess(res, data, 'Hesabınız silindi.', HTTP_STATUS.OK);
    } catch (error) {
      return next(error);
    }
  }
}
