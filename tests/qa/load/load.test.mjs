// Yük testi: sentetik veri üretimi + yazma verimi + okuma uçları gecikmesi (p50/p95) + EXPLAIN/okunan satır analizi.
// Çalıştırma: bash tests/qa/reset-db.sh qa_load_test && QA_DB=qa_load_test node tests/qa/load/load.test.mjs
// Ortam: QA_SCALE_ROWS=300000 (varsayılan) heavy cihaza SQL ile ek ölçüm basar ve okuma ölçümünü tekrarlar. 0 = kapalı.
// Not: sunucu ve istemci aynı Node sürecinde; MySQL paylaşımlıdır (diğer QA ajanları) → gecikmeler gürültülü olabilir.
import { api, start, stop, runSuite, q, qOne, assert, pctl, retries, pool as appPool } from './lib.mjs';
import { generate, pool as runPool, CFG } from './synthetic.mjs';
import { readScope } from '../../../src/services/read-scope.js';
import { notificationVisibility } from '../../../src/services/notification.policy.js';

const SCALE_ROWS = Number(process.env.QA_SCALE_ROWS ?? 300000);
const READ_N = Number(process.env.QA_READ_N || 240);
const READ_CONC = Math.min(Number(process.env.QA_READ_CONC || 10), 20);
// SLO eşikleri (ms, p95). Gürültülü ortamda QA_SLO_X ile gevşetilebilir.
const X = Number(process.env.QA_SLO_X || 1);
const SLO = { latest: 100, history_first: 150, history_last: 250, summary: 150, events: 100, conn_events: 250, notifications: 150 };

let G; // üretilen veri
const report = { reads: [], explain: [], scale: [] };

const reads = (cohort) => {
  const hv = cohort.filter((c) => c.heavy);
  return [
    ['GET /me/measurements/latest', 'latest', (c) => `/me/measurements/latest`],
    ['GET /profiles/:id/measurements/latest', 'latest', (c) => `/profiles/${c.profiles[0].profileId}/measurements/latest`],
    ['GET /me/measurements?limit=100 (ilk sayfa)', 'history_first', (c) => `/me/measurements?limit=100&page=1`],
    ['GET /me/measurements?limit=100 (son sayfa)', 'history_last', (c) => `/me/measurements?limit=100&page=${c.__lastPageUser}`],
    ['GET /profiles/:id/measurements (ilk sayfa)', 'history_first', (c) => `/profiles/${c.profiles[0].profileId}/measurements?limit=100&page=1`],
    ['GET /profiles/:id/measurements (son sayfa)', 'history_last', (c) => `/profiles/${c.profiles[0].profileId}/measurements?limit=100&page=${c.__lastPageProfile}`],
    ['GET /me/measurements (son 24s tarih aralığı)', 'history_first', (c) => `/me/measurements?limit=100&start_date=${encodeURIComponent(new Date(Date.now() - 86400000).toISOString())}`],
    ['GET /me/summary', 'summary', () => `/me/summary`],
    ['GET /profiles/:id/summary', 'summary', (c) => `/profiles/${c.profiles[0].profileId}/summary`],
    ['GET /me/events', 'events', () => `/me/events?limit=50`],
    ['GET /profiles/:id/events', 'events', (c) => `/profiles/${c.profiles[0].profileId}/events?limit=50`],
    ['GET /me/devices/:id/connection-events (ilk sayfa)', 'conn_events', (c) => `/me/devices/${c.profiles[0].deviceId}/connection-events?limit=50&page=1`],
    ['GET /me/devices/:id/connection-events (son sayfa)', 'conn_events', (c) => `/me/devices/${c.profiles[0].deviceId}/connection-events?limit=50&page=${c.__lastPageConn}`],
    ['GET /me/devices/:id/status', 'conn_events', (c) => `/me/devices/${c.profiles[0].deviceId}/status`],
    ['GET /me/notifications', 'notifications', () => `/me/notifications?limit=50`],
  ].map(([name, slo, path]) => ({ name, slo, path, heavyOnly: false }));
};

