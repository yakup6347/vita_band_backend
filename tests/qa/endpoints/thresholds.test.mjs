// Contract testleri: endpoint.md §1, §2.4, §6, §16 (thresholds alanı)
//   bash tests/qa/reset-db.sh qa_ep_thresh_test
//   QA_DB=qa_ep_thresh_test node tests/qa/endpoints/thresholds.test.mjs
import { runSuite } from '../harness.mjs';
import {
  assert, api, register, ownerWithDevice, pool, ACTS, ISO, IDS, THR_KEYS, FALL_KEYS, PROFILE_KEYS,
  DEFAULT_PHYS, DEFAULT_FALL, sameKeys, ok, err, fieldsOf, phys, profileBody, newProfile, newDevice, pair, viewerWith,
  getProfile, putProfile, devCfg, syncReq, ready, finish, q,
} from './thresholds.helpers.mjs';

// v1.16 (firmware v4): düşme yuvaları 10 kod (9 aktivite + 'general' = firmware 255), device-config ACT'siz 7 yuvalı F1/F2 paketi
const SYNC_KEYS = ['device_id', 'profile_id', 'sync_id', 'config_version', 'status', 'expires_at', 'confirmed_at', 'updated_at'];
const DEV_CFG_KEYS = ['config_version', 'ble_commands'];
const FALL_CODES = [...ACTS, 'general'];
const SLOTS = [[0, 'rest'], [1, 'slow_walk'], [2, 'fast_walk'], [3, 'sit_stand'], [4, 'carry_swing'], [5, 'stairs'], [255, 'general']];
const FW_IMPACT = { rest: 18, slow_walk: 20, fast_walk: 24, sit_stand: 20, carry_swing: 20, stairs: 24 };
const defFall = (code) => ({ freefall_threshold_mps2: 5.5, impact_threshold_mps2: FW_IMPACT[code] ?? 20, still_std_threshold_mps2: 1.4, still_duration_ms: 5000 });
const mps = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
// Beklenen BLE paketi: over = { kod: {alan: değer} } ile yuva değerleri ezilir
const pkt = (v, over = {}, o = {}) => {
  const f = (c) => ({ ...defFall(c), ...(over[c] || {}) });
  return [`BEGIN,${v}`, o.hr ?? 'HR,50,60,100,120', o.o2 ?? 'O2,91,95', o.gs ?? 'GS,10,20',
    ...SLOTS.map(([id, c]) => `F1,${id},${mps(f(c).freefall_threshold_mps2)},${mps(f(c).impact_threshold_mps2)}`),
    ...SLOTS.map(([id, c]) => `F2,${id},${mps(f(c).still_std_threshold_mps2)},${f(c).still_duration_ms}`),
    'COMMIT'];
};
const cases = [];
const T = (t, f) => cases.push([t, f]);
const BAD_TOKENS = [undefined, 'garbage', 'a.b.c', 'Bearer'];

const checkThr = (d, over = {}) => {
  sameKeys(d, THR_KEYS, 'eşik');
  assert.match(d.user_id, IDS);
  assert.match(d.created_at, ISO);
  assert.match(d.updated_at, ISO);
  assert.equal(typeof d.is_enabled, 'boolean');
  assert.equal(typeof d.config_version, 'number');
  for (const k of Object.keys(DEFAULT_PHYS)) assert.equal(typeof d[k], 'number', k);
  for (const [k, v] of Object.entries(over)) assert.equal(d[k], v, k);
};
const checkFall = (f, withVersion, over = {}) => {
  sameKeys(f, withVersion ? [...FALL_KEYS, 'config_version'] : FALL_KEYS, 'düşme eşiği');
  assert.match(f.created_at, ISO); assert.match(f.updated_at, ISO);
  for (const k of ['freefall_threshold_mps2', 'impact_threshold_mps2', 'still_std_threshold_mps2', 'still_duration_ms']) assert.equal(typeof f[k], 'number', k);
  for (const [k, v] of Object.entries(over)) assert.equal(f[k], v, k);
};
const checkProfile = (d, pid, over = {}) => {
  sameKeys(d, PROFILE_KEYS, 'profil eşiği');
  const { profile_id, activity_id, activity_code, fall_thresholds, sync, config_up_to_date, ...thr } = d;
  checkThr(thr);
  assert.equal(profile_id, String(pid));
  assert.equal(typeof activity_id, 'number');
  assert.equal(activity_code, ACTS[activity_id]);
  checkFall(fall_thresholds, false);
  assert.equal(fall_thresholds.activity_code, activity_code);
  assert.equal(typeof config_up_to_date, 'boolean');
  if (sync !== null) sameKeys(sync, SYNC_KEYS, 'sync');
  for (const [k, v] of Object.entries(over)) assert.deepEqual(d[k], v, k);
};
const checkCfg = (d, keys = DEV_CFG_KEYS) => {
  sameKeys(d, keys, 'device-config');
  assert.ok(Array.isArray(d.ble_commands));
  assert.equal(d.ble_commands.length, 19); // BEGIN, HR, O2, GS, 7 F1, 7 F2, COMMIT
  assert.equal(d.ble_commands[0], `BEGIN,${d.config_version}`);
  assert.equal(d.ble_commands[18], 'COMMIT');
  assert.ok(!d.ble_commands.some((c) => c.startsWith('ACT')), 'ACT komutu yok');
  assert.ok(!('activity_id' in d) && !('activity_code' in d));
};
const owner1 = async () => { const u = await register(); return u; };
const ver = async (u, pid) => (await getProfile(u, pid)).json.data.config_version;
const dev = async (u) => (await api('/me/devices', { token: u.token })).json.data.devices.find((d) => d.id === u.deviceId);
const confirm = async (u, v) => {
  const r = await ready(u, v ?? await ver(u, u.profileId)); const d = ok(r);
  return ok(await finish(u, 'CFG_OK', d.sync.sync_id, d.sync.config_version));
};

// ---------------- Auth (tüm rotalar) ----------------
const ROUTES = (pid = '1', did = '1') => [
  ['GET', '/me/thresholds'], ['PUT', '/me/thresholds'], ['GET', '/me/fall-thresholds'], ['GET', '/me/fall-thresholds/rest'], ['PUT', '/me/fall-thresholds/rest'],
  ['GET', '/me/device-config/rest'], ['GET', `/profiles/${pid}/thresholds`], ['PUT', `/profiles/${pid}/thresholds`], ['GET', `/profiles/${pid}/device-config`],
  ['POST', `/profiles/${pid}/thresholds/sync`], ['GET', '/users/1/thresholds'],
];
T('AUTH: token yok / bozuk token -> 401 UNAUTHORIZED (11 rota)', async () => {
  for (const [method, path] of ROUTES()) {
    for (const t of BAD_TOKENS) {
      const r = await api(path, { method, headers: t === undefined ? {} : { Authorization: t === 'Bearer' ? 'Bearer' : `Bearer ${t}` }, body: method === 'GET' ? undefined : {} });
      err(r, 401, 'UNAUTHORIZED');
    }
  }
  const r = await api('/me/thresholds', { headers: { Authorization: 'Basic abc' } });
  err(r, 401, 'UNAUTHORIZED');
});
T('AUTH: follower rolü /me/* eşik uçlarında 403 FORBIDDEN, /profiles yazma/sahip uçlarında 403', async () => {
  const f = await register({ role: 'follower' });
  for (const [method, path] of ROUTES().filter(([, p]) => p.startsWith('/me/'))) err(await api(path, { method, token: f.token, body: method === 'GET' ? undefined : {} }), 403, 'FORBIDDEN');
  const o = await ownerWithDevice();
  const v = await viewerWith(o, o.profileId);
  for (const [method, path] of [['PUT', `/profiles/${o.profileId}/thresholds`], ['GET', `/profiles/${o.profileId}/device-config`], ['POST', `/profiles/${o.profileId}/thresholds/sync`]]) {
    err(await api(path, { method, token: v.token, body: method === 'GET' ? undefined : {} }), 403, 'FORBIDDEN');
  }
});

