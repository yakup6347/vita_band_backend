// QA (ölçüm): doğrulama sınırları, idempotency, zaman kuralları, batch zarf/kısmi başarı kuralları.
// Çalıştırma: bash tests/qa/reset-db.sh qa_measure_test && QA_DB=qa_measure_test node tests/qa/measure/validation.test.mjs
import assert from 'node:assert/strict';
import { api, iso, ownerWithDevice, pool, register, runSuite, sample, uniq } from '../harness.mjs';

const { readClientTimestamp, FieldErrors } = await import('../../../src/utils/validation.js');

let o; // paylaşılan sahip (eşikler kapalı: olay üretmez); ilk vakada kurulur

const L = (items, who = o) => api(`/me/devices/${who.deviceId}/measurements`, { method: 'POST', token: who.token, body: { measurements: items } });
const B = (items, who = o, extra = {}) => api('/measurements/batch', { method: 'POST', token: who.token, body: { profile_id: who.profileId, device_id: who.deviceId, measurements: items, ...extra } });
const bi = (over = {}) => ({ sample_id: uniq('B'), measured_at: iso(-1000), heart_rate: 78, spo2: 98, gsr_change: 12, fall_candidate: 0, level: 0, ...over });
const row = async (sid, deviceId = o.deviceId) => (await pool.query('SELECT * FROM measurements WHERE device_id = ? AND sample_id = ?', [deviceId, sid]))[0][0];
const count = async (deviceId = o.deviceId) => Number((await pool.query('SELECT COUNT(*) n FROM measurements WHERE device_id = ?', [deviceId]))[0][0].n);
const has = (details, field) => Array.isArray(details) && details.some((d) => d.field === field);
const DEL = undefined; // JSON'dan düşer (alan eksik)

// "alan: değer" tablosu → legacy uçta 422 beklenir
const legacyBad = (name, over, field) => [`legacy 422: ${name}`, async () => {
  const before = await count();
  const r = await L([sample(over)]);
  assert.equal(r.status, 422, r.text);
  assert.ok(has(r.json.error.details, field), `details alan ${field} içermeli: ${JSON.stringify(r.json.error.details)}`);
  assert.equal(r.json.error.details[0].index, 0);
  assert.equal(await count(), before, 'hatalı istek hiçbir şey kaydetmemeli');
}];
const legacyOk = (name, over, check) => [`legacy 200: ${name}`, async () => {
  const s = sample(over);
  const r = await L([s]);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.results[0].status, 'created', r.text);
  if (check) check(await row(s.sample_id), r.json.data.results[0]);
}];
const batchBad = (name, over, field) => [`batch failed: ${name}`, async () => {
  const r = await B([bi(over)]);
  assert.equal(r.status, 200, r.text);
  const it = r.json.data.results[0];
  assert.equal(it.status, 'failed', JSON.stringify(it));
  assert.equal(it.measurement_id, null);
  assert.ok(has(it.error, field), `error alan ${field} içermeli: ${JSON.stringify(it.error)}`);
  assert.equal(r.json.data.failed_count, 1);
}];
const batchOk = (name, over, check) => [`batch saved: ${name}`, async () => {
  const b = bi(over);
  const r = await B([b]);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.results[0].status, 'saved', r.text);
  if (check) check(await row(b.sample_id));
}];

