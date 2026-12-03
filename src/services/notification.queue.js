import { notificationType, readPreferences, preferenceAllows } from './notification.policy.js';

// Kullanıcı/event kilidi çağırandadır; DB unique anahtarı paralel üretimde de tek alıcı/aşama sağlar.
export const enqueueEventNotifications = async (conn,event,stage) => {
  const type=notificationType(event);
  let recipients=[String(event.user_id)];
  if (stage!=='countdown' && Number(event.is_test)!==1 && event.profile_id!==null) {
    const [rows]=await conn.execute(`SELECT DISTINCT a.viewer_id FROM access_permissions a
      JOIN profiles p ON p.id=a.profile_id AND p.user_id=a.owner_id AND p.deleted_at IS NULL
      JOIN users v ON v.id=a.viewer_id AND v.is_active=TRUE
      WHERE a.owner_id=? AND a.profile_id=? AND a.status='accepted' AND a.revoked_at IS NULL`,[event.user_id,event.profile_id]);
    recipients.push(...rows.map(r=>String(r.viewer_id)));
  }
  const title = type==='sos'?'SOS Çağrısı':type==='fall'?'Düşme Bildirimi':event.severity==='warning'?'Sağlık Uyarısı':'Kritik Sağlık Bildirimi';
  const message = stage==='countdown'?'Geri sayım başladı. Olayı uygulamadan kontrol edin.':'Yeni sağlık olayı var. Ayrıntıları uygulamadan kontrol edin.';
  for (const recipient of new Set(recipients)) {
    const prefs=await readPreferences(conn,recipient);
    if (!preferenceAllows(prefs,{type,severity:event.severity})) continue;
    await conn.execute(`INSERT INTO notifications
      (event_id,recipient_user_id,recipient_contact_id,title,message,type,event_type,severity,delivery_stage,channel,status,expires_at,created_at,updated_at)
      VALUES (?,?,NULL,?,?,?,?,?,?,'push','queued',${stage==='countdown'?'?':'DATE_ADD(UTC_TIMESTAMP(3),INTERVAL '+(stage==='warning'?'5 MINUTE':'1 HOUR')+')'},UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE id=id`,[
      event.id,recipient,Number(event.is_test)===1?`TEST: ${title}`:title,message,type,event.event_type,event.severity,stage,
      ...(stage==='countdown'?[event.deadline_at]:[]),
    ]);
  }
};

// Her iptal yolu delivery ve kalıcı attempt günlüğünü aynı transaction'da kapatır.
export const closeCancelledDeliveries=async(conn,{eventId,recipientId,notificationId},code)=>{
  const where=["n.status='cancelled'"];const args=[];
  for(const [field,value] of [['event_id',eventId],['recipient_user_id',recipientId],['id',notificationId]]){
    if(value!==undefined){where.push(`n.${field}=?`);args.push(value);}
  }
  if(!args.length)throw new Error('İptal kapsamı zorunlu');
  const sql=where.join(' AND ');
  await conn.execute(`UPDATE push_deliveries d JOIN notifications n ON n.id=d.notification_id SET d.status='cancelled',d.last_error_code=?
    WHERE ${sql} AND d.status IN ('queued','sending')`,[code,...args]);
  await conn.execute(`UPDATE push_attempts a JOIN push_deliveries d ON d.id=a.delivery_id JOIN notifications n ON n.id=d.notification_id
    SET a.status='cancelled',a.error_code=?,a.completed_at=UTC_TIMESTAMP(3) WHERE ${sql} AND a.status='sending'`,[code,...args]);
};
