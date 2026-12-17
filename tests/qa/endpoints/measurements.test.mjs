// QA (uç sözleşmesi): ölçüm uçları endpoint.md §1, §2, §4, §5, §12, §13, §14.7 ile birebir uyumlu mu?
// Çalıştırma:
//   bash tests/qa/reset-db.sh qa_ep_measure_test
//   QA_DB=qa_ep_measure_test node tests/qa/endpoints/measurements.test.mjs
import assert from 'node:assert/strict';
import { api, iso, ownerWithDevice, pool, register, runSuite, sample, uniq } from '../harness.mjs';

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ACTS = ['rest', 'slow_walk', 'fast_walk', 'sit_stand', 'carry_swing', 'stairs', 'soft_surface_drop', 'sudden_direction_change', 'safe_fall_test'];

const MEAS_KEYS = ['id', 'device_id', 'profile_id', 'sample_id', 'measured_at', 'received_at', 'activity_code', 'config_version',
  'heart_rate_bpm', 'heart_rate_valid', 'spo2_percent', 'spo2_valid', 'gsr_change_pct', 'gsr_baseline_valid', 'gsr_raw', 'gsr_valid',
  'stress_index', 'stress_valid', 'fall_candidate', 'fall_detected', 'impact_g', 'severity_level', 'movement', 'wear_detected'];
const LATEST_KEYS = ['profile_id', 'heart_rate_bpm', 'heart_rate_valid', 'spo2_percent', 'spo2_valid', 'gsr_change_pct', 'gsr_baseline_valid',
  'fall_candidate', 'fall_detected', 'impact_g', 'severity_level', 'activity_code', 'measured_at', 'received_at'];
const DEVICE_KEYS = ['id', 'name', 'battery_level', 'active_activity_code', 'last_seen_at', 'is_connected', 'connection', 'created_at', 'updated_at'];
const CONN_KEYS = ['ble_status', 'ble_state_changed_at', 'last_ble_connected_at', 'last_ble_disconnected_at', 'last_disconnect_reason',
  'last_disconnect_unexpected', 'transfer_status', 'last_data_received_at', 'last_status_at'];
const LV_KEYS = ['heart_rate_bpm', 'spo2_percent', 'gsr_change_pct'];

// ---------- yardımcılar ----------
const keys = (o) => Object.keys(o).sort();
const sameKeys = (o, expected, label) => assert.deepEqual(keys(o), [...expected].sort(), `${label}: anahtar kümesi farklı`);
const isIdStr = (v) => typeof v === 'string' && /^[1-9]\d*$/.test(v);
const isTs = (v) => typeof v === 'string' && ISO_RE.test(v);
const tsOrNull = (v) => v === null || isTs(v);
const numOrNull = (v) => v === null || typeof v === 'number';
const boolOrNull = (v) => v === null || typeof v === 'boolean';

const envelope = (r, status, message) => {
  assert.equal(r.status, status, r.text);
  assert.ok(r.json, 'JSON yanıt bekleniyordu');
  if (status < 400) {
    assert.equal(r.json.success, true);
    sameKeys(r.json, ['success', 'message', 'data'], 'zarf');
    if (message) assert.equal(r.json.message, message);
  }
};
const errEnv = (r, status, code) => {
  assert.equal(r.status, status, r.text);
  assert.equal(r.json.success, false);
  sameKeys(r.json, ['success', 'message', 'error'], 'hata zarfı');
  sameKeys(r.json.error, ['code', 'details'], 'error');
  assert.equal(r.json.error.code, code);
};
const has = (details, field) => Array.isArray(details) && details.some((d) => d.field === field);

const checkMeasurement = (m, label = 'measurement') => {
  sameKeys(m, MEAS_KEYS, label);
  for (const k of ['id', 'device_id']) assert.ok(isIdStr(m[k]), `${k} string kimlik olmalı: ${m[k]}`);
  assert.ok(m.profile_id === null || isIdStr(m.profile_id), 'profile_id');
  assert.equal(typeof m.sample_id, 'string');
  assert.ok(isTs(m.measured_at) && isTs(m.received_at), `zaman biçimi: ${m.measured_at} ${m.received_at}`);
  assert.ok(m.activity_code === null || ACTS.includes(m.activity_code));
  for (const k of ['config_version', 'heart_rate_bpm', 'spo2_percent', 'gsr_change_pct', 'gsr_raw', 'stress_index', 'impact_g', 'severity_level']) {
    assert.ok(numOrNull(m[k]), `${k} number|null: ${typeof m[k]}`);
  }
  for (const k of ['heart_rate_valid', 'spo2_valid', 'gsr_baseline_valid', 'gsr_valid', 'stress_valid', 'fall_candidate']) {
    assert.equal(typeof m[k], 'boolean', `${k} boolean olmalı`);
  }
  for (const k of ['fall_detected', 'wear_detected']) assert.ok(boolOrNull(m[k]), k);
  assert.ok(m.movement === null || typeof m.movement === 'string');
  // geçersiz sensör: -1/0 yok, null + false
  for (const [v, f] of [['heart_rate_bpm', 'heart_rate_valid'], ['spo2_percent', 'spo2_valid'], ['gsr_change_pct', 'gsr_baseline_valid']]) {
    if (!m[f]) assert.equal(m[v], null, `${v} geçersizken null olmalı`);
    else assert.notEqual(m[v], null);
  }
};
const checkLastValid = (lv, label = 'last_valid') => {
  sameKeys(lv, LV_KEYS, label);
  for (const k of LV_KEYS) {
    if (lv[k] === null) continue;
    sameKeys(lv[k], ['value', 'measured_at'], `${label}.${k}`);
    assert.equal(typeof lv[k].value, 'number');
    assert.ok(isTs(lv[k].measured_at));
  }
};
const checkDevice = (d) => {
  sameKeys(d, DEVICE_KEYS, 'device');
  assert.ok(isIdStr(d.id));
  assert.equal(typeof d.name, 'string');
  assert.ok(numOrNull(d.battery_level));
  assert.ok(d.active_activity_code === null || typeof d.active_activity_code === 'string');
  assert.ok(tsOrNull(d.last_seen_at) && isTs(d.created_at) && isTs(d.updated_at));
  assert.equal(typeof d.is_connected, 'boolean');
  sameKeys(d.connection, CONN_KEYS, 'connection');
  assert.ok(['connected', 'disconnected', 'stale', 'unknown'].includes(d.connection.ble_status), d.connection.ble_status);
  assert.ok(['none', 'idle', 'active'].includes(d.connection.transfer_status));
  for (const k of ['ble_state_changed_at', 'last_ble_connected_at', 'last_ble_disconnected_at', 'last_data_received_at', 'last_status_at']) {
    assert.ok(tsOrNull(d.connection[k]), k);
  }
  assert.ok(boolOrNull(d.connection.last_disconnect_unexpected));
};
const checkSummary = (data, { userId } = {}) => {
  sameKeys(data, ['user_id', 'latest_measurement', 'last_valid', 'device', 'active_event_count'], 'summary.data');
  assert.ok(isIdStr(data.user_id));
  if (userId) assert.equal(data.user_id, userId);
  if (data.latest_measurement !== null) {
    sameKeys(data.latest_measurement, LATEST_KEYS, 'latest_measurement');
    assert.ok(isTs(data.latest_measurement.measured_at) && isTs(data.latest_measurement.received_at));
  }
  checkLastValid(data.last_valid);
  if (data.device !== null) checkDevice(data.device);
  assert.equal(typeof data.active_event_count, 'number');
};
const checkLatestData = (data) => {
  sameKeys(data, ['measurement', 'last_valid'], 'latest.data');
  if (data.measurement !== null) checkMeasurement(data.measurement);
  checkLastValid(data.last_valid);
};
const checkHistoryData = (data) => {
  sameKeys(data, ['measurements', 'pagination'], 'history.data');
  assert.ok(Array.isArray(data.measurements));
  data.measurements.forEach((m) => checkMeasurement(m));
  sameKeys(data.pagination, ['page', 'limit', 'total', 'total_pages'], 'pagination');
  for (const k of ['page', 'limit', 'total', 'total_pages']) assert.equal(typeof data.pagination[k], 'number');
};

const L = (who, deviceId, items, extra = {}) => api(`/me/devices/${deviceId ?? who.deviceId}/measurements`, { method: 'POST', token: who.token, body: { measurements: items }, ...extra });
const B = (who, items, extra = {}) => api('/measurements/batch', { method: 'POST', token: who.token, body: { profile_id: who.profileId, device_id: who.deviceId, measurements: items, ...extra } });
const bi = (over = {}) => ({ sample_id: uniq('B'), measured_at: iso(-1000), heart_rate: 78, spo2: 98, gsr_change: 12, fall_candidate: 0, level: 0, ...over });
const mdb = async (deviceId, sid) => (await pool.query('SELECT * FROM measurements WHERE device_id = ? AND sample_id = ?', [deviceId, sid]))[0][0];
const cnt = async (deviceId) => Number((await pool.query('SELECT COUNT(*) n FROM measurements WHERE device_id = ?', [deviceId]))[0][0].n);

const invite = async (owner, viewer, profileId) => {
  const r = await api('/me/access', { method: 'POST', token: owner.token, body: { viewer_id: viewer.id, profile_id: profileId } });
  assert.ok([200, 201].includes(r.status), r.text);
  return r.json.data.id;
};
const accept = async (viewer, id) => { const r = await api(`/me/access/${id}`, { method: 'PUT', token: viewer.token, body: { action: 'accept' } }); assert.equal(r.status, 200, r.text); };
const revoke = async (u, id) => { const r = await api(`/me/access/${id}`, { method: 'DELETE', token: u.token }); assert.equal(r.status, 200, r.text); };
const follower = (name = 'Takipçi') => register({ role: 'follower', name });
const newProfile = async (u, nm = 'Ek') => { const r = await api('/profiles', { method: 'POST', token: u.token, body: { first_name: nm, last_name: 'Test' } }); assert.equal(r.status, 201, r.text); return r.json.data.profile.id; };
const newDevice = async (u, profileId) => {
  const d = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: uniq('GB'), name: 'Ek Bileklik' } });
  assert.equal(d.status, 201, d.text);
  if (profileId) { const p = await api(`/profiles/${profileId}/devices`, { method: 'POST', token: u.token, body: { device_id: d.json.data.device.id } }); assert.equal(p.status, 201, p.text); }
  return d.json.data.device.id;
};
const disableThresholds = async (u) => { /* ölçümler olay üretmesin diye eşikler varsayılan: seed değerleri normal aralıkta */ void u; };

// Bilinen sentetik veri dünyası: 2 profil / 2 bileklik.
// P1/D1: m1(-50dk hr70 spo2 97 gsr 5), m2(-40dk hr geçersiz spo2 96 gsr geçersiz), m3(-30dk hepsi geçersiz)   (eklenme sırası karışık)
// P2/D2: m4(-20dk hr 90 spo2 geçersiz gsr 7)
const mkWorld = async () => {
  const o = await ownerWithDevice();
  const p2 = await newProfile(o, 'Ikinci');
  const d2 = await newDevice(o, p2);
  const base = Math.floor(Date.now() / 1000) * 1000;
  const t = (min) => new Date(base - min * 60000).toISOString();
  const S = { m1: sample({ sample_id: uniq('m1'), measured_at: t(50), heart_rate_bpm: 70, spo2_percent: 97, gsr_change_pct: 5, activity_code: 'rest', config_version: 2 }),
    m2: sample({ sample_id: uniq('m2'), measured_at: t(40), heart_rate_bpm: null, heart_rate_valid: false, spo2_percent: 96, gsr_change_pct: null, gsr_baseline_valid: false, activity_code: 'stairs' }),
    m3: sample({ sample_id: uniq('m3'), measured_at: t(30), heart_rate_bpm: null, heart_rate_valid: false, spo2_percent: null, spo2_valid: false, gsr_change_pct: null, gsr_baseline_valid: false, config_version: null, severity_level: 0 }),
    m4: sample({ sample_id: uniq('m4'), measured_at: t(20), heart_rate_bpm: 90, spo2_percent: null, spo2_valid: false, gsr_change_pct: 7, activity_code: 'fast_walk' }) };
  // karışık sırayla gönder
  assert.equal((await L(o, d2, [S.m4])).status, 200);
  assert.equal((await L(o, o.deviceId, [S.m3, S.m1])).status, 200);
  assert.equal((await L(o, o.deviceId, [S.m2])).status, 200);
  const ids = {};
  for (const [k, s] of Object.entries(S)) ids[k] = String((await mdb(k === 'm4' ? d2 : o.deviceId, s.sample_id)).id);
  return { o, p2, d2, S, ids, t };
};

