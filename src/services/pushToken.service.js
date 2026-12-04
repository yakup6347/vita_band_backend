import crypto from 'node:crypto';
import pool from '../config/db.js';
import { withTransaction } from '../utils/db.js';
import { AppError } from '../middlewares/error.middleware.js';
import { ERROR_CODES,HTTP_STATUS,MAX_UINT32 } from '../constants/index.js';
import { isIdString,toBool,toIsoUtc,toStringId } from '../utils/apiResponse.js';
import { lockUserRow } from './assignment.helpers.js';
import { fieldError } from '../utils/validation.js';
const ascii=/^[\x21-\x7E]+$/;
export const formatPushToken=row=>({id:toStringId(row.id),user_id:toStringId(row.user_id),provider:row.provider,platform:row.platform,installation_id:row.installation_id,
  token_version:Number(row.token_version),is_active:toBool(row.is_active),created_at:toIsoUtc(row.created_at),updated_at:toIsoUtc(row.updated_at),last_registered_at:toIsoUtc(row.last_registered_at),last_used_at:toIsoUtc(row.last_used_at),revoked_at:toIsoUtc(row.revoked_at),invalidated_at:toIsoUtc(row.invalidated_at),last_error_code:row.last_error_code??null});
export class PushTokenService {
  static async registerToken(userId,body={}) {
    const provider=typeof body.provider==='string'?body.provider.trim().toLowerCase():'';
    const platform=typeof body.platform==='string'?body.platform.trim().toLowerCase():'';
    const installation=typeof body.installation_id==='string'?body.installation_id.trim():'';
    const token=typeof body.token==='string'?body.token.trim():'';
    if(!provider || provider.length>32 || !ascii.test(provider))throw fieldError('provider','provider 1-32 boşluksuz ASCII karakter olmalıdır.');
    if(!['android','ios'].includes(platform))throw fieldError('platform','platform android veya ios olmalıdır.');
    if(!installation || installation.length>64 || !ascii.test(installation))throw fieldError('installation_id','installation_id 1-64 boşluksuz ASCII karakter olmalıdır.');
    if(!token || Buffer.byteLength(token)>4096 || !ascii.test(token))throw fieldError('token','token 1-4096 bayt boşluksuz ASCII metin olmalıdır.');
    const hash=crypto.createHash('sha256').update(token).digest('hex');
    return withTransaction(async conn=>{
      const user=await lockUserRow(conn,userId);
      if(!user || Number(user.is_active)!==1)throw new AppError('Hesap aktif değil.',HTTP_STATUS.UNAUTHORIZED,ERROR_CODES.UNAUTHORIZED);
      const [[existing]]=await conn.execute('SELECT * FROM push_tokens WHERE provider=? AND installation_id=? FOR UPDATE',[provider,installation]);
      const [[sameToken]]=await conn.execute('SELECT * FROM push_tokens WHERE provider=? AND token_hash=? FOR UPDATE',[provider,hash]);
      if(existing && String(existing.user_id)!==String(userId) && Number(existing.is_active)===1 && existing.token_hash!==hash)throw new AppError('Etkin kurulum başka hesaba ait; mevcut token doğrulanmadan devredilemez.',HTTP_STATUS.CONFLICT,ERROR_CODES.CONFLICT);
      // Deneme FK'leri korunur: eski kurulum satırı silinmez, hassas token temizlenir.
      if(sameToken && String(sameToken.id)!==String(existing?.id)) {
        if(Number(sameToken.token_version)>=MAX_UINT32)throw new AppError('Token sürümü üst sınırda.',HTTP_STATUS.CONFLICT,ERROR_CODES.CONFLICT);
        await conn.execute('UPDATE push_tokens SET is_active=FALSE,token=NULL,token_hash=NULL,token_version=token_version+1,revoked_at=UTC_TIMESTAMP(3) WHERE id=?',[sameToken.id]);
      }
      let id;
      if(existing) {
        const changed=String(existing.user_id)!==String(userId) || existing.token_hash!==hash || existing.platform!==platform || Number(existing.is_active)!==1;
        if(changed && Number(existing.token_version)>=MAX_UINT32)throw new AppError('Token sürümü üst sınırda.',HTTP_STATUS.CONFLICT,ERROR_CODES.CONFLICT);
        id=existing.id;
        await conn.execute(`UPDATE push_tokens SET user_id=?,platform=?,token=?,token_hash=?,token_version=token_version+?,is_active=TRUE,
          revoked_at=NULL,invalidated_at=NULL,last_error_code=NULL,last_registered_at=UTC_TIMESTAMP(3) WHERE id=?`,[userId,platform,token,hash,changed?1:0,id]);
      } else {
        const [r]=await conn.execute('INSERT INTO push_tokens (user_id,provider,platform,installation_id,token,token_hash,is_active,last_registered_at) VALUES (?,?,?,?,?,?,TRUE,UTC_TIMESTAMP(3))',[userId,provider,platform,installation,token,hash]);id=r.insertId;
      }
      const [[saved]]=await conn.execute('SELECT * FROM push_tokens WHERE id=?',[id]);
      await conn.execute(`UPDATE notifications n JOIN push_deliveries d ON d.notification_id=n.id SET n.status='queued',n.next_attempt_at=NULL
        WHERE d.push_token_id=? AND d.token_version<>? AND n.recipient_user_id=? AND n.status IN ('failed','sent') AND n.expires_at>UTC_TIMESTAMP(3)
        AND (d.invalid_token=1 OR d.last_error_code='TOKEN_CHANGED') AND NOT EXISTS (SELECT 1 FROM push_attempts a WHERE a.delivery_id=d.id AND a.status='unknown')`,[id,saved.token_version,userId]);
      await conn.execute("UPDATE notifications SET next_attempt_at=NULL WHERE recipient_user_id=? AND status='queued' AND last_error_code IN ('NO_ACTIVE_TOKEN','NO_CONFIGURED_TRANSPORT')",[userId]);
      return formatPushToken(saved);
    });
  }
  static async deactivateToken(userId,id) {
    if(!isIdString(id))throw new AppError('Geçersiz token kimliği.',HTTP_STATUS.BAD_REQUEST,ERROR_CODES.BAD_REQUEST);
    return withTransaction(async conn=>{
      await lockUserRow(conn,userId);
      const [[row]]=await conn.execute('SELECT * FROM push_tokens WHERE id=? FOR UPDATE',[id]);
      if(!row)throw new AppError('Token bulunamadı.',HTTP_STATUS.NOT_FOUND,ERROR_CODES.NOT_FOUND);
      if(String(row.user_id)!==String(userId))throw new AppError('Bu token size ait değil.',HTTP_STATUS.FORBIDDEN,ERROR_CODES.FORBIDDEN);
      if(Number(row.is_active)===1 && Number(row.token_version)>=MAX_UINT32)throw new AppError('Token sürümü üst sınırda.',HTTP_STATUS.CONFLICT,ERROR_CODES.CONFLICT);
      await conn.execute('UPDATE push_tokens SET is_active=FALSE,token=NULL,token_hash=NULL,token_version=token_version+?,revoked_at=COALESCE(revoked_at,UTC_TIMESTAMP(3)) WHERE id=?',[Number(row.is_active)===1?1:0,id]);
      const [[updated]]=await conn.execute('SELECT * FROM push_tokens WHERE id=?',[id]);
      return formatPushToken(updated);
    });
  }
}
// Geç kalan eski token hatası, yeni kuşağı veya hesabı pasifleyemez.
export const invalidateTokenSnapshot = (conn,snapshot,code) => conn.execute(`UPDATE push_tokens SET is_active=FALSE,token=NULL,token_hash=NULL,
  invalidated_at=UTC_TIMESTAMP(3),revoked_at=UTC_TIMESTAMP(3),last_error_code=?
  WHERE id=? AND user_id=? AND token_version=? AND token_hash=?`,[code,snapshot.id,snapshot.user_id,snapshot.token_version,snapshot.token_hash]);