// ---- zaman yardımcıları ----
const pad = (n, w = 2) => String(n).padStart(w, '0');
// ms anını offMin dakikalık saat dilimli ISO string olarak yazar; frac: kesir basamağı sayısı (0 = kesirsiz)
const withOffset = (ms, offMin, frac = 3) => {
  const d = new Date(ms + offMin * 60000);
  const base = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  const f = frac === 0 ? '' : `.${pad(d.getUTCMilliseconds(), 3).padEnd(frac, '0').slice(0, frac)}`;
  const sign = offMin < 0 ? '-' : '+';
  const a = Math.abs(offMin);
  return `${base}${f}${a === 0 && offMin === 0 ? 'Z' : `${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`}`;
};
const ts = (str, now) => { const e = new FieldErrors(); const d = readClientTimestamp(e, { t: str }, 't', { now }); return { d, bad: e.hasErrors }; };

const cases = [];
const add = (c) => cases.push(c);
add(['kurulum: sahip + profil + bileklik', async () => { o = await ownerWithDevice(); }]);

// =============== §4.1 alan sınırları (legacy) ===============
[
  ['hr alt sınır 29.99', { heart_rate_bpm: 29.99 }, 'heart_rate_bpm'],
  ['hr üst sınır 250.01', { heart_rate_bpm: 250.01 }, 'heart_rate_bpm'],
  ['hr -1 (valid=true)', { heart_rate_bpm: -1 }, 'heart_rate_bpm'],
  ['hr -1 (valid=false)', { heart_rate_bpm: -1, heart_rate_valid: false }, 'heart_rate_bpm'],
  ['hr dolu ama valid=false', { heart_rate_bpm: 78, heart_rate_valid: false }, 'heart_rate_bpm'],
  ['hr null ama valid=true', { heart_rate_bpm: null, heart_rate_valid: true }, 'heart_rate_bpm'],
  ['hr string', { heart_rate_bpm: '78' }, 'heart_rate_bpm'],
  ['hr eksik', { heart_rate_bpm: DEL }, 'heart_rate_bpm'],
  ['heart_rate_valid eksik', { heart_rate_valid: DEL }, 'heart_rate_valid'],
  ['heart_rate_valid metin "false"', { heart_rate_bpm: null, heart_rate_valid: 'false' }, 'heart_rate_valid'],
  ['heart_rate_valid 0', { heart_rate_bpm: null, heart_rate_valid: 0 }, 'heart_rate_valid'],
  ['spo2 -0.01', { spo2_percent: -0.01 }, 'spo2_percent'],
  ['spo2 100.01', { spo2_percent: 100.01 }, 'spo2_percent'],
  ['spo2 -1 valid=false', { spo2_percent: -1, spo2_valid: false }, 'spo2_percent'],
  ['spo2 dolu valid=false', { spo2_percent: 97, spo2_valid: false }, 'spo2_percent'],
  ['spo2 null valid=true', { spo2_percent: null, spo2_valid: true }, 'spo2_percent'],
  ['spo2_valid string "true"', { spo2_valid: 'true' }, 'spo2_valid'],
  ['gsr -1', { gsr_change_pct: -1 }, 'gsr_change_pct'],
  ['gsr 999.01', { gsr_change_pct: 999.01 }, 'gsr_change_pct'],
  ['gsr dolu baseline_valid=false', { gsr_change_pct: 5, gsr_baseline_valid: false }, 'gsr_change_pct'],
  ['gsr null baseline_valid=true', { gsr_change_pct: null, gsr_baseline_valid: true }, 'gsr_change_pct'],
  ['gsr_baseline_valid eksik', { gsr_baseline_valid: DEL }, 'gsr_baseline_valid'],
  ['fall_candidate metin', { fall_candidate: 'true' }, 'fall_candidate'],
  ['fall_candidate sayı 1 (legacy yalnız boolean)', { fall_candidate: 1 }, 'fall_candidate'],
  ['fall_candidate null', { fall_candidate: null }, 'fall_candidate'],
  ['fall_candidate eksik', { fall_candidate: DEL }, 'fall_candidate'],
  ['severity 3', { severity_level: 3 }, 'severity_level'],
  ['severity -1', { severity_level: -1 }, 'severity_level'],
  ['severity 1.5', { severity_level: 1.5 }, 'severity_level'],
  ['severity "1"', { severity_level: '1' }, 'severity_level'],
  ['severity eksik', { severity_level: DEL }, 'severity_level'],
  ['activity_code geçersiz', { activity_code: 'jogging' }, 'activity_code'],
  ['activity_code büyük harf', { activity_code: 'REST' }, 'activity_code'],
  ['activity_code null (legacy zorunlu)', { activity_code: null }, 'activity_code'],
  ['activity_code eksik', { activity_code: DEL }, 'activity_code'],
  ['activity_code sayısal ACT', { activity_code: 1 }, 'activity_code'],
  ['config_version 0', { config_version: 0 }, 'config_version'],
  ['config_version 4294967296', { config_version: 4294967296 }, 'config_version'],
  ['config_version 1.5', { config_version: 1.5 }, 'config_version'],
  ['config_version "3"', { config_version: '3' }, 'config_version'],
  ['config_version eksik', { config_version: DEL }, 'config_version'],
  ['sample_id eksik', { sample_id: DEL }, 'sample_id'],
  ['sample_id boş', { sample_id: '' }, 'sample_id'],
  ['sample_id yalnız boşluk', { sample_id: '   ' }, 'sample_id'],
  ['sample_id 65 karakter', { sample_id: 'a'.repeat(65) }, 'sample_id'],
  ['sample_id sayı', { sample_id: 123 }, 'sample_id'],
  ['sample_id eşleşmemiş surrogate', { sample_id: 'x\uD800y' }, 'sample_id'],
  ['measured_at eksik', { measured_at: DEL }, 'measured_at'],
  ['measured_at epoch sayı', { measured_at: Date.now() }, 'measured_at'],
  ['measured_at null', { measured_at: null }, 'measured_at'],
  // genişletilmiş alanlar
  ['impact_g -1', { impact_g: -1 }, 'impact_g'],
  ['impact_g 1000.01', { impact_g: 1000.01 }, 'impact_g'],
  ['impact_g string', { impact_g: '5' }, 'impact_g'],
  ['gsr_raw -1', { gsr_raw: -1 }, 'gsr_raw'],
  ['gsr_raw 4294967296', { gsr_raw: 4294967296 }, 'gsr_raw'],
  ['gsr_raw 1.5 (tamsayı olmalı)', { gsr_raw: 1.5 }, 'gsr_raw'],
  ['stress_index -0.001', { stress_index: -0.001 }, 'stress_index'],
  ['stress_index 1000.01', { stress_index: 1000.01 }, 'stress_index'],
  ['movement boş', { movement: '' }, 'movement'],
  ['movement 33 karakter', { movement: 'm'.repeat(33) }, 'movement'],
  ['movement sayı', { movement: 5 }, 'movement'],
  ['wear_detected metin', { wear_detected: 'yes' }, 'wear_detected'],
  ['wear_detected 1 (legacy yalnız boolean)', { wear_detected: 1 }, 'wear_detected'],
  ['fall_detected 1 (legacy yalnız boolean)', { fall_detected: 1 }, 'fall_detected'],
  ['gsr_valid=true ama baz yok, ham yok', { gsr_change_pct: null, gsr_baseline_valid: false, gsr_valid: true }, 'gsr_valid'],
  ['gsr_valid=false ama gsr_raw dolu', { gsr_raw: 500, gsr_valid: false }, 'gsr_valid'],
  ['gsr_valid=false ama gsr_change dolu', { gsr_valid: false }, 'gsr_valid'],
  ['stress_valid=true ama stress null', { stress_valid: true }, 'stress_valid'],
  ['stress_valid=false ama stress dolu', { stress_index: 10, stress_valid: false }, 'stress_valid'],
  ['stress_valid metin', { stress_index: 10, stress_valid: 'true' }, 'stress_valid'],
].forEach(([n, over, f]) => add(legacyBad(n, over, f)));

// Sınır değerleri kabul edilmeli + ondalık yuvarlama
add(legacyOk('hr=30 spo2=0 gsr=0 sınır alt', { heart_rate_bpm: 30, spo2_percent: 0, gsr_change_pct: 0 }, (r) => {
  assert.equal(Number(r.heart_rate_bpm), 30); assert.equal(Number(r.spo2_percent), 0); assert.equal(Number(r.gsr_change_pct), 0);
}));
add(legacyOk('hr=250 spo2=100 gsr=999 sınır üst', { heart_rate_bpm: 250, spo2_percent: 100, gsr_change_pct: 999 }, (r) => {
  assert.equal(Number(r.heart_rate_bpm), 250); assert.equal(Number(r.spo2_percent), 100); assert.equal(Number(r.gsr_change_pct), 999);
}));
add(legacyOk('hr 78.126 → 78.13, gsr 0.004 → 0', { heart_rate_bpm: 78.126, gsr_change_pct: 0.004 }, (r) => {
  assert.equal(Number(r.heart_rate_bpm), 78.13); assert.equal(Number(r.gsr_change_pct), 0);
}));
add(legacyOk('spo2 99.999 → 100 (aralık içi, yuvarlama üst sınırı aşmamalı)', { spo2_percent: 99.999 }, (r) => assert.equal(Number(r.spo2_percent), 100)));
add(legacyOk('hr 249.996 → 250', { heart_rate_bpm: 249.996 }, (r) => assert.equal(Number(r.heart_rate_bpm), 250)));
add(legacyOk('config_version null + max 4294967295', { config_version: 4294967295 }, (r) => assert.equal(Number(r.config_version), 4294967295)));
add(legacyOk('config_version null', { config_version: null }, (r) => assert.equal(r.config_version, null)));
add(legacyOk('opsiyonel alanlar yok: ham/baz/null kalır (false uydurulmaz)', {}, (r) => {
  assert.equal(r.fall_detected, null); assert.equal(r.impact_g, null); assert.equal(r.gsr_raw, null);
  assert.equal(r.stress_index, null); assert.equal(r.movement, null); assert.equal(r.wear_detected, null);
  assert.equal(r.stress_valid, 0); assert.equal(r.gsr_valid, 1);
}));
add(legacyOk('opsiyonel alanlar dolu', { fall_detected: false, impact_g: 12.34567, gsr_raw: 4294967295, stress_index: 999.9994, movement: 'm'.repeat(32), wear_detected: true, gsr_valid: true, stress_valid: true }, (r) => {
  assert.equal(r.fall_detected, 0); assert.equal(Number(r.impact_g), 12.3457); assert.equal(Number(r.gsr_raw), 4294967295);
  assert.equal(Number(r.stress_index), 999.999); assert.equal(r.movement.length, 32); assert.equal(r.wear_detected, 1);
}));
add(legacyOk('impact_g=1000 ve stress=1000 üst sınır', { impact_g: 1000, stress_index: 1000 }));
add(legacyOk('gsr_raw dolu ama gsr_baseline_valid=false → gsr_valid=true', { gsr_change_pct: null, gsr_baseline_valid: false, gsr_raw: 700 }, (r) => {
  assert.equal(r.gsr_valid, 1); assert.equal(r.gsr_baseline_valid, 0);
}));
add(legacyOk('sample_id 64 emoji (kod noktası sayımı)', { sample_id: '😀'.repeat(64) }));
add(['legacy 422: sample_id 65 emoji', async () => {
  const r = await L([sample({ sample_id: '😀'.repeat(65) })]);
  assert.equal(r.status, 422);
}]);
add(['legacy 422: gövde alanı olmayan/bozuk', async () => {
  for (const body of [{}, { measurements: [] }, { measurements: {} }, { measurements: 'x' }, { measurements: [null] }, { measurements: [5] }, { measurements: [[]] }, { measurements: Array.from({ length: 61 }, () => sample()) }]) {
    const r = await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body });
    assert.equal(r.status, 422, `${JSON.stringify(body).slice(0, 60)} → ${r.status} ${r.text.slice(0, 120)}`);
  }
  const bad = await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: '{"measurements": [' });
  assert.equal(bad.status, 400);
  const inf = await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: JSON.stringify({ measurements: [sample()] }).replace('"heart_rate_bpm":78', '"heart_rate_bpm":1e999') });
  assert.equal(inf.status, 422, 'Infinity reddedilmeli');
}]);
add(['legacy: tam 60 öğe kabul, 1 geçersiz öğe → hiçbiri kaydedilmez (index doğru)', async () => {
  const items = Array.from({ length: 60 }, () => sample());
  const ok = await L(items);
  assert.equal(ok.status, 200); assert.equal(ok.json.data.created_count, 60);
  const mixed = [sample(), sample(), sample({ heart_rate_bpm: -1 }), sample()];
  const before = await count();
  const r = await L(mixed);
  assert.equal(r.status, 422);
  assert.equal(r.json.error.details[0].index, 2);
  assert.equal(await count(), before);
}]);

