import { DeviceService } from '../services/device.service.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { HTTP_STATUS } from '../constants/index.js';

export class DeviceController {
  static async addDevice(req, res, next) {
    try {
      const { created, device } = await DeviceService.addDevice(req.user.id, req.body || {});
      return sendSuccess(
        res,
        { device },
        created ? 'Cihaz başarıyla eklendi.' : 'Cihaz yeniden aktifleştirildi.',
        created ? HTTP_STATUS.CREATED : HTTP_STATUS.OK
      );
    } catch (error) {
      return next(error);
    }
  }

  static async getMyDevices(req, res, next) {
    try {
      const data = await DeviceService.getUserDevices(req.user.id, {
        includeInactive: req.query.include_inactive === 'true',
      });
      return sendSuccess(res, data, 'Cihazlar getirildi.');
    } catch (error) {
      return next(error);
    }
  }

  static async deactivate(req, res, next) {
    try {
      const data = await DeviceService.deactivateDevice(req.user.id, req.params.deviceId);
      return sendSuccess(res, data, 'Cihaz pasifleştirildi.');
    } catch (error) {
      return next(error);
    }
  }

  static async heartbeat(req, res, next) {
    try {
      const data = await DeviceService.heartbeat(req.device, req.body || {});
      return sendSuccess(res, data, 'Cihaz durumu güncellendi.');
    } catch (error) {
      return next(error);
    }
  }
}
