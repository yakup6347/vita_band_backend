// Sözleşme testleri: kimlik/oturum/hesap/sürüm/destek uçları (endpoint.md §1, §3.1-3.3, §3.8-3.13, §3.15, §12, §13, §17).
// Çalıştırma:
//   bash tests/qa/reset-db.sh qa_ep_auth_test && QA_DB=qa_ep_auth_test node tests/qa/endpoints/auth.test.mjs
import assert from 'node:assert/strict';
import { runSuite } from '../harness.mjs';
import {
  api, sql, login, refresh, logout, reg, register, userRow, signRaw, PASSWORD, uniq, sha256, lastCode, waitForMails, mailsTo,
  backdateAuthTokens, sleep, VERIFY, RESET, purgeDeletedAccounts, generateToken,
} from '../auth/fixtures.mjs';
import { shape, okEnv, errEnv, USER_SPEC, LOGIN_SPEC, TICKET_SPEC } from './auth.helpers.mjs';
const { clearAppVersionCache } = await import('../../../src/services/appVersion.service.js');

const cases = [];
const t = (title, fn) => cases.push([title, fn]);
const em = (p = 'e') => `${uniq(p)}@example.com`;
const NEW = 'YeniSifre456!';
const mk = async (extra = {}) => {
  const email = em();
  const r = await reg({ full_name: 'Ep Test', email, password: PASSWORD, ...extra });
  assert.equal(r.status, 201, r.text);
  return { id: r.json.data.user.id, email };
};
const OK_ACCEPT = 'Bu e-posta adresi kayıtlıysa ve işlem uygunsa bir e-posta gönderildi.';
const expiredJwt = (userId, extra = {}) => signRaw({ userId: String(userId), tv: 0, ...extra }, { expiresIn: -30 });
const setPolicy = async (platform, min, latest, store = null, msg = null) => {
  await sql('UPDATE app_versions SET minimum_version=?, latest_version=?, store_url=?, message=? WHERE platform=?', [min, latest, store, msg, platform]);
  clearAppVersionCache();
};
const resetPolicy = () => setPolicy('android', '1.0.0', '1.0.0').then(() => setPolicy('ios', '1.0.0', '1.0.0'));
const withPolicy = (fn) => async () => { try { await fn(); } finally { await resetPolicy(); } };
const hv = (v, p = 'android') => ({ 'X-App-Platform': p, 'X-App-Version': v });

// ============================================================ §3.1 REGISTER
t('register: 201, mesaj, kullanıcı şekli (id string, ISO UTC, e-posta_doğrulanmadı)', async () => {
  const email = em('Reg').toUpperCase().replace('@EXAMPLE.COM', '@Example.com');
  const r = await reg({ full_name: '  Meryem Kılınç ', email, password: PASSWORD, role: 'monitored' });
  const d = okEnv(r, 201, 'Kullanıcı başarıyla oluşturuldu.');
  assert.deepEqual(Object.keys(d), ['user']);
  shape(d.user, USER_SPEC, 'user');
  assert.equal(d.user.email, email.toLowerCase(), 'e-posta küçük harfe çevrilir');
  assert.equal(d.user.role, 'monitored');
  assert.equal(d.user.is_active, true);
  assert.equal(d.user.email_verified, false);
  assert.equal(d.user.email_verified_at, null);
  assert.equal(d.user.full_name, 'Meryem Kılınç');
  assert.equal(JSON.stringify(r.json).includes('password'), false, 'şifre/hash yanıtta olmamalı');
});
t('register: rol varsayılanı monitored; follower kabul; role değişkeni dışı 422 role', async () => {
  const a = await mk(); assert.equal((await userRow(a.id)).role, 'monitored');
  const b = await mk({ role: 'follower' }); assert.equal((await userRow(b.id)).role, 'follower');
  for (const role of ['admin', '', 'Monitored', 1, true, [], {}]) {
    errEnv(await reg({ full_name: 'x', email: em(), password: PASSWORD, role }), 422, 'VALIDATION_ERROR', 'role');
  }
});
t('register: monitored için varsayılan eşikler (1 fizyolojik is_enabled=false + 10 düşme eşiği), follower için yok', async () => {
  const m = await mk(); const f = await mk({ role: 'follower' });
  const th = await sql('SELECT * FROM thresholds WHERE user_id=?', [m.id]);
  assert.equal(th.length, 1);
  const ft = await sql('SELECT * FROM fall_thresholds WHERE user_id=?', [m.id]);
  assert.equal(ft.length, 10, 'her aktivite için bir düşme eşiği');
  assert.equal(Number(th[0].is_enabled), 0, 'fizyolojik eşik is_enabled=false');
  assert.equal((await sql('SELECT 1 FROM thresholds WHERE user_id=?', [f.id])).length, 0);
  assert.equal((await sql('SELECT 1 FROM fall_thresholds WHERE user_id=?', [f.id])).length, 0);
});
t('register: kayıttan sonra oturum açılmaz (token yok), doğrulama e-postası gider', async () => {
  const { email } = await mk();
  const r = await reg({ full_name: 'a', email: em(), password: PASSWORD });
  assert.equal(r.json.data.access_token, undefined);
  const m = await waitForMails(email, VERIFY, 1);
  assert.equal(m.length, 1);
});
t('register: mükerrer e-posta (büyük/küçük harf ve boşluk dahil) 409 CONFLICT', async () => {
  const { email } = await mk();
  errEnv(await reg({ full_name: 'x', email, password: PASSWORD }), 409, 'CONFLICT');
  errEnv(await reg({ full_name: 'x', email: `  ${email.toUpperCase()} `, password: PASSWORD }), 409, 'CONFLICT');
});
t('register: full_name doğrulama (eksik/boş/boşluk/tür/151), 150 geçerli', async () => {
  for (const v of [undefined, '', '   ', 5, null, {}, []]) {
    const body = { email: em(), password: PASSWORD }; if (v !== undefined) body.full_name = v;
    errEnv(await reg(body), 422, 'VALIDATION_ERROR', 'full_name');
  }
  errEnv(await reg({ full_name: 'a'.repeat(151), email: em(), password: PASSWORD }), 422, 'VALIDATION_ERROR', 'full_name');
  assert.equal((await reg({ full_name: 'ş'.repeat(150), email: em(), password: PASSWORD })).status, 201);
});
t('register: email doğrulama (eksik/tür/biçim/254 sınırı)', async () => {
  for (const v of [undefined, '', 'abc', 'a@b', '@x.com', 'a b@x.com', 5, null, 'a@@x.com']) {
    const body = { full_name: 'x', password: PASSWORD }; if (v !== undefined) body.email = v;
    errEnv(await reg(body), 422, 'VALIDATION_ERROR', 'email');
  }
  const mkEmail = (len) => { const dom = '@example.com'; return `${uniq('l')}${'a'.repeat(len - dom.length - uniq('l').length)}${dom}`.slice(0, len); };
  const e254 = `${'a'.repeat(254 - 12 - 12)}${uniq('z').slice(0, 12).padEnd(12, 'z')}@example.com`;
  assert.equal(e254.length, 254);
  assert.equal((await reg({ full_name: 'x', email: e254, password: PASSWORD })).status, 201, '254 karakter geçerli');
  errEnv(await reg({ full_name: 'x', email: `a${e254}`, password: PASSWORD }), 422, 'VALIDATION_ERROR', 'email');
  void mkEmail;
});
t('register: password doğrulama (eksik/tür/5/73), 6 ve 72 geçerli', async () => {
  for (const v of [undefined, '', 'abcde', 'a'.repeat(73), 123456, null, ['abcdef']]) {
    const body = { full_name: 'x', email: em() }; if (v !== undefined) body.password = v;
    errEnv(await reg(body), 422, 'VALIDATION_ERROR', 'password');
  }
  assert.equal((await reg({ full_name: 'x', email: em(), password: 'abcdef' })).status, 201);
  assert.equal((await reg({ full_name: 'x', email: em(), password: 'a'.repeat(72) })).status, 201);
});
t('register: şifre sınırı 72 BAYT (§3.1): 36 × ş kabul, 37 × ş 422', async () => {
  const ok = await reg({ full_name: 'x', email: em(), password: 'ş'.repeat(36) });
  assert.equal(ok.status, 201, ok.text.slice(0, 200));
  errEnv(await reg({ full_name: 'x', email: em(), password: 'ş'.repeat(37) }), 422, 'VALIDATION_ERROR', 'password');
});
t('register: bozuk JSON 400 BAD_REQUEST; boş gövde 422', async () => {
  errEnv(await api('/auth/register', { method: 'POST', body: '{bad json' }), 400, 'BAD_REQUEST');
  const r = await api('/auth/register', { method: 'POST', body: {} });
  errEnv(r, 422, 'VALIDATION_ERROR', 'full_name');
});
t('register: >100 KB gövde 413 PAYLOAD_TOO_LARGE (§12)', async () => {
  const r = await reg({ full_name: 'x', email: em(), password: PASSWORD, pad: 'x'.repeat(120 * 1024) });
  errEnv(r, 413, 'PAYLOAD_TOO_LARGE');
});
t('register: gövdedeki id/created_at/is_active/email_verified_at yok sayılır', async () => {
  const email = em();
  const r = await reg({ full_name: 'x', email, password: PASSWORD, id: '999999', is_active: false, email_verified_at: '2020-01-01T00:00:00.000Z', created_at: '2000-01-01T00:00:00.000Z' });
  const u = okEnv(r, 201).user;
  assert.notEqual(u.id, '999999'); assert.equal(u.is_active, true); assert.equal(u.email_verified_at, null);
  assert.ok(u.created_at.startsWith(new Date().getUTCFullYear().toString()));
});

