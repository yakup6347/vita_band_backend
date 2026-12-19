import { notificationNavigation } from './notification.policy.js';
// Sağlayıcıdan bağımsız sözleşme. Adaptör kendi Android/APNs tel biçimine çevirir.
// Android kanal grubu (endpoint.md §11): manual_sos → sos, diğer kritik → alerts, uyarı → warnings.
export const androidChannelGroup = n => n.event_type === 'manual_sos' ? 'sos' : n.severity === 'critical' ? 'alerts' : 'warnings';
export const androidChannelId = (n,prefs) => `ulgen_${androidChannelGroup(n)}_${prefs.sound_enabled?'sound':'silent'}_${prefs.vibration_enabled?'vibrate':'still'}`;
export const buildPushPayload = (n,prefs) => {
  const urgent=n.severity==='critical';const navigation=notificationNavigation(n);
  return {
    title:n.title,body:n.message,
    data:{notification_id:String(n.id),event_id:String(n.event_id),profile_id:n.profile_id===null?'':String(n.profile_id),event_type:n.event_type,type:n.type,severity:n.severity,delivery_stage:n.delivery_stage,screen:navigation.screen,route:navigation.route},
    android:{priority:urgent?'high':'normal',channel_id:androidChannelId(n,prefs),tag:`event_${n.event_id}`,visibility:'private',sound_enabled:prefs.sound_enabled,vibration_enabled:prefs.vibration_enabled},
    ios:{push_type:'alert',priority:urgent?10:5,category:'ULGEN_EVENT',thread_id:`event_${n.event_id}`,collapse_id:`event_${n.event_id}`,sound:prefs.sound_enabled?'default':null,vibration_enabled:prefs.vibration_enabled},
  };
};
