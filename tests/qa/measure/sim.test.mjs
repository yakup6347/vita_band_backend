// QA (ölçüm): sentetik BLE verisiyle uçtan uca doğrulama — okuma uçları, profil kapsamı, sunucu olayları (§7.2).
// Çalıştırma: bash tests/qa/reset-db.sh qa_measure_test && QA_DB=qa_measure_test node tests/qa/measure/sim.test.mjs
import assert from 'node:assert/strict';
import { api, iso, ownerWithDevice, pool, register, runSuite, uniq } from '../harness.mjs';
import {
  TH, chunk, expectedEpisodes, expectedLastValid, expectedLatest, mulberry32, randomSegments, sendBatch, sendLegacy,
  shuffle, thresholdBody, timeline, toBatch, toCsv,
} from './ble-sim.mjs';

const stats = { packets: 0, requests: 0 };
const cases = [];
const add = (title, fn) => cases.push([title, fn]);

const enable = async (u) => {
  const r = await api(`/profiles/${u.profileId}/thresholds`, { method: 'PUT', token: u.token, body: thresholdBody(true) });
  assert.equal(r.status, 200, r.text);
};
const newPatient = async () => { const u = await ownerWithDevice(); await enable(u); return u; };
const newProfile = async (u, name = 'Ek') => (await api('/profiles', { method: 'POST', token: u.token, body: { first_name: name, last_name: 'Profil' } })).json.data.profile.id;
const move = async (u, pid) => {
  const r = await api(`/devices/${u.deviceId}/transfer`, { method: 'PUT', token: u.token, body: { action: 'move', target_profile_id: pid } });
  assert.equal(r.status, 200, r.text);
};

// Karma uç + sırasız + kısmen tekrar gönderim; tüm yanıtların durumlarını doğrular
const ingestMixed = async (u, profileId, recs, { seed, ordered = false, dupRate = 0.1 }) => {
  const rnd = mulberry32(seed);
  const parts = chunk(recs, 60);
  const order = ordered ? parts : shuffle(parts, rnd);
  let legacyN = 0; let batchN = 0; let dups = 0;
  for (const part of order) {
    const useBatch = rnd() < 0.5;
    const send = async () => {
      stats.requests += 1;
      const res = useBatch ? await sendBatch(api, u.token, profileId, u.deviceId, part, 100) : await sendLegacy(api, u.token, u.deviceId, part, 60);
      return res;
    };
    const first = await send();
    for (const { res, recs: c } of first) {
      assert.equal(res.status, 200, res.text);
      const results = res.json.data.results;
      assert.equal(results.length, c.length);
      for (const [i, x] of results.entries()) {
        assert.equal(x.sample_id, c[i].sample_id);
        assert.ok(['created', 'saved', 'duplicate'].includes(x.status), `${x.status} ${JSON.stringify(x)}`);
      }
    }
    if (useBatch) batchN += part.length; else legacyN += part.length;
    if (rnd() < dupRate) {
      // telefon yeniden dener (ağ zaman aşımı): aynı paketler diğer uçtan, hepsi duplicate olmalı
      const again = !useBatch ? await sendBatch(api, u.token, profileId, u.deviceId, part, 100) : await sendLegacy(api, u.token, u.deviceId, part, 60);
      stats.requests += 1;
      for (const { res } of again) {
        assert.equal(res.status, 200, res.text);
        assert.ok(res.json.data.results.every((x) => x.status === 'duplicate'), `tekrar gönderim duplicate olmalı: ${res.text.slice(0, 300)}`);
      }
      dups += part.length;
    }
  }
  stats.packets += recs.length;
  return { legacyN, batchN, dups };
};

const dbRows = async (deviceId) => (await pool.query('SELECT * FROM measurements WHERE device_id = ?', [deviceId]))[0];
const eventsOf = async (profileId) => (await pool.query('SELECT * FROM events WHERE profile_id = ? ORDER BY id', [profileId]))[0];
const pageAll = async (path, token, limit = 100) => {
  const out = []; let page = 1; let total = 0; let pages = 0;
  for (;;) {
    const sep = path.includes('?') ? '&' : '?';
    const r = await api(`${path}${sep}page=${page}&limit=${limit}`, { token });
    assert.equal(r.status, 200, r.text);
    out.push(...r.json.data.measurements);
    total = r.json.data.pagination.total; pages = r.json.data.pagination.total_pages;
    assert.equal(r.json.data.pagination.page, page); assert.equal(r.json.data.pagination.limit, limit);
    if (page >= pages) break;
    page += 1;
  }
  return { out, total, pages };
};