// ---------------- GET /me/thresholds ----------------
T('GET /me/thresholds (profilsiz hesap): 200, mesaj, alan kümesi, firmware varsayılanları', async () => {
  const u = await owner1();
  const r = await api('/me/thresholds', { token: u.token });
  const d = ok(r);
  assert.equal(r.json.message, 'Eşik değerleri getirildi.');
  assert.deepEqual(Object.keys(r.json).sort(), ['data', 'message', 'success']);
  checkThr(d, { ...DEFAULT_PHYS, is_enabled: false, config_version: 1, user_id: u.id });
});
T('GET /me/thresholds (profilli hesap): varsayılanlar ve user_id string', async () => {
  const u = await ownerWithDevice();
  const d = ok(await api('/me/thresholds', { token: u.token }));
  checkThr(d, { ...DEFAULT_PHYS, is_enabled: false, config_version: 1, user_id: u.id });
});

// ---------------- PUT /me/thresholds ----------------
T('PUT /me/thresholds: 200, §6.1 yapısı, değerler kalıcı, config_version +1 (profilsiz ve profilli)', async () => {
  for (const withProfile of [false, true]) {
    const u = withProfile ? await ownerWithDevice() : await owner1();
    const body = phys({ hr_critical_low_bpm: 45, hr_warning_low_bpm: 55, hr_warning_high_bpm: 110, hr_critical_high_bpm: 130, spo2_critical_low_percent: 88, spo2_warning_low_percent: 93, gsr_warning_delta_pct: 12.5, gsr_high_delta_pct: 25 });
    const r = await api('/me/thresholds', { method: 'PUT', token: u.token, body });
    const d = ok(r);
    assert.equal(typeof r.json.message, 'string');
    checkThr(d, { ...body, config_version: 2, user_id: u.id });
    checkThr(ok(await api('/me/thresholds', { token: u.token })), { ...body, config_version: 2 });
    const d2 = ok(await api('/me/thresholds', { method: 'PUT', token: u.token, body: { ...body, is_enabled: false } }));
    assert.equal(d2.config_version, 3); assert.equal(d2.is_enabled, false);
    assert.equal(d2.created_at, d.created_at);
  }
});
T('PUT /me/thresholds: tam değiştirme, her alan eksik -> 422 (details[].field), sürüm değişmez', async () => {
  const u = await owner1();
  for (const k of [...Object.keys(DEFAULT_PHYS), 'is_enabled']) {
    const b = phys(); delete b[k];
    const r = await api('/me/thresholds', { method: 'PUT', token: u.token, body: b });
    err(r, 422, 'VALIDATION_ERROR');
    assert.ok(fieldsOf(r).includes(k), `${k} alan listesinde yok: ${r.text}`);
  }
  assert.equal(ok(await api('/me/thresholds', { token: u.token })).config_version, 1);
  err(await api('/me/thresholds', { method: 'PUT', token: u.token, body: {} }), 422, 'VALIDATION_ERROR');
});
const PHYS_BAD = [
  ['hr_critical_low 29', { hr_critical_low_bpm: 29 }, 'hr_critical_low_bpm'],
  ['hr_warning_low 34', { hr_critical_low_bpm: 30, hr_warning_low_bpm: 34 }, 'hr_warning_low_bpm'],
  ['hr_warning_high 181', { hr_warning_high_bpm: 181, hr_critical_high_bpm: 200 }, 'hr_warning_high_bpm'],
  ['hr_critical_high 221', { hr_critical_high_bpm: 221 }, 'hr_critical_high_bpm'],
  ['hr sıra critical_low>=warning_low', { hr_critical_low_bpm: 60 }, 'hr_*'],
  ['hr sıra warning_low>=warning_high', { hr_warning_low_bpm: 100 }, 'hr_*'],
  ['hr sıra warning_high>=critical_high', { hr_critical_high_bpm: 100 }, 'hr_*'],
  ['spo2_critical 69', { spo2_critical_low_percent: 69 }, 'spo2_critical_low_percent'],
  ['spo2_warning 101', { spo2_warning_low_percent: 101 }, 'spo2_warning_low_percent'],
  ['spo2 critical>=warning', { spo2_critical_low_percent: 95 }, 'spo2_*'],
  ['gsr_warning 0', { gsr_warning_delta_pct: 0 }, 'gsr_warning_delta_pct'],
  ['gsr_high 1000', { gsr_high_delta_pct: 1000 }, 'gsr_high_delta_pct'],
  ['gsr warning>=high', { gsr_warning_delta_pct: 20 }, 'gsr_*'],
  ['hr string', { hr_critical_low_bpm: '50' }, 'hr_critical_low_bpm'],
  ['spo2 null', { spo2_warning_low_percent: null }, 'spo2_warning_low_percent'],
  ['is_enabled "true"', { is_enabled: 'true' }, 'is_enabled'],
  ['is_enabled 1', { is_enabled: 1 }, 'is_enabled'],
  ['is_enabled null', { is_enabled: null }, 'is_enabled'],
];
T('PUT /me/thresholds: geçersiz değer/sıralama -> 422 VALIDATION_ERROR + doğru field, sürüm artmaz', async () => {
  const u = await owner1();
  for (const [name, o, field] of PHYS_BAD) {
    const r = await api('/me/thresholds', { method: 'PUT', token: u.token, body: phys(o) });
    err(r, 422, 'VALIDATION_ERROR');
    assert.ok(Array.isArray(r.json.error.details) && r.json.error.details.length >= 1, name);
    assert.ok(fieldsOf(r).includes(field), `${name}: beklenen field ${field}, gelen ${JSON.stringify(fieldsOf(r))}`);
    for (const d of r.json.error.details) { assert.equal(typeof d.field, 'string'); assert.equal(typeof d.reason, 'string'); }
  }
  assert.equal(ok(await api('/me/thresholds', { token: u.token })).config_version, 1);
});
T('PUT /me/thresholds: sınır değerleri geçerli (hr 30/35/180/220, spo2 70/100, gsr 1/999)', async () => {
  const u = await owner1();
  const lo = phys({ hr_critical_low_bpm: 30, hr_warning_low_bpm: 35, hr_warning_high_bpm: 180, hr_critical_high_bpm: 220, spo2_critical_low_percent: 70, spo2_warning_low_percent: 100, gsr_warning_delta_pct: 1, gsr_high_delta_pct: 999 });
  checkThr(ok(await api('/me/thresholds', { method: 'PUT', token: u.token, body: lo })), lo);
});
T('PUT /me/thresholds: bozuk JSON -> 400 BAD_REQUEST', async () => {
  const u = await owner1();
  err(await api('/me/thresholds', { method: 'PUT', token: u.token, body: '{bad' }), 400, 'BAD_REQUEST');
});

