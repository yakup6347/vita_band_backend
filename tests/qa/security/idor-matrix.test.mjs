// IDOR matrisi: her rota × her aktör. Çalıştırma: QA_DB=qa_security_test node tests/qa/security/idor-matrix.test.mjs
import assert from 'node:assert/strict';
import { api, runSuite, pool } from '../harness.mjs';
import { buildWorld, markerRules, upload, PNG, ACTORS } from './fixtures.mjs';

let w;
const rec = []; // tüm yanıtlar (sızıntı/başlık taraması için)

// Beklenti kısayolları (sıra: anon A B F1 F2 F3 F4 M1)
const ex = (anon, A, B, F1, F2, F3, F4, M1) => ({ anon, A, B, F1, F2, F3, F4, M1 });
const P1R = ex(401, 200, 404, 200, 404, 404, 404, 200); // p1 okuma
const P2R = ex(401, 200, 404, 404, 404, 404, 200, 404); // p2 okuma
const PBR = ex(401, 404, 200, 404, 404, 404, 404, 404); // B'nin profili
const OWN1 = ex(401, 'skip', 404, 403, 403, 403, 403, 404); // p1 sahip-yazma
const USR_A = ex(401, 200, 403, 200, 403, 403, 200, 200); // /users/A/...
const USR_B = ex(401, 403, 200, 403, 403, 403, 403, 403); // /users/B/...
const ME = ex(401, 200, 200, 403, 403, 403, 403, 200); // /me/... yalnız monitored
const ME_ANY = ex(401, 200, 200, 200, 200, 200, 200, 200); // rol fark etmez
const DEV_OWN = ex(401, 'skip', 404, 403, 403, 403, 403, 404); // A'nın cihazına yazma/okuma (B 404)
const DEV_RD = ex(401, 200, 404, 403, 403, 403, 403, 404);
const NOT = [403, 404]; // belirsiz: yetkisiz erişim reddedilmeli