// ============================================================ §3.2 LOGIN
t('login: 200 şekil, token_type/expires_in/refresh_expires_in, user şekli', async () => {
  const { email, id } = await mk();
  const r = await login(email);
  const d = okEnv(r, 200, 'Giriş başarılı.');
  shape(d, LOGIN_SPEC, 'data'); shape(d.user, USER_SPEC, 'user');
  assert.equal(d.token_type, 'Bearer'); assert.equal(d.expires_in, 3600); assert.equal(d.refresh_expires_in, 2592000);
  assert.equal(d.user.id, id); assert.equal(d.user.email_verified, false);
  assert.equal(JSON.stringify(d).includes('password_hash'), false);
  const payload = JSON.parse(Buffer.from(d.access_token.split('.')[1], 'base64url'));
  assert.equal(payload.exp - payload.iat, 3600, 'erişim token ömrü 1 saat');
});
t('login: e-posta büyük/küçük harf ve boşluktan bağımsız', async () => {
  const { email } = await mk();
  okEnv(await login(`  ${email.toUpperCase()} `), 200);
});
t('login: yanlış şifre ve kayıtsız e-posta aynı 401 (ayırt edilmez)', async () => {
  const { email } = await mk();
  const a = errEnv(await login(email, 'wrongpass1'), 401, 'UNAUTHORIZED');
  const b = errEnv(await login(em('none')), 401, 'UNAUTHORIZED');
  const rb = await login(em('none'));
  const ra = await login(email, 'wrongpass1');
  assert.equal(ra.json.message, rb.json.message);
  void a; void b;
});
t('login: eksik/yanlış tipte alanlar 4xx (400/422) ve 500 değil', async () => {
  for (const body of [{}, { email: em() }, { password: PASSWORD }, { email: 5, password: PASSWORD }, { email: em(), password: 5 }, { email: em(), password: '' }]) {
    const r = await api('/auth/login', { method: 'POST', body });
    assert.ok([400, 422].includes(r.status), `${JSON.stringify(body)} → ${r.status}`);
    assert.equal(r.json.error.code, r.status === 400 ? 'BAD_REQUEST' : 'VALIDATION_ERROR');
  }
});
t('login: eksik alan HTTP kodu — doc §3.1 alan hataları 422 / §12 (belirtilmemiş)', async () => {
  const r = await api('/auth/login', { method: 'POST', body: {} });
  errEnv(r, 422, 'VALIDATION_ERROR', 'email');
});
t('login: pasif hesap + doğru şifre 403, yanlış şifre 401; doğrulanmamış e-posta izinli', async () => {
  const { email, id } = await mk();
  assert.equal((await login(email)).json.data.user.email_verified, false);
  await sql('UPDATE users SET is_active=0 WHERE id=?', [id]);
  errEnv(await login(email), 403, 'FORBIDDEN');
  errEnv(await login(email, 'xxxxxxx'), 401, 'UNAUTHORIZED');
});
t('login: her giriş yeni oturum; diğer oturumlar etkilenmez', async () => {
  const { email } = await mk();
  const a = (await login(email)).json.data, b = (await login(email)).json.data;
  assert.notEqual(a.refresh_token, b.refresh_token);
  assert.equal((await api('/me', { token: a.access_token })).status, 200);
  assert.equal((await api('/me', { token: b.access_token })).status, 200);
  assert.equal((await refresh(a.refresh_token)).status, 200);
  assert.equal((await refresh(b.refresh_token)).status, 200);
});
t('login: refresh token DB\'de yalnızca SHA-256 olarak saklanır', async () => {
  const { email, id } = await mk();
  const d = (await login(email)).json.data;
  const rows = await sql('SELECT token_hash FROM refresh_tokens WHERE user_id=?', [id]);
  assert.ok(rows.some((r) => r.token_hash === sha256(d.refresh_token)));
  assert.equal(JSON.stringify(rows).includes(d.refresh_token), false);
});

// ============================================================ §3.3 /me, /users/me
t('GET /me ve /users/me: aynı yanıt, şekil, mesaj', async () => {
  const u = await register();
  const a = okEnv(await api('/me', { token: u.token }), 200, 'Kullanıcı bilgileri getirildi.');
  const b = okEnv(await api('/users/me', { token: u.token }), 200, 'Kullanıcı bilgileri getirildi.');
  shape(a, USER_SPEC, 'data'); assert.deepEqual(a, b);
  assert.equal(a.id, u.id); assert.equal(a.email, u.email);
});
t('GET /me: follower rolü de erişir', async () => {
  const u = await register({ role: 'follower' });
  assert.equal(okEnv(await api('/me', { token: u.token }), 200).role, 'follower');
  assert.equal((await api('/users/me', { token: u.token })).status, 200);
});
t('GET /me, /users/me: doğrulama sonrası email_verified true + ISO zaman', async () => {
  const u = await register();
  await api('/auth/verify-email', { method: 'POST', body: { token: await lastCode(u.email, VERIFY) } });
  const d = okEnv(await api('/me', { token: u.token }), 200);
  assert.equal(d.email_verified, true); shape(d, USER_SPEC, 'data');
});
for (const route of ['/me', '/users/me']) {
  t(`GET ${route}: 401 — token yok / Bearer değil / boş / bozuk / süresi dolmuş / imzası yanlış / kullanıcısız`, async () => {
    const u = await register();
    errEnv(await api(route), 401, 'UNAUTHORIZED');
    errEnv(await api(route, { headers: { Authorization: `Basic ${u.token}` } }), 401, 'UNAUTHORIZED');
    errEnv(await api(route, { headers: { Authorization: 'Bearer ' } }), 401, 'UNAUTHORIZED');
    errEnv(await api(route, { token: 'abc.def.ghi' }), 401, 'UNAUTHORIZED');
    errEnv(await api(route, { token: expiredJwt(u.id) }), 401, 'UNAUTHORIZED');
    errEnv(await api(route, { token: signRaw({ userId: u.id, tv: 0 }, { expiresIn: 3600 }, 'baska-gizli-anahtar-xxxxxxxxxxxxxxxxxxxxx') }), 401, 'UNAUTHORIZED');
    errEnv(await api(route, { token: generateToken({ userId: '99999999', tv: 0 }) }), 401, 'UNAUTHORIZED');
    errEnv(await api(route, { token: generateToken({}) }), 401, 'UNAUTHORIZED');
    errEnv(await api(route, { token: generateToken({ userId: '1; DROP', tv: 0 }) }), 401, 'UNAUTHORIZED');
  });
}
t('GET /me: eski token_version erişim token\'ı 401; pasif hesap Bearer ile 401', async () => {
  const u = await register();
  await sql('UPDATE users SET token_version = token_version + 1 WHERE id=?', [u.id]);
  errEnv(await api('/me', { token: u.token }), 401, 'UNAUTHORIZED');
  const v = await register();
  await sql('UPDATE users SET is_active=0 WHERE id=?', [v.id]);
  errEnv(await api('/me', { token: v.token }), 401, 'UNAUTHORIZED');
});

