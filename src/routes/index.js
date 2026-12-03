import { Router } from 'express';
import accessRoutes from './access.routes.js';
import eventRoutes from './event.routes.js';
import authRoutes from './auth.routes.js';
import meRoutes from './me.routes.js';
import userRoutes from './user.routes.js';
import profileRoutes from './profile.routes.js';
import deviceRoutes from './device.routes.js';
import measurementRoutes from './measurement.routes.js';
import appRoutes from './app.routes.js';
import supportRoutes from './support.routes.js';
import { checkAppVersion } from '../services/appVersion.service.js';
import { sendSuccess } from '../utils/apiResponse.js';

const router = Router();

// X-App-Platform + X-App-Version gönderen eski istemciler 426 alır (endpoint.md §17.2).
router.use(checkAppVersion);

router.get('/health', (_req, res) => {
  return sendSuccess(
    res,
    {
      status: 'ok',
      project: 'ÜLGEN Backend API v1.14 (Node.js + Pure JS + MySQL)',
      version: '1.14.0',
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
router.use('/app', appRoutes);
router.use('/support', supportRoutes);

export default router;
