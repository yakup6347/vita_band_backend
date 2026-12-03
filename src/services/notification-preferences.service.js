import { closeCancelledDeliveries } from './notification.queue.js';
import pool from '../config/db.js';
import { withTransaction } from '../utils/db.js';
import { FieldErrors,readBoolean } from '../utils/validation.js';
import { lockUserRow } from './assignment.helpers.js';
import { AppError } from '../middlewares/error.middleware.js';
import { ERROR_CODES,HTTP_STATUS } from '../constants/index.js';
import { PREFERENCE_FIELDS,readPreferences } from './notification.policy.js';
export class NotificationPreferencesService {
  static get(userId) { return readPreferences(pool,userId); }
  static async put(userId,body={}) {
    const e=new FieldErrors();const values=PREFERENCE_FIELDS.map(f=>readBoolean(e,body,f));e.throwIfAny('Bildirim tercihleri doğrulanamadı.');
    return withTransaction(async conn=>{
      const user=await lockUserRow(conn,userId);
      if (!user || Number(user.is_active)!==1) throw new AppError('Hesap aktif değil.',HTTP_STATUS.UNAUTHORIZED,ERROR_CODES.UNAUTHORIZED);
      await conn.execute(`INSERT INTO notification_preferences (user_id,${PREFERENCE_FIELDS.join(',')}) VALUES (?,${values.map(()=>'?').join(',')})
        ON DUPLICATE KEY UPDATE ${PREFERENCE_FIELDS.map(f=>`${f}=?`).join(',')}`,[userId,...values.map(Number),...values.map(Number)]);
      // Devre dışı bırakma sıradaki gönderimleri de durdurur; tekrar açmak eskileri diriltmez.
      await conn.execute(`UPDATE notifications n JOIN notification_preferences p ON p.user_id=n.recipient_user_id
        SET n.status='cancelled' WHERE n.recipient_user_id=? AND n.status IN ('queued','sending') AND (
          p.push_enabled=0 OR (n.type='sos' AND p.sos_enabled=0) OR (n.type='fall' AND p.fall_enabled=0)
          OR (n.type='critical' AND p.critical_enabled=0) OR (n.severity='warning' AND p.warning_enabled=0))`,[userId]);
      await closeCancelledDeliveries(conn,{recipientId:userId},'PREFERENCE_DISABLED');
      return readPreferences(conn,userId);
    });
  }
}
