import { Router } from 'express';
import accessRoutes from './access.routes.js';
import eventRoutes from './event.routes.js';
import authRoutes from './auth.routes.js';
import meRoutes from './me.routes.js';
import userRoutes from './user.routes.js';
import profileRoutes from './profile.routes.js';
import deviceRoutes from './device.routes.js';
import measurementRoutes from './measurement.routes.js';
import { sendSuccess } from '../utils/apiResponse.js';

const router = Router();

router.get('/health', (_req, res) => {
  return sendSuccess(
    res,
    {
      status: 'ok',
      project: 'ÜLGEN Backend API v1.12 (Node.js + Pure JS + MySQL)',
      version: '1.12.0',
      timestamp: new Date().toISOString(),
    },
    'Servis sağlıklı.'
  );
});

router.use('/access',accessRoutes);
router.use('/events',eventRoutes);
router.use('/auth', authRoutes);
router.use('/me', meRoutes);
router.use('/users', userRoutes);
router.use('/profiles', profileRoutes);
router.use('/devices', deviceRoutes);
router.use('/measurements', measurementRoutes);

export default router;
