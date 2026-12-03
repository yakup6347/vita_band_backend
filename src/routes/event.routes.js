import { Router } from 'express';
import { authenticateUser } from '../middlewares/auth.middleware.js';
import { EventController } from '../controllers/event.controller.js';
const router = Router();
router.use(authenticateUser);
router.get('/:eventId',EventController.detail);
export default router;
