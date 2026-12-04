// Girdi fuzzer: tüm POST/PUT/DELETE uçları için geçerli gövdeden alan alan mutasyon (seed'li), yol parametresi mutasyonu,
// kök gövde mutasyonu. Beklenti: asla 5xx yok, her hata yanıtı §1/§12 zarfında ve HTTP durumuyla uyumlu kodda.
// Çalıştır: bash tests/qa/reset-db.sh qa_robust_test && QA_DB=qa_robust_test node tests/qa/robust/fuzz.mjs
import assert from 'node:assert/strict';
import { start, stop, baseUrl, runSuite, sample } from '../harness.mjs';
import { api, phone, makeCtx, register, uniq, VALUES, stringify, paths, setAt, rng, envelopeProblems } from './lib.mjs';

const SEED = Number(process.env.FUZZ_SEED || 1337);
const rand = rng(SEED);
const iso = (ms = -1000) => new Date(Date.now() + ms).toISOString();

let skippedCrash = 0;
const baseStatus = [];
const msg409 = {};
const stats = { total: 0, byStatus: {} };
const serverErrors = []; // 5xx
const badEnvelope = [];  // zarf sorunları
const seen = new Set();
const record = (label, reqDesc, r) => {
  stats.total += 1;
  stats.byStatus[r.status] = (stats.byStatus[r.status] || 0) + 1;
  if (r.status === 409 || r.status === 429) { const k = `${label} -> ${r.status} ${String(r.json?.message).slice(0, 70)}`; msg409[k] = (msg409[k] || 0) + 1; }
  if (r.status >= 500) serverErrors.push({ label, reqDesc, status: r.status, text: String(r.text).slice(0, 200) });
  const probs = envelopeProblems(r);
  for (const pr of probs) {
    const key = `${label}|${pr}`;
    if (seen.has(key)) continue;
    seen.add(key);
    badEnvelope.push({ label, reqDesc, problem: pr });
  }
};

import fs from 'node:fs';
const TRACE = process.env.FUZZ_TRACE ? fs.openSync(process.env.FUZZ_TRACE, 'w') : null;
const send = async (label, reqDesc, p, opts) => {
  let r;
  if (TRACE) fs.writeSync(TRACE, `${label} | ${reqDesc} | ${p.slice(0, 80)}\n`);
  try { r = await api(p, opts); } catch (e) { r = { status: 0, json: null, text: `FETCH HATASI: ${e.message}` }; serverErrors.push({ label, reqDesc, status: 0, text: e.message }); }
  record(label, reqDesc, r);
  return r;
};