// ---------------------------------------------------------------------------------------------
// A) 3 saatlik "eski" (>10 dk) veri: iki uç, sırasız, tekrarlı; okuma uçları beklenen değerlerle karşılaştırılır
// ---------------------------------------------------------------------------------------------
const S = {};
add('A1: 3 saat (10800 paket) karma uç/sırasız/tekrarlı gönderim — hepsi created|saved|duplicate', async () => {
  S.u = await newPatient();
  S.end = Date.now() - 15 * 60e3;
  S.recsA = timeline({ seed: 1001, endMs: S.end, subMs: 321, segments: randomSegments(1001, 10800), prefix: 'A' });
  assert.equal(S.recsA.length, 10800);
  const r = await ingestMixed(S.u, S.u.profileId, S.recsA, { seed: 77 });
  console.log(`      (legacy ${r.legacyN} + batch ${r.batchN} paket, ${r.dups} paket yeniden gönderildi)`);
});
add('A2: veritabanı tam 10800 satır, alan alan kaynakla birebir (CSV → JSON dönüşümü doğru)', async () => {
  const rows = await dbRows(S.u.deviceId);
  assert.equal(rows.length, S.recsA.length);
  const by = new Map(rows.map((r) => [r.sample_id, r]));
  const bad = [];
  for (const r of S.recsA) {
    const d = by.get(r.sample_id);
    const p = r.pkt;
    const exp = {
      t: r.t, hr: p.hr === -1 ? null : p.hr, hrv: p.hr !== -1 ? 1 : 0, sp: p.spo2 === -1 ? null : p.spo2, spv: p.spo2 !== -1 ? 1 : 0,
      g: p.gsr === -1 ? null : p.gsr, gv: p.gsr !== -1 ? 1 : 0, f: p.fall, l: p.level, a: r.activity_code, c: 1, prof: String(S.u.profileId),
    };
    const got = {
      t: d?.measured_at.getTime(), hr: d?.heart_rate_bpm === null ? null : Number(d?.heart_rate_bpm), hrv: d?.heart_rate_valid, sp: d?.spo2_percent === null ? null : Number(d?.spo2_percent), spv: d?.spo2_valid,
      g: d?.gsr_change_pct === null ? null : Number(d?.gsr_change_pct), gv: d?.gsr_baseline_valid, f: d?.fall_candidate, l: d?.severity_level, a: d?.activity_code, c: d?.config_version, prof: String(d?.profile_id),
    };
    if (JSON.stringify(exp) !== JSON.stringify(got)) { bad.push(`${r.sample_id}: ${JSON.stringify(exp)} != ${JSON.stringify(got)}`); if (bad.length > 3) break; }
  }
  assert.deepEqual(bad, []);
  // örnek dağılım: gerçekçi veri üretildi mi (geçersiz paketler, fall, level 1/2 var)
  const cnt = (f) => S.recsA.filter(f).length;
  console.log(`      (hr=-1: ${cnt((r) => r.pkt.hr === -1)}, spo2=-1: ${cnt((r) => r.pkt.spo2 === -1)}, gsr=-1: ${cnt((r) => r.pkt.gsr === -1)}, fall=1: ${cnt((r) => r.pkt.fall === 1)}, level1: ${cnt((r) => r.pkt.level === 1)}, level2: ${cnt((r) => r.pkt.level === 2)})`);
  assert.ok(cnt((r) => r.pkt.hr === -1) > 0 && cnt((r) => r.pkt.fall === 1) > 0 && cnt((r) => r.pkt.level === 2) > 0, 'simülasyon çeşitliliği');
});
add('A3: latest + last_valid beklenen değerle eşit (/me, /profiles, /users/:id yakın değil → sahip)', async () => {
  const exp = expectedLatest(S.recsA); const lv = expectedLastValid(S.recsA);
  for (const path of ['/me/measurements/latest', `/profiles/${S.u.profileId}/measurements/latest`]) {
    const r = await api(path, { token: S.u.token });
    assert.equal(r.status, 200, r.text);
    const m = r.json.data.measurement;
    assert.equal(m.sample_id, exp.sample_id, path);
    assert.equal(m.measured_at, exp.measured_at);
    assert.equal(m.heart_rate_bpm, exp.pkt.hr === -1 ? null : exp.pkt.hr);
    assert.equal(m.heart_rate_valid, exp.pkt.hr !== -1);
    assert.equal(m.fall_candidate, exp.pkt.fall === 1); assert.equal(m.severity_level, exp.pkt.level);
    assert.deepEqual(r.json.data.last_valid, lv, path);
    assert.equal(m.profile_id, String(S.u.profileId)); assert.equal(m.device_id, String(S.u.deviceId));
  }
  const sum = await api('/me/summary', { token: S.u.token });
  assert.deepEqual(sum.json.data.last_valid, lv);
  assert.equal(sum.json.data.latest_measurement.measured_at, exp.measured_at);
  assert.equal(sum.json.data.latest_measurement.profile_id, String(S.u.profileId));
  assert.equal(sum.json.data.device.id, String(S.u.deviceId));
  assert.equal(sum.json.data.active_event_count, 0, '15 dk öncesi veri olay açmamalı');
});
add('A4: last_valid — son paket geçersiz olsa da önceki geçerli değer döner (sondaki hr/spo2/gsr kesintisi ile)', async () => {
  // yalnızca bu vaka için, kendi cihazında: son paketler tamamen geçersiz
  const u = await newPatient();
  const t = Date.now() - 30 * 60e3;
  const recs = timeline({ seed: 5, endMs: t, segments: [{ kind: 'rest', secs: 100 }], prefix: 'LV' });
  // son 3 paketi tamamen geçersiz yap
  for (const r of recs.slice(-3)) { r.pkt = { hr: -1, spo2: -1, gsr: -1, fall: 0, level: 0 }; r.csv = toCsv(r.pkt); }
  await sendBatch(api, u.token, u.profileId, u.deviceId, recs);
  const r = await api('/me/measurements/latest', { token: u.token });
  assert.equal(r.json.data.measurement.sample_id, recs.at(-1).sample_id);
  assert.equal(r.json.data.measurement.heart_rate_bpm, null); assert.equal(r.json.data.measurement.heart_rate_valid, false);
  assert.deepEqual(r.json.data.last_valid, expectedLastValid(recs));
  for (const k of ['heart_rate_bpm', 'spo2_percent', 'gsr_change_pct']) assert.ok(r.json.data.last_valid[k] === null || r.json.data.last_valid[k].measured_at < recs.at(-3).measured_at, k);
  // hiç geçerli değer yoksa last_valid alanları null
  const u2 = await newPatient();
  const rec2 = timeline({ seed: 6, endMs: t, segments: [{ kind: 'gcal', secs: 3 }], prefix: 'NV' });
  rec2.forEach((x) => { x.pkt = { hr: -1, spo2: -1, gsr: -1, fall: 0, level: 0 }; });
  await sendLegacy(api, u2.token, u2.deviceId, rec2);
  const r2 = await api('/me/measurements/latest', { token: u2.token });
  assert.deepEqual(r2.json.data.last_valid, { heart_rate_bpm: null, spo2_percent: null, gsr_change_pct: null });
  assert.notEqual(r2.json.data.measurement, null);
});
add('A5: geçmiş — 108 sayfa, sıralama (measured_at DESC,id DESC), tekrarsız, toplam=10800', async () => {
  const { out, total, pages } = await pageAll('/me/measurements', S.u.token, 100);
  assert.equal(total, 10800); assert.equal(pages, 108); assert.equal(out.length, 10800);
  assert.equal(new Set(out.map((m) => m.id)).size, 10800);
  for (let i = 1; i < out.length; i += 1) {
    const a = out[i - 1]; const b = out[i];
    assert.ok(a.measured_at > b.measured_at || (a.measured_at === b.measured_at && BigInt(a.id) > BigInt(b.id)), `sıralama bozuk @${i}`);
  }
  const exp = [...S.recsA].sort((x, y) => y.t - x.t);
  assert.deepEqual(out.slice(0, 50).map((m) => m.sample_id), exp.slice(0, 50).map((r) => r.sample_id));
  assert.deepEqual(out.slice(-50).map((m) => m.sample_id), exp.slice(-50).map((r) => r.sample_id));
  const p = await pageAll(`/profiles/${S.u.profileId}/measurements`, S.u.token, 100);
  assert.equal(p.total, 10800); assert.deepEqual(p.out.map((m) => m.id), out.map((m) => m.id));
});
add('A6: tarih filtreleri kapsayıcı (ms sınırı), ofsetli tarih, device_id filtresi — beklenen sayıyı kendin hesapla', async () => {
  const rnd = mulberry32(9);
  for (let k = 0; k < 12; k += 1) {
    const a = S.recsA[Math.floor(rnd() * S.recsA.length)].t; const b = a + Math.floor(rnd() * 2000) * 1000;
    const exp = S.recsA.filter((r) => r.t >= a && r.t <= b).length;
    const r = await api(`/me/measurements?start_date=${new Date(a).toISOString()}&end_date=${new Date(b).toISOString()}&limit=1`, { token: S.u.token });
    assert.equal(r.json.data.pagination.total, exp, `[${new Date(a).toISOString()}, ${new Date(b).toISOString()}]`);
    const r2 = await api(`/profiles/${S.u.profileId}/measurements?start_date=${encodeURIComponent(new Date(a).toISOString().replace('Z', '+00:00'))}&end_date=${encodeURIComponent(new Date(b).toISOString())}&limit=1`, { token: S.u.token });
    assert.equal(r2.json.data.pagination.total, exp, 'ofsetli start_date');
  }
  const t = S.recsA[5000].t;
  const one = await api(`/me/measurements?start_date=${new Date(t).toISOString()}&end_date=${new Date(t).toISOString()}`, { token: S.u.token });
  assert.equal(one.json.data.pagination.total, 1, 'start=end tek ms');
  const before = await api(`/me/measurements?end_date=${new Date(t - 1).toISOString()}&limit=1`, { token: S.u.token });
  assert.equal(before.json.data.pagination.total, S.recsA.filter((r) => r.t < t).length);
  const dev = await api(`/me/measurements?device_id=${S.u.deviceId}&limit=1`, { token: S.u.token });
  assert.equal(dev.json.data.pagination.total, 10800);
  const other = await ownerWithDevice();
  assert.equal((await api(`/me/measurements?device_id=${other.deviceId}&limit=1`, { token: S.u.token })).json.data.pagination.total, 0, 'başkasının cihazı sıfır');
  const none = await api(`/me/measurements?start_date=${iso(3600e3)}&limit=5`, { token: S.u.token });
  assert.equal(none.json.data.measurements.length, 0); assert.equal(none.json.data.pagination.total_pages, 0);
});
add('A7: cihaz last_seen_at = en yeni ölçüm; 15 dk önceki veri olay/bildirim üretmedi', async () => {
  const [[d]] = await pool.query('SELECT last_seen_at FROM devices WHERE id=?', [S.u.deviceId]);
  assert.ok(Math.abs(d.last_seen_at.getTime() - expectedLatest(S.recsA).t) <= 1000, `${d.last_seen_at.toISOString()}`);
  assert.equal((await eventsOf(S.u.profileId)).length, 0);
});

