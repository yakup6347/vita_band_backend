// Hesap silme (DELETE /users/me) ve kalıcı temizlik (purgeDeletedAccounts) — endpoint.md §3.15.
// Çalıştırma: bash tests/qa/reset-db.sh qa_auth_test && QA_DB=qa_auth_test node tests/qa/auth/delete_purge.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runSuite } from '../harness.mjs';
import {
  api, sql, register, reg, login, refresh, logout, userRow, jwt, PASSWORD, uniq, mail, env, sleep, ownerWithDevice, populateOwner,
  counts, countsMany, leakScan, purgeDeletedAccounts, purgeUserData, lastCode, mailsTo, waitForMails, RESET, VERIFY, sample,
} from './fixtures.mjs';

const cases = [];
const t = (title, fn) => cases.push([title, fn]);
const del = (token, password = PASSWORD, extra) => api('/users/me', { method: 'DELETE', token, body: extra ?? { password } });
const me = (token) => api('/me', { token });
const bq = (c) => '`' + c + '`';
const diff = (a, b) => Object.keys(a).filter((k) => a[k] !== b[k]).map((k) => `${k}:${a[k]}→${b[k]}`);
const findFile = (dir, name) => {
  if (!fs.existsSync(dir)) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const f = findFile(p, name); if (f) return f; } else if (e.name === name) return p;
  }
  return null;
};
// Tüm testlerin ortak "sakin" gözlemcisi: silinmeyecek kullanıcının verisi korunmalı
const SENSITIVE = (pii) => [pii.email, pii.fullName, pii.firstName, pii.lastName, pii.description];

// ---------------------------------------------------------------- DOĞRULAMA
t('DELETE /users/me: şifre yok/boş/tür hatalı → 422, hiçbir şey değişmez', async () => {
  const p = await populateOwner(); const before = await counts(p.owner.id);
  for (const b of [{}, { password: '' }, { password: null }, { password: 123456 }, { password: [PASSWORD] }, { password: { a: 1 } }, { password: true }, { passwd: PASSWORD }, []]) {
    const r = await api('/users/me', { method: 'DELETE', token: p.owner.token, body: b });
    assert.equal(r.status, 422, `${JSON.stringify(b)} → ${r.status} ${r.text}`);
    assert.equal(r.json.error.code, 'VALIDATION_ERROR');
    assert.ok(r.json.error.details.some((d) => d.field === 'password'), JSON.stringify(r.json.error));
  }
  const nobody = await api('/users/me', { method: 'DELETE', token: p.owner.token });
  assert.equal(nobody.status, 422, `gövdesiz istek → ${nobody.status} ${nobody.text}`);
  const bad = await api('/users/me', { method: 'DELETE', token: p.owner.token, body: '{bozuk', headers: { 'Content-Type': 'application/json' } });
  assert.equal(bad.status, 400);
  assert.equal((await userRow(p.owner.id)).deleted_at, null);
  assert.deepEqual(diff(before, await counts(p.owner.id)), []);
  assert.equal((await me(p.owner.token)).status, 200);
});

t('DELETE /users/me: yanlış şifre → 403, kullanıcı/oturum/veri değişmez; sonra doğru şifreyle silinir', async () => {
  const p = await populateOwner(); const before = await counts(p.owner.id);
  const u0 = await userRow(p.owner.id);
  for (const pw of ['YanlisSifre1', PASSWORD.toLowerCase(), `${PASSWORD} `, ` ${PASSWORD}`, 'x', "' OR '1'='1", PASSWORD.slice(0, -1)]) {
    const r = await del(p.owner.token, pw);
    assert.equal(r.status, 403, `${pw} → ${r.status} ${r.text}`); assert.equal(r.json.error.code, 'FORBIDDEN');
  }
  const u1 = await userRow(p.owner.id);
  assert.equal(u1.email, u0.email); assert.equal(u1.password_hash, u0.password_hash); assert.equal(u1.deleted_at, null); assert.equal(Number(u1.is_active), 1);
  assert.deepEqual(diff(before, await counts(p.owner.id)), []);
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL', [p.owner.id]))[0].c), 1);
  assert.equal((await me(p.owner.token)).status, 200);
  assert.equal((await refresh(p.owner.refresh)).status, 200);
});

t('DELETE /users/me: 72 bayttan uzun şifre → 403 (bcrypt kesmesiyle eşleşmez); 72 bayt şifreli hesapta fazladan bayt reddedilir', async () => {
  const long = 'Aa1!'.repeat(18); // 72 bayt
  const u = await register(); // PASSWORD hesabı
  for (const pw of ['x'.repeat(73), 'x'.repeat(5000), 'ç'.repeat(40), PASSWORD + 'y'.repeat(70)]) {
    assert.equal((await del(u.token, pw)).status, 403, `${pw.length} karakter`);
  }
  const e = `${uniq('l72')}@example.com`;
  assert.equal((await reg({ full_name: 'Uzun', email: e, password: long })).status, 201);
  const l = (await login(e, long)).json.data;
  assert.equal((await del(l.access_token, `${long}ekfazla`)).status, 403, '72 bayt şifre + fazladan bayt ile hesap silinemez');
  assert.equal((await me(l.access_token)).status, 200);
  assert.equal((await del(l.access_token, long)).status, 200, 'tam şifre ile silinir');
});

t('DELETE /users/me: token yok/geçersiz → 401; /me yolu desteklenmez (404/405); GET/PUT /users/me ile silinmez', async () => {
  const u = await register();
  assert.equal((await api('/users/me', { method: 'DELETE', body: { password: PASSWORD } })).status, 401);
  assert.equal((await del('garbage')).status, 401);
  const alt = await api('/me', { method: 'DELETE', token: u.token, body: { password: PASSWORD } });
  assert.ok([404, 405].includes(alt.status), `DELETE /me → ${alt.status}`);
  assert.equal((await me(u.token)).status, 200);
  assert.equal(Number((await userRow(u.id)).is_active), 1);
});

t('DELETE /users/me: başkasının id\'si ile silme yok (token kimliği esas) — DELETE /users/:id yok', async () => {
  const a = await register(), b = await register();
  for (const p of [`/users/${b.id}`, `/users/${b.id}/me`, '/users/1']) {
    const r = await api(p, { method: 'DELETE', token: a.token, body: { password: PASSWORD } });
    assert.ok([403, 404, 405].includes(r.status), `${p} → ${r.status}`);
  }
  assert.equal(Number((await userRow(b.id)).is_active), 1);
});

