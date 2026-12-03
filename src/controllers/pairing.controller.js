import { PairingService } from '../services/pairing.service.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { HTTP_STATUS } from '../constants/index.js';

const MESSAGES = {
  moved: 'Bileklik profile aktarıldı.',
  unchanged: 'Bileklik zaten bu profile atanmış.',
  ownership_transferred: 'Bileklik hesabınıza devredildi.',
  cancelled: 'Bekleyen devir iptal edildi.',
};

export const PairingController = {
  async pair(req, res, next) {
    try {
      const { created, device } = await PairingService.pair(req.user.id, req.params.profileId, req.body || {});
      return sendSuccess(
        res,
        { device },
        created ? 'Bileklik profile atandı.' : 'Bileklik zaten bu profile atanmış.',
        created ? HTTP_STATUS.CREATED : HTTP_STATUS.OK
      );
    } catch (error) {
      return next(error);
    }
  },

  async unpair(req, res, next) {
    try {
      const data = await PairingService.unpair(req.user.id, req.params.profileId, req.params.deviceId);
      return sendSuccess(res, data, 'Bileklik profilden ayrıldı.');
    } catch (error) {
      return next(error);
    }
  },

  async transfer(req, res, next) {
    try {
      const data = await PairingService.transfer(req.user, req.params.deviceId, req.body || {});
      if (data.transfer_code) {
        return sendSuccess(res, data, 'Devir başlatıldı. Kodu ve bileklik kimliğini alıcıya iletin.', HTTP_STATUS.CREATED);
      }
      return sendSuccess(res, data, MESSAGES[data.status] || 'İşlem tamamlandı.');
    } catch (error) {
      return next(error);
    }
  },
};
