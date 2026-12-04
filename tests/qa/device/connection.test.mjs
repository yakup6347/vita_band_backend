// Bileklik bağlantı durumu (endpoint.md §3.14): POST/GET status, connection-events.
import assert from 'node:assert/strict';
import { runSuite, ownerWithDevice, sample, iso } from '../harness.mjs';
import { api, mkProfile, mkDevice, pair, register, sql, uniq, listDevices, transfer, post, status, events, evt } from './fixtures.mjs';

const cases = [];
const t = (n, f) => cases.push([n, f]);
const conn = async (o) => (await status(o, o.deviceId)).json.data.device.connection;
const dbEvents = (o) => sql('SELECT * FROM device_connection_events WHERE device_id=? ORDER BY id', [o.deviceId]);

t('boş gövde: yalnız canlılık; last_status_at ve last_seen_at tazelenir, ble unknown kalır, olay yok', async () => {
  const o = await ownerWithDevice();
  const r = await post(o, o.deviceId, {});
  assert.equal(r.status, 200, r.text);
  const d = r.json.data;
  assert.equal(d.device.connection.ble_status, 'unknown'); assert.ok(d.device.connection.last_status_at); assert.ok(d.device.last_seen_at);
  assert.equal(d.device.is_connected, true);
  assert.deepEqual(d.connection_events, { saved_count: 0, duplicate_count: 0, conflict_count: 0, results: [] });
  assert.equal(typeof d.config_up_to_date, 'boolean');
  assert.equal((await dbEvents(o)).length, 0);
  assert.equal(d.device.connection.transfer_status, 'none');
});

t('yanıt şekli: kesinti + yeniden bağlanma; sonuçlar saved + connection_event_id; durum connected', async () => {
  const o = await ownerWithDevice();
  const e1 = evt('disconnected', -120000, { platform_code: 8 }); const e2 = evt('connected', -1000);
  const r = await post(o, o.deviceId, { battery_level: 87, firmware_version: '1.0.1', active_activity_code: 'slow_walk', connection_events: [e1, e2] });
  assert.equal(r.status, 200, r.text);
  const ce = r.json.data.connection_events;
  assert.equal(ce.saved_count, 2);
  assert.deepEqual(ce.results.map((x) => [x.event_id, x.status]), [[e1.event_id, 'saved'], [e2.event_id, 'saved']]);
  assert.ok(ce.results.every((x) => /^\d+$/.test(x.connection_event_id)));
  const c = r.json.data.device.connection;
  assert.equal(c.ble_status, 'connected'); assert.equal(c.last_disconnect_reason, 'link_lost'); assert.equal(c.last_disconnect_unexpected, true);
  assert.equal(c.ble_state_changed_at, e2.occurred_at); assert.equal(c.last_ble_connected_at, e2.occurred_at); assert.equal(c.last_ble_disconnected_at, e1.occurred_at);
  assert.equal(r.json.data.device.battery_level, 87); assert.equal(r.json.data.device.firmware_version, '1.0.1');
  const rows = await dbEvents(o);
  assert.equal(String(rows[0].profile_id), o.profileId, 'olay atandığı profille saklanır');
  assert.equal(Number(rows[0].platform_code), 8);
});

t('GET status: şekil, last_24h sayaçları (yalnız son 24 sa içindeki kesintiler, beklenmedik ayrımı)', async () => {
  const o = await ownerWithDevice();
  await post(o, o.deviceId, { connection_events: [
    evt('disconnected', -3 * 3600000, { reason: 'user_requested' }),
    evt('connected', -3 * 3600000 + 1000),
    evt('disconnected', -2 * 3600000, { reason: 'bluetooth_off' }),
    evt('connected', -2 * 3600000 + 1000),
    evt('disconnected', -1 * 3600000, { reason: 'link_lost' }),
    evt('disconnected', -30 * 3600000, { reason: 'unknown' }), // 24 saatten eski
    evt('disconnected', -25 * 3600000, { reason: 'unknown' }),
  ] });
  const r = await status(o, o.deviceId);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json.data).sort(), ['config_up_to_date', 'device', 'last_24h']);
  assert.deepEqual(r.json.data.last_24h, { disconnect_count: 3, unexpected_disconnect_count: 2 });
});

t('is_unexpected: user_requested false; diğer tüm nedenler true', async () => {
  const o = await ownerWithDevice();
  const reasons = ['user_requested', 'bluetooth_off', 'link_lost', 'device_terminated', 'app_terminated', 'unknown'];
  const evs = reasons.map((rs, i) => evt('disconnected', -60000 + i * 1000, { reason: rs }));
  assert.equal((await post(o, o.deviceId, { connection_events: evs })).status, 200);
  const l = (await events(o, o.deviceId)).json.data.events;
  for (const e of l) assert.equal(e.is_unexpected, e.reason !== 'user_requested', e.reason);
  const un = (await events(o, o.deviceId, '?unexpected=true')).json.data;
  assert.equal(un.events.length, 5); assert.equal(un.summary.unexpected_disconnect_count, 5);
  const ex = (await events(o, o.deviceId, '?unexpected=false')).json.data;
  assert.equal(ex.events.length, 1); assert.equal(ex.events[0].reason, 'user_requested');
  const c = await conn(o);
  assert.equal(c.last_disconnect_reason, 'unknown'); assert.equal(c.last_disconnect_unexpected, true);
});

