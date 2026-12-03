import { toIsoUtc, toStringId } from '../utils/apiResponse.js';
import { profileVisibility } from './read-scope.js';
export const DEFAULT_NOTIFICATION_PREFERENCES = Object.freeze({push_enabled:true,sos_enabled:true,fall_enabled:true,critical_enabled:true,warning_enabled:false,sound_enabled:true,vibration_enabled:true});
export const PREFERENCE_FIELDS = Object.keys(DEFAULT_NOTIFICATION_PREFERENCES);
export const notificationType = event => event.event_type === 'manual_sos' ? 'sos' : event.event_type === 'fall' ? 'fall' : event.severity === 'warning' ? 'warning' : 'critical';
export const readPreferences = async (conn,userId,{lock=false}={}) => {
  const [[row]] = await conn.execute(`SELECT * FROM notification_preferences WHERE user_id = ?${lock?' FOR SHARE':''}`,[userId]);
  return {user_id:String(userId),...Object.fromEntries(PREFERENCE_FIELDS.map(f=>[f,row ? Number(row[f])===1 : DEFAULT_NOTIFICATION_PREFERENCES[f]])),updated_at:row?toIsoUtc(row.updated_at):null};
};
export const preferenceAllows = (prefs,n) => prefs.push_enabled && prefs[`${n.type}_enabled`] && (n.severity !== 'warning' || prefs.warning_enabled);
export const notificationNavigation = row => ({screen:'event_detail',event_id:toStringId(row.event_id),profile_id:toStringId(row.profile_id),route:`/events/${row.event_id}`});
export const notificationVisibility = userId => {
  const p=profileVisibility('e.profile_id','e.user_id',userId);
  return {sql:`n.recipient_user_id = ? AND n.dedup_slot = 1 AND EXISTS (SELECT 1 FROM users ou WHERE ou.id=e.user_id AND ou.is_active=TRUE) AND (e.user_id = ? OR (${p.sql} AND e.is_test=0))`,params:[userId,userId,...p.params]};
};
// Worker içinde kullanıcı kilitlerinden sonra çağrılır. İzin satırı send boyunca SHARE tutulabilir.
export const recipientAllowed = async (conn,n,{lock=false}={}) => {
  const [users] = await conn.execute(`SELECT id,is_active FROM users WHERE id IN (?,?)${lock?' FOR SHARE':''}`,[n.owner_id,n.recipient_user_id]);
  if (users.filter(u=>Number(u.is_active)===1).length!==(String(n.owner_id)===String(n.recipient_user_id)?1:2)) return false;
  if (String(n.owner_id)===String(n.recipient_user_id)) return true;
  if (Number(n.is_test)===1 || n.profile_id===null) return false;
  const [[row]] = await conn.execute(`SELECT a.id FROM access_permissions a JOIN profiles p ON p.id=a.profile_id AND p.user_id=a.owner_id
    WHERE a.owner_id=? AND a.viewer_id=? AND a.profile_id=? AND a.status='accepted' AND a.revoked_at IS NULL AND p.deleted_at IS NULL${lock?' FOR SHARE':''}`,[n.owner_id,n.recipient_user_id,n.profile_id]);
  return Boolean(row);
};