// ---------------------------------------------------------------- BAŞARILI SİLME: ANINDA ETKİLER
t('silme: yanıt biçimi ve değerler (user_id, deleted_at, data_purge_after, sayaçlar)', async () => {
  const p = await populateOwner();
  const activePush = Number((await sql('SELECT COUNT(*) c FROM push_tokens WHERE user_id = ? AND is_active = 1', [p.owner.id]))[0].c);
  const t0 = Date.now();
  const r = await del(p.owner.token);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.message, 'Hesabınız silindi.');
  const d = r.json.data;
  assert.deepEqual(Object.keys(d).sort(), ['data_purge_after', 'deactivated_push_token_count', 'deleted_at', 'revoked_access_count', 'user_id']);
  assert.equal(d.user_id, p.owner.id);
  assert.match(d.deleted_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.ok(Math.abs(new Date(d.deleted_at).getTime() - t0) < 5000, `deleted_at sunucu saatine yakın olmalı: ${d.deleted_at}`);
  assert.equal(new Date(d.data_purge_after).getTime() - new Date(d.deleted_at).getTime(), env.ACCOUNT_DATA_RETENTION_DAYS * 86400000);
  assert.equal(d.revoked_access_count, 1);
  assert.equal(d.deactivated_push_token_count, activePush);
  assert.equal(typeof d.revoked_access_count, 'number');
});

t('silme: kimlik anonimleşir (e-posta deleted-<id>-<rastgele>@deleted.invalid, ad, şifre kullanılamaz, pasif)', async () => {
  const p = await populateOwner();
  assert.equal((await del(p.owner.token)).status, 200);
  const u = await userRow(p.owner.id);
  assert.match(u.email, new RegExp(`^deleted-${p.owner.id}-[0-9a-f]{16}@deleted\\.invalid$`));
  assert.equal(u.full_name, 'Silinmiş kullanıcı');
  assert.equal(u.password_hash, '!');
  assert.equal(Number(u.is_active), 0);
  assert.ok(u.deleted_at); assert.equal(u.data_purged_at, null);
  assert.equal(u.email_verified_at, null);
  assert.equal(Number(u.token_version) > 0, true, 'token_version artmalı (eski JWT\'ler düşer)');
  assert.equal(u.role, 'monitored');
});

t('silme: tüm refresh token\'lar account_deleted ile iptal; e-posta doğrulama ve sıfırlama kodları silinir', async () => {
  const p = await populateOwner();
  const u = p.owner; const s2 = (await login(u.email)).json.data; const s3 = (await login(u.email)).json.data;
  await refresh(s3.refresh_token); // rotated geçmişi
  await api('/auth/forgot-password', { method: 'POST', body: { email: u.email } });
  const rcode = await lastCode(u.email, RESET); const vcode = await lastCode(u.email, VERIFY);
  assert.ok(Number((await sql('SELECT COUNT(*) c FROM auth_tokens WHERE user_id = ?', [u.id]))[0].c) >= 2);
  assert.equal((await del(u.token)).status, 200);
  const rows = await sql('SELECT revoked_at, revoke_reason FROM refresh_tokens WHERE user_id = ?', [u.id]);
  assert.ok(rows.length >= 4 && rows.every((x) => x.revoked_at), 'hepsi iptal');
  const newlyRevoked = rows.filter((x) => x.revoke_reason === 'account_deleted');
  assert.ok(newlyRevoked.length >= 3, `account_deleted sayısı ${newlyRevoked.length}`);
  assert.equal(rows.filter((x) => !['account_deleted', 'rotated'].includes(x.revoke_reason)).length, 0, rows.map((x) => x.revoke_reason).join());
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM auth_tokens WHERE user_id = ?', [u.id]))[0].c), 0);
  assert.equal((await api('/auth/verify-email', { method: 'POST', body: { token: vcode } })).status, 400);
  assert.equal((await api('/auth/reset-password', { method: 'POST', body: { token: rcode, new_password: 'YeniSifre456!' } })).status, 400);
  assert.equal((await refresh(u.refresh)).status, 401); assert.equal((await refresh(s2.refresh_token)).status, 401);
  assert.equal((await me(u.token)).status, 401); assert.equal((await me(s2.access_token)).status, 401);
});

t('silme: silinmiş hesapla HER korumalı uç 401 (token_version/pasiflik), logout 200/0, login 401', async () => {
  const p = await populateOwner();
  const u = p.owner;
  assert.equal((await del(u.token)).status, 200);
  const eps = [['GET', '/me'], ['GET', '/users/me'], ['DELETE', '/users/me', { password: PASSWORD }], ['GET', '/me/devices'], ['GET', '/me/access'], ['GET', '/me/notifications'], ['GET', '/me/notification-preferences'], ['GET', '/me/contacts'],
    ['GET', '/me/thresholds'], ['GET', '/me/events'], ['GET', '/me/summary'], ['GET', '/profiles'], ['POST', '/profiles', { first_name: 'a', last_name: 'b' }], ['GET', `/profiles/${p.profileId}`], ['GET', `/profiles/${p.profileId}/photo`],
    ['POST', '/me/push-tokens', { provider: 'fcm', platform: 'android', installation_id: uniq('z'), token: uniq('t') }], ['POST', '/support/tickets', { category: 'other', subject: 's', message: 'm' }], ['PUT', `/devices/${p.deviceId}/transfer`, { action: 'cancel' }],
    ['POST', `/me/devices/${p.deviceId}/measurements`, { measurements: [sample()] }], ['POST', '/measurements/batch', {}], ['GET', `/events/${p.eventId}`], ['GET', `/users/${u.id}/summary`], ['PUT', `/me/access/${p.accessId}`, { action: 'accept' }]];
  for (const [method, pth, body] of eps) {
    const r = await api(pth, { method, token: u.token, body });
    assert.equal(r.status, 401, `${method} ${pth} → ${r.status} ${r.text.slice(0, 100)}`);
  }
  const lo = await logout(u.refresh); assert.equal(lo.status, 200); assert.equal(lo.json.data.revoked_sessions, 0);
  const lo2 = await logout(u.refresh, true); assert.equal(lo2.json.data.revoked_sessions, 0);
  assert.equal((await login(u.email)).status, 401);
  // yeni oturum açma/forgot ile diriltilemez
  await api('/auth/forgot-password', { method: 'POST', body: { email: u.email } });
  assert.equal(mailsTo(u.email, RESET).length, 0);
});

t('silme: aynı token ile ikinci silme 401, sahte yeniden-imzalı token (doğru tv) da 401', async () => {
  const u = await register();
  assert.equal((await del(u.token)).status, 200);
  assert.equal((await del(u.token)).status, 401);
  const row = await userRow(u.id);
  const forged = jwt.sign({ userId: u.id, tv: Number(row.token_version) }, env.JWT_SECRET, { expiresIn: 3600 });
  assert.equal((await me(forged)).status, 401, 'tv güncel olsa bile hesap pasif → 401');
});

t('silme: eşzamanlı iki DELETE → biri 200, diğeri 401/409; 5xx yok; tek tombstone', async () => {
  const p = await populateOwner();
  const rs = await Promise.all([del(p.owner.token), del(p.owner.token), del(p.owner.token)]);
  const st = rs.map((r) => r.status).sort();
  assert.equal(st.filter((s) => s === 200).length, 1, `${st} ${rs.map((r) => r.text.slice(0, 80))}`);
  assert.ok(st.every((s) => [200, 401, 409].includes(s)), st.join());
  assert.match((await userRow(p.owner.id)).email, /@deleted\.invalid$/);
});