// =============== §4.4 alan sınırları (batch) ===============
[
  ['heart_rate 29.99', { heart_rate: 29.99 }, 'heart_rate'],
  ['heart_rate 250.01', { heart_rate: 250.01 }, 'heart_rate'],
  ['heart_rate 0', { heart_rate: 0 }, 'heart_rate'],
  ['heart_rate -1', { heart_rate: -1 }, 'heart_rate'],
  ['heart_rate "78"', { heart_rate: '78' }, 'heart_rate'],
  ['heart_rate eksik', { heart_rate: DEL }, 'heart_rate'],
  ['heart_rate NaN-metin', { heart_rate: 'NaN' }, 'heart_rate'],
  ['spo2 -1', { spo2: -1 }, 'spo2'],
  ['spo2 100.5', { spo2: 100.5 }, 'spo2'],
  ['spo2 eksik', { spo2: DEL }, 'spo2'],
  ['gsr_change -1', { gsr_change: -1 }, 'gsr_change'],
  ['gsr_change 1000', { gsr_change: 1000 }, 'gsr_change'],
  ['gsr_change eksik', { gsr_change: DEL }, 'gsr_change'],
  ['fall_candidate 2', { fall_candidate: 2 }, 'fall_candidate'],
  ['fall_candidate "1"', { fall_candidate: '1' }, 'fall_candidate'],
  ['fall_candidate "true"', { fall_candidate: 'true' }, 'fall_candidate'],
  ['fall_candidate null', { fall_candidate: null }, 'fall_candidate'],
  ['fall_candidate eksik', { fall_candidate: DEL }, 'fall_candidate'],
  ['level 3', { level: 3 }, 'level'],
  ['level -1', { level: -1 }, 'level'],
  ['level 1.2', { level: 1.2 }, 'level'],
  ['level "2"', { level: '2' }, 'level'],
  ['activity_code geçersiz', { activity_code: 'dance' }, 'activity_code'],
  ['config_version 0', { config_version: 0 }, 'config_version'],
  ['config_version 2^32', { config_version: 4294967296 }, 'config_version'],
  ['config_version "1"', { config_version: '1' }, 'config_version'],
  ['sample_id eksik', { sample_id: DEL }, 'sample_id'],
  ['sample_id 65', { sample_id: 'z'.repeat(65) }, 'sample_id'],
  ['sample_id surrogate', { sample_id: '\uDC00' }, 'sample_id'],
  ['measured_at geçersiz biçim', { measured_at: '2026-12-03 10:00:00' }, 'measured_at'],
  ['heart_rate_valid=false ama değer dolu', { heart_rate_valid: false }, 'heart_rate_valid'],
  ['heart_rate_valid=true ama değer null', { heart_rate: null, heart_rate_valid: true }, 'heart_rate_valid'],
  ['spo2_valid=false ama değer dolu', { spo2_valid: 0 }, 'spo2_valid'],
  ['gsr_baseline_valid=true ama değer null', { gsr_change: null, gsr_baseline_valid: 1 }, 'gsr_baseline_valid'],
  ['*_valid metin "false"', { heart_rate: null, heart_rate_valid: 'false' }, 'heart_rate_valid'],
  ['*_valid 2', { heart_rate_valid: 2 }, 'heart_rate_valid'],
  ['impact_g -1', { impact_g: -1 }, 'impact_g'],
  ['impact_g 1001', { impact_g: 1001 }, 'impact_g'],
  ['gsr_raw 1.5', { gsr_raw: 1.5 }, 'gsr_raw'],
  ['gsr_raw -1', { gsr_raw: -1 }, 'gsr_raw'],
  ['gsr_raw 2^32', { gsr_raw: 4294967296 }, 'gsr_raw'],
  ['stress_index -1', { stress_index: -1 }, 'stress_index'],
  ['stress_index 1001', { stress_index: 1001 }, 'stress_index'],
  ['movement boş', { movement: '' }, 'movement'],
  ['movement 33', { movement: 'x'.repeat(33) }, 'movement'],
  ['wear_detected "evet"', { wear_detected: 'evet' }, 'wear_detected'],
  ['wear_detected 2', { wear_detected: 2 }, 'wear_detected'],
  ['fall_detected "1"', { fall_detected: '1' }, 'fall_detected'],
  ['gsr_valid=false ama ham dolu', { gsr_raw: 5, gsr_valid: false }, 'gsr_valid'],
  ['stress_valid=true ama stres null', { stress_valid: true }, 'stress_valid'],
].forEach(([n, over, f]) => add(batchBad(n, over, f)));