const groups = () => [
  ['profil okuma p1', P1R, [
    ['GET', `/profiles/${w.p1}`], ['GET', `/profiles/${w.p1}/measurements/latest`], ['GET', `/profiles/${w.p1}/measurements`],
    ['GET', `/profiles/${w.p1}/summary`], ['GET', `/profiles/${w.p1}/events`], ['GET', `/profiles/${w.p1}/thresholds`],
    ['GET', `/profiles/${w.p1}/photo`], ['GET', `/events/${w.e1}`], ['GET', `/events/${w.e3}`],
  ]],
  ['profil okuma p2', P2R, [
    ['GET', `/profiles/${w.p2}`], ['GET', `/profiles/${w.p2}/measurements/latest`], ['GET', `/profiles/${w.p2}/measurements`],
    ['GET', `/profiles/${w.p2}/summary`], ['GET', `/profiles/${w.p2}/events`], ['GET', `/profiles/${w.p2}/thresholds`],
    ['GET', `/profiles/${w.p2}/photo`], ['GET', `/events/${w.e2}`],
  ]],
  ['profil okuma pB (B)', PBR, [
    ['GET', `/profiles/${w.pB}`], ['GET', `/profiles/${w.pB}/measurements/latest`], ['GET', `/profiles/${w.pB}/events`], ['GET', `/profiles/${w.pB}/photo`], ['GET', `/events/${w.eB}`],
  ]],
  ['profil sahip-yazma p1', OWN1, [
    ['PUT', `/profiles/${w.p1}`, () => ({ first_name: 'HACK', last_name: 'HACK', description: null })],
    ['DELETE', `/profiles/${w.p1}`],
    ['PUT', `/profiles/${w.p1}/thresholds`, () => w.thBody],
    ['GET', `/profiles/${w.p1}/device-config`],
    ['POST', `/profiles/${w.p1}/thresholds/sync`, () => ({ device_id: w.d1, config_version: 1, status: 'CFG_READY' })],
    ['POST', `/profiles/${w.p1}/access`, () => ({ viewer_id: w.F2.id })],
    ['PUT', `/profiles/${w.p1}/photo`, 'FORM'],
    ['DELETE', `/profiles/${w.p1}/photo`],
    ['DELETE', `/profiles/${w.p1}/devices/${w.d1}`],
    ['PUT', `/me/events/${w.e1}`, () => ({ action: 'resolve' })],
    ['PUT', `/me/events/${w.e3}`, () => ({ action: 'cancel' })],
  ]],
  ['profil: B ve diğerleri p2/pB yazma', ex(401, 'skip', 404, 403, 403, 403, 403, 404), [
    ['PUT', `/profiles/${w.p2}`, () => ({ first_name: 'HACK', last_name: 'HACK', description: null })],
    ['DELETE', `/profiles/${w.p2}`],
    ['POST', `/profiles/${w.p2}/devices`, () => ({ device_id: w.d2 })],
  ]],
  ['A cihaz-bağlı yazma (B/F/M1)', DEV_OWN, [
    ['POST', `/me/devices/${w.d1}/heartbeat`, () => ({})],
    ['POST', `/me/devices/${w.d1}/status`, () => ({})],
    ['POST', `/me/devices/${w.d1}/measurements`, () => ({ measurements: [] })],
    ['POST', `/me/devices/${w.d1}/events`, () => ({ event_key: 'HACKEV', event_type: 'manual_sos', detected_at: new Date().toISOString(), activity_code: 'rest' })],
    ['DELETE', `/me/devices/${w.d1}`],
    ['PUT', `/devices/${w.d1}/transfer`, () => ({ action: 'move', target_profile_id: w.p2 })],
    ['PUT', `/devices/${w.d1}/transfer`, () => ({ action: 'cancel' })],
    ['POST', `/measurements/batch`, () => ({ profile_id: w.p1, device_id: w.d1, measurements: [{ sample_id: 'HACKBATCH', measured_at: new Date(Date.now() - 1000).toISOString(), heart_rate: 77, spo2: 97, gsr_change: 1, fall_candidate: 0, level: 0 }] })],
  ]],
  ['A cihaz okuma', DEV_RD, [
    ['GET', `/me/devices/${w.d1}/status`], ['GET', `/me/devices/${w.d1}/connection-events`],
  ]],
  ['/users/A okuma', { ...USR_A, A: [200, 409] }, [
    ['GET', `/users/${w.A.id}/measurements/latest`], ['GET', `/users/${w.A.id}/measurements`], ['GET', `/users/${w.A.id}/summary`],
    ['GET', `/users/${w.A.id}/thresholds`], ['GET', `/users/${w.A.id}/events`],
  ]],
  ['/users/B okuma', USR_B, [
    ['GET', `/users/${w.B.id}/measurements/latest`], ['GET', `/users/${w.B.id}/measurements`], ['GET', `/users/${w.B.id}/summary`],
    ['GET', `/users/${w.B.id}/thresholds`], ['GET', `/users/${w.B.id}/events`],
  ]],
  ['/users/A yazma (rota yok/reddedilmeli)', ex(401, [404, 405], [403, 404, 405], [404, 405], [403, 404, 405], [403, 404, 405], [404, 405], [404, 405]), [
    ['PUT', `/users/${w.A.id}/thresholds`, () => w.thBody], ['POST', `/users/${w.A.id}/events`, () => ({})],
    ['DELETE', `/users/${w.A.id}/events/${w.e1}`], ['PUT', `/users/${w.A.id}/events/${w.e1}`, () => ({ action: 'resolve' })],
    ['POST', `/users/${w.A.id}/measurements`, () => ({ measurements: [] })], ['DELETE', `/users/${w.A.id}`],
  ]],
  ['/me/* kendi veri (rol kuralı)', { ...ME, A: [200, 409], B: [200, 409] }, [
    ['GET', '/me/devices'], ['GET', '/me/measurements/latest'], ['GET', '/me/measurements'], ['GET', '/me/summary'],
    ['GET', '/me/events'], ['GET', '/me/contacts'], ['GET', '/me/thresholds'], ['GET', '/me/fall-thresholds'], ['GET', '/me/device-config/rest'],
  ]],
  ['/me rol-bağımsız', ME_ANY, [
    ['GET', '/me'], ['GET', '/users/me'], ['GET', '/me/access'], ['GET', '/me/notifications'], ['GET', '/me/notification-preferences'],
    ['GET', '/profiles'], ['GET', '/support/tickets'],
  ]],
  ['destek talebi A', ex(401, 200, 404, 404, 404, 404, 404, 404), [['GET', `/support/tickets/${w.t1}`]]],
  ['kişi pasifleştirme (A)', ex(401, 'skip', NOT, 403, 403, 403, 403, NOT), [['DELETE', `/me/contacts/${w.c1}`]]],
  ['push token pasifleştirme (A)', ex(401, 'skip', NOT, NOT, NOT, NOT, NOT, NOT), [['DELETE', `/me/push-tokens/${w.pt1}`]]],
  ['bildirim okundu (A)', ex(401, 200, 403, 403, 403, 403, 403, 403), [['PUT', `/me/notifications/${w.nA}/read`, () => ({})]]],
  ['bildirim okundu (F1)', ex(401, 403, 403, 200, 403, 403, 403, 403), [['PUT', `/me/notifications/${w.nF1}/read`, () => ({})]]],
  ['erişim yanıtlama bekleyen F2 (yalnız F2 yanıtlar)', ex(401, 403, 403, 403, 'skip', 403, 403, 403), [
    ['PUT', `/me/access/${w.acc.F2}`, () => ({ action: 'accept' })], ['PUT', `/access/${w.acc.F2}`, () => ({ action: 'accept' })]]],
  ['erişim iptal F1 kaydı (yalnız A/F1)', ex(401, 'skip', 403, 'skip', 403, 403, 403, 403), [
    ['DELETE', `/me/access/${w.acc.F1}`], ['DELETE', `/access/${w.acc.F1}`]]],
  ['erişim daveti yazma', ex(401, 'skip', 404, 403, 403, 403, 403, 404), [
    ['POST', '/me/access', () => ({ viewer_id: w.F2.id, profile_id: w.p1 })]]],
];