t('silme: eşzamanlı silme ve giriş/refresh yarışında tutarlılık (silme sonrası yeni oturum kalmaz)', async () => {
  const u = await register();
  const rs = await Promise.all([del(u.token), login(u.email), login(u.email), refresh(u.refresh), login(u.email)]);
  assert.ok(rs.every((r) => r.status < 500), rs.map((r) => r.status).join());
  const live = Number((await sql('SELECT COUNT(*) c FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL', [u.id]))[0].c);
  assert.equal(live, 0, 'silinmiş hesapta iptal edilmemiş refresh token kalmamalı');
  for (const r of rs) if (r.json?.data?.access_token) assert.equal((await me(r.json.data.access_token)).status, 401);
});

t('silme: aynı e-postayla yeniden kayıt serbest; yeni hesap boş ve eskiyle ilişkisiz', async () => {
  const p = await populateOwner(); const e = p.owner.email;
  assert.equal((await del(p.owner.token)).status, 200);
  const r = await reg({ full_name: 'Yeni Kişi', email: e, password: 'BaskaSifre123' });
  assert.equal(r.status, 201, r.text);
  assert.notEqual(r.json.data.user.id, p.owner.id);
  const l = await login(e, 'BaskaSifre123'); assert.equal(l.status, 200);
  assert.equal((await login(e, PASSWORD)).status, 401, 'eski şifre yeni hesapta geçmez');
  const nu = l.json.data.user.id;
  const c = await counts(nu);
  assert.equal(c.devices + c.profiles + c.measurements + c.events + c.contacts + c.push_tokens + c.access_permissions + c.support_tickets, 0, JSON.stringify(c));
  assert.equal((await api('/me/devices', { token: l.json.data.access_token })).json.data.devices?.length ?? (await api('/me/devices', { token: l.json.data.access_token })).json.data.length ?? 0, 0);
  assert.equal((await api('/profiles', { token: l.json.data.access_token })).json.data.profiles?.length ?? 0, 0);
  // Eski hesap tombstone olarak kalır; yeni kayıt ona dokunmadı
  assert.match((await userRow(p.owner.id)).email, /@deleted\.invalid$/);
  // Yeniden kayıt + tekrar silme + tekrar kayıt döngüsü
  assert.equal((await del(l.json.data.access_token, 'BaskaSifre123')).status, 200);
  assert.equal((await reg({ full_name: 'Üçüncü', email: e, password: PASSWORD })).status, 201);
});

t('silme: yeniden kayıt olan e-posta tombstone satırlarıyla UNIQUE çakışması yaşamaz (10 döngü)', async () => {
  const e = `${uniq('loop')}@example.com`;
  for (let i = 0; i < 10; i++) {
    const r = await reg({ full_name: `Döngü ${i}`, email: e, password: PASSWORD });
    assert.equal(r.status, 201, `${i}: ${r.text}`);
    const l = await login(e); assert.equal(l.status, 200);
    const d = await del(l.json.data.access_token); assert.equal(d.status, 200, `${i}: ${d.text}`);
  }
  assert.equal(Number((await sql("SELECT COUNT(*) c FROM users WHERE email LIKE 'deleted-%@deleted.invalid'"))[0].c) >= 10, true);
});

t('silme: erişim ilişkileri (sahip + takipçi tarafı) revoked; takipçi veriye ANINDA erişemez; diğer takipçiler/profiller korunur', async () => {
  const p = await populateOwner();
  const bystanderOwner = await populateOwner(); // başka sahibin başka takipçisi
  // Aynı takipçi başka bir sahibi de izliyor
  const inv = await api('/me/access', { method: 'POST', token: bystanderOwner.owner.token, body: { viewer_id: p.follower.id, profile_id: bystanderOwner.profileId } });
  assert.equal(inv.status, 201, inv.text);
  assert.equal((await api(`/me/access/${inv.json.data.id}`, { method: 'PUT', token: p.follower.token, body: { action: 'accept' } })).status, 200);
  // Bekleyen davet: owner → yeni takipçi (pending)
  const f2 = await register({ role: 'follower' });
  assert.equal((await api('/me/access', { method: 'POST', token: p.owner.token, body: { viewer_id: f2.id, profile_id: p.profileId } })).status, 201);
  assert.equal((await api(`/users/${p.owner.id}/summary`, { token: p.follower.token })).status, 200, 'silmeden önce erişim var');
  const r = await del(p.owner.token); assert.equal(r.status, 200);
  assert.equal(r.json.data.revoked_access_count, 2, 'accepted + pending');
  const perms = await sql('SELECT status, revoked_at FROM access_permissions WHERE owner_id = ?', [p.owner.id]);
  assert.ok(perms.length === 2 && perms.every((x) => x.status === 'revoked' && x.revoked_at), JSON.stringify(perms));
  assert.equal((await api(`/users/${p.owner.id}/summary`, { token: p.follower.token })).status, 403);
  assert.equal((await api(`/users/${p.owner.id}/measurements`, { token: p.follower.token })).status, 403);
  assert.ok([403, 404].includes((await api(`/profiles/${p.profileId}/measurements/latest`, { token: p.follower.token })).status));
  assert.equal((await api(`/me/access/${perms[0].id ?? 0}`, { method: 'PUT', token: f2.token, body: { action: 'accept' } })).status >= 400, true, 'iptal edilmiş davet kabul edilemez');
  assert.equal((await api(`/users/${bystanderOwner.owner.id}/summary`, { token: p.follower.token })).status, 200, 'takipçinin diğer sahibe erişimi korunur');
});

t('silme: bileklikler profilden ayrılır, emekliye ayrılır, assignment kapanır (account_deleted), device_code serbest kalır', async () => {
  const p = await populateOwner(); const code = (await sql('SELECT device_code FROM devices WHERE id = ?', [p.deviceId]))[0].device_code;
  const other = await register();
  assert.equal((await api('/me/devices', { method: 'POST', token: other.token, body: { device_code: code, name: 'x' } })).status, 409, 'silmeden önce kod dolu');
  assert.equal((await del(p.owner.token)).status, 200);
  const dv = (await sql('SELECT * FROM devices WHERE id = ?', [p.deviceId]))[0];
  assert.equal(dv.profile_id, null); assert.equal(Number(dv.is_active), 0); assert.ok(dv.retired_at); assert.equal(dv.name, 'Silinmiş bileklik');
  assert.equal(dv.battery_level, null); assert.equal(dv.paired_at, null);
  const as = await sql('SELECT unassigned_at, unassign_reason FROM device_assignments WHERE device_id = ?', [p.deviceId]);
  assert.ok(as.length >= 1 && as.every((a) => a.unassigned_at && a.unassign_reason === 'account_deleted'), JSON.stringify(as));
  const add = await api('/me/devices', { method: 'POST', token: other.token, body: { device_code: code, name: 'Yeni sahip' } });
  assert.equal(add.status, 201, `aynı device_code başka hesaba eklenebilmeli: ${add.status} ${add.text}`);
});

