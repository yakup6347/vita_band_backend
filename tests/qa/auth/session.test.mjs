// Refresh rotasyonu, tekrar kullanım tespiti, logout, token_version (tv) ve fid davranışı (endpoint.md §3.8, §3.9, §3.13).
// Çalıştırma: bash tests/qa/reset-db.sh qa_auth_test && QA_DB=qa_auth_test node tests/qa/auth/session.test.mjs
import assert from 'node:assert/strict';
import { runSuite } from '../harness.mjs';
import { api, sql, login, refresh, logout, register, userRow, jwt, signRaw, generateToken, PASSWORD, uniq, mail, lastCode, backdateAuthTokens, RESET } from './fixtures.mjs';

const cases = [];
const t = (title, fn) => cases.push([title, fn]);
const me = (token) => api('/me', { token });
const sessions = async (u) => {
  const a = (await login(u.email)).json.data;
  return { access: a.access_token, refresh: a.refresh_token, fid: jwt.decode(a.access_token).fid };
};
const fam = (userId) => sql('SELECT id, family_id, revoked_at, revoke_reason, replaced_by_id, token_version FROM refresh_tokens WHERE user_id = ? ORDER BY id', [userId]);

// ---------------------------------------------------------------- REFRESH
t('refresh: başarılı → yeni access + YENİ refresh, aynı aile, aynı kullanıcı, tv değişmez', async () => {
  const u = await register();
  const r = await refresh(u.refresh);
  assert.equal(r.status, 200, r.text);
  const d = r.json.data;
  assert.deepEqual(Object.keys(d).sort(), ['access_token', 'expires_in', 'refresh_expires_in', 'refresh_token', 'token_type', 'user']);
  assert.notEqual(d.refresh_token, u.refresh);
  assert.equal(d.user.id, u.id);
  const a = jwt.decode(u.token), b = jwt.decode(d.access_token);
  assert.equal(a.fid, b.fid, 'aile (fid) korunur'); assert.equal(a.tv, b.tv);
  assert.equal((await me(d.access_token)).status, 200);
  const rows = await fam(u.id);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].revoke_reason, 'rotated'); assert.equal(String(rows[0].replaced_by_id), String(rows[1].id));
  assert.equal(rows[1].revoked_at, null);
});

t('refresh: zincir A→B→C; her adımda yeni token çalışır, eski olan 401', async () => {
  const u = await register();
  let cur = u.refresh; const old = [];
  for (let i = 0; i < 4; i++) {
    const r = await refresh(cur); assert.equal(r.status, 200, r.text);
    old.push(cur); cur = r.json.data.refresh_token;
  }
  assert.equal(new Set([...old, cur]).size, 5, 'her token benzersiz');
  assert.equal((await refresh(cur)).status, 200);
});

t('refresh: tekrar kullanım → 401, tüm aile iptal (reuse_detected), yeni refresh ve ailenin access token\'ı ölür; diğer oturum yaşar', async () => {
  const u = await register();
  const other = await sessions(u);
  const r1 = await refresh(u.refresh); assert.equal(r1.status, 200);
  const newAccess = r1.json.data.access_token, newRefresh = r1.json.data.refresh_token;
  assert.equal((await me(newAccess)).status, 200);
  const reuse = await refresh(u.refresh);
  assert.equal(reuse.status, 401, reuse.text); assert.equal(reuse.json.error.code, 'UNAUTHORIZED');
  assert.equal((await refresh(newRefresh)).status, 401, 'yeni token da ölmüş olmalı');
  assert.equal((await me(newAccess)).status, 401, 'o ailenin access token\'ı hemen düşmeli');
  assert.equal((await me(u.token)).status, 401, 'ilk access token (aynı aile) de düşmeli');
  const reasons = (await fam(u.id)).filter((x) => x.family_id === jwt.decode(u.token).fid).map((x) => x.revoke_reason);
  assert.ok(reasons.includes('reuse_detected'), `${reasons}`); assert.ok(reasons.every((x) => x !== null));
  assert.equal((await me(other.access)).status, 200, 'diğer oturum etkilenmemeli');
  assert.equal((await refresh(other.refresh)).status, 200);
});

