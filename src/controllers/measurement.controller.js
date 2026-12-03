import { MeasurementService } from '../services/measurement.service.js';
import { sendSuccess } from '../utils/apiResponse.js';

// /me/... → token'daki kullanıcı; /users/:id/... → izin kontrolünden geçmiş hedef kullanıcı
export const targetUserId = (req) => req.params.id ?? req.user.id;

export class MeasurementController {
  static async record(req, res, next) {
    try {
      const data = await MeasurementService.recordBatch(req.device, req.body || {});
      return sendSuccess(res, data, 'Sensör verileri işlendi.');
    } catch (error) {
      return next(error);
    }
  }

  static async recordBatch(req, res, next) {
    try {
      const data = await MeasurementService.recordProfileBatch(req.user.id, req.body);
      return sendSuccess(res, data, 'Toplu ölçüm verileri işlendi.');
    } catch (error) {
      return next(error);
    }
  }

  static async getLatest(req, res, next) {
    try {
      const data = await MeasurementService.getLatestMeasurement(targetUserId(req), { viewerId: req.user.id });
      return sendSuccess(res, data, 'Son ölçüm getirildi.');
    } catch (error) {
      return next(error);
    }
  }

  static async getHistory(req, res, next) {
    try {
      const data = await MeasurementService.getMeasurementHistory(targetUserId(req), req.query || {}, { viewerId: req.user.id });
      return sendSuccess(res, data, 'Ölçüm geçmişi getirildi.');
    } catch (error) {
      return next(error);
    }
  }

  static async getSummary(req, res, next) {
    try {
      const data = await MeasurementService.getHealthSummary(targetUserId(req), { viewerId: req.user.id });
      return sendSuccess(res, data, 'Sağlık özeti getirildi.');
    } catch (error) {
      return next(error);
    }
  }
}