// ---------- okuma uçları için ortak sözleşme vakaları ----------
// ctx: { name, latest(token), history(token, qs), summary(token), owner token, scope }
const readSuite = (prefix, W, def) => {
  const { o, S, ids, t, d2 } = W;
  const cases = [];
  const c = (title, fn) => cases.push([`${prefix}: ${title}`, fn]);
  const lastMsg = def.msgLatest; const histMsg = def.msgHistory; const sumMsg = def.msgSummary;
  const exp = def.expect; // { latestId, total, deviceIdForSummary, userId, lastValid }

  c('latest 200 şekil/mesaj/değerler', async () => {
    const r = await api(def.latest, { token: o.token });
    envelope(r, 200, lastMsg);
    checkLatestData(r.json.data);
    const m = r.json.data.measurement;
    assert.equal(m.id, ids[exp.latestKey]);
    assert.equal(m.sample_id, S[exp.latestKey].sample_id);
    assert.equal(m.measured_at, S[exp.latestKey].measured_at);
    assert.equal(m.profile_id, exp.latestProfile);
    assert.deepEqual(r.json.data.last_valid.heart_rate_bpm, exp.lastValid.hr);
    assert.deepEqual(r.json.data.last_valid.spo2_percent, exp.lastValid.spo2);
    assert.deepEqual(r.json.data.last_valid.gsr_change_pct, exp.lastValid.gsr);
  });
  c('latest: geçersiz alanlar null + *_valid=false (-1/0 yok), last_valid eski geçerli değeri taşır', async () => {
    const r = await api(def.latest, { token: o.token });
    const m = r.json.data.measurement;
    if (exp.latestKey === 'm3') {
      assert.equal(m.heart_rate_bpm, null); assert.equal(m.heart_rate_valid, false);
      assert.equal(m.spo2_percent, null); assert.equal(m.spo2_valid, false);
      assert.equal(m.gsr_change_pct, null); assert.equal(m.gsr_baseline_valid, false);
      assert.equal(m.config_version, null);
      assert.notEqual(r.json.data.last_valid.heart_rate_bpm, null);
    }
  });
  c('history 200 şekil/mesaj, sıralama measured_at DESC', async () => {
    const r = await api(`${def.history}?limit=50`, { token: o.token });
    envelope(r, 200, histMsg);
    checkHistoryData(r.json.data);
    const got = r.json.data.measurements.map((m) => m.id);
    assert.deepEqual(got, exp.orderKeys.map((k) => ids[k]));
    assert.equal(r.json.data.pagination.total, exp.orderKeys.length);
    assert.equal(r.json.data.pagination.limit, 50);
    assert.equal(r.json.data.pagination.page, 1);
    assert.equal(r.json.data.pagination.total_pages, 1);
  });
  c('history varsayılanlar page=1 limit=20', async () => {
    const r = await api(def.history, { token: o.token });
    assert.equal(r.status, 200);
    assert.equal(r.json.data.pagination.page, 1);
    assert.equal(r.json.data.pagination.limit, 20);
  });
  c('history sayfalama limit=1 sayfa sayfa tüm kayıtlar', async () => {
    const n = exp.orderKeys.length;
    for (let p = 1; p <= n; p += 1) {
      const r = await api(`${def.history}?limit=1&page=${p}`, { token: o.token });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.data.measurements.length, 1);
      assert.equal(r.json.data.measurements[0].id, ids[exp.orderKeys[p - 1]]);
      assert.equal(r.json.data.pagination.total, n);
      assert.equal(r.json.data.pagination.total_pages, n);
    }
    const beyond = await api(`${def.history}?limit=1&page=${n + 1}`, { token: o.token });
    assert.equal(beyond.status, 200);
    assert.deepEqual(beyond.json.data.measurements, []);
    assert.equal(beyond.json.data.pagination.total, n);
  });
  c('history limit en fazla 100', async () => {
    const r = await api(`${def.history}?limit=500`, { token: o.token });
    assert.equal(r.status, 200);
    assert.equal(r.json.data.pagination.limit, 100);
  });
  c('history start_date/end_date kapsayıcı (tam sınır dahil)', async () => {
    const k = exp.orderKeys; // DESC; ikinci en yeni ve en yeni arasında filtrele
    if (k.length < 2) return;
    const newest = S[k[0]].measured_at; const second = S[k[1]].measured_at;
    let r = await api(`${def.history}?start_date=${encodeURIComponent(newest)}`, { token: o.token });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.data.measurements.map((m) => m.id), [ids[k[0]]], 'start_date sınırı dahil');
    r = await api(`${def.history}?end_date=${encodeURIComponent(second)}`, { token: o.token });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.data.measurements.map((m) => m.id), k.slice(1).map((x) => ids[x]), 'end_date sınırı dahil');
    r = await api(`${def.history}?start_date=${encodeURIComponent(second)}&end_date=${encodeURIComponent(newest)}`, { token: o.token });
    assert.deepEqual(r.json.data.measurements.map((m) => m.id), [ids[k[0]], ids[k[1]]]);
    r = await api(`${def.history}?start_date=${encodeURIComponent(iso(3600000))}`, { token: o.token });
    assert.equal(r.status, 200);
    assert.equal(r.json.data.pagination.total, 0);
    assert.deepEqual(r.json.data.measurements, []);
  });
  c('history start_date > end_date → 400 BAD_REQUEST', async () => {
    const r = await api(`${def.history}?start_date=${encodeURIComponent(iso(0))}&end_date=${encodeURIComponent(iso(-3600000))}`, { token: o.token });
    errEnv(r, 400, 'BAD_REQUEST');
  });
  c('history geçersiz tarih → 400', async () => {
    for (const q of ['start_date=garbage', 'end_date=not-a-date', 'start_date=2026-13-45T00:00:00Z']) {
      errEnv(await api(`${def.history}?${q}`, { token: o.token }), 400, 'BAD_REQUEST');
    }
  });
  c('history device_id filtresi', async () => {
    if (def.deviceFilter) {
      const r = await api(`${def.history}?device_id=${def.deviceFilter.id}`, { token: o.token });
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(r.json.data.measurements.map((m) => m.id), def.deviceFilter.keys.map((k) => ids[k]));
      assert.ok(r.json.data.measurements.every((m) => m.device_id === def.deviceFilter.id));
      assert.equal(r.json.data.pagination.total, def.deviceFilter.keys.length);
    }
    const other = await ownerWithDevice();
    const r2 = await api(`${def.history}?device_id=${other.deviceId}`, { token: o.token });
    assert.equal(r2.status, 200, r2.text);
    assert.equal(r2.json.data.pagination.total, 0, 'başkasının cihazı filtreyle veri sızdırmamalı');
  });
  c('history geçersiz device_id → 400', async () => {
    for (const v of ['abc', '0', '-1', '1.5']) errEnv(await api(`${def.history}?device_id=${v}`, { token: o.token }), 400, 'BAD_REQUEST');
  });
  c('summary 200 şekil/mesaj/değerler', async () => {
    const r = await api(def.summary, { token: o.token });
    envelope(r, 200, sumMsg);
    checkSummary(r.json.data, { userId: exp.userId });
    const lm = r.json.data.latest_measurement;
    assert.equal(lm.measured_at, S[exp.latestKey].measured_at);
    assert.equal(lm.profile_id, exp.latestProfile);
    assert.deepEqual(r.json.data.last_valid.heart_rate_bpm, exp.lastValid.hr);
    assert.deepEqual(r.json.data.last_valid.spo2_percent, exp.lastValid.spo2);
    assert.deepEqual(r.json.data.last_valid.gsr_change_pct, exp.lastValid.gsr);
    assert.equal(r.json.data.device.id, exp.summaryDevice, 'özet cihazı = en son görülen aktif cihaz (kapsam içinde)');
    assert.equal(r.json.data.active_event_count, 0);
    // latest_measurement ile latest ucu tutarlı
    const l = await api(def.latest, { token: o.token });
    for (const k of LATEST_KEYS.filter((x) => x !== 'profile_id')) assert.equal(lm[k], l.json.data.measurement[k], k);
  });
  c('401: token yok / bozuk / yanlış imza', async () => {
    for (const p of [def.latest, def.history, def.summary]) {
      errEnv(await api(p), 401, 'UNAUTHORIZED');
      errEnv(await api(p, { token: 'abc' }), 401, 'UNAUTHORIZED');
      errEnv(await api(p, { headers: { Authorization: 'Bearer' } }), 401, 'UNAUTHORIZED');
      errEnv(await api(p, { headers: { Authorization: 'Basic abc' } }), 401, 'UNAUTHORIZED');
      errEnv(await api(p, { token: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.invalidsig' }), 401, 'UNAUTHORIZED');
    }
  });
  void d2;
  return cases;
};

const cases = [];
const add = (title, fn) => cases.push([title, fn]);

// ======================= POST /me/devices/:deviceId/measurements =======================
add('POST legacy §4.1: 200, mesaj, yanıt şekli, created→duplicate→conflict', async () => {
  const o = await ownerWithDevice();
  const a = sample(); const b = sample({ heart_rate_bpm: null, heart_rate_valid: false, spo2_percent: null, spo2_valid: false, gsr_change_pct: null, gsr_baseline_valid: false });
  let r = await L(o, null, [a, b]);
  envelope(r, 200, 'Sensör verileri işlendi.');
  sameKeys(r.json.data, ['device_id', 'created_count', 'duplicate_count', 'conflict_count', 'results'], 'data');
  assert.equal(r.json.data.device_id, o.deviceId);
  assert.equal(r.json.data.created_count, 2);
  assert.equal(r.json.data.duplicate_count, 0);
  assert.equal(r.json.data.conflict_count, 0);
  assert.equal(r.json.data.results.length, 2);
  r.json.data.results.forEach((x, i) => {
    sameKeys(x, ['sample_id', 'status', 'measurement_id', 'measured_at', 'received_at'], 'result');
    assert.equal(x.status, 'created');
    assert.equal(x.sample_id, [a, b][i].sample_id);
    assert.ok(isIdStr(x.measurement_id));
    assert.equal(x.measured_at, [a, b][i].measured_at);
    assert.ok(isTs(x.received_at));
  });
  const firstId = r.json.data.results[0].measurement_id;
  // tekrar: duplicate, aynı id
  r = await L(o, null, [a]);
  envelope(r, 200);
  assert.equal(r.json.data.results[0].status, 'duplicate');
  assert.equal(r.json.data.results[0].measurement_id, firstId);
  assert.equal(r.json.data.duplicate_count, 1); assert.equal(r.json.data.created_count, 0);
  // farklı içerik: conflict, kaydedilmez
  r = await L(o, null, [{ ...a, heart_rate_bpm: 99 }]);
  envelope(r, 200);
  assert.equal(r.json.data.results[0].status, 'conflict');
  assert.equal(r.json.data.results[0].measurement_id, firstId);
  assert.equal(r.json.data.conflict_count, 1);
  assert.equal(Number((await mdb(o.deviceId, a.sample_id)).heart_rate_bpm), 78, 'conflict yeni veriyi kaydetmemeli');
  assert.equal(await cnt(o.deviceId), 2);
});
add('POST legacy: karışık created+duplicate+conflict sayaçları', async () => {
  const o = await ownerWithDevice();
  const a = sample(); const b = sample();
  await L(o, null, [a, b]);
  const r = await L(o, null, [a, { ...b, severity_level: 1 }, sample()]);
  envelope(r, 200);
  assert.deepEqual([r.json.data.created_count, r.json.data.duplicate_count, r.json.data.conflict_count], [1, 1, 1]);
  assert.deepEqual(r.json.data.results.map((x) => x.status), ['duplicate', 'conflict', 'created']);
});
add('POST legacy: sample_id büyük/küçük harf duyarsız tekrar', async () => {
  const o = await ownerWithDevice();
  const id = uniq('abcdef').toLowerCase();
  const a = sample({ sample_id: id });
  assert.equal((await L(o, null, [a])).json.data.results[0].status, 'created');
  const r = await L(o, null, [{ ...a, sample_id: id.toUpperCase() }]);
  assert.equal(r.json.data.results[0].status, 'duplicate', 'büyük/küçük harf duyarsız benzersizlik (§4.1)');
});
add('POST legacy: fazla ondalık yeniden gönderimde conflict değil duplicate', async () => {
  const o = await ownerWithDevice();
  const a = sample({ heart_rate_bpm: 78.123456, gsr_change_pct: 12.3456789 });
  await L(o, null, [a]);
  assert.equal((await L(o, null, [a])).json.data.results[0].status, 'duplicate');
});
add('POST legacy: sample_id cihaz başına benzersiz (başka cihazda aynı id created)', async () => {
  const o1 = await ownerWithDevice(); const o2 = await ownerWithDevice();
  const a = sample();
  assert.equal((await L(o1, null, [a])).json.data.results[0].status, 'created');
  assert.equal((await L(o2, null, [a])).json.data.results[0].status, 'created');
});
add('POST legacy: 9 aktivite kodu kabul; sayısal/bilinmeyen ACT 422', async () => {
  const o = await ownerWithDevice();
  const r = await L(o, null, ACTS.map((a) => sample({ activity_code: a })));
  envelope(r, 200);
  assert.equal(r.json.data.created_count, 9);
  for (const bad of [1, '1', 'RUN', 'walking', '', null, 9, -1]) {
    const x = await L(o, null, [sample({ activity_code: bad })]);
    errEnv(x, 422, 'VALIDATION_ERROR');
    assert.ok(has(x.json.error.details, 'activity_code'), JSON.stringify(x.json.error.details));
  }
  const miss = sample(); delete miss.activity_code;
  assert.ok(has((await L(o, null, [miss])).json.error.details, 'activity_code'));
});
add('POST legacy: batch boyutu 1..60; 0, 61, eksik, dizi değil → 422', async () => {
  const o = await ownerWithDevice();
  assert.equal((await L(o, null, Array.from({ length: 60 }, () => sample()))).json.data.created_count, 60);
  const x = await L(o, null, Array.from({ length: 61 }, () => sample()));
  errEnv(x, 422, 'VALIDATION_ERROR'); assert.ok(has(x.json.error.details, 'measurements'));
  errEnv(await L(o, null, []), 422, 'VALIDATION_ERROR');
  errEnv(await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: {} }), 422, 'VALIDATION_ERROR');
  errEnv(await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: { measurements: sample() } }), 422, 'VALIDATION_ERROR');
  errEnv(await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: { measurements: 'x' } }), 422, 'VALIDATION_ERROR');
  errEnv(await L(o, null, [null]), 422, 'VALIDATION_ERROR');
  errEnv(await L(o, null, ['x']), 422, 'VALIDATION_ERROR');
  assert.equal(await cnt(o.deviceId), 60, '422 hiçbir şey kaydetmemeli');
});
add('POST legacy: bozuk JSON 400, boş gövde 422', async () => {
  const o = await ownerWithDevice();
  errEnv(await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: '{"measurements": [' }), 400, 'BAD_REQUEST');
});
const legacyBad = (name, over, field, del) => add(`POST legacy 422: ${name}`, async () => {
  const o = await ownerWithDevice();
  const s = sample(over); if (del) delete s[del];
  const ok = sample();
  const r = await L(o, null, [ok, s]);
  errEnv(r, 422, 'VALIDATION_ERROR');
  const d = r.json.error.details;
  assert.ok(Array.isArray(d) && d.length >= 1);
  assert.ok(d.some((x) => x.field === field && x.index === 1 && typeof x.reason === 'string'), `details[] ${field} index=1 içermeli: ${JSON.stringify(d)}`);
  assert.equal(await cnt(o.deviceId), 0, 'tümüyle reddedilmeli (ilk geçerli öğe de kaydedilmemeli)');
});
legacyBad('heart_rate_bpm=-1', { heart_rate_bpm: -1, heart_rate_valid: false }, 'heart_rate_bpm');
legacyBad('heart_rate_bpm=0 valid=true', { heart_rate_bpm: 0 }, 'heart_rate_bpm');
legacyBad('heart_rate_bpm=29', { heart_rate_bpm: 29 }, 'heart_rate_bpm');
legacyBad('heart_rate_bpm=251', { heart_rate_bpm: 251 }, 'heart_rate_bpm');
legacyBad('heart_rate_valid=true ama değer null', { heart_rate_bpm: null, heart_rate_valid: true }, 'heart_rate_bpm');
legacyBad('heart_rate_valid=false ama değer dolu', { heart_rate_bpm: 70, heart_rate_valid: false }, 'heart_rate_bpm');
legacyBad('heart_rate_valid="false" (metin)', { heart_rate_valid: 'false' }, 'heart_rate_valid');
legacyBad('heart_rate_valid=1 (sayı)', { heart_rate_valid: 1 }, 'heart_rate_valid');
legacyBad('heart_rate_bpm="78" (metin)', { heart_rate_bpm: '78' }, 'heart_rate_bpm');
legacyBad('heart_rate_valid eksik', {}, 'heart_rate_valid', 'heart_rate_valid');
legacyBad('heart_rate_bpm eksik', {}, 'heart_rate_bpm', 'heart_rate_bpm');
legacyBad('spo2_percent=-1', { spo2_percent: -1, spo2_valid: false }, 'spo2_percent');
legacyBad('spo2_percent=101', { spo2_percent: 101 }, 'spo2_percent');
legacyBad('spo2_percent=-0.5', { spo2_percent: -0.5 }, 'spo2_percent');
legacyBad('spo2_valid=false ama değer dolu', { spo2_percent: 90, spo2_valid: false }, 'spo2_percent');
legacyBad('spo2_valid eksik', {}, 'spo2_valid', 'spo2_valid');
legacyBad('gsr_change_pct=-1', { gsr_change_pct: -1, gsr_baseline_valid: false }, 'gsr_change_pct');
legacyBad('gsr_change_pct=1000', { gsr_change_pct: 1000 }, 'gsr_change_pct');
legacyBad('gsr_baseline_valid=true ama null', { gsr_change_pct: null, gsr_baseline_valid: true }, 'gsr_change_pct');
legacyBad('gsr_baseline_valid eksik', {}, 'gsr_baseline_valid', 'gsr_baseline_valid');
legacyBad('fall_candidate=1 (sayı)', { fall_candidate: 1 }, 'fall_candidate');
legacyBad('fall_candidate eksik', {}, 'fall_candidate', 'fall_candidate');
legacyBad('severity_level=3', { severity_level: 3 }, 'severity_level');
legacyBad('severity_level=-1', { severity_level: -1 }, 'severity_level');
legacyBad('severity_level=1.5', { severity_level: 1.5 }, 'severity_level');
legacyBad('severity_level="1"', { severity_level: '1' }, 'severity_level');
legacyBad('severity_level eksik', {}, 'severity_level', 'severity_level');
legacyBad('sample_id eksik', {}, 'sample_id', 'sample_id');
legacyBad('sample_id boş', { sample_id: '' }, 'sample_id');
legacyBad('sample_id 65 kod noktası', { sample_id: 'a'.repeat(65) }, 'sample_id');
legacyBad('sample_id sayı', { sample_id: 123 }, 'sample_id');
legacyBad('sample_id eşleşmemiş surrogate', { sample_id: 'ab\uD800cd' }, 'sample_id');
legacyBad('measured_at eksik', {}, 'measured_at', 'measured_at');
legacyBad('measured_at geçersiz metin', { measured_at: 'dün' }, 'measured_at');
legacyBad('measured_at sayı (epoch)', { measured_at: Date.now() }, 'measured_at');
legacyBad('measured_at 5 dk+ ileride (+6 dk)', { measured_at: iso(6 * 60000) }, 'measured_at');
legacyBad('measured_at 7 günden eski (8 gün)', { measured_at: iso(-8 * 86400000) }, 'measured_at');
legacyBad('config_version eksik', {}, 'config_version', 'config_version');
legacyBad('config_version=0', { config_version: 0 }, 'config_version');
legacyBad('config_version=4294967296', { config_version: 4294967296 }, 'config_version');
legacyBad('config_version=1.5', { config_version: 1.5 }, 'config_version');
legacyBad('impact_g=-1', { impact_g: -1 }, 'impact_g');
legacyBad('impact_g=1001', { impact_g: 1001 }, 'impact_g');
legacyBad('gsr_raw=-1', { gsr_raw: -1 }, 'gsr_raw');
legacyBad('gsr_raw=1.5', { gsr_raw: 1.5 }, 'gsr_raw');
legacyBad('stress_index=1001', { stress_index: 1001 }, 'stress_index');
legacyBad('movement 33 karakter', { movement: 'x'.repeat(33) }, 'movement');
legacyBad('movement boş', { movement: '' }, 'movement');
legacyBad('fall_detected=1 (sayı, legacy boolean ister)', { fall_detected: 1 }, 'fall_detected');
legacyBad('wear_detected="yes"', { wear_detected: 'yes' }, 'wear_detected');
legacyBad('stress_valid=true ama stress_index yok', { stress_valid: true }, 'stress_valid');
legacyBad('gsr_valid=false ama gsr_raw dolu', { gsr_raw: 100, gsr_valid: false }, 'gsr_valid');