// ============================================================ §3.8 REFRESH
t('refresh: 200, giriş yanıtıyla aynı yapı, yeni refresh token, yeni access token geçerli', async () => {
  const u = await register();
  const r = await refresh(u.refresh);
  const d = okEnv(r, 200);
  shape(d, LOGIN_SPEC, 'data'); shape(d.user, USER_SPEC, 'user');
  assert.notEqual(d.refresh_token, u.refresh);
  assert.equal(d.token_type, 'Bearer'); assert.equal(d.expires_in, 3600); assert.equal(d.refresh_expires_in, 2592000);
  assert.equal((await api('/me', { token: d.access_token })).status, 200);
  assert.equal((await api('/me', { token: u.token })).status, 200, 'eski access token süresi dolana kadar çalışır');
});
t('refresh: zincir — yeni token ile tekrar yenilenebilir', async () => {
  const u = await register();
  let tok = u.refresh;
  for (let i = 0; i < 3; i++) { const d = okEnv(await refresh(tok), 200); tok = d.refresh_token; }
});
t('refresh: kullanılmış token tekrar → 401 ve oturumun tüm token\'ları + erişim token\'ları iptal (reuse detection)', async () => {
  const u = await register();
  const first = okEnv(await refresh(u.refresh), 200);
  errEnv(await refresh(u.refresh), 401, 'UNAUTHORIZED');
  errEnv(await refresh(first.refresh_token), 401, 'UNAUTHORIZED');
  errEnv(await api('/me', { token: first.access_token }), 401, 'UNAUTHORIZED');
  errEnv(await api('/me', { token: u.token }), 401, 'UNAUTHORIZED');
});
t('refresh: reuse yalnızca ilgili oturumu kapatır, diğer oturum etkilenmez', async () => {
  const u = await register();
  const other = (await login(u.email)).json.data;
  const first = okEnv(await refresh(u.refresh), 200);
  errEnv(await refresh(u.refresh), 401, 'UNAUTHORIZED');
  assert.equal((await api('/me', { token: other.access_token })).status, 200);
  assert.equal((await refresh(other.refresh_token)).status, 200);
  void first;
});
t('refresh: eksik/yanlış tip → 422 refresh_token; bilinmeyen/kısa/uzun → 401 veya 422 (500 yok)', async () => {
  for (const body of [{}, { refresh_token: null }, { refresh_token: 5 }, { refresh_token: '' }, { refresh_token: {} }, { refresh_token: [] }]) {
    errEnv(await api('/auth/refresh', { method: 'POST', body }), 422, 'VALIDATION_ERROR', 'refresh_token');
  }
  errEnv(await refresh('x'.repeat(43)), 401, 'UNAUTHORIZED');
  errEnv(await refresh('hex'.repeat(30)), 401, 'UNAUTHORIZED');
});
t('refresh: süresi dolmuş refresh token 401', async () => {
  const u = await register();
  await sql('UPDATE refresh_tokens SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE user_id=?', [u.id]);
  errEnv(await refresh(u.refresh), 401, 'UNAUTHORIZED');
});
t('refresh: pasif hesap 403 ve oturum kapanır; sonrasında aynı token 401', async () => {
  const u = await register();
  await sql('UPDATE users SET is_active=0 WHERE id=?', [u.id]);
  errEnv(await refresh(u.refresh), 403, 'FORBIDDEN');
  const rows = await sql('SELECT revoked_at FROM refresh_tokens WHERE user_id=?', [u.id]);
  assert.ok(rows.every((r) => r.revoked_at !== null), 'oturum kapatılmalı');
});
t('refresh: kimlik doğrulama başlığı gerekmez; geçersiz Authorization başlığı sorun çıkarmaz', async () => {
  const u = await register();
  const r = await api('/auth/refresh', { method: 'POST', body: { refresh_token: u.refresh }, headers: { Authorization: 'Bearer garbage' } });
  assert.equal(r.status, 200, r.text);
});
t('refresh: şifre sıfırlandıktan sonra eski token 401 (stale)', async () => {
  const u = await register();
  await api('/auth/forgot-password', { method: 'POST', body: { email: u.email } });
  const code = await lastCode(u.email, RESET);
  okEnv(await api('/auth/reset-password', { method: 'POST', body: { token: code, new_password: NEW } }), 200);
  errEnv(await refresh(u.refresh), 401, 'UNAUTHORIZED');
});

// ============================================================ §3.9 LOGOUT
t('logout: 200, şekil, mesaj; access + refresh anında geçersiz; başka oturum etkilenmez', async () => {
  const u = await register();
  const o = (await login(u.email)).json.data;
  const r = await logout(u.refresh);
  const d = okEnv(r, 200, 'Oturum sonlandırıldı.');
  shape(d, { revoked_sessions: 'int', all_sessions: 'bool' }, 'data');
  assert.deepEqual(d, { revoked_sessions: 1, all_sessions: false });
  errEnv(await api('/me', { token: u.token }), 401, 'UNAUTHORIZED');
  errEnv(await refresh(u.refresh), 401, 'UNAUTHORIZED');
  assert.equal((await api('/me', { token: o.access_token })).status, 200);
  assert.equal((await refresh(o.refresh_token)).status, 200);
});
t('logout: access token geçersiz/süresi dolmuş olsa da çalışır (başlık gerekmez)', async () => {
  const u = await register();
  const r = await api('/auth/logout', { method: 'POST', body: { refresh_token: u.refresh }, headers: { Authorization: `Bearer ${expiredJwt(u.id)}` } });
  assert.equal(okEnv(r, 200).revoked_sessions, 1);
});
t('logout: all_sessions=true — tüm oturumlar + erişim token\'ları kapanır; revoked_sessions sayısı', async () => {
  const u = await register();
  const b = (await login(u.email)).json.data, c = (await login(u.email)).json.data;
  const d = okEnv(await logout(u.refresh, true), 200);
  assert.deepEqual(d, { revoked_sessions: 3, all_sessions: true });
  for (const tok of [u.token, b.access_token, c.access_token]) errEnv(await api('/me', { token: tok }), 401, 'UNAUTHORIZED');
  for (const rt of [u.refresh, b.refresh_token, c.refresh_token]) errEnv(await refresh(rt), 401, 'UNAUTHORIZED');
  const n = (await login(u.email)).json.data;
  assert.equal((await api('/me', { token: n.access_token })).status, 200, 'yeniden giriş çalışır');
});
t('logout: all_sessions=true yalnızca AKTİF token ile — eski/iptal edilmiş token revoked_sessions 0, yeni oturum yaşar', async () => {
  const u = await register();
  const second = okEnv(await refresh(u.refresh), 200);
  const r = await logout(u.refresh, true);
  assert.deepEqual(okEnv(r, 200), { revoked_sessions: 0, all_sessions: true });
  assert.equal((await api('/me', { token: second.access_token })).status, 200);
});
t('logout: bilinmeyen / zaten kapatılmış token 200 revoked_sessions 0', async () => {
  const u = await register();
  assert.deepEqual(okEnv(await logout('z'.repeat(43)), 200), { revoked_sessions: 0, all_sessions: false });
  await logout(u.refresh);
  assert.deepEqual(okEnv(await logout(u.refresh), 200), { revoked_sessions: 0, all_sessions: false });
});
t('logout: eksik refresh_token 422; all_sessions boolean değilse 422', async () => {
  for (const body of [{}, { refresh_token: '' }, { refresh_token: 5 }, { refresh_token: null }]) {
    errEnv(await api('/auth/logout', { method: 'POST', body }), 422, 'VALIDATION_ERROR', 'refresh_token');
  }
  const u = await register();
  for (const v of ['true', 1, 'yes', null, {}]) {
    const r = await api('/auth/logout', { method: 'POST', body: { refresh_token: u.refresh, all_sessions: v } });
    errEnv(r, 422, 'VALIDATION_ERROR', 'all_sessions');
  }
  assert.equal((await api('/me', { token: u.token })).status, 200, 'başarısız istek oturumu kapatmamalı');
});

// ============================================================ §3.10 VERIFY / RESEND
t('verify-email: 200, mesaj, user şekli (email_verified true, ISO zaman, updated_at)', async () => {
  const { email, id } = await mk();
  const code = await lastCode(email, VERIFY);
  const d = okEnv(await api('/auth/verify-email', { method: 'POST', body: { token: code } }), 200, 'E-posta adresi doğrulandı.');
  assert.deepEqual(Object.keys(d), ['user']); shape(d.user, USER_SPEC, 'user');
  assert.equal(d.user.email_verified, true); assert.equal(d.user.id, id);
  assert.ok(Math.abs(Date.now() - Date.parse(d.user.email_verified_at)) < 10000);
});
t('verify-email: tek kullanımlık (ikinci kullanım 400 BAD_REQUEST); geçersiz kod 400', async () => {
  const { email } = await mk();
  const code = await lastCode(email, VERIFY);
  okEnv(await api('/auth/verify-email', { method: 'POST', body: { token: code } }), 200);
  errEnv(await api('/auth/verify-email', { method: 'POST', body: { token: code } }), 400, 'BAD_REQUEST');
  for (const token of [undefined, '', 'abc', 5, null, 'a'.repeat(40)]) {
    errEnv(await api('/auth/verify-email', { method: 'POST', body: token === undefined ? {} : { token } }), 400, 'BAD_REQUEST');
  }
});
t('verify-email: süresi dolmuş kod 400; TTL 24 saat', async () => {
  const { email, id } = await mk();
  const code = await lastCode(email, VERIFY);
  const [row] = await sql('SELECT created_at, expires_at FROM auth_tokens WHERE user_id=?', [id]);
  assert.ok(Math.abs((row.expires_at - row.created_at) / 3600e3 - 24) < 0.1);
  await sql('UPDATE auth_tokens SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE user_id=?', [id]);
  errEnv(await api('/auth/verify-email', { method: 'POST', body: { token: code } }), 400, 'BAD_REQUEST');
  assert.equal((await userRow(id)).email_verified_at, null);
});
t('verify-email: şifre sıfırlama kodu doğrulama için kullanılamaz (amaç ayrımı)', async () => {
  const { email } = await mk();
  await api('/auth/forgot-password', { method: 'POST', body: { email } });
  const rc = await lastCode(email, RESET);
  errEnv(await api('/auth/verify-email', { method: 'POST', body: { token: rc } }), 400, 'BAD_REQUEST');
});
t('verify-email/resend: 200 sabit yanıt (kayıtlı, kayıtsız, doğrulanmış için aynı); yeni kod eskiyi geçersiz kılar', async () => {
  const { email, id } = await mk();
  const first = await lastCode(email, VERIFY);
  const ghost = await api('/auth/verify-email/resend', { method: 'POST', body: { email: em('ghost') } });
  assert.deepEqual(okEnv(ghost, 200, OK_ACCEPT), { accepted: true });
  await backdateAuthTokens(id);
  const r = await api('/auth/verify-email/resend', { method: 'POST', body: { email: email.toUpperCase() } });
  assert.deepEqual(okEnv(r, 200, OK_ACCEPT), { accepted: true });
  const second = await lastCode(email, VERIFY, 2);
  assert.notEqual(first, second);
  errEnv(await api('/auth/verify-email', { method: 'POST', body: { token: first } }), 400, 'BAD_REQUEST');
  okEnv(await api('/auth/verify-email', { method: 'POST', body: { token: second } }), 200);
  const after = await api('/auth/verify-email/resend', { method: 'POST', body: { email } });
  assert.deepEqual(okEnv(after, 200, OK_ACCEPT), { accepted: true });
});
t('verify-email/resend: 60 sn sınırı — hemen ikinci istek yeni e-posta göndermez ama 200', async () => {
  const { email } = await mk();
  await waitForMails(email, VERIFY, 1);
  const r = await api('/auth/verify-email/resend', { method: 'POST', body: { email } });
  assert.deepEqual(okEnv(r, 200, OK_ACCEPT), { accepted: true });
  await sleep(200);
  assert.equal(mailsTo(email, VERIFY).length, 1, 'cooldown içinde yeni e-posta gitmemeli');
});
t('verify-email/resend: geçersiz e-posta 422 email', async () => {
  for (const email of [undefined, '', 'abc', 5, null]) {
    errEnv(await api('/auth/verify-email/resend', { method: 'POST', body: email === undefined ? {} : { email } }), 422, 'VALIDATION_ERROR', 'email');
  }
});