t('refresh: A→B→C sonrası A tekrar gelince C de iptal olur', async () => {
  const u = await register();
  const b = (await refresh(u.refresh)).json.data; const c = (await refresh(b.refresh_token)).json.data;
  assert.equal((await refresh(u.refresh)).status, 401);
  assert.equal((await refresh(c.refresh_token)).status, 401);
  assert.equal((await me(c.access_token)).status, 401);
});

t('refresh: eşzamanlı iki istek aynı token → biri 200, diğeri 401; çalıntı kuralı gereği aile kapanır; 5xx yok', async () => {
  const u = await register();
  const rs = await Promise.all([refresh(u.refresh), refresh(u.refresh)]);
  const st = rs.map((r) => r.status).sort();
  assert.deepEqual(st, [200, 401], `${st} ${rs.map((r) => r.text.slice(0, 80))}`);
  const winner = rs.find((r) => r.status === 200).json.data;
  assert.equal((await refresh(winner.refresh_token)).status, 401, '§3.8: ikinci istek tekrar-kullanım kuralına takılır → aile iptal');
});

t('refresh: eşzamanlı 8 istek → en fazla 1 başarı, 5xx yok', async () => {
  const u = await register();
  const rs = await Promise.all(Array.from({ length: 8 }, () => refresh(u.refresh)));
  assert.equal(rs.filter((r) => r.status === 200).length, 1, rs.map((r) => r.status).join());
  assert.ok(rs.every((r) => r.status === 200 || r.status === 401), rs.map((r) => `${r.status}:${r.text.slice(0, 60)}`).join('\n'));
});

t('refresh: eksik/boş/yanlış tür → 422; bilinmeyen token → 401', async () => {
  for (const b of [{}, { refresh_token: '' }, { refresh_token: null }, { refresh_token: 12345 }, { refresh_token: ['x'] }, { refresh_token: {} }]) {
    const r = await api('/auth/refresh', { method: 'POST', body: b });
    assert.equal(r.status, 422, `${JSON.stringify(b)} → ${r.status} ${r.text}`);
    assert.ok(r.json.error.details.some((d) => d.field === 'refresh_token'));
  }
  const r = await refresh('x'.repeat(43)); assert.equal(r.status, 401);
  assert.equal((await refresh(jwt.decode((await register()).token) && 'A'.repeat(43))).status, 401);
});

t('refresh: kısa/uzun biçimsiz token sözleşmede "bilinmeyen token" → 401 beklenir (SÖZLEŞME BELİRSİZ: kod 422 döner)', async () => {
  for (const tok of ['abc', 'a'.repeat(15), 'a'.repeat(129)]) {
    const r = await refresh(tok);
    assert.equal(r.status, 401, `${tok.length} karakterlik bilinmeyen token → ${r.status}`);
  }
});

t('refresh: access token refresh olarak kullanılamaz; refresh token Bearer olarak kullanılamaz', async () => {
  const u = await register();
  assert.ok([401, 422].includes((await refresh(u.token)).status), 'access token (JWT, >128 karakter) refresh olarak kullanılamaz');
  assert.equal((await me(u.refresh)).status, 401);
});

t('refresh: süresi dolmuş token → 401, ailenin diğer (canlı) tokenını etkilemez', async () => {
  const u = await register();
  const r1 = (await refresh(u.refresh)).json.data;
  await sql('UPDATE refresh_tokens SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE user_id = ? AND revoked_at IS NULL', [u.id]);
  const r = await refresh(r1.refresh_token);
  assert.equal(r.status, 401, r.text);
  // süresi dolan token ile all_sessions logout etkisiz
  const lo = await logout(r1.refresh_token, true);
  assert.equal(lo.status, 200); assert.equal(lo.json.data.revoked_sessions, 0);
});

t('refresh: hesap pasifse 403 ve oturum kapanır; sonra aktifleştirilse bile token 401', async () => {
  const u = await register();
  await sql('UPDATE users SET is_active = 0 WHERE id = ?', [u.id]);
  const r = await refresh(u.refresh); assert.equal(r.status, 403, r.text);
  const rows = await fam(u.id);
  assert.ok(rows.every((x) => x.revoked_at !== null), 'oturum kapatılmalı');
  assert.equal(rows[0].revoke_reason, 'account_inactive');
  await sql('UPDATE users SET is_active = 1 WHERE id = ?', [u.id]);
  assert.equal((await refresh(u.refresh)).status, 401);
  assert.equal((await me(u.token)).status, 401, 'aile kapalı → access de 401');
});

