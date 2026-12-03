import { closeCancelledDeliveries } from '../services/notification.queue.js';
import crypto from 'node:crypto';
import pool from '../config/db.js';
import { env } from '../config/env.js';
import { withTransaction } from '../utils/db.js';
import { isIdString } from '../utils/apiResponse.js';
import { readPreferences,preferenceAllows,recipientAllowed } from '../services/notification.policy.js';
import { invalidateTokenSnapshot } from '../services/pushToken.service.js';
import { buildPushPayload } from '../services/push.payload.js';

// Sağlayıcı seçilene kadar boş. Hiçbir HTTP istemcisi bu registry'yi değiştiremez.
export const pushTransports=new Map();
const MAX_ATTEMPTS=5;
const TIMEOUT=Math.min(Math.max(env.PUSH_SEND_TIMEOUT_MS || 10000,100),15000);
const safeCode=code=>typeof code==='string' && /^[A-Z0-9_/-]{1,64}$/.test(code)?code:'PROVIDER_ERROR';
const lockUsers=async(conn,ids)=>{
  const sorted=[...new Set(ids.map(String))].sort((a,b)=>BigInt(a)<BigInt(b)?-1:BigInt(a)>BigInt(b)?1:0);
  for(const id of sorted)await conn.execute('SELECT id FROM users WHERE id=? FOR UPDATE',[id]);
};
const loadNotification=async(conn,id)=>{
  const [[owner]]=await conn.execute('SELECT e.user_id owner_id,n.recipient_user_id FROM notifications n JOIN events e ON e.id=n.event_id WHERE n.id=?',[id]);
  if(!owner || owner.recipient_user_id===null)return null;
  await lockUsers(conn,[owner.owner_id,owner.recipient_user_id]);
  // Başka bir snapshot başlatılmış olsa bile mutasyonlar güncel kilitli satırları okur.
  await conn.execute('SELECT id FROM events WHERE id=(SELECT event_id FROM notifications WHERE id=?) FOR UPDATE',[id]);
  const [[n]]=await conn.execute(`SELECT n.*,e.user_id owner_id,e.profile_id,e.is_test,e.status event_status,e.severity event_severity,
    n.expires_at<=UTC_TIMESTAMP(3) expired FROM notifications n JOIN events e ON e.id=n.event_id WHERE n.id=? FOR UPDATE`,[id]);
  return n;
};
const eligible=async(conn,n)=>{
  if(!n || !['queued','sending'].includes(n.status) || n.expires_at===null || Number(n.expired)===1)return false;
  if(n.delivery_stage==='countdown' && n.event_status!=='pending')return false;
  if(n.delivery_stage==='emergency' && n.event_status!=='escalated')return false;
  if(n.delivery_stage==='warning' && (n.event_status!=='pending' || n.event_severity!=='warning'))return false;
  if(!await recipientAllowed(conn,n,{lock:true}))return false;
  return preferenceAllows(await readPreferences(conn,n.recipient_user_id,{lock:true}),n);
};
const cancel=async(conn,id,code)=>{
  await conn.execute("UPDATE notifications SET status='cancelled',last_error_code=?,last_error_at=UTC_TIMESTAMP(3) WHERE id=? AND status IN ('queued','sending')",[code,id]);
  await closeCancelledDeliveries(conn,{notificationId:id},code);
};
const aggregate=async(conn,id)=>{
  const [rows]=await conn.execute('SELECT status,next_attempt_at FROM push_deliveries WHERE notification_id=? FOR UPDATE',[id]);
  const statuses=rows.map(r=>r.status);
  if(!statuses.length)return;
  const status=statuses.includes('sending')?'sending':statuses.includes('queued')?'queued':statuses.includes('sent')?'sent':statuses.includes('failed')?'failed':'cancelled';
  const waiting=rows.filter(r=>r.status==='queued');
  const next=waiting.length && waiting.every(r=>r.next_attempt_at!==null)?waiting.reduce((a,b)=>a<b.next_attempt_at?a:b.next_attempt_at,waiting[0].next_attempt_at):null;
  await conn.execute("UPDATE notifications SET status=?,next_attempt_at=? WHERE id=? AND status<>'cancelled'",[status,status==='queued'?next:null,id]);
};
const claim=async(id,tokenId)=>withTransaction(async conn=>{
  const n=await loadNotification(conn,id);
  if(!await eligible(conn,n)){if(n)await cancel(conn,id,'NOT_ELIGIBLE');return null;}
  const [[token]]=await conn.execute('SELECT * FROM push_tokens WHERE id=? FOR UPDATE',[tokenId]);
  if(!token || Number(token.is_active)!==1 || !token.token || String(token.user_id)!==String(n.recipient_user_id))return null;
  let [[d]]=await conn.execute('SELECT *,next_attempt_at<=UTC_TIMESTAMP(3) retry_ready FROM push_deliveries WHERE notification_id=? AND push_token_id=? FOR UPDATE',[id,tokenId]);
  if(d && (d.status==='sent' || d.status==='sending' || d.status==='cancelled'))return null;
  const changed=d && Number(d.token_version)!==Number(token.token_version);
  if(d){
    const [[unknown]]=await conn.execute("SELECT id FROM push_attempts WHERE delivery_id=? AND status='unknown' LIMIT 1 FOR SHARE",[d.id]);
    if(unknown || (d.status==='failed' && (!changed || (!Number(d.invalid_token) && d.last_error_code!=='TOKEN_CHANGED'))))return null;
  }
  if(d && !changed && (d.status==='failed' || (d.next_attempt_at!==null && Number(d.retry_ready)!==1) || Number(d.attempt_count)>=MAX_ATTEMPTS))return null;
  if(!d){
    const [r]=await conn.execute(`INSERT INTO push_deliveries (notification_id,push_token_id,recipient_user_id,token_version,token_hash,platform)
      VALUES (?,?,?,?,?,?)`,[id,tokenId,n.recipient_user_id,token.token_version,token.token_hash,token.platform]);
    [[d]]=await conn.execute('SELECT * FROM push_deliveries WHERE id=?',[r.insertId]);
  }
  const count=changed?1:Number(d.attempt_count)+1;const key=crypto.randomBytes(16).toString('hex');
  await conn.execute(`UPDATE push_deliveries SET status='sending',invalid_token=FALSE,token_version=?,token_hash=?,platform=?,attempt_count=?,claim_id=?,claimed_at=UTC_TIMESTAMP(3),last_attempt_at=UTC_TIMESTAMP(3),next_attempt_at=NULL WHERE id=?`,[token.token_version,token.token_hash,token.platform,count,key,d.id]);
  await conn.execute("INSERT INTO push_attempts (delivery_id,claim_id,token_version,attempt_no,status) VALUES (?,?,?,?,'sending')",[d.id,key,token.token_version,count]);
  await conn.execute("UPDATE notifications SET status='sending',attempt_count=attempt_count+1 WHERE id=?",[id]);
  return {id:d.id,notificationId:id,key,tokenId,provider:token.provider};
});
const normalize=result=>{
  if(result?.ok===true){
    if(typeof result.messageId==='string' && /^[\x20-\x7E]{1,255}$/.test(result.messageId))return {ok:true,messageId:result.messageId};
    return {ok:false,code:'INVALID_PROVIDER_RESPONSE',ambiguous:true};
  }
  return {ok:false,code:safeCode(result?.code),retryable:result?.retryable===true,invalidToken:result?.invalidToken===true && result?.ambiguous!==true,ambiguous:result?.ambiguous===true};
};
const sendBounded=async(transport,args,timeoutMs)=>{
  const controller=new AbortController();let timer;
  try{
    return await Promise.race([
      Promise.resolve().then(()=>transport.send({...args,signal:controller.signal})).then(normalize).catch(()=>({ok:false,code:'TRANSPORT_ERROR',ambiguous:true})),
      new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve({ok:false,code:'SEND_TIMEOUT',ambiguous:true});},timeoutMs);}),
    ]);
  }finally{clearTimeout(timer);}
};
const dispatch=async(c,transport,timeoutMs)=>withTransaction(async conn=>{
  const n=await loadNotification(conn,c.notificationId);
  const [[d]]=await conn.execute('SELECT * FROM push_deliveries WHERE id=? FOR UPDATE',[c.id]);
  if(!d || d.status!=='sending' || d.claim_id!==c.key)return 'skipped';
  if(!await eligible(conn,n)){
    await cancel(conn,c.notificationId,'NOT_ELIGIBLE');return 'cancelled';
  }
  const [[token]]=await conn.execute('SELECT * FROM push_tokens WHERE id=? FOR UPDATE',[c.tokenId]);
  if(!token || Number(token.is_active)!==1 || String(token.user_id)!==String(n.recipient_user_id) || token.token_hash!==d.token_hash || Number(token.token_version)!==Number(d.token_version)){
    const retry=token && Number(token.is_active)===1 && token.token && String(token.user_id)===String(n.recipient_user_id);
    const reason=retry?'TOKEN_CHANGED':'TOKEN_INACTIVE';
    await conn.execute('UPDATE push_deliveries SET status=?,last_error_code=?,next_attempt_at=NULL WHERE id=?',[retry?'queued':'cancelled',reason,d.id]);
    await conn.execute("UPDATE push_attempts SET status='cancelled',error_code=?,completed_at=UTC_TIMESTAMP(3) WHERE claim_id=?",[reason,c.key]);
    await aggregate(conn,c.notificationId);return 'skipped';
  }
  const prefs=await readPreferences(conn,n.recipient_user_id,{lock:true});
  // İzin satırı/ilgili kullanıcılar gönderim boyunca kilitli: iptal yanıtından sonra yeni send başlayamaz.
  const result=await sendBounded(transport,{provider:token.provider,platform:token.platform,token:token.token,payload:buildPushPayload(n,prefs),idempotencyKey:`push-delivery:${d.id}:v${token.token_version}`,deliveryId:String(d.id)},timeoutMs);
  if(result.ok){
    await conn.execute("UPDATE push_deliveries SET status='sent',invalid_token=FALSE,provider_message_id=?,sent_at=UTC_TIMESTAMP(3),last_error_code=NULL WHERE id=?",[result.messageId,d.id]);
    await conn.execute("UPDATE push_attempts SET status='sent',provider_message_id=?,completed_at=UTC_TIMESTAMP(3) WHERE claim_id=?",[result.messageId,c.key]);
    await conn.execute('UPDATE push_tokens SET last_used_at=UTC_TIMESTAMP(3) WHERE id=? AND token_version=?',[token.id,token.token_version]);
    await conn.execute('UPDATE notifications SET sent_at=COALESCE(sent_at,UTC_TIMESTAMP(3)),provider_message_id=COALESCE(provider_message_id,?) WHERE id=?',[result.messageId,n.id]);
  }else{
    const code=safeCode(result.code);const retry=result.retryable && !result.invalidToken && !result.ambiguous && Number(d.attempt_count)<MAX_ATTEMPTS;
    const delay=Math.min(3600,5*2**(Number(d.attempt_count)-1))+Math.floor(Math.random()*5);
    await conn.execute(`UPDATE push_deliveries SET status=?,last_error_code=?,invalid_token=?,next_attempt_at=${retry?'DATE_ADD(UTC_TIMESTAMP(3),INTERVAL ? SECOND)':'NULL'} WHERE id=?`,[retry?'queued':'failed',code,result.invalidToken?1:0,...(retry?[delay]:[]),d.id]);
    await conn.execute('UPDATE push_attempts SET status=?,error_code=?,completed_at=UTC_TIMESTAMP(3) WHERE claim_id=?',[result.ambiguous?'unknown':retry?'retry':'failed',code,c.key]);
    await conn.execute('UPDATE notifications SET last_error_code=?,last_error_at=UTC_TIMESTAMP(3) WHERE id=?',[code,n.id]);
    if(result.invalidToken)await invalidateTokenSnapshot(conn,token,code);
  }
  await aggregate(conn,n.id);return result.ok?'sent':'failed';
});