const measureReads = async (label, targets) => {
  const out = [];
  for (const r of reads(G.cohort)) {
    const lat = [], st = {};
    const jobs = Array.from({ length: READ_N }, (_, i) => targets[i % targets.length]);
    const t0 = Date.now();
    await runPool(jobs, READ_CONC, async (c) => {
      const s = process.hrtime.bigint();
      const res = await api(r.path(c), { token: c.token });
      lat.push(Number(process.hrtime.bigint() - s) / 1e6);
      st[res.status] = (st[res.status] || 0) + 1;
    });
    out.push({ label, name: r.name, slo: r.slo, n: lat.length, p50: pctl(lat, 50), p95: pctl(lat, 95), max: Math.max(...lat), status: st, rps: lat.length / ((Date.now() - t0) / 1000) });
  }
  return out;
};

const fmt = (rows) => rows.map((r) => `      ${r.name.padEnd(56)} n=${String(r.n).padStart(3)} p50=${r.p50.toFixed(1).padStart(7)}ms p95=${r.p95.toFixed(1).padStart(7)}ms max=${r.max.toFixed(0).padStart(5)}ms ${JSON.stringify(r.status)}`).join('\n');

const cases = [];
const add = (t, f) => cases.push([t, f]);

add('L1 sentetik veri üretimi: 20 kullanıcı/40 profil/40 bileklik, ≥20.000 ölçüm, yazma verimi', async () => {
  G = await generate((m) => console.log(m));
  const w = G.write;
  console.log(`      YAZMA: ${w.batches} paket, ${w.items} öğe, ${w.saved} kaydedildi, ${w.duplicate} tekrar, ${w.failed} hatalı | ${w.wallSec.toFixed(1)} sn | ${w.savedPerSec.toFixed(0)} ölçüm/sn (öğe/sn ${w.itemsPerSec.toFixed(0)}) | paket p50=${w.batchP50}ms p95=${w.batchP95}ms max=${w.batchMax}ms | HTTP ${JSON.stringify(w.http)} | kurulum sırasında 409 (kilitlenme) yeniden denemeleri=${JSON.stringify(retries.by)}`);
  assert.deepEqual(w.http, { 200: w.batches }, 'tüm paketler 200 dönmeli');
  assert.equal(w.saved, w.expectedSaved); assert.equal(w.duplicate, w.expectedDup); assert.equal(w.failed, w.expectedFail);
  const [{ n }] = await q('SELECT COUNT(*) n FROM measurements');
  assert.equal(Number(n), w.expectedSaved, 'DB satır sayısı kaydedilen ölçümle eşleşmeli');
  assert.ok(Number(n) >= 20000 - 200, `≥20.000 ölçüm hedefi: ${n}`);
  const c = await qOne('SELECT (SELECT COUNT(*) FROM users) u, (SELECT COUNT(*) FROM profiles) p, (SELECT COUNT(*) FROM devices) d, (SELECT COUNT(*) FROM events) e, (SELECT COUNT(*) FROM device_connection_events) ce, (SELECT COUNT(*) FROM notifications) nt');
  console.log(`      VERİ: ${JSON.stringify(c)}`);
  assert.equal(Number(c.u), CFG.users); assert.equal(Number(c.p), CFG.users * 2); assert.equal(Number(c.d), CFG.users * 2);
  assert.ok(Number(c.e) > 0 && Number(c.ce) > 0);
});

add('L2 okuma uçları (ilk ölçek ~20k): tüm istekler 200; p50/p95 raporlanır', async () => {
  for (const c of G.cohort) {
    const h = await api('/me/measurements?limit=100', { token: c.token }); c.__lastPageUser = h.json.data.pagination.total_pages;
    const p = await api(`/profiles/${c.profiles[0].profileId}/measurements?limit=100`, { token: c.token }); c.__lastPageProfile = p.json.data.pagination.total_pages;
    const e = await api(`/me/devices/${c.profiles[0].deviceId}/connection-events?limit=50`, { token: c.token }); c.__lastPageConn = e.json.data.pagination.total_pages;
  }
  const all = await measureReads('tüm kullanıcılar', G.cohort);
  const heavy = await measureReads('ağır kullanıcılar', G.cohort.filter((c) => c.heavy));
  report.reads = [...all, ...heavy];
  console.log('    -- tüm kullanıcılar (20 kullanıcı, %70 ölçüm 4 kullanıcıda) --\n' + fmt(all));
  console.log('    -- yalnız ağır kullanıcılar (4 kullanıcı × ~3.500 ölçüm) --\n' + fmt(heavy));
  for (const r of report.reads) assert.deepEqual(Object.keys(r.status), ['200'], `${r.name}: ${JSON.stringify(r.status)}`);
});

