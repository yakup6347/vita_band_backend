// Rol kuralları (§3.13 tablosu) ve JWT sahteciliği/geçersiz token senaryoları (§1 kimlik doğrulama).
// Çalıştırma: bash tests/qa/reset-db.sh qa_auth_test && QA_DB=qa_auth_test node tests/qa/auth/roles_jwt.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSuite } from '../harness.mjs';
import { api, sql, register, ownerWithDevice, populateOwner, jwt, signRaw, b64u, generateToken, env, PASSWORD, uniq, userRow, sample } from './fixtures.mjs';

const cases = [];
const t = (title, fn) => cases.push([title, fn]);
const ok = (s) => s >= 200 && s < 300;

// ---------------------------------------------------------------- ROLLER
const FOLLOWER_FORBIDDEN = (ctx) => [
  ['GET', '/me/devices'], ['POST', '/me/devices', { device_code: 'X-FOL-1', name: 'x' }], ['DELETE', `/me/devices/${ctx.deviceId}`],
  ['POST', `/me/devices/${ctx.deviceId}/heartbeat`, {}], ['POST', `/me/devices/${ctx.deviceId}/status`, {}], ['GET', `/me/devices/${ctx.deviceId}/status`],
  ['GET', `/me/devices/${ctx.deviceId}/connection-events`],
  ['POST', `/me/devices/${ctx.deviceId}/measurements`, { measurements: [sample()] }], ['POST', `/me/devices/${ctx.deviceId}/events`, { event_key: uniq('e'), event_type: 'manual_sos', detected_at: new Date().toISOString(), activity_code: 'rest' }],
  ['GET', '/me/measurements/latest'], ['GET', '/me/measurements'], ['GET', '/me/summary'],
  ['GET', '/me/thresholds'], ['PUT', '/me/thresholds', { is_enabled: true }], ['GET', '/me/fall-thresholds'], ['GET', '/me/fall-thresholds/slow_walk'], ['PUT', '/me/fall-thresholds/slow_walk', {}],
  ['GET', '/me/device-config/slow_walk'], ['GET', '/me/events'], ['PUT', `/me/events/${ctx.eventId}`, { action: 'cancel' }],
  ['GET', '/me/contacts'], ['POST', '/me/contacts', { full_name: 'A', phone_number: '+905551112233', priority: 1 }], ['DELETE', `/me/contacts/${ctx.contactId}`],
  ['POST', '/me/access', { viewer_id: ctx.ownerId, profile_id: ctx.profileId }],
  ['POST', '/measurements/batch', {}],
  ['PUT', `/devices/${ctx.deviceId}/transfer`, { action: 'initiate', to_email: 'a@example.com', password: PASSWORD }],
  ['POST', '/profiles', { first_name: 'A', last_name: 'B' }], ['PUT', `/profiles/${ctx.profileId}`, { first_name: 'Z' }],
  ['PUT', `/profiles/${ctx.profileId}/thresholds`, {}], ['GET', `/profiles/${ctx.profileId}/device-config`], ['POST', `/profiles/${ctx.profileId}/thresholds/sync`, {}],
  ['POST', `/profiles/${ctx.profileId}/access`, { viewer_id: ctx.ownerId }], ['POST', `/profiles/${ctx.profileId}/devices`, { device_id: ctx.deviceId }],
  ['POST', `/users/${ctx.followerId}/access`, { viewer_id: ctx.ownerId, profile_id: ctx.profileId }],
  ['GET', '/users/__SELF__/measurements/latest'], ['GET', '/users/__SELF__/thresholds'], ['GET', '/users/__SELF__/events'],
];

t('follower: §3.13 tablosundaki tüm veri sahibi uçlarında 403 (geçersiz gövdeyle bile; rol denetimi doğrulamadan ÖNCE)', async () => {
  const o = await populateOwner({ withFollower: false });
  const f = await register({ role: 'follower' });
  const ctx = { deviceId: o.deviceId, eventId: o.eventId, contactId: o.contactId, ownerId: o.owner.id, profileId: o.profileId, followerId: f.id };
  const bad = [];
  for (const [method, path0, body] of FOLLOWER_FORBIDDEN(ctx)) {
    const path = path0.replace('__SELF__', f.id);
    const r = await api(path, { method, token: f.token, body });
    if (r.status !== 403) bad.push(`${method} ${path} → ${r.status} ${r.text.slice(0, 90)}`);
    else assert.equal(r.json.error.code, 'FORBIDDEN');
  }
  assert.deepEqual(bad, [], `403 olmayan uçlar:\n${bad.join('\n')}`);
  // Hiçbir yan etki: follower adına cihaz/profil/kişi oluşmadı
  for (const tb of ['devices', 'profiles', 'contacts', 'thresholds']) {
    assert.equal(Number((await sql(`SELECT COUNT(*) c FROM ${tb} WHERE user_id = ?`, [f.id]))[0].c), 0, `${tb} satırı oluşmamalı`);
  }
});