t('idempotency: aynı event_id aynı içerik -> duplicate (yeni satır yok); farklı içerik -> conflict + error; HTTP 200; diğerleri kaydedilir', async () => {
  const o = await ownerWithDevice();
  const e = evt('disconnected', -50000, { platform_code: 19 });
  const first = await post(o, o.deviceId, { connection_events: [e] });
  const dup = await post(o, o.deviceId, { connection_events: [e] });
  assert.equal(dup.status, 200);
  assert.equal(dup.json.data.connection_events.duplicate_count, 1);
  assert.equal(dup.json.data.connection_events.results[0].status, 'duplicate');
  assert.equal(dup.json.data.connection_events.results[0].connection_event_id, first.json.data.connection_events.results[0].connection_event_id);
  const variants = [{ event_type: 'connected', reason: undefined }, { occurred_at: iso(-40000) }, { reason: 'unknown' }, { platform_code: 20 }, { platform_code: null }];
  const fresh = evt('connected', -30000);
  for (const v of variants) {
    const r = await post(o, o.deviceId, { connection_events: [{ ...e, ...v }, fresh] });
    assert.equal(r.status, 200, r.text);
    const ce = r.json.data.connection_events;
    assert.equal(ce.results[0].status, 'conflict', JSON.stringify(v));
    assert.ok(ce.results[0].error, 'conflict error alanı');
    assert.equal(ce.conflict_count, 1);
  }
  assert.equal((await dbEvents(o)).length, 2, 'e + fresh; conflict yeni satır açmaz');
  // kaydedilen orijinal değişmedi
  const row = (await dbEvents(o))[0];
  assert.equal(row.event_type, 'disconnected'); assert.equal(row.reason, 'link_lost'); assert.equal(Number(row.platform_code), 19);
});

t('conflict veya duplicate sonrası aynı event_id\'li platform_code null vs yok eşdeğer (duplicate)', async () => {
  const o = await ownerWithDevice();
  const e = evt('connected', -50000);
  await post(o, o.deviceId, { connection_events: [e] });
  const r = await post(o, o.deviceId, { connection_events: [{ ...e, platform_code: null, reason: null }] });
  assert.equal(r.json.data.connection_events.results[0].status, 'duplicate');
});

t('event_id cihaz başına tekil: aynı id başka cihazda/başka hesapta serbest', async () => {
  const a = await ownerWithDevice(); const b = await ownerWithDevice();
  const e = evt('connected', -5000, { event_id: 'shared-event-1' });
  assert.equal((await post(a, a.deviceId, { connection_events: [e] })).json.data.connection_events.saved_count, 1);
  assert.equal((await post(b, b.deviceId, { connection_events: [e] })).json.data.connection_events.saved_count, 1);
  const d2 = await mkDevice(a);
  await pair(a, (await mkProfile(a, 'Q')).id, { device_id: d2.id });
  assert.equal((await post(a, d2.id, { connection_events: [e] })).json.data.connection_events.saved_count, 1);
});

t('doğrulama atomik: herhangi bir geçersiz öğe -> 422, pil/firmware dahil hiçbir şey yazılmaz', async () => {
  const o = await ownerWithDevice();
  await post(o, o.deviceId, { battery_level: 10 });
  const before = await dbEvents(o);
  const good = evt('connected', -1000);
  const bads = [
    { ...evt('disconnected', -1000), reason: undefined },
    { ...evt('disconnected', -1000), reason: 'weird' },
    { ...evt('connected', -1000), reason: 'link_lost' },
    { ...evt('connected', -1000), event_type: 'reconnected' },
    { ...evt('connected', -1000), event_id: '' },
    { ...evt('connected', -1000), event_id: 'a'.repeat(65) },
    { ...evt('connected', -1000), event_id: 'has space' },
    { ...evt('connected', -1000), event_id: 'türkçe-ş' },
    { ...evt('connected', -1000), event_id: 123 },
    { ...evt('connected', -1000), event_id: undefined },
    { ...evt('connected', -1000), occurred_at: 'yesterday' },
    { ...evt('connected', -1000), occurred_at: undefined },
    { ...evt('connected', -1000), occurred_at: 1700000000000 },
    { ...evt('connected', 6 * 60000) },
    { ...evt('connected', -8 * 24 * 3600000) },
    { ...evt('connected', -1000), platform_code: 2147483648 },
    { ...evt('connected', -1000), platform_code: -2147483649 },
    { ...evt('connected', -1000), platform_code: 1.5 },
    { ...evt('connected', -1000), platform_code: '8' },
    'string', null, [], 5,
  ];
  for (const bad of bads) {
    const r = await post(o, o.deviceId, { battery_level: 99, firmware_version: '9.9.9', connection_events: [good, bad] });
    assert.equal(r.status, 422, JSON.stringify(bad) + ' -> ' + r.status + ' ' + r.text);
  }
  assert.equal((await dbEvents(o)).length, before.length);
  const c = (await listDevices(o))[0];
  assert.equal(c.battery_level, 10); assert.notEqual(c.firmware_version, '9.9.9');
  assert.equal((await post(o, o.deviceId, { connection_events: 'x' })).status, 422);
  assert.equal((await post(o, o.deviceId, { connection_events: {} })).status, 422);
  assert.equal((await post(o, o.deviceId, { connection_events: null })).status, 422);
});

