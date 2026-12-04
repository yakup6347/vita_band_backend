// Enjeksiyon, mass assignment, prototype pollution, JWT ve dosya güvenliği.
// Çalıştırma: QA_DB=qa_security_test node tests/qa/security/injection-jwt-files.test.mjs
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import * as H from '../harness.mjs';
import { api, runSuite, register, sample, uniq, iso, pool, generateToken, PASSWORD } from '../harness.mjs';
import { buildWorld, upload, PNG, invite, accept, markerRules } from './fixtures.mjs';

let w;
const b64u = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const decode = (t) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
const get = (p, token) => api(p, { token });
const never5xx = (r, ctx) => assert.ok(r.status < 500, `5xx: ${ctx} -> ${r.status} ${r.text.slice(0, 200)}`);

const OBJ_PROTO_KEYS = Object.getOwnPropertyNames(Object.prototype).sort().join(',');

const cases = [['kurulum', async () => { w = await buildWorld(); }]];

// ---------- SQL enjeksiyonu: yol parametreleri ----------
const ID_PAYLOADS = ['1%20OR%201%3D1', '1%27', '1%27%20OR%20%271%27%3D%271', '1%3BSELECT%20SLEEP(5)', '1%2F**%2FOR%2F**%2F1%3D1', '-1', '0', '1.0', '01', '1e1', '0x1', '%201', '1%20',
  '%00', '%D9%A1', '%EF%BC%99', 'null', 'undefined', 'true', '%5B%5D', '%7B%7D', '1%0A', '..%2F..%2Fetc%2Fpasswd', '%2e%2e%2f1', '1%20UNION%20SELECT%20password_hash%20FROM%20users'];
