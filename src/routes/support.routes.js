import { Router } from 'express';
import { SupportController } from '../controllers/support.controller.js';
import { authenticateUser } from '../middlewares/auth.middleware.js';

// Destek talepleri (endpoint.md §17.3): her rol kendi taleplerini oluşturur ve görür.
const router = Router();
router.use(authenticateUser);

router.post('/tickets', SupportController.create);
router.get('/tickets', SupportController.list);
router.get('/tickets/:id', SupportController.detail);

export default router;