t('aynı istekte tekrar eden event_id 422 ve hiçbiri yazılmaz', async () => {
  const o = await ownerWithDevice();
  const e = evt('connected', -1000);
  assert.equal((await post(o, o.deviceId, { connection_events: [e, { ...e }] })).status, 422);
  assert.equal((await dbEvents(o)).length, 0);
});

t('50 olay sınırı: 50 kabul, 51 -> 422 (hiçbiri yazılmaz); boş dizi serbest', async () => {
  const o = await ownerWithDevice();
  const mk = (n) => Array.from({ length: n }, (_, i) => evt(i % 2 ? 'connected' : 'disconnected', -100000 + i * 1000));
  const r51 = await post(o, o.deviceId, { connection_events: mk(51) });
  assert.equal(r51.status, 422);
  assert.equal((await dbEvents(o)).length, 0);
  const r50 = await post(o, o.deviceId, { connection_events: mk(50) });
  assert.equal(r50.status, 200, r50.text);
  assert.equal(r50.json.data.connection_events.saved_count, 50);
  assert.equal((await post(o, o.deviceId, { connection_events: [] })).status, 200);
});

t('zaman sınırları: +4 dk ve -6.9 gün kabul', async () => {
  const o = await ownerWithDevice();
  const r = await post(o, o.deviceId, { connection_events: [evt('connected', 4 * 60000), evt('disconnected', -6.9 * 24 * 3600000)] });
  assert.equal(r.status, 200, r.text);
});

t('event_id sınırları: 1 ve 64 karakter kabul; yazdırılabilir ASCII', async () => {
  const o = await ownerWithDevice();
  const r = await post(o, o.deviceId, { connection_events: [evt('connected', -3000, { event_id: 'x' }), evt('disconnected', -2000, { event_id: 'E'.repeat(64) }), evt('connected', -1000, { event_id: '~!@#$%^&*()' })] });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.data.connection_events.saved_count, 3);
});

t('event_id başında/sonunda boşluk "boşluksuz ASCII" kuralını ihlal eder -> 422 (kırpılıp kabul edilmemeli)', async () => {
  const o = await ownerWithDevice();
  const r = await post(o, o.deviceId, { connection_events: [evt('connected', -1000, { event_id: ' abc ' })] });
  assert.equal(r.status, 422, r.text);
});

t('sıra bağımsızlığı: geç gelen eski bağlantı olayı güncel durumu ezmez, günlüğe yazılır', async () => {
  const o = await ownerWithDevice();
  const newer = evt('disconnected', -10000, { reason: 'bluetooth_off' });
  await post(o, o.deviceId, { connection_events: [newer] });
  const older = evt('connected', -300000);
  const r = await post(o, o.deviceId, { connection_events: [older] });
  assert.equal(r.json.data.connection_events.saved_count, 1);
  const c = await conn(o);
  assert.equal(c.ble_status, 'disconnected'); assert.equal(c.ble_state_changed_at, newer.occurred_at);
  assert.equal(c.last_ble_disconnected_at, newer.occurred_at); assert.equal(c.last_disconnect_reason, 'bluetooth_off');
  assert.equal(c.last_ble_connected_at, older.occurred_at, 'son bağlantı zamanı MAX(connected)');
  assert.equal((await dbEvents(o)).length, 2);
});

t('sıra bağımsızlığı: geç gelen eski kesinti son kesinti bilgisini ezmez; geç gelen eski kesinti son connected sonrası ise durumu değiştirir', async () => {
  const o = await ownerWithDevice();
  await post(o, o.deviceId, { connection_events: [evt('disconnected', -100000, { reason: 'link_lost' }), evt('connected', -20000)] });
  await post(o, o.deviceId, { connection_events: [evt('disconnected', -500000, { reason: 'unknown' })] });
  let c = await conn(o);
  assert.equal(c.ble_status, 'connected'); assert.equal(c.last_disconnect_reason, 'link_lost');
  await post(o, o.deviceId, { connection_events: [evt('disconnected', -5000, { reason: 'device_terminated' })] });
  c = await conn(o);
  assert.equal(c.ble_status, 'disconnected'); assert.equal(c.last_disconnect_reason, 'device_terminated');
});