// ---------------- Düşme eşikleri (/me) ----------------
T('GET /me/fall-thresholds: 200, config_version + 10 yuva (9 aktivite + general), firmware varsayılanları 5.5/impact(kod)/1.4/5000, öğede config_version yok', async () => {
  const u = await owner1();
  const r = await api('/me/fall-thresholds', { token: u.token });
  const d = ok(r);
  assert.equal(r.json.message, 'Düşme eşikleri getirildi.');
  sameKeys(d, ['config_version', 'fall_thresholds']);
  assert.equal(d.config_version, 1);
  assert.deepEqual(d.fall_thresholds.map((f) => f.activity_code), FALL_CODES);
  for (const f of d.fall_thresholds) checkFall(f, false, defFall(f.activity_code));
});
T('GET /me/fall-thresholds/:code: 10 kodun hepsi (general dahil) §6.4 yapısı (config_version dahil)', async () => {
  const u = await owner1();
  for (const c of FALL_CODES) { const d = ok(await api(`/me/fall-thresholds/${c}`, { token: u.token })); checkFall(d, true, { ...defFall(c), activity_code: c, config_version: 1 }); }
});
T('GET/PUT /me/fall-thresholds/:code: bilinmeyen kod -> 404 NOT_FOUND ("1", "REST", "unknown")', async () => {
  const u = await owner1();
  for (const c of ['unknown', '1', 'REST', 'rest%20', 'safe_fall']) {
    err(await api(`/me/fall-thresholds/${c}`, { token: u.token }), 404, 'NOT_FOUND');
    err(await api(`/me/fall-thresholds/${c}`, { method: 'PUT', token: u.token, body: DEFAULT_FALL }), 404, 'NOT_FOUND');
    err(await api(`/me/device-config/${c}`, { token: u.token }), 404, 'NOT_FOUND');
  }
});
T('PUT /me/fall-thresholds/:code: §6.4 yanıtı, yalnız o aktivite değişir, sürüm +1, listeyle tutarlı', async () => {
  const u = await owner1();
  const body = { freefall_threshold_mps2: 2.5, impact_threshold_mps2: 20, still_std_threshold_mps2: 1.2, still_duration_ms: 1500 };
  const r = await api('/me/fall-thresholds/slow_walk', { method: 'PUT', token: u.token, body });
  const d = ok(r);
  assert.equal(r.json.message, 'Düşme eşiği güncellendi.');
  checkFall(d, true, { ...body, activity_code: 'slow_walk', config_version: 2 });
  const l = ok(await api('/me/fall-thresholds', { token: u.token }));
  assert.equal(l.config_version, 2);
  for (const f of l.fall_thresholds) checkFall(f, false, f.activity_code === 'slow_walk' ? body : defFall(f.activity_code));
  ok(await api('/me/fall-thresholds/stairs', { method: 'PUT', token: u.token, body }));
  assert.equal(ok(await api('/me/thresholds', { token: u.token })).config_version, 3);
});
T('GET /me/fall-thresholds/:code (profilsiz hesap): config_version güncel tek sayaçtır (§6.5), başka aktivite PUT sonrası eski satır sürümü dönmez', async () => {
  const u = await owner1();
  ok(await api('/me/fall-thresholds/slow_walk', { method: 'PUT', token: u.token, body: DEFAULT_FALL }));
  assert.equal(ok(await api('/me/fall-thresholds/rest', { token: u.token })).config_version, ok(await api('/me/thresholds', { token: u.token })).config_version);
});
T('GET /me/fall-thresholds/:code (profilli hesap): config_version güncel tek sayaç', async () => {
  const u = await ownerWithDevice();
  ok(await api('/me/fall-thresholds/slow_walk', { method: 'PUT', token: u.token, body: DEFAULT_FALL }));
  assert.equal(ok(await api('/me/fall-thresholds/rest', { token: u.token })).config_version, 2);
});
const FALL_BAD = [
  ['freefall 0.49', { freefall_threshold_mps2: 0.49 }, 'freefall_threshold_mps2'],
  ['freefall 8.01', { freefall_threshold_mps2: 8.01, impact_threshold_mps2: 60 }, 'freefall_threshold_mps2'],
  ['impact 9.99', { impact_threshold_mps2: 9.99 }, 'impact_threshold_mps2'],
  ['impact 60.01', { impact_threshold_mps2: 60.01 }, 'impact_threshold_mps2'],
  ['impact == freefall (5/5)', { freefall_threshold_mps2: 5, impact_threshold_mps2: 5 }, 'impact_threshold_mps2'],
  ['impact == freefall+5 (5/10, kesin büyük olmalı)', { freefall_threshold_mps2: 5, impact_threshold_mps2: 10 }, 'impact_threshold_mps2'],
  ['impact < freefall+5 (8/12.9)', { freefall_threshold_mps2: 8, impact_threshold_mps2: 12.9 }, 'impact_threshold_mps2'],
  ['still_std 0.09', { still_std_threshold_mps2: 0.09 }, 'still_std_threshold_mps2'],
  ['still_std 5.01', { still_std_threshold_mps2: 5.01 }, 'still_std_threshold_mps2'],
  ['quiet 299', { still_duration_ms: 299 }, 'still_duration_ms'],
  ['quiet 10001', { still_duration_ms: 10001 }, 'still_duration_ms'],
  ['quiet 1000.5 (tamsayı değil)', { still_duration_ms: 1000.5 }, 'still_duration_ms'],
  ['freefall string', { freefall_threshold_mps2: '3' }, 'freefall_threshold_mps2'],
  ['quiet null', { still_duration_ms: null }, 'still_duration_ms'],
];
T('PUT /me/fall-thresholds/:code: aralık/sıralama/tür ihlalleri -> 422; eksik alan -> 422; sürüm artmaz', async () => {
  const u = await owner1();
  for (const [name, o, field] of FALL_BAD) {
    const r = await api('/me/fall-thresholds/rest', { method: 'PUT', token: u.token, body: { ...DEFAULT_FALL, ...o } });
    err(r, 422, 'VALIDATION_ERROR');
    assert.ok(fieldsOf(r).includes(field), `${name}: ${JSON.stringify(fieldsOf(r))}`);
  }
  for (const k of Object.keys(DEFAULT_FALL)) {
    const b = { ...DEFAULT_FALL }; delete b[k];
    const r = await api('/me/fall-thresholds/rest', { method: 'PUT', token: u.token, body: b });
    err(r, 422, 'VALIDATION_ERROR'); assert.ok(fieldsOf(r).includes(k));
  }
  assert.equal(ok(await api('/me/fall-thresholds', { token: u.token })).config_version, 1);
});
T('PUT /me/fall-thresholds/:code: sınırlar geçerli (freefall 0.5-8, impact 10-60 ve > freefall+5, still_std 0.1-5, quiet 300-10000), general dahil', async () => {
  const u = await owner1();
  checkFall(ok(await api('/me/fall-thresholds/rest', { method: 'PUT', token: u.token, body: { freefall_threshold_mps2: 0.5, impact_threshold_mps2: 10.0, still_std_threshold_mps2: 0.1, still_duration_ms: 300 } })), true, { freefall_threshold_mps2: 0.5, impact_threshold_mps2: 10, still_std_threshold_mps2: 0.1, still_duration_ms: 300 });
  checkFall(ok(await api('/me/fall-thresholds/rest', { method: 'PUT', token: u.token, body: { freefall_threshold_mps2: 8, impact_threshold_mps2: 60, still_std_threshold_mps2: 5, still_duration_ms: 10000 } })), true, { freefall_threshold_mps2: 8, impact_threshold_mps2: 60, still_std_threshold_mps2: 5, still_duration_ms: 10000 });
  checkFall(ok(await api('/me/fall-thresholds/general', { method: 'PUT', token: u.token, body: { freefall_threshold_mps2: 4.99, impact_threshold_mps2: 10, still_std_threshold_mps2: 5, still_duration_ms: 10000 } })), true, { activity_code: 'general', freefall_threshold_mps2: 4.99, impact_threshold_mps2: 10 });
});

// ---------------- GET /me/device-config/:code ----------------
T('GET /me/device-config/:code: §6.5 yapısı, ACT yok; her kod (general dahil) için aynı tam paket (BEGIN,v + HR/O2/GS + 7 F1 + 7 F2 + COMMIT)', async () => {
  const u = await owner1();
  for (const c of FALL_CODES) {
    const r = await api(`/me/device-config/${c}`, { token: u.token });
    const d = ok(r);
    checkCfg(d);
    assert.deepEqual(d, { config_version: 1, ble_commands: pkt(1) });
  }
});
T('GET /me/device-config/:code: mesaj "Cihaz ayarı hazırlandı." (§6.5)', async () => {
  const u = await owner1();
  const r = await api('/me/device-config/rest', { token: u.token });
  assert.equal(r.json.message, 'Cihaz ayarı hazırlandı.');
});
T('GET /me/device-config: PUT sonrası fizyolojik + o aktivitenin düşme eşikleri birleşir; §6.5 örneği (slow_walk v4)', async () => {
  const u = await owner1();
  ok(await api('/me/thresholds', { method: 'PUT', token: u.token, body: phys() })); // v2
  ok(await api('/me/fall-thresholds/slow_walk', { method: 'PUT', token: u.token, body: { ...DEFAULT_FALL, impact_threshold_mps2: 20 } })); // v3
  ok(await api('/me/fall-thresholds/slow_walk', { method: 'PUT', token: u.token, body: { ...DEFAULT_FALL, impact_threshold_mps2: 20 } })); // v4
  const d = ok(await api('/me/device-config/slow_walk', { token: u.token }));
  const exp = { config_version: 4, ble_commands: pkt(4, { slow_walk: { freefall_threshold_mps2: 3, impact_threshold_mps2: 20, still_duration_ms: 1000 } }) };
  assert.deepEqual(d, exp);
  assert.ok(d.ble_commands.includes('F1,1,3.0,20.0') && d.ble_commands.includes('F2,1,1.4,1000'));
  assert.ok(d.ble_commands.includes('F1,0,5.5,18.0'), 'diğer yuvalar varsayılan kalır');
  assert.deepEqual(ok(await api('/me/device-config/rest', { token: u.token })), exp, 'paket yol kodundan bağımsız');
  assert.equal(ok(await api('/me/thresholds', { token: u.token })).config_version, 4, 'GET sürümü artırmaz');
});
T('GET /me/device-config: ondalıklı değerler BLE biçimi (F1,2.5,20.25 / F2,1.45,1234; tamsayı mps2 -> ".0")', async () => {
  const u = await owner1();
  ok(await api('/me/thresholds', { method: 'PUT', token: u.token, body: phys({ hr_critical_low_bpm: 45, hr_warning_low_bpm: 55, hr_warning_high_bpm: 105, hr_critical_high_bpm: 125, spo2_critical_low_percent: 89, spo2_warning_low_percent: 94, gsr_warning_delta_pct: 8, gsr_high_delta_pct: 30 }) }));
  ok(await api('/me/fall-thresholds/stairs', { method: 'PUT', token: u.token, body: { freefall_threshold_mps2: 2.5, impact_threshold_mps2: 20.25, still_std_threshold_mps2: 1.45, still_duration_ms: 1234 } }));
  const d = ok(await api('/me/device-config/stairs', { token: u.token }));
  assert.deepEqual(d.ble_commands, pkt(3, { stairs: { freefall_threshold_mps2: 2.5, impact_threshold_mps2: 20.25, still_std_threshold_mps2: 1.45, still_duration_ms: 1234 } }, { hr: 'HR,45,55,105,125', o2: 'O2,89,94', gs: 'GS,8,30' }));
  ok(await api('/me/fall-thresholds/stairs', { method: 'PUT', token: u.token, body: { freefall_threshold_mps2: 3, impact_threshold_mps2: 25, still_std_threshold_mps2: 2, still_duration_ms: 1000 } }));
  assert.ok(ok(await api('/me/device-config/stairs', { token: u.token })).ble_commands.includes('F1,5,3.0,25.0'));
  assert.ok(ok(await api('/me/device-config/stairs', { token: u.token })).ble_commands.includes('F2,5,2.0,1000'));
});