// POST /me/access B/M1 için p1 sahibi değil → 404; ayrı satır: /users/A/access
const accessWriteRows = () => [
  ['POST', `/users/${w.A.id}/access`, () => ({ viewer_id: w.F2.id, profile_id: w.p1 })],
];

const call = async (actor, [method, path, body]) => {
  const token = w.actors[actor].token;
  if (body === 'FORM') {
    const r = await upload(path.split('/')[2], PNG, { token });
    rec.push({ actor, method, path, status: r.status, text: r.text, headers: r.headers });
    return r;
  }
  const b = typeof body === 'function' ? body() : undefined;
  const r = await api(path, { method, token, body: b });
  rec.push({ actor, method, path, status: r.status, text: r.text, headers: r.headers });
  return r;
};

const okStatus = (want, got) => (Array.isArray(want) ? want.includes(got) : want === got);
const summary = {}; // grup -> aktör -> 'ok' | 'X'

const runGroup = async (name, expects, rows) => {
  const bad = [];
  summary[name] = {};
  for (const actor of ACTORS) {
    const want = expects[actor];
    if (want === 'skip') { summary[name][actor] = '-'; continue; }
    let ok = true;
    for (const row of rows) {
      const r = await call(actor, row);
      if (!okStatus(want, r.status)) { ok = false; bad.push(`${actor} ${row[0]} ${row[1]} beklenen ${JSON.stringify(want)} gerçek ${r.status} ${r.json?.message ?? ''}`); }
    }
    summary[name][actor] = ok ? 'ok' : 'X';
  }
  assert.equal(bad.length, 0, `\n${bad.join('\n')}`);
};