export const processQueuedPushNotifications=async({transports=pushTransports,limit=20,notificationIds,timeoutMs=TIMEOUT}={})=>{
  if(!transports.size)return {configured:false,sent:0,failed:0};
  if(notificationIds && (!Array.isArray(notificationIds) || !notificationIds.length || notificationIds.length>100 || !notificationIds.every(isIdString)))throw new Error('Geçersiz bildirim seçimi');
  const cap=Math.max(1,Math.min(Number.isSafeInteger(limit)?limit:20,100));
  const [candidates]=await pool.query(`SELECT id,recipient_user_id FROM notifications WHERE channel='push' AND dedup_slot=1
    AND status IN ('queued','sending') AND (next_attempt_at IS NULL OR next_attempt_at<=UTC_TIMESTAMP(3))
    ${notificationIds?`AND id IN (${notificationIds.map(()=>'?').join(',')})`:''} ORDER BY id LIMIT ?`,[...(notificationIds || []),cap]);
  let sent=0,failed=0,attempted=0;
  for(const n of candidates){
    // Çökme/commit belirsizliğinde otomatik tekrar yok: aynı bildirimi ikinci kez gönderme riski saklanır.
    const prepared=await withTransaction(async conn=>{
      const current=await loadNotification(conn,n.id);
      if(!await eligible(conn,current)){if(current)await cancel(conn,n.id,'NOT_ELIGIBLE');return {tokens:[],active:0};}
      await conn.execute("UPDATE push_attempts a JOIN push_deliveries d ON d.id=a.delivery_id SET a.status='unknown',a.error_code='AMBIGUOUS_DELIVERY',a.completed_at=UTC_TIMESTAMP(3) WHERE d.notification_id=? AND d.status='sending' AND d.claimed_at<UTC_TIMESTAMP(3)-INTERVAL 1 MINUTE AND a.claim_id=d.claim_id AND a.status='sending'",[n.id]);
      const [stale]=await conn.execute("UPDATE push_deliveries SET status='failed',last_error_code='AMBIGUOUS_DELIVERY' WHERE notification_id=? AND status='sending' AND claimed_at<UTC_TIMESTAMP(3)-INTERVAL 1 MINUTE",[n.id]);
      if(stale.affectedRows)await conn.execute("UPDATE notifications SET last_error_code='AMBIGUOUS_DELIVERY',last_error_at=UTC_TIMESTAMP(3) WHERE id=?",[n.id]);
      const providers=[...transports.keys()];
      await conn.execute(`INSERT INTO push_deliveries (notification_id,push_token_id,recipient_user_id,token_version,token_hash,platform)
        SELECT ?,t.id,t.user_id,t.token_version,t.token_hash,t.platform FROM push_tokens t
        WHERE t.user_id=? AND t.is_active=TRUE AND t.token IS NOT NULL AND t.provider IN (${providers.map(()=>'?').join(',')})
        ON DUPLICATE KEY UPDATE id=push_deliveries.id`,[n.id,current.recipient_user_id,...providers]);
      await conn.execute(`UPDATE push_deliveries d JOIN push_tokens t ON t.id=d.push_token_id SET d.status='queued',d.next_attempt_at=NULL
        WHERE d.notification_id=? AND d.status='failed' AND d.token_version<>t.token_version AND t.user_id=? AND t.is_active=TRUE
        AND (d.invalid_token=1 OR d.last_error_code='TOKEN_CHANGED') AND NOT EXISTS (SELECT 1 FROM push_attempts a WHERE a.delivery_id=d.id AND a.status='unknown')`,[n.id,current.recipient_user_id]);
      // Pasif/hesap değiştirmiş kurulumlar kuyruk başında sonsuza dek beklemez.
      await conn.execute(`UPDATE push_deliveries d JOIN push_tokens t ON t.id=d.push_token_id SET d.status='cancelled',d.last_error_code='TOKEN_INACTIVE'
        WHERE d.notification_id=? AND d.status IN ('queued','sending') AND (t.is_active=0 OR t.user_id<>d.recipient_user_id OR t.token IS NULL)`,[n.id]);
      await conn.execute(`UPDATE push_attempts a JOIN push_deliveries d ON d.id=a.delivery_id SET a.status='cancelled',a.error_code='TOKEN_INACTIVE',a.completed_at=UTC_TIMESTAMP(3)
        WHERE d.notification_id=? AND d.status='cancelled' AND a.status='sending'`,[n.id]);
      // Kalıcı sending'in ağdan önce mi sonra mı kaldığı bilinmez; kuşak değişimi tekrar izni değildir.
      await conn.execute(`UPDATE push_attempts a JOIN push_deliveries d ON d.id=a.delivery_id JOIN push_tokens t ON t.id=d.push_token_id
        SET a.status='unknown',a.error_code='AMBIGUOUS_DELIVERY',a.completed_at=UTC_TIMESTAMP(3)
        WHERE d.notification_id=? AND d.status='sending' AND d.token_version<>t.token_version AND a.claim_id=d.claim_id AND a.status='sending'`,[n.id]);
      const [changedSending]=await conn.execute(`UPDATE push_deliveries d JOIN push_tokens t ON t.id=d.push_token_id SET d.status='failed',d.last_error_code='AMBIGUOUS_DELIVERY',d.invalid_token=FALSE
        WHERE d.notification_id=? AND d.status='sending' AND d.token_version<>t.token_version`,[n.id]);
      if(changedSending.affectedRows)await conn.execute("UPDATE notifications SET last_error_code='AMBIGUOUS_DELIVERY',last_error_at=UTC_TIMESTAMP(3) WHERE id=?",[n.id]);
      await aggregate(conn,n.id);
      const [tokens]=await conn.execute(`SELECT t.id,t.provider FROM push_tokens t JOIN push_deliveries d ON d.push_token_id=t.id
        WHERE d.notification_id=? AND d.status='queued' AND (d.next_attempt_at IS NULL OR d.next_attempt_at<=UTC_TIMESTAMP(3))
          AND t.user_id=? AND t.is_active=TRUE AND t.token IS NOT NULL AND t.provider IN (${providers.map(()=>'?').join(',')}) ORDER BY d.id LIMIT 20`,[n.id,current.recipient_user_id,...providers]);
      const [[{active}]]=await conn.execute('SELECT COUNT(*) active FROM push_tokens WHERE user_id=? AND is_active=TRUE',[current.recipient_user_id]);
      return {tokens,active:Number(active)};
    });
    const tokens=prepared.tokens;
    if(!tokens.length){
      await pool.execute("UPDATE notifications SET last_error_code=?,last_error_at=UTC_TIMESTAMP(3),next_attempt_at=UTC_TIMESTAMP(3)+INTERVAL 5 MINUTE WHERE id=? AND status='queued' AND next_attempt_at IS NULL",[prepared.active?'NO_CONFIGURED_TRANSPORT':'NO_ACTIVE_TOKEN',n.id]);continue;
    }
    for(const t of tokens){
      if(attempted>=20)return {configured:true,sent,failed};
      const transport=transports.get(t.provider);if(!transport)continue;
      const c=await claim(n.id,t.id);if(!c)continue;
      attempted++;
      const result=await dispatch(c,transport,Math.min(Math.max(timeoutMs,100),15000));
      if(result==='sent')sent++;else if(result==='failed')failed++;
    }
  }
  return {configured:true,sent,failed};
};
let timer=null,busy=false;
export const startPushWorker=()=>{
  if(!env.ENABLE_PUSH_WORKER || timer)return;
  if(!pushTransports.size){console.warn('Push sağlayıcısı seçilmedi; gönderim işçisi başlatılmadı.');return;}
  timer=setInterval(async()=>{if(busy)return;busy=true;try{await processQueuedPushNotifications();}catch{console.error('Push işçisi işlemi tamamlanamadı.');}finally{busy=false;}},env.PUSH_WORKER_INTERVAL_MS);timer.unref();
};
export const stopPushWorker=()=>{if(timer)clearInterval(timer);timer=null;};