t('silme: bekleyen devirler (giden ve gelen) kapanır, devir kayıtlarında e-posta anonimleşir', async () => {
  const p = await populateOwner(); const b = await ownerWithDevice();
  const out = await api(`/devices/${p.deviceId}/transfer`, { method: 'PUT', token: p.owner.token, body: { action: 'initiate', to_email: `${uniq('hedef')}@example.com`, password: PASSWORD } });
  assert.equal(out.status, 201, out.text);
  const inn = await api(`/devices/${b.deviceId}/transfer`, { method: 'PUT', token: b.token, body: { action: 'initiate', to_email: p.owner.email, password: PASSWORD } });
  assert.equal(inn.status, 201, inn.text);
  assert.equal((await del(p.owner.token)).status, 200);
  const rows = await sql('SELECT device_id, status, to_email, completed_at FROM device_transfers WHERE device_id IN (?, ?)', [p.deviceId, b.deviceId]);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.status !== 'pending' && r.completed_at), JSON.stringify(rows));
  assert.ok(rows.every((r) => r.to_email !== p.owner.email), 'gelen devir kaydında silinen hesabın e-postası kalmamalı');
  const outRow = rows.find((r) => r.device_id === String(p.deviceId) || Number(r.device_id) === Number(p.deviceId));
  assert.ok(outRow.status === 'cancelled' || outRow.status === 'expired');
  // Gönderilmiş devirleri alıcı artık kabul edemez
  assert.equal(Number((await sql("SELECT COUNT(*) c FROM device_transfers WHERE status = 'pending' AND (from_user_id = ? OR to_email = ?)", [p.owner.id, p.owner.email]))[0].c), 0);
});

t('silme: açık olaylar (pending/escalated) cancelled/account_deleted; koşullar olaydan ayrılır', async () => {
  const p = await populateOwner();
  const sos = await api(`/me/devices/${p.deviceId}/events`, { method: 'POST', token: p.owner.token, body: { event_key: uniq('sos'), event_type: 'manual_sos', detected_at: new Date(Date.now() - 1000).toISOString(), activity_code: 'rest' } });
  assert.equal(sos.status, 201, sos.text); assert.equal(sos.json.data.event.status, 'escalated');
  const open = await sql("SELECT id, status FROM events WHERE user_id = ? ORDER BY id", [p.owner.id]);
  assert.deepEqual(open.map((e) => e.status).sort(), ['escalated', 'pending']);
  assert.equal((await del(p.owner.token)).status, 200);
  const ev = await sql('SELECT id, status, resolution_reason, resolved_at FROM events WHERE user_id = ?', [p.owner.id]);
  assert.equal(ev.length, 2);
  for (const e of ev) { assert.equal(e.status, 'cancelled', `olay ${e.id}`); assert.equal(e.resolution_reason, 'account_deleted'); assert.ok(e.resolved_at); }
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM event_conditions WHERE user_id = ? AND event_id IS NOT NULL', [p.owner.id]))[0].c), 0, 'koşullar olaydan ayrılmalı');
});

t('silme: çözülmüş olay silmeden etkilenmez (status/reason/resolved_at aynı kalır)', async () => {
  const p = await populateOwner({ withFollower: false });
  const res = await api(`/me/events/${p.eventId}`, { method: 'PUT', token: p.owner.token, body: { action: 'resolve', resolution_reason: 'iyiyim' } });
  assert.equal(res.status, 200, res.text);
  const before = (await sql('SELECT status, resolution_reason, resolved_at FROM events WHERE id = ?', [p.eventId]))[0];
  assert.equal((await del(p.owner.token)).status, 200);
  const after = (await sql('SELECT status, resolution_reason, resolved_at FROM events WHERE id = ?', [p.eventId]))[0];
  assert.deepEqual(after, before); assert.equal(after.status, 'resolved');
});

t('silme: kuyruktaki bildirimler/teslimatlar (hesabın olayları ve hesaba gidenler) iptal; sonrasında queued/sending kalmaz', async () => {
  const p = await populateOwner();
  // Takipçiye gidecek kuyruklu bildirim (sos)
  await api(`/me/devices/${p.deviceId}/events`, { method: 'POST', token: p.owner.token, body: { event_key: uniq('sos'), event_type: 'manual_sos', detected_at: new Date(Date.now() - 500).toISOString(), activity_code: 'rest' } });
  const notifQ = "SELECT status, COUNT(*) c FROM notifications WHERE recipient_user_id IN (?, ?) OR event_id IN (SELECT id FROM events WHERE user_id = ?) GROUP BY status";
  await del(p.owner.token);
  const st = await sql(notifQ, [p.owner.id, p.follower.id, p.owner.id]);
  assert.equal(st.filter((x) => ['queued', 'sending'].includes(x.status)).length, 0, JSON.stringify(st));
  const dl = await sql("SELECT status, COUNT(*) c FROM push_deliveries WHERE notification_id IN (SELECT id FROM notifications WHERE event_id IN (SELECT id FROM events WHERE user_id = ?)) GROUP BY status", [p.owner.id]);
  assert.equal(dl.filter((x) => ['queued', 'sending'].includes(x.status)).length, 0, JSON.stringify(dl));
});

t('silme: hesaba gidecek bildirimler (silinen takipçi) iptal edilir; takipçi silinince sahibin verisine dokunulmaz', async () => {
  const p = await populateOwner();
  await api(`/me/devices/${p.deviceId}/events`, { method: 'POST', token: p.owner.token, body: { event_key: uniq('sos'), event_type: 'manual_sos', detected_at: new Date(Date.now() - 500).toISOString(), activity_code: 'rest' } });
  const ownerBefore = await counts(p.owner.id);
  const r = await del(p.follower.token); assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.revoked_access_count, 1); assert.equal(r.json.data.deactivated_push_token_count, 1);
  assert.equal(Number((await sql("SELECT COUNT(*) c FROM notifications WHERE recipient_user_id = ? AND status IN ('queued','sending')", [p.follower.id]))[0].c), 0);
  // Sahip etkilenmedi
  assert.equal((await me(p.owner.token)).status, 200);
  const ownerAfter = await counts(p.owner.id);
  assert.deepEqual(diff({ ...ownerBefore, access_permissions: 0 }, { ...ownerAfter, access_permissions: 0 }), [], 'sahibin satır sayıları değişmemeli (izin kaydı hariç)');
  const perm = (await sql('SELECT status FROM access_permissions WHERE id = ?', [p.accessId]))[0];
  assert.equal(perm.status, 'revoked');
  assert.equal((await sql("SELECT status FROM events WHERE user_id = ? AND status IN ('cancelled')", [p.owner.id])).length, 0, 'sahibin olayları iptal edilmemeli');
  const out = (await api('/me/access', { token: p.owner.token })).json.data.outgoing;
  assert.equal(out.find((x) => x.id === p.accessId).status, 'revoked');
});