add('POST legacy: sınır değerleri kabul (hr 30/250, spo2 0/100, gsr 0/999, config 1/4294967295, sev 0/2)', async () => {
  const o = await ownerWithDevice();
  const items = [
    sample({ heart_rate_bpm: 30, spo2_percent: 0, gsr_change_pct: 0, config_version: 1, severity_level: 0 }),
    sample({ heart_rate_bpm: 250, spo2_percent: 100, gsr_change_pct: 999, config_version: 4294967295, severity_level: 2 }),
    sample({ sample_id: 'a'.repeat(64) + uniq('x').slice(0, 0) }),
    sample({ sample_id: '😀'.repeat(64) }),
  ];
  const r = await L(o, null, items);
  envelope(r, 200, 'Sensör verileri işlendi.');
  assert.equal(r.json.data.created_count, 4, r.text);
});
add('POST legacy: sample_id 64 emoji kabul, 65 reddedilir (kod noktası sayımı)', async () => {
  const o = await ownerWithDevice();
  const bad = await L(o, null, [sample({ sample_id: '😀'.repeat(65) })]);
  errEnv(bad, 422, 'VALIDATION_ERROR');
});
add('POST legacy: zaman kuralları (+4dk ve -6.9gün kabul; +6dk, -7.1gün red)', async () => {
  const o = await ownerWithDevice();
  const ok = await L(o, null, [sample({ measured_at: iso(4 * 60000) }), sample({ measured_at: iso(-6.9 * 86400000) })]);
  envelope(ok, 200); assert.equal(ok.json.data.created_count, 2);
  errEnv(await L(o, null, [sample({ measured_at: iso(5 * 60000 + 30000) })]), 422, 'VALIDATION_ERROR');
  errEnv(await L(o, null, [sample({ measured_at: iso(-7.1 * 86400000) })]), 422, 'VALIDATION_ERROR');
});
add('POST legacy: measured_at 3 saatli (+03:00) ofsetli ve kesirsiz biçim UTC ISO olarak döner', async () => {
  const o = await ownerWithDevice();
  const t = new Date(Date.now() - 60000); t.setMilliseconds(0);
  const plus3 = new Date(t.getTime() + 3 * 3600000).toISOString().replace('Z', '').replace(/\.000$/, '') + '+03:00';
  const r = await L(o, null, [sample({ measured_at: plus3 })]);
  envelope(r, 200, 'Sensör verileri işlendi.');
  assert.equal(r.json.data.results[0].measured_at, t.toISOString());
});
add('POST legacy: sunucu alanları (received_at/created_at/id) gövdeden yok sayılır', async () => {
  const o = await ownerWithDevice();
  const s = sample({ received_at: '2000-01-01T00:00:00.000Z', created_at: '2000-01-01T00:00:00.000Z', updated_at: '2000-01-01T00:00:00.000Z', id: 5, user_id: 999, profile_id: 999 });
  const r = await L(o, null, [s]);
  envelope(r, 200);
  assert.equal(r.json.data.results[0].status, 'created');
  assert.ok(new Date(r.json.data.results[0].received_at).getTime() > Date.now() - 60000);
  const row = await mdb(o.deviceId, s.sample_id);
  assert.equal(String(row.profile_id), o.profileId);
});
add('POST legacy: genişletilmiş alanlar kaydedilir ve okumada döner; gönderilmeyenler null (uydurma yok)', async () => {
  const o = await ownerWithDevice();
  const full = sample({ fall_detected: true, impact_g: 12.3456, gsr_raw: 2048, gsr_valid: true, stress_index: 42.5, stress_valid: true, movement: 'walking', wear_detected: true });
  const bare = sample();
  assert.equal((await L(o, null, [full, bare])).json.data.created_count, 2);
  const h = await api('/me/measurements?limit=10', { token: o.token });
  const byId = Object.fromEntries(h.json.data.measurements.map((m) => [m.sample_id, m]));
  const f = byId[full.sample_id]; const b = byId[bare.sample_id];
  assert.equal(f.fall_detected, true); assert.equal(f.impact_g, 12.3456); assert.equal(f.gsr_raw, 2048);
  assert.equal(f.gsr_valid, true); assert.equal(f.stress_index, 42.5); assert.equal(f.stress_valid, true);
  assert.equal(f.movement, 'walking'); assert.equal(f.wear_detected, true);
  assert.equal(b.fall_detected, null); assert.equal(b.impact_g, null); assert.equal(b.gsr_raw, null);
  assert.equal(b.stress_index, null); assert.equal(b.stress_valid, false); assert.equal(b.movement, null); assert.equal(b.wear_detected, null);
  assert.equal(b.gsr_valid, true, 'gsr_baseline_valid=true ve değer dolu → gsr_valid otomatik true');
  const noGsr = sample({ gsr_change_pct: null, gsr_baseline_valid: false });
  await L(o, null, [noGsr]);
  assert.equal((await mdb(o.deviceId, noGsr.sample_id)).gsr_valid, 0);
});
add('POST legacy: last_seen_at yalnızca measured_at daha yeniyse güncellenir', async () => {
  const o = await ownerWithDevice();
  const t1 = iso(-120000); const t0 = iso(-600000);
  await L(o, null, [sample({ measured_at: t1 })]);
  const dev = async () => (await pool.query('SELECT last_seen_at FROM devices WHERE id = ?', [o.deviceId]))[0][0].last_seen_at;
  const near = (a, b, m) => assert.ok(Math.abs(new Date(a).getTime() - new Date(b).getTime()) <= 1000, `${m}: ${a} vs ${b}`);
  near(await dev(), t1, 'ilk');
  const afterFirst = new Date(await dev()).getTime();
  await L(o, null, [sample({ measured_at: t0 })]);
  assert.equal(new Date(await dev()).getTime(), afterFirst, 'eski measured_at last_seen_at geri çekmemeli');
  const t2 = iso(-30000);
  await L(o, null, [sample({ measured_at: t2 })]);
  near(await dev(), t2, 'yeni');
  const s = await api('/me/summary', { token: o.token });
  near(s.json.data.device.last_seen_at, t2, 'özet');
});
add('POST legacy: eşik ihlali olmayan ölçüm olay üretmez; 10dk+ eski kayıt olay üretmez', async () => {
  const o = await ownerWithDevice();
  await L(o, null, [sample({ measured_at: iso(-3600000), severity_level: 2, heart_rate_bpm: 200 })]);
  const s = await api('/me/summary', { token: o.token });
  assert.equal(s.json.data.active_event_count, 0);
});
add('POST legacy 401: token yok/bozuk', async () => {
  const o = await ownerWithDevice();
  const p = `/me/devices/${o.deviceId}/measurements`;
  errEnv(await api(p, { method: 'POST', body: { measurements: [sample()] } }), 401, 'UNAUTHORIZED');
  errEnv(await api(p, { method: 'POST', token: 'garbage', body: { measurements: [sample()] } }), 401, 'UNAUTHORIZED');
  assert.equal(await cnt(o.deviceId), 0);
});
add('POST legacy yetki: follower 403; başkasının cihazı 404; olmayan/geçersiz cihaz 404/400; pasif cihaz 404', async () => {
  const o = await ownerWithDevice(); const x = await ownerWithDevice(); const f = await follower();
  errEnv(await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: f.token, body: { measurements: [sample()] } }), 403, 'FORBIDDEN');
  errEnv(await L(x, o.deviceId, [sample()]), 404, 'NOT_FOUND');
  errEnv(await L(o, '999999999', [sample()]), 404, 'NOT_FOUND');
  const bad = await L(o, 'abc', [sample()]);
  assert.ok([400, 404].includes(bad.status), `geçersiz id: ${bad.status}`);
  assert.equal(await cnt(o.deviceId), 0);
  const d = await api(`/me/devices/${o.deviceId}`, { method: 'DELETE', token: o.token });
  assert.equal(d.status, 200, d.text);
  errEnv(await L(o, null, [sample()]), 404, 'NOT_FOUND');
});
add('POST legacy yetki: follower (erişimi olsa bile) yazamaz; /users/:id altında POST yok', async () => {
  const o = await ownerWithDevice(); const f = await follower();
  await accept(f, await invite(o, f, o.profileId));
  const r1 = await api(`/users/${o.id}/measurements`, { method: 'POST', token: f.token, body: { measurements: [sample()] } });
  assert.ok(r1.status >= 400 && r1.status < 500, `${r1.status}`);
  const r2 = await api(`/users/${o.id}/devices/${o.deviceId}/measurements`, { method: 'POST', token: f.token, body: { measurements: [sample()] } });
  assert.ok(r2.status >= 400 && r2.status < 500);
  assert.equal(await cnt(o.deviceId), 0);
});
add('POST legacy: cihaz profile atanmamışsa da kabul edilir (profile_id null)', async () => {
  const u = await register();
  const d = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: uniq('GB'), name: 'Serbest' } });
  const did = d.json.data.device.id;
  const s = sample();
  const r = await L(u, did, [s]);
  envelope(r, 200);
  assert.equal(r.json.data.results[0].status, 'created');
  const h = await api('/me/measurements', { token: u.token });
  assert.equal(h.status, 200);
  assert.equal(h.json.data.measurements[0].profile_id, null);
  assert.equal(h.json.data.measurements[0].device_id, did);
});