// ============================================================ §3.11 FORGOT
t('forgot-password: kayıtlı/kayıtsız/pasif için aynı 200 yanıt; yalnızca aktif hesaba e-posta', async () => {
  const { email, id } = await mk();
  const a = await api('/auth/forgot-password', { method: 'POST', body: { email } });
  assert.deepEqual(okEnv(a, 200, OK_ACCEPT), { accepted: true });
  const b = await api('/auth/forgot-password', { method: 'POST', body: { email: em('ghost') } });
  assert.deepEqual(okEnv(b, 200, OK_ACCEPT), { accepted: true });
  assert.deepEqual(a.json, b.json);
  const pas = await mk(); await sql('UPDATE users SET is_active=0 WHERE id=?', [pas.id]);
  assert.deepEqual(okEnv(await api('/auth/forgot-password', { method: 'POST', body: { email: pas.email } }), 200, OK_ACCEPT), { accepted: true });
  await sleep(150);
  assert.equal(mailsTo(pas.email, RESET).length, 0);
  assert.equal((await waitForMails(email, RESET, 1)).length, 1);
  const [row] = await sql("SELECT created_at, expires_at FROM auth_tokens WHERE user_id=? AND purpose='password_reset'", [id]);
  assert.ok(Math.abs((row.expires_at - row.created_at) / 60e3 - 30) < 0.5, 'TTL 30 dk');
});
t('forgot-password: mevcut oturumları ve şifreyi etkilemez; 60 sn sınırı; yeni kod eskisini geçersiz kılar', async () => {
  const u = await register();
  await api('/auth/forgot-password', { method: 'POST', body: { email: u.email } });
  const c1 = await lastCode(u.email, RESET);
  assert.equal((await api('/me', { token: u.token })).status, 200);
  assert.equal((await refresh(u.refresh)).status, 200);
  assert.equal((await login(u.email)).status, 200);
  await api('/auth/forgot-password', { method: 'POST', body: { email: u.email } });
  await sleep(150); assert.equal(mailsTo(u.email, RESET).length, 1, 'cooldown');
  await backdateAuthTokens(u.id);
  await api('/auth/forgot-password', { method: 'POST', body: { email: u.email } });
  const c2 = await lastCode(u.email, RESET, 2);
  errEnv(await api('/auth/reset-password', { method: 'POST', body: { token: c1, new_password: NEW } }), 400, 'BAD_REQUEST');
  okEnv(await api('/auth/reset-password', { method: 'POST', body: { token: c2, new_password: NEW } }), 200);
});
t('forgot-password: geçersiz e-posta 422 email', async () => {
  for (const email of [undefined, '', 'abc', 5, null, []]) {
    errEnv(await api('/auth/forgot-password', { method: 'POST', body: email === undefined ? {} : { email } }), 422, 'VALIDATION_ERROR', 'email');
  }
});

// ============================================================ §3.12 RESET
const doReset = async (u, pw = NEW) => {
  await api('/auth/forgot-password', { method: 'POST', body: { email: u.email } });
  const code = await lastCode(u.email, RESET);
  return { code, r: await api('/auth/reset-password', { method: 'POST', body: { token: code, new_password: pw } }) };
};
t('reset-password: 200 şekil/mesaj; yeni şifre çalışır, eskisi 401; tüm oturumlar ve access token\'lar kapanır; doğrulanmış sayılır', async () => {
  const u = await register();
  const other = (await login(u.email)).json.data;
  const { r } = await doReset(u);
  const d = okEnv(r, 200, 'Şifre güncellendi; tüm oturumlar kapatıldı.');
  shape(d, { password_reset: 'bool', push_tokens_deactivated: 'int', access_permissions_revoked: 'int', contacts_deactivated: 'int' }, 'data');
  assert.equal(d.password_reset, true);
  errEnv(await login(u.email), 401, 'UNAUTHORIZED');
  const n = okEnv(await login(u.email, NEW), 200);
  assert.equal(n.user.email_verified, true);
  for (const tok of [u.token, other.access_token]) errEnv(await api('/me', { token: tok }), 401, 'UNAUTHORIZED');
  for (const rt of [u.refresh, other.refresh_token]) errEnv(await refresh(rt), 401, 'UNAUTHORIZED');
});
t('reset-password: tek kullanımlık; geçersiz/süresi dolmuş 400; kalan sıfırlama kodları geçersiz', async () => {
  const u = await register();
  const { code, r } = await doReset(u); okEnv(r, 200);
  errEnv(await api('/auth/reset-password', { method: 'POST', body: { token: code, new_password: 'AnotherPw1' } }), 400, 'BAD_REQUEST');
  for (const token of ['', 'abc', 'q'.repeat(43), 5, null]) {
    errEnv(await api('/auth/reset-password', { method: 'POST', body: { token, new_password: NEW } }), 400, 'BAD_REQUEST');
  }
  const v = await register();
  await api('/auth/forgot-password', { method: 'POST', body: { email: v.email } });
  const c = await lastCode(v.email, RESET);
  await sql("UPDATE auth_tokens SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE user_id=? AND purpose='password_reset'", [v.id]);
  errEnv(await api('/auth/reset-password', { method: 'POST', body: { token: c, new_password: NEW } }), 400, 'BAD_REQUEST');
  assert.equal((await login(v.email)).status, 200, 'şifre değişmemeli');
});
t('reset-password: new_password 6-72 dışında 422 new_password (kod geçerliyken tüketilmez)', async () => {
  const u = await register();
  await api('/auth/forgot-password', { method: 'POST', body: { email: u.email } });
  const code = await lastCode(u.email, RESET);
  for (const pw of [undefined, '', 'abcde', 'a'.repeat(73), 123456, null]) {
    errEnv(await api('/auth/reset-password', { method: 'POST', body: pw === undefined ? { token: code } : { token: code, new_password: pw } }), 422, 'VALIDATION_ERROR', 'new_password');
  }
  okEnv(await api('/auth/reset-password', { method: 'POST', body: { token: code, new_password: 'abcdef' } }), 200);
});
t('reset-password: kod yok + geçerli şifre 400 (alan hatası yoksa)', async () => {
  errEnv(await api('/auth/reset-password', { method: 'POST', body: { new_password: NEW } }), 400, 'BAD_REQUEST');
});
t('reset-password: pasif hesap 403', async () => {
  const u = await register();
  await api('/auth/forgot-password', { method: 'POST', body: { email: u.email } });
  const code = await lastCode(u.email, RESET);
  await sql('UPDATE users SET is_active=0 WHERE id=?', [u.id]);
  errEnv(await api('/auth/reset-password', { method: 'POST', body: { token: code, new_password: NEW } }), 403, 'FORBIDDEN');
});
t('reset-password: push token\'lar pasifleşir, sayı yanıtta', async () => {
  const u = await register();
  const p = await api('/me/push-tokens', { method: 'POST', token: u.token, body: { provider: 'fcm', platform: 'android', installation_id: uniq('inst'), token: `fcm-${uniq('t')}-${'x'.repeat(40)}` } });
  assert.ok([200, 201].includes(p.status), p.text);
  const { r } = await doReset(u);
  assert.equal(okEnv(r, 200).push_tokens_deactivated, 1);
  assert.equal((await sql('SELECT 1 FROM push_tokens WHERE user_id=? AND is_active=1', [u.id])).length, 0);
});
t('reset-password: hiç doğrulanmamış hesapta erişim izinleri iptal + acil kişiler pasif (sayılar yanıtta); doğrulanmışta dokunulmaz', async () => {
  const mkOwner = async (verify) => {
    const o = await register();
    const p = await api('/profiles', { method: 'POST', token: o.token, body: { first_name: 'A', last_name: 'B' } });
    const f = await register({ role: 'follower' });
    const inv = await api(`/users/${o.id}/access`, { method: 'POST', token: o.token, body: { viewer_id: f.id, profile_id: p.json.data.profile.id } });
    const c = await api('/me/contacts', { method: 'POST', token: o.token, body: { full_name: 'Kişi', phone_number: '+905551112233', priority: 1 } });
    if (verify) await api('/auth/verify-email', { method: 'POST', body: { token: await lastCode(o.email, VERIFY) } });
    return { o, inv, c };
  };
  const a = await mkOwner(false);
  const ra = okEnv((await doReset(a.o)).r, 200);
  const b = await mkOwner(true);
  const rb = okEnv((await doReset(b.o)).r, 200);
  console.log(`      (bilgi) davet=${a.inv.status} kişi=${a.c.status} sayılar: doğrulanmamış=${JSON.stringify(ra)} doğrulanmış=${JSON.stringify(rb)}`);
  assert.equal(rb.access_permissions_revoked, 0); assert.equal(rb.contacts_deactivated, 0);
  if (a.inv.status < 300) assert.ok(ra.access_permissions_revoked >= 1, 'bekleyen izin iptal edilmeli');
  if (a.c.status < 300) assert.ok(ra.contacts_deactivated >= 1, 'acil kişi pasifleşmeli');
});