t('follower: izinli uçlar çalışır (GET /me, /users/me, /me/access, push token, bildirimler, tercihler, destek)', async () => {
  const f = await register({ role: 'follower' });
  const allowed = [
    ['GET', '/me'], ['GET', '/users/me'], ['GET', '/me/access'], ['GET', '/me/notifications'], ['GET', '/me/notification-preferences'],
    ['PUT', '/me/notification-preferences', { push_enabled: true, sos_enabled: true, fall_enabled: true, critical_enabled: true, warning_enabled: false, sound_enabled: true, vibration_enabled: true }],
    ['POST', '/me/push-tokens', { provider: 'fcm', platform: 'ios', installation_id: uniq('fi'), token: uniq('TK') }],
    ['POST', '/support/tickets', { category: 'other', subject: 's', message: 'm' }], ['GET', '/profiles'],
  ];
  for (const [method, path, body] of allowed) {
    const r = await api(path, { method, token: f.token, body });
    assert.ok(ok(r.status), `${method} ${path} → ${r.status} ${r.text.slice(0, 100)}`);
  }
});

t('follower: izin verilen profili okuyabilir (/profiles/:id/..., /users/:id/...), izinsiz veya iptal sonrası 403/404', async () => {
  const o = await populateOwner(); const f = o.follower; const stranger = await register({ role: 'follower' });
  for (const p of [`/users/${o.owner.id}/measurements/latest`, `/users/${o.owner.id}/summary`, `/users/${o.owner.id}/thresholds`, `/profiles/${o.profileId}/measurements/latest`, `/profiles/${o.profileId}/thresholds`]) {
    const r = await api(p, { token: f.token });
    assert.ok(ok(r.status) || r.status === 404 && p.includes('measurements/latest'), `${p} → ${r.status} ${r.text.slice(0, 100)}`);
    const s = await api(p, { token: stranger.token });
    assert.ok([403, 404].includes(s.status), `izinsiz ${p} → ${s.status}`);
  }
  // Takipçi yazamaz
  for (const [m, p, b] of [['PUT', `/profiles/${o.profileId}`, { first_name: 'H' }], ['PUT', `/profiles/${o.profileId}/thresholds`, {}], ['PUT', `/me/events/${o.eventId}`, { action: 'cancel' }]]) {
    assert.equal((await api(p, { method: m, token: f.token, body: b })).status, 403, `${m} ${p}`);
  }
  // İptal → anında erişim yok
  const rv = await api(`/me/access/${o.accessId}`, { method: 'DELETE', token: o.owner.token });
  assert.ok(ok(rv.status), rv.text);
  const after = await api(`/users/${o.owner.id}/summary`, { token: f.token });
  assert.equal(after.status, 403);
});

t('monitored: başkasının /users/:id ve /profiles/:id verisine erişemez (izin yok), kendi verisine erişir', async () => {
  const a = await ownerWithDevice(), b = await ownerWithDevice();
  assert.equal((await api(`/users/${a.id}/measurements/latest`, { token: b.token })).status, 403);
  assert.equal((await api(`/users/${a.id}/thresholds`, { token: b.token })).status, 403);
  assert.ok([403, 404].includes((await api(`/profiles/${a.profileId}/thresholds`, { token: b.token })).status));
  assert.equal((await api(`/users/${b.id}/thresholds`, { token: b.token })).status, 200);
  assert.equal((await api(`/users/${a.id}/access`, { method: 'POST', token: b.token, body: { viewer_id: b.id, profile_id: a.profileId } })).status, 404, '§9.1: başka hesaba yazma 404');
});

