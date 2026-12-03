import { Router } from 'express';
import { PairingController } from '../controllers/pairing.controller.js';
import { authenticateUser, requireRole } from '../middlewares/auth.middleware.js';

// Bileklik aktarımı ve hesaplar arası sahiplik devri (endpoint.md §15.3, §15.4)
const router = Router();
router.use(authenticateUser, requireRole('monitored'));

router.put('/:deviceId/transfer', PairingController.transfer);

export default router;