// Senaryolar: make(ctx) -> { method, path, token, body? }. fresh=true: her istekte yeniden kurulur (tüketici uçlar).
const scenarios = (ctx) => {
  const o = ctx.owner.token;
  const S = [];
  const add = (name, make, extra = {}) => S.push({ name, make, ...extra });
  add('POST /auth/register', () => ({ method: 'POST', path: '/auth/register', body: { full_name: 'Fuzz', email: `${uniq('r')}@example.com`, password: 'StrongPassword123', role: 'monitored' } }), { fresh: true });
  add('POST /auth/login', () => ({ method: 'POST', path: '/auth/login', body: { email: ctx.owner.email, password: 'StrongPassword123' } }));
  add('POST /auth/refresh', async () => { const u = await register(); return { method: 'POST', path: '/auth/refresh', body: { refresh_token: u.refresh } }; }, { fresh: true, cap: 25 });
  add('POST /auth/logout', async () => { const u = await register(); return { method: 'POST', path: '/auth/logout', body: { refresh_token: u.refresh, all_sessions: false } }; }, { fresh: true, cap: 25 });
  add('POST /auth/verify-email', () => ({ method: 'POST', path: '/auth/verify-email', body: { token: 'ABCDEF' } }));
  add('POST /auth/verify-email/resend', () => ({ method: 'POST', path: '/auth/verify-email/resend', body: { email: ctx.owner.email } }));
  add('POST /auth/forgot-password', () => ({ method: 'POST', path: '/auth/forgot-password', body: { email: ctx.owner.email } }));
  add('POST /auth/reset-password', () => ({ method: 'POST', path: '/auth/reset-password', body: { token: 'ABCDEF', new_password: 'YeniSifre456' } }));
  add('POST /me/devices', () => ({ method: 'POST', path: '/me/devices', token: o, body: { device_code: uniq('GB'), name: 'Fuzz', firmware_version: '1.0.0' } }), { fresh: true });
  add('POST /me/devices/:id/heartbeat', () => ({ method: 'POST', path: `/me/devices/${ctx.d1}/heartbeat`, token: o, body: { firmware_version: '1.0.0', battery_level: null, active_activity_code: 'slow_walk', applied_config_version: 1 } }));
  add('POST /me/devices/:id/status', () => ({ method: 'POST', path: `/me/devices/${ctx.d1}/status`, token: o, body: { battery_level: 87, firmware_version: '1.0.1', active_activity_code: 'slow_walk', connection_events: [{ event_id: uniq('ce'), event_type: 'disconnected', occurred_at: iso(-2000), reason: 'link_lost', platform_code: 8 }] } }), { fresh: true });
  add('POST /me/devices/:id/measurements', () => ({ method: 'POST', path: `/me/devices/${ctx.d1}/measurements`, token: o, body: { measurements: [sample()] } }), { fresh: true });
  add('POST /me/devices/:id/events', () => ({ method: 'POST', path: `/me/devices/${ctx.d1}/events`, token: o, body: { event_key: uniq('ek'), event_type: 'fall', detected_at: iso(-3000), activity_code: 'slow_walk' } }), { fresh: true });
  add('POST /measurements/batch', () => ({ method: 'POST', path: '/measurements/batch', token: o, body: { profile_id: ctx.p1, device_id: ctx.d1, measurements: [{ sample_id: uniq('bs'), measured_at: iso(-1000), heart_rate: 78, spo2: 98, gsr_change: 12, fall_candidate: 0, level: 0 }, { sample_id: uniq('bs'), measured_at: iso(-900), heart_rate: null, spo2: null, gsr_change: null, fall_candidate: 0, level: 0 }] } }), { fresh: true });
  add('PUT /me/thresholds', () => ({ method: 'PUT', path: `/me/thresholds?profile_id=${ctx.p1}`, token: o, body: { hr_critical_low_bpm: 50, hr_warning_low_bpm: 60, hr_warning_high_bpm: 100, hr_critical_high_bpm: 120, spo2_critical_low_percent: 91, spo2_warning_low_percent: 95, gsr_warning_delta_pct: 10, gsr_high_delta_pct: 20, is_enabled: true } }));
  add('PUT /me/fall-thresholds/:code', () => ({ method: 'PUT', path: `/me/fall-thresholds/slow_walk?profile_id=${ctx.p1}`, token: o, body: { freefall_threshold_mps2: 3.0, impact_threshold_mps2: 18.0, still_std_threshold_mps2: 1.4, still_duration_ms: 1000 } }));
  const freshEvent = async () => {
    for (let k = 0; k < 3; k += 1) {
      const e = await api(`/me/devices/${ctx.d1}/events`, { method: 'POST', token: o, body: { event_key: uniq('ek'), event_type: 'fall', detected_at: iso(-3000), activity_code: 'slow_walk' } });
      const id = e.json?.data?.event?.id;
      if (!e.json?.data?.deduplicated) return id;
      await api(`/me/events/${id}`, { method: 'PUT', token: o, body: { action: 'resolve', resolution_reason: 'temizlik' } });
    }
    return '1';
  };
  add('PUT /me/events/:id', async () => ({ method: 'PUT', path: `/me/events/${await freshEvent()}`, token: o, body: { action: 'cancel', resolution_reason: 'Güvendeyim' } }), { fresh: true, cap: 60 });
  add('POST /me/contacts', () => ({ method: 'POST', path: '/me/contacts', token: o, body: { linked_user_id: null, full_name: 'Ahmet', phone_number: phone(), priority: 1 } }), { fresh: true });
  const newFollower = async () => register({ role: 'follower' });
  add('POST /me/access', async () => ({ method: 'POST', path: '/me/access', token: o, body: { viewer_id: (await newFollower()).id, profile_id: ctx.p1 } }), { fresh: true, cap: 40 });
  add('POST /profiles/:id/access', async () => ({ method: 'POST', path: `/profiles/${ctx.p1}/access`, token: o, body: { viewer_id: (await newFollower()).id } }), { fresh: true, cap: 30 });
  add('POST /users/:id/access', async () => ({ method: 'POST', path: `/users/${ctx.owner.id}/access`, token: o, body: { viewer_id: (await newFollower()).id, profile_id: ctx.p1 } }), { fresh: true, cap: 30 });
  const invite = async (base) => { const fl = await newFollower(); const i = await api('/me/access', { method: 'POST', token: o, body: { viewer_id: fl.id, profile_id: ctx.p1 } }); return { fl, id: i.json?.data?.id ?? 1 }; };
  add('PUT /me/access/:id', async () => { const { fl, id } = await invite(); return { method: 'PUT', path: `/me/access/${id}`, token: fl.token, body: { action: 'accept' } }; }, { fresh: true, cap: 30 });
  add('DELETE /me/access/:id', async () => { const { fl, id } = await invite(); return { method: 'DELETE', path: `/me/access/${id}`, token: o }; }, { fresh: true, cap: 30 });
  add('DELETE /access/:id', async () => { const { fl, id } = await invite(); return { method: 'DELETE', path: `/access/${id}`, token: fl.token }; }, { fresh: true, cap: 30 });
  add('PUT /access/:id', async () => { const { fl, id } = await invite(); return { method: 'PUT', path: `/access/${id}`, token: fl.token, body: { action: 'reject' } }; }, { fresh: true, cap: 30 });
  add('POST /me/push-tokens', () => ({ method: 'POST', path: '/me/push-tokens', token: o, body: { provider: 'fcm', platform: 'android', installation_id: uniq('inst'), token: uniq('tok') } }), { fresh: true });
  add('PUT /me/notifications/:id/read', () => ({ method: 'PUT', path: `/me/notifications/${ctx.notif.id}/read`, token: ctx.notif.token, body: {} }));
  add('PUT /me/notification-preferences', () => ({ method: 'PUT', path: '/me/notification-preferences', token: o, body: { push_enabled: true, sos_enabled: true, fall_enabled: true, critical_enabled: true, warning_enabled: false, sound_enabled: true, vibration_enabled: true } }));
  const clearP = async () => { const l = await api('/profiles', { token: ctx.pOwner.token }); for (const p of l.json?.data?.profiles ?? []) await api(`/profiles/${p.id}`, { method: 'DELETE', token: ctx.pOwner.token }); };
  add('POST /profiles', async () => { await clearP(); return ({ method: 'POST', path: '/profiles', token: ctx.pOwner.token, body: { first_name: 'Ayşe', last_name: 'Kılınç', description: 'Annem' } }); }, { fresh: true });
  add('PUT /profiles/:id', () => ({ method: 'PUT', path: `/profiles/${ctx.p2}`, token: o, body: { first_name: 'Ayşe', last_name: 'Kılınç', description: null } }));
  add('POST /profiles/:id/devices (id)', () => ({ method: 'POST', path: `/profiles/${ctx.p2}/devices`, token: o, body: { device_id: ctx.d2 } }));
  add('POST /profiles/:id/devices (code)', async () => { await clearP(); const pr = await api('/profiles', { method: 'POST', token: ctx.pOwner.token, body: { first_name: 'T', last_name: 'T' } }); return { method: 'POST', path: `/profiles/${pr.json?.data?.profile?.id ?? 1}/devices`, token: ctx.pOwner.token, body: { device_code: uniq('GB'), name: 'Yeni', firmware_version: '1.0.0' } }; }, { fresh: true });
  add('PUT /devices/:id/transfer move', () => ({ method: 'PUT', path: `/devices/${ctx.d2}/transfer`, token: o, body: { action: 'move', target_profile_id: ctx.p2 } }));
  add('PUT /devices/:id/transfer initiate', () => ({ method: 'PUT', path: `/devices/${ctx.d2}/transfer`, token: o, body: { action: 'initiate', to_email: 'alici@example.com', password: 'StrongPassword123' } }));
  add('PUT /devices/:id/transfer accept', () => ({ method: 'PUT', path: `/devices/${ctx.d2}/transfer`, token: o, body: { action: 'accept', transfer_code: 'K7MPQ-X3RTA', target_profile_id: ctx.p2 } }));
  add('PUT /devices/:id/transfer cancel', () => ({ method: 'PUT', path: `/devices/${ctx.d2}/transfer`, token: o, body: { action: 'cancel' } }));
  add('PUT /profiles/:id/thresholds', () => ({ method: 'PUT', path: `/profiles/${ctx.p1}/thresholds`, token: o, body: { hr_critical_low_bpm: 50, hr_warning_low_bpm: 60, hr_warning_high_bpm: 100, hr_critical_high_bpm: 120, spo2_critical_low_percent: 91, spo2_warning_low_percent: 95, gsr_warning_delta_pct: 10, gsr_high_delta_pct: 20, is_enabled: true, activity_id: 0, fall_thresholds: { freefall_threshold_mps2: 3, impact_threshold_mps2: 18, still_std_threshold_mps2: 1.4, still_duration_ms: 1000 } } }));
  const cv = async () => (await api(`/profiles/${ctx.p1}/thresholds`, { token: o })).json?.data?.config_version ?? 1;
  add('POST /profiles/:id/thresholds/sync READY', async () => ({ method: 'POST', path: `/profiles/${ctx.p1}/thresholds/sync`, token: o, body: { device_id: ctx.d1, config_version: await cv(), status: 'CFG_READY' } }), { fresh: true });
  add('POST /profiles/:id/thresholds/sync OK', async () => { const v = await cv(); const r = await api(`/profiles/${ctx.p1}/thresholds/sync`, { method: 'POST', token: o, body: { device_id: ctx.d1, config_version: v, status: 'CFG_READY' } }); return { method: 'POST', path: `/profiles/${ctx.p1}/thresholds/sync`, token: o, body: { device_id: ctx.d1, config_version: v, status: 'CFG_OK', sync_id: r.json?.data?.sync?.sync_id ?? '0123456789abcdef0123456789abcdef' } }; }, { fresh: true });
  add('PUT /devices/:id/transfer accept (gerçek devir)', async () => {
    const a = await register(); const b = await register();
    const d = await api('/me/devices', { method: 'POST', token: a.token, body: { device_code: uniq('GB'), name: 'T' } });
    const did = d.json.data.device.id;
    const t = await api(`/devices/${did}/transfer`, { method: 'PUT', token: a.token, body: { action: 'initiate', to_email: b.email, password: 'StrongPassword123' } });
    return { method: 'PUT', path: `/devices/${did}/transfer`, token: b.token, body: { action: 'accept', transfer_code: t.json?.data?.transfer_code ?? 'X', target_profile_id: null } };
  }, { fresh: true, cap: 30 });
  add('POST /support/tickets', () => ({ method: 'POST', path: '/support/tickets', token: ctx.follower.token, body: { category: 'bug', subject: 'Konu', message: 'Mesaj', error_code: 'BLE_GATT_133', app_version: '1.2.3+45', platform: 'android', os_version: 'Android 14', device_model: 'Pixel 7' } }));
  add('DELETE /users/me', async () => { const u = await register(); return { method: 'DELETE', path: '/users/me', token: u.token, body: { password: 'StrongPassword123' } }; }, { fresh: true, cap: 30 });
  return S;
};