add(batchOk('sınır değerleri 30/0/0', { heart_rate: 30, spo2: 0, gsr_change: 0 }, (r) => { assert.equal(Number(r.heart_rate_bpm), 30); assert.equal(Number(r.spo2_percent), 0); }));
add(batchOk('level eksik (v1.16 opsiyonel) → saved, severity_level null', { level: DEL }, (r) => assert.equal(r.severity_level, null)));
add(batchOk('level null (v1.16 opsiyonel) → saved, severity_level null', { level: null }, (r) => assert.equal(r.severity_level, null)));
add(batchOk('sınır değerleri 250/100/999', { heart_rate: 250, spo2: 100, gsr_change: 999 }));
add(batchOk('tümü null (geçersiz paket) → valid=false', { heart_rate: null, spo2: null, gsr_change: null }, (r) => {
  assert.equal(r.heart_rate_valid, 0); assert.equal(r.spo2_valid, 0); assert.equal(r.gsr_baseline_valid, 0); assert.equal(r.heart_rate_bpm, null);
}));
add(batchOk('fall_candidate boolean true / 1 / activity_code,config_version yok → null', { fall_candidate: true, level: 2, activity_code: DEL, config_version: DEL }, (r) => {
  assert.equal(r.fall_candidate, 1); assert.equal(r.activity_code, null); assert.equal(r.config_version, null);
}));
add(batchOk('fall_candidate=false boolean, activity_code=null, config_version=null', { fall_candidate: false, activity_code: null, config_version: null }, (r) => assert.equal(r.fall_candidate, 0)));
add(batchOk('ondalık yuvarlama 82.355→2 hane, impact 1.23456→4 hane', { heart_rate: 82.126, impact_g: 1.23456, stress_index: 3.4567 }, (r) => {
  assert.equal(Number(r.heart_rate_bpm), 82.13); assert.equal(Number(r.impact_g), 1.2346); assert.equal(Number(r.stress_index), 3.457);
}));
add(batchOk('genişletilmiş alanların hepsi + *_valid bayrakları (0/1 sayısal)', { fall_detected: 1, impact_g: 20, gsr_raw: 123, stress_index: 40, movement: 'walking', wear_detected: 1, heart_rate_valid: 1, spo2_valid: 1, gsr_baseline_valid: 1, gsr_valid: 1, stress_valid: 1 }, (r) => {
  assert.equal(r.fall_detected, 1); assert.equal(r.wear_detected, 1); assert.equal(r.gsr_valid, 1); assert.equal(r.stress_valid, 1);
}));
add(batchOk('gsr_raw dolu, gsr_change null → gsr_valid=true', { gsr_change: null, gsr_raw: 321 }, (r) => { assert.equal(r.gsr_valid, 1); assert.equal(r.gsr_baseline_valid, 0); }));
add(batchOk('opsiyonel null değerler (fall_detected/impact_g/... null)', { fall_detected: null, impact_g: null, gsr_raw: null, stress_index: null, movement: null, wear_detected: null }, (r) => {
  assert.equal(r.fall_detected, null); assert.equal(r.impact_g, null); assert.equal(r.movement, null); assert.equal(r.wear_detected, null);
}));
add(batchOk('sample_id 64 kod noktası (1 harf + 63 emoji)', { sample_id: `b${'😀'.repeat(63)}` }));
add(['batch: öğe nesne değil → failed (500 değil), sample_id null', async () => {
  const r = await B([null, 5, 'x', [], bi()]);
  assert.equal(r.status, 200, r.text);
  const res = r.json.data.results;
  assert.deepEqual(res.slice(0, 4).map((x) => x.status), ['failed', 'failed', 'failed', 'failed']);
  assert.equal(res[4].status, 'saved');
  assert.equal(r.json.data.total_count, 5);
}]);
add(['batch: bozuk öğenin sample_id\'si sonuçta geri döner', async () => {
  const sid = uniq('BAD');
  const r = await B([bi({ sample_id: sid, heart_rate: -1 })]);
  assert.equal(r.json.data.results[0].sample_id, sid);
}]);
add(['batch: sample_id eksik öğe → failed, sample_id null', async () => {
  const r = await B([bi({ sample_id: DEL })]);
  assert.equal(r.json.data.results[0].status, 'failed'); assert.equal(r.json.data.results[0].sample_id, null);
}]);