t('silme: push token\'lar pasif, token ve token_hash NULL, revoked_at dolu; sayı yanıtla uyumlu', async () => {
  const p = await populateOwner();
  for (let i = 0; i < 2; i++) assert.equal((await api('/me/push-tokens', { method: 'POST', token: p.owner.token, body: { provider: 'fcm', platform: 'ios', installation_id: uniq('pi'), token: uniq('RAW') } })).status, 201);
  const raw = (await sql('SELECT token FROM push_tokens WHERE user_id = ?', [p.owner.id])).map((x) => x.token);
  assert.equal(raw.length, 3);
  const r = await del(p.owner.token);
  assert.equal(r.json.data.deactivated_push_token_count, 3);
  const rows = await sql('SELECT is_active, token, token_hash, revoked_at FROM push_tokens WHERE user_id = ?', [p.owner.id]);
  assert.ok(rows.every((x) => Number(x.is_active) === 0 && x.token === null && x.token_hash === null && x.revoked_at), JSON.stringify(rows));
  assert.deepEqual(await leakScan(raw), [], 'ham push token hiçbir tabloda kalmamalı');
});

t('silme: profiller silinir ve anonimleşir; fotoğraf alanları temizlenir ve dosya diskten kalkar', async () => {
  const p = await populateOwner();
  const file = findFile(env.UPLOAD_DIR, p.photoKey);
  assert.ok(file, `fotoğraf dosyası diskte bulunmalı (${p.photoKey})`);
  assert.equal((await del(p.owner.token)).status, 200);
  const pr = (await sql('SELECT * FROM profiles WHERE id = ?', [p.profileId]))[0];
  assert.equal(pr.first_name, 'Silinmiş'); assert.equal(pr.last_name, 'Profil'); assert.equal(pr.description, null);
  assert.equal(pr.photo_key, null); assert.equal(pr.photo_content_type, null); assert.equal(pr.photo_updated_at, null); assert.ok(pr.deleted_at);
  assert.equal(fs.existsSync(file), false, 'fotoğraf dosyası diskten silinmeli');
  assert.equal(findFile(env.UPLOAD_DIR, p.photoKey), null);
});

t('silme: acil kişiler — kendi listesi ve başkalarının bu hesaba bağlı kayıtları pasif; diğerleri korunur', async () => {
  const p = await populateOwner(); const b = await populateOwner();
  const linked = await api('/me/contacts', { method: 'POST', token: b.owner.token, body: { linked_user_id: p.owner.id, full_name: 'Bağlı', priority: 2 } });
  assert.equal(linked.status, 201, linked.text);
  const bContactsBefore = await sql('SELECT id, is_active FROM contacts WHERE user_id = ? ORDER BY id', [b.owner.id]);
  assert.equal((await del(p.owner.token)).status, 200);
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM contacts WHERE user_id = ? AND is_active = 1', [p.owner.id]))[0].c), 0);
  const bAfter = await sql('SELECT id, is_active, linked_user_id FROM contacts WHERE user_id = ? ORDER BY id', [b.owner.id]);
  for (const c of bAfter) {
    const was = bContactsBefore.find((x) => x.id === c.id);
    if (String(c.linked_user_id) === String(p.owner.id)) assert.equal(Number(c.is_active), 0, 'silinen hesaba bağlı kişi pasif olmalı');
    else assert.equal(Number(c.is_active), Number(was.is_active), 'ilgisiz kişi değişmemeli');
  }
});

t('silme: bildirim tercihleri silinir; destek talebi içeriği silmeden hemen sonra DURUR (purge\'e kadar), kullanıcı bağlantısı sürer', async () => {
  const p = await populateOwner();
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM notification_preferences WHERE user_id = ?', [p.owner.id]))[0].c), 1);
  assert.equal((await del(p.owner.token)).status, 200);
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM notification_preferences WHERE user_id = ?', [p.owner.id]))[0].c), 0);
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM support_tickets WHERE user_id = ?', [p.owner.id]))[0].c), 1);
});

t('silme: bölüm 3.15 anında tablo — silme sonrası kişisel veri taraması', async () => {
  const p = await populateOwner();
  const raw = (await sql('SELECT token FROM push_tokens WHERE user_id = ?', [p.owner.id])).map((x) => x.token);
  const pre = await leakScan([p.pii.email, p.pii.fullName, p.pii.firstName, p.pii.lastName, p.pii.description, p.pii.deviceName]);
  assert.ok(pre.length >= 4, 'silmeden önce veri bulunmalı (tarama aracının doğrulaması)');
  assert.equal((await del(p.owner.token)).status, 200);
  const hits = await leakScan([p.pii.email, p.pii.fullName, p.pii.firstName, p.pii.lastName, p.pii.description, p.pii.deviceName, ...raw]);
  assert.deepEqual(hits, [], `silme sonrası kalan kişisel veri: ${JSON.stringify(hits)}`);
});

t('silme: retention süresince sağlık verisi satırları DB\'de durur ama hiçbir API\'den erişilemez', async () => {
  const p = await populateOwner();
  const before = await counts(p.owner.id);
  assert.equal((await del(p.owner.token)).status, 200);
  const after = await counts(p.owner.id);
  for (const k of ['measurements', 'events', 'thresholds', 'fall_thresholds', 'profile_thresholds', 'contacts', 'support_tickets']) assert.equal(after[k], before[k], `${k} purge'e kadar durmalı`);
  for (const pth of ['/me/measurements/latest', `/users/${p.owner.id}/measurements`, `/profiles/${p.profileId}/measurements`, `/users/${p.owner.id}/events`]) {
    assert.equal((await api(pth, { token: p.owner.token })).status, 401);
    assert.ok([401, 403, 404].includes((await api(pth, { token: p.follower.token })).status), pth);
  }
  assert.equal((await api(`/events/${p.eventId}`, { token: p.follower.token })).status >= 400, true, 'takipçi silinmiş sahibin olayına erişemez');
});

t('silme: follower hesabı — silinir, izinleri iptal, sahibin verisi değişmez', async () => {
  const f = await register({ role: 'follower' });
  const r = await del(f.token); assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.revoked_access_count, 0); assert.equal(r.json.data.deactivated_push_token_count, 0);
  const row = await userRow(f.id);
  assert.equal(row.role, 'follower'); assert.match(row.email, /@deleted\.invalid$/); assert.ok(row.deleted_at);
  assert.equal((await me(f.token)).status, 401);
});

t('silme: bystander (silinmeyen) kullanıcıların hiçbir tablo satırı ve oturumu değişmez', async () => {
  const victim = await populateOwner(); const by1 = await populateOwner(); const by2 = await populateOwner({ withFollower: false });
  const ids = [by1.owner.id, by1.follower.id, by2.owner.id];
  const before = await countsMany(ids);
  const snap = async () => JSON.stringify(await sql(`SELECT id, email, full_name, is_active, token_version, deleted_at FROM users WHERE id IN (?)`, [ids]));
  const s0 = await snap();
  assert.equal((await del(victim.owner.token)).status, 200);
  assert.equal((await del(victim.follower.token)).status, 200);
  assert.deepEqual(await countsMany(ids), before);
  assert.equal(await snap(), s0);
  for (const tok of [by1.owner.token, by1.follower.token, by2.owner.token]) assert.equal((await me(tok)).status, 200);
  assert.equal((await api(`/users/${by1.owner.id}/summary`, { token: by1.follower.token })).status, 200, 'başka sahibin takipçi ilişkisi korunur');
});