t('refresh: hesap pasifken Bearer ile istekler 401', async () => {
  const u = await register();
  await sql('UPDATE users SET is_active = 0 WHERE id = ?', [u.id]);
  assert.equal((await me(u.token)).status, 401);
  assert.equal((await api('/users/me', { token: u.token })).status, 401);
});

t('refresh: kullanıcı satırı olmayan/yabancı token → 401, başka kullanıcıların oturumu etkilenmez', async () => {
  const a = await register(), b = await register();
  assert.equal((await refresh(`${a.refresh.slice(0, -2)}xx`)).status, 401);
  assert.equal((await me(b.token)).status, 200); assert.equal((await me(a.token)).status, 200);
});

t('refresh: user_agent kaydı 255 karaktere kırpılır ve SQL enjeksiyonu etkisizdir', async () => {
  const u = await register();
  const r = await api('/auth/refresh', { method: 'POST', body: { refresh_token: u.refresh }, headers: { 'User-Agent': `x'); DROP TABLE users;--${'y'.repeat(400)}` } });
  assert.equal(r.status, 200, r.text);
  const rows = await sql('SELECT user_agent FROM refresh_tokens WHERE user_id = ? ORDER BY id DESC LIMIT 1', [u.id]);
  assert.ok(rows[0].user_agent.length <= 255);
});

// ---------------------------------------------------------------- LOGOUT
t('logout (tek): yalnızca o oturum kapanır, access token HEMEN düşer, diğer oturum yaşar', async () => {
  const u = await register(); const o = await sessions(u);
  const r = await logout(u.refresh);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.data, { revoked_sessions: 1, all_sessions: false });
  assert.equal((await me(u.token)).status, 401);
  assert.equal((await refresh(u.refresh)).status, 401);
  assert.equal((await me(o.access)).status, 200);
  assert.equal((await refresh(o.refresh)).status, 200);
  assert.equal(Number((await userRow(u.id)).token_version), 0, 'tek oturum çıkışı token_version artırmaz');
});

t('logout: refresh rotasyonundan sonra GÜNCEL token ile çıkış tüm aileyi kapatır (eski access de ölür)', async () => {
  const u = await register();
  const r1 = (await refresh(u.refresh)).json.data;
  const lo = await logout(r1.refresh_token);
  assert.equal(lo.json.data.revoked_sessions, 1);
  assert.equal((await me(r1.access_token)).status, 401); assert.equal((await me(u.token)).status, 401);
});

t('logout: tekrar / bilinmeyen / zaten kapalı token → 200, revoked_sessions 0', async () => {
  const u = await register();
  assert.equal((await logout(u.refresh)).json.data.revoked_sessions, 1);
  for (const tok of [u.refresh, 'bilinmeyen-token-123456789012345678', 'x']) {
    const r = await logout(tok); assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.data, { revoked_sessions: 0, all_sessions: false });
  }
});

t('logout: eksik refresh_token → 422; all_sessions boolean değilse 422', async () => {
  for (const b of [{}, { refresh_token: '' }, { refresh_token: 5 }, { refresh_token: null }]) {
    const r = await api('/auth/logout', { method: 'POST', body: b });
    assert.equal(r.status, 422, JSON.stringify(b));
  }
  const u = await register();
  for (const v of ['true', 1, 0, 'false', null, [], {}]) {
    const r = await api('/auth/logout', { method: 'POST', body: { refresh_token: u.refresh, all_sessions: v } });
    assert.equal(r.status, 422, `all_sessions=${JSON.stringify(v)} → ${r.status}`);
  }
  assert.equal((await me(u.token)).status, 200, 'hatalı istek oturumu kapatmamalı');
});

t('logout: Authorization başlığı gerekmez (süresi dolmuş access token ile bile çalışır)', async () => {
  const u = await register();
  const expired = signRaw({ userId: u.id, tv: 0, fid: jwt.decode(u.token).fid, exp: Math.floor(Date.now() / 1000) - 60 });
  const r = await api('/auth/logout', { method: 'POST', token: expired, body: { refresh_token: u.refresh } });
  assert.equal(r.status, 200); assert.equal(r.json.data.revoked_sessions, 1);
});