// ---------------- Legacy + profil birlikteliği (§6 geriye uyum, §16.1) ----------------
T('Legacy çok profil: profile_id yoksa 409 CONFLICT (tüm /me eşik GET/PUT), profile_id ile 200, profiller bağımsız', async () => {
  const u = await ownerWithDevice(); const p2 = await newProfile(u, 'Ikinci');
  for (const [m, p, b] of [['GET', '/me/thresholds'], ['PUT', '/me/thresholds', phys()], ['GET', '/me/fall-thresholds'], ['GET', '/me/fall-thresholds/rest'], ['PUT', '/me/fall-thresholds/rest', DEFAULT_FALL], ['GET', '/me/device-config/rest']]) {
    err(await api(p, { method: m, token: u.token, body: b }), 409, 'CONFLICT');
  }
  const a = ok(await api(`/me/thresholds?profile_id=${u.profileId}`, { method: 'PUT', token: u.token, body: phys({ hr_critical_low_bpm: 40 }) }));
  assert.equal(a.hr_critical_low_bpm, 40); assert.equal(a.config_version, 2);
  assert.equal(ok(await api(`/me/thresholds?profile_id=${p2}`, { token: u.token })).hr_critical_low_bpm, 50);
  assert.equal(ok(await api(`/me/thresholds?profile_id=${p2}`, { token: u.token })).config_version, 1);
  assert.equal(ok(await getProfile(u, u.profileId)).hr_critical_low_bpm, 40);
  ok(await api(`/me/fall-thresholds/rest?profile_id=${p2}`, { method: 'PUT', token: u.token, body: { ...DEFAULT_FALL, impact_threshold_mps2: 30 } }));
  assert.ok(ok(await api(`/me/device-config/rest?profile_id=${p2}`, { token: u.token })).ble_commands.includes('F1,0,3.0,30.0'));
  assert.ok(ok(await api(`/me/device-config/rest?profile_id=${u.profileId}`, { token: u.token })).ble_commands.includes('F1,0,5.5,18.0'));
});
T('Legacy profile_id: geçersiz -> 400, başkasının/olmayan -> 404', async () => {
  const u = await ownerWithDevice(); const o = await ownerWithDevice();
  err(await api('/me/thresholds?profile_id=abc', { token: u.token }), 400, 'BAD_REQUEST');
  err(await api(`/me/thresholds?profile_id=${o.profileId}`, { token: u.token }), 404, 'NOT_FOUND');
  err(await api(`/me/thresholds?profile_id=${o.profileId}`, { method: 'PUT', token: u.token, body: phys() }), 404, 'NOT_FOUND');
  err(await api('/me/thresholds?profile_id=99999999', { token: u.token }), 404, 'NOT_FOUND');
});
T('Öncelik §16.1: tek profilli hesapta /me PUT profil eşiğini değiştirir; profil PUT /me GET ve device-config yansır', async () => {
  const u = await ownerWithDevice();
  ok(await api('/me/thresholds', { method: 'PUT', token: u.token, body: phys({ hr_warning_high_bpm: 105, hr_critical_high_bpm: 125 }) }));
  const p = ok(await getProfile(u, u.profileId));
  assert.equal(p.hr_warning_high_bpm, 105); assert.equal(p.config_version, 2); assert.equal(p.is_enabled, true);
  ok(await putProfile(u, u.profileId, profileBody({ activity_id: 3, hr_warning_high_bpm: 110, hr_critical_high_bpm: 130 })));
  assert.equal(ok(await api('/me/thresholds', { token: u.token })).hr_warning_high_bpm, 110);
  assert.equal(ok(await api('/me/thresholds', { token: u.token })).config_version, 3);
  assert.ok(ok(await api('/me/device-config/sit_stand', { token: u.token })).ble_commands.includes('HR,50,60,110,130'));
  // hesap düzeyi tablo profilden bağımsız kalır (profil oluşturulduktan sonra profil PUT'u başlangıç kopyasını değiştirmez)
  const [[acc]] = await pool.query('SELECT hr_warning_high_bpm h, config_version v FROM thresholds WHERE user_id = ?', [u.id]);
  assert.equal(acc.h, 100); assert.equal(acc.v, 1);
});
T('/me legacy: fall PUT sonrası profil GET (seçili aktivite) fall_thresholds ve sürüm tutarlı', async () => {
  const u = await ownerWithDevice();
  ok(await putProfile(u, u.profileId, profileBody({ activity_id: 4 })));
  ok(await api('/me/fall-thresholds/carry_swing', { method: 'PUT', token: u.token, body: { ...DEFAULT_FALL, impact_threshold_mps2: 40 } }));
  const p = ok(await getProfile(u, u.profileId));
  assert.equal(p.fall_thresholds.impact_threshold_mps2, 40); assert.equal(p.config_version, 3);
  assert.equal(ok(await api('/me/fall-thresholds', { token: u.token })).config_version, 3);
});