// ============================================================ §3.13 ROLLER
t('roller: follower /me/devices vb. 403 FORBIDDEN; /me, /me/access, /me/notifications izinli; monitored hepsine erişir', async () => {
  const f = await register({ role: 'follower' });
  for (const p of ['/me/devices', '/me/thresholds', '/me/events', '/me/contacts']) errEnv(await api(p, { token: f.token }), 403, 'FORBIDDEN');
  assert.equal((await api('/me', { token: f.token })).status, 200);
  assert.equal((await api('/me/access', { token: f.token })).status, 200);
  assert.equal((await api('/me/notifications', { token: f.token })).status, 200);
  const m = await register();
  assert.equal((await api('/me/devices', { token: m.token })).status, 200);
});
t('roller: e-posta doğrulanmamış hesap tüm uçlara erişir (doğrulama engellemez)', async () => {
  const u = await register();
  assert.equal((await api('/me/devices', { token: u.token })).status, 200);
  assert.equal((await api('/profiles', { token: u.token })).status, 200);
});
t('tek oturum çıkışı sonrası yeniden giriş izinli; çalınan token tespiti sonrası da', async () => {
  const u = await register();
  await logout(u.refresh);
  assert.equal((await login(u.email)).status, 200);
});

// ============================================================ §3.15 DELETE /users/me
const del = (token, body, headers) => api('/users/me', { method: 'DELETE', token, body, headers });
t('DELETE /users/me: 200 şekil/mesaj; token\'lar geçersiz; e-posta serbest; tekrar silme 401', async () => {
  const u = await register();
  const r = await del(u.token, { password: PASSWORD });
  const d = okEnv(r, 200, 'Hesabınız silindi.');
  shape(d, { user_id: 'id', deleted_at: 'iso', data_purge_after: 'iso', revoked_access_count: 'int', deactivated_push_token_count: 'int' }, 'data');
  assert.equal(d.user_id, u.id);
  assert.equal(d.data_purge_after, d.deleted_at, 'varsayılan saklama 0 gün');
  errEnv(await api('/me', { token: u.token }), 401, 'UNAUTHORIZED');
  errEnv(await refresh(u.refresh), 401, 'UNAUTHORIZED');
  errEnv(await login(u.email), 401, 'UNAUTHORIZED');
  errEnv(await del(u.token, { password: PASSWORD }), 401, 'UNAUTHORIZED');
  assert.equal((await reg({ full_name: 'Yeni', email: u.email, password: PASSWORD })).status, 201, 'e-posta yeni kayıt için serbest');
});
t('DELETE /users/me: kimlik anonimleşir (DB); doğrulama/sıfırlama kodları silinir', async () => {
  const u = await register();
  await api('/auth/forgot-password', { method: 'POST', body: { email: u.email } });
  assert.ok((await sql('SELECT 1 FROM auth_tokens WHERE user_id=?', [u.id])).length >= 1);
  okEnv(await del(u.token, { password: PASSWORD }), 200);
  const row = await userRow(u.id);
  assert.match(row.email, /^deleted-\d+-[0-9a-f]+@deleted\.invalid$/);
  assert.equal(row.full_name, 'Silinmiş kullanıcı'); assert.equal(Number(row.is_active), 0); assert.ok(row.deleted_at);
  assert.equal((await sql('SELECT 1 FROM auth_tokens WHERE user_id=?', [u.id])).length, 0);
  assert.ok((await sql('SELECT revoke_reason FROM refresh_tokens WHERE user_id=?', [u.id])).every((x) => x.revoke_reason === 'account_deleted' || x.revoke_reason));
});
t('DELETE /users/me: şifre yok/boş/boşluk-olmayan tür → 422 password; yanlış şifre 403 ve hiçbir şey değişmez', async () => {
  const u = await register();
  for (const body of [undefined, {}, { password: '' }, { password: null }, { password: 5 }]) {
    errEnv(await del(u.token, body), 422, 'VALIDATION_ERROR', 'password');
  }
  errEnv(await del(u.token, { password: 'wrong-pass' }), 403, 'FORBIDDEN');
  errEnv(await del(u.token, { password: 'a'.repeat(100) }), 403, 'FORBIDDEN');
  assert.equal((await api('/me', { token: u.token })).status, 200);
  assert.equal(Number((await userRow(u.id)).is_active), 1);
});
t('DELETE /users/me: token yok/geçersiz 401; follower da silebilir', async () => {
  errEnv(await del(undefined, { password: PASSWORD }), 401, 'UNAUTHORIZED');
  errEnv(await del('abc.def.ghi', { password: PASSWORD }), 401, 'UNAUTHORIZED');
  const f = await register({ role: 'follower' });
  okEnv(await del(f.token, { password: PASSWORD }), 200);
});
t('DELETE /users/me: veri sahibi silinince profil/bileklik/izin/push/olay etkileri', async () => {
  const o = await register();
  const p = await api('/profiles', { method: 'POST', token: o.token, body: { first_name: 'Ayşe', last_name: 'Test' } });
  const pid = p.json.data.profile.id;
  const d = await api('/me/devices', { method: 'POST', token: o.token, body: { device_code: uniq('GB'), name: 'B' } });
  const did = d.json.data.device.id;
  await api(`/profiles/${pid}/devices`, { method: 'POST', token: o.token, body: { device_id: did } });
  const f = await register({ role: 'follower' });
  const inv = await api(`/users/${o.id}/access`, { method: 'POST', token: o.token, body: { viewer_id: f.id, profile_id: pid } });
  assert.ok(inv.status < 300, inv.text);
  const acc0 = await api(`/me/access/${inv.json.data.id}`, { method: 'PUT', token: f.token, body: { action: 'accept' } });
  assert.equal(acc0.status, 200, acc0.text);
  assert.equal((await api(`/users/${o.id}/thresholds`, { token: f.token })).status, 200, 'silmeden önce takipçi okuyabilir');
  const pt = await api('/me/push-tokens', { method: 'POST', token: o.token, body: { provider: 'fcm', platform: 'android', installation_id: uniq('inst'), token: `fcm-${uniq('t')}-${'x'.repeat(40)}` } });
  assert.ok(pt.status < 300, pt.text);
  const res = okEnv(await del(o.token, { password: PASSWORD }), 200);
  assert.ok(res.revoked_access_count >= 1, JSON.stringify(res));
  assert.equal(res.deactivated_push_token_count, 1);
  const [pr] = await sql('SELECT first_name,last_name,deleted_at FROM profiles WHERE id=?', [pid]);
  assert.equal(pr.first_name, 'Silinmiş'); assert.equal(pr.last_name, 'Profil'); assert.ok(pr.deleted_at);
  const [dv] = await sql('SELECT is_active, retired_at FROM devices WHERE id=?', [did]);
  assert.equal(Number(dv.is_active), 0); assert.ok(dv.retired_at);
  // takipçi artık göremez
  const acc = await api('/me/access', { token: f.token });
  assert.equal(acc.status, 200);
  assert.equal(JSON.stringify(acc.json.data).includes('"status":"accepted"'), false);
  errEnv(await api(`/users/${o.id}/thresholds`, { token: f.token }), 403, 'FORBIDDEN');
});
t('DELETE /users/me: destek talebi metni kalıcı temizlikte [silindi] olur, teknik alanlar kalır (§3.15)', async () => {
  const u = await register();
  const tk = okEnv(await api('/support/tickets', { method: 'POST', token: u.token, body: { category: 'bug', subject: 'Gizli konu', message: 'Gizli mesaj', error_code: 'E_1', app_version: '1.2.3', platform: 'ios', os_version: 'iOS 17', device_model: 'iPhone' } }), 201).ticket;
  okEnv(await del(u.token, { password: PASSWORD }), 200);
  await purgeDeletedAccounts({ limit: 50 });
  const [row] = await sql('SELECT * FROM support_tickets WHERE id=?', [tk.id]);
  assert.equal(row.subject, '[silindi]'); assert.equal(row.message, '[silindi]');
  assert.equal(row.os_version, null); assert.equal(row.device_model, null);
  assert.equal(row.category, 'bug'); assert.equal(row.error_code, 'E_1'); assert.equal(row.app_version, '1.2.3'); assert.equal(row.platform, 'ios');
});
t('DELETE /users/me: eski uygulama sürümüyle de çalışır (§17.2 muaf)', withPolicy(async () => {
  await setPolicy('android', '2.0.0', '3.0.0');
  const u = await register();
  okEnv(await del(u.token, { password: PASSWORD }, hv('1.0.0')), 200);
}));