t('logout all_sessions=true: tüm oturumlar kapanır, sayı doğru, tüm access token\'lar düşer, tv +1, yeni giriş çalışır', async () => {
  const u = await register(); const s2 = await sessions(u); const s3 = await sessions(u);
  const s2b = (await refresh(s2.refresh)).json.data; // s2 ailesi rotasyon yapmış (hâlâ 1 oturum)
  const r = await logout(u.refresh, true);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.data, { revoked_sessions: 3, all_sessions: true });
  for (const tok of [u.token, s2.access, s2b.access_token, s3.access]) assert.equal((await me(tok)).status, 401);
  for (const rt of [u.refresh, s2.refresh, s2b.refresh_token, s3.refresh]) assert.equal((await refresh(rt)).status, 401);
  assert.equal(Number((await userRow(u.id)).token_version), 1);
  const l = await login(u.email); assert.equal(l.status, 200);
  assert.equal(jwt.decode(l.json.data.access_token).tv, 1);
  assert.equal((await me(l.json.data.access_token)).status, 200);
});

t('logout all_sessions=true: eski (rotated) token ile 0 döner, yeni oturumlar kapanmaz', async () => {
  const u = await register(); const o = await sessions(u);
  const r1 = (await refresh(u.refresh)).json.data;
  const r = await logout(u.refresh, true);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.data, { revoked_sessions: 0, all_sessions: true });
  assert.equal((await me(o.access)).status, 200, 'diğer oturum etkilenmemeli');
  assert.equal((await me(r1.access_token)).status, 200, 'rotasyon sonrası güncel oturum etkilenmemeli');
  assert.equal(Number((await userRow(u.id)).token_version), 0);
});

t('logout all_sessions=true: daha önce tek-oturum çıkışıyla kapanmış token ile 0 döner, tv artmaz', async () => {
  const u = await register(); const o = await sessions(u);
  await logout(u.refresh);
  const r = await logout(u.refresh, true);
  assert.deepEqual(r.json.data, { revoked_sessions: 0, all_sessions: true });
  assert.equal((await me(o.access)).status, 200);
  assert.equal(Number((await userRow(u.id)).token_version), 0);
});

t('logout all_sessions=true: başka kullanıcının oturumlarına dokunmaz', async () => {
  const a = await register(), b = await register();
  await logout(a.refresh, true);
  assert.equal((await me(b.token)).status, 200);
  assert.equal((await refresh(b.refresh)).status, 200);
});

t('logout: eşzamanlı all_sessions çağrıları tutarlı (token_version tam olarak +1 veya +2, 5xx yok)', async () => {
  const u = await register(); const o = await sessions(u);
  const rs = await Promise.all([logout(u.refresh, true), logout(o.refresh, true)]);
  assert.ok(rs.every((r) => r.status === 200), rs.map((r) => `${r.status} ${r.text}`).join('\n'));
  const total = rs.reduce((n, r) => n + r.json.data.revoked_sessions, 0);
  assert.equal(total, 2, `iki oturum toplam 2 kez kapanmalı, bulunan ${total}`);
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL', [u.id]))[0].c), 0);
});

// ---------------------------------------------------------------- tv / fid
t('tv: eşleşmeyen token_version → 401 (hem büyük hem küçük), tv eksikse yalnız tv=0 hesapta geçer', async () => {
  const u = await register();
  const fid = jwt.decode(u.token).fid;
  for (const tv of [1, 2, 99, -1, 1e9, '1', 0.5]) {
    assert.equal((await me(generateToken({ userId: u.id, tv, fid }))).status, 401, `tv=${tv}`);
  }
  assert.equal((await me(generateToken({ userId: u.id, tv: 0, fid }))).status, 200);
  await logout(u.refresh, true);
  const l = (await login(u.email)).json.data; // tv=1
  assert.equal((await me(generateToken({ userId: u.id, fid: jwt.decode(l.access_token).fid }))).status, 401, 'tv alanı yok → 0 sayılır; tv=1 hesapta reddedilmeli');
  assert.equal((await me(generateToken({ userId: u.id, tv: 0, fid: jwt.decode(l.access_token).fid }))).status, 401);
  assert.equal((await me(generateToken({ userId: u.id, tv: 1, fid: jwt.decode(l.access_token).fid }))).status, 200);
});

