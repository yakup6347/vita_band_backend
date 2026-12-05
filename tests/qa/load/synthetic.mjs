// Seed'li sentetik veri üreticisi (API üzerinden; gerçek kullanıcı akışını taklit eder).
//   20 kullanıcı, 40 profil, 40 bileklik, ≥20.000 ölçüm (100'lük paketler, 16 paralel), sunucu/telefon olayları, bağlantı olayları.
// Tek başına: QA_DB=qa_load_test node tests/qa/load/synthetic.mjs     (load.test.mjs bunu içe aktarır)
import {
  api, apiRetry, registerRetry as register, start, stop, prng, addProfile, addDevice, thresholdBody, pctl, assert, uniq,
} from './lib.mjs';

export const CFG = {
  users: Number(process.env.QA_USERS || 20),
  profilesPerUser: 2,
  totalMeasurements: Number(process.env.QA_MEASUREMENTS || 20000),
  heavyUsers: 4, // ölçümlerin ~%70'i bu kullanıcılarda (çarpık dağılım)
  concurrency: Number(process.env.QA_CONCURRENCY || 16), // ≤ 20 (paylaşımlı sunucu)
  seed: Number(process.env.QA_SEED || 20261203),
  connEventsHeavy: 1500,
  connEventsLight: 60,
};

const ACTIVITIES = ['rest', 'slow_walk', 'fast_walk', 'sit_stand', 'carry_swing', 'stairs'];

// Havuz: işçi sayısı kadar eşzamanlı çalıştırır
export const pool = async (items, limit, worker) => {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await worker(items[i], i);
    }
  }));
  return out;
};