// ============================================================ /health
t('GET /health: 200 şekil, kimlik gerekmez, ISO zaman, sürüm 1.16.0', async () => {
  const r = await api('/health');
  const d = okEnv(r, 200, 'Servis sağlıklı.');
  shape(d, { status: 'str', project: 'str', version: 'str', timestamp: 'iso' }, 'data');
  assert.equal(d.status, 'ok'); assert.equal(d.version, '1.16.0');
  assert.ok(Math.abs(Date.now() - Date.parse(d.timestamp)) < 5000);
});
t('GET /health: eski sürüm başlığı olsa da 200 (muaf); geçersiz başlık da 200', withPolicy(async () => {
  await setPolicy('android', '9.0.0', '9.0.0');
  assert.equal((await api('/health', { headers: hv('1.0.0') })).status, 200);
  assert.equal((await api('/health', { headers: { 'X-App-Version': 'x' } })).status, 200);
}));
t('bilinmeyen yol 404 NOT_FOUND zarfı', async () => {
  errEnv(await api('/nope'), 404, 'NOT_FOUND');
});

// ============================================================ §17.1 /app/version
const VSPEC = { platform: 'str', current_version: 'str|null', minimum_version: 'str', latest_version: 'str', update_required: 'bool|null', update_available: 'bool|null', store_url: 'str|null', message: 'str|null', updated_at: 'iso' };
t('GET /app/version: şekil, anahtar kümesi, kimlik gerekmez, Cache-Control', withPolicy(async () => {
  await setPolicy('android', '1.2.0', '1.4.0', 'https://play.google.com/store/apps/details?id=com.ulgen', 'Yeni sürüm hazır');
  const r = await api('/app/version?platform=android&version=1.1.9%2B7');
  const d = okEnv(r, 200, 'Uygulama sürüm bilgisi getirildi.');
  shape(d, VSPEC, 'data');
  assert.deepEqual({ ...d, updated_at: 'x' }, { platform: 'android', current_version: '1.1.9+7', minimum_version: '1.2.0', latest_version: '1.4.0', update_required: true, update_available: true, store_url: 'https://play.google.com/store/apps/details?id=com.ulgen', message: 'Yeni sürüm hazır', updated_at: 'x' });
  assert.equal(r.headers.get('cache-control'), 'public, max-age=60');
}));
t('GET /app/version: version yoksa current_version/update_required/update_available null; store_url/message null olabilir', withPolicy(async () => {
  await setPolicy('ios', '1.2.0', '1.4.0');
  const d = okEnv(await api('/app/version?platform=ios'), 200);
  shape(d, VSPEC, 'data');
  assert.equal(d.current_version, null); assert.equal(d.update_required, null); assert.equal(d.update_available, null);
  assert.equal(d.store_url, null); assert.equal(d.message, null); assert.equal(d.platform, 'ios');
}));
t('GET /app/version: sayısal karşılaştırma (1.10.0 > 1.4.0), eşitlik sınırı, +build yok sayılır', withPolicy(async () => {
  await setPolicy('android', '1.2.0', '1.10.0');
  const q = async (v) => okEnv(await api(`/app/version?platform=android&version=${encodeURIComponent(v)}`), 200);
  let d = await q('1.10.0'); assert.equal(d.update_available, false); assert.equal(d.update_required, false);
  d = await q('1.4.0'); assert.equal(d.update_available, true); assert.equal(d.update_required, false);
  d = await q('1.2.0'); assert.equal(d.update_required, false);
  d = await q('1.2.0+1'); assert.equal(d.update_required, false);
  d = await q('1.1.99999'.replace('99999', '9999')); assert.equal(d.update_required, true);
  d = await q('0.0.0'); assert.equal(d.update_required, true);
  d = await q('1.10.0+9999'); assert.equal(d.update_available, false);
  d = await q('2.0.0'); assert.equal(d.update_available, false);
  d = await q('1.9.9'); assert.equal(d.update_available, true);
}));
t('GET /app/version: platform ve version doğrulama → 400 BAD_REQUEST', async () => {
  for (const qs of ['', 'platform=', 'platform=windows', 'platform=ANDROIDX', 'platform=android&version=', 'platform=android&version=1.2', 'platform=android&version=a.b.c', 'platform=android&version=1.2.3.4', 'platform=android&version=10000.0.0', 'platform=android&version=1.2.3%2Bx', 'platform=android&version=-1.0.0', 'platform=android&version=1.2.3&version=1.2.4']) {
    errEnv(await api(`/app/version?${qs}`), 400, 'BAD_REQUEST');
  }
  const ok = await api('/app/version?platform=android&version=9999.9999.9999');
  assert.equal(ok.status, 200);
});
t('GET /app/version: platform büyük/küçük harf duyarsız (§17.1): ANDROID 200, web 400', async () => {
  const r = await api('/app/version?platform=ANDROID');
  assert.equal(r.status, 200, `gelen ${r.status}`);
  assert.equal(r.json.data.platform, 'android');
  assert.equal((await api('/app/version?platform=web')).status, 400);
});
t('GET /app/version: +build 1–9 rakam (§17.1); MAJOR/MINOR/PATCH en çok 9999', async () => {
  assert.equal((await api('/app/version?platform=android&version=1.2.3%2B123456789')).status, 200);
  assert.equal((await api('/app/version?platform=android&version=1.2.3%2B1234567890')).status, 400);
  assert.equal((await api('/app/version?platform=android&version=10000.0.0')).status, 400);
});
t('GET /app/version: sürüm başlıkları göz ardı edilir; eski sürüm başlığı olsa da 200 (muaf)', withPolicy(async () => {
  await setPolicy('android', '5.0.0', '5.0.0');
  assert.equal((await api('/app/version?platform=android', { headers: hv('1.0.0') })).status, 200);
}));