t('aynı istekte karışık sırada olaylar: durum occurred_at\'e göre en yeni olaydan türetilir', async () => {
  const o = await ownerWithDevice();
  const evs = [evt('connected', -1000), evt('disconnected', -50000), evt('connected', -90000), evt('disconnected', -70000)];
  await post(o, o.deviceId, { connection_events: evs });
  const c = await conn(o);
  assert.equal(c.ble_status, 'connected'); assert.equal(c.ble_state_changed_at, evs[0].occurred_at);
  assert.equal(c.last_ble_disconnected_at, evs[1].occurred_at);
  const l = (await events(o, o.deviceId)).json.data.events;
  assert.deepEqual(l.map((e) => e.occurred_at), evs.map((e) => e.occurred_at).sort().reverse());
});

t('eşit occurred_at: sonradan gelen (daha büyük id) kazanır, 500 yok', async () => {
  const o = await ownerWithDevice();
  const at = iso(-5000);
  await post(o, o.deviceId, { connection_events: [{ event_id: 'a1', event_type: 'connected', occurred_at: at }] });
  await post(o, o.deviceId, { connection_events: [{ event_id: 'a2', event_type: 'disconnected', occurred_at: at, reason: 'link_lost' }] });
  assert.equal((await conn(o)).ble_status, 'disconnected');
});

t('yeniden bağlanma: connected olayı son kesinti bilgisini korur; offline_duration_ms doğru', async () => {
  const o = await ownerWithDevice();
  const d = evt('disconnected', -200000, { reason: 'link_lost' }); const c = evt('connected', -50000);
  await post(o, o.deviceId, { connection_events: [d, c] });
  const cn = await conn(o);
  assert.equal(cn.ble_status, 'connected'); assert.equal(cn.last_disconnect_reason, 'link_lost'); assert.equal(cn.last_ble_disconnected_at, d.occurred_at);
  const l = (await events(o, o.deviceId)).json.data.events;
  assert.equal(l[0].event_type, 'connected'); assert.equal(l[0].offline_duration_ms, new Date(c.occurred_at) - new Date(d.occurred_at));
  assert.equal(l[1].offline_duration_ms, null);
});

t('offline_duration_ms: önceki olay connected ise null; ilk olay connected null; geç gelen eski olay sonrası yeniden hesaplanır', async () => {
  const o = await ownerWithDevice();
  const c1 = evt('connected', -100000); const c2 = evt('connected', -50000);
  await post(o, o.deviceId, { connection_events: [c1, c2] });
  const base = new Date(c2.occurred_at).getTime();
  let l = (await events(o, o.deviceId)).json.data.events;
  assert.deepEqual(l.map((e) => e.offline_duration_ms), [null, null]);
  const dLate = { event_id: uniq('late'), event_type: 'disconnected', reason: 'link_lost', occurred_at: new Date(base - 25000).toISOString() };
  await post(o, o.deviceId, { connection_events: [dLate] });
  l = (await events(o, o.deviceId)).json.data.events;
  assert.equal(l[0].event_type, 'connected'); assert.equal(l[0].offline_duration_ms, 25000);
  assert.equal(l[1].event_type, 'disconnected'); assert.equal(l[2].offline_duration_ms, null);
});

t('offline_duration_ms filtreden önce hesaplanır (event_type=connected filtresi)', async () => {
  const o = await ownerWithDevice();
  await post(o, o.deviceId, { connection_events: [evt('disconnected', -200000), evt('connected', -150000), evt('disconnected', -100000), evt('connected', -40000)] });
  const l = (await events(o, o.deviceId, '?event_type=connected')).json.data;
  assert.deepEqual(l.events.map((e) => e.offline_duration_ms), [60000, 50000]);
  assert.equal(l.summary.disconnect_count, 0);
  assert.equal(l.pagination.total, 2);
});