const cases = [
  ['kurulum', async () => { w = await buildWorld(); }],
];
// Grup vakaları kurulumdan sonra tembel üretilir
const lazy = (name) => [`IDOR: ${name}`, async () => {
  const g = groups().find((x) => x[0] === name);
  await runGroup(...g);
}];
const names = ['profil okuma p1', 'profil okuma p2', 'profil okuma pB (B)', 'profil sahip-yazma p1', 'profil: B ve diğerleri p2/pB yazma',
  'A cihaz-bağlı yazma (B/F/M1)', 'A cihaz okuma', '/users/A okuma', '/users/B okuma', '/users/A yazma (rota yok/reddedilmeli)',
  '/me/* kendi veri (rol kuralı)', '/me rol-bağımsız', 'destek talebi A', 'kişi pasifleştirme (A)', 'push token pasifleştirme (A)',
  'bildirim okundu (A)', 'bildirim okundu (F1)', 'erişim yanıtlama bekleyen F2 (yalnız F2 yanıtlar)', 'erişim iptal F1 kaydı (yalnız A/F1)', 'erişim daveti yazma'];
for (const n of names) cases.push(lazy(n));

cases.push(['IDOR: /users/A/access POST (yalnız sahip; diğer hesap 404, follower 403)', async () => {
  const want = ex(401, 409, 404, 403, 403, 403, 403, 404);
  const bad = [];
  for (const actor of ACTORS) {
    const r = await call(actor, accessWriteRows()[0]);
    if (!okStatus(want[actor], r.status)) bad.push(`${actor} beklenen ${want[actor]} gerçek ${r.status} ${r.text}`);
  }
  assert.equal(bad.length, 0, `\n${bad.join('\n')}`);
}]);

cases.push(['IDOR: POST /profiles ve /me/devices rol kuralı (follower 403)', async () => {
  const bad = [];
  for (const a of ['F1', 'F2', 'F3', 'F4']) {
    for (const [m, p, b] of [['POST', '/profiles', { first_name: 'x', last_name: 'y' }], ['POST', '/me/devices', { device_code: 'X-1', name: 'x' }],
      ['POST', '/me/contacts', { full_name: 'x', phone_number: '+905550000000' }], ['PUT', '/me/thresholds', w.thBody]]) {
      const r = await api(p, { method: m, token: w.actors[a].token, body: b });
      rec.push({ actor: a, method: m, path: p, status: r.status, text: r.text, headers: r.headers });
      if (r.status !== 403) bad.push(`${a} ${m} ${p} -> ${r.status}`);
    }
  }
  assert.equal(bad.length, 0, `\n${bad.join('\n')}`);
}]);

cases.push(['IDOR: kapsam — profil listesi aktör bazında doğru profilleri döner', async () => {
  const ids = async (a) => (await api('/profiles', { token: w.actors[a].token })).json.data.profiles.map((p) => p.id).sort();
  assert.deepEqual(await ids('A'), [w.p1, w.p2].sort());
  assert.deepEqual(await ids('B'), [w.pB]);
  assert.deepEqual(await ids('F1'), [w.p1]);
  assert.deepEqual(await ids('F2'), []);
  assert.deepEqual(await ids('F3'), []);
  assert.deepEqual(await ids('F4'), [w.p2]);
  assert.deepEqual(await ids('M1'), [w.p1]);
}]);