const PATH_VALUES = ['abc', '0', '-1', '1.5', '1e3', '9'.repeat(30), '9223372036854775807', '9223372036854775808', '18446744073709551616', '0x10', '%20', '+1', '01', '1%00', '%E0%A4%A', '%F0%9F%98%80', '%ED%A0%80', 'x'.repeat(3000), '..%2f..%2fetc', '1;DROP', '٣'];

const rawDeepBody = (n) => '{"a":'.repeat(n) + '1' + '}'.repeat(n);

export const runFuzz = async () => {
  const ctx = await makeCtx();
  ctx.pOwner = await register();
  const S = scenarios(ctx);
  const perScenario = [];
  for (const sc of S) {
    const before = stats.total;
    const base = await sc.make();
    const baseR = await send(sc.name, 'temel geçerli istek', base.path, { method: base.method, token: base.token, body: base.body });
    baseStatus.push(`${sc.name}=${baseR.status}`);
    // 1) geçerli temel istek (kontrol)
    const mk = async () => (sc.fresh ? await sc.make() : base);
    const sendBody = async (label, bodyText) => {
      const cur = await mk();
      return send(sc.name, label, cur.path, { method: cur.method, token: cur.token, body: bodyText, headers: { 'Content-Type': 'application/json' } });
    };
    // Kök gövde mutasyonları
    const roots = ['{}', '[]', '[{}]', 'null', '0', '"x"', 'true', '', '   ', '{', '{"a":', '[1,2', "{'a':1}", '{"a":1,}', '﻿{}', rawDeepBody(1000), rawDeepBody(20000), '{"__proto__":{"polluted":true}}', '{"a":1}{"b":2}'];
    for (const t of roots) await sendBody(`kök gövde ${JSON.stringify(t).slice(0, 40)}`, t);
    // Alan mutasyonları
    const ps = paths(base.body ?? {});
    const cap = sc.cap;
    let vals = VALUES;
    for (const p of ps) {
      const mutations = [{ del: true }, ...vals.map((v) => ({ v }))];
      let list = mutations;
      if (cap) { list = mutations.filter(() => rand() < cap / mutations.length); }
      const pwField = /password/.test(String(p[p.length - 1]));
      for (const m of list) {
        // bcryptjs eşleşmemiş surrogate'te süreci öldürür (bkz. crash.test.mjs); fuzz'ın devam edebilmesi için şifre alanlarında atlanır.
        if (pwField && !m.del && /\\ud[89a-f]/i.test(stringify(m.v))) { skippedCrash += 1; continue; }
        const cur = await mk();
        const mutated = setAt(cur.body, p, m.v, m.del === true);
        // setAt JSON clone ile ham değerleri kaybeder: ham nesneyi korumak için özel yol
        const text = (() => { try { return stringify(setAtRaw(cur.body, p, m.v, m.del === true)); } catch { return stringify(mutated); } })();
        const rr = await send(sc.name, `alan ${p.join('.')} ${m.del ? 'SİL' : stringify(m.v).slice(0, 60)}`, cur.path, { method: cur.method, token: cur.token, body: text });
        if (sc.after) await sc.after(rr, cur);
      }
    }
    // Fazla alanlar
    for (const extra of [{ id: '1' }, { user_id: '999' }, { created_at: 'x' }, { ['a'.repeat(5000)]: 1 }]) {
      const cur = await mk();
      await send(sc.name, `fazla alan ${Object.keys(extra)[0].slice(0, 20)}`, cur.path, { method: cur.method, token: cur.token, body: { ...cur.body, ...extra } });
    }
    // Content-Type varyasyonları
    for (const ct of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', 'application/json; charset=latin1', 'application/json; charset=utf-7', 'application/xml', '']) {
      const cur = await mk();
      await send(sc.name, `Content-Type ${ct}`, cur.path, { method: cur.method, token: cur.token, body: stringify(cur.body), headers: ct ? { 'Content-Type': ct } : { 'Content-Type': '' } });
    }
    // Yol parametresi mutasyonları
    const segs = base.path.split('/');
    for (let i = 0; i < segs.length; i += 1) {
      if (!/^\d+$/.test(segs[i])) continue;
      for (const pv of PATH_VALUES) {
        const cur = await mk();
        const s2 = cur.path.split('/'); s2[i] = pv;
        await send(sc.name, `yol[${i}]=${pv.slice(0, 30)}`, s2.join('/'), { method: cur.method, token: cur.token, body: cur.body });
      }
    }
    // Token varyasyonları
    for (const tk of [undefined, '', 'x', 'a.b.c', 'Bearer']) {
      const cur = await mk();
      const h = tk === undefined ? {} : { Authorization: tk === 'Bearer' ? 'Bearer' : `Bearer ${tk}` };
      await send(sc.name, `Authorization ${JSON.stringify(tk)}`, cur.path, { method: cur.method, body: cur.body, headers: h });
    }
    perScenario.push([sc.name, stats.total - before]);
  }
  return perScenario;
};

