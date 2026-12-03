import { Router } from 'express';
import { AuthController } from '../controllers/auth.controller.js';

// Kimlik doğrulama gerektirmeyen hesap/oturum uçları (endpoint.md §3.1-§3.2, §3.8-§3.13)
const router = Router();

router.post('/register', AuthController.register);
router.post('/login', AuthController.login);
router.post('/refresh', AuthController.refresh);
router.post('/logout', AuthController.logout);
router.post('/verify-email', AuthController.verifyEmail);
router.post('/verify-email/resend', AuthController.resendVerification);
router.post('/forgot-password', AuthController.forgotPassword);
router.post('/reset-password', AuthController.resetPassword);

export default router;