t('filtreler: event_type, unexpected, tarih aralığı, birleşim; geçersiz değerler 400; ters aralık 400', async () => {
  const o = await ownerWithDevice();
  const e1 = evt('disconnected', -5 * 3600000, { reason: 'link_lost' }); const e2 = evt('connected', -4 * 3600000);
  const e3 = evt('disconnected', -3 * 3600000, { reason: 'user_requested' }); const e4 = evt('connected', -2 * 3600000);
  await post(o, o.deviceId, { connection_events: [e1, e2, e3, e4] });
  const ids = async (q) => (await events(o, o.deviceId, q)).json.data.events.map((e) => e.event_id);
  assert.deepEqual(await ids('?event_type=disconnected'), [e3.event_id, e1.event_id]);
  assert.deepEqual(await ids('?event_type=connected'), [e4.event_id, e2.event_id]);
  assert.deepEqual(await ids('?unexpected=true'), [e1.event_id]);
  assert.deepEqual(await ids('?unexpected=false'), [e4.event_id, e3.event_id, e2.event_id]);
  assert.deepEqual(await ids(`?start_date=${encodeURIComponent(e2.occurred_at)}&end_date=${encodeURIComponent(e3.occurred_at)}`), [e3.event_id, e2.event_id], 'sınırlar dahil');
  assert.deepEqual(await ids(`?event_type=disconnected&start_date=${encodeURIComponent(e2.occurred_at)}`), [e3.event_id]);
  const sum = (await events(o, o.deviceId, `?start_date=${encodeURIComponent(e2.occurred_at)}`)).json.data.summary;
  assert.deepEqual(sum, { disconnect_count: 1, unexpected_disconnect_count: 0 });
  for (const q of ['?event_type=foo', '?unexpected=maybe', '?unexpected=1', '?start_date=abc', '?end_date=2026-13-45', `?start_date=${encodeURIComponent(e4.occurred_at)}&end_date=${encodeURIComponent(e1.occurred_at)}`]) {
    assert.equal((await events(o, o.deviceId, q)).status, 400, q);
  }
});

t('sayfalama: page/limit, total, total_pages, sıralama occurred_at azalan, sayfa taşması boş, varsayılan limit 20', async () => {
  const o = await ownerWithDevice();
  const evs = Array.from({ length: 45 }, (_, i) => evt(i % 2 ? 'connected' : 'disconnected', -3000000 + i * 1000));
  for (let i = 0; i < evs.length; i += 25) await post(o, o.deviceId, { connection_events: evs.slice(i, i + 25) });
  const p1 = (await events(o, o.deviceId)).json.data;
  assert.equal(p1.events.length, 20); assert.deepEqual(p1.pagination, { page: 1, limit: 20, total: 45, total_pages: 3 });
  const all = [];
  for (let p = 1; p <= 3; p++) all.push(...(await events(o, o.deviceId, `?page=${p}&limit=20`)).json.data.events);
  assert.equal(all.length, 45); assert.equal(new Set(all.map((e) => e.id)).size, 45);
  assert.deepEqual(all.map((e) => e.occurred_at), [...evs].map((e) => e.occurred_at).sort().reverse());
  const p4 = (await events(o, o.deviceId, '?page=4&limit=20')).json.data;
  assert.deepEqual(p4.events, []); assert.equal(p4.pagination.total, 45);
  const l7 = (await events(o, o.deviceId, '?limit=7&page=7')).json.data;
  assert.equal(l7.events.length, 3); assert.equal(l7.pagination.total_pages, 7);
  const lim = (await events(o, o.deviceId, '?limit=100')).json.data; assert.equal(lim.events.length, 45); assert.equal(lim.pagination.limit, 100);
  assert.equal(p1.summary.disconnect_count, 23);
  assert.equal((await events(o, o.deviceId, '?page=99999999999999999999')).status, 400);
});

t('sayfalama geçersiz değerler: limit=0/101/abc/-5, page=0/abc -> 400 veya güvenli varsayılan (500 değil); boş liste total_pages', async () => {
  const o = await ownerWithDevice();
  for (const q of ['?limit=0', '?limit=101', '?limit=abc', '?limit=-5', '?page=0', '?page=abc', '?page=-1', '?limit=1.5']) {
    const r = await events(o, o.deviceId, q);
    assert.ok([200, 400].includes(r.status), `${q} -> ${r.status}`);
  }
  const e = (await events(o, o.deviceId)).json.data;
  assert.deepEqual(e.events, []); assert.equal(e.pagination.total, 0);
  assert.deepEqual(e.summary, { disconnect_count: 0, unexpected_disconnect_count: 0 });
});

t('sözleşme: limit 1-100 dışı (0, 101) 400 döner ya da sessizce düzeltilir? (belirsiz; kayıt amaçlı: değer 1-100 aralığına çekilmeli)', async () => {
  const o = await ownerWithDevice();
  const r = await events(o, o.deviceId, '?limit=500');
  if (r.status === 200) assert.ok(r.json.data.pagination.limit <= 100);
  else assert.equal(r.status, 400);
});

t('connection-events şekli: tüm alanlar, tür doğruluğu, received_at sunucu zamanı, profile_id', async () => {
  const o = await ownerWithDevice();
  const before = Date.now();
  await post(o, o.deviceId, { connection_events: [evt('disconnected', -400000, { platform_code: 8 })] });
  const e = (await events(o, o.deviceId)).json.data;
  assert.deepEqual(Object.keys(e).sort(), ['device_id', 'events', 'pagination', 'summary']);
  const ev = e.events[0];
  assert.deepEqual(Object.keys(ev).sort(), ['device_id', 'event_id', 'event_type', 'id', 'is_unexpected', 'occurred_at', 'offline_duration_ms', 'platform_code', 'profile_id', 'reason', 'received_at']);
  assert.equal(typeof ev.id, 'string'); assert.equal(ev.profile_id, o.profileId); assert.equal(ev.platform_code, 8);
  assert.ok(Math.abs(new Date(ev.received_at) - before) < 10000);
  assert.ok(new Date(ev.received_at) - new Date(ev.occurred_at) > 300000, 'received_at - occurred_at tamponda bekleme süresi');
});