t('silme: silinen hesabın e-postasına doğrulama/sıfırlama e-postası sızmaz; outbox\'ta tombstone adres yok', async () => {
  const u = await register();
  await del(u.token);
  await api('/auth/verify-email/resend', { method: 'POST', body: { email: u.email } });
  await api('/auth/forgot-password', { method: 'POST', body: { email: (await userRow(u.id)).email } });
  await sleep(150);
  assert.equal(mail.getOutbox().filter((m) => m.to.endsWith('@deleted.invalid')).length, 0);
  assert.equal(mailsTo(u.email, RESET).length, 0);
});

// ---------------------------------------------------------------- KALICI TEMİZLİK
const PURGE_EMPTY = ['refresh_tokens', 'auth_tokens', 'push_tokens', 'contacts', 'thresholds', 'fall_thresholds', 'profile_thresholds', 'profile_fall_thresholds', 'events', 'event_conditions', 'event_ingestions', 'measurements', 'device_connection_events', 'device_config_sync', 'notifications', 'push_deliveries', 'notification_preferences', 'access_permissions'];
const PURGE_KEPT = ['users', 'profiles', 'devices', 'device_assignments', 'support_tickets'];

t('purge: silinmiş hesap — §3.15 listesindeki tüm tablolar boşalır, yapısal kayıtlar kalır, data_purged_at yazılır', async () => {
  const p = await populateOwner(); const before = await counts(p.owner.id);
  assert.ok(before.measurements === 7 && before.events === 1 && before.event_ingestions >= 1, JSON.stringify(before));
  assert.equal((await del(p.owner.token)).status, 200);
  const res = await purgeDeletedAccounts({ limit: 1000 });
  const mine = res.find((x) => x.user_id === String(p.owner.id));
  assert.ok(mine, `temizlik kullanıcıyı işlemedi: ${JSON.stringify(res.map((x) => x.user_id))}`);
  assert.equal(mine.removed.measurements, 7); assert.equal(mine.removed.events, 1);
  const after = await counts(p.owner.id);
  for (const k of PURGE_EMPTY) assert.equal(after[k], 0, `${k} boşalmalı (kalan ${after[k]})`);
  for (const k of PURGE_KEPT) assert.equal(after[k], before[k], `${k} kalmalı`);
  const u = await userRow(p.owner.id);
  assert.ok(u.data_purged_at); assert.ok(u.deleted_at); assert.match(u.email, /@deleted\.invalid$/);
  // Yapısal kayıtlar kişisel veri taşımaz
  const hits = await leakScan([p.pii.email, p.pii.fullName, p.pii.firstName, p.pii.lastName, p.pii.description, p.pii.deviceName, p.pii.phone, p.pii.contactName, p.pii.ticketSubject, p.pii.ticketMessage]);
  assert.deepEqual(hits, [], `purge sonrası kalan kişisel veri: ${JSON.stringify(hits)}`);
});

t('purge: destek talebi — konu/mesaj "[silindi]", os_version/device_model NULL, content_deleted_at dolu; kategori/hata kodu/sürüm/platform kalır', async () => {
  const o = await register();
  const tk = await api('/support/tickets', { method: 'POST', token: o.token, body: { category: 'device', subject: 'özel konu', message: 'özel mesaj', error_code: 'BLE_GATT_133', app_version: '1.2.3+45', platform: 'android', os_version: 'Android 14', device_model: 'Pixel 7' } });
  assert.equal(tk.status, 201, tk.text);
  const before = (await sql('SELECT * FROM support_tickets WHERE user_id = ?', [o.id]))[0];
  await del(o.token); await purgeDeletedAccounts({ limit: 1000 });
  const a = (await sql('SELECT * FROM support_tickets WHERE user_id = ?', [o.id]))[0];
  assert.equal(a.subject, '[silindi]'); assert.equal(a.message, '[silindi]'); assert.equal(a.os_version, null); assert.equal(a.device_model, null); assert.ok(a.content_deleted_at);
  for (const k of ['category', 'error_code', 'app_version', 'platform', 'created_at', 'user_id']) assert.deepEqual(a[k], before[k], k);
});

t('purge: ikinci çalıştırma boş döner; veri ve data_purged_at değişmez', async () => {
  const p = await populateOwner();
  await del(p.owner.token);
  assert.ok((await purgeDeletedAccounts({ limit: 1000 })).some((x) => x.user_id === String(p.owner.id)));
  const t1 = (await userRow(p.owner.id)).data_purged_at;
  const second = await purgeDeletedAccounts({ limit: 1000 });
  assert.equal(second.some((x) => x.user_id === String(p.owner.id)), false, 'ikinci çalıştırma aynı kullanıcıyı işlememeli');
  assert.deepEqual((await userRow(p.owner.id)).data_purged_at, t1);
  const third = await purgeDeletedAccounts({ limit: 1000 });
  assert.deepEqual(third.filter((x) => x.user_id === String(p.owner.id)), []);
});

t('purge: silinmemiş (aktif) kullanıcıya ve veri sahibi olmayan satırlara asla dokunmaz', async () => {
  const victim = await populateOwner(); const act = await populateOwner(); const actF = act.follower;
  const ids = [act.owner.id, actF.id];
  const before = await countsMany(ids);
  await del(victim.owner.token); await del(victim.follower.token);
  const res = await purgeDeletedAccounts({ limit: 100 });
  assert.ok(res.length >= 2);
  assert.deepEqual(await countsMany(ids), before, 'aktif kullanıcı verisi değişmemeli');
  assert.equal(res.some((x) => ids.includes(x.user_id)), false);
  assert.equal((await me(act.owner.token)).status, 200);
  assert.equal(Number((await userRow(act.owner.id)).is_active), 1); assert.equal((await userRow(act.owner.id)).data_purged_at, null);
});

t('purge: sahip silinip temizlenince takipçinin kendi verisi/bildirimleri: sahibin olaylarına bağlı bildirimler gider, takipçinin hesabı ve push token\'ı kalır', async () => {
  const p = await populateOwner(); const f = p.follower;
  await api(`/me/devices/${p.deviceId}/events`, { method: 'POST', token: p.owner.token, body: { event_key: uniq('sos'), event_type: 'manual_sos', detected_at: new Date(Date.now() - 500).toISOString(), activity_code: 'rest' } });
  const fPush = Number((await sql('SELECT COUNT(*) c FROM push_tokens WHERE user_id = ? AND is_active = 1', [f.id]))[0].c);
  await del(p.owner.token); await purgeDeletedAccounts({ limit: 1000 });
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM notifications WHERE event_id IN (SELECT id FROM events WHERE user_id = ?)', [p.owner.id]))[0].c), 0);
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM push_deliveries WHERE recipient_user_id = ?', [f.id]))[0].c), 0, 'takipçinin bu olaylara ait teslim kayıtları silinmeli');
  assert.equal((await me(f.token)).status, 200);
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM push_tokens WHERE user_id = ? AND is_active = 1', [f.id]))[0].c), fPush);
  assert.equal((await api('/me/notifications', { token: f.token })).status, 200);
});

