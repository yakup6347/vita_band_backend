import { AuthService } from '../services/auth.service.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { HTTP_STATUS } from '../constants/index.js';

const handle = (fn, message, status = HTTP_STATUS.OK) => async (req, res, next) => {
  try {
    const data = await fn(req.body || {}, { userAgent: req.headers['user-agent'] });
    return sendSuccess(res, data, message, status);
  } catch (error) {
    return next(error);
  }
};

// Hesap varlığını ifşa etmeyen genel mesaj
const ACCEPTED_MESSAGE = 'Bu e-posta adresi kayıtlıysa ve işlem uygunsa bir e-posta gönderildi.';

export const AuthController = {
  register: handle((b) => AuthService.register(b), 'Kullanıcı başarıyla oluşturuldu.', HTTP_STATUS.CREATED),
  login: handle((b, o) => AuthService.login(b, o), 'Giriş başarılı.'),
  refresh: handle((b, o) => AuthService.refresh(b, o), 'Oturum yenilendi.'),
  logout: handle((b) => AuthService.logout(b), 'Oturum sonlandırıldı.'),
  verifyEmail: handle((b) => AuthService.verifyEmail(b), 'E-posta adresi doğrulandı.'),
  resendVerification: handle((b) => AuthService.resendVerification(b), ACCEPTED_MESSAGE),
  forgotPassword: handle((b) => AuthService.forgotPassword(b), ACCEPTED_MESSAGE),
  resetPassword: handle((b) => AuthService.resetPassword(b), 'Şifre güncellendi; tüm oturumlar kapatıldı.'),
};
