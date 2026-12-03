import { Router } from 'express';
import { MeasurementController } from '../controllers/measurement.controller.js';
import { ThresholdController } from '../controllers/threshold.controller.js';
import { EventController } from '../controllers/event.controller.js';
import { AccessController } from '../controllers/access.controller.js';
import { UserController } from '../controllers/user.controller.js';
import { authenticateUser, authorizeOwnerOrViewer, requireRole } from '../middlewares/auth.middleware.js';

// Yakın (viewer) erişimi: yalnızca GET; kabul edilmiş ve iptal edilmemiş izin gerekir (endpoint.md §1, §9).
const router = Router();
router.use(authenticateUser);

// Geriye dönük uyumluluk: GET /users/me = GET /me
router.get('/me', UserController.getMe);
// Hesap silme (endpoint.md §3.15): her rol, şifre doğrulamasıyla
router.delete('/me', UserController.deleteMe);

// Veri sahibi yalnız kendi hesabı adına davet gönderebilir. Viewer okuma izni yazma yetkisi vermez.
router.post('/:ownerId/access', requireRole('monitored'), AccessController.requestAccess);

router.use('/:id', authorizeOwnerOrViewer('id'));

router.get('/:id/measurements/latest', MeasurementController.getLatest);
router.get('/:id/measurements', MeasurementController.getHistory);
router.get('/:id/summary', MeasurementController.getSummary);
router.get('/:id/thresholds', ThresholdController.get);
router.get('/:id/events', EventController.list);

export default router;