// ---------------------------------------------------------------------------------------------
// B) bileklik başka profile taşındıktan sonra profil bazlı okuma kapsamı
// ---------------------------------------------------------------------------------------------
add('B: taşınmış bileklik — profil kapsamları ayrışır; /me hepsini birleştirir; last_valid/summary profil bazlı', async () => {
  const u = S.u;
  const p2 = await newProfile(u, 'Taşınan');
  await move(u, p2);
  const recsB = timeline({ seed: 2002, endMs: Date.now() - 12 * 60e3, subMs: 77, segments: randomSegments(2002, 1800, { anomalies: false }), prefix: 'B' });
  const r = await sendBatch(api, u.token, p2, u.deviceId, recsB);
  for (const { res } of r) assert.equal(res.status, 200, res.text);
  // eski profile gönderim artık 409
  assert.equal((await api('/measurements/batch', { method: 'POST', token: u.token, body: { profile_id: u.profileId, device_id: u.deviceId, measurements: [toBatch(recsB[0].pkt, { ...recsB[0], sample_id: uniq('x') })] } })).status, 409);
  stats.packets += recsB.length;

  const pa = await pageAll(`/profiles/${u.profileId}/measurements`, u.token);
  const pb = await pageAll(`/profiles/${p2}/measurements`, u.token);
  assert.equal(pa.total, 10800, 'eski profil geçmişi değişmemeli'); assert.equal(pb.total, 1800);
  assert.ok(pa.out.every((m) => m.profile_id === String(u.profileId)) && pb.out.every((m) => m.profile_id === p2));
  assert.equal(new Set([...pa.out, ...pb.out].map((m) => m.id)).size, 12600);
  const all = await pageAll('/me/measurements', u.token);
  assert.equal(all.total, 12600);

  const la = await api(`/profiles/${u.profileId}/measurements/latest`, { token: u.token });
  const lb = await api(`/profiles/${p2}/measurements/latest`, { token: u.token });
  assert.equal(la.json.data.measurement.sample_id, expectedLatest(S.recsA).sample_id);
  assert.equal(lb.json.data.measurement.sample_id, expectedLatest(recsB).sample_id);
  assert.deepEqual(la.json.data.last_valid, expectedLastValid(S.recsA), 'eski profilin last_valid\'i yeni verilerden etkilenmemeli');
  assert.deepEqual(lb.json.data.last_valid, expectedLastValid(recsB));
  const lm = await api('/me/measurements/latest', { token: u.token });
  assert.equal(lm.json.data.measurement.sample_id, expectedLatest([...S.recsA, ...recsB]).sample_id, '/me en yeni ölçüm (tüm profiller)');

  const sa = await api(`/profiles/${u.profileId}/summary`, { token: u.token });
  const sb = await api(`/profiles/${p2}/summary`, { token: u.token });
  assert.equal(sa.json.data.latest_measurement.profile_id, String(u.profileId));
  assert.equal(sb.json.data.latest_measurement.profile_id, p2);
  assert.equal(sb.json.data.device.id, String(u.deviceId));
  assert.equal(sa.json.data.device, null, 'eski profilin özeti bilekliği göstermemeli (cihaz bilgisi profil kapsamında, §14.7)');
  // cihaz bazlı filtre taşınmadan etkilenmez, profil filtresiyle kesişir
  const x = await api(`/profiles/${p2}/measurements?device_id=${u.deviceId}&limit=1`, { token: u.token });
  assert.equal(x.json.data.pagination.total, 1800);
  // yabancı / geçersiz profil
  const other = await ownerWithDevice();
  assert.equal((await api(`/profiles/${other.profileId}/measurements`, { token: u.token })).status, 404);
  assert.equal((await api(`/profiles/${other.profileId}/measurements/latest`, { token: u.token })).status, 404);
  assert.equal((await api(`/profiles/${other.profileId}/summary`, { token: u.token })).status, 404);
  for (const bad of ['abc', '0', '-1', '1.5']) assert.equal((await api(`/profiles/${bad}/measurements`, { token: u.token })).status, 400, bad);
  assert.equal((await api('/profiles/999999999/measurements', { token: u.token })).status, 404);
  // ölçümü olmayan profil
  const p3 = await newProfile(u, 'Boş');
  const e1 = await api(`/profiles/${p3}/measurements/latest`, { token: u.token });
  assert.equal(e1.json.data.measurement, null); assert.deepEqual(e1.json.data.last_valid, { heart_rate_bpm: null, spo2_percent: null, gsr_change_pct: null });
  assert.deepEqual((await api(`/profiles/${p3}/measurements`, { token: u.token })).json.data.measurements, []);
  const e3 = await api(`/profiles/${p3}/summary`, { token: u.token });
  assert.equal(e3.json.data.latest_measurement, null); assert.equal(e3.json.data.device, null); assert.equal(e3.json.data.active_event_count, 0);
  // bileklik profilden ayrılınca geçmiş profil üzerinde kalır
  await api(`/profiles/${p2}/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  assert.equal((await api(`/profiles/${p2}/measurements?limit=1`, { token: u.token })).json.data.pagination.total, 1800);
  // profil silinince okuma 404
  await api(`/profiles/${p3}`, { method: 'DELETE', token: u.token });
  assert.equal((await api(`/profiles/${p3}/measurements`, { token: u.token })).status, 404);
});
add('B2: iki bileklik — /me/summary.device "en son görülen aktif cihaz"; başka kullanıcı verisi sızmaz', async () => {
  const u = await newPatient();
  const d2 = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: uniq('GB'), name: 'İkinci' } });
  const p2 = await newProfile(u, 'Diğer');
  await api(`/profiles/${p2}/devices`, { method: 'POST', token: u.token, body: { device_id: d2.json.data.device.id } });
  const r1 = timeline({ seed: 31, endMs: Date.now() - 30 * 60e3, segments: [{ kind: 'rest', secs: 20 }], prefix: 'D1' });
  const r2 = timeline({ seed: 32, endMs: Date.now() - 20 * 60e3, segments: [{ kind: 'rest', secs: 20 }], prefix: 'D2' });
  await sendBatch(api, u.token, u.profileId, u.deviceId, r1);
  await sendBatch(api, u.token, p2, d2.json.data.device.id, r2);
  const s = await api('/me/summary', { token: u.token });
  assert.equal(s.json.data.device.id, String(d2.json.data.device.id));
  assert.equal(s.json.data.latest_measurement.profile_id, p2);
  assert.equal((await api('/me/measurements', { token: u.token })).json.data.pagination.total, 40);
  const outsider = await register();
  assert.equal((await api('/me/measurements', { token: outsider.token })).json.data.pagination.total, 0);
  assert.equal((await api('/me/measurements/latest', { token: outsider.token })).json.data.measurement, null);
  const os = await api('/me/summary', { token: outsider.token });
  assert.equal(os.json.data.latest_measurement, null); assert.equal(os.json.data.device, null);
  assert.equal((await api(`/users/${u.id}/measurements`, { token: outsider.token })).status, 403);
  assert.equal((await api(`/users/${u.id}/summary`, { token: outsider.token })).status, 403);
  assert.equal((await api(`/users/${u.id}/measurements/latest`, { token: outsider.token })).status, 403);
});

// ---------------------------------------------------------------------------------------------
// C) geçmiş sorgusu: sayfalama / parametre uç durumları / eşit zaman damgası sıralaması
// ---------------------------------------------------------------------------------------------
add('C1: eşit measured_at → id DESC; sayfalar arası kayıp/çift yok', async () => {
  const u = await newPatient();
  const at = new Date(Date.now() - 30 * 60e3).toISOString();
  const items = Array.from({ length: 25 }, (_, i) => ({ sample_id: `TIE-${uniq('t')}-${i}`, measured_at: at, heart_rate: 60 + i, spo2: 97, gsr_change: 1, fall_candidate: 0, level: 0 }));
  const r = await api('/measurements/batch', { method: 'POST', token: u.token, body: { profile_id: u.profileId, device_id: u.deviceId, measurements: items } });
  assert.equal(r.json.data.saved_count, 25);
  const { out } = await pageAll('/me/measurements', u.token, 10);
  assert.equal(out.length, 25);
  assert.deepEqual(out.map((m) => m.sample_id), items.map((i) => i.sample_id).reverse(), 'eşit zamanda id DESC');
  const latest = await api('/me/measurements/latest', { token: u.token });
  assert.equal(latest.json.data.measurement.sample_id, items.at(-1).sample_id, 'eşitlikte en son kaydedilen (id büyük) latest');
  // last_valid eşit zamanda yine id DESC
  assert.equal(latest.json.data.last_valid.heart_rate_bpm.value, 84);
});
add('C2: sayfalama parametreleri — limit/page uç değerleri 5xx üretmez, sınır uygulanır', async () => {
  const u = S.u;
  const get = (q) => api(`/me/measurements?${q}`, { token: u.token });
  const lim = await get('limit=100'); assert.equal(lim.json.data.measurements.length, 100);
  const over = await get('limit=101');
  assert.equal(over.status, 200); assert.ok(over.json.data.measurements.length <= 100, 'limit en fazla 100');
  assert.equal(over.json.data.pagination.limit <= 100, true);
  assert.equal((await get('')).json.data.pagination.limit, 20, 'varsayılan limit 20');
  assert.equal((await get('')).json.data.pagination.page, 1);
  for (const q of ['limit=0', 'limit=-5', 'limit=abc', 'limit=', 'limit=1.9', 'page=0', 'page=-1', 'page=abc', 'page=', 'limit=1e2', 'limit[]=5', 'page[]=2', 'limit=5&limit=6']) {
    const r = await get(q);
    assert.ok(r.status < 500, `${q} → ${r.status} ${r.text.slice(0, 120)}`);
  }
  const far = await get('page=100000&limit=100');
  assert.equal(far.status, 200); assert.equal(far.json.data.measurements.length, 0); assert.equal(far.json.data.pagination.total, 12600);
  const bad = [];
  for (const huge of ['9007199254740993', '99999999999999999999', '1e18', '4611686018427387904', '92233720368547758']) {
    for (const base of ['/me/measurements', `/profiles/${u.profileId}/measurements`]) {
      const r = await api(`${base}?page=${huge}&limit=100`, { token: u.token });
      if (r.status >= 500) bad.push(`${base.slice(0, 14)} page=${huge} → ${r.status}`);
    }
  }
  assert.deepEqual(bad, [], '5xx olmamalı (olaylar ucu aynı girdiyi 400 ile karşılıyor: event.service.js isSafeInteger kontrolü)');
});
add('C3: geçersiz/çelişkili tarih filtreleri 400 (§4.3/§14.7: "geçersiz ise 400")', async () => {
  const u = S.u;
  const bads = ['start_date=abc', 'end_date=abc', 'start_date=2026-02-30T00:00:00Z', 'end_date=2026-04-31T23:59:59Z', 'start_date=2026-13-01T00:00:00Z', 'start_date=2026-12-01T25:00:00Z',
    'start_date=0', 'start_date=12', 'start_date=', 'end_date=', 'start_date=2026-12-03T10:00:00Z&end_date=2026-12-03T09:00:00Z', 'start_date=2026-02-30', 'device_id=abc', 'device_id=0', 'device_id=-1', 'device_id=1.5', 'device_id='];
  const bad = [];
  for (const q of bads) {
    for (const base of ['/me/measurements', `/profiles/${u.profileId}/measurements`]) {
      const r = await api(`${base}?${q}`, { token: u.token });
      if (r.status !== 400) bad.push(`${base.slice(0, 12)}?${q} → ${r.status}`);
    }
  }
  assert.deepEqual(bad, []);
});
add('C4: tarih filtresi zaman dilimsiz metin sunucu yerel saatine bağlı olmamalı (belirsiz giriş 400 olmalı veya UTC varsayılmalı)', async () => {
  const u = S.u;
  const tsec = S.recsA[3000].t - (S.recsA[3000].t % 1000);
  const f = (ms) => new Date(ms).toISOString().slice(0, 19); // ofsetsiz "YYYY-MM-DDTHH:mm:ss" (değer UTC)
  const r = await api(`/me/measurements?start_date=${f(tsec)}&end_date=${f(tsec + 10000)}&limit=1`, { token: u.token });
  // kabul edilirse UTC olarak yorumlanmalı (sözleşme: ISO 8601 UTC); sunucu yerel saatine göre kayarsa sayım yanlış olur
  if (r.status === 200) assert.equal(r.json.data.pagination.total, S.recsA.filter((x) => x.t >= tsec && x.t <= tsec + 10000).length, 'ofsetsiz tarih UTC değil, sunucu yerel saati olarak yorumlandı');
  else assert.equal(r.status, 400);
});

// ---------------------------------------------------------------------------------------------
// D) taze senaryo: eşik/level kuralları ve olay dönemleri (§7.2)
// ---------------------------------------------------------------------------------------------
const evDump = (evs) => evs.map((e) => `${e.id}:${e.event_type}:${e.severity}:${e.status}`).join(', ');

add('D1: taze 8 dk senaryo (dinlenme/taşikardi/hipoksi/düşme adayı/bradikardi) — olay dönemleri beklenenle birebir; fall_candidate olay açmaz', async () => {
  const u = await newPatient();
  S.d = u;
  const segs = [
    { kind: 'rest', secs: 60 }, { kind: 'tachy', secs: 40 }, { kind: 'rest', secs: 50 }, { kind: 'hypoxia', secs: 40 }, { kind: 'rest', secs: 40 },
    { kind: 'fall', secs: 25, fallAt: [0, 14] }, { kind: 'rest', secs: 40 }, { kind: 'brady', secs: 30 }, { kind: 'rest', secs: 40 }, { kind: 'walk', secs: 40 },
    { kind: 'tachy', secs: 25 }, { kind: 'rest', secs: 55 },
  ];
  const recs = timeline({ seed: 3003, endMs: Date.now() - 3000, subMs: 0, segments: segs, prefix: 'E' });
  S.recsD = recs;
  const total = segs.reduce((a, b) => a + b.secs, 0);
  assert.ok(total <= 540);
  // kronolojik gönderim, 30'luk gruplar, iki uç dönüşümlü
  const parts = chunk(recs, 30);
  for (const [i, part] of parts.entries()) {
    const res = i % 2 ? await sendBatch(api, u.token, u.profileId, u.deviceId, part) : await sendLegacy(api, u.token, u.deviceId, part);
    for (const x of res) assert.equal(x.res.status, 200, x.res.text);
  }
  stats.packets += recs.length;
  const expAll = expectedEpisodes(recs);
  // v1.16: fall_candidate olay açmaz; simülatörün düşme dönemleri yalnız aday paketlerdir → beklenen fall olayı yok
  const exp = { ...expAll, fall: [] };
  const evs = await eventsOf(u.profileId);
  const bad = [];
  for (const type of ['high_heart_rate', 'low_heart_rate', 'low_spo2', 'fall']) {
    const mine = evs.filter((e) => e.event_type === type);
    const want = exp[type] || [];
    if (mine.length !== want.length) { bad.push(`${type}: beklenen ${want.length} dönem, gerçek ${mine.length} olay [${evDump(mine)}]`); continue; }
    want.forEach((w, i) => {
      const e = mine[i];
      if (e.severity !== w.maxSeverity) bad.push(`${type}#${i}: severity ${e.severity} != ${w.maxSeverity}`);
      if (Math.abs(e.detected_at.getTime() - w.startT) > 1) bad.push(`${type}#${i}: detected_at ${e.detected_at.toISOString()} != ${new Date(w.startT).toISOString()}`);
      if (e.last_detected_at && Math.abs(e.last_detected_at.getTime() - w.lastT) > 1) bad.push(`${type}#${i}: last_detected_at ${e.last_detected_at.toISOString()} != ${new Date(w.lastT).toISOString()}`);
      const cleared = w.endT !== null;
      if (cleared !== (e.condition_cleared_at !== null)) bad.push(`${type}#${i}: condition_cleared_at ${e.condition_cleared_at} (beklenen ${cleared ? 'dolu' : 'null'})`);
      if (cleared && Math.abs(e.condition_cleared_at.getTime() - w.endT) > 1) bad.push(`${type}#${i}: cleared ${e.condition_cleared_at.toISOString()} != ${new Date(w.endT).toISOString()}`);
      const st = w.maxSeverity === 'warning' && cleared ? 'resolved' : 'pending';
      if (e.status !== st) bad.push(`${type}#${i}: status ${e.status} != ${st}`);
      if (String(e.profile_id) !== String(u.profileId) || String(e.device_id) !== String(u.deviceId)) bad.push(`${type}#${i}: profil/cihaz`);
      if (e.is_test) bad.push(`${type}#${i}: is_test`);
    });
  }
  const types = new Set(evs.map((e) => e.event_type));
  for (const t of types) if (!['high_heart_rate', 'low_heart_rate', 'low_spo2', 'fall'].includes(t)) bad.push(`beklenmeyen olay türü ${t}`);
  console.log(`      (dönemler: ${Object.entries(exp).map(([k, v]) => `${k}=${v.length}`).join(', ')}; olay: ${evs.length})`);
  assert.deepEqual(bad, []);
  assert.ok(Object.values(exp).every((v) => Array.isArray(v)) && (exp.high_heart_rate?.length ?? 0) >= 2 && (exp.low_spo2?.length ?? 0) >= 1 && (expAll.fall?.length ?? 0) >= 2, 'senaryo beklenen olayları içermeli (fall_candidate dönemleri olay açmaz)');
});
add('D2: tüm taze paketler yeniden gönderilince (iki uçtan) olay/ölçüm sayısı değişmez; olaylar tekrarlanmaz', async () => {
  const u = S.d;
  const before = await eventsOf(u.profileId);
  const mBefore = (await dbRows(u.deviceId)).length;
  for (const send of [() => sendLegacy(api, u.token, u.deviceId, S.recsD), () => sendBatch(api, u.token, u.profileId, u.deviceId, S.recsD)]) {
    for (const { res } of await send()) { assert.equal(res.status, 200, res.text); assert.ok(res.json.data.results.every((x) => x.status === 'duplicate')); }
  }
  const after = await eventsOf(u.profileId);
  assert.equal((await dbRows(u.deviceId)).length, mBefore);
  assert.equal(after.length, before.length);
  assert.deepEqual(after.map((e) => [e.id, e.severity, e.status, e.last_detected_at?.getTime(), e.condition_cleared_at?.getTime()]), before.map((e) => [e.id, e.severity, e.status, e.last_detected_at?.getTime(), e.condition_cleared_at?.getTime()]));
});
add('D3: eski/sırasız gözlemler mevcut koşulu değiştirmez (yeni olay yok, temizleme yok)', async () => {
  const u = S.d;
  const before = await eventsOf(u.profileId);
  const lastT = S.recsD.at(-1).t;
  // (a) son gözlemden eski (ama taze) anormal paketler: yeni dönem açmamalı
  const old = [90, 150, 200].map((s, i) => ({ sample_id: uniq(`OLD${i}`), measured_at: new Date(lastT - (100 + i) * 1000).toISOString(), heart_rate: 150, spo2: 85, gsr_change: 5, fall_candidate: 1, level: 2, activity_code: 'rest', config_version: 1 }));
  const r = await api('/measurements/batch', { method: 'POST', token: u.token, body: { profile_id: u.profileId, device_id: u.deviceId, measurements: old } });
  assert.equal(r.json.data.saved_count, 3, 'geçmişe kaydedilir');
  // (b) 10 dk'dan eski anormal paketler: yalnız saklanır
  const stale = Array.from({ length: 3 }, (_, i) => ({ sample_id: uniq(`ST${i}`), measured_at: new Date(Date.now() - 20 * 60e3 - i * 1000).toISOString(), heart_rate: 40, spo2: 80, gsr_change: 5, fall_candidate: 1, level: 2, activity_code: 'rest', config_version: 1 }));
  const r2 = await api('/measurements/batch', { method: 'POST', token: u.token, body: { profile_id: u.profileId, device_id: u.deviceId, measurements: stale } });
  assert.equal(r2.json.data.saved_count, 3);
  const after = await eventsOf(u.profileId);
  assert.equal(after.length, before.length, `yeni olay açılmamalı: ${evDump(after.slice(before.length))}`);
  assert.deepEqual(after.map((e) => [e.id, e.severity, e.status, e.condition_cleared_at?.getTime()]), before.map((e) => [e.id, e.severity, e.status, e.condition_cleared_at?.getTime()]));
});
add('D4: açık uyarı varken 10 dk\'dan eski normal paket koşulu temizlemez; araya giren eski taze normal paket temizlemez; yeni normal temizler', async () => {
  const u = await newPatient();
  const mk = (ms, o = {}) => ({ sample_id: uniq('W'), measured_at: new Date(Date.now() + ms).toISOString(), heart_rate: 75, spo2: 98, gsr_change: 3, fall_candidate: 0, level: 0, activity_code: 'rest', config_version: 1, ...o });
  const send = async (items) => (await api('/measurements/batch', { method: 'POST', token: u.token, body: { profile_id: u.profileId, device_id: u.deviceId, measurements: items } })).json.data;
  await send([mk(-30e3, { heart_rate: 110, level: 1 })]);
  let evs = await eventsOf(u.profileId);
  assert.equal(evs.length, 1); assert.equal(evs[0].event_type, 'high_heart_rate'); assert.equal(evs[0].severity, 'warning'); assert.equal(evs[0].status, 'pending');
  await send([mk(-20 * 60e3)]); // 20 dk önceki normal
  await send([mk(-5 * 60e3)]); // son gözlemden eski normal (taze)
  evs = await eventsOf(u.profileId);
  assert.equal(evs[0].condition_cleared_at, null, 'eski normal ölçüm temizlememeli'); assert.equal(evs[0].status, 'pending');
  await send([mk(-10e3, { heart_rate: null, spo2: null, gsr_change: null })]); // null/geçersiz normal sayılmaz
  evs = await eventsOf(u.profileId);
  assert.equal(evs[0].condition_cleared_at, null, 'geçersiz sensör koşulu temizlememeli'); assert.equal(evs[0].status, 'pending');
  await send([mk(-5e3)]);
  evs = await eventsOf(u.profileId);
  assert.equal(evs.length, 1); assert.ok(evs[0].condition_cleared_at); assert.equal(evs[0].status, 'resolved');
});
add('D5: warning → critical aynı olay kimliğinde yükselir; kritik olay normal değerle iptal edilmez ama dönem kapanır, sonraki anormal paket yeni olay açar', async () => {
  const u = await newPatient();
  const mk = (ms, o = {}) => ({ sample_id: uniq('P'), measured_at: new Date(Date.now() + ms).toISOString(), heart_rate: 75, spo2: 98, gsr_change: 3, fall_candidate: 0, level: 0, activity_code: 'rest', config_version: 1, ...o });
  const send = (items) => api('/measurements/batch', { method: 'POST', token: u.token, body: { profile_id: u.profileId, device_id: u.deviceId, measurements: items } });
  await send([mk(-50e3, { heart_rate: 125, level: 1 }), mk(-49e3, { heart_rate: 126, level: 1 })]);
  let evs = await eventsOf(u.profileId);
  assert.equal(evs.length, 1); assert.equal(evs[0].severity, 'warning');
  const id0 = evs[0].id;
  await send([mk(-48e3, { heart_rate: 127, level: 2 })]);
  evs = await eventsOf(u.profileId);
  assert.equal(evs.length, 1); assert.equal(evs[0].id, id0); assert.equal(evs[0].severity, 'critical');
  assert.equal(evs[0].status, 'pending'); assert.ok(evs[0].deadline_at, 'kritik olay geri sayım deadline\'ı taşımalı');
  assert.equal(evs[0].countdown_seconds > 0 || evs[0].status === 'escalated', true);
  await send([mk(-45e3, { heart_rate: 72 })]);
  evs = await eventsOf(u.profileId);
  assert.equal(evs[0].status, 'pending', 'kritik alarm sensörle iptal edilmez'); assert.ok(evs[0].condition_cleared_at);
  await send([mk(-30e3, { heart_rate: 130, level: 2 })]);
  evs = await eventsOf(u.profileId);
  assert.equal(evs.length, 2, 'yeni dönem yeni olay'); assert.equal(evs[1].severity, 'critical');
  // kritik → level 1 gelen paket kritiği düşürmez
  await send([mk(-29e3, { heart_rate: 130, level: 1 })]);
  evs = await eventsOf(u.profileId);
  assert.equal(evs.length, 2); assert.equal(evs[1].severity, 'critical');
  // active_event_count: pending/escalated ve is_test=false
  const sm = await api(`/profiles/${u.profileId}/summary`, { token: u.token });
  assert.equal(sm.json.data.active_event_count, 2);
  assert.equal((await api('/me/summary', { token: u.token })).json.data.active_event_count, 2);
});