t('rol sahteciliği: token\'a role alanı eklemek yetki vermez (rol DB\'den okunur)', async () => {
  const f = await register({ role: 'follower' });
  const fid = jwt.decode(f.token).fid;
  for (const claims of [{ role: 'monitored' }, { role: 'admin' }, { roles: ['monitored'] }, { is_admin: true }]) {
    const tok = generateToken({ userId: f.id, tv: 0, fid, ...claims });
    assert.equal((await api('/me/devices', { token: tok })).status, 403, JSON.stringify(claims));
  }
});

t('rol DB\'de değişirse (örn. yönetici müdahalesi) mevcut token yeni role göre değerlendirilir', async () => {
  const m = await register();
  assert.equal((await api('/me/devices', { token: m.token })).status, 200);
  await sql("UPDATE users SET role = 'follower' WHERE id = ?", [m.id]);
  assert.equal((await api('/me/devices', { token: m.token })).status, 403);
});

t('rol: kayıttan sonra hiçbir uçla değiştirilemez (alan taşıyan istekler yok sayılır)', async () => {
  const m = await register();
  const attempts = [['PUT', '/me/notification-preferences', { push_enabled: true, sos_enabled: true, fall_enabled: true, critical_enabled: true, warning_enabled: true, sound_enabled: true, vibration_enabled: true, role: 'follower' }],
    ['POST', '/support/tickets', { category: 'other', subject: 's', message: 'm', role: 'follower' }], ['POST', '/auth/login', { email: m.email, password: PASSWORD, role: 'follower' }]];
  for (const [method, path, body] of attempts) await api(path, { method, token: m.token, body });
  assert.equal((await userRow(m.id)).role, 'monitored');
  const l = await api('/auth/login', { method: 'POST', body: { email: m.email, password: PASSWORD, role: 'follower' } });
  assert.equal(l.json.data.user.role, 'monitored');
});

// ---------------------------------------------------------------- JWT
const sess = async () => {
  const u = await register();
  return { ...u, fid: jwt.decode(u.token).fid };
};
const claims = (u, extra = {}) => ({ userId: u.id, tv: 0, fid: u.fid, ...extra });
const now = () => Math.floor(Date.now() / 1000);
const get = (token, path = '/me') => api(path, { token });

t('jwt: Authorization başlığı eksik/biçimsiz → 401 (hata biçimi sabit)', async () => {
  const u = await sess();
  for (const headers of [{}, { Authorization: '' }, { Authorization: 'Bearer' }, { Authorization: 'Bearer ' }, { Authorization: 'Bearer    ' }, { Authorization: `Basic ${u.token}` }, { Authorization: u.token }, { Authorization: `bearer ${u.token}` }, { Authorization: `Token ${u.token}` }, { Authorization: `Bearer ${u.token} ${u.token}` }, { Authorization: `Bearer "${u.token}"` }, { Authorization: `Bearer ${u.token}.` }]) {
    const r = await api('/me', { headers });
    assert.equal(r.status, 401, `${JSON.stringify(headers).slice(0, 60)} → ${r.status}`);
    assert.equal(r.json.success, false); assert.equal(r.json.error.code, 'UNAUTHORIZED');
  }
});