cases.push(['IDOR: kapsam — /users/A yalnız izinli profil verisini birleştirir (F1 p1, F4 p2)', async () => {
  for (const [who, pid, hr, evKeys, notKeys] of [['F1', w.p1, w.hr1, [w.key1, w.key3], [w.key2]], ['F4', w.p2, w.hr2, [w.key2], [w.key1, w.key3]]]) {
    const t = w[who].token;
    const lat = await api(`/users/${w.A.id}/measurements/latest`, { token: t });
    assert.equal(lat.json.data.measurement.profile_id, pid, `${who} son ölçüm yalnız kendi profilinden`);
    assert.equal(lat.json.data.measurement.heart_rate_bpm, hr, `${who} son ölçüm değeri`);
    const hist = await api(`/users/${w.A.id}/measurements?limit=100`, { token: t });
    assert.ok(hist.json.data.measurements.length > 0 && hist.json.data.measurements.every((m) => m.profile_id === pid), `${who} geçmiş yalnız ${pid}`);
    const ev = await api(`/users/${w.A.id}/events?limit=100`, { token: t });
    const keys = ev.json.data.events.map((e) => e.event_key);
    for (const k of evKeys) assert.ok(keys.includes(k), `${who} izinli olay ${k} görünmeli`);
    for (const k of notKeys) assert.ok(!keys.includes(k), `${who} izinsiz olay ${k} görünmemeli`);
    const sm = await api(`/users/${w.A.id}/summary`, { token: t });
    assert.equal(sm.status, 200);
    assert.ok(!sm.text.includes(w.p2Name === undefined ? 'x' : (pid === w.p1 ? w.key2 : w.key1)), `${who} özet izinsiz olay anahtarı sızdırmaz`);
    // genişletme denemeleri
    const wide = await api(`/users/${w.A.id}/events?profile_id=${pid === w.p1 ? w.p2 : w.p1}&limit=100`, { token: t });
    for (const e of wide.json?.data?.events ?? []) assert.equal(e.profile_id, pid, `${who} profile_id parametresi kapsamı genişletemez`);
    const dev = await api(`/users/${w.A.id}/measurements?device_id=${pid === w.p1 ? w.d2 : w.d1}`, { token: t });
    assert.equal(dev.status, 200);
    assert.equal(dev.json.data.measurements.length, 0, `${who} izinsiz cihaz filtresiyle veri alamaz`);
    const th = await api(`/users/${w.A.id}/thresholds?profile_id=${pid === w.p1 ? w.p2 : w.p1}`, { token: t });
    assert.equal(th.status, 404, `${who} izinsiz profile_id ile eşik 404 (gerçek ${th.status})`);
  }
}]);

cases.push(['IDOR: özet sayıları yalnız izinli profile aittir', async () => {
  const s1 = (await api(`/profiles/${w.p1}/summary`, { token: w.F1.token })).json.data;
  const s2 = (await api(`/profiles/${w.p2}/summary`, { token: w.F4.token })).json.data;
  const sA1 = (await api(`/users/${w.A.id}/summary`, { token: w.F1.token })).json.data;
  const sA4 = (await api(`/users/${w.A.id}/summary`, { token: w.F4.token })).json.data;
  assert.deepEqual(JSON.parse(JSON.stringify(sA1)), JSON.parse(JSON.stringify(s1)), 'F1: /users/A/summary == profil p1 özeti');
  assert.deepEqual(JSON.parse(JSON.stringify(sA4)), JSON.parse(JSON.stringify(s2)), 'F4: /users/A/summary == profil p2 özeti');
}]);

cases.push(['IDOR: bildirim kapsamı — izleyiciler yalnız kendi profilinin olay bildirimini görür', async () => {
  const list = async (u) => (await api('/me/notifications', { token: u.token })).json.data.notifications;
  const f1 = await list(w.F1), f4 = await list(w.F4), f2 = await list(w.F2), f3 = await list(w.F3), b = await list(w.B), a = await list(w.A);
  assert.ok(f1.length >= 1 && f1.every((n) => n.profile_id === w.p1 && n.recipient_user_id === w.F1.id), 'F1 yalnız p1 bildirimleri');
  assert.ok(f4.length >= 1 && f4.every((n) => n.profile_id === w.p2 && n.recipient_user_id === w.F4.id), 'F4 yalnız p2 bildirimleri');
  assert.equal(f2.length, 0, 'bekleyen davet bildirim almaz');
  assert.equal(f3.length, 0, 'iptal edilen izin bildirim almaz');
  assert.ok(b.every((n) => n.recipient_user_id === w.B.id));
  assert.ok(a.every((n) => n.recipient_user_id === w.A.id));
}]);