// ---------------- GET /users/:id/thresholds ----------------
T('GET /users/:id/thresholds: sahibi kendisi 200 (§6.1 yapısı); kabul edilmiş viewer 200 aynı veri', async () => {
  const o = await ownerWithDevice(); const v = await viewerWith(o, o.profileId);
  const own = ok(await api(`/users/${o.id}/thresholds`, { token: o.token }));
  checkThr(own, { ...DEFAULT_PHYS, user_id: o.id });
  const vv = ok(await api(`/users/${o.id}/thresholds`, { token: v.token }));
  assert.deepEqual(vv, own);
  ok(await putProfile(o, o.profileId, profileBody({ hr_critical_low_bpm: 41 })));
  assert.equal(ok(await api(`/users/${o.id}/thresholds`, { token: v.token })).hr_critical_low_bpm, 41);
});
T('GET /users/:id/thresholds: pending/rejected/revoked/izinsiz/başka profil izni -> 403 FORBIDDEN', async () => {
  const o = await ownerWithDevice();
  for (const st of ['pending', 'rejected', 'revoked']) { const v = await viewerWith(o, o.profileId, st); err(await api(`/users/${o.id}/thresholds`, { token: v.token }), 403, 'FORBIDDEN'); }
  err(await api(`/users/${o.id}/thresholds`, { token: (await register({ role: 'follower' })).token }), 403, 'FORBIDDEN');
  err(await api(`/users/${o.id}/thresholds`, { token: (await register()).token }), 403, 'FORBIDDEN');
});
T('GET /users/:id/thresholds: izin iptalinden sonraki ilk istek 403; follower kendi id\'si 403; geçersiz id 400; yazma yöntemleri reddedilir', async () => {
  const o = await ownerWithDevice(); const v = await viewerWith(o, o.profileId);
  ok(await api(`/users/${o.id}/thresholds`, { token: v.token }));
  ok(await api(`/me/access/${v.accessId}`, { method: 'DELETE', token: o.token }));
  err(await api(`/users/${o.id}/thresholds`, { token: v.token }), 403, 'FORBIDDEN');
  err(await api(`/users/${v.id}/thresholds`, { token: v.token }), 403, 'FORBIDDEN');
  err(await api('/users/abc/thresholds', { token: o.token }), 400, 'BAD_REQUEST');
  for (const m of ['PUT', 'POST', 'DELETE', 'PATCH']) {
    const r = await api(`/users/${o.id}/thresholds`, { method: m, token: o.token, body: phys() });
    assert.ok(r.status >= 400 && r.status < 500, `${m} /users/:id/thresholds -> ${r.status}`);
    assert.equal(ok(await api('/me/thresholds', { token: o.token })).config_version, 1);
  }
});
T('GET /users/:id/thresholds: owner iki profil -> 409 (viewer tek profile izinli ise 200 o profil); owner ?profile_id ile 200', async () => {
  const o = await ownerWithDevice(); const p2 = await newProfile(o, 'B');
  err(await api(`/users/${o.id}/thresholds`, { token: o.token }), 409, 'CONFLICT');
  ok(await api(`/users/${o.id}/thresholds?profile_id=${p2}`, { token: o.token }));
  const v = await viewerWith(o, p2);
  ok(await putProfile(o, p2, profileBody({ hr_critical_low_bpm: 42 })));
  assert.equal(ok(await api(`/users/${o.id}/thresholds`, { token: v.token })).hr_critical_low_bpm, 42);
  err(await api(`/users/${o.id}/thresholds?profile_id=${o.profileId}`, { token: v.token }), 404, 'NOT_FOUND');
});

// ---------------- GET /profiles/:id/thresholds ----------------
T('GET /profiles/:id/thresholds: §16.1 anahtar kümesi, varsayılanlar (rest, sync null, config_up_to_date false)', async () => {
  const u = await ownerWithDevice();
  const r = await getProfile(u, u.profileId);
  const d = ok(r);
  assert.equal(r.json.message, 'Profil eşikleri getirildi.');
  checkProfile(d, u.profileId, { ...DEFAULT_PHYS, is_enabled: false, config_version: 1, activity_id: 0, activity_code: 'rest', sync: null, config_up_to_date: false, user_id: u.id });
  checkFall(d.fall_thresholds, false, { ...defFall('rest'), activity_code: 'rest' });
});
T('GET /profiles/:id/thresholds: profil cihazsız da 200; config_up_to_date false', async () => {
  const u = await owner1(); const pid = await newProfile(u);
  const d = ok(await getProfile(u, pid)); checkProfile(d, pid, { sync: null, config_up_to_date: false });
});
T('GET /profiles/:id/thresholds yetki: sahibi/kabullü viewer 200; pending/rejected/revoked/izinsiz/başka monitored/silinmiş/olmayan 404; geçersiz id 400', async () => {
  const o = await ownerWithDevice(); const v = await viewerWith(o, o.profileId);
  const od = ok(await getProfile(o, o.profileId));
  assert.deepEqual(ok(await getProfile(v, o.profileId)), od);
  for (const st of ['pending', 'rejected', 'revoked']) { const x = await viewerWith(o, o.profileId, st); err(await getProfile(x, o.profileId), 404, 'NOT_FOUND'); }
  err(await getProfile(await register({ role: 'follower' }), o.profileId), 404, 'NOT_FOUND');
  err(await getProfile(await register(), o.profileId), 404, 'NOT_FOUND');
  err(await getProfile(o, '99999999'), 404, 'NOT_FOUND');
  err(await getProfile(o, 'abc'), 400, 'BAD_REQUEST');
  err(await getProfile(o, '0'), 400, 'BAD_REQUEST');
  const p2 = await newProfile(o, 'B'); err(await getProfile(v, p2), 404, 'NOT_FOUND');
  ok(await api(`/profiles/${p2}`, { method: 'DELETE', token: o.token }));
  err(await getProfile(o, p2), 404, 'NOT_FOUND');
});
T('GET /profiles/:id/thresholds: viewer revoke sonrası hemen 404', async () => {
  const o = await ownerWithDevice(); const v = await viewerWith(o, o.profileId);
  ok(await getProfile(v, o.profileId));
  ok(await api(`/me/access/${v.accessId}`, { method: 'DELETE', token: v.token }));
  err(await getProfile(v, o.profileId), 404, 'NOT_FOUND');
});