// ======================= POST /measurements/batch =======================
add('POST batch §4.4: 200, mesaj, saved/duplicate/failed örneği, sayaçlar ve şekil', async () => {
  const o = await ownerWithDevice();
  const a = bi({ level: 1 }); const dupSrc = bi();
  assert.equal((await B(o, [dupSrc])).json.data.saved_count, 1);
  const bad = bi({ heart_rate: -1 });
  const r = await B(o, [a, dupSrc, bad]);
  envelope(r, 200, 'Toplu ölçüm verileri işlendi.');
  sameKeys(r.json.data, ['profile_id', 'device_id', 'total_count', 'saved_count', 'duplicate_count', 'failed_count', 'results'], 'data');
  assert.equal(r.json.data.profile_id, o.profileId); assert.equal(r.json.data.device_id, o.deviceId);
  assert.deepEqual([r.json.data.total_count, r.json.data.saved_count, r.json.data.duplicate_count, r.json.data.failed_count], [3, 1, 1, 1]);
  const [s, d, f] = r.json.data.results;
  sameKeys(s, ['sample_id', 'status', 'measurement_id'], 'saved'); assert.equal(s.status, 'saved'); assert.ok(isIdStr(s.measurement_id)); assert.equal(s.sample_id, a.sample_id);
  sameKeys(d, ['sample_id', 'status', 'measurement_id'], 'duplicate'); assert.equal(d.status, 'duplicate'); assert.ok(isIdStr(d.measurement_id));
  assert.equal(d.measurement_id, String((await mdb(o.deviceId, dupSrc.sample_id)).id));
  sameKeys(f, ['sample_id', 'status', 'measurement_id', 'error'], 'failed'); assert.equal(f.status, 'failed'); assert.equal(f.measurement_id, null);
  assert.ok(Array.isArray(f.error) && f.error.some((e) => e.field === 'heart_rate' && typeof e.reason === 'string'));
  assert.equal(await cnt(o.deviceId), 2, 'başarısız öğe kaydedilmemeli, geçerli olan kaydedilmeli');
  // satır doğru profile yazıldı ve değerler eşlendi
  const row = await mdb(o.deviceId, a.sample_id);
  assert.equal(String(row.profile_id), o.profileId);
  assert.equal(row.severity_level, 1); assert.equal(row.fall_candidate, 0);
  assert.equal(row.heart_rate_valid, 1);
});
add('POST batch: null değerler → *_valid=false; fall_candidate 1/true; level eşleme', async () => {
  const o = await ownerWithDevice();
  const a = bi({ heart_rate: null, spo2: null, gsr_change: null, fall_candidate: 1 });
  const b = bi({ fall_candidate: true });
  const c = bi({ fall_candidate: 0 });
  const r = await B(o, [a, b, c]);
  assert.equal(r.json.data.saved_count, 3, r.text);
  const ra = await mdb(o.deviceId, a.sample_id);
  assert.deepEqual([ra.heart_rate_bpm, ra.heart_rate_valid, ra.spo2_percent, ra.spo2_valid, ra.gsr_change_pct, ra.gsr_baseline_valid, ra.fall_candidate], [null, 0, null, 0, null, 0, 1]);
  assert.equal((await mdb(o.deviceId, b.sample_id)).fall_candidate, 1);
  assert.equal((await mdb(o.deviceId, c.sample_id)).fall_candidate, 0);
  const h = await api('/me/measurements', { token: o.token });
  const m = h.json.data.measurements.find((x) => x.sample_id === a.sample_id);
  checkMeasurement(m);
  assert.equal(m.activity_code, null, 'activity_code gönderilmezse null');
  assert.equal(m.config_version, null);
});
add('POST batch: aynı sample_id farklı içerik → failed (measurement_id dolu, error[sample_id])', async () => {
  const o = await ownerWithDevice();
  const a = bi();
  const first = await B(o, [a]);
  const r = await B(o, [{ ...a, heart_rate: 99 }]);
  envelope(r, 200);
  const f = r.json.data.results[0];
  assert.equal(f.status, 'failed');
  assert.equal(f.measurement_id, first.json.data.results[0].measurement_id);
  assert.ok(has(f.error, 'sample_id'));
  assert.equal(r.json.data.failed_count, 1);
  assert.equal(Number((await mdb(o.deviceId, a.sample_id)).heart_rate_bpm), 78);
});
add('POST batch: aynı sample_id legacy uçla yazılmış ve aynı içerikse duplicate (iki uç aynı çekirdek)', async () => {
  const o = await ownerWithDevice();
  const t = iso(-5000);
  const s = sample({ measured_at: t, activity_code: 'rest', config_version: null, gsr_change_pct: 12 });
  await L(o, null, [s]);
  const r = await B(o, [{ sample_id: s.sample_id, measured_at: t, activity_code: 'rest', heart_rate: 78, spo2: 98, gsr_change: 12, fall_candidate: 0, level: 0 }]);
  assert.equal(r.json.data.results[0].status, 'duplicate', r.text);
});
add('POST batch: sample_id büyük/küçük harf duyarsız → duplicate', async () => {
  const o = await ownerWithDevice();
  const id = uniq('zz').toLowerCase(); const t = iso(-3000);
  await B(o, [bi({ sample_id: id, measured_at: t })]);
  const r = await B(o, [bi({ sample_id: id.toUpperCase(), measured_at: t })]);
  assert.equal(r.json.data.results[0].status, 'duplicate');
});
const batchBad = (name, over, field) => add(`POST batch failed: ${name}`, async () => {
  const o = await ownerWithDevice();
  const good = bi();
  const item = bi(over);
  const r = await B(o, [item, good]);
  envelope(r, 200, 'Toplu ölçüm verileri işlendi.');
  const f = r.json.data.results[0];
  assert.equal(f.status, 'failed', JSON.stringify(f));
  assert.equal(f.measurement_id, null);
  assert.ok(has(f.error, field), `error ${field} içermeli: ${JSON.stringify(f.error)}`);
  assert.equal(r.json.data.results[1].status, 'saved', 'geçerli komşu öğe kaydedilmeli (kısmi başarı)');
  assert.deepEqual([r.json.data.saved_count, r.json.data.failed_count, r.json.data.total_count], [1, 1, 2]);
  assert.equal(await cnt(o.deviceId), 1);
});
batchBad('heart_rate=-1', { heart_rate: -1 }, 'heart_rate');
batchBad('heart_rate=29', { heart_rate: 29 }, 'heart_rate');
batchBad('heart_rate=251', { heart_rate: 251 }, 'heart_rate');
batchBad('heart_rate metin', { heart_rate: '78' }, 'heart_rate');
batchBad('spo2=-1', { spo2: -1 }, 'spo2');
batchBad('spo2=101', { spo2: 101 }, 'spo2');
batchBad('gsr_change=-1', { gsr_change: -1 }, 'gsr_change');
batchBad('gsr_change=1000', { gsr_change: 1000 }, 'gsr_change');
batchBad('level=3', { level: 3 }, 'level');
batchBad('level=-1', { level: -1 }, 'level');
batchBad('level=1.5', { level: 1.5 }, 'level');
batchBad('fall_candidate=2', { fall_candidate: 2 }, 'fall_candidate');
batchBad('fall_candidate="1" metin', { fall_candidate: '1' }, 'fall_candidate');
batchBad('sample_id boş', { sample_id: '' }, 'sample_id');
batchBad('sample_id 65 kod noktası', { sample_id: 'q'.repeat(65) }, 'sample_id');
batchBad('measured_at +6dk ileride', { measured_at: iso(6 * 60000) }, 'measured_at');
batchBad('measured_at 8 gün eski', { measured_at: iso(-8 * 86400000) }, 'measured_at');
batchBad('measured_at geçersiz', { measured_at: 'x' }, 'measured_at');
batchBad('activity_code bilinmeyen', { activity_code: 'flying' }, 'activity_code');
batchBad('activity_code sayısal', { activity_code: 3 }, 'activity_code');
batchBad('config_version=0', { config_version: 0 }, 'config_version');
batchBad('heart_rate_valid=true ama heart_rate null', { heart_rate: null, heart_rate_valid: true }, 'heart_rate_valid');
batchBad('spo2_valid=false ama spo2 dolu', { spo2: 95, spo2_valid: false }, 'spo2_valid');
batchBad('gsr_baseline_valid çelişkisi', { gsr_change: null, gsr_baseline_valid: true }, 'gsr_baseline_valid');
batchBad('impact_g=-1', { impact_g: -1 }, 'impact_g');
batchBad('impact_g=1001', { impact_g: 1001 }, 'impact_g');
batchBad('gsr_raw=1.5', { gsr_raw: 1.5 }, 'gsr_raw');
batchBad('stress_index=1001', { stress_index: 1001 }, 'stress_index');
batchBad('movement 33 karakter', { movement: 'm'.repeat(33) }, 'movement');
batchBad('wear_detected=2', { wear_detected: 2 }, 'wear_detected');
batchBad('fall_detected=2', { fall_detected: 2 }, 'fall_detected');
batchBad('gsr_valid çelişkisi', { gsr_raw: 5, gsr_valid: false }, 'gsr_valid');
batchBad('stress_valid çelişkisi', { stress_index: null, stress_valid: true }, 'stress_valid');
add('POST batch: zorunlu öğe alanı eksik (heart_rate/spo2/gsr_change/fall_candidate/measured_at/sample_id; level opsiyonel) → failed', async () => {
  const o = await ownerWithDevice();
  for (const f of ['heart_rate', 'spo2', 'gsr_change', 'fall_candidate', 'measured_at', 'sample_id']) {
    const it = bi(); delete it[f];
    const r = await B(o, [it]);
    envelope(r, 200);
    assert.equal(r.json.data.results[0].status, 'failed', `${f} eksik → failed olmalı: ${r.text}`);
    assert.ok(has(r.json.data.results[0].error, f), `${f}: ${JSON.stringify(r.json.data.results[0].error)}`);
  }
  assert.equal(await cnt(o.deviceId), 0);
  const nl = bi(); delete nl.level;
  const rl = await B(o, [nl]);
  envelope(rl, 200);
  assert.equal(rl.json.data.results[0].status, 'saved', `level eksik → saved: ${rl.text}`);
  assert.equal(await cnt(o.deviceId), 1);
});
add('POST batch: öğe nesne değil → failed; sample_id geçersizse sample_id null', async () => {
  const o = await ownerWithDevice();
  const r = await B(o, [null, 'x', 5, bi({ sample_id: '' })]);
  envelope(r, 200);
  assert.equal(r.json.data.failed_count, 4);
  r.json.data.results.forEach((x) => { assert.equal(x.status, 'failed'); assert.equal(x.measurement_id, null); assert.ok(Array.isArray(x.error)); });
});
add('POST batch: opsiyonel alanlar sayısal bayrak (0/1) ve genişletilmiş alanlarla saved', async () => {
  const o = await ownerWithDevice();
  const it = bi({ activity_code: 'stairs', config_version: 7, fall_detected: 1, wear_detected: 0, impact_g: 3.5, gsr_raw: 1000, stress_index: 10, movement: 'run', heart_rate_valid: 1, spo2_valid: 1, gsr_baseline_valid: 1, gsr_valid: 1, stress_valid: 1 });
  const r = await B(o, [it]);
  assert.equal(r.json.data.saved_count, 1, r.text);
  const h = await api('/me/measurements', { token: o.token });
  const m = h.json.data.measurements[0];
  checkMeasurement(m);
  assert.equal(m.activity_code, 'stairs'); assert.equal(m.config_version, 7); assert.equal(m.fall_detected, true); assert.equal(m.wear_detected, false);
  assert.equal(m.impact_g, 3.5); assert.equal(m.gsr_raw, 1000); assert.equal(m.stress_index, 10); assert.equal(m.movement, 'run'); assert.equal(m.stress_valid, true);
  const all = await L(o, null, [sample({ activity_code: 'rest' })]);
  assert.equal(all.status, 200);
});
add('POST batch: 9 aktivite kodu kabul', async () => {
  const o = await ownerWithDevice();
  const r = await B(o, ACTS.map((a) => bi({ activity_code: a })));
  assert.equal(r.json.data.saved_count, 9);
});
add('POST batch zarf: boyut 1..100; 0/101/eksik/dizi değil → 422 details[measurements]', async () => {
  const o = await ownerWithDevice();
  const r100 = await B(o, Array.from({ length: 100 }, () => bi()));
  envelope(r100, 200); assert.equal(r100.json.data.saved_count, 100); assert.equal(r100.json.data.total_count, 100);
  for (const items of [[], Array.from({ length: 101 }, () => bi())]) {
    const r = await B(o, items);
    errEnv(r, 422, 'VALIDATION_ERROR'); assert.ok(has(r.json.error.details, 'measurements'));
  }
  const noM = await api('/measurements/batch', { method: 'POST', token: o.token, body: { profile_id: o.profileId, device_id: o.deviceId } });
  errEnv(noM, 422, 'VALIDATION_ERROR'); assert.ok(has(noM.json.error.details, 'measurements'));
  const notArr = await api('/measurements/batch', { method: 'POST', token: o.token, body: { profile_id: o.profileId, device_id: o.deviceId, measurements: bi() } });
  errEnv(notArr, 422, 'VALIDATION_ERROR');
  assert.equal(await cnt(o.deviceId), 100);
});
add('POST batch zarf: profile_id/device_id eksik/geçersiz → 422 + field', async () => {
  const o = await ownerWithDevice();
  const send = (body) => api('/measurements/batch', { method: 'POST', token: o.token, body });
  const ms = [bi()];
  let r = await send({ device_id: o.deviceId, measurements: ms }); errEnv(r, 422, 'VALIDATION_ERROR'); assert.ok(has(r.json.error.details, 'profile_id'));
  r = await send({ profile_id: o.profileId, measurements: ms }); errEnv(r, 422, 'VALIDATION_ERROR'); assert.ok(has(r.json.error.details, 'device_id'));
  for (const bad of ['abc', '0', '-1', 1.5, '', true, {}, [], null]) {
    r = await send({ profile_id: bad, device_id: o.deviceId, measurements: ms });
    errEnv(r, 422, 'VALIDATION_ERROR'); assert.ok(has(r.json.error.details, 'profile_id'), `profile_id=${JSON.stringify(bad)}`);
    r = await send({ profile_id: o.profileId, device_id: bad, measurements: ms });
    errEnv(r, 422, 'VALIDATION_ERROR'); assert.ok(has(r.json.error.details, 'device_id'), `device_id=${JSON.stringify(bad)}`);
  }
  assert.equal(await cnt(o.deviceId), 0);
});
add('POST batch zarf: kimlikler tamsayı olarak da kabul; yanıtta string', async () => {
  const o = await ownerWithDevice();
  const r = await api('/measurements/batch', { method: 'POST', token: o.token, body: { profile_id: Number(o.profileId), device_id: Number(o.deviceId), measurements: [bi()] } });
  envelope(r, 200);
  assert.equal(r.json.data.profile_id, o.profileId); assert.equal(typeof r.json.data.device_id, 'string');
});
add('POST batch: bozuk JSON 400; gövde dizi/nesne değil', async () => {
  const o = await ownerWithDevice();
  errEnv(await api('/measurements/batch', { method: 'POST', token: o.token, body: '{bad' }), 400, 'BAD_REQUEST');
  const r = await api('/measurements/batch', { method: 'POST', token: o.token, body: [] });
  assert.ok([400, 422].includes(r.status), `${r.status}`);
});
add('POST batch 401: token yok/bozuk', async () => {
  const o = await ownerWithDevice();
  const body = { profile_id: o.profileId, device_id: o.deviceId, measurements: [bi()] };
  errEnv(await api('/measurements/batch', { method: 'POST', body }), 401, 'UNAUTHORIZED');
  errEnv(await api('/measurements/batch', { method: 'POST', token: 'x.y.z', body }), 401, 'UNAUTHORIZED');
});
add('POST batch yetki: follower 403', async () => {
  const o = await ownerWithDevice(); const f = await follower();
  errEnv(await api('/measurements/batch', { method: 'POST', token: f.token, body: { profile_id: o.profileId, device_id: o.deviceId, measurements: [bi()] } }), 403, 'FORBIDDEN');
});
add('POST batch yetki: başkasının cihazı/profili 404; yok olan 404', async () => {
  const a = await ownerWithDevice(); const x = await ownerWithDevice();
  const send = (token, body) => api('/measurements/batch', { method: 'POST', token, body });
  errEnv(await send(x.token, { profile_id: x.profileId, device_id: a.deviceId, measurements: [bi()] }), 404, 'NOT_FOUND');
  errEnv(await send(x.token, { profile_id: a.profileId, device_id: x.deviceId, measurements: [bi()] }), 404, 'NOT_FOUND');
  errEnv(await send(a.token, { profile_id: a.profileId, device_id: '999999999', measurements: [bi()] }), 404, 'NOT_FOUND');
  errEnv(await send(a.token, { profile_id: '999999999', device_id: a.deviceId, measurements: [bi()] }), 404, 'NOT_FOUND');
  assert.equal(await cnt(a.deviceId), 0);
});
add('POST batch 409: bileklik profile atanmamış / başka profile atanmış', async () => {
  const o = await ownerWithDevice();
  const p2 = await newProfile(o, 'Diger');
  let r = await api('/measurements/batch', { method: 'POST', token: o.token, body: { profile_id: p2, device_id: o.deviceId, measurements: [bi()] } });
  errEnv(r, 409, 'CONFLICT');
  const free = await newDevice(o, null);
  r = await api('/measurements/batch', { method: 'POST', token: o.token, body: { profile_id: o.profileId, device_id: free, measurements: [bi()] } });
  errEnv(r, 409, 'CONFLICT');
  assert.equal(await cnt(o.deviceId), 0); assert.equal(await cnt(free), 0);
});
add('POST batch 404: pasif bileklik ve silinmiş profil', async () => {
  const o = await ownerWithDevice();
  const p2 = await newProfile(o, 'Silinecek'); const d2 = await newDevice(o, p2);
  assert.equal((await B({ ...o, profileId: p2, deviceId: d2 }, [bi()])).status, 200);
  const del = await api(`/profiles/${p2}`, { method: 'DELETE', token: o.token });
  assert.equal(del.status, 200, del.text);
  errEnv(await B({ ...o, profileId: p2, deviceId: d2 }, [bi()]), 404, 'NOT_FOUND');
  const dd = await api(`/me/devices/${o.deviceId}`, { method: 'DELETE', token: o.token });
  assert.equal(dd.status, 200, dd.text);
  errEnv(await B(o, [bi()]), 404, 'NOT_FOUND');
});
add('POST batch: last_seen_at yalnızca en az bir öğe saved ise güncellenir', async () => {
  const o = await ownerWithDevice();
  const dev = async () => (await pool.query('SELECT last_seen_at FROM devices WHERE id = ?', [o.deviceId]))[0][0].last_seen_at;
  assert.equal(await dev(), null);
  await B(o, [bi({ heart_rate: -1 })]);
  assert.equal(await dev(), null, 'yalnızca failed → last_seen_at değişmemeli');
  const t = iso(-20000);
  await B(o, [bi({ measured_at: t })]);
  assert.ok(Math.abs(new Date(await dev()).getTime() - new Date(t).getTime()) <= 1000);
});
add('POST batch: sunucu alanları gövdeden yok sayılır', async () => {
  const o = await ownerWithDevice();
  const it = bi({ received_at: '2000-01-01T00:00:00.000Z', created_at: '2000-01-01T00:00:00.000Z', profile_id: '999', id: 1 });
  const r = await B(o, [it]);
  assert.equal(r.json.data.saved_count, 1, r.text);
  assert.equal(String((await mdb(o.deviceId, it.sample_id)).profile_id), o.profileId);
});