cases.push(['IDOR: yetkisiz erişimler durum değiştirmedi (DB bütünlüğü)', async () => {
  const [[p1]] = await pool.query('SELECT first_name, deleted_at, photo_key, user_id FROM profiles WHERE id = ?', [w.p1]);
  assert.equal(p1.first_name, w.p1Name); assert.equal(p1.deleted_at, null); assert.ok(p1.photo_key); assert.equal(String(p1.user_id), w.A.id);
  const [[p2]] = await pool.query('SELECT first_name, deleted_at FROM profiles WHERE id = ?', [w.p2]);
  assert.equal(p2.first_name, w.p2Name); assert.equal(p2.deleted_at, null);
  const [[d1]] = await pool.query('SELECT is_active, profile_id, retired_at, user_id FROM devices WHERE id = ?', [w.d1]);
  assert.equal(Number(d1.is_active), 1); assert.equal(String(d1.profile_id), w.p1); assert.equal(d1.retired_at, null); assert.equal(String(d1.user_id), w.A.id);
  const [acc] = await pool.query('SELECT id, status FROM access_permissions WHERE owner_id = ? ORDER BY id', [w.A.id]);
  const st = Object.fromEntries(acc.map((r) => [String(r.id), r.status]));
  assert.equal(st[w.acc.F1], 'accepted'); assert.equal(st[w.acc.F2], 'pending'); assert.equal(st[w.acc.F3], 'revoked'); assert.equal(st[w.acc.F4], 'accepted'); assert.equal(st[w.acc.M1], 'accepted');
  const [[m]] = await pool.query("SELECT COUNT(*) n FROM measurements WHERE sample_id IN ('HACKBATCH')");
  assert.equal(Number(m.n), 0, 'B toplu ölçümü A bilekliğine yazamaz');
  const [ev] = await pool.query('SELECT id, status FROM events WHERE id IN (?,?,?)', [w.e1, w.e2, w.e3]);
  const es = Object.fromEntries(ev.map((r) => [String(r.id), r.status]));
  assert.equal(es[w.e3], 'pending', 'yetkisiz iptal/çözme olayı değiştirmedi'); assert.equal(es[w.e1], 'escalated'); assert.equal(es[w.e2], 'escalated');
  const [[c]] = await pool.query('SELECT is_active FROM contacts WHERE id = ?', [w.c1]); assert.equal(Number(c.is_active), 1);
  const [[t]] = await pool.query('SELECT is_active FROM push_tokens WHERE id = ?', [w.pt1]); assert.equal(Number(t.is_active), 1);
  const [[hk]] = await pool.query("SELECT COUNT(*) n FROM events WHERE event_key = 'HACKEV'"); assert.equal(Number(hk.n), 0);
  const [[th]] = await pool.query('SELECT first_name FROM profiles WHERE first_name = ?', ['HACK']); assert.equal(th, undefined);
}]);