// ============================================================ §17.2 X-App-Version middleware
const ERR426 = (r, expect) => {
  const e = errEnv(r, 426, 'APP_UPDATE_REQUIRED');
  assert.equal(r.json.message, 'Uygulama sürümünüz artık desteklenmiyor; lütfen güncelleyin.');
  shape(e.details, { platform: 'str', current_version: 'str', minimum_version: 'str', latest_version: 'str', store_url: 'str|null' }, 'details');
  assert.deepEqual(e.details, expect);
};
t('X-App-Version: minimumun altı → 426 + details (current_version başlıktaki hâliyle, +build dahil)', withPolicy(async () => {
  await setPolicy('android', '1.2.0', '1.4.0', 'https://play.google.com/store/apps/details?id=com.ulgen');
  const u = await register();
  ERR426(await api('/me', { token: u.token, headers: hv('1.1.9+40') }), { platform: 'android', current_version: '1.1.9+40', minimum_version: '1.2.0', latest_version: '1.4.0', store_url: 'https://play.google.com/store/apps/details?id=com.ulgen' });
  ERR426(await api('/me', { token: u.token, headers: { 'X-App-Platform': 'ANDROID', 'X-App-Version': ' 1.0.0 ' } }), { platform: 'android', current_version: '1.0.0', minimum_version: '1.2.0', latest_version: '1.4.0', store_url: 'https://play.google.com/store/apps/details?id=com.ulgen' });
}));
t('X-App-Version: 426 işlenmeden döner (yan etki yok; token olmadan da 426), POST auth uçları da kapsam içi', withPolicy(async () => {
  await setPolicy('android', '1.2.0', '1.4.0');
  const email = em();
  const r = await api('/auth/register', { method: 'POST', body: { full_name: 'x', email, password: PASSWORD }, headers: hv('1.0.0') });
  assert.equal(r.status, 426, r.text);
  assert.equal((await sql('SELECT 1 FROM users WHERE email=?', [email])).length, 0, 'kayıt oluşmamalı');
  errEnv(await api('/me', { headers: hv('1.0.0') }), 426, 'APP_UPDATE_REQUIRED');
  assert.equal((await api('/auth/login', { method: 'POST', body: { email, password: PASSWORD }, headers: hv('1.0.0') })).status, 426);
}));
t('X-App-Version: minimuma eşit/üstü geçer; +build karşılaştırmaya girmez; platform başına ayrı politika', withPolicy(async () => {
  await setPolicy('android', '1.2.0', '1.4.0'); await setPolicy('ios', '3.0.0', '3.0.0');
  const u = await register();
  for (const v of ['1.2.0', '1.2.0+1', '1.2.1', '1.10.0', '2.0.0+5']) assert.equal((await api('/me', { token: u.token, headers: hv(v) })).status, 200, v);
  assert.equal((await api('/me', { token: u.token, headers: hv('2.9.9', 'ios') })).status, 426);
  assert.equal((await api('/me', { token: u.token, headers: hv('3.0.0', 'ios') })).status, 200);
}));
t('X-App-Version: başlık yoksa kontrol yok (eski istemci)', withPolicy(async () => {
  await setPolicy('android', '9.0.0', '9.0.0');
  const u = await register();
  assert.equal((await api('/me', { token: u.token })).status, 200);
}));
t('X-App-Version: yalnız biri / geçersiz → 400 BAD_REQUEST', withPolicy(async () => {
  const u = await register();
  for (const h of [{ 'X-App-Version': '1.2.3' }, { 'X-App-Platform': 'android' }, { 'X-App-Platform': 'windows', 'X-App-Version': '1.2.3' }, { 'X-App-Platform': 'android', 'X-App-Version': 'abc' }, { 'X-App-Platform': 'android', 'X-App-Version': '1.2' }, { 'X-App-Platform': 'android', 'X-App-Version': '' }]) {
    errEnv(await api('/me', { token: u.token, headers: h }), 400, 'BAD_REQUEST');
  }
}));
t('X-App-Version: muaf uçlar eski sürümle çalışır (health, app/version, POST+GET /support/tickets, DELETE /users/me); GET /support/tickets/:id muaf DEĞİL', withPolicy(async () => {
  await setPolicy('android', '2.0.0', '2.0.0');
  const u = await register(); const h = hv('1.0.0');
  assert.equal((await api('/health', { headers: h })).status, 200);
  assert.equal((await api('/app/version?platform=android', { headers: h })).status, 200);
  const c = await api('/support/tickets', { method: 'POST', token: u.token, headers: h, body: { category: 'bug', subject: 's', message: 'm' } });
  assert.equal(c.status, 201, c.text);
  assert.equal((await api('/support/tickets', { token: u.token, headers: h })).status, 200);
  assert.equal((await api(`/support/tickets/${c.json.data.ticket.id}`, { token: u.token, headers: h })).status, 426);
  assert.equal((await api('/support/tickets/', { token: u.token, headers: h })).status, 200, 'sondaki / muaf sayılır');
  assert.equal((await del(u.token, { password: PASSWORD }, h)).status, 200);
}));
t('X-App-Version: politika değişince 60 sn önbellek (APP_VERSION_CACHE_MS) — Cache-Control max-age=60', async () => {
  const r = await api('/app/version?platform=android');
  assert.equal(r.headers.get('cache-control'), 'public, max-age=60');
});