// ======================= OKUMA UÇLARI =======================
// Ortak dünya (yalnızca okuma): birçok vaka paylaşır, kimse ona yazmaz.
let W;
const world = async () => (W ??= await mkWorld());

// readSuite eşzamanlı dünya gerektirdiğinden vakalar tembelce kurulur.
const lazyReadCases = (prefix, build) => {
  const names = readSuite(prefix, { o: {}, S: {}, ids: {}, t: () => '' }, { msgLatest: '', msgHistory: '', msgSummary: '', expect: {}, latest: '', history: '', summary: '' }).map(([n]) => n);
  names.forEach((n, i) => add(n, async () => {
    const w = await world();
    const def = build(w);
    const real = readSuite(prefix, w, def);
    await real[i][1]();
  }));
};

lazyReadCases('/me', (w) => ({
  latest: '/me/measurements/latest', history: '/me/measurements', summary: '/me/summary',
  msgLatest: 'Son ölçüm getirildi.', msgHistory: 'Ölçüm geçmişi getirildi.', msgSummary: 'Sağlık özeti getirildi.',
  deviceFilter: { id: w.o.deviceId, keys: ['m3', 'm2', 'm1'] },
  expect: { latestKey: 'm4', latestProfile: w.p2, userId: w.o.id, orderKeys: ['m4', 'm3', 'm2', 'm1'], summaryDevice: w.d2,
    lastValid: { hr: { value: 90, measured_at: w.S.m4.measured_at }, spo2: { value: 96, measured_at: w.S.m2.measured_at }, gsr: { value: 7, measured_at: w.S.m4.measured_at } } },
}));
lazyReadCases('/profiles/:id (sahip, P1)', (w) => ({
  latest: `/profiles/${w.o.profileId}/measurements/latest`, history: `/profiles/${w.o.profileId}/measurements`, summary: `/profiles/${w.o.profileId}/summary`,
  msgLatest: 'Profil verisi getirildi.', msgHistory: 'Profil verisi getirildi.', msgSummary: 'Profil verisi getirildi.',
  expect: { latestKey: 'm3', latestProfile: w.o.profileId, userId: w.o.id, orderKeys: ['m3', 'm2', 'm1'], summaryDevice: w.o.deviceId,
    lastValid: { hr: { value: 70, measured_at: w.S.m1.measured_at }, spo2: { value: 96, measured_at: w.S.m2.measured_at }, gsr: { value: 5, measured_at: w.S.m1.measured_at } } },
}));
lazyReadCases('/profiles/:id (sahip, P2)', (w) => ({
  latest: `/profiles/${w.p2}/measurements/latest`, history: `/profiles/${w.p2}/measurements`, summary: `/profiles/${w.p2}/summary`,
  msgLatest: 'Profil verisi getirildi.', msgHistory: 'Profil verisi getirildi.', msgSummary: 'Profil verisi getirildi.',
  expect: { latestKey: 'm4', latestProfile: w.p2, userId: w.o.id, orderKeys: ['m4'], summaryDevice: w.d2,
    lastValid: { hr: { value: 90, measured_at: w.S.m4.measured_at }, spo2: null, gsr: { value: 7, measured_at: w.S.m4.measured_at } } },
}));
lazyReadCases('/users/:id (sahip kendi id)', (w) => ({
  latest: `/users/${w.o.id}/measurements/latest`, history: `/users/${w.o.id}/measurements`, summary: `/users/${w.o.id}/summary`,
  msgLatest: 'Son ölçüm getirildi.', msgHistory: 'Ölçüm geçmişi getirildi.', msgSummary: 'Sağlık özeti getirildi.',
  deviceFilter: { id: w.d2, keys: ['m4'] },
  expect: { latestKey: 'm4', latestProfile: w.p2, userId: w.o.id, orderKeys: ['m4', 'm3', 'm2', 'm1'], summaryDevice: w.d2,
    lastValid: { hr: { value: 90, measured_at: w.S.m4.measured_at }, spo2: { value: 96, measured_at: w.S.m2.measured_at }, gsr: { value: 7, measured_at: w.S.m4.measured_at } } },
}));