// Level/eşik matrisi: her satır [ad, paket, beklenen {tür: şiddet}]
const MATRIX = [
  ['hr 100 (=warn_high) level0 → warning', { hr: 100 }, { high_heart_rate: 'warning' }],
  ['hr 99 → olay yok', { hr: 99 }, {}],
  ['hr 130 level0 → warning (level kritik için şart)', { hr: 130, level: 0 }, { high_heart_rate: 'warning' }],
  ['hr 130 level1 → warning', { hr: 130, level: 1 }, { high_heart_rate: 'warning' }],
  ['hr 130 level2 → critical', { hr: 130, level: 2 }, { high_heart_rate: 'critical' }],
  ['hr 120 (=crit_high) level2 → critical', { hr: 120, level: 2 }, { high_heart_rate: 'critical' }],
  ['hr 119.99 level2 → warning', { hr: 119.99, level: 2 }, { high_heart_rate: 'warning' }],
  ['hr 80 level2 → olay yok (level tek başına olay üretmez)', { hr: 80, level: 2 }, {}],
  ['hr 59 → low warning', { hr: 59 }, { low_heart_rate: 'warning' }],
  ['hr 60 (=warn_low) → olay yok (kesin <)', { hr: 60 }, {}],
  ['hr 49 level2 → low critical', { hr: 49, level: 2 }, { low_heart_rate: 'critical' }],
  ['hr 49 level1 → low warning', { hr: 49, level: 1 }, { low_heart_rate: 'warning' }],
  ['hr 50 (=crit_low) level2 → warning (kesin <)', { hr: 50, level: 2 }, { low_heart_rate: 'warning' }],
  ['hr 30 level2 → low critical', { hr: 30, level: 2 }, { low_heart_rate: 'critical' }],
  ['spo2 95 (=warn) → warning (≤)', { spo2: 95 }, { low_spo2: 'warning' }],
  ['spo2 96 → olay yok', { spo2: 96 }, {}],
  ['spo2 91 (=crit) level2 → critical (≤)', { spo2: 91, level: 2 }, { low_spo2: 'critical' }],
  ['spo2 91 level1 → warning', { spo2: 91, level: 1 }, { low_spo2: 'warning' }],
  ['spo2 92 level2 → warning', { spo2: 92, level: 2 }, { low_spo2: 'warning' }],
  ['spo2 0 level2 → critical', { spo2: 0, level: 2 }, { low_spo2: 'critical' }],
  ['hr 130 + spo2 90 level2 → ikisi de critical', { hr: 130, spo2: 90, level: 2 }, { high_heart_rate: 'critical', low_spo2: 'critical' }],
  ['hr 105 + spo2 94 level1 → ikisi de warning', { hr: 105, spo2: 94, level: 1 }, { high_heart_rate: 'warning', low_spo2: 'warning' }],
  ['hr null (geçersiz) level2 → olay yok', { hr: null, level: 2 }, {}],
  ['hr null + spo2 80 level2 → yalnız low_spo2 critical', { hr: null, spo2: 80, level: 2 }, { low_spo2: 'critical' }],
  ['gsr 900 level1 → GSR olay üretmez', { gsr: 900, level: 1 }, {}],
  ['level2 + tüm değerler normal → olay yok', { hr: 70, spo2: 98, level: 2 }, {}],
  ['fall_candidate=1 → olay açmaz (v1.16)', { fall: 1 }, {}],
  ['fall_candidate=1 + fall_detected=0 → olay açmaz (v1.16)', { fall: 1, fall_detected: 0 }, {}],
  ['fall_detected=1 (candidate 0) → fall critical', { fall: 0, fall_detected: 1 }, { fall: 'critical' }],
  ['fall_detected=true + candidate=true → fall critical', { fall: 1, fall_detected: true }, { fall: 'critical' }],
  ['hr 140 level2 + fall_candidate=1 → yalnız hr critical (aday olay açmaz)', { hr: 140, level: 2, fall: 1 }, { high_heart_rate: 'critical' }],
];
add(`D6: eşik/level matrisi (${MATRIX.length} satır, iki uç dönüşümlü) — beklenen olay seti birebir`, async () => {
  const u = await newPatient();
  let k = 0;
  const t0 = Date.now() - 8 * 60e3;
  const normal = () => ({ hr: 75, spo2: 98, gsr: 3, fall: 0, level: 0 });
  const send = async (pkt, i, ms) => {
    const meta = { sample_id: uniq('M'), measured_at: new Date(ms).toISOString(), activity_code: 'rest', config_version: 1 };
    const full = { ...normal(), ...pkt };
    if (i % 2) {
      const it = { sample_id: meta.sample_id, measured_at: meta.measured_at, activity_code: 'rest', config_version: 1, heart_rate: full.hr, spo2: full.spo2, gsr_change: full.gsr, fall_candidate: full.fall, level: full.level };
      if (pkt.fall_detected !== undefined) it.fall_detected = pkt.fall_detected;
      const r = await api('/measurements/batch', { method: 'POST', token: u.token, body: { profile_id: u.profileId, device_id: u.deviceId, measurements: [it] } });
      assert.equal(r.json.data.saved_count, 1, r.text);
    } else {
      const it = { sample_id: meta.sample_id, measured_at: meta.measured_at, activity_code: 'rest', config_version: 1, heart_rate_bpm: full.hr, heart_rate_valid: full.hr !== null, spo2_percent: full.spo2, spo2_valid: full.spo2 !== null, gsr_change_pct: full.gsr, gsr_baseline_valid: full.gsr !== null, fall_candidate: full.fall === 1, severity_level: full.level };
      if (pkt.fall_detected !== undefined) it.fall_detected = Boolean(pkt.fall_detected);
      const r = await api(`/me/devices/${u.deviceId}/measurements`, { method: 'POST', token: u.token, body: { measurements: [it] } });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.data.created_count, 1, r.text);
    }
  };
  const bad = [];
  for (const [name, pkt, want] of MATRIX) {
    const lastId = (await pool.query('SELECT COALESCE(MAX(id),0) m FROM events WHERE profile_id=?', [u.profileId]))[0][0].m;
    await send(normal(), k, t0 + (k * 2) * 1000); // sıfırlama: geçerli normal gözlem tüm koşulları kapatır
    await send(pkt, k + 1, t0 + (k * 2 + 1) * 1000);
    k += 1;
    const evs = (await pool.query('SELECT event_type, severity FROM events WHERE profile_id=? AND id>? ORDER BY id', [u.profileId, lastId]))[0];
    const got = Object.fromEntries(evs.map((e) => [e.event_type, e.severity]));
    if (JSON.stringify(Object.entries(got).sort()) !== JSON.stringify(Object.entries(want).sort())) bad.push(`${name}: beklenen ${JSON.stringify(want)}, gerçek ${JSON.stringify(got)}`);
  }
  assert.deepEqual(bad, []);
});
add('D7: eşikler kapalı (is_enabled=false) → fizyolojik olay yok; fall_candidate olay açmaz, fall_detected critical açar', async () => {
  const u = await ownerWithDevice(); // eşikler varsayılan: kapalı
  const th = await api(`/profiles/${u.profileId}/thresholds`, { token: u.token });
  assert.equal(th.json.data.is_enabled, false);
  const r = await api('/measurements/batch', { method: 'POST', token: u.token, body: { profile_id: u.profileId, device_id: u.deviceId, measurements: [
    { sample_id: uniq('K'), measured_at: iso(-3000), heart_rate: 200, spo2: 70, gsr_change: 5, fall_candidate: 1, level: 2 },
  ] } });
  assert.equal(r.json.data.saved_count, 1);
  assert.deepEqual((await eventsOf(u.profileId)).map((e) => `${e.event_type}:${e.severity}`), [], 'aday olay açmaz');
  const r2 = await api('/measurements/batch', { method: 'POST', token: u.token, body: { profile_id: u.profileId, device_id: u.deviceId, measurements: [
    { sample_id: uniq('K'), measured_at: iso(-2000), heart_rate: 200, spo2: 70, gsr_change: 5, fall_candidate: 1, fall_detected: true, level: 2 },
  ] } });
  assert.equal(r2.json.data.saved_count, 1);
  const evs = await eventsOf(u.profileId);
  assert.deepEqual(evs.map((e) => `${e.event_type}:${e.severity}`), ['fall:critical']);
});
add('D8: safe_fall_test aktivitesi → olaylar is_test=true; active_event_count test olaylarını saymaz', async () => {
  const u = await newPatient();
  const r = await api('/measurements/batch', { method: 'POST', token: u.token, body: { profile_id: u.profileId, device_id: u.deviceId, measurements: [
    { sample_id: uniq('T'), measured_at: iso(-3000), heart_rate: 75, spo2: 98, gsr_change: 5, fall_candidate: 1, fall_detected: true, level: 1, activity_code: 'safe_fall_test' },
  ] } });
  assert.equal(r.json.data.saved_count, 1);
  const evs = await eventsOf(u.profileId);
  assert.equal(evs.length, 1); assert.equal(Boolean(evs[0].is_test), true); assert.equal(evs[0].event_type, 'fall');
  assert.equal((await api(`/profiles/${u.profileId}/summary`, { token: u.token })).json.data.active_event_count, 0);
});
add('D9: fall_candidate paketleri olay açmaz; ~8 ardışık fall_detected=true → tek olay; false→true yükselen kenar yeni olay; olay ölçümle ve profille bağlı', async () => {
  const u = await newPatient();
  const recs = timeline({ seed: 4004, endMs: Date.now() - 2000, segments: [{ kind: 'rest', secs: 20 }, { kind: 'fall', secs: 30, fallAt: [0, 20] }, { kind: 'rest', secs: 10 }], prefix: 'F' });
  const falls = recs.filter((r) => r.pkt.fall === 1).length;
  assert.equal(falls, 16, 'simülatör: 2 × 8 paket');
  for (const part of chunk(recs, 20)) assert.equal((await sendBatch(api, u.token, u.profileId, u.deviceId, part))[0].res.status, 200);
  assert.deepEqual((await eventsOf(u.profileId)).filter((e) => e.event_type === 'fall'), [], 'v1.16: fall_candidate olay açmaz');
  // fall_detected=true paketleri (aynı iki düşme dönemi, taze zamanlarla)
  const u2 = await newPatient();
  const base = Date.now() - 60e3;
  const items = Array.from({ length: 40 }, (_, i) => ({ sample_id: uniq('FD'), measured_at: new Date(base + i * 1000).toISOString(), heart_rate: 75, spo2: 98, gsr_change: 3, fall_candidate: 0, level: 0, activity_code: 'slow_walk', config_version: 1, fall_detected: (i >= 5 && i < 13) || (i >= 25 && i < 33) }));
  const res = await api('/measurements/batch', { method: 'POST', token: u2.token, body: { profile_id: u2.profileId, device_id: u2.deviceId, measurements: items } });
  assert.equal(res.json.data.saved_count, 40, res.text);
  const evs = (await eventsOf(u2.profileId)).filter((e) => e.event_type === 'fall');
  assert.equal(evs.length, 2, evDump(evs));
  assert.ok(evs.every((e) => e.severity === 'critical'));
  assert.equal(evs[0].detected_at.getTime(), base + 5000);
  const [[m]] = await pool.query('SELECT sample_id, profile_id FROM measurements WHERE id=?', [evs[0].measurement_id]);
  assert.equal(m.sample_id, items[5].sample_id, 'olay ilk kaynak ölçüme bağlanır');
  assert.equal(String(m.profile_id), String(u2.profileId));
});
add('D10: profilsiz (atanmamış) bileklik — legacy fall_detected ölçümünde olay profile_id=null; sahibinin eski hesap eşiği kapalıysa fizyolojik olay yok', async () => {
  const u = await register();
  const d = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: uniq('GB'), name: 'X' } });
  const did = d.json.data.device.id;
  const s = { sample_id: uniq('NP'), measured_at: iso(-2000), activity_code: 'rest', config_version: 1, heart_rate_bpm: 75, heart_rate_valid: true, spo2_percent: 98, spo2_valid: true, gsr_change_pct: 3, gsr_baseline_valid: true, fall_candidate: true, fall_detected: true, severity_level: 1 };
  const r = await api(`/me/devices/${did}/measurements`, { method: 'POST', token: u.token, body: { measurements: [s] } });
  assert.equal(r.status, 200, r.text);
  const [evs] = await pool.query('SELECT event_type, severity, profile_id FROM events WHERE device_id=?', [did]);
  assert.deepEqual(evs.map((e) => [e.event_type, e.severity, e.profile_id]), [['fall', 'critical', null]]);
});