const normal = (rnd, mean, sd) => {
  let u = 0, v = 0;
  while (u === 0) u = rnd();
  while (v === 0) v = rnd();
  return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

export const generate = async (log = console.log) => {
  const rnd = prng(CFG.seed);
  const t0 = Date.now();
  const cohort = [];

  // ---- 1. kullanıcılar, profiller, bilekliker, eşikler (profil başına 1 bileklik)
  await pool(Array.from({ length: CFG.users }), 5, async (_, ui) => {
    const u = await register({ name: `Yük Kullanıcı ${ui}` });
    const profiles = [];
    for (let k = 0; k < CFG.profilesPerUser; k++) {
      const pid = await addProfile(u.token, `Profil${ui}_${k}`);
      const did = await addDevice(u.token, `Bileklik ${ui}_${k}`);
      const as = await apiRetry('POST /profiles/:id/devices', `/profiles/${pid}/devices`, { method: 'POST', token: u.token, body: { device_id: did } });
      assert.equal(as.status, 201, as.text);
      const th = await apiRetry('PUT /profiles/:id/thresholds', `/profiles/${pid}/thresholds`, { method: 'PUT', token: u.token, body: thresholdBody(0, 0) });
      assert.equal(th.status, 200, th.text);
      profiles.push({ profileId: pid, deviceId: did });
    }
    cohort[ui] = { ...u, ui, heavy: ui < CFG.heavyUsers, profiles };
  });
  log(`  kurulum: ${CFG.users} kullanıcı, ${CFG.users * CFG.profilesPerUser} profil/bileklik (${((Date.now() - t0) / 1000).toFixed(1)} sn)`);

  // ---- 2. ölçüm paketleri
  const heavyShare = 0.7;
  const perDevice = cohort.flatMap((c) => c.profiles.map((p) => ({ c, p, quota: 0 })));
  const heavyDevs = perDevice.filter((d) => d.c.heavy);
  const lightDevs = perDevice.filter((d) => !d.c.heavy);
  const heavyTotal = Math.round(CFG.totalMeasurements * heavyShare);
  heavyDevs.forEach((d) => (d.quota = Math.floor(heavyTotal / heavyDevs.length)));
  lightDevs.forEach((d) => (d.quota = Math.floor((CFG.totalMeasurements - heavyTotal) / lightDevs.length)));

  const now = Date.now();
  const WINDOW_MS = 6 * 86400000; // 7 gün sınırının içinde
  const batches = [];
  let expectedSaved = 0, expectedDup = 0, expectedFail = 0;
  for (const d of perDevice) {
    const n = d.quota;
    const step = (WINDOW_MS - 15 * 60000) / n;
    const items = [];
    for (let i = 0; i < n; i++) {
      const recent = i >= n - 12; // son 12 örnek son ~9 dakikada: sunucu olay üretimi
      const at = recent ? now - (n - i) * 40000 : now - WINDOW_MS + i * step;
      const isNullHr = rnd() < 0.03;
      let hr = Math.max(40, Math.min(180, Math.round(normal(rnd, 74, 8))));
      let level = 0, fall = 0;
      if (recent) {
        if (i === n - 8) { hr = 128; level = 2; }      // kritik yüksek nabız → olay
        else if (i === n - 5) { hr = 118; level = 1; } // uyarı
        else if (i === n - 3) fall = 1;                // düşme adayı → uyarı olayı
      }
      items.push({
        sample_id: `${d.p.deviceId}-${i}-${Math.floor(rnd() * 1e6).toString(36)}`,
        measured_at: new Date(at).toISOString(),
        heart_rate: isNullHr ? null : hr,
        spo2: rnd() < 0.04 ? null : Math.min(100, Math.round(normal(rnd, 97, 1.2) * 10) / 10), // tek çekim, 100'e kırpılır
        gsr_change: rnd() < 0.05 ? null : Math.round(rnd() * 400) / 10,
        fall_candidate: fall,
        level,
        activity_code: ACTIVITIES[Math.floor(rnd() * ACTIVITIES.length)],
        config_version: 2,
      });
    }
    for (let off = 0, bi = 0; off < items.length; off += 100, bi++) {
      let slice = items.slice(off, off + 100);
      let dup = 0, fail = 0;
      if (slice.length === 100) {
        if (bi % 5 === 1) { slice = [...slice.slice(0, 99), { ...slice[0] }]; dup = 1; }          // tekrar gönderim
        if (bi % 5 === 3) { slice = [...slice.slice(0, 99), { ...slice[98], sample_id: uniq('bad'), heart_rate: -1 }]; fail = 1; } // geçersiz öğe
      }
      expectedSaved += slice.length - dup - fail; expectedDup += dup; expectedFail += fail;
      batches.push({ d, slice });
    }
  }
  // Kullanıcı kilidi yüzünden aynı kullanıcının paketleri seri işlenir; paketleri kullanıcılar arasında dağıt (karıştır)
  for (let i = batches.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [batches[i], batches[j]] = [batches[j], batches[i]]; }
  // Cihaz içinde zaman sırası korunmasın diye sorun yok (ölçümler bağımsız); yine de son 12 örnek en geç gelsin
  batches.sort((a, b) => (a.slice.some((x) => x.level === 2 || x.fall_candidate === 1) ? 1 : 0) - (b.slice.some((x) => x.level === 2 || x.fall_candidate === 1) ? 1 : 0));

  const lat = [];
  const agg = { saved: 0, duplicate: 0, failed: 0, http: {} };
  const w0 = Date.now();
  await pool(batches, CFG.concurrency, async ({ d, slice }) => {
    const s = Date.now();
    const r = await api('/measurements/batch', { method: 'POST', token: d.c.token, body: { profile_id: d.p.profileId, device_id: d.p.deviceId, measurements: slice } });
    lat.push(Date.now() - s);
    agg.http[r.status] = (agg.http[r.status] || 0) + 1;
    if (r.status === 200) {
      agg.saved += r.json.data.saved_count; agg.duplicate += r.json.data.duplicate_count; agg.failed += r.json.data.failed_count;
      if (process.env.QA_DEBUG) for (const x of r.json.data.results.filter((y) => y.status === 'failed')) console.log('FAILED', JSON.stringify(x).slice(0, 300));
    }
  });
  const wallMs = Date.now() - w0;
  const write = {
    batches: batches.length,
    items: batches.reduce((a, b) => a + b.slice.length, 0),
    saved: agg.saved, duplicate: agg.duplicate, failed: agg.failed, http: agg.http,
    expectedSaved, expectedDup, expectedFail,
    wallSec: wallMs / 1000,
    savedPerSec: agg.saved / (wallMs / 1000),
    itemsPerSec: batches.reduce((a, b) => a + b.slice.length, 0) / (wallMs / 1000),
    batchP50: pctl(lat, 50), batchP95: pctl(lat, 95), batchMax: Math.max(...lat),
  };
  log(`  ölçümler: ${write.saved} kaydedildi, ${write.duplicate} tekrar, ${write.failed} hatalı; ${write.wallSec.toFixed(1)} sn, ${write.savedPerSec.toFixed(0)} ölçüm/sn`);

  // ---- 3. telefon olayları (fall / manual_sos) ve çözümleme
  let phoneEvents = 0;
  await pool(cohort, 8, async (c) => {
    for (const [k, p] of c.profiles.entries()) {
      for (let e = 0; e < 3; e++) {
        const type = e === 2 ? 'manual_sos' : 'fall';
        const r = await api(`/me/devices/${p.deviceId}/events`, { method: 'POST', token: c.token, body: { event_key: uniq('ev'), event_type: type, detected_at: new Date(Date.now() - 1000 * (e + 1)).toISOString(), activity_code: ACTIVITIES[(k + e) % ACTIVITIES.length] } });
        if (r.status === 201) {
          phoneEvents++;
          if (e === 0 || (e === 2 && k === 0)) await api(`/me/events/${r.json.data.event.id}`, { method: 'PUT', token: c.token, body: { action: e === 0 ? 'cancel' : 'resolve' } });
        }
      }
    }
  });

  // ---- 4. bağlantı olayları (ağır cihazlarda binlerce)
  const connTotal = { saved: 0 };
  const connJobs = [];
  for (const c of cohort) for (const p of c.profiles) connJobs.push({ c, p, n: c.heavy ? CFG.connEventsHeavy : CFG.connEventsLight });
  const c0 = Date.now();
  await pool(connJobs, 8, async ({ c, p, n }) => {
    const base = Date.now() - 5 * 86400000;
    for (let off = 0; off < n; off += 50) {
      const evs = [];
      for (let i = off; i < Math.min(n, off + 50); i++) {
        const connected = i % 2 === 0;
        evs.push({ event_id: uniq('ce'), event_type: connected ? 'connected' : 'disconnected', occurred_at: new Date(base + i * Math.floor((5 * 86400000 - 3600000) / n)).toISOString(), ...(connected ? {} : { reason: ['link_lost', 'bluetooth_off', 'user_requested', 'device_terminated'][i % 4] }) });
      }
      const r = await api(`/me/devices/${p.deviceId}/status`, { method: 'POST', token: c.token, body: { battery_level: 80, connection_events: evs } });
      if (r.status === 200) connTotal.saved += r.json.data.connection_events.saved_count;
    }
  });
  log(`  bağlantı olayları: ${connTotal.saved} (${((Date.now() - c0) / 1000).toFixed(1)} sn); telefon olayları: ${phoneEvents}`);
  return { cohort, write, connEvents: connTotal.saved, phoneEvents, setupSec: (Date.now() - t0) / 1000 };
};

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()) && process.argv[1].endsWith('synthetic.mjs')) {
  await start();
  const res = await generate();
  console.log(JSON.stringify({ ...res, cohort: undefined }, null, 2));
  await stop();
}