for (const key of Object.keys(SLO)) {
  add(`L3 SLO (ilk ölçek): ${key} uçlarının p95 < ${SLO[key] * X} ms (ağır kullanıcılar)`, async () => {
    const bad = report.reads.filter((r) => r.label === 'ağır kullanıcılar' && r.slo === key && r.p95 > SLO[key] * X);
    assert.equal(bad.length, 0, bad.map((b) => `${b.name} p95=${b.p95.toFixed(0)}ms`).join('; '));
  });
}

// ---------------------------------------------------------------- EXPLAIN + okunan satır
const explainOne = async (conn, name, sql, params, returned) => {
  const [plan] = await conn.query(`EXPLAIN ${sql}`, params);
  await conn.query('FLUSH STATUS').catch(() => {});
  const readRows = async () => Number((await conn.query("SHOW SESSION STATUS LIKE 'Innodb_rows_read'"))[0][0].Value);
  const before = await readRows();
  const [rows] = await conn.query(sql, params);
  const after = await readRows();
  const row = {
    name,
    returned: Array.isArray(rows) ? rows.length : 0,
    innodbRowsRead: after - before,
    plan: plan.map((p) => `${p.table}:${p.type}:${p.key ?? '-'}:rows=${p.rows}${p.Extra ? ':' + p.Extra.replace(/\s+/g, ' ') : ''}`),
  };
  report.explain.push(row);
  return row;
};