cases.push(['SIZINTI: yanıtlarda hash/gizli alan ve yetkisiz işaretçi yok', async () => {
  const rules = markerRules(w);
  const bad = [];
  const keyRe = /"(password|password_hash|token_hash|refresh_token_hash|code_hash|secret|jwt|api_key|token)"\s*:/i;
  for (const r of rec) {
    if (keyRe.test(r.text) && !/\/auth\//.test(r.path)) bad.push(`gizli anahtar adı ${r.actor} ${r.method} ${r.path}: ${r.text.slice(0, 120)}`);
    for (const s of w.secrets) if (s && r.text.includes(s)) bad.push(`hash değeri sızdı ${r.actor} ${r.method} ${r.path}`);
    if (r.text.includes(w.pushToken)) bad.push(`push token ham değeri sızdı ${r.actor} ${r.method} ${r.path}`);
    const allowed = rules.allowed[r.actor] ?? [];
    for (const m of rules.every) if (!allowed.includes(m) && r.text.includes(m)) bad.push(`${r.actor} ${r.method} ${r.path} yetkisiz işaretçi "${m}" gördü (${r.status})`);
  }
  assert.ok(rec.length > 500, `yeterli yanıt toplanmadı: ${rec.length}`);
  assert.equal(bad.length, 0, `\n${[...new Set(bad)].slice(0, 25).join('\n')}`);
}]);

cases.push(['BAŞLIK: kimlik doğrulamalı tüm yanıtlar Cache-Control: private, no-store ve Vary: Authorization taşır', async () => {
  const bad = [];
  for (const r of rec) {
    const cc = r.headers.get('cache-control') || '', vary = r.headers.get('vary') || '';
    if (!/private/.test(cc) || !/no-store/.test(cc)) bad.push(`${r.actor} ${r.method} ${r.path} ${r.status} Cache-Control="${cc}"`);
    if (!/authorization/i.test(vary)) bad.push(`${r.actor} ${r.method} ${r.path} ${r.status} Vary="${vary}"`);
  }
  assert.equal(bad.length, 0, `\n${[...new Set(bad)].slice(0, 15).join('\n')}`);
}]);

cases.push(['BAŞLIK: kimlik doğrulamalı rota altında bozuk JSON / bilinmeyen yol yanıtları da no-store taşır', async () => {
  const bad = [];
  for (const [m, p, body] of [['POST', '/me/contacts', '{bozuk'], ['PUT', `/profiles/${w.p1}`, '{"a":'], ['GET', '/me/bilinmeyen-yol'], ['GET', `/profiles/${w.p1}/bilinmeyen`]]) {
    const r = await api(p, { method: m, token: w.A.token, body, headers: body ? { 'Content-Type': 'application/json' } : {} });
    const cc = r.headers.get('cache-control') || '';
    if (!/no-store/.test(cc) || !/private/.test(cc) || !/authorization/i.test(r.headers.get('vary') || '')) bad.push(`${m} ${p} ${r.status} Cache-Control="${cc}" Vary="${r.headers.get('vary')}"`);
  }
  assert.equal(bad.length, 0, `\n${bad.join('\n')}`);
}]);

cases.push(['BAŞLIK: fotoğraf yanıtı güvenlik başlıkları ve Range/ETag', async () => {
  const r = await fetch(`${(await import('../harness.mjs')).baseUrl}/profiles/${w.p1}/photo`, { headers: { Authorization: `Bearer ${w.F1.token}`, Range: 'bytes=0-3', 'If-None-Match': '*' } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^image\/png/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(r.headers.get('cache-control'), /private, no-store/);
  assert.match(r.headers.get('vary'), /Authorization/i);
  assert.equal((await r.arrayBuffer()).byteLength, PNG.length, 'Range yok sayılır, tam dosya');
}]);

cases.push(['404 tutarlılığı: yetkisiz ve olmayan kaynak yanıtları ayırt edilemez', async () => {
  const missing = '987654321';
  const pairs = [
    [`/profiles/${w.p1}`, `/profiles/${missing}`], [`/profiles/${w.p1}/measurements/latest`, `/profiles/${missing}/measurements/latest`],
    [`/profiles/${w.p1}/events`, `/profiles/${missing}/events`], [`/profiles/${w.p1}/thresholds`, `/profiles/${missing}/thresholds`],
    [`/profiles/${w.p1}/photo`, `/profiles/${missing}/photo`], [`/events/${w.e1}`, `/events/${missing}`],
    [`/me/devices/${w.d1}/status`, `/me/devices/${missing}/status`], [`/support/tickets/${w.t1}`, `/support/tickets/${missing}`],
  ];
  const bad = [];
  for (const [real, none] of pairs) {
    const a = await api(real, { token: w.B.token }), b = await api(none, { token: w.B.token });
    if (a.status !== b.status || a.text !== b.text) bad.push(`${real}: ${a.status} ${a.text} <> ${b.status} ${b.text}`);
  }
  assert.equal(bad.length, 0, `\n${bad.join('\n')}`);
}]);

cases.push(['404 tutarlılığı: izinsiz/bekleyen/iptal edilmiş izleyici de olmayan kaynakla aynı yanıtı alır', async () => {
  const bad = [];
  for (const who of ['F2', 'F3', 'F4']) {
    for (const [real, none] of [[`/profiles/${w.p1}`, '/profiles/987654321'], [`/events/${w.e1}`, '/events/987654321'], [`/profiles/${w.p1}/photo`, '/profiles/987654321/photo']]) {
      const a = await api(real, { token: w[who].token }), b = await api(none, { token: w[who].token });
      if (a.status !== b.status || a.text !== b.text) bad.push(`${who} ${real}: ${a.status} ${a.text} <> ${b.status} ${b.text}`);
    }
  }
  assert.equal(bad.length, 0, `\n${bad.join('\n')}`);
}]);

cases.push(['E-posta/kimlik: /me ve giriş yanıtlarında hash/token_version/is_active dışı hassas alan yok; izleyici sahibin e-postasını görmez', async () => {
  const me = await api('/me', { token: w.A.token });
  for (const k of Object.keys(me.json.data)) assert.ok(!/hash|password|token|secret/i.test(k), `/me alanı ${k}`);
  const lo = await api('/auth/login', { method: 'POST', body: { email: w.A.email, password: 'StrongPassword123' } });
  for (const k of Object.keys(lo.json.data.user)) assert.ok(!/hash|password|token_version|secret/i.test(k), `login.user alanı ${k}`);
  const acc = await api('/me/access', { token: w.F1.token });
  assert.ok(!acc.text.includes(w.A.email) && !acc.text.includes('OWNERA'), 'incoming kayıtları sahibin e-postası/adını içermez');
  const unknown = await api('/auth/login', { method: 'POST', body: { email: `yok-${w.tag}@example.com`, password: 'StrongPassword123' } });
  const wrong = await api('/auth/login', { method: 'POST', body: { email: w.A.email, password: 'WrongPassword123' } });
  assert.equal(unknown.status, wrong.status); assert.equal(unknown.json.message, wrong.json.message);
}]);

cases.push(['ÖNBELLEK: koşullu istek (If-None-Match) iptal sonrası 304 ile yetki atlayamaz', async () => {
  const U = (await import('./fixtures.mjs'));
  const tmp = await (await import('../harness.mjs')).register({ role: 'follower' });
  const id = await U.invite(w.A, tmp, w.p1); await U.accept(tmp, id);
  const first = await api(`/profiles/${w.p1}/measurements/latest`, { token: tmp.token });
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag');
  await U.revoke(w.A, id);
  const second = await api(`/profiles/${w.p1}/measurements/latest`, { token: tmp.token, headers: etag ? { 'If-None-Match': etag } : {} });
  assert.equal(second.status, 404, `iptal sonrası ${second.status}`);
  const third = await api(`/users/${w.A.id}/measurements/latest`, { token: tmp.token, headers: etag ? { 'If-None-Match': etag } : {} });
  assert.equal(third.status, 403);
}]);

await runSuite('IDOR matrisi', cases);

// Özet tablo
const pad = (s, n) => String(s).padEnd(n);
console.log('\nIDOR MATRİSİ ÖZETİ (ok = beklenen, X = sapma, - = atlandı)');
console.log(pad('grup', 52) + ACTORS.map((a) => pad(a, 5)).join(''));
for (const [g, row] of Object.entries(summary)) console.log(pad(g, 52) + ACTORS.map((a) => pad(row[a] ?? '', 5)).join(''));
console.log(`toplam kaydedilen yanıt: ${rec.length}`);