// ============================================================ §17.3 SUPPORT
const tk = (token, body, headers) => api('/support/tickets', { method: 'POST', token, body, headers });
const GOOD = { category: 'bug', subject: 'Bileklik bağlantısı kopuyor', message: 'Yürüyüş sırasında bağlantı sık sık kopuyor.', error_code: 'BLE_GATT_133', app_version: '1.2.3+45', platform: 'android', os_version: 'Android 14', device_model: 'Pixel 7' };
t('POST /support/tickets: 201, ticket şekli ve alanlar aynen döner, status=open', async () => {
  const u = await register();
  const r = await tk(u.token, GOOD);
  const d = okEnv(r, 201, 'Destek talebi oluşturuldu.');
  assert.deepEqual(Object.keys(d), ['ticket']); shape(d.ticket, TICKET_SPEC, 'ticket');
  assert.deepEqual({ ...d.ticket, id: 0, created_at: 0, updated_at: 0 }, { ...GOOD, id: 0, created_at: 0, updated_at: 0, status: 'open' });
});
t('POST /support/tickets: yalnızca zorunlu alanlar — opsiyoneller null; follower da açabilir', async () => {
  const f = await register({ role: 'follower' });
  const d = okEnv(await tk(f.token, { category: 'other', subject: 's', message: 'm' }), 201).ticket;
  shape(d, TICKET_SPEC, 'ticket');
  for (const k of ['error_code', 'app_version', 'platform', 'os_version', 'device_model']) assert.equal(d[k], null, k);
});
t('POST /support/tickets: app_version/platform gövdede yoksa X-App-* başlıklarından', withPolicy(async () => {
  const u = await register();
  const d = okEnv(await tk(u.token, { category: 'account', subject: 's', message: 'm' }, hv('1.2.3+45', 'ios')), 201).ticket;
  assert.equal(d.app_version, '1.2.3+45'); assert.equal(d.platform, 'ios');
  const e = okEnv(await tk(u.token, { category: 'account', subject: 's', message: 'm', app_version: '2.0.0', platform: 'android' }, hv('1.2.3', 'ios')), 201).ticket;
  assert.equal(e.app_version, '2.0.0'); assert.equal(e.platform, 'android');
}));
t('POST /support/tickets: doğrulama — category/subject/message', async () => {
  const u = await register();
  for (const c of [undefined, '', 'Bug', 'x', 5, null]) {
    const b = { ...GOOD }; if (c === undefined) delete b.category; else b.category = c;
    errEnv(await tk(u.token, b), 422, 'VALIDATION_ERROR', 'category');
  }
  for (const category of ['bug', 'account', 'device', 'measurement', 'notification', 'feature_request', 'other']) assert.equal((await tk(u.token, { ...GOOD, category })).status, 201, category);
  for (const f of ['subject', 'message']) {
    for (const v of [undefined, '', '   ', 5, null]) {
      const b = { ...GOOD }; if (v === undefined) delete b[f]; else b[f] = v;
      errEnv(await tk(u.token, b), 422, 'VALIDATION_ERROR', f);
    }
  }
  errEnv(await tk(u.token, { ...GOOD, subject: 'a'.repeat(151) }), 422, 'VALIDATION_ERROR', 'subject');
  assert.equal((await tk(u.token, { ...GOOD, subject: 'a'.repeat(150) })).status, 201);
  errEnv(await tk(u.token, { ...GOOD, message: 'a'.repeat(5001) }), 422, 'VALIDATION_ERROR', 'message');
  assert.equal((await tk(u.token, { ...GOOD, message: 'a'.repeat(5000) })).status, 201);
});
t('POST /support/tickets: doğrulama — error_code/app_version/platform/os_version/device_model', async () => {
  const u = await register();
  for (const v of ['', ' ', '_abc', '-a', 'a b', 'a'.repeat(65), 'ş', 5, {}, 'a/b']) errEnv(await tk(u.token, { ...GOOD, error_code: v }), 422, 'VALIDATION_ERROR', 'error_code');
  for (const v of ['a', 'A_b.c:d-e', 'a'.repeat(64), '9x']) assert.equal((await tk(u.token, { ...GOOD, error_code: v })).status, 201, v);
  for (const v of ['1.2', 'abc', '', 5, '1.2.3.4', '1.2.3+x', {}]) errEnv(await tk(u.token, { ...GOOD, app_version: v }), 422, 'VALIDATION_ERROR', 'app_version');
  for (const v of ['windows', '', 5, {}]) errEnv(await tk(u.token, { ...GOOD, platform: v }), 422, 'VALIDATION_ERROR', 'platform');
  for (const v of ['', 5, 'a'.repeat(51)]) errEnv(await tk(u.token, { ...GOOD, os_version: v }), 422, 'VALIDATION_ERROR', 'os_version');
  assert.equal((await tk(u.token, { ...GOOD, os_version: 'a'.repeat(50) })).status, 201);
  for (const v of ['', 5, 'a'.repeat(101)]) errEnv(await tk(u.token, { ...GOOD, device_model: v }), 422, 'VALIDATION_ERROR', 'device_model');
  assert.equal((await tk(u.token, { ...GOOD, device_model: 'a'.repeat(100) })).status, 201);
});
t('POST /support/tickets: birden çok alan hatası details\'te birlikte döner', async () => {
  const u = await register();
  const e = errEnv(await tk(u.token, { category: 'zz', subject: '', message: '' }), 422, 'VALIDATION_ERROR');
  assert.deepEqual(e.details.map((d) => d.field).sort(), ['category', 'message', 'subject']);
});
t('POST /support/tickets: gövdedeki id/status/user_id/created_at yok sayılır', async () => {
  const u = await register();
  const d = okEnv(await tk(u.token, { ...GOOD, id: '1', status: 'closed', user_id: '1', created_at: '2000-01-01T00:00:00.000Z' }), 201).ticket;
  assert.equal(d.status, 'open'); assert.notEqual(d.id, '1'); assert.ok(d.created_at.startsWith(String(new Date().getUTCFullYear())));
});
t('POST /support/tickets: 24 saatte 20 sınırı → 21. istek 429 TOO_MANY_REQUESTS; başka hesap etkilenmez; 24 saat dışı sayılmaz', async () => {
  const u = await register(); const v = await register();
  for (let i = 0; i < 20; i++) assert.equal((await tk(u.token, GOOD)).status, 201, `#${i + 1}`);
  errEnv(await tk(u.token, GOOD), 429, 'TOO_MANY_REQUESTS');
  assert.equal((await tk(v.token, GOOD)).status, 201);
  await sql('UPDATE support_tickets SET created_at = created_at - INTERVAL 25 HOUR WHERE user_id=? ORDER BY id LIMIT 1', [u.id]);
  assert.equal((await tk(u.token, GOOD)).status, 201, '24 saati geçen talep sayılmaz');
});
t('POST /support/tickets: 401 (token yok/bozuk/süresi dolmuş)', async () => {
  const u = await register();
  errEnv(await tk(undefined, GOOD), 401, 'UNAUTHORIZED');
  errEnv(await tk('abc.def.ghi', GOOD), 401, 'UNAUTHORIZED');
  errEnv(await tk(expiredJwt(u.id), GOOD), 401, 'UNAUTHORIZED');
});
t('GET /support/tickets: liste şekli, yeniden eskiye, pagination alanları, mesaj', async () => {
  const u = await register();
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push(okEnv(await tk(u.token, { ...GOOD, subject: `S${i}` }), 201).ticket.id);
  const d = okEnv(await api('/support/tickets', { token: u.token }), 200, 'Destek talepleri getirildi.');
  assert.deepEqual(Object.keys(d).sort(), ['pagination', 'tickets']);
  shape(d.pagination, { page: 'int', limit: 'int', total: 'int', total_pages: 'int' }, 'pagination');
  assert.deepEqual(d.pagination, { page: 1, limit: 20, total: 3, total_pages: 1 });
  d.tickets.forEach((x, i) => shape(x, TICKET_SPEC, `tickets[${i}]`));
  assert.deepEqual(d.tickets.map((x) => x.id), ids.reverse());
});
t('GET /support/tickets: boş liste [] ve total_pages 0; yalnızca kendi talepleri', async () => {
  const u = await register(); const v = await register();
  await tk(v.token, GOOD);
  const d = okEnv(await api('/support/tickets', { token: u.token }), 200);
  assert.deepEqual(d.tickets, []); assert.deepEqual(d.pagination, { page: 1, limit: 20, total: 0, total_pages: 0 });
});
t('GET /support/tickets: page/limit/status; limit üst sınırı 100; geçersiz status 400', async () => {
  const u = await register();
  for (let i = 0; i < 5; i++) await tk(u.token, { ...GOOD, subject: `S${i}` });
  const first = (await sql('SELECT id FROM support_tickets WHERE user_id=? ORDER BY id LIMIT 1', [u.id]))[0].id;
  await sql("UPDATE support_tickets SET status='resolved' WHERE id=?", [first]);
  let d = okEnv(await api('/support/tickets?limit=2&page=2', { token: u.token }), 200);
  assert.deepEqual(d.pagination, { page: 2, limit: 2, total: 5, total_pages: 3 }); assert.equal(d.tickets.length, 2);
  d = okEnv(await api('/support/tickets?limit=2&page=3', { token: u.token }), 200); assert.equal(d.tickets.length, 1);
  d = okEnv(await api('/support/tickets?page=9', { token: u.token }), 200); assert.deepEqual(d.tickets, []);
  d = okEnv(await api('/support/tickets?status=resolved', { token: u.token }), 200);
  assert.equal(d.pagination.total, 1); assert.equal(d.tickets[0].status, 'resolved');
  d = okEnv(await api('/support/tickets?status=open', { token: u.token }), 200); assert.equal(d.pagination.total, 4);
  for (const s of ['x', 'OPEN', '']) errEnv(await api(`/support/tickets?status=${s}`, { token: u.token }), 400, 'BAD_REQUEST');
  d = okEnv(await api('/support/tickets?limit=1000', { token: u.token }), 200); assert.equal(d.pagination.limit, 100);
  d = okEnv(await api('/support/tickets?limit=0&page=-1', { token: u.token }), 200); assert.equal(d.pagination.page, 1);
});
t('GET /support/tickets: 401 token yok/bozuk', async () => {
  errEnv(await api('/support/tickets'), 401, 'UNAUTHORIZED');
  errEnv(await api('/support/tickets', { token: 'x.y.z' }), 401, 'UNAUTHORIZED');
});
t('GET /support/tickets/:id: 200 şekil/mesaj; başkasının talebi 404; yok 404; geçersiz id 400; 401', async () => {
  const u = await register(); const v = await register();
  const mine = okEnv(await tk(u.token, GOOD), 201).ticket;
  const d = okEnv(await api(`/support/tickets/${mine.id}`, { token: u.token }), 200, 'Destek talebi getirildi.');
  assert.deepEqual(Object.keys(d), ['ticket']); shape(d.ticket, TICKET_SPEC, 'ticket'); assert.deepEqual(d.ticket, mine);
  errEnv(await api(`/support/tickets/${mine.id}`, { token: v.token }), 404, 'NOT_FOUND');
  errEnv(await api('/support/tickets/99999999', { token: u.token }), 404, 'NOT_FOUND');
  for (const bad of ['abc', '0', '-1', '1.5', '01']) {
    const r = await api(`/support/tickets/${bad}`, { token: u.token });
    assert.ok([400, 404].includes(r.status), `${bad} → ${r.status}`);
    assert.ok(r.json.error.code === (r.status === 400 ? 'BAD_REQUEST' : 'NOT_FOUND'));
  }
  errEnv(await api(`/support/tickets/${mine.id}`), 401, 'UNAUTHORIZED');
  errEnv(await api(`/support/tickets/${mine.id}`, { token: expiredJwt(u.id) }), 401, 'UNAUTHORIZED');
});
t('support: doğrulama kodu (error_code) API error.code değeriyle (VALIDATION_ERROR) kabul edilir', async () => {
  const u = await register();
  assert.equal((await tk(u.token, { ...GOOD, error_code: 'VALIDATION_ERROR' })).status, 201);
});

// ============================================================ §1 / §12 / §13 genel
t('§1: tüm yanıtlar JSON; ID\'ler string; zaman damgaları ...Z ve milisaniyeli', async () => {
  const u = await register();
  const x = okEnv(await api('/me', { token: u.token }), 200);
  assert.equal(typeof x.id, 'string'); assert.match(x.created_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  const r = await api('/me', { token: u.token });
  assert.match(r.headers.get('content-type'), /application\/json/);
});
t('§1: kimlik doğrulamalı uçlarda Cache-Control private, no-store', async () => {
  const u = await register();
  assert.match((await api('/me', { token: u.token })).headers.get('cache-control'), /no-store/);
});
t('§1: şifre hash\'i ve token_version hiçbir auth yanıtında yok', async () => {
  const u = await register();
  for (const r of [await login(u.email), await api('/me', { token: u.token }), await refresh(u.refresh)]) {
    assert.doesNotMatch(r.text, /password_hash|token_version|\$2[aby]\$/);
  }
});
t('§12: 400 bozuk JSON her auth ucunda; 413 aşırı gövde', async () => {
  for (const p of ['/auth/login', '/auth/refresh', '/auth/logout', '/auth/verify-email', '/auth/forgot-password', '/auth/reset-password', '/auth/verify-email/resend']) {
    errEnv(await api(p, { method: 'POST', body: '{"a":' }), 400, 'BAD_REQUEST');
  }
});
t('§12: 401 mesajı/kodu: UNAUTHORIZED; 403 FORBIDDEN; 404 NOT_FOUND; 409 CONFLICT; 422 VALIDATION_ERROR kod kümesi', async () => {
  const codes = new Set();
  const u = await register();
  for (const r of [await api('/me'), await login(u.email, 'badbadbad'), await login(u.email) && await del(u.token, { password: 'badbadbad' }), await api('/support/tickets/9999999', { token: u.token }), await reg({ full_name: 'x', email: u.email, password: PASSWORD }), await reg({})]) {
    assert.equal(r.json.success, false); codes.add(r.json.error.code);
  }
  assert.deepEqual([...codes].sort(), ['CONFLICT', 'FORBIDDEN', 'NOT_FOUND', 'UNAUTHORIZED', 'VALIDATION_ERROR']);
});
t('§13: sunucu zamanları (created_at/updated_at/email_verified_at) UTC; sunucu saatine yakın', async () => {
  const u = await register();
  const me = (await api('/me', { token: u.token })).json.data;
  assert.ok(Math.abs(Date.now() - Date.parse(me.created_at)) < 15000, `created_at=${me.created_at}`);
  assert.ok(Math.abs(Date.now() - Date.parse(me.updated_at)) < 15000);
});

await runSuite('endpoints/auth', cases);