const runExplains = async (tag) => {
  const hv = G.cohort[0];
  const pid = hv.profiles[0].profileId, did = hv.profiles[0].deviceId, uid = hv.id;
  const conn = await appPool.getConnection();
  const out = [];
  try {
    const userScope = readScope(uid, { viewerId: uid });
    const profScope = readScope(uid, { profileId: pid, viewerId: uid });
    const evUser = readScope(uid, { viewerId: uid }, { owner: 'e.user_id', profile: 'e.profile_id' });
    const evProf = readScope(uid, { profileId: pid, viewerId: uid }, { owner: 'e.user_id', profile: 'e.profile_id' });
    const nv = notificationVisibility(uid);
    const Q = [
      ['latest (kullanıcı kapsamı)', `SELECT m.* FROM measurements m JOIN devices d ON m.device_id = d.id WHERE ${userScope.sql} ORDER BY m.measured_at DESC, m.id DESC LIMIT 1`, userScope.params],
      ['latest (profil kapsamı)', `SELECT m.* FROM measurements m JOIN devices d ON m.device_id = d.id WHERE ${profScope.sql} ORDER BY m.measured_at DESC, m.id DESC LIMIT 1`, profScope.params],
      ['last_valid heart_rate (kullanıcı)', `SELECT m.heart_rate_bpm AS value, m.measured_at FROM measurements m JOIN devices d ON m.device_id = d.id WHERE ${userScope.sql} AND m.heart_rate_valid = TRUE AND m.heart_rate_bpm IS NOT NULL ORDER BY m.measured_at DESC, m.id DESC LIMIT 1`, userScope.params],
      ['history COUNT (kullanıcı)', `SELECT COUNT(*) AS total FROM measurements m JOIN devices d ON m.device_id = d.id WHERE ${userScope.sql}`, userScope.params],
      ['history sayfa 1 (kullanıcı)', `SELECT m.* FROM measurements m JOIN devices d ON m.device_id = d.id WHERE ${userScope.sql} ORDER BY m.measured_at DESC, m.id DESC LIMIT 100 OFFSET 0`, userScope.params],
      ['history son sayfa (kullanıcı)', `SELECT m.* FROM measurements m JOIN devices d ON m.device_id = d.id WHERE ${userScope.sql} ORDER BY m.measured_at DESC, m.id DESC LIMIT 100 OFFSET ${Math.max(0, (hv.__lastPageUser - 1) * 100)}`, userScope.params],
      ['history COUNT (profil)', `SELECT COUNT(*) AS total FROM measurements m JOIN devices d ON m.device_id = d.id WHERE ${profScope.sql}`, profScope.params],
      ['history sayfa 1 (profil)', `SELECT m.* FROM measurements m JOIN devices d ON m.device_id = d.id WHERE ${profScope.sql} ORDER BY m.measured_at DESC, m.id DESC LIMIT 100 OFFSET 0`, profScope.params],
      ['history son sayfa (profil)', `SELECT m.* FROM measurements m JOIN devices d ON m.device_id = d.id WHERE ${profScope.sql} ORDER BY m.measured_at DESC, m.id DESC LIMIT 100 OFFSET ${Math.max(0, (hv.__lastPageProfile - 1) * 100)}`, profScope.params],
      ['history tarih aralığı son 24s (kullanıcı)', `SELECT m.* FROM measurements m JOIN devices d ON m.device_id = d.id WHERE ${userScope.sql} AND m.measured_at >= ? ORDER BY m.measured_at DESC, m.id DESC LIMIT 100`, [...userScope.params, new Date(Date.now() - 86400000)]],
      ['summary: açık olay sayısı (kullanıcı)', `SELECT COUNT(*) AS active_count FROM events e WHERE ${evUser.sql} AND is_test = FALSE AND status IN ('pending', 'escalated')`, evUser.params],
      ['summary: açık olay sayısı (profil)', `SELECT COUNT(*) AS active_count FROM events e WHERE ${evProf.sql} AND is_test = FALSE AND status IN ('pending', 'escalated')`, evProf.params],
      ['events list (kullanıcı)', `SELECT e.* FROM events e WHERE ${evUser.sql} ORDER BY detected_at DESC,id DESC LIMIT 50 OFFSET 0`, evUser.params],
      ['events list (profil)', `SELECT e.* FROM events e WHERE ${evProf.sql} ORDER BY detected_at DESC,id DESC LIMIT 50 OFFSET 0`, evProf.params],
      ['events list status filtreli (kullanıcı)', `SELECT e.* FROM events e WHERE ${evUser.sql} AND e.status = 'resolved' ORDER BY detected_at DESC,id DESC LIMIT 50`, evUser.params],
      ['connection-events özet+sayfa (pencere fonksiyonu)', `SELECT x.* FROM (SELECT c.*, LAG(c.event_type) OVER w AS prev_type, LAG(c.occurred_at) OVER w AS prev_at FROM device_connection_events c WHERE c.device_id = ? WINDOW w AS (ORDER BY c.occurred_at, c.id)) x ORDER BY x.occurred_at DESC, x.id DESC LIMIT 50 OFFSET 0`, [did]],
      ['notifications list', `SELECT n.*,e.profile_id FROM notifications n JOIN events e ON e.id=n.event_id WHERE ${nv.sql} ORDER BY n.id DESC LIMIT 50 OFFSET 0`, nv.params],
      ['access incoming (viewer)', `SELECT * FROM access_permissions WHERE viewer_id = ? ORDER BY created_at DESC, id DESC`, [uid]],
      ['event worker: süresi dolan kritik olaylar', `SELECT id, user_id, profile_id, is_test FROM events WHERE status = 'pending' AND severity = 'critical' AND deadline_at <= UTC_TIMESTAMP(3) ORDER BY deadline_at ASC, id ASC LIMIT 20`, []],
      ['push worker: kuyruk taraması', `SELECT id,recipient_user_id FROM notifications WHERE channel='push' AND dedup_slot=1 AND status IN ('queued','sending') AND (next_attempt_at IS NULL OR next_attempt_at<=UTC_TIMESTAMP(3)) ORDER BY id LIMIT 20`, []],
      ['batch yazma: sample_id aranması', `SELECT * FROM measurements WHERE device_id = ? AND sample_id = ? LIMIT 1`, [did, 'x']],
    ];
    for (const [name, sql, params] of Q) out.push(await explainOne(conn, name, sql, params));
  } finally { conn.release(); }
  console.log(`    -- EXPLAIN / Innodb_rows_read (${tag}; ağır kullanıcı #0) --`);
  for (const r of out) console.log(`      ${r.name.padEnd(52)} döner=${String(r.returned).padStart(4)} okunan=${String(r.innodbRowsRead).padStart(7)} | ${r.plan.join(' || ')}`);
  return out;
};

add('L4 EXPLAIN: sorgu planları ve okunan satır sayıları (ilk ölçek)', async () => {
  report.explainBase = await runExplains('ilk ölçek');
});