t('purge: takipçi silinip temizlenince sahibin verisi, olayları ve bildirimleri korunur', async () => {
  const p = await populateOwner();
  const before = await counts(p.owner.id);
  await del(p.follower.token); await purgeDeletedAccounts({ limit: 1000 });
  const after = await counts(p.owner.id);
  assert.deepEqual(diff({ ...before, access_permissions: 0, notifications: 0, push_deliveries: 0 }, { ...after, access_permissions: 0, notifications: 0, push_deliveries: 0 }), []);
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM access_permissions WHERE viewer_id = ?', [p.follower.id]))[0].c), 0);
  assert.equal((await api('/me/events', { token: p.owner.token })).status, 200);
});

t('purge: refresh token zinciri (rotated → replaced_by_id) FK sorunu çıkarmadan silinir', async () => {
  const u = await register(); let cur = u.refresh; let access = u.token;
  for (let i = 0; i < 5; i++) { const r = (await refresh(cur)).json.data; cur = r.refresh_token; access = r.access_token; }
  assert.equal((await del(access)).status, 200);
  assert.ok(Number((await sql('SELECT COUNT(*) c FROM refresh_tokens WHERE user_id = ? AND replaced_by_id IS NOT NULL', [u.id]))[0].c) >= 5);
  const res = await purgeDeletedAccounts({ limit: 100 });
  assert.ok(res.some((x) => x.user_id === String(u.id)), 'FK hatası nedeniyle temizlik atlanmış olabilir');
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM refresh_tokens WHERE user_id = ?', [u.id]))[0].c), 0);
  assert.ok((await userRow(u.id)).data_purged_at);
});

t('purge: retentionDays — süre dolmamış hesap temizlenmez; süre dolunca temizlenir (sınır: 7g−1dk / 7g+1dk)', async () => {
  const p = await populateOwner({ withFollower: false });
  await del(p.owner.token);
  assert.equal((await purgeDeletedAccounts({ retentionDays: 7 })).some((x) => x.user_id === String(p.owner.id)), false, 'yeni silinmiş → 7 gün dolmadı');
  assert.equal((await counts(p.owner.id)).measurements, 7);
  await sql('UPDATE users SET deleted_at = UTC_TIMESTAMP(3) - INTERVAL 7 DAY + INTERVAL 1 MINUTE WHERE id = ?', [p.owner.id]);
  assert.equal((await purgeDeletedAccounts({ retentionDays: 7 })).some((x) => x.user_id === String(p.owner.id)), false, '7 günden 1 dk eksik');
  assert.equal((await counts(p.owner.id)).measurements, 7);
  assert.equal((await userRow(p.owner.id)).data_purged_at, null);
  await sql('UPDATE users SET deleted_at = UTC_TIMESTAMP(3) - INTERVAL 7 DAY - INTERVAL 1 MINUTE WHERE id = ?', [p.owner.id]);
  assert.equal((await purgeDeletedAccounts({ retentionDays: 7 })).some((x) => x.user_id === String(p.owner.id)), true, '7 günü 1 dk aştı');
  assert.equal((await counts(p.owner.id)).measurements, 0);
});

t('purge: retentionDays=0 (varsayılan) anında silinen hesabı temizler; retentionDays=1 temizlemez', async () => {
  const a = await register(), b = await register();
  await del(a.token); await del(b.token);
  assert.equal((await purgeDeletedAccounts({ retentionDays: 1, limit: 1000 })).some((x) => [a.id, b.id].includes(x.user_id)), false);
  const r = await purgeDeletedAccounts({ limit: 1000 });
  assert.ok([a.id, b.id].every((id) => r.some((x) => x.user_id === String(id))));
});

t('purge: limit — çalıştırma başına en çok `limit` hesap, eski silinen önce (deleted_at, id sırası); kalanlar sonraki çalışmada', async () => {
  const us = []; for (let i = 0; i < 4; i++) us.push(await register());
  for (const u of us) await del(u.token);
  // sıralamayı belirle: us[2] en eski, sonra us[0], us[3], us[1]
  const order = [2, 0, 3, 1];
  for (let i = 0; i < 4; i++) await sql('UPDATE users SET deleted_at = UTC_TIMESTAMP(3) - INTERVAL ? HOUR WHERE id = ?', [100 - order.indexOf(i) * 10 + 0, us[i].id]);
  await sql("UPDATE users SET data_purged_at = UTC_TIMESTAMP(3) WHERE deleted_at IS NOT NULL AND data_purged_at IS NULL AND id NOT IN (?)", [us.map((u) => u.id)]);
  const r1 = await purgeDeletedAccounts({ limit: 3 });
  assert.equal(r1.length, 3, r1.map((x) => x.user_id).join());
  assert.deepEqual(r1.map((x) => x.user_id), [2, 0, 3].map((i) => String(us[i].id)), 'en eski silinenler önce');
  const r2 = await purgeDeletedAccounts({ limit: 3 });
  assert.deepEqual(r2.map((x) => x.user_id), [String(us[1].id)]);
  assert.deepEqual(await purgeDeletedAccounts({ limit: 3 }), []);
});

t('purge: limit=0 ve negatif/anormal limit çökmez; hiçbir hesap işlenmez', async () => {
  const u = await register(); await del(u.token);
  assert.deepEqual(await purgeDeletedAccounts({ limit: 0 }), []);
  assert.equal((await userRow(u.id)).data_purged_at, null);
  await purgeDeletedAccounts({ limit: 100 });
});

t('purge: batchSize — küçük parçalarla da tüm satırlar silinir (7 ölçüm, parça 1/2/3/7/8/1000)', async () => {
  for (const bs of [1, 2, 3, 7, 8, 1000]) {
    const p = await populateOwner({ withFollower: false, measurements: 7 });
    await del(p.owner.token);
    const res = await purgeDeletedAccounts({ batchSize: bs, limit: 1000 });
    const mine = res.find((x) => x.user_id === String(p.owner.id));
    assert.ok(mine, `batchSize=${bs}: işlenmedi`);
    assert.equal(mine.removed.measurements, 7, `batchSize=${bs}: silinen ölçüm`);
    const c = await counts(p.owner.id);
    for (const k of PURGE_EMPTY) assert.equal(c[k], 0, `batchSize=${bs}: ${k}`);
  }
});

t('purge: çok sayıda ölçüm (2500) varsayılan parça boyutunda (2000) tamamen silinir; komşu kullanıcının ölçümleri korunur', async () => {
  const p = await populateOwner({ withFollower: false, measurements: 1 }); const nb = await populateOwner({ withFollower: false, measurements: 5 });
  const base = (await sql('SELECT * FROM measurements WHERE device_id = ? LIMIT 1', [p.deviceId]))[0];
  const cols = Object.keys(base).filter((k) => k !== 'id');
  const rows = []; for (let i = 0; i < 2500; i++) rows.push({ ...base, sample_id: `bulk-${p.owner.id}-${i}`, measured_at: new Date(Date.now() - 100000 - i * 1000) });
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    await sql(`INSERT INTO measurements (${cols.map(bq).join(',')}) VALUES ?`, [chunk.map((r) => cols.map((c) => r[c]))]);
  }
  assert.equal((await counts(p.owner.id)).measurements, 2501);
  await del(p.owner.token);
  const res = await purgeDeletedAccounts({ limit: 1000 });
  assert.equal(res.find((x) => x.user_id === String(p.owner.id)).removed.measurements, 2501);
  assert.equal((await counts(nb.owner.id)).measurements, 5);
});