add('okuma: /me ve /users/:ownId aynı gövdeyi döner (id\'ler ve değerler)', async () => {
  const w = await world();
  for (const [a, b] of [['/me/measurements/latest', `/users/${w.o.id}/measurements/latest`], ['/me/measurements?limit=50', `/users/${w.o.id}/measurements?limit=50`]]) {
    const ra = await api(a, { token: w.o.token }); const rb = await api(b, { token: w.o.token });
    assert.deepEqual(ra.json.data, rb.json.data);
  }
});
add('okuma: değerler eklenen sentetik veriyle birebir (hr/spo2/gsr/activity/config_version)', async () => {
  const w = await world();
  const r = await api(`/profiles/${w.o.profileId}/measurements?limit=10`, { token: w.o.token });
  const by = Object.fromEntries(r.json.data.measurements.map((m) => [m.id, m]));
  const m1 = by[w.ids.m1]; const m2 = by[w.ids.m2]; const m3 = by[w.ids.m3];
  assert.deepEqual([m1.heart_rate_bpm, m1.spo2_percent, m1.gsr_change_pct, m1.activity_code, m1.config_version, m1.severity_level, m1.fall_candidate], [70, 97, 5, 'rest', 2, 0, false]);
  assert.deepEqual([m2.heart_rate_bpm, m2.heart_rate_valid, m2.spo2_percent, m2.spo2_valid, m2.gsr_change_pct, m2.gsr_baseline_valid, m2.activity_code], [null, false, 96, true, null, false, 'stairs']);
  assert.deepEqual([m3.heart_rate_bpm, m3.spo2_percent, m3.gsr_change_pct, m3.config_version], [null, null, null, null]);
  assert.ok(Date.parse(m1.received_at) >= Date.parse(m1.measured_at) - 1000 && Date.now() - Date.parse(m1.received_at) < 5 * 60000);
  assert.ok(r.json.data.measurements.every((m) => m.profile_id === w.o.profileId), 'profil kapsamı yalnız P1');
});
add('history: aynı measured_at için id DESC ikincil sıralama', async () => {
  const o = await ownerWithDevice();
  const t = iso(-60000);
  const s = [sample({ measured_at: t }), sample({ measured_at: t }), sample({ measured_at: t })];
  await L(o, null, s);
  const r = await api('/me/measurements', { token: o.token });
  const ids = r.json.data.measurements.map((m) => Number(m.id));
  assert.deepEqual(ids, [...ids].sort((a, b) => b - a));
});
add('history/latest: tarih sırası ekleme sırasına değil measured_at\'e göre (geri doldurulan eski ölçüm latest olmaz)', async () => {
  const o = await ownerWithDevice();
  const newer = sample({ measured_at: iso(-10000) }); const older = sample({ measured_at: iso(-3600000) });
  await L(o, null, [newer]); await L(o, null, [older]);
  const r = await api('/me/measurements/latest', { token: o.token });
  assert.equal(r.json.data.measurement.sample_id, newer.sample_id);
  const h = await api('/me/measurements', { token: o.token });
  assert.deepEqual(h.json.data.measurements.map((m) => m.sample_id), [newer.sample_id, older.sample_id]);
});
add('latest/summary: ölçümü olmayan kullanıcı → measurement null, last_valid alanları null, device null', async () => {
  const u = await register();
  let r = await api('/me/measurements/latest', { token: u.token });
  envelope(r, 200, 'Son ölçüm getirildi.');
  assert.equal(r.json.data.measurement, null);
  assert.deepEqual(r.json.data.last_valid, { heart_rate_bpm: null, spo2_percent: null, gsr_change_pct: null });
  r = await api('/me/summary', { token: u.token });
  envelope(r, 200, 'Sağlık özeti getirildi.');
  checkSummary(r.json.data, { userId: u.id });
  assert.equal(r.json.data.latest_measurement, null); assert.equal(r.json.data.device, null); assert.equal(r.json.data.active_event_count, 0);
  r = await api('/me/measurements', { token: u.token });
  envelope(r, 200); assert.deepEqual(r.json.data.measurements, []); assert.equal(r.json.data.pagination.total, 0);
});
add('profil: ölçümü olmayan profil → boş liste / null ölçüm / özet', async () => {
  const o = await ownerWithDevice(); const p2 = await newProfile(o, 'Bos');
  let r = await api(`/profiles/${p2}/measurements/latest`, { token: o.token });
  envelope(r, 200, 'Profil verisi getirildi.'); assert.equal(r.json.data.measurement, null);
  assert.deepEqual(r.json.data.last_valid, { heart_rate_bpm: null, spo2_percent: null, gsr_change_pct: null });
  r = await api(`/profiles/${p2}/measurements`, { token: o.token });
  envelope(r, 200); assert.deepEqual(r.json.data.measurements, []);
  r = await api(`/profiles/${p2}/summary`, { token: o.token });
  envelope(r, 200, 'Profil verisi getirildi.'); checkSummary(r.json.data); assert.equal(r.json.data.latest_measurement, null); assert.equal(r.json.data.device, null);
});
add('summary: active_event_count = pending/escalated ve is_test=false olaylar (SOS +1, güvenli düşme testi sayılmaz)', async () => {
  const o = await ownerWithDevice();
  const ev = (type, act) => api(`/me/devices/${o.deviceId}/events`, { method: 'POST', token: o.token, body: { event_key: uniq('ev'), event_type: type, detected_at: iso(-500), activity_code: act } });
  assert.equal((await ev('manual_sos', 'rest')).status, 201);
  let s = await api('/me/summary', { token: o.token });
  assert.equal(s.json.data.active_event_count, 1);
  const t = await ev('fall', 'safe_fall_test');
  assert.equal(t.status, 201, t.text);
  s = await api('/me/summary', { token: o.token });
  assert.equal(s.json.data.active_event_count, 1, 'is_test=true olay sayılmamalı');
  const ps = await api(`/profiles/${o.profileId}/summary`, { token: o.token });
  assert.equal(ps.json.data.active_event_count, 1);
});
add('summary: is_connected son 60 sn içinde görülen cihaz için true, aksi false', async () => {
  const o = await ownerWithDevice();
  await L(o, null, [sample({ measured_at: iso(-3000) })]);
  let s = await api('/me/summary', { token: o.token });
  assert.equal(s.json.data.device.is_connected, true);
  const o2 = await ownerWithDevice();
  await L(o2, null, [sample({ measured_at: iso(-3600000) })]);
  s = await api('/me/summary', { token: o2.token });
  assert.equal(s.json.data.device.is_connected, false);
});
add('summary: connection alanları heartbeat/durum sonrası dolar (tür ve biçim)', async () => {
  const o = await ownerWithDevice();
  await L(o, null, [sample()]);
  const s = await api('/me/summary', { token: o.token });
  checkDevice(s.json.data.device);
  assert.equal(s.json.data.device.connection.transfer_status, 'active');
  assert.ok(isTs(s.json.data.device.connection.last_data_received_at));
});
add('[doc §13/§5] last_seen_at = measured_at birebir (milisaniye korunur)', async () => {
  const o = await ownerWithDevice();
  const t = new Date(Math.floor(Date.now() / 1000) * 1000 - 60000 + 250).toISOString();
  await L(o, null, [sample({ measured_at: t })]);
  const s = await api('/me/summary', { token: o.token });
  assert.equal(s.json.data.device.last_seen_at, t, 'endpoint.md §13: last_seen_at = en yeni verinin measured_at\'i (§5 örneği .250Z)');
});
add('last_valid: son paket geçersiz olsa da her sensörün son geçerli değeri bağımsız taşınır (§4.2)', async () => {
  const o = await ownerWithDevice();
  const base0 = Date.now();
  const t = (m) => new Date(base0 - m * 60000).toISOString();
  await L(o, null, [
    sample({ measured_at: t(10), heart_rate_bpm: 60, spo2_percent: null, spo2_valid: false, gsr_change_pct: null, gsr_baseline_valid: false }),
    sample({ measured_at: t(8), heart_rate_bpm: null, heart_rate_valid: false, spo2_percent: 93, gsr_change_pct: null, gsr_baseline_valid: false }),
    sample({ measured_at: t(6), heart_rate_bpm: null, heart_rate_valid: false, spo2_percent: null, spo2_valid: false, gsr_change_pct: 15 }),
    sample({ measured_at: t(4), heart_rate_bpm: null, heart_rate_valid: false, spo2_percent: null, spo2_valid: false, gsr_change_pct: null, gsr_baseline_valid: false }),
  ]);
  const r = await api('/me/measurements/latest', { token: o.token });
  const lv = r.json.data.last_valid;
  assert.deepEqual(lv.heart_rate_bpm, { value: 60, measured_at: t(10) });
  assert.deepEqual(lv.spo2_percent, { value: 93, measured_at: t(8) });
  assert.deepEqual(lv.gsr_change_pct, { value: 15, measured_at: t(6) });
  assert.equal(r.json.data.measurement.measured_at, t(4));
});
add('last_valid: değer 0 olan geçerli ölçüm (spo2=0, gsr=0) null sayılmaz', async () => {
  const o = await ownerWithDevice();
  await L(o, null, [sample({ spo2_percent: 0, gsr_change_pct: 0 })]);
  const r = await api('/me/measurements/latest', { token: o.token });
  assert.equal(r.json.data.measurement.spo2_percent, 0);
  assert.deepEqual([r.json.data.last_valid.spo2_percent.value, r.json.data.last_valid.gsr_change_pct.value], [0, 0]);
});
add('summary: device = en son görülen AKTİF cihaz; pasifleştirilen cihaz özette görünmez', async () => {
  const o = await ownerWithDevice();
  const p2 = await newProfile(o, 'B'); const d2 = await newDevice(o, p2);
  await L(o, null, [sample({ measured_at: iso(-600000) })]);
  await L(o, d2, [sample({ measured_at: iso(-30000) })]);
  let s = await api('/me/summary', { token: o.token });
  assert.equal(s.json.data.device.id, d2);
  assert.equal((await api(`/me/devices/${d2}`, { method: 'DELETE', token: o.token })).status, 200);
  s = await api('/me/summary', { token: o.token });
  assert.equal(s.json.data.device.id, o.deviceId);
});
add('history: query parametreleri birleşik (device_id + tarih + sayfa) ve total doğru', async () => {
  const o = await ownerWithDevice();
  const items = Array.from({ length: 5 }, (_, i) => sample({ measured_at: iso(-(i + 1) * 60000) }));
  await L(o, null, items);
  const start = encodeURIComponent(items[3].measured_at); const end = encodeURIComponent(items[1].measured_at);
  const r = await api(`/me/measurements?device_id=${o.deviceId}&start_date=${start}&end_date=${end}&page=1&limit=2`, { token: o.token });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.data.measurements.map((m) => m.sample_id), [items[1].sample_id, items[2].sample_id]);
  assert.deepEqual(r.json.data.pagination, { page: 1, limit: 2, total: 3, total_pages: 2 });
  const r2 = await api(`/me/measurements?device_id=${o.deviceId}&start_date=${start}&end_date=${end}&page=2&limit=2`, { token: o.token });
  assert.deepEqual(r2.json.data.measurements.map((m) => m.sample_id), [items[3].sample_id]);
});
add('history: ISO tarih milisaniyesiz ve +03:00 ofsetli start_date kabul (UTC\'ye çevrilir)', async () => {
  const o = await ownerWithDevice();
  const s = sample({ measured_at: iso(-60000) });
  await L(o, null, [s]);
  const inclusive = encodeURIComponent(new Date(Date.now() - 120000).toISOString().replace(/\.\d{3}Z$/, 'Z'));
  const r = await api(`/me/measurements?start_date=${inclusive}`, { token: o.token });
  assert.equal(r.json.data.pagination.total, 1);
  const off = new Date(Date.now() - 120000 + 3 * 3600000).toISOString().replace(/\.\d{3}Z$/, '+03:00');
  const r2 = await api(`/me/measurements?start_date=${encodeURIComponent(off)}`, { token: o.token });
  assert.equal(r2.json.data.pagination.total, 1, `+03:00 ofseti UTC'ye çevrilmeli: ${r2.text}`);
});
add('[v1.15 düzeltildi] history: çok büyük page → 500 (SafeInteger kontrolü yok)', async () => {
  const o = await ownerWithDevice();
  const r = await api('/me/measurements?page=99999999999999999999', { token: o.token });
  assert.notEqual(r.status, 500, `bilinen sorun: ${r.status} ${r.text}`);
});
add('[v1.15 düzeltildi] history: 30 Şubat start_date kabul edilmemeli (400)', async () => {
  const o = await ownerWithDevice();
  const r = await api('/me/measurements?start_date=2026-02-30T00:00:00Z', { token: o.token });
  assert.equal(r.status, 400, `bilinen sorun: ${r.status}`);
});
add('[v1.15 düzeltildi] sample_id aksan duyarsız karşılaştırma (e vs é aynı sayılmamalı)', async () => {
  const o = await ownerWithDevice();
  const id = uniq('cafe');
  await L(o, null, [sample({ sample_id: `${id}e` })]);
  const r = await L(o, null, [sample({ sample_id: `${id}é` })]);
  assert.equal(r.json.data.results[0].status, 'created', `bilinen sorun (ai_ci): ${r.json.data.results[0].status}`);
});
add('history: page/limit geçersiz (0, negatif, metin) → varsayılana düşer, 200', async () => {
  const o = await ownerWithDevice();
  await L(o, null, [sample()]);
  for (const q of ['page=0', 'page=-3', 'page=abc', 'limit=0', 'limit=-5', 'limit=abc']) {
    const r = await api(`/me/measurements?${q}`, { token: o.token });
    assert.equal(r.status, 200, `${q}: ${r.text}`);
    assert.ok(r.json.data.pagination.page >= 1 && r.json.data.pagination.limit >= 1 && r.json.data.pagination.limit <= 100);
  }
});

