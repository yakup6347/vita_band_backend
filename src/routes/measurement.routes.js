import { Router } from 'express';
import { MeasurementController } from '../controllers/measurement.controller.js';
import { authenticateUser, requireRole } from '../middlewares/auth.middleware.js';

// Flutter toplu ölçüm gönderimi (endpoint.md §4.4)
const router = Router();
router.use(authenticateUser, requireRole('monitored'));

router.post('/batch', MeasurementController.recordBatch);

export default router;