// ---------------- PUT /profiles/:id/thresholds ----------------
T('PUT /profiles/:id/thresholds: GET ile aynı yapı, config_version +1, sync null, up_to_date false, seçili aktivite', async () => {
  const u = await ownerWithDevice();
  const body = profileBody({ activity_id: 2, hr_critical_low_bpm: 44, spo2_warning_low_percent: 96, gsr_warning_delta_pct: 15.5, fall: { freefall_threshold_mps2: 2.25, impact_threshold_mps2: 22.5, still_std_threshold_mps2: 1.1, still_duration_ms: 800 } });
  const r = await putProfile(u, u.profileId, body);
  const d = ok(r);
  assert.equal(typeof r.json.message, 'string');
  checkProfile(d, u.profileId, { config_version: 2, activity_id: 2, activity_code: 'fast_walk', sync: null, config_up_to_date: false, hr_critical_low_bpm: 44, spo2_warning_low_percent: 96, gsr_warning_delta_pct: 15.5, is_enabled: true, user_id: u.id });
  checkFall(d.fall_thresholds, false, { ...body.fall_thresholds, activity_code: 'fast_walk' });
  const g = ok(await getProfile(u, u.profileId));
  assert.deepEqual({ ...g, updated_at: 0, fall_thresholds: { ...g.fall_thresholds, updated_at: 0 } }, { ...d, updated_at: 0, fall_thresholds: { ...d.fall_thresholds, updated_at: 0 } });
});
T('PUT /profiles/:id/thresholds: yalnız seçilen aktivite satırı güncellenir, diğer 9 satır (general dahil) korunur; sürüm profil başına bağımsız', async () => {
  const u = await ownerWithDevice(); const p2 = await newProfile(u, 'B');
  ok(await putProfile(u, u.profileId, profileBody({ activity_id: 6, fall: { impact_threshold_mps2: 33 } })));
  const rows = await q('SELECT activity_code, impact_threshold_mps2 i FROM profile_fall_thresholds WHERE profile_id = ?', [u.profileId]);
  assert.equal(rows.length, 10);
  for (const r of rows) assert.equal(Number(r.i), r.activity_code === 'soft_surface_drop' ? 33 : defFall(r.activity_code).impact_threshold_mps2, r.activity_code);
  assert.equal((await ver(u, p2)), 1);
  assert.equal((await ver(u, u.profileId)), 2);
  const sel = ok(await getProfile(u, u.profileId));
  assert.equal(sel.activity_code, 'soft_surface_drop');
  // soft_surface_drop'un firmware yuvası yoktur: değeri satırda saklanır ama pakette görünmez
  ok(await putProfile(u, u.profileId, profileBody({ activity_id: 1 })));
  assert.ok(!ok(await api(`/me/device-config/soft_surface_drop?profile_id=${u.profileId}`, { token: u.token })).ble_commands.some((c) => c.endsWith(',33.0')));
  // yuvası olan aktivitede (stairs=5) değer pakette F1,5 olarak görünür; başka aktiviteye geçince korunur
  ok(await putProfile(u, u.profileId, profileBody({ activity_id: 5, fall: { impact_threshold_mps2: 33 } })));
  assert.ok(ok(await api(`/me/device-config/stairs?profile_id=${u.profileId}`, { token: u.token })).ble_commands.includes('F1,5,3.0,33.0'));
});
T('PUT /profiles/:id/thresholds: eski sync kaydı silinir (sync null, config_up_to_date false), cihaz uygulanmış sürümü onay sayılmaz', async () => {
  const u = await ownerWithDevice();
  ok(await confirm(u, 1) && await getProfile(u, u.profileId));
  assert.equal(ok(await getProfile(u, u.profileId)).config_up_to_date, true);
  ok(await putProfile(u, u.profileId, profileBody()));
  const g = ok(await getProfile(u, u.profileId));
  assert.equal(g.sync, null); assert.equal(g.config_up_to_date, false); assert.equal(g.config_version, 2);
});
T('PUT /profiles/:id/thresholds: her zorunlu alan eksik -> 422 (fizyolojik, is_enabled, activity_id, fall alanları, fall_thresholds yok)', async () => {
  const u = await ownerWithDevice();
  for (const k of [...Object.keys(DEFAULT_PHYS), 'is_enabled', 'activity_id', 'fall_thresholds']) {
    const b = profileBody(); delete b[k];
    const r = await putProfile(u, u.profileId, b); err(r, 422, 'VALIDATION_ERROR');
    if (k !== 'fall_thresholds') assert.ok(fieldsOf(r).includes(k), `${k}: ${r.text}`);
    else assert.ok(fieldsOf(r).includes('freefall_threshold_mps2'), r.text);
  }
  for (const k of Object.keys(DEFAULT_FALL)) {
    const b = profileBody(); delete b.fall_thresholds[k];
    const r = await putProfile(u, u.profileId, b); err(r, 422, 'VALIDATION_ERROR'); assert.ok(fieldsOf(r).includes(k));
  }
  for (const bad of [null, 'x', [], 5]) err(await putProfile(u, u.profileId, profileBody({ fall_thresholds: bad })), 422, 'VALIDATION_ERROR');
  err(await putProfile(u, u.profileId, {}), 422, 'VALIDATION_ERROR');
  assert.equal(await ver(u, u.profileId), 1);
});
T('PUT /profiles/:id/thresholds: aralık/sıra ihlalleri (fizyolojik + düşme) -> 422, activity_id 9/-1/1.5/"1"/null -> 422', async () => {
  const u = await ownerWithDevice();
  for (const [name, o, field] of PHYS_BAD) {
    const r = await putProfile(u, u.profileId, profileBody(o)); err(r, 422, 'VALIDATION_ERROR'); assert.ok(fieldsOf(r).includes(field), `${name}: ${JSON.stringify(fieldsOf(r))}`);
  }
  for (const [name, o, field] of FALL_BAD) {
    const r = await putProfile(u, u.profileId, profileBody({ fall: o })); err(r, 422, 'VALIDATION_ERROR'); assert.ok(fieldsOf(r).includes(field), `${name}: ${JSON.stringify(fieldsOf(r))}`);
  }
  for (const a of [9, -1, 1.5, '1', null, 'rest']) {
    const r = await putProfile(u, u.profileId, profileBody({ activity_id: a })); err(r, 422, 'VALIDATION_ERROR'); assert.ok(fieldsOf(r).includes('activity_id'), String(a));
  }
  assert.equal(await ver(u, u.profileId), 1);
});
T('PUT /profiles/:id/thresholds: yuvarlama sonrası eşitlenen sınırlar 422 (fizyolojik 2, ivme 4 ondalık)', async () => {
  const u = await ownerWithDevice();
  err(await putProfile(u, u.profileId, profileBody({ hr_critical_low_bpm: 59.996, hr_warning_low_bpm: 60 })), 422, 'VALIDATION_ERROR');
  err(await putProfile(u, u.profileId, profileBody({ spo2_critical_low_percent: 99.996, spo2_warning_low_percent: 100 })), 422, 'VALIDATION_ERROR');
  err(await putProfile(u, u.profileId, profileBody({ fall: { freefall_threshold_mps2: 5, impact_threshold_mps2: 10.00004 } })), 422, 'VALIDATION_ERROR');
  assert.equal(await ver(u, u.profileId), 1);
});
T('PUT /profiles/:id/thresholds: activity_id 0..8 ve 255 (general) geçerli, activity_code eşleşir; 9/254/256 -> 422', async () => {
  const u = await ownerWithDevice();
  for (let i = 0; i < 9; i++) { const d = ok(await putProfile(u, u.profileId, profileBody({ activity_id: i }))); assert.equal(d.activity_id, i); assert.equal(d.activity_code, ACTS[i]); assert.equal(d.config_version, i + 2); }
  const g = ok(await putProfile(u, u.profileId, profileBody({ activity_id: 255 })));
  assert.equal(g.activity_id, 255); assert.equal(g.activity_code, 'general'); assert.equal(g.config_version, 11);
  assert.equal(ok(await getProfile(u, u.profileId)).activity_id, 255);
  for (const a of [9, 254, 256]) err(await putProfile(u, u.profileId, profileBody({ activity_id: a })), 422, 'VALIDATION_ERROR');
});
T('PUT /profiles/:id/thresholds yetki: follower (kabullü) 403, başka monitored 404, silinmiş 404, geçersiz id 400, bozuk JSON 400', async () => {
  const o = await ownerWithDevice(); const v = await viewerWith(o, o.profileId); const x = await register();
  err(await putProfile(v, o.profileId, profileBody()), 403, 'FORBIDDEN');
  err(await putProfile(x, o.profileId, profileBody()), 404, 'NOT_FOUND');
  err(await putProfile(o, 'abc', profileBody()), 400, 'BAD_REQUEST');
  err(await api(`/profiles/${o.profileId}/thresholds`, { method: 'PUT', token: o.token, body: '{oops' }), 400, 'BAD_REQUEST');
  const p2 = await newProfile(o, 'B'); ok(await api(`/profiles/${p2}`, { method: 'DELETE', token: o.token }));
  err(await putProfile(o, p2, profileBody()), 404, 'NOT_FOUND');
  assert.equal(await ver(o, o.profileId), 1);
});

// ---------------- GET /profiles/:id/device-config ----------------
T('GET /profiles/:id/device-config: §16.2 yapısı (profile_id, config_version, ble_commands; ACT/activity yok) ve tam BLE paketi (varsayılan)', async () => {
  const u = await ownerWithDevice();
  const r = await devCfg(u, u.profileId);
  const d = ok(r);
  assert.equal(r.json.message, 'Profil cihaz ayarları getirildi.');
  checkCfg(d, [...DEV_CFG_KEYS, 'profile_id']);
  assert.deepEqual(d, { profile_id: u.profileId, config_version: 1, ble_commands: pkt(1) });
});
T('GET /profiles/:id/device-config: PUT sonrası eşikler + seçili aktivitenin yuvası + sürüm birleşir; onay/sync oluşturmaz', async () => {
  const u = await ownerWithDevice();
  ok(await putProfile(u, u.profileId, profileBody({ activity_id: 3, hr_critical_low_bpm: 45, hr_warning_low_bpm: 55, hr_warning_high_bpm: 115, hr_critical_high_bpm: 135, spo2_critical_low_percent: 85, spo2_warning_low_percent: 92, gsr_warning_delta_pct: 7, gsr_high_delta_pct: 70, fall: { freefall_threshold_mps2: 1.5, impact_threshold_mps2: 25.5, still_std_threshold_mps2: 0.8, still_duration_ms: 2500 } })));
  const d = ok(await devCfg(u, u.profileId));
  assert.deepEqual(d, { profile_id: u.profileId, config_version: 2, ble_commands: pkt(2, { sit_stand: { freefall_threshold_mps2: 1.5, impact_threshold_mps2: 25.5, still_std_threshold_mps2: 0.8, still_duration_ms: 2500 } }, { hr: 'HR,45,55,115,135', o2: 'O2,85,92', gs: 'GS,7,70' }) });
  const g = ok(await getProfile(u, u.profileId));
  assert.equal(g.sync, null); assert.equal(g.config_up_to_date, false);
  assert.equal((await dev(u)).applied_config_version, null);
  assert.equal(ok(await devCfg(u, u.profileId)).config_version, 2, 'GET sürümü artırmaz');
});
T('GET /profiles/:id/device-config: follower (kabullü) 403, başka monitored 404, geçersiz id 400', async () => {
  const o = await ownerWithDevice(); const v = await viewerWith(o, o.profileId);
  err(await devCfg(v, o.profileId), 403, 'FORBIDDEN');
  err(await devCfg(await register(), o.profileId), 404, 'NOT_FOUND');
  err(await devCfg(o, 'abc'), 400, 'BAD_REQUEST');
  err(await devCfg(o, '99999999'), 404, 'NOT_FOUND');
});
T('GET /profiles/:id/device-config: NULL/aralık dışı eski eşik -> 409 CONFLICT (/me/device-config de)', async () => {
  const u = await ownerWithDevice();
  let mutated = false;
  try { await pool.query('UPDATE profile_thresholds SET hr_warning_high_bpm = NULL WHERE profile_id = ?', [u.profileId]); mutated = true; } catch { /* NOT NULL/CHECK */ }
  if (!mutated) { try { await pool.query('SET SESSION foreign_key_checks=0'); await pool.query('UPDATE profile_thresholds SET hr_warning_high_bpm = 250 WHERE profile_id = ?', [u.profileId]); mutated = true; } catch { /* CHECK */ } }
  if (!mutated) { console.log('      (atlandı: şema NULL/aralık dışı değere izin vermiyor)'); return; }
  err(await devCfg(u, u.profileId), 409, 'CONFLICT');
  err(await api('/me/device-config/rest', { token: u.token }), 409, 'CONFLICT');
});