const BIG = ['99999999999999999999999999', '18446744073709551616', '9223372036854775808'];
cases.push(['SQLi: sayısal kimlik yerine enjeksiyon dizeleri 400 döner (asla 200/5xx), 3 sn\'den uzun sürmez', async () => {
  const mk = (p) => [
    ['GET', `/profiles/${p}`], ['GET', `/profiles/${p}/measurements/latest`], ['GET', `/profiles/${p}/measurements`], ['GET', `/profiles/${p}/summary`], ['GET', `/profiles/${p}/events`],
    ['GET', `/profiles/${p}/thresholds`], ['GET', `/profiles/${p}/photo`], ['GET', `/events/${p}`], ['GET', `/me/devices/${p}/status`], ['GET', `/me/devices/${p}/connection-events`],
    ['GET', `/users/${p}/measurements`], ['PUT', `/me/access/${p}`], ['DELETE', `/me/access/${p}`], ['PUT', `/access/${p}`], ['GET', `/support/tickets/${p}`],
    ['PUT', `/me/notifications/${p}/read`], ['DELETE', `/me/contacts/${p}`], ['DELETE', `/me/push-tokens/${p}`], ['PUT', `/devices/${p}/transfer`], ['PUT', `/me/events/${p}`],
    ['DELETE', `/me/devices/${p}`], ['POST', `/me/devices/${p}/heartbeat`], ['DELETE', `/profiles/${p}`], ['PUT', `/profiles/${p}`], ['DELETE', `/profiles/${p}/photo`],
    ['POST', `/profiles/${p}/devices`], ['DELETE', `/profiles/${w.p1}/devices/${p}`], ['GET', `/users/${w.A.id}/thresholds?profile_id=${p}`], ['GET', `/me/thresholds?profile_id=${p}`],
  ];
  const bad = [];
  for (const tok of [w.A.token, w.F1.token]) {
    for (const pl of ID_PAYLOADS) for (const [m, p] of mk(pl)) {
      const t0 = Date.now();
      const r = await api(p, { method: m, token: tok, body: ['POST', 'PUT'].includes(m) ? { action: 'accept', first_name: 'x', last_name: 'y', description: null, device_id: '1' } : undefined });
      if (Date.now() - t0 > 3000) bad.push(`YAVAŞ ${m} ${p}`);
      if (r.status >= 500 || r.status === 200 || r.status === 201) bad.push(`${m} ${p} -> ${r.status} ${r.text.slice(0, 100)}`);
      else if (r.status === 404 && !/profile_id=|devices\/[^/]+\/heartbeat|\/me\/contacts\//.test(p) && !pl.includes('%00')) bad.push(`(400 beklenirdi) ${m} ${p} -> 404`);
    }
  }
  assert.equal(bad.length, 0, `\n${[...new Set(bad)].slice(0, 30).join('\n')}`);
}]);
cases.push(['SQLi: bigint sınırını aşan kimlikler 5xx üretmez, veri döndürmez', async () => {
  const bad = [];
  for (const pl of BIG) for (const p of [`/profiles/${pl}`, `/events/${pl}`, `/me/devices/${pl}/status`, `/users/${pl}/events`, `/support/tickets/${pl}`, `/profiles/${pl}/photo`, `/me/measurements?device_id=${pl}`]) {
    const r = await get(p, w.A.token);
    if (r.status >= 500 || (r.status === 200 && /"(measurements|events)":\[\{/.test(r.text))) bad.push(`${p} -> ${r.status} ${r.text.slice(0, 120)}`);
  }
  for (const body of [{ viewer_id: BIG[0], profile_id: w.p1 }, { viewer_id: w.F2.id, profile_id: BIG[0] }, { viewer_id: w.F2.id, profile_ids: [BIG[0]] }]) {
    const r = await api('/me/access', { method: 'POST', token: w.A.token, body });
    if (r.status >= 500) bad.push(`/me/access ${JSON.stringify(body)} -> ${r.status} ${r.text.slice(0, 150)}`);
  }
  assert.equal(bad.length, 0, `\n${bad.join('\n')}`);
}]);

// ---------- Sorgu parametresi / filtre / sıralama ----------
const QVALS = ["1 OR 1=1", "' OR '1'='1", '1;DROP TABLE users;--', '-1', '0', '999999999999999999999', 'NaN', 'Infinity', '1e309', 'abc', '', '%00', 'null', 'undefined', '0x10', '1e2',
  '+275760-09-13T00:00:00.000Z', '-000001-01-01', '0000-00-00', '9999-12-31T23:59:59.999Z', '1000-01-01', '2026-02-30', '2026-13-01T00:00:00Z', "2026-01-01' OR '1'='1"];
const QKEYS = ['page', 'limit', 'status', 'event_type', 'severity', 'start_date', 'end_date', 'device_id', 'sort', 'order', 'order_by', 'orderBy', 'filter', 'where', 'q', 'user_id', 'owner_id',
  'viewer_id', 'profile_id', 'include_inactive', 'unexpected', 'category', 'type', 'read', 'fields', 'select'];
const QENDPOINTS = (W) => ['/me/events', '/me/measurements', '/me/notifications', '/support/tickets', `/me/devices/${W.d1}/connection-events`, `/profiles/${W.p1}/events`, `/profiles/${W.p1}/measurements`,
  `/users/${W.A.id}/events`, `/users/${W.A.id}/measurements`, '/me/summary', '/me/devices?include_inactive=true', '/me/thresholds', `/users/${W.A.id}/thresholds`];
cases.push(['SQLi/fuzz: sorgu parametreleri (anahtar × değer) hiçbir uçta 5xx üretmez', async () => {
  const bad = [];
  for (const ep of QENDPOINTS(w)) for (const k of QKEYS) {
    for (const v of QVALS) {
      const sep = ep.includes('?') ? '&' : '?';
      const r = await get(`${ep}${sep}${encodeURIComponent(k)}=${encodeURIComponent(v)}`, w.A.token);
      if (r.status >= 500) bad.push(`${ep} ${k}=${v} -> ${r.status} ${r.text.slice(0, 160)}`);
    }
  }
  assert.equal(bad.length, 0, `\n${bad.slice(0, 25).join('\n')}\n(toplam ${bad.length})`);
}]);
cases.push(['SQLi/fuzz: dizi/nesne/tekrarlı sorgu biçimleri (qs) 5xx üretmez', async () => {
  const forms = ['status[]=pending', 'status[$ne]=x', 'status[a][b]=c', 'page[]=1&page[]=2', 'limit[$gt]=0', 'device_id[]=1', 'device_id[a]=1', 'start_date[]=2020-01-01', 'start_date[a]=b', 'end_date[]=x&end_date[]=y',
    'status=pending&status=resolved', 'limit=1&limit=2', 'event_type[]=fall', 'severity[a]=critical', '__proto__[x]=1', 'constructor[prototype][x]=1', 'profile_id[]=1', 'unexpected[]=true', 'page=1.5&limit=2.5',
    'a[b][c][d][e][f][g][h][i][j][k]=1', 'limit=1e2', 'page=99999999999999', 'page=9007199254740993&limit=100', 'x=' + 'A'.repeat(20000)];
  const bad = [];
  for (const ep of QENDPOINTS(w)) for (const f of forms) {
    const r = await get(`${ep}${ep.includes('?') ? '&' : '?'}${f}`, w.A.token);
    if (r.status >= 500) bad.push(`${ep}?${f.slice(0, 60)} -> ${r.status} ${r.text.slice(0, 160)}`);
  }
  assert.equal(bad.length, 0, `\n${bad.slice(0, 25).join('\n')}\n(toplam ${bad.length})`);
  assert.equal(Object.getOwnPropertyNames(Object.prototype).sort().join(','), OBJ_PROTO_KEYS, 'Object.prototype değişti');
  assert.equal(({}).x, undefined);
}]);
cases.push(['Sorgu ile kapsam genişletme: user_id/owner_id/profile_id/viewer_id parametreleri başkasının verisini açmaz', async () => {
  const rules = markerRules(w);
  const forbidden = [...rules.all.p1Only, ...rules.all.p2Only, ...rules.all.ownerOnly];
  const bad = [];
  const q = `user_id=${w.A.id}&owner_id=${w.A.id}&viewer_id=${w.A.id}&profile_id=${w.p1}&device_id=${w.d1}&profileId=${w.p1}&userId=${w.A.id}`;
  for (const ep of ['/me/events', '/me/measurements', '/me/measurements/latest', '/me/summary', '/me/notifications', '/me/contacts', '/me/devices', '/support/tickets', '/me/thresholds', '/me/access', '/profiles', `/me/devices/${w.d1}/status`]) {
    const r = await get(`${ep}?${q}`, w.B.token);
    for (const m of forbidden) if (r.text.includes(m)) bad.push(`B ${ep} -> işaretçi ${m} (${r.status})`);
    if (r.status === 200 && ep === '/me/events') assert.ok(r.json.data.events.every((e) => e.user_id === w.B.id));
  }
  // izleyici: kapsam genişletme
  for (const [who, deny] of [['F1', [w.key2, w.p2Name]], ['F4', [w.key1, w.key3, w.p1Name]]]) {
    for (const ep of [`/users/${w.A.id}/events`, `/users/${w.A.id}/measurements`, `/users/${w.A.id}/summary`, `/profiles`]) {
      const r = await get(`${ep}?profile_id=${who === 'F1' ? w.p2 : w.p1}&user_id=${w.B.id}&owner_id=${w.B.id}&device_id=${who === 'F1' ? w.d2 : w.d1}&viewer_id=${w.A.id}`, w[who].token);
      for (const m of deny) if (r.text.includes(m)) bad.push(`${who} ${ep} -> ${m}`);
      if (r.status === 200 && r.text.includes(w.keyB)) bad.push(`${who} ${ep} B verisi`);
    }
  }
  assert.equal(bad.length, 0, `\n${bad.join('\n')}`);
}]);
cases.push(['Gövde enjeksiyonu: metin alanlarına SQL/HTML/NUL/çok uzun değerler 5xx üretmez ve sorguyu bozmaz', async () => {
  const evil = ["'; DROP TABLE users;--", "\" OR 1=1 --", '<script>alert(1)</script>', 'a\u0000b', '\\', '%', '_', 'A'.repeat(100000), '\ud800', '😀'.repeat(300), "Robert'); DROP TABLE profiles;--"];
  const pwOf = (v) => (v.isWellFormed() ? v : 'WellFormed123'); // lone surrogate parolası ayrı alt süreç testinde (bcryptjs çökmesi)
  const bad = [];
  for (const v of evil) {
    for (const [m, p, body] of [
      ['POST', '/profiles', { first_name: v, last_name: v, description: v }], ['PUT', `/profiles/${w.p2}`, { first_name: v, last_name: v, description: v }],
      ['POST', '/me/contacts', { full_name: v, phone_number: v }], ['POST', '/support/tickets', { category: 'bug', subject: v, message: v, error_code: v, os_version: v, device_model: v }],
      ['POST', '/me/devices', { device_code: v, name: v }], ['POST', '/auth/login', { email: v, password: pwOf(v) }], ['POST', '/auth/register', { full_name: v, email: v, password: pwOf(v) }],
      ['POST', '/auth/forgot-password', { email: v }], ['POST', '/auth/refresh', { refresh_token: v }], ['POST', '/auth/reset-password', { token: v, new_password: pwOf(v) }],
      ['POST', '/auth/verify-email', { email: v, code: v }], ['POST', '/me/push-tokens', { provider: v, platform: v, installation_id: v, token: v }],
      ['POST', '/me/access', { viewer_id: v, profile_id: v }], ['PUT', `/me/events/${w.e3}`, { action: v, resolution_reason: v }],
      ['POST', `/me/devices/${w.d1}/events`, { event_key: v, event_type: v, detected_at: v, activity_code: v, description: v }],
      ['POST', `/me/devices/${w.d1}/measurements`, { measurements: [{ sample_id: v, measured_at: v, activity_code: v }] }],
      ['PUT', `/devices/${w.d1}/transfer`, { action: v, to_email: v, password: pwOf(v), target_profile_id: v }],
    ]) {
      const r = await api(p, { method: m, token: p.startsWith('/auth') ? undefined : w.A.token, body });
      if (r.status >= 500) bad.push(`${m} ${p} (${v.slice(0, 20)}) -> ${r.status} ${r.text.slice(0, 120)}`);
    }
  }
  const [[u]] = await pool.query('SELECT COUNT(*) n FROM users'); assert.ok(Number(u.n) > 5, 'users tablosu bozulmadı');
  assert.equal(bad.length, 0, `\n${[...new Set(bad)].slice(0, 25).join('\n')}`);
}]);

// ---------- Mass assignment ----------
cases.push(['Mass assignment: kayıt — is_active/email_verified_at/token_version/id/password_hash alanları yok sayılır, bilinmeyen rol reddedilir', async () => {
  const email = `${uniq('mass')}@example.com`;
  const r = await api('/auth/register', { method: 'POST', body: { full_name: 'Mass', email, password: PASSWORD, role: 'follower', is_active: false, email_verified_at: iso(), email_verified: true, token_version: 77, id: '999999', password_hash: 'x', created_at: '2000-01-01T00:00:00Z', deleted_at: iso(), is_admin: true } });
  assert.equal(r.status, 201, r.text);
  const [[u]] = await pool.query('SELECT * FROM users WHERE email = ?', [email]);
  assert.equal(Number(u.is_active), 1); assert.equal(u.email_verified_at, null); assert.equal(Number(u.token_version), 0); assert.notEqual(String(u.id), '999999'); assert.notEqual(u.password_hash, 'x');
  assert.equal(u.role, 'follower'); assert.equal(u.deleted_at, null); assert.ok(new Date(u.created_at).getFullYear() >= 2026);
  for (const role of ['admin', 'ADMIN', 'root', '', ['monitored'], { $ne: 1 }, 1, true]) {
    const e2 = `${uniq('mr')}@example.com`;
    const x = await api('/auth/register', { method: 'POST', body: { full_name: 'R', email: e2, password: PASSWORD, role } });
    assert.ok([400, 422].includes(x.status), `rol ${JSON.stringify(role)} -> ${x.status}`);
    const [[c]] = await pool.query('SELECT COUNT(*) n FROM users WHERE email = ?', [e2]); assert.equal(Number(c.n), 0);
  }
}]);
cases.push(['Mass assignment: profil oluşturma/güncelleme user_id/deleted_at/photo_key/id alanlarını yok sayar', async () => {
  const c = await api('/profiles', { method: 'POST', token: w.M1.token, body: { first_name: 'M', last_name: 'M', user_id: w.B.id, deleted_at: iso(), photo_key: 'a'.repeat(32) + '.png', id: '7777', photo_content_type: 'text/html' } });
  assert.equal(c.status, 201, c.text);
  const pid = c.json.data.profile.id;
  let [[row]] = await pool.query('SELECT * FROM profiles WHERE id = ?', [pid]);
  assert.equal(String(row.user_id), w.M1.id); assert.equal(row.deleted_at, null); assert.equal(row.photo_key, null); assert.notEqual(String(row.id), '7777');
  const u = await api(`/profiles/${pid}`, { method: 'PUT', token: w.M1.token, body: { first_name: 'N', last_name: 'N', description: null, user_id: w.B.id, deleted_at: iso(), photo_key: 'b'.repeat(32) + '.png', created_at: '2000-01-01' } });
  assert.equal(u.status, 200, u.text);
  [[row]] = await pool.query('SELECT * FROM profiles WHERE id = ?', [pid]);
  assert.equal(String(row.user_id), w.M1.id); assert.equal(row.deleted_at, null); assert.equal(row.photo_key, null); assert.ok(new Date(row.created_at).getFullYear() >= 2026);
  assert.equal(u.json.data.profile.photo_url, null);
}]);
cases.push(['Mass assignment: cihaz/kişi/push/destek/tercih/erişim/olay/ölçüm gövdelerinde user_id, owner_id, is_active, status vb. yok sayılır', async () => {
  const N = await register(); // temiz sahip
  const prof = await api('/profiles', { method: 'POST', token: N.token, body: { first_name: 'N', last_name: 'N' } });
  const np = prof.json.data.profile.id;
  // cihaz
  const dc = uniq('GBMASS');
  const d = await api('/me/devices', { method: 'POST', token: N.token, body: { device_code: dc, name: 'x', user_id: w.B.id, is_active: false, profile_id: w.pB, retired_at: iso(), applied_config_version: 999, role: 'admin' } });
  assert.equal(d.status, 201, d.text);
  let [[dr]] = await pool.query('SELECT * FROM devices WHERE device_code = ?', [dc]);
  assert.equal(String(dr.user_id), N.id); assert.equal(Number(dr.is_active), 1); assert.equal(dr.profile_id, null); assert.equal(dr.retired_at, null); assert.ok(Number(dr.applied_config_version ?? 0) !== 999);
  const did = String(dr.id);
  // eşleştirme ile cihaz kaydı
  const pair = await api(`/profiles/${np}/devices`, { method: 'POST', token: N.token, body: { device_code: uniq('GBMASS2'), name: 'y', user_id: w.B.id, profile_id: w.pB } });
  assert.equal(pair.status, 201, pair.text);
  const [[pr]] = await pool.query('SELECT user_id, profile_id FROM devices WHERE id = ?', [pair.json.data.device.id]);
  assert.equal(String(pr.user_id), N.id); assert.equal(String(pr.profile_id), np);
  // kişi
  const c = await api('/me/contacts', { method: 'POST', token: N.token, body: { full_name: 'K', phone_number: '+905559998877', user_id: w.B.id, is_active: false, phone_verified_at: iso(), priority: 1 } });
  assert.equal(c.status, 201, c.text);
  const [[cr]] = await pool.query('SELECT * FROM contacts WHERE phone_number = ?', ['+905559998877']);
  assert.equal(String(cr.user_id), N.id); assert.equal(Number(cr.is_active), 1); assert.equal(cr.phone_verified_at, null, 'telefon doğrulama zamanı istemciden set edilemez');
  // push
  const pt = await api('/me/push-tokens', { method: 'POST', token: N.token, body: { provider: 'fcm', platform: 'ios', installation_id: uniq('IN'), token: 'TOK' + uniq('t'), user_id: w.B.id, is_active: false, token_version: 999, revoked_at: iso() } });
  assert.equal(pt.status, 201, pt.text);
  const [[ptr]] = await pool.query('SELECT user_id, is_active, token_version, revoked_at FROM push_tokens WHERE id = ?', [pt.json.data.id]);
  assert.equal(String(ptr.user_id), N.id); assert.equal(Number(ptr.is_active), 1); assert.ok(Number(ptr.token_version) < 999); assert.equal(ptr.revoked_at, null);
  // destek
  const t = await api('/support/tickets', { method: 'POST', token: N.token, body: { category: 'bug', subject: 's', message: 'm', user_id: w.B.id, status: 'closed', id: '5000', created_at: '2000-01-01T00:00:00Z' } });
  assert.equal(t.status, 201, t.text);
  const [[tr]] = await pool.query('SELECT user_id, status, created_at FROM support_tickets WHERE id = ?', [t.json.data.ticket?.id ?? t.json.data.id]);
  assert.equal(String(tr.user_id), N.id); assert.equal(tr.status, 'open'); assert.ok(new Date(tr.created_at).getFullYear() >= 2026);
  // tercih
  const [[prefB0]] = [(await pool.query('SELECT * FROM notification_preferences WHERE user_id = ?', [w.B.id]))[0]];
  const pf = await api('/me/notification-preferences', { method: 'PUT', token: N.token, body: { push_enabled: false, user_id: w.B.id } });
  assert.ok([200, 422].includes(pf.status), pf.text);
  const [[prefB1]] = [(await pool.query('SELECT * FROM notification_preferences WHERE user_id = ?', [w.B.id]))[0]];
  assert.deepEqual(prefB1 ?? null, prefB0 ?? null, 'B tercihleri değişmedi');
  // erişim daveti
  const v = await register({ role: 'follower' });
  const a = await api('/me/access', { method: 'POST', token: N.token, body: { viewer_id: v.id, profile_id: np, owner_id: w.B.id, status: 'accepted', accepted_at: iso(), id: '9000', revoked_at: iso() } });
  assert.equal(a.status, 201, a.text);
  const [[ar]] = await pool.query('SELECT * FROM access_permissions WHERE id = ?', [a.json.data.id]);
  assert.equal(String(ar.owner_id), N.id); assert.equal(ar.status, 'pending'); assert.equal(ar.accepted_at, null); assert.equal(ar.revoked_at, null);
  assert.equal((await api(`/profiles/${np}`, { token: v.token })).status, 404, 'status alanı gövdeden kabul edilmiş sayılmaz');
  // olay
  const ev = await api(`/me/devices/${pair.json.data.device.id}/events`, { method: 'POST', token: N.token, body: { event_key: uniq('MK'), event_type: 'manual_sos', detected_at: iso(-100), activity_code: 'rest', user_id: w.B.id, profile_id: w.pB, device_id: w.dB, status: 'resolved', severity: 'warning', resolved_at: iso(), is_test: true, id: '8000' } });
  assert.equal(ev.status, 201, ev.text);
  const [[er]] = await pool.query('SELECT * FROM events WHERE id = ?', [ev.json.data.event.id]);
  assert.equal(String(er.user_id), N.id); assert.equal(String(er.profile_id), np); assert.equal(String(er.device_id), String(pair.json.data.device.id)); assert.equal(er.status, 'escalated'); assert.equal(er.severity, 'critical'); assert.equal(Number(er.is_test), 0); assert.equal(er.resolved_at, null);
  // olay güncelleme
  const up = await api(`/me/events/${ev.json.data.event.id}`, { method: 'PUT', token: N.token, body: { action: 'resolve', user_id: w.B.id, status: 'cancelled', profile_id: w.pB, severity: 'warning' } });
  assert.equal(up.status, 200, up.text);
  const [[er2]] = await pool.query('SELECT * FROM events WHERE id = ?', [er.id]);
  assert.equal(er2.status, 'resolved'); assert.equal(String(er2.user_id), N.id); assert.equal(String(er2.profile_id), np); assert.equal(er2.severity, 'critical');
  // ölçüm
  const sid = uniq('MS');
  const ms = await api(`/me/devices/${pair.json.data.device.id}/measurements`, { method: 'POST', token: N.token, body: { measurements: [{ ...sample({ sample_id: sid }), user_id: w.B.id, profile_id: w.pB, device_id: w.dB, id: '5', received_at: '2000-01-01T00:00:00Z' }] } });
  assert.equal(ms.status, 200, ms.text);
  const [[mr]] = await pool.query('SELECT * FROM measurements WHERE sample_id = ?', [sid]);
  assert.equal(String(mr.device_id), String(pair.json.data.device.id)); assert.equal(String(mr.profile_id), np); assert.ok(new Date(mr.received_at).getFullYear() >= 2026);
  // eşik (kendi profili) — B'nin ayarı değişmemeli
  const [[bBefore]] = [(await pool.query('SELECT config_version, hr_warning_low_bpm FROM profile_thresholds WHERE profile_id = ?', [w.pB]))[0]];
  const own = await api(`/profiles/${np}/thresholds`, { token: N.token });
  const { sync, config_up_to_date, profile_id, config_version, ...tb } = own.json.data;
  const pu = await api(`/profiles/${np}/thresholds`, { method: 'PUT', token: N.token, body: { ...tb, user_id: w.B.id, profile_id: w.pB, config_version: 999 } });
  assert.equal(pu.status, 200, pu.text);
  const [[bAfter]] = [(await pool.query('SELECT config_version, hr_warning_low_bpm FROM profile_thresholds WHERE profile_id = ?', [w.pB]))[0]];
  assert.deepEqual(bAfter, bBefore, 'B eşikleri etkilenmedi');
  const [[nr]] = await pool.query('SELECT config_version, user_id FROM profile_thresholds WHERE profile_id = ?', [np]);
  assert.ok(Number(nr.config_version) < 999); assert.equal(String(nr.user_id), N.id);
}]);

// ---------- Prototype pollution ----------
cases.push(['Prototype pollution: __proto__/constructor/prototype gövdeleri Object.prototype\'ı kirletmez, 5xx üretmez', async () => {
  const raw = [
    '{"__proto__":{"polluted":"yes","isAdmin":true,"role":"admin"},"constructor":{"prototype":{"polluted2":"yes"}}}',
    '{"a":{"__proto__":{"polluted":"yes"}},"profile_ids":{"__proto__":{"polluted":"yes"}}}',
    '{"__proto__":null,"constructor":null,"prototype":null,"hasOwnProperty":1,"toString":"x","valueOf":1}',
    '[{"__proto__":{"polluted":"yes"}}]',
  ];
  const targets = [
    ['POST', '/auth/register', false], ['POST', '/auth/login', false], ['POST', '/auth/refresh', false], ['POST', '/auth/forgot-password', false], ['POST', '/auth/reset-password', false],
    ['POST', '/auth/verify-email', false], ['POST', '/auth/logout', false], ['POST', '/profiles', true], ['PUT', `/profiles/${w.p2}`, true], ['PUT', `/profiles/${w.p2}/thresholds`, true], ['PUT', '/me/thresholds', true],
    ['PUT', '/me/fall-thresholds/rest', true], ['POST', '/me/access', true], ['PUT', `/me/access/${w.acc.F2}`, true], ['POST', '/me/contacts', true], ['POST', '/me/devices', true], ['POST', '/me/push-tokens', true],
    ['PUT', '/me/notification-preferences', true], ['POST', '/support/tickets', true], ['POST', `/me/devices/${w.d1}/measurements`, true], ['POST', `/me/devices/${w.d1}/events`, true], ['POST', `/me/devices/${w.d1}/heartbeat`, true],
    ['POST', `/me/devices/${w.d1}/status`, true], ['POST', '/measurements/batch', true], ['PUT', `/devices/${w.d1}/transfer`, true], ['PUT', `/me/events/${w.e3}`, true], ['DELETE', '/users/me', true],
    ['POST', `/profiles/${w.p1}/access`, true], ['POST', `/profiles/${w.p1}/thresholds/sync`, true], ['POST', `/profiles/${w.p1}/devices`, true],
  ];
  const bad = [];
  for (const body of raw) for (const [m, p, auth] of targets) {
    // DELETE /users/me yanlış şifreyle: hesap silinmez (403/422)
    const r = await api(p, { method: m, token: auth ? (p === '/users/me' ? w.M1.token : w.A.token) : undefined, body, headers: { 'Content-Type': 'application/json' } });
    if (r.status >= 500) bad.push(`${m} ${p} ${body.slice(0, 30)} -> ${r.status} ${r.text.slice(0, 120)}`);
    if (p === '/me/push-tokens' || p === '/profiles') { /* kayıt yan etkisi yok: doğrulama hatası beklenir */ }
  }
  for (const k of ['polluted', 'polluted2', 'isAdmin', 'role']) assert.equal(({})[k], undefined, `Object.prototype.${k} kirlendi`);
  assert.equal(Object.getOwnPropertyNames(Object.prototype).sort().join(','), OBJ_PROTO_KEYS);
  assert.equal(Object.keys(Array.prototype).length, 0);
  assert.equal(bad.length, 0, `\n${bad.slice(0, 25).join('\n')}`);
  const [[m1]] = await pool.query('SELECT is_active FROM users WHERE id = ?', [w.M1.id]); assert.equal(Number(m1.is_active), 1, 'şifresiz DELETE /users/me hesabı silmedi');
  const [[acc]] = await pool.query('SELECT status FROM access_permissions WHERE id = ?', [w.acc.F2]); assert.equal(acc.status, 'pending');
  // kirlenme sonrası yetki mantığı bozulmadı
  assert.equal((await get('/me/events', w.F1.token)).status, 403);
  assert.equal((await get(`/profiles/${w.p1}`, w.B.token)).status, 404);
}]);
cases.push(['Prototype pollution: iç içe eşik/ölçüm/olay nesneleri', async () => {
  const th = { ...w.thBody, fall_thresholds: JSON.parse('{"__proto__":{"polluted":"yes"}}'), activity_id: 0 };
  const body = JSON.stringify({ ...th, __proto__x: 1 }).replace('"__proto__x":1', '"__proto__":{"polluted":"yes"}');
  const r1 = await api(`/profiles/${w.p2}/thresholds`, { method: 'PUT', token: w.A.token, body, headers: { 'Content-Type': 'application/json' } });
  never5xx(r1, 'eşik'); 
  const r2 = await api(`/me/devices/${w.d2}/measurements`, { method: 'POST', token: w.A.token, body: '{"measurements":[{"__proto__":{"polluted":"yes"},"sample_id":"PP1","constructor":{"prototype":{"polluted":"yes"}}}]}', headers: { 'Content-Type': 'application/json' } });
  never5xx(r2, 'ölçüm');
  assert.equal(({}).polluted, undefined);
  const r3 = await api('/me/access', { method: 'POST', token: w.A.token, body: `{"viewer_id":"${w.F2.id}","profile_ids":["${w.p1}"],"__proto__":{"profile_id":"${w.pB}"}}`, headers: { 'Content-Type': 'application/json' } });
  never5xx(r3, 'erişim');
  const [[n]] = await pool.query('SELECT COUNT(*) n FROM access_permissions WHERE profile_id = ? AND viewer_id = ?', [w.pB, w.F2.id]);
  assert.equal(Number(n.n), 0, '__proto__ ile sahip olunmayan profile davet yazılamaz');
}]);

// ---------- JWT ----------
const mkSession = async () => {
  const u = await register();
  const tok = u.token; const p = decode(tok);
  return { ...u, claims: p };
};
cases.push(['JWT: taban çizgisi — geçerli token ve harness imzalı doğru claim\'ler 200', async () => {
  const u = await mkSession();
  assert.equal((await get('/me', u.token)).status, 200);
  const t = generateToken({ userId: u.id, tv: u.claims.tv, fid: u.claims.fid });
  assert.equal((await get('/me', t)).status, 200);
}]);
cases.push(['JWT: yanlış anahtarla imzalanmış (başka kullanıcı id\'li dahil) token 401', async () => {
  const u = await mkSession();
  for (const key of ['wrong-secret', 'secret', '', 'a'.repeat(64)]) {
    for (const alg of ['HS256', 'HS384', 'HS512']) {
      if (!key) continue;
      const t = jwt.sign({ userId: w.A.id, tv: 0, fid: u.claims.fid }, key, { algorithm: alg, expiresIn: 3600 });
      const r = await get('/me', t);
      assert.equal(r.status, 401, `${alg}/${key.slice(0, 6)} -> ${r.status}`);
      assert.equal((await get(`/profiles/${w.p1}`, t)).status, 401);
    }
  }
}]);
cases.push(['JWT: alg none (tüm yazım biçimleri, imzalı/imzasız) 401', async () => {
  const u = await mkSession();
  const payload = { userId: w.A.id, tv: 0, fid: u.claims.fid, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 };
  const sig = u.token.split('.')[2];
  for (const alg of ['none', 'None', 'NONE', 'nOnE']) {
    for (const tail of ['', sig, 'AAAA']) {
      const t = `${b64u({ alg, typ: 'JWT' })}.${b64u(payload)}.${tail}`;
      const r = await get('/me', t);
      assert.equal(r.status, 401, `${alg} sig="${tail.slice(0, 4)}" -> ${r.status} ${r.text}`);
    }
    assert.equal((await get('/me', `${b64u({ alg, typ: 'JWT' })}.${b64u(payload)}`)).status, 401);
  }
}]);
cases.push(['JWT: payload\'ı değiştirilmiş (userId → başka kullanıcı) ama imzası eski token 401', async () => {
  const u = await mkSession();
  const [h, , s] = u.token.split('.');
  for (const id of [w.A.id, w.B.id, '1', u.id]) {
    const forged = `${h}.${b64u({ ...u.claims, userId: id })}.${s}`;
    const r = await get('/me', forged);
    if (id === u.id) continue; // yeniden serileştirme aynı id: imza geçersiz olabilir; yalnızca farklı id'ler
    assert.equal(r.status, 401, `userId=${id} -> ${r.status}`);
  }
  // başlıkta alg değişimi
  const swap = `${b64u({ alg: 'HS512', typ: 'JWT' })}.${u.token.split('.')[1]}.${s}`;
  assert.equal((await get('/me', swap)).status, 401);
}]);
cases.push(['JWT: tv (token_version) manipülasyonu — yanlış/eksik/tür karışık tv 401; logout-all sonrası eski ve tv\'siz token 401', async () => {
  const u = await mkSession();
  for (const tv of [-1, 1, 999, 'x', null, [], {}, 1.5, true]) {
    const r = await get('/me', generateToken({ userId: u.id, tv, fid: u.claims.fid }));
    assert.equal(r.status, 401, `tv=${JSON.stringify(tv)} -> ${r.status}`);
  }
  assert.ok([401].includes((await get('/me', generateToken({ userId: u.id, tv: u.claims.tv + 1, fid: u.claims.fid }))).status));
  // logout-all: token_version artar
  const lo = await api('/auth/logout', { method: 'POST', body: { refresh_token: u.refresh, all_sessions: true } });
  assert.equal(lo.status, 200); assert.equal(lo.json.data.revoked_sessions, 1);
  assert.equal((await get('/me', u.token)).status, 401, 'eski erişim token\'ı hemen geçersiz');
  assert.equal((await get('/me', generateToken({ userId: u.id, fid: u.claims.fid }))).status, 401, 'tv alanı olmayan token artık kabul edilmez');
  assert.equal((await get('/me', generateToken({ userId: u.id, tv: 0, fid: u.claims.fid }))).status, 401);
  const l2 = await api('/auth/login', { method: 'POST', body: { email: u.email, password: PASSWORD } });
  assert.equal((await get('/me', l2.json.data.access_token)).status, 200, 'yeni giriş çalışır');
}]);
cases.push(['JWT: fid manipülasyonu — başka kullanıcının oturum ailesi / sahte / null / boş fid 401; kapatılan oturum 401', async () => {
  const u = await mkSession(); const other = await mkSession();
  for (const fid of [other.claims.fid, 'x', '', null, 0, [], {}, 'DROP TABLE', u.claims.fid + 'x', String(u.claims.fid).toUpperCase() === u.claims.fid ? 'zzz' : String(u.claims.fid).toUpperCase()]) {
    const r = await get('/me', generateToken({ userId: u.id, tv: u.claims.tv, fid }));
    if (fid !== undefined && String(fid) === String(u.claims.fid)) continue;
    // MySQL harf duyarsız karşılaştırma ile büyük/küçük harf değişimi aynı aileyi eşleştirebilir
    if (typeof fid === 'string' && fid.toLowerCase() === String(u.claims.fid).toLowerCase()) { assert.ok([200, 401].includes(r.status)); continue; }
    assert.equal(r.status, 401, `fid=${JSON.stringify(fid)} -> ${r.status}`);
  }
  // tek oturum kapatma: aynı JWT hemen geçersiz
  const lo = await api('/auth/logout', { method: 'POST', body: { refresh_token: u.refresh } });
  assert.equal(lo.json.data.revoked_sessions, 1);
  assert.equal((await get('/me', u.token)).status, 401);
  assert.equal((await get('/me', other.token)).status, 200, 'diğer kullanıcının oturumu etkilenmedi');
}]);
cases.push(['JWT (sözleşme belirsiz): fid claim\'i olmayan token, kapatılmış oturum denetimini atlar', async () => {
  const u = await mkSession();
  await api('/auth/logout', { method: 'POST', body: { refresh_token: u.refresh } });
  const r = await get('/me', generateToken({ userId: u.id, tv: u.claims.tv }));
  assert.equal(r.status, 401, `fid\'siz token kapatılmış oturumdan sonra ${r.status} (middleware yalnız fid varsa oturumu denetler: auth.middleware.js)`);
}]);
cases.push(['JWT: userId claim tür/biçim fuzz (doğru anahtarla imzalı) 5xx üretmez, 401 döner', async () => {
  const u = await mkSession();
  for (const userId of ['1 OR 1=1', "1' OR '1'='1", ['1'], { $ne: 0 }, 1.5, -1, '0', true, null, '', '01', '1;--', 'abc', 1e21, '99999999999999999999999']) {
    const r = await get('/me', generateToken({ userId, tv: 0, fid: u.claims.fid }));
    assert.equal(r.status, 401, `userId=${JSON.stringify(userId)} -> ${r.status} ${r.text}`);
  }
  // sub fallback: aynı kullanıcı için yalnız geçerli claim sayılır
  const r = await get('/me', generateToken({ sub: '1 OR 1=1', tv: 0 }));
  assert.equal(r.status, 401);
}]);
cases.push(['JWT: Authorization başlığı biçimleri — küçük harf bearer, Basic, boş, sorgu/çerez ile token 401', async () => {
  const u = await mkSession();
  const tok = u.token;
  for (const h of [`bearer ${tok}`, `BEARER ${tok}`, `Basic ${tok}`, 'Bearer', 'Bearer ', 'Bearer null', 'Bearer undefined', `Token ${tok}`, tok, `Bearer ${tok} ${tok}`, `Bearer ${tok}x`, `Bearer ${tok.split('.').slice(0, 2).join('.')}`, `Bearer ${u.refresh}`]) {
    const r = await api('/me', { headers: { Authorization: h } });
    assert.equal(r.status, 401, `"${h.slice(0, 30)}" -> ${r.status}`);
  }
  assert.equal((await api(`/me?access_token=${tok}`)).status, 401);
  assert.equal((await api(`/me?token=${tok}`)).status, 401);
  assert.equal((await api('/me', { headers: { Cookie: `token=${tok}; access_token=${tok}` } })).status, 401);
  assert.equal((await api('/me', { headers: { 'X-Access-Token': tok, 'X-Auth-Token': tok } })).status, 401);
  assert.equal((await api('/me', { headers: { Authorization: `Bearer ${tok}` } })).status, 200, 'taban çizgisi');
}]);
cases.push(['JWT: silinmiş hesabın token\'ı 401; refresh token erişim token\'ı olarak kullanılamaz; token başka uçta başka kullanıcı yetkisi vermez', async () => {
  const u = await mkSession();
  assert.equal((await api('/users/me', { method: 'DELETE', token: u.token, body: { password: PASSWORD } })).status, 200);
  assert.equal((await get('/me', u.token)).status, 401);
  assert.equal((await get('/profiles', u.token)).status, 401);
  const x = await mkSession();
  assert.equal((await get(`/users/${w.A.id}/events`, x.token)).status, 403);
}]);

// ---------- Dosya ----------
cases.push(['Dosya: yol geçişi — profil kimliği/fotoğraf yolunda ../ ve kodlanmış biçimleri dosya sistemine ulaşmaz', async () => {
  const base = H.baseUrl;
  const bad = [];
  const paths = ['/profiles/..%2F..%2F..%2Fetc%2Fpasswd/photo', '/profiles/%2e%2e%2f%2e%2e%2fetc%2fpasswd/photo', '/profiles/..%5C..%5Cwindows%5Cwin.ini/photo', `/profiles/${w.p1}/photo/../../../../etc/passwd`,
    `/profiles/${w.p1}/photo%2F..%2F..%2Fetc%2Fpasswd`, '/profiles/1%00.png/photo', `/profiles/${w.p1}/photo%00.png`, '/uploads/profile-photos/x.png', '/api/v1/uploads/profile-photos/x.png',
    '/uploads', '/profile-photos', '/static/uploads', '/api/v1/profile-photos/x.png', '/.env', '/api/v1/.env', '/package.json', '/../package.json', '/%2e%2e/package.json', '/src/app.js', '/uploads/../.env'];
  const root = base.replace('/api/v1', '');
  for (const p of paths) {
    for (const url of [base + p, root + p]) {
      let res;
      try { res = await fetch(url, { headers: { Authorization: `Bearer ${w.A.token}` } }); } catch { continue; }
      const text = await res.text();
      if (res.status === 200 && !(url.endsWith('/photo') && false)) bad.push(`${p} -> 200 ${text.slice(0, 60)}`);
      if (/root:.*:0:0|JWT_SECRET|DB_PASSWORD|"dependencies"|import express/i.test(text)) bad.push(`${p} -> hassas içerik`);
      if (res.status >= 500) bad.push(`${p} -> ${res.status}`);
    }
  }
  assert.equal(bad.length, 0, `\n${bad.join('\n')}`);
}]);
cases.push(['Dosya: yükleme — dosya adı/alan adı/MIME sahteciliği, ikinci dosya, aşırı boyut; saklanan anahtar rastgele ve yol dışına çıkmaz', async () => {
  const N = await register(); const pr = await api('/profiles', { method: 'POST', token: N.token, body: { first_name: 'F', last_name: 'F' } }); const pid = pr.json.data.profile.id;
  const html = Buffer.from('<html><script>alert(1)</script></html>' + ' '.repeat(40));
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' + ' '.repeat(20));
  const php = Buffer.from('<?php system($_GET["c"]); ?>' + ' '.repeat(20));
  for (const [name, buf, type, fn] of [['html', html, 'image/png', 'a.png'], ['svg', svg, 'image/svg+xml', 'a.svg'], ['php', php, 'image/jpeg', 'a.php.jpg'], ['kısa', Buffer.from('x'), 'image/png', 'a.png'], ['boş', Buffer.alloc(0), 'image/png', 'a.png']]) {
    const r = await upload(pid, buf, { token: N.token, type, filename: fn });
    assert.equal(r.status, 422, `${name} -> ${r.status} ${r.text.slice(0, 100)}`);
  }
  assert.equal((await upload(pid, PNG, { token: N.token, field: 'file' })).status, 422, 'yanlış alan adı');
  assert.equal((await upload(pid, PNG, { token: N.token, extra: true })).status, 422, 'ikinci dosya');
  assert.equal((await upload(pid, Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]), { token: N.token })).status, 413, 'aşırı boyut');
  for (const fn of ['../../../../tmp/evil.png', '..\\..\\evil.png', 'x\u0000.png', '/etc/passwd', 'a'.repeat(500) + '.png']) {
    const r = await upload(pid, PNG, { token: N.token, filename: fn });
    // NUL baytlı ad multipart ayrıştırıcısında bozuk istek sayılır (400); diğerleri yok sayılıp rastgele anahtarla saklanır
    if (fn.includes('\u0000')) { assert.equal(r.status, 400, r.text.slice(0, 100)); continue; }
    assert.equal(r.status, 200, `dosya adı ${fn.slice(0, 20)} -> ${r.status} ${r.text.slice(0, 100)}`);
    const [[row]] = await pool.query('SELECT photo_key FROM profiles WHERE id = ?', [pid]);
    assert.match(row.photo_key, /^[0-9a-f]{32}\.(png|jpg|webp)$/);
  }
  // PNG başlıklı gömülü betik: sunum başlıkları saldırıyı etkisiz kılar
  const poly = Buffer.concat([PNG.subarray(0, 40), Buffer.from('<script>alert(1)</script>')]);
  assert.equal((await upload(pid, poly, { token: N.token, type: 'text/html', filename: 'x.html' })).status, 200);
  const g = await fetch(`${H.baseUrl}/profiles/${pid}/photo`, { headers: { Authorization: `Bearer ${N.token}` } });
  assert.match(g.headers.get('content-type'), /^image\/png$/); assert.equal(g.headers.get('x-content-type-options'), 'nosniff'); assert.match(g.headers.get('content-security-policy'), /sandbox/);
}]);
cases.push(['Dosya: başkasının profiline yükleme/silme/okuma — izin yoksa dosya okunmadan 404/403 ve dosya değişmez', async () => {
  const [[before]] = await pool.query('SELECT photo_key FROM profiles WHERE id = ?', [w.p1]);
  const big = Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]);
  assert.equal((await upload(w.p1, PNG, { token: w.B.token })).status, 404);
  assert.equal((await upload(w.p1, big, { token: w.B.token })).status, 404, 'büyük dosya bile önce sahiplik kontrolüne takılır');
  assert.equal((await upload(w.p1, PNG, { token: w.F1.token })).status, 403);
  assert.equal((await upload(w.p1, PNG, { token: w.M1.token })).status, 404, 'izinli (salt okuma) kullanıcı fotoğraf değiştiremez');
  assert.equal((await upload(w.p1, PNG, {})).status, 401);
  assert.equal((await api(`/profiles/${w.p1}/photo`, { method: 'DELETE', token: w.M1.token })).status, 404);
  const [[after]] = await pool.query('SELECT photo_key FROM profiles WHERE id = ?', [w.p1]);
  assert.equal(after.photo_key, before.photo_key);
  assert.equal((await api(`/profiles/${w.p1}/photo`)).status, 401, 'anonim fotoğraf okuyamaz');
}]);
cases.push(['Dosya: profil silinince / izin iptalinde fotoğraf okunamaz; DB\'de değiştirilmiş yol anahtarı dosya sistemine çıkmaz', async () => {
  const N = await register(); const v = await register({ role: 'follower' });
  const pr = await api('/profiles', { method: 'POST', token: N.token, body: { first_name: 'F', last_name: 'F' } }); const pid = pr.json.data.profile.id;
  assert.equal((await upload(pid, PNG, { token: N.token })).status, 200);
  const id = await invite(N, v, pid); await accept(v, id);
  assert.equal((await get(`/profiles/${pid}/photo`, v.token)).status, 200);
  await api(`/me/access/${id}`, { method: 'DELETE', token: N.token });
  assert.equal((await get(`/profiles/${pid}/photo`, v.token)).status, 404);
  // yol anahtarı manipülasyonu (DB'ye erişimi olan saldırgan modeli: derinlemesine savunma)
  for (const key of ['../../../../etc/passwd', '../x.png', '/etc/passwd', 'a'.repeat(32) + '.png/../../x']) {
    // chk_profiles_photo_key bu anahtarları DB düzeyinde zaten reddeder (ilk savunma hattı); geçerse API de okumamalı.
    const stored = await pool.query('UPDATE profiles SET photo_key = ?, photo_content_type = ? WHERE id = ?', [key, 'image/png', pid]).then(() => true, (e) => { assert.ok(e.errno === 3819 || e.code === 'ER_DATA_TOO_LONG', String(e.code ?? e)); return false; });
    if (!stored) continue;
    const r = await get(`/profiles/${pid}/photo`, N.token);
    assert.ok(!/root:.*:0:0/.test(r.text), 'dosya sistemi içeriği sızdı');
    assert.notEqual(r.status, 200, `anahtar ${key} -> ${r.status}`);
    assert.ok(!/\/home\/|\/tmp\//.test(r.text), `hata iç dosya yolunu sızdırıyor: ${r.text.slice(0, 160)}`);
  }
  await pool.query('UPDATE profiles SET photo_key = NULL, photo_content_type = NULL, photo_updated_at = NULL WHERE id = ?', [pid]);
  assert.equal((await api(`/profiles/${pid}`, { method: 'DELETE', token: N.token })).status, 200);
  assert.equal((await get(`/profiles/${pid}/photo`, N.token)).status, 404);
}]);

// ---------- Veri sızıntısı (hata mesajları, bilgi) ----------
cases.push(['Hata mesajları: yetkisiz hatalar başka kullanıcının verisini/kimliğini içermez; 5xx yığın izi sızdırmaz', async () => {
  const rules = markerRules(w);
  const bad = [];
  const probes = [
    ['GET', `/profiles/${w.p1}`], ['GET', `/events/${w.e1}`], ['GET', `/users/${w.A.id}/events`], ['PUT', `/me/access/${w.acc.F1}`, { action: 'accept' }], ['DELETE', `/me/access/${w.acc.F1}`],
    ['PUT', `/me/notifications/${w.nA}/read`, {}], ['DELETE', `/me/push-tokens/${w.pt1}`], ['DELETE', `/me/contacts/${w.c1}`], ['GET', `/support/tickets/${w.t1}`], ['PUT', `/devices/${w.d1}/transfer`, { action: 'accept', transfer_code: 'AAAAA-BBBBB' }],
    ['POST', '/me/access', { viewer_id: w.A.id, profile_id: w.p1 }], ['POST', `/profiles/${w.p1}/devices`, { device_code: w.code1 }], ['POST', '/me/devices', { device_code: w.code1, name: 'x' }],
  ];
  for (const [m, p, b] of probes) {
    const r = await api(p, { method: m, token: w.B.token, body: b });
    for (const mk of [...rules.all.p1Only, ...rules.all.p2Only, ...rules.all.ownerOnly, w.A.id === '0' ? 'x' : `"user_id":"${w.A.id}"`, `"owner_id":"${w.A.id}"`]) if (r.text.includes(mk)) bad.push(`${m} ${p} -> ${r.status} içeriyor ${mk}`);
    if (/at .*\.js:\d+|node_modules|ER_[A-Z_]+|SELECT |mysql/i.test(r.text)) bad.push(`${m} ${p} -> iç ayrıntı: ${r.text.slice(0, 150)}`);
  }
  // başkasının cihaz kodunu kaydetme denemesi: kodun kime ait olduğu ifşa edilmez
  const dup = await api('/me/devices', { method: 'POST', token: w.B.token, body: { device_code: w.code1, name: 'x' } });
  assert.ok(!dup.text.includes(w.A.id) && !dup.text.includes(w.A.email), `cihaz kodu çakışması sahibi sızdırıyor: ${dup.text}`);
  assert.equal(bad.length, 0, `\n${bad.join('\n')}`);
}]);
cases.push(['Çapraz hesap tekrar anahtarları: aynı event_key/sample_id başka hesapta çakışma/ifşa üretmez ve A\'nın kaydını döndürmez', async () => {
  const r = await api(`/me/devices/${w.dB}/events`, { method: 'POST', token: w.B.token, body: { event_key: w.key1, event_type: 'manual_sos', detected_at: iso(-200), activity_code: 'rest' } });
  assert.ok([200, 201].includes(r.status), r.text);
  assert.equal(r.json.data.event.user_id, w.B.id); assert.notEqual(r.json.data.event.id, w.e1); assert.equal(r.json.data.event.profile_id, w.pB);
  const m = await api(`/me/devices/${w.dB}/measurements`, { method: 'POST', token: w.B.token, body: { measurements: [sample({ sample_id: `SM1-${w.tag}` })] } });
  assert.equal(m.status, 200, m.text);
  const [[cnt]] = await pool.query('SELECT COUNT(*) n FROM measurements WHERE sample_id = ?', [`SM1-${w.tag}`]); assert.equal(Number(cnt.n), 2);
  // A'nın ölçümüne olay bağlama denemesi (measurement_sample_id başka cihaza ait)
  const e = await api(`/me/devices/${w.dB}/events`, { method: 'POST', token: w.B.token, body: { event_key: uniq('X'), event_type: 'manual_sos', detected_at: iso(-100), activity_code: 'rest', measurement_sample_id: `SM2-${w.tag}` } });
  assert.equal(e.status, 422, e.text);
}]);

await runSuite('Enjeksiyon / JWT / Dosya', cases);
