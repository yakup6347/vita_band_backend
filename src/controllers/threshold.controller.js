import { ThresholdService } from '../services/threshold.service.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { targetUserId } from './measurement.controller.js';

export class ThresholdController {
  static async get(req, res, next) {
    try {
      // Yakın (viewer) okurken sahibin kaydına yazılmaz
      const data = await ThresholdService.getThresholds(targetUserId(req), {
        ensure: req.params.id === undefined,
      });
      return sendSuccess(res, data, 'Eşik değerleri getirildi.');
    } catch (error) {
      return next(error);
    }
  }

  static async put(req, res, next) {
    try {
      const data = await ThresholdService.putThresholds(req.user.id, req.body || {});
      return sendSuccess(res, data, 'Eşik değerleri güncellendi.');
    } catch (error) {
      return next(error);
    }
  }

  static async listFall(req, res, next) {
    try {
      const data = await ThresholdService.listFallThresholds(req.user.id);
      return sendSuccess(res, data, 'Düşme eşikleri getirildi.');
    } catch (error) {
      return next(error);
    }
  }

  static async getFall(req, res, next) {
    try {
      const data = await ThresholdService.getFallThreshold(req.user.id, req.params.activityCode);
      return sendSuccess(res, data, 'Düşme eşiği getirildi.');
    } catch (error) {
      return next(error);
    }
  }

  static async putFall(req, res, next) {
    try {
      const data = await ThresholdService.putFallThreshold(req.user.id, req.params.activityCode, req.body || {});
      return sendSuccess(res, data, 'Düşme eşiği güncellendi.');
    } catch (error) {
      return next(error);
    }
  }

  static async deviceConfig(req, res, next) {
    try {
      const data = await ThresholdService.getDeviceConfig(req.user.id, req.params.activityCode);
      return sendSuccess(res, data, 'Cihaz ayarı hazırlandı.');
    } catch (error) {
      return next(error);
    }
  }
}
