import { Router } from 'express';
import { ProfileController } from '../controllers/profile.controller.js';
import { PairingController } from '../controllers/pairing.controller.js';
import { authenticateUser, requireRole } from '../middlewares/auth.middleware.js';
import { uploadProfilePhoto } from '../middlewares/upload.middleware.js';

// Profil yönetimi (endpoint.md §14). Şimdilik yalnızca veri sahibi (monitored) hesaplar;
// takip edenlerin profil bazlı erişimi profil bazlı sorgularla birlikte eklenecek.
const router = Router();
router.use(authenticateUser, requireRole('monitored'));

router.post('/', ProfileController.create);
router.get('/', ProfileController.list);
router.get('/:profileId', ProfileController.get);
router.put('/:profileId', ProfileController.update);
router.delete('/:profileId', ProfileController.remove);

router.get('/:profileId/photo', ProfileController.photo);
router.put('/:profileId/photo', ProfileController.assertOwned, uploadProfilePhoto, ProfileController.setPhoto);
router.delete('/:profileId/photo', ProfileController.removePhoto);

// Bileklik eşleştirme (endpoint.md §15.1, §15.2)
router.post('/:profileId/devices', PairingController.pair);
router.delete('/:profileId/devices/:deviceId', PairingController.unpair);

export default router;
