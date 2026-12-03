import { ThresholdService } from '../services/threshold.service.js';
import { ProfileConfigService } from '../services/profile-config.service.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { targetUserId } from './measurement.controller.js';

const handle = (fn, message) => async (req,res,next) => {
  try { return sendSuccess(res,await fn(req),message); } catch (err) { next(err); }
};
const legacy = async (req,kind,write = false) => {
  const uid = targetUserId(req);
  const pid = await ProfileConfigService.legacyProfile(uid,req.user.id,req.query.profile_id);
  if (pid !== null) return write
    ? ProfileConfigService.legacyWrite(req.user.id,pid,kind,req.body,req.params.activityCode)
    : ProfileConfigService.legacyRead(req.user.id,pid,kind,req.params.activityCode);
  // Henüz profili olmayan eski istemciler için hesap başlangıç ayarları korunur.
  if (kind === 'thresholds') return write ? ThresholdService.putThresholds(uid,req.body) : ThresholdService.getThresholds(uid,{ensure:req.params.id === undefined});
  if (kind === 'fall-list') return ThresholdService.listFallThresholds(uid);
  if (kind === 'fall') return write ? ThresholdService.putFallThreshold(uid,req.params.activityCode,req.body) : ThresholdService.getFallThreshold(uid,req.params.activityCode);
  return ThresholdService.getDeviceConfig(uid,req.params.activityCode);
};

export const ThresholdController = {
  get: handle(r => legacy(r,'thresholds'),'Eşik değerleri getirildi.'),
  put: handle(r => legacy(r,'thresholds',true),'Eşik değerleri güncellendi.'),
  listFall: handle(r => legacy(r,'fall-list'),'Düşme eşikleri getirildi.'),
  getFall: handle(r => legacy(r,'fall'),'Düşme eşiği getirildi.'),
  putFall: handle(r => legacy(r,'fall',true),'Düşme eşiği güncellendi.'),
  deviceConfig: handle(r => legacy(r,'device-config'),'Cihaz ayarları getirildi.'),
  profileGet: handle(r => ProfileConfigService.get(r.user.id,r.params.profileId),'Profil eşikleri getirildi.'),
  profilePut: handle(r => ProfileConfigService.put(r.user.id,r.params.profileId,r.body || {}),'Profil eşikleri güncellendi.'),
  profileDeviceConfig: handle(r => ProfileConfigService.deviceConfig(r.user.id,r.params.profileId),'Profil cihaz ayarları getirildi.'),
  profileSync: handle(r => ProfileConfigService.sync(r.user.id,r.params.profileId,r.body || {}),'Ayar senkronizasyonu güncellendi.'),
};