t('olay profili kayıt anındaki atamadır: taşıma/ayırma sonrası eski olaylar eski profilde, yeniler yenide/null', async () => {
  const o = await ownerWithDevice(); const q = await mkProfile(o, 'Q');
  await post(o, o.deviceId, { connection_events: [evt('connected', -60000)] });
  await transfer(o, o.deviceId, { action: 'move', target_profile_id: q.id });
  await post(o, o.deviceId, { connection_events: [evt('disconnected', -30000)] });
  await api(`/profiles/${q.id}/devices/${o.deviceId}`, { method: 'DELETE', token: o.token });
  await post(o, o.deviceId, { connection_events: [evt('connected', -10000)] });
  const rows = await dbEvents(o);
  assert.deepEqual(rows.map((r) => (r.profile_id === null ? null : String(r.profile_id))), [o.profileId, q.id, null]);
  const l = (await events(o, o.deviceId)).json.data.events;
  assert.deepEqual(l.map((e) => e.profile_id), [null, q.id, o.profileId]);
});

t('ble_status stale: connected + last_status_at/last_data_received_at 3 dk\'dan eski -> stale; veri tazeyse connected', async () => {
  const o = await ownerWithDevice();
  await post(o, o.deviceId, { connection_events: [evt('connected', -1000)] });
  assert.equal((await conn(o)).ble_status, 'connected');
  await sql('UPDATE devices SET last_status_at = UTC_TIMESTAMP(3) - INTERVAL 170 SECOND WHERE id=?', [o.deviceId]);
  assert.equal((await conn(o)).ble_status, 'connected');
  await sql('UPDATE devices SET last_status_at = UTC_TIMESTAMP(3) - INTERVAL 190 SECOND, last_data_received_at = NULL WHERE id=?', [o.deviceId]);
  assert.equal((await conn(o)).ble_status, 'stale');
  await sql('UPDATE devices SET last_data_received_at = UTC_TIMESTAMP(3) - INTERVAL 30 SECOND WHERE id=?', [o.deviceId]);
  assert.equal((await conn(o)).ble_status, 'connected', 'taze veri bağlantıyı canlı sayar');
  await sql('UPDATE devices SET last_data_received_at = UTC_TIMESTAMP(3) - INTERVAL 200 SECOND WHERE id=?', [o.deviceId]);
  assert.equal((await conn(o)).ble_status, 'stale');
  // stale durumda yeni durum bildirimi connected'a döndürür
  await post(o, o.deviceId, {});
  assert.equal((await conn(o)).ble_status, 'connected');
});

t('disconnected durumu bayatlamaz (stale olmaz); unknown bayatlamaz', async () => {
  const o = await ownerWithDevice(); const u2 = await ownerWithDevice();
  await post(o, o.deviceId, { connection_events: [evt('disconnected', -1000)] });
  await sql('UPDATE devices SET last_status_at = UTC_TIMESTAMP(3) - INTERVAL 1 HOUR WHERE id=?', [o.deviceId]);
  assert.equal((await conn(o)).ble_status, 'disconnected');
  await post(u2, u2.deviceId, {});
  await sql('UPDATE devices SET last_status_at = UTC_TIMESTAMP(3) - INTERVAL 1 HOUR WHERE id=?', [u2.deviceId]);
  assert.equal((await conn(u2)).ble_status, 'unknown');
});

t('transfer_status none/active/idle ve 2 dk sınırı (SQL ile last_data_received_at)', async () => {
  const o = await ownerWithDevice();
  assert.equal((await conn(o)).transfer_status, 'none');
  await sql('UPDATE devices SET last_data_received_at = UTC_TIMESTAMP(3) - INTERVAL 100 SECOND WHERE id=?', [o.deviceId]);
  assert.equal((await conn(o)).transfer_status, 'active');
  await sql('UPDATE devices SET last_data_received_at = UTC_TIMESTAMP(3) - INTERVAL 130 SECOND WHERE id=?', [o.deviceId]);
  assert.equal((await conn(o)).transfer_status, 'idle');
  assert.ok((await conn(o)).last_data_received_at);
  // listede ve heartbeat yanıtında da aynı hesap
  const l = (await listDevices(o))[0].connection;
  assert.equal(l.transfer_status, 'idle');
  const hb = await api(`/me/devices/${o.deviceId}/heartbeat`, { method: 'POST', token: o.token, body: {} });
  assert.equal(hb.json.data.connection.transfer_status, 'idle');
});

