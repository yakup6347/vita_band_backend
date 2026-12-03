import { Router } from 'express';
import { authenticateUser } from '../middlewares/auth.middleware.js';
import { AccessController } from '../controllers/access.controller.js';

// /me/access/:id ile aynı yetki denetimlerini paylaşan uyum yolları.
const router = Router();
router.use(authenticateUser);
router.put('/:id', AccessController.respondToAccess);
router.delete('/:id', AccessController.revokeAccess);
export default router;
