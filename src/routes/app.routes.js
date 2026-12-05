import { Router } from 'express';
import { AppController } from '../controllers/app.controller.js';

// Kimlik doğrulama gerektirmez: uygulama açılışta ve girişten önce sürüm kontrolü yapar (endpoint.md §17.1).
const router = Router();
router.get('/version', AppController.getVersion);

export default router;