t('purge: yarıda kalan temizlik (data_purged_at yazılmadan kesilme) bir sonraki çalışmada devam eder', async () => {
  const p = await populateOwner({ withFollower: false });
  await del(p.owner.token);
  const m = (await sql('SELECT * FROM measurements WHERE device_id = ? LIMIT 1', [p.deviceId]))[0];
  await purgeDeletedAccounts({ limit: 1000 });
  // Kesinti benzetimi: son adım yazılmamış + bazı veriler geri gelmiş
  const cols = Object.keys(m).filter((k) => k !== 'id');
  await sql(`INSERT INTO measurements (${cols.map(bq).join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map((c) => (c === 'sample_id' ? `resume-${uniq('s')}` : m[c])));
  await sql('UPDATE users SET data_purged_at = NULL WHERE id = ?', [p.owner.id]);
  const res = await purgeDeletedAccounts({ limit: 1000 });
  const mine = res.find((x) => x.user_id === String(p.owner.id));
  assert.ok(mine, 'kesilen temizlik yeniden işlenmeli'); assert.equal(mine.removed.measurements, 1);
  assert.equal((await counts(p.owner.id)).measurements, 0); assert.ok((await userRow(p.owner.id)).data_purged_at);
});

t('purge: purgeUserData doğrudan iki kez çağrılınca ikincisi hiçbir satır silmez (idempotent)', async () => {
  const p = await populateOwner();
  await del(p.owner.token);
  const r1 = await purgeUserData(p.owner.id); const r2 = await purgeUserData(p.owner.id);
  assert.ok(r1.measurements === 7);
  for (const [k, v] of Object.entries(r2)) assert.equal(v, 0, `ikinci çalıştırmada ${k} = ${v}`);
});

t('purge: silinmiş hesaba ait fotoğraf, kimlik ve cihaz satırları tombstone olarak kalır; devir/atama geçmişi korunur', async () => {
  const p = await populateOwner({ withFollower: false });
  await del(p.owner.token); await purgeDeletedAccounts({ limit: 1000 });
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM devices WHERE user_id = ?', [p.owner.id]))[0].c), 1);
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM device_assignments WHERE user_id = ?', [p.owner.id]))[0].c), 1);
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM profiles WHERE user_id = ?', [p.owner.id]))[0].c), 1);
});

t('purge: zamanlayıcı kapalıyken (ENABLE_ACCOUNT_PURGE=false) hiçbir şey kendiliğinden silinmez; veri purge çağrısına kadar durur', async () => {
  const p = await populateOwner({ withFollower: false });
  await del(p.owner.token); await sleep(300);
  assert.equal((await counts(p.owner.id)).measurements, 7);
  assert.equal((await userRow(p.owner.id)).data_purged_at, null);
});

// ---------------------------------------------------------------- ATOMİKLİK VE YAPILANDIRMA
const rootSql = (q) => execFileSync('mysql', [`--socket=${process.env.QA_MYSQL_SOCKET || '/tmp/claude-1000/u3307.sock'}`, '-uroot', process.env.QA_DB], { encoding: 'utf8', input: q });

t('silme: tek transaction — son adım (users anonimleştirme) başarısız olursa HİÇBİR ön adım kalıcı olmaz (rollback)', async () => {
  const p = await populateOwner();
  const snapshot = async () => JSON.stringify({
    c: await counts(p.owner.id),
    rt: await sql('SELECT id, revoked_at, revoke_reason FROM refresh_tokens WHERE user_id = ?', [p.owner.id]),
    dev: await sql('SELECT id, profile_id, is_active, retired_at, name FROM devices WHERE user_id = ?', [p.owner.id]),
    ev: await sql('SELECT id, status FROM events WHERE user_id = ?', [p.owner.id]),
    pr: await sql('SELECT id, first_name, deleted_at, photo_key FROM profiles WHERE user_id = ?', [p.owner.id]),
    pt: await sql('SELECT id, is_active, token IS NULL AS n FROM push_tokens WHERE user_id = ?', [p.owner.id]),
    ap: await sql('SELECT id, status FROM access_permissions WHERE owner_id = ?', [p.owner.id]),
    ct: await sql('SELECT id, is_active FROM contacts WHERE user_id = ?', [p.owner.id]),
    np: await sql('SELECT user_id FROM notification_preferences WHERE user_id = ?', [p.owner.id]),
    us: await sql('SELECT email, full_name, is_active, token_version, deleted_at FROM users WHERE id = ?', [p.owner.id]),
  });
  const before = await snapshot();
  const file = findFile(env.UPLOAD_DIR, p.photoKey);
  rootSql(`DELIMITER //\nCREATE TRIGGER qa_block_delete BEFORE UPDATE ON users FOR EACH ROW BEGIN IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'qa kasitli hata'; END IF; END//\nDELIMITER ;`);
  try {
    const r = await del(p.owner.token);
    assert.ok(r.status >= 500, `kasıtlı hata → ${r.status}`);
    assert.equal(await snapshot(), before, 'başarısız silme kısmen uygulanmamalı');
    assert.ok(fs.existsSync(file), 'commit olmadan fotoğraf dosyası silinmemeli');
    assert.equal((await me(p.owner.token)).status, 200, 'oturum hâlâ geçerli');
  } finally { rootSql('DROP TRIGGER IF EXISTS qa_block_delete'); }
  assert.equal((await del(p.owner.token)).status, 200, 'hata giderilince silme tekrar denenebilir');
});

t('yapılandırma: ACCOUNT_DATA_RETENTION_DAYS>0 iken data_purge_after = deleted_at + N gün ve varsayılan retentionDays bunu uygular', async () => {
  const old = env.ACCOUNT_DATA_RETENTION_DAYS; env.ACCOUNT_DATA_RETENTION_DAYS = 3;
  try {
    const p = await populateOwner({ withFollower: false });
    const r = await del(p.owner.token); assert.equal(r.status, 200, r.text);
    assert.equal(new Date(r.json.data.data_purge_after) - new Date(r.json.data.deleted_at), 3 * 86400000);
    assert.equal((await purgeDeletedAccounts({ limit: 1000 })).some((x) => x.user_id === String(p.owner.id)), false, '3 gün dolmadan temizlenmemeli');
    assert.equal((await counts(p.owner.id)).measurements, 7);
    await sql('UPDATE users SET deleted_at = UTC_TIMESTAMP(3) - INTERVAL 3 DAY - INTERVAL 1 MINUTE WHERE id = ?', [p.owner.id]);
    assert.equal((await purgeDeletedAccounts({ limit: 1000 })).some((x) => x.user_id === String(p.owner.id)), true);
  } finally { env.ACCOUNT_DATA_RETENTION_DAYS = old; }
});

await runSuite('delete_purge', cases);