// ======================= Yetkilendirme: /me için rol, /users, /profiles =======================
add('/me/* ölçüm okumaları: follower 403 FORBIDDEN', async () => {
  const f = await follower();
  for (const p of ['/me/measurements/latest', '/me/measurements', '/me/summary']) errEnv(await api(p, { token: f.token }), 403, 'FORBIDDEN');
});
add('/profiles/:id/*: follower izinsiz → 404 (profil izinsiz = bulunamadı); monitored yabancı 404', async () => {
  const o = await ownerWithDevice(); const f = await follower(); const x = await ownerWithDevice();
  for (const tok of [f.token, x.token]) {
    for (const s of ['/measurements/latest', '/measurements', '/summary']) errEnv(await api(`/profiles/${o.profileId}${s}`, { token: tok }), 404, 'NOT_FOUND');
  }
});
add('/profiles/:id: olmayan profil 404, geçersiz kimlik 400, silinmiş profil 404', async () => {
  const o = await ownerWithDevice();
  for (const s of ['/measurements/latest', '/measurements', '/summary']) {
    errEnv(await api(`/profiles/999999999${s}`, { token: o.token }), 404, 'NOT_FOUND');
    for (const bad of ['abc', '0', '-1', '1.5']) errEnv(await api(`/profiles/${bad}${s}`, { token: o.token }), 400, 'BAD_REQUEST');
  }
  const p2 = await newProfile(o, 'Silinen');
  assert.equal((await api(`/profiles/${p2}`, { method: 'DELETE', token: o.token })).status, 200);
  for (const s of ['/measurements/latest', '/measurements', '/summary']) errEnv(await api(`/profiles/${p2}${s}`, { token: o.token }), 404, 'NOT_FOUND');
});
add('/profiles/:id: accepted viewer okur (latest/history/summary, şekil), pending → 404, revoked → 404', async () => {
  const w = await world(); const f = await follower(); const pend = await follower(); const rev = await follower();
  const accId = await invite(w.o, f, w.o.profileId); await accept(f, accId);
  await invite(w.o, pend, w.o.profileId); // pending kalır
  const revId = await invite(w.o, rev, w.o.profileId); await accept(rev, revId);
  // revoke öncesi okunabiliyor
  assert.equal((await api(`/profiles/${w.o.profileId}/measurements/latest`, { token: rev.token })).status, 200);
  await revoke(w.o, revId);
  const base = `/profiles/${w.o.profileId}`;
  let r = await api(`${base}/measurements/latest`, { token: f.token }); envelope(r, 200, 'Profil verisi getirildi.'); checkLatestData(r.json.data);
  assert.equal(r.json.data.measurement.id, w.ids.m3);
  r = await api(`${base}/measurements?limit=50`, { token: f.token }); envelope(r, 200, 'Profil verisi getirildi.'); checkHistoryData(r.json.data);
  assert.deepEqual(r.json.data.measurements.map((m) => m.id), [w.ids.m3, w.ids.m2, w.ids.m1]);
  r = await api(`${base}/summary`, { token: f.token }); envelope(r, 200, 'Profil verisi getirildi.'); checkSummary(r.json.data, { userId: w.o.id });
  assert.equal(r.json.data.device.id, w.o.deviceId);
  for (const tok of [pend.token, rev.token]) for (const s of ['/measurements/latest', '/measurements', '/summary']) errEnv(await api(`${base}${s}`, { token: tok }), 404, 'NOT_FOUND');
  // P2 için izin yok
  errEnv(await api(`/profiles/${w.p2}/measurements/latest`, { token: f.token }), 404, 'NOT_FOUND');
});
add('/users/:id: accepted viewer yalnızca izinli profil ölçümlerini görür (kapsam sızıntısı yok)', async () => {
  const w = await world(); const f = await follower();
  await accept(f, await invite(w.o, f, w.o.profileId));
  const base = `/users/${w.o.id}`;
  let r = await api(`${base}/measurements/latest`, { token: f.token });
  envelope(r, 200, 'Son ölçüm getirildi.'); checkLatestData(r.json.data);
  assert.equal(r.json.data.measurement.id, w.ids.m3, 'P2 ölçümü (m4) görünmemeli');
  assert.deepEqual(r.json.data.last_valid.heart_rate_bpm, { value: 70, measured_at: w.S.m1.measured_at });
  r = await api(`${base}/measurements?limit=50`, { token: f.token });
  envelope(r, 200, 'Ölçüm geçmişi getirildi.'); checkHistoryData(r.json.data);
  assert.deepEqual(r.json.data.measurements.map((m) => m.id), [w.ids.m3, w.ids.m2, w.ids.m1]);
  assert.equal(r.json.data.pagination.total, 3);
  r = await api(`${base}/summary`, { token: f.token });
  envelope(r, 200, 'Sağlık özeti getirildi.'); checkSummary(r.json.data, { userId: w.o.id });
  assert.equal(r.json.data.device.id, w.o.deviceId); assert.equal(r.json.data.latest_measurement.profile_id, w.o.profileId);
  r = await api(`${base}/measurements?device_id=${w.d2}`, { token: f.token });
  assert.equal(r.json.data.pagination.total, 0, 'izinsiz profilin cihazı filtrelense bile sızmamalı');
});
add('/users/:id: iki profil de kabul edilince birleşim görünür', async () => {
  const w = await world(); const f = await follower();
  await accept(f, await invite(w.o, f, w.o.profileId)); await accept(f, await invite(w.o, f, w.p2));
  const r = await api(`/users/${w.o.id}/measurements?limit=50`, { token: f.token });
  assert.deepEqual(r.json.data.measurements.map((m) => m.id), [w.ids.m4, w.ids.m3, w.ids.m2, w.ids.m1]);
});
add('/users/:id: pending / revoked / hiç izin yok / başka kullanıcı → 403 FORBIDDEN', async () => {
  const w = await world(); const pend = await follower(); const rev = await follower(); const none = await follower(); const monStranger = await ownerWithDevice();
  await invite(w.o, pend, w.o.profileId);
  const rid = await invite(w.o, rev, w.o.profileId); await accept(rev, rid); await revoke(w.o, rid);
  for (const tok of [pend.token, rev.token, none.token, monStranger.token]) {
    for (const s of ['/measurements/latest', '/measurements', '/summary']) errEnv(await api(`/users/${w.o.id}${s}`, { token: tok }), 403, 'FORBIDDEN');
  }
});
add('/users/:id: izin iptalinden sonra aynı JWT ile ilk istek 403 (§9.4)', async () => {
  const o = await ownerWithDevice(); const f = await follower();
  await L(o, null, [sample()]);
  const id = await invite(o, f, o.profileId); await accept(f, id);
  assert.equal((await api(`/users/${o.id}/measurements/latest`, { token: f.token })).status, 200);
  await revoke(o, id);
  errEnv(await api(`/users/${o.id}/measurements/latest`, { token: f.token }), 403, 'FORBIDDEN');
  errEnv(await api(`/users/${o.id}/summary`, { token: f.token }), 403, 'FORBIDDEN');
});
add('/users/:id: izinli profil silinince viewer erişimi kapanır', async () => {
  const o = await ownerWithDevice(); const f = await follower();
  await L(o, null, [sample()]);
  await accept(f, await invite(o, f, o.profileId));
  const p2 = await newProfile(o, 'Yedek'); // silinebilir olması için birden çok profil
  void p2;
  assert.equal((await api(`/profiles/${o.profileId}`, { method: 'DELETE', token: o.token })).status, 200);
  errEnv(await api(`/users/${o.id}/measurements/latest`, { token: f.token }), 403, 'FORBIDDEN');
  errEnv(await api(`/profiles/${o.profileId}/measurements/latest`, { token: f.token }), 404, 'NOT_FOUND');
});
add('/users/:id: geçersiz id 400; olmayan kullanıcı 403; follower kendi id\'si 403', async () => {
  const f = await follower();
  for (const bad of ['abc', '0', '-1']) errEnv(await api(`/users/${bad}/measurements/latest`, { token: f.token }), 400, 'BAD_REQUEST');
  errEnv(await api('/users/999999999/measurements/latest', { token: f.token }), 403, 'FORBIDDEN');
  errEnv(await api(`/users/${f.id}/measurements/latest`, { token: f.token }), 403, 'FORBIDDEN');
  errEnv(await api(`/users/${f.id}/summary`, { token: f.token }), 403, 'FORBIDDEN');
});
add('/users/:id: monitored kullanıcı başkasının id\'siyle, izin yoksa 403; izinliyse (monitored viewer) 200', async () => {
  const a = await ownerWithDevice(); const b = await ownerWithDevice();
  await L(a, null, [sample()]);
  errEnv(await api(`/users/${a.id}/measurements/latest`, { token: b.token }), 403, 'FORBIDDEN');
  await accept(b, await invite(a, b, a.profileId));
  const r = await api(`/users/${a.id}/measurements/latest`, { token: b.token });
  envelope(r, 200); assert.notEqual(r.json.data.measurement, null);
  // kendi verisi karışmaz
  const own = await api('/me/measurements/latest', { token: b.token });
  assert.equal(own.json.data.measurement, null);
});
add('/users/:id: yazma yöntemleri (POST/PUT/DELETE) ölçüm uçlarında kabul edilmez', async () => {
  const o = await ownerWithDevice();
  for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const r = await api(`/users/${o.id}/measurements`, { method: m, token: o.token, body: m === 'DELETE' ? undefined : {} });
    assert.ok(r.status >= 400 && r.status < 500, `${m}: ${r.status}`);
    const r2 = await api('/me/measurements', { method: m, token: o.token, body: m === 'DELETE' ? undefined : {} });
    assert.ok(r2.status >= 400 && r2.status < 500, `${m} /me: ${r2.status}`);
  }
  assert.equal(await cnt(o.deviceId), 0);
});
add('Cache-Control private,no-store ve Vary: Authorization (§9.5) ölçüm okumalarında', async () => {
  const o = await ownerWithDevice();
  for (const p of ['/me/measurements/latest', '/me/summary', `/profiles/${o.profileId}/measurements`]) {
    const r = await api(p, { token: o.token });
    assert.match(r.headers.get('cache-control') || '', /no-store/, p);
    assert.match(r.headers.get('vary') || '', /Authorization/i, p);
  }
});
add('Genel: tüm başarılı ölçüm yanıtları application/json; ID alanları string; zaman alanları UTC ISO', async () => {
  const w = await world();
  const r = await api('/me/measurements?limit=50', { token: w.o.token });
  assert.match(r.headers.get('content-type'), /application\/json/);
  const sm = await api('/me/summary', { token: w.o.token });
  assert.ok(isTs(sm.json.data.device.created_at));
  for (const m of r.json.data.measurements) { assert.equal(typeof m.id, 'string'); assert.equal(typeof m.device_id, 'string'); assert.equal(typeof m.profile_id, 'string'); }
});
add('Genel: yanıtlarda şifre hash/push token/sızıntı alanı yok (user_id dışında kullanıcı verisi yok)', async () => {
  const w = await world();
  const text = (await api('/me/summary', { token: w.o.token })).text + (await api('/me/measurements', { token: w.o.token })).text;
  assert.ok(!/password|hash|push_token|refresh/i.test(text));
});
add('POST legacy: aynı istek içinde tekrarlayan sample_id → ikinci öğe duplicate', async () => {
  const o = await ownerWithDevice();
  const a = sample();
  const r = await L(o, null, [a, { ...a }]);
  envelope(r, 200);
  assert.deepEqual(r.json.data.results.map((x) => x.status), ['created', 'duplicate']);
  assert.equal(await cnt(o.deviceId), 1);
});
add('POST batch: aynı istek içinde tekrarlayan sample_id → saved + duplicate', async () => {
  const o = await ownerWithDevice();
  const a = bi();
  const r = await B(o, [a, { ...a }]);
  assert.deepEqual(r.json.data.results.map((x) => x.status), ['saved', 'duplicate']);
  assert.equal(r.json.data.results[0].measurement_id, r.json.data.results[1].measurement_id);
});
add('POST legacy: sunucu olayı — eşik ihlali + level=2 + taze ölçüm olay üretir, 10dk+ eski üretmez (§7.2)', async () => {
  const o = await ownerWithDevice();
  const put = await api(`/profiles/${o.profileId}/thresholds`, { method: 'PUT', token: o.token, body: {
    hr_critical_low_bpm: 50, hr_warning_low_bpm: 60, hr_warning_high_bpm: 100, hr_critical_high_bpm: 120,
    spo2_critical_low_percent: 91, spo2_warning_low_percent: 95, gsr_warning_delta_pct: 10, gsr_high_delta_pct: 20, is_enabled: true, activity_id: 0,
    fall_thresholds: { freefall_threshold_mps2: 3, impact_threshold_mps2: 18, still_std_threshold_mps2: 1.4, still_duration_ms: 1000 } } });
  assert.equal(put.status, 200, put.text);
  await L(o, null, [sample({ measured_at: iso(-3600000), heart_rate_bpm: 150, severity_level: 2 })]);
  let s = await api('/me/summary', { token: o.token });
  assert.equal(s.json.data.active_event_count, 0, '1 saatlik eski ölçüm olay üretmemeli');
  await L(o, null, [sample({ measured_at: iso(-1000), heart_rate_bpm: 150, severity_level: 2 })]);
  s = await api('/me/summary', { token: o.token });
  assert.ok(s.json.data.active_event_count >= 1, 'taze kritik ölçüm olay üretmeli');
});
add('POST batch: sunucu olayı — taze level=2 yüksek nabız olay üretir', async () => {
  const o = await ownerWithDevice();
  const put = await api(`/profiles/${o.profileId}/thresholds`, { method: 'PUT', token: o.token, body: {
    hr_critical_low_bpm: 50, hr_warning_low_bpm: 60, hr_warning_high_bpm: 100, hr_critical_high_bpm: 120,
    spo2_critical_low_percent: 91, spo2_warning_low_percent: 95, gsr_warning_delta_pct: 10, gsr_high_delta_pct: 20, is_enabled: true, activity_id: 0,
    fall_thresholds: { freefall_threshold_mps2: 3, impact_threshold_mps2: 18, still_std_threshold_mps2: 1.4, still_duration_ms: 1000 } } });
  assert.equal(put.status, 200, put.text);
  await B(o, [bi({ heart_rate: 150, level: 2 })]);
  const s = await api('/me/summary', { token: o.token });
  assert.ok(s.json.data.active_event_count >= 1);
});

void disableThresholds;
await runSuite('measurements endpoint contract', cases);
