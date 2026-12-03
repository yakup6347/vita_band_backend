import { Router } from 'express';
import { EventController } from '../controllers/event.controller.js';
import { ThresholdController } from '../controllers/threshold.controller.js';
import { ProfileController } from '../controllers/profile.controller.js';
import { MeasurementService } from '../services/measurement.service.js';
import { readableProfile } from '../services/read-scope.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { AccessController } from '../controllers/access.controller.js';
import { PairingController } from '../controllers/pairing.controller.js';
import { authenticateUser, requireRole } from '../middlewares/auth.middleware.js';
import { uploadProfilePhoto } from '../middlewares/upload.middleware.js';

// Profil okuma: sahibi veya profil izni olan kullanıcı; yazma: yalnızca sahibi.
const router = Router();
router.use(authenticateUser);
const owner = requireRole('monitored');

router.post('/', owner, ProfileController.create);
router.get('/', ProfileController.list);
router.get('/:profileId', ProfileController.get);
const profileRead = (method) => async (req, res, next) => {
  try {
    const p = await readableProfile(req.user.id, req.params.profileId);
    const scope = { profileId: String(p.id), viewerId: req.user.id };
    const data = method === 'history'
      ? await MeasurementService.getMeasurementHistory(String(p.user_id), req.query, scope)
      : method === 'latest'
        ? await MeasurementService.getLatestMeasurement(String(p.user_id), scope)
        : await MeasurementService.getHealthSummary(String(p.user_id), scope);
    return sendSuccess(res, data, 'Profil verisi getirildi.');
  } catch (err) { next(err); }
};
router.get('/:profileId/measurements/latest', profileRead('latest'));
router.get('/:profileId/measurements', profileRead('history'));
router.get('/:profileId/summary', profileRead('summary'));
router.get('/:profileId/events',EventController.profileList);
router.get('/:profileId/thresholds', ThresholdController.profileGet);
router.put('/:profileId/thresholds', owner, ThresholdController.profilePut);
router.get('/:profileId/device-config', owner, ThresholdController.profileDeviceConfig);
router.post('/:profileId/thresholds/sync', owner, ThresholdController.profileSync);
router.post('/:profileId/access', owner, AccessController.requestAccess);
router.put('/:profileId', owner, ProfileController.update);
router.delete('/:profileId', owner, ProfileController.remove);

router.get('/:profileId/photo', ProfileController.photo);
router.put('/:profileId/photo', owner, ProfileController.assertOwned, uploadProfilePhoto, ProfileController.setPhoto);
router.delete('/:profileId/photo', owner, ProfileController.removePhoto);

// Bileklik eşleştirme (endpoint.md §15.1, §15.2)
router.post('/:profileId/devices', owner, PairingController.pair);
router.delete('/:profileId/devices/:deviceId', owner, PairingController.unpair);

export default router;