// ---------------- POST /profiles/:id/thresholds/sync ----------------
T('SYNC READY: 200, mesaj, §16.3 yapısı, sync_id 32 hex, 5 dk, onaysız, cihaz alanları değişmez', async () => {
  const u = await ownerWithDevice();
  const r = await ready(u, 1);
  const d = ok(r);
  assert.equal(r.json.message, 'Ayar senkronizasyonu güncellendi.');
  sameKeys(d, ['sync', 'config_up_to_date']);
  sameKeys(d.sync, SYNC_KEYS);
  assert.match(d.sync.sync_id, /^[a-f0-9]{32}$/);
  assert.deepEqual({ ...d.sync, sync_id: 0, expires_at: 0, updated_at: 0 }, { device_id: u.deviceId, profile_id: u.profileId, sync_id: 0, config_version: 1, status: 'CFG_READY', expires_at: 0, confirmed_at: null, updated_at: 0 });
  assert.match(d.sync.expires_at, ISO); assert.match(d.sync.updated_at, ISO);
  const dt = new Date(d.sync.expires_at) - Date.now(); assert.ok(dt > 4.5 * 60000 && dt <= 300000 + 2000, String(dt));
  assert.equal(d.config_up_to_date, false);
  const dv = await dev(u); assert.equal(dv.applied_config_version, null); assert.equal(dv.active_activity_code, null);
  const g = ok(await getProfile(u, u.profileId)); assert.deepEqual(g.sync, d.sync); assert.equal(g.config_up_to_date, false);
});
T('SYNC READY->OK: config_up_to_date true, confirmed_at ISO, sync nesnesinde activity_id yok, cihaz applied_config_version güncellenir ama active_activity_code değişmez; GET sync aynı', async () => {
  const u = await ownerWithDevice();
  ok(await putProfile(u, u.profileId, profileBody({ activity_id: 5 })));
  const rd = ok(await ready(u, 2));
  const d = ok(await finish(u, 'CFG_OK', rd.sync.sync_id, 2));
  sameKeys(d, ['sync', 'config_up_to_date']); sameKeys(d.sync, SYNC_KEYS);
  assert.equal(d.config_up_to_date, true); assert.equal(d.sync.status, 'CFG_OK'); assert.match(d.sync.confirmed_at, ISO);
  assert.equal(d.sync.sync_id, rd.sync.sync_id); assert.ok(!('activity_id' in d.sync));
  const dv = await dev(u); assert.equal(dv.applied_config_version, 2); assert.equal(dv.active_activity_code, null, 'CFG_OK active_activity_code yazmaz');
  const g = ok(await getProfile(u, u.profileId)); assert.deepEqual(g.sync, d.sync); assert.equal(g.config_up_to_date, true);
});
T('SYNC READY->ERR: başarı değil; applied değişmez; confirmed_at null; ERR->OK ve OK->ERR 409; yeni READY gerekir; aynı sonuç idempotent', async () => {
  const u = await ownerWithDevice();
  const r1 = ok(await ready(u, 1));
  const e = ok(await finish(u, 'CFG_ERR', r1.sync.sync_id, 1));
  assert.equal(e.sync.status, 'CFG_ERR'); assert.equal(e.sync.confirmed_at, null); assert.equal(e.config_up_to_date, false);
  assert.equal((await dev(u)).applied_config_version, null);
  const e2 = ok(await finish(u, 'CFG_ERR', r1.sync.sync_id, 1)); assert.equal(e2.sync.status, 'CFG_ERR');
  err(await finish(u, 'CFG_OK', r1.sync.sync_id, 1), 409, 'CONFLICT');
  const r2 = ok(await ready(u, 1));
  const o = ok(await finish(u, 'CFG_OK', r2.sync.sync_id, 1)); assert.equal(o.config_up_to_date, true);
  const o2 = ok(await finish(u, 'CFG_OK', r2.sync.sync_id, 1)); assert.deepEqual(o2, o);
  err(await finish(u, 'CFG_ERR', r2.sync.sync_id, 1), 409, 'CONFLICT');
  assert.equal(ok(await getProfile(u, u.profileId)).config_up_to_date, true);
});
T('SYNC: yeni READY eski sync_id\'yi geçersizleştirir (409); OK/ERR READY olmadan 409', async () => {
  const u = await ownerWithDevice();
  const a = ok(await ready(u, 1)); const b = ok(await ready(u, 1));
  assert.notEqual(a.sync.sync_id, b.sync.sync_id);
  err(await finish(u, 'CFG_OK', a.sync.sync_id, 1), 409, 'CONFLICT');
  const u2 = await ownerWithDevice();
  err(await finish(u2, 'CFG_OK', 'a'.repeat(32), 1), 409, 'CONFLICT');
  err(await finish(u2, 'CFG_ERR', 'a'.repeat(32), 1), 409, 'CONFLICT');
  ok(await finish(u, 'CFG_OK', b.sync.sync_id, 1));
});
T('SYNC: yanlış sync_id 409; süresi dolmuş bekleyen deneme 409', async () => {
  const u = await ownerWithDevice();
  const a = ok(await ready(u, 1));
  err(await finish(u, 'CFG_OK', 'b'.repeat(32), 1), 409, 'CONFLICT');
  await pool.query('UPDATE device_config_sync SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE device_id = ?', [u.deviceId]);
  err(await finish(u, 'CFG_OK', a.sync.sync_id, 1), 409, 'CONFLICT');
  assert.equal(ok(await getProfile(u, u.profileId)).config_up_to_date, false);
  ok(await ready(u, 1)); // yeni READY mümkün
});
T('SYNC: config_version profilin güncel sürümüyle eşleşmeli (eski/ileri sürüm 409), 0/4294967296/1.5/string 422', async () => {
  const u = await ownerWithDevice();
  ok(await putProfile(u, u.profileId, profileBody()));
  err(await ready(u, 1), 409, 'CONFLICT'); err(await ready(u, 3), 409, 'CONFLICT');
  const a = ok(await ready(u, 2));
  ok(await putProfile(u, u.profileId, profileBody())); // v3
  err(await finish(u, 'CFG_OK', a.sync.sync_id, 2), 409, 'CONFLICT');
  err(await finish(u, 'CFG_OK', a.sync.sync_id, 3), 409, 'CONFLICT');
  for (const v of [0, -1, 4294967296, 1.5, '2', null]) { const r = await ready(u, v); err(r, 422, 'VALIDATION_ERROR'); assert.ok(fieldsOf(r).includes('config_version'), String(v)); }
});
T('SYNC doğrulama 422: status, sync_id, device_id kuralları (field adlarıyla)', async () => {
  const u = await ownerWithDevice();
  const base = { device_id: u.deviceId, config_version: 1, status: 'CFG_READY' };
  const cases2 = [
    [{ ...base, status: 'cfg_ready' }, 'status'], [{ ...base, status: 'DONE' }, 'status'], [{ ...base, status: undefined }, 'status'], [{ ...base, status: null }, 'status'],
    [{ ...base, sync_id: 'a'.repeat(32) }, 'sync_id'],
    [{ ...base, status: 'CFG_OK' }, 'sync_id'], [{ ...base, status: 'CFG_ERR' }, 'sync_id'],
    [{ ...base, status: 'CFG_OK', sync_id: 'zz' }, 'sync_id'], [{ ...base, status: 'CFG_OK', sync_id: 'A'.repeat(32) }, 'sync_id'], [{ ...base, status: 'CFG_OK', sync_id: 'a'.repeat(31) }, 'sync_id'],
    [{ ...base, device_id: undefined }, 'device_id'], [{ ...base, device_id: 'abc' }, 'device_id'], [{ ...base, device_id: '0' }, 'device_id'],
    [{ ...base, config_version: undefined }, 'config_version'],
  ];
  for (const [b, f] of cases2) { const r = await syncReq(u, u.profileId, b); err(r, 422, 'VALIDATION_ERROR'); assert.ok(fieldsOf(r).includes(f), `${JSON.stringify(b)} -> ${JSON.stringify(fieldsOf(r))}`); }
  err(await syncReq(u, u.profileId, {}), 422, 'VALIDATION_ERROR');
});
T('SYNC yetki: follower 403; başka monitored 404; başkasının/pasif cihaz 404; atanmamış cihaz 409; başka profile atanmış cihaz 409; geçersiz profil id 400; silinmiş profil 404', async () => {
  const u = await ownerWithDevice(); const v = await viewerWith(u, u.profileId); const x = await ownerWithDevice();
  err(await ready(v, 1, u.deviceId, u.profileId), 403, 'FORBIDDEN');
  err(await syncReq(x, u.profileId, { device_id: x.deviceId, config_version: 1, status: 'CFG_READY' }), 404, 'NOT_FOUND');
  err(await ready(u, 1, x.deviceId), 404, 'NOT_FOUND');
  err(await ready(u, 1, '99999999'), 404, 'NOT_FOUND');
  const free = await newDevice(u); err(await ready(u, 1, free), 409, 'CONFLICT');
  const p2 = await newProfile(u, 'B'); const d2 = await newDevice(u); ok(await pair(u, p2, d2), 201);
  err(await ready(u, 1, d2), 409, 'CONFLICT');
  ok(await ready(u, 1, d2, p2));
  err(await ready(u, 1, u.deviceId, 'abc'), 400, 'BAD_REQUEST');
  ok(await api(`/profiles/${p2}`, { method: 'DELETE', token: u.token }));
  err(await ready(u, 1, d2, p2), 404, 'NOT_FOUND');
  ok(await api(`/me/devices/${free}`, { method: 'DELETE', token: u.token }));
  err(await ready(u, 1, free), 404, 'NOT_FOUND');
});
T('SYNC: ayırma/pasifleştirme/taşıma eski denemeyi geçersizleştirir, uygulanmış sürümü temizler; aynı profile dönüş eski token\'ı diriltmez', async () => {
  const u = await ownerWithDevice();
  const a = ok(await ready(u, 1)); ok(await finish(u, 'CFG_OK', a.sync.sync_id, 1));
  assert.equal((await dev(u)).applied_config_version, 1);
  const un = await api(`/profiles/${u.profileId}/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  assert.ok(un.status < 300, un.text);
  const d1 = await dev(u); assert.equal(d1.applied_config_version, null);
  let g = ok(await getProfile(u, u.profileId)); assert.equal(g.config_up_to_date, false);
  ok(await pair(u, u.profileId, u.deviceId), 201);
  g = ok(await getProfile(u, u.profileId)); assert.equal(g.config_up_to_date, false);
  err(await finish(u, 'CFG_OK', a.sync.sync_id, 1), 409, 'CONFLICT');
  const b = ok(await ready(u, 1)); assert.equal(ok(await finish(u, 'CFG_OK', b.sync.sync_id, 1)).config_up_to_date, true);
  ok(await api(`/me/devices/${u.deviceId}`, { method: 'DELETE', token: u.token }));
  assert.equal(ok(await getProfile(u, u.profileId)).config_up_to_date, false, 'aktif cihaz yok -> false');
});
T('SYNC/heartbeat: heartbeat onay üretmez; aynı/farklı/null aktivite bildirimi onayı silmez (config_up_to_date yalnız sürüme bağlı)', async () => {
  const u = await ownerWithDevice();
  const hb = (b) => api(`/me/devices/${u.deviceId}/heartbeat`, { method: 'POST', token: u.token, body: b });
  ok(await hb({ active_activity_code: 'rest', applied_config_version: 1 }));
  assert.equal(ok(await getProfile(u, u.profileId)).config_up_to_date, false, 'heartbeat tek başına onay değil');
  await confirm(u, 1);
  assert.equal(ok(await hb({ active_activity_code: 'rest' })).config_up_to_date, true);
  assert.equal(ok(await hb({ battery_level: null })).config_up_to_date, true, 'gönderilmeyen alan değişiklik değil');
  assert.equal(ok(await hb({ active_activity_code: 'stairs' })).config_up_to_date, true, 'farklı aktivite onayı silmez');
  assert.equal(ok(await hb({ active_activity_code: 'rest' })).config_up_to_date, true);
  assert.equal(ok(await getProfile(u, u.profileId)).config_up_to_date, true);
  assert.equal(ok(await hb({ active_activity_code: null })).config_up_to_date, true, 'null aktivite onayı silmez');
  assert.equal(ok(await getProfile(u, u.profileId)).config_up_to_date, true);
});
T('SYNC: OK sonrası profil eşik PUT -> sync null, config_up_to_date false; eski sync_id 409; yeni sürümle yeniden READY/OK döngüsü', async () => {
  const u = await ownerWithDevice();
  const a = ok(await ready(u, 1)); ok(await finish(u, 'CFG_OK', a.sync.sync_id, 1));
  ok(await putProfile(u, u.profileId, profileBody({ activity_id: 2 })));
  err(await finish(u, 'CFG_OK', a.sync.sync_id, 2), 409, 'CONFLICT');
  assert.equal(ok(await getProfile(u, u.profileId)).sync, null);
  const o = await confirm(u, 2); assert.equal(o.config_up_to_date, true); assert.ok(!('activity_id' in o.sync));
  assert.equal((await dev(u)).active_activity_code, null, 'CFG_OK active_activity_code yazmaz');
  // legacy PUT de sync'i siler
  ok(await api('/me/thresholds', { method: 'PUT', token: u.token, body: phys() }));
  assert.equal(ok(await getProfile(u, u.profileId)).sync, null);
});
T('SYNC: READY, NULL/aralık dışı eşik varsa 409 (device-config ile aynı kural)', async () => {
  const u = await ownerWithDevice();
  let mutated = false;
  try { await pool.query('UPDATE profile_thresholds SET hr_warning_high_bpm = NULL WHERE profile_id = ?', [u.profileId]); mutated = true; } catch { /* şema izin vermiyor */ }
  if (!mutated) { console.log('      (atlandı: şema NULL değere izin vermiyor)'); return; }
  err(await ready(u, 1), 409, 'CONFLICT');
});

// ---------------- Genel kurallar (§1) ----------------
T('§1: başarı zarfı yalnızca success/message/data; hata zarfı success/message/error{code,details}; Content-Type JSON', async () => {
  const u = await ownerWithDevice();
  const r = await getProfile(u, u.profileId);
  assert.deepEqual(Object.keys(r.json).sort(), ['data', 'message', 'success']);
  assert.match(r.headers.get('content-type'), /application\/json/);
  const e = await getProfile(u, '99999999');
  assert.deepEqual(Object.keys(e.json).sort(), ['error', 'message', 'success']);
  assert.deepEqual(Object.keys(e.json.error).sort(), ['code', 'details']);
  const v = await putProfile(u, u.profileId, {});
  assert.ok(Array.isArray(v.json.error.details));
});
T('§1: tüm yanıtlarda id\'ler string, zamanlar ISO UTC, geçersiz değer sayı (JSON number)', async () => {
  const u = await ownerWithDevice();
  const bodies = [ok(await getProfile(u, u.profileId)), ok(await api('/me/thresholds', { token: u.token })), ok(await api('/me/fall-thresholds', { token: u.token })), ok(await devCfg(u, u.profileId))];
  const walk = (o, path = '') => { if (Array.isArray(o)) o.forEach((x, i) => walk(x, `${path}[${i}]`)); else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (/(^|_)id$/.test(k) && k !== 'activity_id' && k !== 'sync_id') assert.equal(typeof v, 'string', path + k); if (/_at$/.test(k) && v !== null) assert.match(v, ISO, path + k); walk(v, `${path}${k}.`); } };
  bodies.forEach((b) => walk(b));
});
T('§1: 100 KB üzeri JSON gövdesi -> 413 PAYLOAD_TOO_LARGE', async () => {
  const u = await ownerWithDevice();
  err(await putProfile(u, u.profileId, { ...profileBody(), junk: 'x'.repeat(120 * 1024) }), 413, 'PAYLOAD_TOO_LARGE');
});

await runSuite('thresholds contract', cases);