t('jwt: yanlış imza (başka sır, bozulmuş imza, kesik token) → 401', async () => {
  const u = await sess();
  const wrongSecret = signRaw(claims(u), { expiresIn: 3600 }, 'baska-bir-sir-xxxxxxxxxxxxxxxx');
  const parts = u.token.split('.');
  const flipped = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}${parts[2].endsWith('AA') ? 'BB' : 'AA'}`;
  const tamperedPayload = `${parts[0]}.${b64u({ ...jwt.decode(u.token), userId: '1' })}.${parts[2]}`;
  for (const tok of [wrongSecret, flipped, tamperedPayload, `${parts[0]}.${parts[1]}`, parts[0], 'abc.def.ghi', 'x', `${parts[0]}.${parts[1]}.`, '..', `${u.token}garbage`]) {
    assert.equal((await get(tok)).status, 401, tok.slice(0, 40));
  }
});

t('jwt: alg=none (imzasız) token ve alg karışıklığı → 401', async () => {
  const u = await sess();
  const payload = { ...claims(u), iat: now(), exp: now() + 3600 };
  const none = (alg) => `${b64u({ alg, typ: 'JWT' })}.${b64u(payload)}.`;
  for (const alg of ['none', 'None', 'NONE', 'nOnE']) assert.equal((await get(none(alg))).status, 401, `alg=${alg}`);
  // imza kısmı dolu ama alg none
  assert.equal((await get(`${b64u({ alg: 'none', typ: 'JWT' })}.${b64u(payload)}.${jwt.decode(u.token, { complete: true }).signature}`)).status, 401);
  // HS256 başlığı ama imza yok / boş
  assert.equal((await get(`${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u(payload)}.`)).status, 401);
  // alg başlığı değiştirilmiş (HS512 başlığı, HS256 imzası)
  assert.equal((await get(`${b64u({ alg: 'HS512', typ: 'JWT' })}.${b64u(payload)}.${u.token.split('.')[2]}`)).status, 401);
  // RS/ES algoritmaları (sır ile HMAC karışıklığı)
  for (const alg of ['RS256', 'ES256', 'PS256', 'HS1', '']) assert.equal((await get(`${b64u({ alg, typ: 'JWT' })}.${b64u(payload)}.${u.token.split('.')[2]}`)).status, 401, `alg=${alg}`);
});

t('jwt: süresi dolmuş → 401 (exp geçmiş, nbf gelecek); sınırda geçerli', async () => {
  const u = await sess();
  assert.equal((await get(signRaw(claims(u, { exp: now() - 1 })))).status, 401, 'exp 1 sn önce');
  assert.equal((await get(signRaw(claims(u, { exp: now() - 3600 })))).status, 401);
  assert.equal((await get(signRaw(claims(u), { expiresIn: -10 }))).status, 401);
  assert.equal((await get(signRaw(claims(u, { nbf: now() + 600 }), { expiresIn: 3600 }))).status, 401, 'nbf gelecekte');
  assert.equal((await get(signRaw(claims(u), { expiresIn: 5 }))).status, 200, 'henüz geçerli');
});

t('jwt: exp alanı olmayan sonsuz ömürlü token reddedilmeli (sözleşme: erişim token\'ı 1 saat geçerlidir)', async () => {
  const u = await sess();
  const r = await get(signRaw(claims(u)));
  assert.equal(r.status, 401, `exp'siz token kabul edildi (${r.status}); sır sızarsa süresiz token üretilebilir ve kullanım süresi sınırsız olur`);
});

t('jwt: userId yok / sub yok / geçersiz biçim / olmayan kullanıcı → 401, asla 500', async () => {
  const u = await sess();
  const base = { tv: 0, fid: u.fid };
  const bad = [{}, { userId: null }, { userId: '' }, { userId: ' ' }, { userId: '0' }, { userId: '-1' }, { userId: '01' }, { userId: '1.5' }, { userId: '1e3' }, { userId: `${u.id} `}, { userId: ` ${u.id}` }, { userId: `${u.id}abc` },
    { userId: `${u.id} OR 1=1` }, { userId: `${u.id}; DROP TABLE users` }, { userId: "' OR '1'='1" }, { userId: '99999999999999999999999999' }, { userId: '18446744073709551616' }, { userId: '99999999' },
    { userId: [u.id] }, { userId: { $ne: 1 } }, { userId: true }, { userId: -1 }, { userId: 0 }, { userId: 1.5 }, { sub: '99999999' }, { sub: null }, { id: u.id }, { user_id: u.id }, { uid: u.id }];
  for (const c of bad) {
    const r = await get(signRaw({ ...base, ...c }, { expiresIn: 3600 }));
    assert.equal(r.status, 401, `${JSON.stringify(c)} → ${r.status} ${r.text.slice(0, 80)}`);
  }
});

t('jwt: userId\'siz + yalnızca "sub" ile kullanıcı kimliği taşıyan token kabul edilmemeli (sözleşme: kimlik userId claim\'inden)', async () => {
  const u = await sess();
  const r = await get(signRaw({ sub: u.id, tv: 0, fid: u.fid }, { expiresIn: 3600 }));
  // Sözleşme yalnızca userId taşıyan token üretildiğini söyler; sub yedeği belgelenmemiş. Bilgilendirici: kabul ediliyorsa belgesiz giriş yolu var.
  assert.equal(r.status, 401, `sub claim'i belgesiz bir kimlik yolu olarak kabul ediliyor (${r.status})`);
});

