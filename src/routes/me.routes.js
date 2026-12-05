import { Router } from 'express';
import { UserController } from '../controllers/user.controller.js';
import { DeviceController } from '../controllers/device.controller.js';
import { MeasurementController } from '../controllers/measurement.controller.js';
import { ThresholdController } from '../controllers/threshold.controller.js';
import { EventController } from '../controllers/event.controller.js';
import { ContactController } from '../controllers/contact.controller.js';
import { AccessController } from '../controllers/access.controller.js';
import { PushTokenController } from '../controllers/pushToken.controller.js';
import { NotificationController } from '../controllers/notification.controller.js';
import { authenticateUser, loadOwnedDevice, requireRole } from '../middlewares/auth.middleware.js';

// Oturum sahibinin işlemleri. Kullanıcı kimliği yalnızca token'dan alınır (endpoint.md §1).
const router = Router();
router.use(authenticateUser);

router.get('/', UserController.getMe);

// Rol fark etmeksizin: erişim izinlerini görme/yanıtlama/iptal, push token, bildirimler
router.get('/access', AccessController.listMyAccess);
router.put('/access/:id', AccessController.respondToAccess);
router.delete('/access/:id', AccessController.revokeAccess);
router.post('/push-tokens', PushTokenController.register);
router.delete('/push-tokens/:id', PushTokenController.deactivate);
router.get('/notification-preferences', NotificationController.getPreferences);
router.put('/notification-preferences', NotificationController.putPreferences);
router.get('/notifications', NotificationController.listMyNotifications);
router.put('/notifications/:id/read', NotificationController.markAsRead);

// Buradan sonrası yalnızca takip edilen (veri sahibi) hesaplar içindir
router.use(requireRole('monitored'));

// Cihazlar (§3)
router.get('/devices', DeviceController.getMyDevices);
router.post('/devices', DeviceController.addDevice);
router.delete('/devices/:deviceId', DeviceController.deactivate);
router.post('/devices/:deviceId/heartbeat', loadOwnedDevice(), DeviceController.heartbeat);
router.post('/devices/:deviceId/status', loadOwnedDevice(), DeviceController.reportStatus);
router.get('/devices/:deviceId/status', DeviceController.getStatus);
router.get('/devices/:deviceId/connection-events', DeviceController.listConnectionEvents);
router.post('/devices/:deviceId/measurements', loadOwnedDevice(), MeasurementController.record);
router.post('/devices/:deviceId/events', loadOwnedDevice(), EventController.create);

// Ölçümler ve özet (§4, §5)
router.get('/measurements/latest', MeasurementController.getLatest);
router.get('/measurements', MeasurementController.getHistory);
router.get('/summary', MeasurementController.getSummary);

// Eşikler ve cihaz ayarı (§6)
router.get('/thresholds', ThresholdController.get);
router.put('/thresholds', ThresholdController.put);
router.get('/fall-thresholds', ThresholdController.listFall);
router.get('/fall-thresholds/:activityCode', ThresholdController.getFall);
router.put('/fall-thresholds/:activityCode', ThresholdController.putFall);
router.get('/device-config/:activityCode', ThresholdController.deviceConfig);

// Olaylar (§7)
router.get('/events', EventController.list);
router.put('/events/:id', EventController.update);

// Acil kişiler (§8)
router.get('/contacts', ContactController.list);
router.post('/contacts', ContactController.add);
router.delete('/contacts/:contactId', ContactController.deactivate);

// Erişim daveti gönderme (§9) — yalnızca veri sahibi
router.post('/access', AccessController.requestAccess);

export default router;