// ---------------------------------------------------------------------------------------------
// E) uzun koşu: 2 saat daha (7200 paket) yalnız toplu uçla, 100'lük gruplar — hız/bütünlük
// ---------------------------------------------------------------------------------------------
add('E: 2 saatlik ek akış (7200 paket, yalnız /measurements/batch) — sayılar ve latest tutarlı', async () => {
  const u = await newPatient();
  const recs = timeline({ seed: 7007, endMs: Date.now() - 11 * 60e3, subMs: 500, segments: randomSegments(7007, 7200), prefix: 'L' });
  const res = await sendBatch(api, u.token, u.profileId, u.deviceId, recs);
  stats.packets += recs.length; stats.requests += res.length;
  assert.equal(res.reduce((n, { res: r }) => n + r.json.data.saved_count, 0), 7200);
  assert.equal(res.every(({ res: r }) => r.json.data.failed_count === 0 && r.json.data.duplicate_count === 0), true);
  const l = await api('/me/measurements/latest', { token: u.token });
  assert.equal(l.json.data.measurement.sample_id, expectedLatest(recs).sample_id);
  assert.deepEqual(l.json.data.last_valid, expectedLastValid(recs));
  assert.equal((await eventsOf(u.profileId)).length, 0, '11 dk öncesi veri (>10 dk) olay açmamalı');
});

await runSuite('ölçüm simülasyon/okuma/olay', cases);
console.log(`\nSentetik veri: ${stats.packets} paket, ~${stats.requests} gönderim isteği (A: 10800, B: 1800, D: ~480+, E: 7200 vb.)`);