t('jwt: başka kullanıcının id\'si — token A için imzalı, userId B ise B\'nin tv/fid eşleşmesi gerekir', async () => {
  const a = await sess(), b = await sess();
  // A'nın aile kimliği B'ye ait değil → B adına istek reddedilir
  assert.equal((await get(signRaw({ userId: b.id, tv: 0, fid: a.fid }, { expiresIn: 3600 }))).status, 401);
  // fid olmadan (legacy) yalnız tv tutarsa kabul edilir; bu yalnız sır sahibi tarafından üretilebilir → davranış: B'nin verisi dönmeli, A'nınki değil
  const r = await get(signRaw({ userId: b.id, tv: 0 }, { expiresIn: 3600 }));
  if (r.status === 200) assert.equal(r.json.data.id, b.id);
  // Kullanıcı kimliği hep token'dan: URL/gövde ile başka kullanıcı adına yazma yok
  assert.equal((await api(`/users/${b.id}/access`, { method: 'POST', token: a.token, body: { viewer_id: a.id } })).status >= 400, true);
});

t('jwt: refresh token / rastgele opak değer / eski token Bearer olarak kullanılamaz', async () => {
  const u = await sess();
  assert.equal((await get(u.refresh)).status, 401);
  assert.equal((await get('A'.repeat(43))).status, 401);
});

t('jwt: tüm korumalı uç grupları geçersiz token\'da 401 döner (kimlik doğrulama atlanamaz)', async () => {
  const paths = [['GET', '/me'], ['GET', '/users/me'], ['DELETE', '/users/me'], ['GET', '/me/devices'], ['POST', '/me/devices'], ['GET', '/me/access'], ['GET', '/me/notifications'], ['GET', '/me/contacts'], ['GET', '/profiles'], ['POST', '/profiles'], ['GET', '/users/1/summary'], ['POST', '/measurements/batch'], ['PUT', '/devices/1/transfer'], ['GET', '/events/1'], ['PUT', '/access/1'], ['POST', '/support/tickets'], ['GET', '/me/push-tokens'], ['POST', '/me/push-tokens']];
  for (const [method, p] of paths) {
    for (const token of [undefined, 'garbage', signRaw({ userId: '1' }, {}, 'yanlis-sir')]) {
      const r = await api(p, { method, token, body: method === 'GET' ? undefined : {} });
      assert.equal(r.status, 401, `${method} ${p} token=${String(token).slice(0, 10)} → ${r.status}`);
    }
  }
  // Herkese açık uçlar
  assert.equal((await api('/health')).status, 200);
});

t('jwt: erişim token\'ı yanıtlarında Cache-Control: no-store; hata yanıtlarında da', async () => {
  const u = await sess();
  assert.match((await get(u.token)).headers.get('cache-control') ?? '', /no-store/);
  assert.match((await get('garbage')).headers.get('cache-control') ?? '', /no-store/);
});

t('jwt: yetkisiz isteklerde hata gövdesi iç ayrıntı sızdırmaz (stack, SQL, sır)', async () => {
  const u = await sess();
  const texts = [];
  for (const tok of ['garbage', signRaw(claims(u), { expiresIn: -5 }), signRaw({ userId: "x' OR 1=1" }, { expiresIn: 60 })]) texts.push((await get(tok)).text);
  for (const x of texts) {
    assert.equal(/stack|at .*\.js|SELECT|mysql|ER_|secret|ulgen_jwt|jsonwebtoken/i.test(x), false, x);
  }
});

t('yapılandırma: production\'da JWT_SECRET tanımsızsa uygulama başlamamalı / sabit varsayılan sırla çalışmamalı', async () => {
  // .env yüklenmesin diye cwd geçici dizin; yalnızca boolean yazdırılır (sır içeriği yazdırılmaz)
  const envPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../src/config/env.js');
  const code = `try { const { env } = await import(${JSON.stringify(envPath)}); console.log(JSON.stringify({ loaded: true, defaultSecret: env.JWT_SECRET === 'ulgen_jwt_secret_key' })); } catch (e) { console.log(JSON.stringify({ loaded: false })); }`;
  const clean = { PATH: process.env.PATH, NODE_ENV: 'production' };
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: os.tmpdir(), env: clean, encoding: 'utf8' });
  const out = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.ok(out.loaded === false || out.defaultSecret === false, 'NODE_ENV=production ve JWT_SECRET yok iken kaynaktaki sabit sır (herkesçe bilinen) kullanılıyor: herkes geçerli JWT üretebilir');
});

await runSuite('roles_jwt', cases);