// =============== batch zarf kuralları ===============
add(['batch zarf: profile_id/device_id biçimleri → 422', async () => {
  for (const [pid, did] of [[DEL, o.deviceId], [o.profileId, DEL], [null, o.deviceId], ['abc', o.deviceId], ['0', o.deviceId], ['-1', o.deviceId], ['01', o.deviceId], [1.5, o.deviceId], [true, o.deviceId], [{}, o.deviceId], [o.profileId, 'abc'], [o.profileId, ''], [o.profileId, -3], [o.profileId, [o.deviceId]]]) {
    const r = await api('/measurements/batch', { method: 'POST', token: o.token, body: { profile_id: pid, device_id: did, measurements: [bi()] } });
    assert.equal(r.status, 422, `pid=${JSON.stringify(pid)} did=${JSON.stringify(did)} → ${r.status} ${r.text.slice(0, 100)}`);
  }
}]);
add(['batch zarf: sayısal kimlik kabul, yanıtta string', async () => {
  const r = await api('/measurements/batch', { method: 'POST', token: o.token, body: { profile_id: Number(o.profileId), device_id: Number(o.deviceId), measurements: [bi()] } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.profile_id, String(o.profileId)); assert.equal(typeof r.json.data.device_id, 'string');
}]);
add(['batch zarf: measurements biçimleri → 422', async () => {
  for (const m of [DEL, null, [], {}, 'x', 5]) {
    const r = await api('/measurements/batch', { method: 'POST', token: o.token, body: { profile_id: o.profileId, device_id: o.deviceId, measurements: m } });
    assert.equal(r.status, 422, `${JSON.stringify(m)} → ${r.status}`);
  }
}]);
add(['batch zarf: gövde dizi / bozuk JSON / boş → 400 veya 422 (500 değil)', async () => {
  for (const body of ['[]', '{"a":', 'null', '"str"', '5']) {
    const r = await api('/measurements/batch', { method: 'POST', token: o.token, body, headers: { 'Content-Type': 'application/json' } });
    assert.ok([400, 422].includes(r.status), `${body} → ${r.status} ${r.text.slice(0, 100)}`);
  }
}]);
add(['batch: 100 öğe tamamı saved; 101 → 422 ve hiçbiri kaydedilmez', async () => {
  const before = await count();
  const r100 = await B(Array.from({ length: 100 }, () => bi()));
  assert.equal(r100.status, 200); assert.equal(r100.json.data.saved_count, 100); assert.equal(r100.json.data.total_count, 100);
  assert.equal(await count(), before + 100);
  const r101 = await B(Array.from({ length: 101 }, () => bi()));
  assert.equal(r101.status, 422);
  assert.equal(await count(), before + 100);
}]);
add(['batch: eşleşme kuralları 404/409/403/401', async () => {
  const other = await ownerWithDevice();
  assert.equal((await B([bi()], o, { device_id: other.deviceId })).status, 404, 'başkasının bilekliği');
  assert.equal((await B([bi()], o, { profile_id: other.profileId })).status, 404, 'başkasının profili');
  assert.equal((await B([bi()], o, { device_id: '999999999' })).status, 404, 'olmayan bileklik');
  assert.equal((await B([bi()], o, { profile_id: '999999999' })).status, 404, 'olmayan profil');
  assert.equal((await B([bi()], o, { device_id: '99999999999999999999999' })).status, 404, 'çok büyük kimlik (500 olmamalı)');
  // atanmamış bileklik
  const dev2 = await api('/me/devices', { method: 'POST', token: o.token, body: { device_code: uniq('GB'), name: 'B2' } });
  assert.equal((await B([bi()], o, { device_id: dev2.json.data.device.id })).status, 409, 'atanmamış bileklik');
  // başka profile atanmış
  const p2 = await api('/profiles', { method: 'POST', token: o.token, body: { first_name: 'İkinci', last_name: 'Profil' } });
  assert.equal((await B([bi()], o, { profile_id: p2.json.data.profile.id })).status, 409, 'bileklik başka profile atanmış');
  // follower rolü
  const fol = await register({ role: 'follower' });
  assert.equal((await B([bi()], fol)).status, 403);
  // token yok
  assert.equal((await api('/measurements/batch', { method: 'POST', body: { profile_id: '1', device_id: '1', measurements: [bi()] } })).status, 401);
}]);
add(['batch: 404/409 durumunda zarf hatası öğe hatasından önce (geçersiz öğe + yanlış eşleşme → 409)', async () => {
  const p2 = await api('/profiles', { method: 'POST', token: o.token, body: { first_name: 'Üçüncü', last_name: 'Profil' } });
  const r = await B([bi({ heart_rate: -1 })], o, { profile_id: p2.json.data.profile.id });
  assert.equal(r.status, 409);
}]);
add(['batch: karışık sonuç (saved + duplicate + failed) sırası ve sayaçlar', async () => {
  const a = bi({ sample_id: uniq('MIX') });
  assert.equal((await B([a])).json.data.results[0].status, 'saved');
  const items = [bi(), a, bi({ heart_rate: -1 }), bi({ level: 7 }), { ...a, heart_rate: 99 }, bi()];
  const r = await B(items);
  assert.equal(r.status, 200);
  const d = r.json.data;
  assert.deepEqual(d.results.map((x) => x.status), ['saved', 'duplicate', 'failed', 'failed', 'failed', 'saved']);
  assert.equal(d.results[4].measurement_id, d.results[1].measurement_id, 'conflict öğesi özgün ölçüm kimliğini döndürmeli');
  assert.equal(d.saved_count, 2); assert.equal(d.duplicate_count, 1); assert.equal(d.failed_count, 3); assert.equal(d.total_count, 6);
  assert.deepEqual(d.results.map((x) => x.sample_id), items.map((x) => x.sample_id));
}]);

// =============== idempotency ===============
add(['idempotency (legacy): aynı veri → duplicate; farklı alanlar → conflict, kayıt değişmez', async () => {
  const base = sample({ sample_id: uniq('ID'), measured_at: iso(-5000), heart_rate_bpm: 80.126 });
  const first = await L([base]);
  assert.equal(first.json.data.results[0].status, 'created');
  const mid = first.json.data.results[0].measurement_id;
  const again = await L([{ ...base }]);
  assert.equal(again.json.data.results[0].status, 'duplicate'); assert.equal(again.json.data.results[0].measurement_id, mid);
  assert.equal(again.json.data.duplicate_count, 1);
  // yuvarlama sonrası aynı değer
  assert.equal((await L([{ ...base, heart_rate_bpm: 80.13 }])).json.data.results[0].status, 'duplicate', '80.126 → 80.13 yeniden gönderimde conflict olmamalı');
  assert.equal((await L([{ ...base, heart_rate_bpm: 80.1264 }])).json.data.results[0].status, 'duplicate');
  const variants = {
    hr: { heart_rate_bpm: 81 }, spo2: { spo2_percent: 90 }, gsr: { gsr_change_pct: 13 }, fall: { fall_candidate: true }, sev: { severity_level: 1 },
    act: { activity_code: 'rest' }, cfg: { config_version: 9 }, cfgNull: { config_version: null }, time: { measured_at: new Date(Date.parse(base.measured_at) + 1).toISOString() },
    mov: { movement: 'x' }, impact: { impact_g: 1 }, wear: { wear_detected: true }, fd: { fall_detected: false }, hrInvalid: { heart_rate_bpm: null, heart_rate_valid: false },
  };
  for (const [k, v] of Object.entries(variants)) {
    const r = await L([{ ...base, ...v }]);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.data.results[0].status, 'conflict', `${k} farkı conflict olmalı: ${r.text}`);
    assert.equal(r.json.data.conflict_count, 1);
    assert.equal(r.json.data.results[0].measurement_id, mid);
  }
  const db = await row(base.sample_id);
  assert.equal(Number(db.heart_rate_bpm), 80.13); assert.equal(db.severity_level, 0, 'conflict veriyi değiştirmemeli');
  assert.equal(await count() >= 1, true);
}]);
add(['idempotency (batch): aynı → duplicate, farklı → failed(measurement_id dolu)', async () => {
  const b = bi({ sample_id: uniq('IDB'), heart_rate: 71.499 });
  const r1 = await B([b]);
  const id = r1.json.data.results[0].measurement_id;
  assert.equal((await B([b])).json.data.results[0].status, 'duplicate');
  assert.equal((await B([{ ...b, heart_rate: 71.5 }])).json.data.results[0].status, 'duplicate', '71.499→71.50');
  for (const v of [{ heart_rate: 72 }, { level: 1 }, { gsr_change: 1 }, { spo2: 1 }, { fall_candidate: 1 }, { activity_code: 'rest' }, { config_version: 5 }, { measured_at: iso(-2000) }, { movement: 'abc' }, { heart_rate: null }]) {
    const r = await B([{ ...b, ...v }]);
    const it = r.json.data.results[0];
    assert.equal(it.status, 'failed', JSON.stringify(v));
    assert.equal(it.measurement_id, id);
    assert.ok(has(it.error, 'sample_id'));
  }
}]);
add(['idempotency: sayısal bayrak/0-1 ve boolean eşdeğeri (batch fall_candidate 1 == true)', async () => {
  const b = bi({ sample_id: uniq('EQ'), fall_candidate: 1, level: 1 });
  assert.equal((await B([b])).json.data.results[0].status, 'saved');
  assert.equal((await B([{ ...b, fall_candidate: true }])).json.data.results[0].status, 'duplicate');
}]);
add(['idempotency: iki uç arası (legacy→batch ve batch→legacy), kesirli/geniş alanlarla', async () => {
  const at = iso(-7000);
  const sid1 = uniq('X1'); const sid2 = uniq('X2');
  const l = sample({ sample_id: sid1, measured_at: at, activity_code: 'rest', config_version: 4, heart_rate_bpm: 77.777, spo2_percent: 96.555, gsr_change_pct: 11.119, fall_candidate: true, severity_level: 1, impact_g: 3.33339, movement: 'idle', wear_detected: true, fall_detected: false, stress_index: 12.3456, gsr_raw: 99 });
  assert.equal((await L([l])).json.data.results[0].status, 'created');
  const asBatch = { sample_id: sid1, measured_at: at, activity_code: 'rest', config_version: 4, heart_rate: 77.777, spo2: 96.555, gsr_change: 11.119, fall_candidate: 1, level: 1, impact_g: 3.33339, movement: 'idle', wear_detected: 1, fall_detected: 0, stress_index: 12.3456, gsr_raw: 99 };
  assert.equal((await B([asBatch])).json.data.results[0].status, 'duplicate', 'legacy→batch');
  const b = { sample_id: sid2, measured_at: at, activity_code: 'rest', config_version: 4, heart_rate: 66.666, spo2: 95.555, gsr_change: 3.333, fall_candidate: 0, level: 0 };
  assert.equal((await B([b])).json.data.results[0].status, 'saved');
  const asLegacy = sample({ sample_id: sid2, measured_at: at, activity_code: 'rest', config_version: 4, heart_rate_bpm: 66.666, spo2_percent: 95.555, gsr_change_pct: 3.333, fall_candidate: false, severity_level: 0 });
  assert.equal((await L([asLegacy])).json.data.results[0].status, 'duplicate', 'batch→legacy');
  // batch'te activity_code/config_version hiç verilmeyip legacy'de null ile gönderildiğinde de eşdeğer
  const sid3 = uniq('X3');
  assert.equal((await B([bi({ sample_id: sid3, measured_at: at, activity_code: DEL, config_version: DEL })])).json.data.results[0].status, 'saved');
}]);
add(['idempotency: sample_id büyük/küçük harf duyarsız (aynı veri → duplicate, farklı veri → conflict)', async () => {
  const sid = `AbC-${uniq('CI')}`;
  const b = bi({ sample_id: sid });
  assert.equal((await B([b])).json.data.results[0].status, 'saved');
  assert.equal((await B([{ ...b, sample_id: sid.toLowerCase() }])).json.data.results[0].status, 'duplicate');
  assert.equal((await B([{ ...b, sample_id: sid.toUpperCase(), heart_rate: 99 }])).json.data.results[0].status, 'failed');
}]);
add(['sample_id benzersizliği yalnızca büyük/küçük harfe duyarsız olmalı: aksanlı farklı kimlikler ayrı kayıt (é≠e, ç≠c, İ≠i, ß≠ss)', async () => {
  const tag = uniq('AC');
  const pairs = [[`${tag}-sé`, `${tag}-se`], [`${tag}-ç`, `${tag}-c`], [`${tag}-İ`, `${tag}-i`], [`${tag}-straße`, `${tag}-strasse`]];
  const bad = [];
  for (const [a, b] of pairs) {
    const ra = (await L([sample({ sample_id: a, heart_rate_bpm: 70 })])).json.data.results[0].status;
    const rb = (await L([sample({ sample_id: b, heart_rate_bpm: 90 })])).json.data.results[0].status;
    if (ra !== 'created' || rb !== 'created') bad.push(`${a}/${b} → ${ra}/${rb}`);
  }
  assert.deepEqual(bad, [], 'farklı sample_id değerleri aksan duyarsız kıyaslanıp conflict sayıldı (sütun collation utf8mb4_0900_ai_ci)');
}]);
add(['idempotency: aynı istekte tekrar eden sample_id (aynı veri → duplicate; farklı veri → conflict)', async () => {
  const s = sample({ sample_id: uniq('IN') });
  const r = await L([s, { ...s }, { ...s, heart_rate_bpm: 120 }]);
  assert.deepEqual(r.json.data.results.map((x) => x.status), ['created', 'duplicate', 'conflict']);
  const b = bi({ sample_id: uniq('INB') });
  const rb = await B([b, { ...b }, { ...b, level: 2 }]);
  assert.deepEqual(rb.json.data.results.map((x) => x.status), ['saved', 'duplicate', 'failed']);
}]);
add(['idempotency: sample_id baş/son boşluğu kırpılır → yeniden gönderimde aynı kimlik', async () => {
  const sid = uniq('TR');
  const s0 = sample({ sample_id: sid });
  assert.equal((await L([s0])).json.data.results[0].status, 'created');
  const r = await L([{ ...s0, sample_id: `  ${sid} ` }]);
  assert.equal(r.json.data.results[0].status, 'duplicate'); // sözleşme sessiz; tutarlılık denetimi
}]);
add(['idempotency: eşzamanlı yarış — aynı yeni sample_id aynı veriyle 6 paralel istek → tek created, 500 yok', async () => {
  const s = sample({ sample_id: uniq('RACE') });
  const rs = await Promise.all(Array.from({ length: 6 }, () => L([s])));
  for (const r of rs) assert.equal(r.status, 200, r.text);
  const st = rs.map((r) => r.json.data.results[0].status).sort();
  assert.deepEqual(st, ['created', 'duplicate', 'duplicate', 'duplicate', 'duplicate', 'duplicate']);
}]);
add(['idempotency: eşzamanlı yarış — iki uçtan aynı sample_id FARKLI veri → biri kaydedilir, diğeri conflict/failed', async () => {
  const sid = uniq('RACE2');
  const [a, b] = await Promise.all([L([sample({ sample_id: sid, heart_rate_bpm: 70 })]), B([bi({ sample_id: sid, heart_rate: 90 })])]);
  assert.equal(a.status, 200, a.text); assert.equal(b.status, 200, b.text);
  const sa = a.json.data.results[0].status; const sb = b.json.data.results[0].status;
  assert.equal([sa === 'created', sb === 'saved'].filter(Boolean).length, 1, `${sa}/${sb}`);
  assert.equal(Number((await pool.query('SELECT COUNT(*) n FROM measurements WHERE device_id=? AND sample_id=?', [o.deviceId, sid]))[0][0].n), 1);
}]);
add(['idempotency: profil taşıma sonrası eski sample_id yeniden gönderimi — kayıt çoğalmaz, eski profil korunur', async () => {
  const u = await ownerWithDevice();
  const p2 = await api('/profiles', { method: 'POST', token: u.token, body: { first_name: 'Hedef', last_name: 'Profil' } });
  const pid2 = p2.json.data.profile.id;
  const b = bi({ sample_id: uniq('MV') });
  assert.equal((await B([b], u)).json.data.results[0].status, 'saved');
  const mv = await api(`/devices/${u.deviceId}/transfer`, { method: 'PUT', token: u.token, body: { action: 'move', target_profile_id: pid2 } });
  assert.equal(mv.status, 200, mv.text);
  // eski profile gönderim: bileklik artık o profilde değil → 409
  assert.equal((await B([b], u)).status, 409);
  // yeni profil ile aynı sample_id: eski kayıt başka profil altında → failed (conflict), yeni kayıt açılmaz
  const r = await api('/measurements/batch', { method: 'POST', token: u.token, body: { profile_id: pid2, device_id: u.deviceId, measurements: [b] } });
  assert.equal(r.json.data.results[0].status, 'failed');
  assert.equal(await count(u.deviceId), 1);
  assert.equal(String((await row(b.sample_id, u.deviceId)).profile_id), String(u.profileId), 'eski ölçüm eski profilde kalmalı');
  // legacy uç: aynı sample_id taşımadan sonra → conflict (farklı profil); kayıt çoğalmamalı
  const l = await L([sample({ sample_id: b.sample_id, measured_at: b.measured_at, heart_rate_bpm: 78, spo2_percent: 98, gsr_change_pct: 12, activity_code: 'slow_walk', config_version: 1 })], u);
  assert.equal(l.status, 200);
  assert.notEqual(l.json.data.results[0].status, 'created');
  assert.equal(await count(u.deviceId), 1);
  // taşıma sonrası yeni ölçüm yeni profile yazılır
  const nb = bi();
  assert.equal((await api('/measurements/batch', { method: 'POST', token: u.token, body: { profile_id: pid2, device_id: u.deviceId, measurements: [nb] } })).json.data.results[0].status, 'saved');
  assert.equal(String((await row(nb.sample_id, u.deviceId)).profile_id), String(pid2));
}]);
add(['atanmamış bilekliğe legacy ölçüm: profile_id null yazılır, sonra atanınca ölçüm profile geçmez', async () => {
  const u = await register();
  const d = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: uniq('GB'), name: 'X' } });
  const did = d.json.data.device.id;
  const s = sample();
  const r = await api(`/me/devices/${did}/measurements`, { method: 'POST', token: u.token, body: { measurements: [s] } });
  assert.equal(r.status, 200, r.text);
  assert.equal((await row(s.sample_id, did)).profile_id, null);
  const p = await api('/profiles', { method: 'POST', token: u.token, body: { first_name: 'A', last_name: 'B' } });
  await api(`/profiles/${p.json.data.profile.id}/devices`, { method: 'POST', token: u.token, body: { device_id: did } });
  assert.equal((await row(s.sample_id, did)).profile_id, null, 'sonradan değişmez');
  const h = await api(`/profiles/${p.json.data.profile.id}/measurements`, { token: u.token });
  assert.equal(h.json.data.pagination.total, 0);
}]);