t('heartbeat/status çağrıları last_data_received_at\'i DEĞİŞTİRMEZ; ölçüm gönderimi günceller (yeni ve tekrar gönderim); olay gönderimi günceller', async () => {
  const o = await ownerWithDevice();
  await post(o, o.deviceId, { connection_events: [evt('connected', -1000)] });
  await api(`/me/devices/${o.deviceId}/heartbeat`, { method: 'POST', token: o.token, body: {} });
  assert.equal((await conn(o)).last_data_received_at, null);
  assert.equal((await conn(o)).transfer_status, 'none');
  const s = sample();
  const m1 = await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: { measurements: [s] } });
  assert.equal(m1.status, 200, m1.text);
  const t1 = (await conn(o)).last_data_received_at;
  assert.ok(t1); assert.equal((await conn(o)).transfer_status, 'active');
  await sql('UPDATE devices SET last_data_received_at = UTC_TIMESTAMP(3) - INTERVAL 10 MINUTE WHERE id=?', [o.deviceId]);
  assert.equal((await conn(o)).transfer_status, 'idle');
  const m2 = await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: { measurements: [s] } });
  assert.equal(m2.json.data.duplicate_count, 1);
  assert.equal((await conn(o)).transfer_status, 'active', 'tekrar gönderim de aktarımı tazeler');
  await sql('UPDATE devices SET last_data_received_at = UTC_TIMESTAMP(3) - INTERVAL 10 MINUTE WHERE id=?', [o.deviceId]);
  const ev = await api(`/me/devices/${o.deviceId}/events`, { method: 'POST', token: o.token, body: { event_key: uniq('k'), event_type: 'manual_sos', detected_at: iso(-1000), activity_code: 'slow_walk' } });
  assert.ok([200, 201].includes(ev.status), ev.text);
  assert.equal((await conn(o)).transfer_status, 'active', 'olay gönderimi aktarımı tazeler');
});

t('başarısız (422) ölçüm gönderimi last_data_received_at\'i güncellemez', async () => {
  const o = await ownerWithDevice();
  const r = await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: { measurements: [sample({ heart_rate_bpm: 9999 })] } });
  assert.ok(r.status >= 400, String(r.status));
  assert.equal((await conn(o)).last_data_received_at, null);
});

t('ölçüm gönderimi ble_status connected için canlılık kanıtı sayılır (last_status_at eski, veri taze)', async () => {
  const o = await ownerWithDevice();
  await post(o, o.deviceId, { connection_events: [evt('connected', -1000)] });
  await sql('UPDATE devices SET last_status_at = UTC_TIMESTAMP(3) - INTERVAL 10 MINUTE WHERE id=?', [o.deviceId]);
  assert.equal((await conn(o)).ble_status, 'stale');
  await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: { measurements: [sample()] } });
  assert.equal((await conn(o)).ble_status, 'connected');
});

t('POST /status gövde alanları heartbeat ile aynı kurallar: pil/aktivite/firmware/applied_config_version doğrulaması', async () => {
  const o = await ownerWithDevice();
  for (const body of [{ battery_level: 101 }, { battery_level: '5' }, { active_activity_code: 'nope' }, { applied_config_version: 0 }, { firmware_version: 'x'.repeat(51) }]) {
    assert.equal((await post(o, o.deviceId, body)).status, 422, JSON.stringify(body));
  }
  const ok = await post(o, o.deviceId, { battery_level: null, active_activity_code: 'slow_walk', applied_config_version: 3 });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.data.device.applied_config_version, null, 'status ile onaylı sürüm değişmez');
});

t('GET status yetki: başka hesap 404, follower 403, kimliksiz 401; pasif ve emekli kayıt sahibine açık', async () => {
  const o = await ownerWithDevice(); const x = await register(); const f = await register({ role: 'follower' });
  assert.equal((await status(x, o.deviceId)).status, 404);
  assert.equal((await status(f, o.deviceId)).status, 403);
  assert.equal((await api(`/me/devices/${o.deviceId}/status`)).status, 401);
  assert.equal((await post(f, o.deviceId, {})).status, 403);
  assert.equal((await post(x, o.deviceId, {})).status, 404);
  assert.equal((await api(`/me/devices/${o.deviceId}/status`, { method: 'POST' })).status, 401);
  assert.equal((await events(x, o.deviceId)).status, 404);
  assert.equal((await events(f, o.deviceId)).status, 403);
  await post(o, o.deviceId, { connection_events: [evt('disconnected', -5000)] });
  await api(`/me/devices/${o.deviceId}`, { method: 'DELETE', token: o.token });
  const s = await status(o, o.deviceId);
  assert.equal(s.status, 200); assert.equal(s.json.data.device.is_active, false); assert.equal(s.json.data.last_24h.disconnect_count, 1);
  assert.equal((await events(o, o.deviceId)).json.data.events.length, 1);
  assert.equal((await post(o, o.deviceId, { connection_events: [evt('connected', -1000)] })).status, 404);
  assert.equal((await dbEvents(o)).length, 1, 'pasif cihaza olay yazılmaz');
});

