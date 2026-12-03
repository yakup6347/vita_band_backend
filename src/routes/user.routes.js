import { Router } from 'express';
import { MeasurementController } from '../controllers/measurement.controller.js';
import { ThresholdController } from '../controllers/threshold.controller.js';
import { EventController } from '../controllers/event.controller.js';
import { UserController } from '../controllers/user.controller.js';
import { authenticateUser, authorizeOwnerOrViewer } from '../middlewares/auth.middleware.js';

// Yakın (viewer) erişimi: yalnızca GET; kabul edilmiş ve iptal edilmemiş izin gerekir (endpoint.md §1, §9).
const router = Router();
router.use(authenticateUser);

// Geriye dönük uyumluluk: GET /users/me = GET /me
router.get('/me', UserController.getMe);

router.use('/:id', authorizeOwnerOrViewer('id'));

router.get('/:id/measurements/latest', MeasurementController.getLatest);
router.get('/:id/measurements', MeasurementController.getHistory);
router.get('/:id/summary', MeasurementController.getSummary);
router.get('/:id/thresholds', ThresholdController.get);
router.get('/:id/events', EventController.list);

export default router;