add('L5 EXPLAIN: sayfa/özet sorguları sonuç kadar satır okumalı (okunan ≤ 20×döner+2000 → tam tarama yok)', async () => {
  // latest/last_valid satırları eski JOIN biçimidir (bilgi): v1.15'te servis bunları newestRow ile sabit profil/bileklik
  // indeksi ters taramasıyla çalıştırır; gerçek gecikmeleri L7 API üzerinden ölçer. Geçmiş (history) hâlâ açık iş.
  const bad = report.explainBase.filter((r) => /history|connection|events list|summary/.test(r.name) && !/COUNT|özet\+sayfa|summary/.test(r.name) && r.innodbRowsRead > Math.max(2000, 20 * Math.max(r.returned, 1)));
  assert.equal(bad.length, 0, bad.map((b) => `${b.name}: döner=${b.returned}, okunan=${b.innodbRowsRead}`).join('; '));
});

// ---------------------------------------------------------------- ölçek büyütme
add(`L6 ölçek büyütme: ağır cihaza SQL ile +${SCALE_ROWS} ölçüm; okuma gecikmeleri ve plan tekrar ölçülür`, async () => {
  if (!SCALE_ROWS) return;
  const hv = G.cohort[0];
  const did = hv.profiles[0].deviceId, pid = hv.profiles[0].profileId;
  const conn = await appPool.getConnection();
  const t0 = Date.now();
  try {
    await conn.query('SET SESSION cte_max_recursion_depth = 1000000');
    const CH = 100000;
    for (let off = 0; off < SCALE_ROWS; off += CH) {
      const n = Math.min(CH, SCALE_ROWS - off);
      await conn.query(
        `INSERT INTO measurements (device_id, profile_id, sample_id, measured_at, received_at, activity_code, config_version, heart_rate_bpm, heart_rate_valid, spo2_percent, spo2_valid, gsr_change_pct, gsr_valid, gsr_baseline_valid, fall_candidate, severity_level)
         WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < ?)
         SELECT ?, ?, CONCAT('scale-', ? + n), TIMESTAMP(UTC_TIMESTAMP(3) - INTERVAL 30 DAY - INTERVAL (? + n) SECOND), TIMESTAMP(UTC_TIMESTAMP(3) - INTERVAL 30 DAY - INTERVAL (? + n) SECOND), 'rest', 2, 60 + (n % 40), TRUE, 95 + (n % 5), TRUE, (n % 300) / 10, TRUE, TRUE, FALSE, 0 FROM s`,
        [n, did, pid, off, off, off]
      );
    }
  } finally { conn.release(); }
  console.log(`      +${SCALE_ROWS} satır eklendi (${((Date.now() - t0) / 1000).toFixed(1)} sn, SQL ile; received_at=measured_at)`);
  await q('ANALYZE TABLE measurements');
  for (const c of G.cohort) {
    const h = await api('/me/measurements?limit=100', { token: c.token }); c.__lastPageUser = h.json.data.pagination.total_pages;
    const p = await api(`/profiles/${c.profiles[0].profileId}/measurements?limit=100`, { token: c.token }); c.__lastPageProfile = p.json.data.pagination.total_pages;
  }
  const heavy1 = G.cohort.slice(0, 1); // ölçek verisi yalnız kullanıcı #0'ın ilk cihazında
  report.scale = await measureReads('ölçek: kullanıcı #0 (~' + Math.round(SCALE_ROWS / 1000) + 'k ölçüm)', heavy1);
  console.log(`    -- ölçek sonrası, yalnız kullanıcı #0 (${hv.profiles[0].profileId} profilinde ~${SCALE_ROWS + 3500} ölçüm) --\n` + fmt(report.scale));
  report.explainScale = await runExplains('ölçek büyütme sonrası');
  for (const r of report.scale) assert.deepEqual(Object.keys(r.status), ['200'], `${r.name}: ${JSON.stringify(r.status)}`);
});

add('L7 SLO (ölçek sonrası): ilk sayfa/latest/summary p95 < 300 ms, son sayfa < 1000 ms, connection-events < 500 ms', async () => {
  if (!SCALE_ROWS) return;
  const lim = (r) => (/son sayfa/.test(r.name) ? 1000 : /connection|status/.test(r.name) ? 500 : 300) * X;
  const bad = report.scale.filter((r) => r.p95 > lim(r));
  assert.equal(bad.length, 0, bad.map((b) => `${b.name} p95=${b.p95.toFixed(0)}ms`).join('; '));
});

await runSuite('load', cases);