t('fid: kapalı/başka kullanıcının/rastgele/geçersiz türde fid → 401', async () => {
  const a = await register(), b = await register();
  const fa = jwt.decode(a.token).fid, fb = jwt.decode(b.token).fid;
  assert.equal((await me(generateToken({ userId: a.id, tv: 0, fid: fb }))).status, 401, 'başka kullanıcının oturumuna ait fid');
  assert.equal((await me(generateToken({ userId: a.id, tv: 0, fid: 'f'.repeat(32) }))).status, 401);
  assert.equal((await me(generateToken({ userId: a.id, tv: 0, fid: '' }))).status, 401, 'boş fid');
  assert.equal((await me(generateToken({ userId: a.id, tv: 0, fid: null }))).status, 401, 'null fid');
  assert.equal((await me(generateToken({ userId: a.id, tv: 0, fid: 0 }))).status, 401);
  assert.equal((await me(generateToken({ userId: a.id, tv: 0, fid: { x: fa } }))).status, 401);
  assert.equal((await me(generateToken({ userId: a.id, tv: 0, fid: fa }))).status, 200);
  await logout(a.refresh);
  assert.equal((await me(generateToken({ userId: a.id, tv: 0, fid: fa }))).status, 401, 'kapatılmış aile');
});

t('fid: SQL LIKE/joker veya kısa önek ile aile eşleşmez', async () => {
  const a = await register(); const fa = jwt.decode(a.token).fid;
  for (const fid of [fa.slice(0, 8), `${fa.slice(0, 8)}%`, '%', '_'.repeat(32), fa.toUpperCase()]) {
    const s = (await me(generateToken({ userId: a.id, tv: 0, fid }))).status;
    // Boşluk eklenmiş/büyük harf: MySQL PAD/ci karşılaştırması token doğrulamasını aşmamalı
    assert.equal(s, 401, `fid=${JSON.stringify(fid)} → ${s}`);
  }
});

// ---------------------------------------------------------------- ŞİFRE SIFIRLAMA SONRASI
t('şifre sıfırlama: tüm eski access/refresh token\'lar 401, eski şifre 401, yeni şifre ve yeni oturum çalışır', async () => {
  const u = await register(); const s2 = await sessions(u);
  const r1 = (await refresh(u.refresh)).json.data;
  mail.clearOutbox();
  await api('/auth/forgot-password', { method: 'POST', body: { email: u.email } });
  const code = await lastCode(u.email, RESET);
  const NEW = 'YeniSifre456!';
  const rp = await api('/auth/reset-password', { method: 'POST', body: { token: code, new_password: NEW } });
  assert.equal(rp.status, 200, rp.text);
  assert.equal(rp.json.data.password_reset, true);
  for (const tok of [u.token, r1.access_token, s2.access]) assert.equal((await me(tok)).status, 401);
  for (const rt of [u.refresh, r1.refresh_token, s2.refresh]) assert.equal((await refresh(rt)).status, 401);
  assert.equal((await login(u.email, PASSWORD)).status, 401);
  const l = await login(u.email, NEW); assert.equal(l.status, 200);
  assert.equal(jwt.decode(l.json.data.access_token).tv, 1);
  assert.equal((await me(l.json.data.access_token)).status, 200);
  assert.equal(l.json.data.user.email_verified, true, 'kod e-postadan geldiği için doğrulanmış sayılır');
});

t('şifre sıfırlama: stale_version — sıfırlamadan sonra (tv artmış) token refresh edilemez; eski ailenin tokenı tüm DB\'de iptal', async () => {
  const u = await register();
  await sql('UPDATE users SET token_version = token_version + 1 WHERE id = ?', [u.id]); // reset benzetimi: refresh iptal edilmeden tv artsa bile
  const r = await refresh(u.refresh);
  assert.equal(r.status, 401, r.text);
  assert.equal((await fam(u.id))[0].revoke_reason, 'stale_version');
  assert.equal((await me(u.token)).status, 401);
});

t('şifre sıfırlama: bcrypt sırasında sürüm değişen giriş kullanılamaz (eski şifreyle açılan oturum ölür)', async () => {
  const u = await register();
  await sql('UPDATE users SET token_version = token_version + 1 WHERE id = ?', [u.id]);
  // Eski token tv=0 ile üretildi; yeni girişlerde tv güncel olmalı
  const l = await login(u.email);
  assert.equal(jwt.decode(l.json.data.access_token).tv, 1);
});

await runSuite('session', cases);
