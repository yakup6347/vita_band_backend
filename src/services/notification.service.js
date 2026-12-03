import pool from '../config/db.js';
import { AppError } from '../middlewares/error.middleware.js';
import { ERROR_CODES,HTTP_STATUS } from '../constants/index.js';
import { isIdString,parsePagination,toIsoUtc,toStringId } from '../utils/apiResponse.js';
import { notificationNavigation,notificationVisibility } from './notification.policy.js';
export const formatNotification = row => ({
  id:toStringId(row.id),event_id:toStringId(row.event_id),profile_id:toStringId(row.profile_id),
  recipient_user_id:toStringId(row.recipient_user_id),recipient_contact_id:toStringId(row.recipient_contact_id),
  title:row.title,message:row.message,type:row.type,event_type:row.event_type,severity:row.severity,delivery_stage:row.delivery_stage,
  navigation:notificationNavigation(row),channel:row.channel,status:row.status,
  sent_at:toIsoUtc(row.sent_at),read_at:toIsoUtc(row.read_at),provider_message_id:row.provider_message_id ?? null,
  created_at:toIsoUtc(row.created_at),updated_at:toIsoUtc(row.updated_at),expires_at:toIsoUtc(row.expires_at),
  delivery:{attempt_count:Number(row.attempt_count),sent_count:Number(row.sent_count || 0),failed_count:Number(row.failed_count || 0),pending_count:Number(row.pending_count || 0),last_error_code:row.last_error_code ?? null,last_error_at:toIsoUtc(row.last_error_at)},
});
export class NotificationService {
  static async listMyNotifications(userId,query={}) {
    const {page,limit,offset}=parsePagination(query);
    if(!Number.isSafeInteger(offset))throw new AppError('Sayfalama aralığı geçersiz.',HTTP_STATUS.BAD_REQUEST,ERROR_CODES.BAD_REQUEST);
    const visible=notificationVisibility(userId);
    const [[{total}]]=await pool.execute(`SELECT COUNT(*) total FROM notifications n JOIN events e ON e.id=n.event_id WHERE ${visible.sql}`,visible.params);
    const [rows]=await pool.query(`SELECT n.*,e.profile_id,
      (SELECT COUNT(*) FROM push_deliveries d WHERE d.notification_id=n.id AND d.status='sent') sent_count,
      (SELECT COUNT(*) FROM push_deliveries d WHERE d.notification_id=n.id AND d.status='failed') failed_count,
      (SELECT COUNT(*) FROM push_deliveries d WHERE d.notification_id=n.id AND d.status IN ('queued','sending')) pending_count
      FROM notifications n JOIN events e ON e.id=n.event_id WHERE ${visible.sql} ORDER BY n.id DESC LIMIT ? OFFSET ?`,[...visible.params,limit,offset]);
    return {notifications:rows.map(formatNotification),pagination:{page,limit,total:Number(total),total_pages:Number(total)?Math.ceil(Number(total)/limit):0}};
  }
  static async markAsRead(userId,id) {
    if(!isIdString(id))throw new AppError('Geçersiz bildirim kimliği.',HTTP_STATUS.BAD_REQUEST,ERROR_CODES.BAD_REQUEST);
    const [[initial]]=await pool.execute('SELECT recipient_user_id FROM notifications WHERE id=?',[id]);
    if(!initial)throw new AppError('Bildirim bulunamadı.',HTTP_STATUS.NOT_FOUND,ERROR_CODES.NOT_FOUND);
    if(String(initial.recipient_user_id)!==String(userId))throw new AppError('Bu bildirim size ait değil.',HTTP_STATUS.FORBIDDEN,ERROR_CODES.FORBIDDEN);
    const visible=notificationVisibility(userId);
    const [r]=await pool.execute(`UPDATE notifications n JOIN events e ON e.id=n.event_id SET n.read_at=COALESCE(n.read_at,UTC_TIMESTAMP(3)) WHERE n.id=? AND ${visible.sql}`,[id,...visible.params]);
    if(!r.affectedRows)throw new AppError('Bildirim bulunamadı.',HTTP_STATUS.NOT_FOUND,ERROR_CODES.NOT_FOUND);
    const [[row]]=await pool.execute('SELECT id,read_at FROM notifications WHERE id=?',[id]);
    return {id:toStringId(row.id),read_at:toIsoUtc(row.read_at)};
  }
}