// =============== §13 zaman kuralları ===============
add(['zaman (legacy+batch): +5 dk sınırı (4m50s kabul, 5m10s ret)', async () => {
  const okL = await L([sample({ measured_at: iso(4 * 60e3 + 50e3) })]);
  assert.equal(okL.status, 200, okL.text);
  const badL = await L([sample({ measured_at: iso(5 * 60e3 + 10e3) })]);
  assert.equal(badL.status, 422); assert.ok(has(badL.json.error.details, 'measured_at'));
  assert.equal((await B([bi({ measured_at: iso(4 * 60e3 + 50e3) })])).json.data.results[0].status, 'saved');
  const bb = await B([bi({ measured_at: iso(5 * 60e3 + 10e3) })]);
  assert.equal(bb.json.data.results[0].status, 'failed'); assert.ok(has(bb.json.data.results[0].error, 'measured_at'));
  const far = await L([sample({ measured_at: iso(24 * 3600e3) })]);
  assert.equal(far.status, 422);
}]);
add(['zaman: 7 gün geri sınırı (6g23s kabul, 7g1dk ret) ve eski kayıt olay üretmez', async () => {
  const day = 24 * 3600e3;
  assert.equal((await L([sample({ measured_at: iso(-(7 * day - 3600e3)) })])).status, 200);
  const bad = await L([sample({ measured_at: iso(-(7 * day + 60e3)) })]);
  assert.equal(bad.status, 422);
  const bb = await B([bi({ measured_at: iso(-(7 * day + 60e3)) }), bi({ measured_at: iso(-(7 * day - 3600e3)) })]);
  assert.deepEqual(bb.json.data.results.map((x) => x.status), ['failed', 'saved']);
}]);
add(['zaman: saat dilimi ofsetleri aynı anı verir (+03:00, -05:30, +14:00, -12:00, Z) ve duplicate sayılır', async () => {
  const base = Math.floor((Date.now() - 20e3) / 1000) * 1000 + 123;
  const sid = uniq('TZ');
  const first = await B([bi({ sample_id: sid, measured_at: new Date(base).toISOString() })]);
  assert.equal(first.json.data.results[0].status, 'saved');
  for (const off of [180, -330, 840, -720, 0, 345, -570]) {
    const r = await B([bi({ sample_id: sid, measured_at: withOffset(base, off) })]);
    assert.equal(r.json.data.results[0].status, 'duplicate', `ofset ${off} (${withOffset(base, off)}): ${JSON.stringify(r.json.data.results[0])}`);
  }
  const stored = await row(sid);
  assert.equal(stored.measured_at.getTime(), base);
  for (const off of [180, -330, 840]) {
    const s2 = sample({ measured_at: withOffset(base, off) });
    const r = await L([s2]);
    assert.equal(r.json.data.results[0].status, 'created', r.text);
    assert.equal((await row(s2.sample_id)).measured_at.getTime(), base);
  }
  // API çıktısı UTC ISO
  const h = await api(`/me/measurements?limit=1&device_id=${o.deviceId}`, { token: o.token });
  assert.match(h.json.data.measurements[0].measured_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
}]);
add(['zaman: ofsetli zamanda ileri sınır ofset düşüldükten sonra uygulanır (+03:00 ile "yerel gelecek")', async () => {
  const now = Date.now();
  // Yerel saat 3 saat ileride yazılmış ama UTC'de şimdi → kabul
  assert.equal((await B([bi({ measured_at: withOffset(now - 1000, 180) })])).json.data.results[0].status, 'saved');
  // UTC'de 10 dk ileride, ofsetli yazım → ret
  assert.equal((await B([bi({ measured_at: withOffset(now + 10 * 60e3, -300) })])).json.data.results[0].status, 'failed');
}]);
add(['zaman: 1–9 kesir basamağı kabul, 0 ve 10 basamak', async () => {
  const base = Math.floor((Date.now() - 30e3) / 1000) * 1000 + 500;
  const tsFrac = (n) => `${new Date(base).toISOString().slice(0, 19)}.${'5'.padEnd(n, '0')}Z`;
  for (let n = 1; n <= 9; n += 1) {
    const sid = uniq(`F${n}`);
    const r = await B([bi({ sample_id: sid, measured_at: tsFrac(n) })]);
    assert.equal(r.json.data.results[0].status, 'saved', `${n} basamak: ${JSON.stringify(r.json.data.results[0])}`);
    assert.equal((await row(sid)).measured_at.getTime(), base, `${n} basamak .5 → 500 ms`);
  }
  const r10 = await B([bi({ measured_at: `${new Date(base).toISOString().slice(0, 19)}.5000000000Z` })]);
  assert.equal(r10.json.data.results[0].status, 'failed', '10 basamak reddedilmeli');
  const r0 = await L([sample({ measured_at: `${new Date(base).toISOString().slice(0, 19)}Z` })]);
  assert.equal(r0.status, 200, 'kesirsiz ISO (örn. 12:30:15Z) geçerli ISO 8601');
  const rdot = await L([sample({ measured_at: `${new Date(base).toISOString().slice(0, 19)}.Z` })]);
  assert.equal(rdot.status, 422, 'boş kesir ("15.Z") geçersiz');
}]);
add(['zaman: farklı kesir basamağıyla aynı an → duplicate; sub-ms farkı aynı kayda eşlenir', async () => {
  const base = Math.floor((Date.now() - 30e3) / 1000) * 1000 + 250;
  const sid = uniq('FR');
  const iso3 = new Date(base).toISOString();
  assert.equal((await B([bi({ sample_id: sid, measured_at: iso3 })])).json.data.results[0].status, 'saved');
  for (const t of [iso3.replace('Z', '0Z'), iso3.replace('Z', '000000Z'), iso3.replace('.250Z', '.25Z')]) {
    assert.equal((await B([bi({ sample_id: sid, measured_at: t })])).json.data.results[0].status, 'duplicate', t);
  }
}]);
add(['zaman: geçersiz takvim/saat/ofset biçimleri HTTP düzeyinde reddedilir', async () => {
  const bads = ['2026-02-29T10:00:00.000Z', '2026-02-30T10:00:00Z', '2026-04-31T10:00:00Z', '2026-13-01T10:00:00Z', '2026-00-10T10:00:00Z', '2026-12-00T10:00:00Z', '2026-12-03T24:00:00Z', '2026-12-03T23:60:00Z', '2026-12-03T23:59:60Z',
    '2026-12-03T10:00:00+24:00', '2026-12-03T10:00:00+05:60', '2026-12-03T10:00:00z', '2026-12-03t10:00:00Z', '2026-12-03T10:00:00', '2026-12-03', '2026-12-03T10:00Z', '2026-12-03T10:00:00+0300', '2026-12-3T10:00:00Z', '+002026-12-03T10:00:00Z', '', ' 2026-12-03T10:00:00Z', 'now', '0000-00-00T00:00:00Z', 'Thu, 03 Dec 2026 10:00:00 GMT', '2026-12-03T10:00:00Z\n'];
  const bad = [];
  for (const m of bads) {
    const r = await B([bi({ measured_at: m })]);
    if (r.status !== 200 || r.json.data.results[0].status !== 'failed') bad.push(`${JSON.stringify(m)} → ${r.status} ${r.json?.data?.results?.[0]?.status}`);
  }
  assert.deepEqual(bad, []);
}]);
add(['zaman (birim): artık yıl ve takvim doğrulaması (readClientTimestamp, sabit saat)', async () => {
  const now = Date.parse('2028-03-01T04:31:00Z');
  assert.equal(ts('2028-02-29T11:00:00Z', now).d.toISOString(), '2028-02-29T11:00:00.000Z', '2028 artık yıl');
  assert.equal(ts('2028-02-29T23:30:00-05:00', now).d.toISOString(), '2028-03-01T04:30:00.000Z', 'gün sınırını aşan ofset');
  assert.equal(ts('2028-03-01T09:00:00+05:00', now).d.toISOString(), '2028-03-01T04:00:00.000Z');
  assert.equal(ts('2028-02-29T11:00:00.1234567891Z', now).bad, true, '10 basamak ret');
  for (const bad of ['2027-02-29T11:00:00Z', '2100-02-29T11:00:00Z', '2028-02-30T11:00:00Z', '2028-04-31T11:00:00Z', '2028-06-31T11:00:00Z', '2028-09-31T11:00:00Z', '2028-11-31T11:00:00Z', '2028-00-15T11:00:00Z', '2028-13-15T11:00:00Z']) {
    assert.equal(ts(bad, now).bad, true, bad);
  }
  const now2000 = Date.parse('2000-03-01T00:00:00Z');
  assert.equal(ts('2000-02-29T12:00:00Z', now2000).bad, false, '2000 (400 ile bölünür) artık yıl');
  assert.equal(ts('2028-12-31T11:00:00Z', Date.parse('2028-12-31T11:01:00Z')).bad, false);
  assert.equal(ts('2028-12-31T23:59:59.999Z', Date.parse('2029-01-01T00:00:00Z')).d.toISOString(), '2028-12-31T23:59:59.999Z');
  assert.equal(ts('2028-02-29T11:00:00Z', Date.parse('2028-03-07T11:00:00Z')).bad, false, 'tam 7 gün (sınır dahil)');
  assert.equal(ts('2028-02-29T11:00:00Z', Date.parse('2028-03-07T11:00:01Z')).bad, true, '7 gün + 1 sn');
  assert.equal(ts('2028-03-01T04:36:00Z', now).bad, false, 'tam +5 dk sınır dahil');
  assert.equal(ts('2028-03-01T04:36:00.001Z', now).bad, true, '+5 dk + 1 ms');
}]);

// =============== last_seen_at / veri alındı ===============
add(['last_seen_at yalnız ileri gider; yalnız duplicate gelirse değişmez', async () => {
  const u = await ownerWithDevice();
  const seen = async () => (await pool.query('SELECT last_seen_at FROM devices WHERE id=?', [u.deviceId]))[0][0].last_seen_at;
  const t1 = Date.now() - 120e3;
  const a = bi({ measured_at: new Date(t1).toISOString() });
  await B([a], u);
  const s1 = await seen();
  assert.ok(Math.abs(s1.getTime() - t1) <= 1500, `last_seen_at measured_at olmalı: ${s1.toISOString()} vs ${new Date(t1).toISOString()}`);
  await B([bi({ measured_at: new Date(t1 - 60e3).toISOString() })], u);
  assert.equal((await seen()).getTime(), s1.getTime(), 'daha eski ölçüm last_seen_at geri almamalı');
  await B([a], u);
  assert.equal((await seen()).getTime(), s1.getTime(), 'duplicate last_seen_at değiştirmemeli');
  const t2 = Date.now() - 30e3;
  await L([sample({ measured_at: new Date(t2).toISOString() })], u);
  assert.ok(Math.abs((await seen()).getTime() - t2) <= 1500);
}]);
add(['received_at gövdedeki değer yok sayılır; created_at/updated_at gövdede gelse de 200', async () => {
  const b = bi({ received_at: '2001-01-01T00:00:00.000Z', created_at: '2001-01-01T00:00:00.000Z', id: 5, device_id: '999', profile_id: '999' });
  const r = await B([b]);
  assert.equal(r.status, 200, r.text);
  const db = await row(b.sample_id);
  assert.ok(Date.now() - db.received_at.getTime() < 60e3, 'received_at sunucu zamanı olmalı');
  assert.equal(String(db.device_id), String(o.deviceId)); assert.equal(String(db.profile_id), String(o.profileId));
  const s = sample({ received_at: '2001-01-01T00:00:00.000Z', profile_id: '999' });
  assert.equal((await L([s])).status, 200);
  assert.equal(String((await row(s.sample_id)).profile_id), String(o.profileId));
}]);
add(['yanıt biçimi: legacy sonuç alanları ve batch sonuç alanları', async () => {
  const s = sample();
  const r = await L([s]);
  const it = r.json.data.results[0];
  assert.deepEqual(Object.keys(it).sort(), ['measured_at', 'measurement_id', 'received_at', 'sample_id', 'status']);
  assert.equal(it.measured_at, s.measured_at); assert.equal(typeof it.measurement_id, 'string');
  assert.equal(r.json.data.device_id, String(o.deviceId));
  assert.equal(r.json.message, 'Sensör verileri işlendi.');
  const b = await B([bi()]);
  assert.equal(b.json.message, 'Toplu ölçüm verileri işlendi.');
  assert.deepEqual(Object.keys(b.json.data).sort(), ['device_id', 'duplicate_count', 'failed_count', 'profile_id', 'results', 'saved_count', 'total_count']);
}]);
add(['legacy uç yetki: başkasının/pasif cihazına 404, token yok 401', async () => {
  const other = await ownerWithDevice();
  assert.equal((await api(`/me/devices/${other.deviceId}/measurements`, { method: 'POST', token: o.token, body: { measurements: [sample()] } })).status, 404);
  assert.equal((await api(`/me/devices/abc/measurements`, { method: 'POST', token: o.token, body: { measurements: [sample()] } })).status, 400);
  assert.equal((await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', body: { measurements: [sample()] } })).status, 401);
  const u = await ownerWithDevice();
  await api(`/me/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  const r = await L([sample()], u);
  assert.ok([404, 403].includes(r.status), `pasif cihaz: ${r.status}`);
}]);

await runSuite('ölçüm doğrulama/idempotency/zaman', cases);