t('yeniden aktifleştirilen cihazın bağlantı geçmişi korunur ve yeni olay kabul edilir', async () => {
  const u = await register(); const code = uniq('GB');
  const d = (await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: code, name: 'x' } })).json.data.device;
  await post(u, d.id, { connection_events: [evt('connected', -5000)] });
  await api(`/me/devices/${d.id}`, { method: 'DELETE', token: u.token });
  await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: code, name: 'x' } });
  const r = await post(u, d.id, { connection_events: [evt('disconnected', -1000)] });
  assert.equal(r.status, 200, r.text);
  assert.equal((await events(u, d.id)).json.data.events.length, 2);
});

t('devir: eski (emekli) kayıt bağlantı geçmişini gönderende tutar; yeni kayıt boş geçmişle başlar', async () => {
  const o = await ownerWithDevice(); const r = await register();
  await post(o, o.deviceId, { connection_events: [evt('connected', -5000)] });
  const code = (await transfer(o, o.deviceId, { action: 'initiate', to_email: r.email, password: 'StrongPassword123' })).json.data.transfer_code;
  const acc = await transfer(r, o.deviceId, { action: 'accept', transfer_code: code });
  assert.equal(acc.status, 200);
  assert.equal((await events(o, o.deviceId)).json.data.events.length, 1);
  assert.equal((await post(o, o.deviceId, { connection_events: [evt('connected', -1000)] })).status, 404);
  assert.equal((await events(r, acc.json.data.device.id)).json.data.events.length, 0);
  assert.equal((await events(r, o.deviceId)).status, 404);
});

t('eşzamanlı aynı event_id: ikisi de 200, tek satır (saved + duplicate)', async () => {
  const o = await ownerWithDevice();
  const e = evt('connected', -1000);
  const rs = await Promise.all([1, 2, 3, 4].map(() => post(o, o.deviceId, { connection_events: [e] })));
  assert.ok(rs.every((r) => r.status === 200), rs.map((r) => r.status).join());
  const all = rs.flatMap((r) => r.json.data.connection_events.results.map((x) => x.status));
  assert.equal(all.filter((s) => s === 'saved').length, 1, all.join());
  assert.equal((await dbEvents(o)).length, 1);
});

t('eşzamanlı farklı olaylar: son durum en yeni occurred_at\'e göre', async () => {
  const o = await ownerWithDevice();
  const evs = Array.from({ length: 8 }, (_, i) => evt(i % 2 ? 'connected' : 'disconnected', -100000 + i * 5000));
  await Promise.all(evs.map((e) => post(o, o.deviceId, { connection_events: [e] })));
  const c = await conn(o);
  const last = evs[evs.length - 1];
  assert.equal(c.ble_state_changed_at, last.occurred_at); assert.equal(c.ble_status, 'connected');
  assert.equal((await dbEvents(o)).length, 8);
});

t('connected olayı pil/firmware ile aynı istekte güncellenir; gönderilmeyen alan değişmez', async () => {
  const o = await ownerWithDevice();
  await post(o, o.deviceId, { battery_level: 50, firmware_version: '1.0.0' });
  const r = await post(o, o.deviceId, { connection_events: [evt('connected', -1000)] });
  assert.equal(r.json.data.device.battery_level, 50); assert.equal(r.json.data.device.firmware_version, '1.0.0');
});

t('connected olayında reason null açıkça kabul; platform_code null kabul', async () => {
  const o = await ownerWithDevice();
  const r = await post(o, o.deviceId, { connection_events: [{ event_id: 'c-1', event_type: 'connected', occurred_at: iso(-1000), reason: null, platform_code: null }] });
  assert.equal(r.status, 200, r.text);
});

t('listedeki ve heartbeat yanıtındaki connection nesnesi GET status ile tutarlı', async () => {
  const o = await ownerWithDevice();
  await post(o, o.deviceId, { connection_events: [evt('disconnected', -100000, { reason: 'bluetooth_off' }), evt('connected', -50000)] });
  const a = (await listDevices(o))[0].connection;
  const b = await conn(o);
  const c = (await api(`/me/devices/${o.deviceId}/heartbeat`, { method: 'POST', token: o.token, body: {} })).json.data.connection;
  for (const k of Object.keys(b)) if (k !== 'last_status_at') { assert.equal(a[k], b[k], k); assert.equal(c[k], b[k], k); }
});

t('bozuk JSON / dizi gövde /status için 4xx (500 değil)', async () => {
  const o = await ownerWithDevice();
  const bad = await api(`/me/devices/${o.deviceId}/status`, { method: 'POST', token: o.token, body: '{bad', headers: { 'Content-Type': 'application/json' } });
  assert.ok(bad.status >= 400 && bad.status < 500, String(bad.status));
  const arr = await api(`/me/devices/${o.deviceId}/status`, { method: 'POST', token: o.token, body: [1, 2] });
  assert.ok(arr.status >= 400 && arr.status < 500, `dizi gövde -> ${arr.status}`);
});

await runSuite('connection', cases);