// Ham JSON korumalı mutasyon (clone yerine yapıyı kopyalar; {__raw} değerleri korunur)
function setAtRaw(o, p, v, del) {
  const c = structuredClone(o);
  let t = c;
  for (let i = 0; i < p.length - 1; i += 1) t = t[p[i]];
  const k = p[p.length - 1];
  if (del) { if (Array.isArray(t)) t.splice(k, 1); else delete t[k]; } else t[k] = v;
  return c;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await runSuite('fuzz', [
    ['fuzzer çalışır', async () => {
      const t0 = Date.now();
      const per = await runFuzz();
      console.log(`      (bcrypt çökme girdisi nedeniyle atlanan: ${skippedCrash})`);
      console.log(`      toplam istek: ${stats.total}, süre ${(Date.now() - t0) / 1000}s, seed ${SEED}`);
      console.log('      durum dağılımı:', JSON.stringify(stats.byStatus));
      console.log('      temel geçerli istek durumları:', baseStatus.join('; '));
      console.log('      409/429 dağılımı:\n        ' + Object.entries(msg409).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${v}x ${k}`).join('\n        '));
      console.log('      senaryo başına:', per.map(([n, c]) => `${n}=${c}`).join('; '));
    }],
    ['hiçbir girdi 5xx üretmemeli', async () => {
      assert.equal(serverErrors.length, 0, `${serverErrors.length} adet 5xx/bağlantı hatası:\n` + serverErrors.slice(0, 30).map((e) => `${e.label} | ${e.reqDesc} -> ${e.status} ${e.text}`).join('\n'));
    }],
    ['tüm hata yanıtları §1/§12 zarfına ve durum-kod eşlemesine uymalı', async () => {
      assert.equal(badEnvelope.length, 0, `${badEnvelope.length} zarf sorunu:\n` + badEnvelope.slice(0, 40).map((e) => `${e.label} | ${e.reqDesc} -> ${e.problem}`).join('\n'));
    }],
  ]);
}
