// §7: olaylar (telefon olayı, tekrar önleme, geri sayım, worker, cancel/resolve, liste/detay).
import { runSuite } from '../harness.mjs';
import { assert, api, register, ownerWithDevice, sample, iso, uniq, q, q1, cfg, putProfile, addFollower, phoneEvent, notesOf, newProfile, newDevice, pairDevice } from './helpers.mjs';
const { processExpiredPendingEvents } = await import('../../../src/workers/event.worker.js');
const { env } = await import('../../../src/config/env.js');

const cases = [];
const T = (t, f) => cases.push([t, f]);
const EVENT_KEYS = ['id', 'user_id', 'device_id', 'measurement_id', 'event_key', 'event_type', 'activity_code', 'is_test', 'status', 'detected_at', 'countdown_seconds', 'deadline_at', 'resolved_at', 'resolution_reason', 'created_at', 'updated_at', 'profile_id', 'severity', 'description', 'last_detected_at', 'condition_cleared_at'].sort();

const measure = (u, items) => api(`/me/devices/${u.deviceId}/measurements`, { method: 'POST', token: u.token, body: { measurements: Array.isArray(items) ? items : [items] } });
const enable = async (u, extra = {}) => { const r = await putProfile(u, u.profileId, cfg(extra)); assert.equal(r.status, 200, r.text); };
const expire = (id) => q('UPDATE events SET created_at=UTC_TIMESTAMP(3)-INTERVAL 2 MINUTE, deadline_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE id=?', [id]);
const evOf = async (id) => q1('SELECT * FROM events WHERE id=?', [id]);
const put = (u, id, body) => api(`/me/events/${id}`, { method: 'PUT', token: u.token, body });

// Önceki koşulardan kalan süresi dolmuş olaylar worker LIMIT 20 sınırını doldurmasın
T('[hazırlık] süresi dolmuş eski olayları boşalt', async () => { for (let i = 0; i < 20; i++) if (!await processExpiredPendingEvents()) break; });

// ---------- Telefon olayı ----------
T('fall: 201, critical, pending, 30 sn sunucu geri sayımı, alan şekli', async () => {
  const u = await ownerWithDevice();
  const t0 = Date.now();
  const r = await phoneEvent(u, u.deviceId, { detected_at: iso(-5000) });
  assert.equal(r.status, 201, r.text);
  const e = r.json.data.event;
  assert.equal(r.json.data.deduplicated, false);
  assert.deepEqual(Object.keys(e).sort(), EVENT_KEYS);
  assert.equal(e.event_type, 'fall'); assert.equal(e.severity, 'critical'); assert.equal(e.status, 'pending');
  assert.equal(e.countdown_seconds, 30); assert.equal(e.is_test, false);
  assert.equal(e.profile_id, u.profileId); assert.equal(e.device_id, u.deviceId); assert.equal(e.user_id, u.id);
  assert.equal(e.measurement_id, null); assert.equal(e.resolved_at, null); assert.equal(e.condition_cleared_at, null);
  const dl = new Date(e.deadline_at).getTime(), cr = new Date(e.created_at).getTime();
  assert.equal(dl - cr, 30000, 'deadline = created_at + 30sn');
  assert.ok(Math.abs(cr - t0) < 5000);
  assert.ok(e.description && /düşme/i.test(e.description), e.description);
  assert.equal(e.last_detected_at, e.detected_at);
});

T('deadline sunucu kabul anından hesaplanır (geç gelen/ileri tarihli detected_at kısaltmaz)', async () => {
  const u = await ownerWithDevice();
  const a = (await phoneEvent(u, u.deviceId, { detected_at: iso(-6 * 24 * 3600 * 1000) })).json.data.event;
  assert.equal(new Date(a.deadline_at) - new Date(a.created_at), 30000);
  const u2 = await ownerWithDevice();
  const b = (await phoneEvent(u2, u2.deviceId, { detected_at: iso(4 * 60 * 1000) })).json.data.event;
  assert.equal(new Date(b.deadline_at) - new Date(b.created_at), 30000);
});

T('manual_sos: 201 escalated, countdown 0, deadline_at = created_at', async () => {
  const u = await ownerWithDevice();
  const r = await phoneEvent(u, u.deviceId, { event_type: 'manual_sos', activity_code: 'rest' });
  assert.equal(r.status, 201, r.text);
  const e = r.json.data.event;
  assert.equal(e.status, 'escalated'); assert.equal(e.countdown_seconds, 0); assert.equal(e.severity, 'critical');
  assert.equal(e.deadline_at, e.created_at);
  assert.ok(e.description);
});

T('safe_fall_test: fall ve manual_sos is_test=true; takipçiye bildirim yok; active_event_count dışında', async () => {
  const u = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  const a = (await phoneEvent(u, u.deviceId, { activity_code: 'safe_fall_test' })).json.data.event;
  assert.equal(a.is_test, true);
  assert.equal(a.status, 'pending'); assert.equal(a.countdown_seconds, 30);
  await expire(a.id);
  await processExpiredPendingEvents();
  assert.equal((await evOf(a.id)).status, 'escalated', 'test olayı da normal geçişlerle ilerler');
  const s = (await api(`/me/devices/${u.deviceId}/events`, { method: 'POST', token: u.token, body: { event_key: uniq('S'), event_type: 'manual_sos', detected_at: iso(-100), activity_code: 'safe_fall_test' } }));
  assert.equal(s.status, 201, s.text);
  assert.equal(s.json.data.event.is_test, true);
  assert.equal(s.json.data.event.status, 'escalated');
  for (const id of [a.id, s.json.data.event.id]) {
    const notes = await notesOf(id);
    assert.ok(notes.every((n) => String(n.recipient_user_id) === u.id), 'test olayı yalnız sahibine');
    assert.equal(notes.filter((n) => String(n.recipient_user_id) === f.id).length, 0);
  }
  const sum = await api('/me/summary', { token: u.token });
  assert.equal(sum.json.data.active_event_count, 0);
});

T('Telefon olay doğrulama 422: event_type', async () => {
  const u = await ownerWithDevice();
  for (const t of ['high_heart_rate', 'low_heart_rate', 'low_spo2', 'high_stress', 'foo', '', null, 5, 'FALL', 'Fall']) {
    const r = await phoneEvent(u, u.deviceId, { event_type: t });
    assert.equal(r.status, 422, `${JSON.stringify(t)} -> ${r.status}`);
  }
  const r = await api(`/me/devices/${u.deviceId}/events`, { method: 'POST', token: u.token, body: { event_key: uniq('x'), detected_at: iso(-1000), activity_code: 'rest' } });
  assert.equal(r.status, 422);
});

T('Telefon olay doğrulama 422: event_key kuralları', async () => {
  const u = await ownerWithDevice();
  const bad = [undefined, null, '', '   ', 5, {}, [], 'k'.repeat(65), '😀'.repeat(65), 'srv-abc', 'SRV-abc', 'Srv-x', 'sRv-', 'a\uD800b'];
  for (const k of bad) {
    const body = { event_key: k, event_type: 'fall', detected_at: iso(-1000), activity_code: 'rest' };
    if (k === undefined) delete body.event_key;
    const r = await api(`/me/devices/${u.deviceId}/events`, { method: 'POST', token: u.token, body });
    assert.equal(r.status, 422, `event_key=${JSON.stringify(k)} -> ${r.status} ${r.text}`);
  }
});

T('event_key sınırları: 64 ASCII ve 64 emoji (kod noktası) kabul; srv içeren orta metin kabul', async () => {
  const u = await ownerWithDevice();
  for (const [i, k] of ['k'.repeat(64), '😀'.repeat(64), 'xsrv-abc', 'srv_abc', 'Ğüşiöç-' + 'ı'.repeat(10)].entries()) {
    const uu = i === 0 ? u : await ownerWithDevice();
    const r = await phoneEvent(uu, uu.deviceId, { event_key: k, event_type: 'manual_sos', activity_code: 'rest' });
    assert.equal(r.status, 201, `${k.slice(0, 12)}…: ${r.text}`);
    assert.equal(r.json.data.event.event_key, k, 'anahtar birebir korunmalı');
  }
});

T('event_key sessizce kırpılmaz: baş/son boşluklu anahtar 422 (§7.1, v1.15)', async () => {
  const u = await ownerWithDevice();
  const key = `  ${uniq('ws')}  `;
  const r = await phoneEvent(u, u.deviceId, { event_key: key, event_type: 'manual_sos', activity_code: 'rest' });
  assert.equal(r.status, 422, r.text);
  assert.ok(r.json.error.details.some((d) => d.field === 'event_key'), r.text);
});

T('event_key büyük/küçük harfe duyarlı: AbC ve abc farklı anahtar (farklı payload tekrarında 409 değil)', async () => {
  const u = await ownerWithDevice();
  const a = await phoneEvent(u, u.deviceId, { event_key: 'CaseKey', event_type: 'manual_sos', activity_code: 'rest' });
  assert.equal(a.status, 201, a.text);
  // farklı kasa + farklı activity: aynı anahtar sayılırsa 409 olur; ayrı anahtar ise SOS dönemine birleşir (200)
  const b = await phoneEvent(u, u.deviceId, { event_key: 'casekey', event_type: 'manual_sos', activity_code: 'stairs' });
  assert.equal(b.status, 200, b.text);
  assert.equal(b.json.data.event.event_key, 'CaseKey');
  assert.equal(Number((await q('SELECT COUNT(*) c FROM event_ingestions WHERE device_id=?', [u.deviceId]))[0].c), 2);
});

T('Telefon olay doğrulama 422: detected_at', async () => {
  const u = await ownerWithDevice();
  const bad = [undefined, null, '', 'dün', '2026-12-02', '2026-12-02T12:00:00', '2026-02-30T12:00:00Z', 1700000000, iso(6 * 60 * 1000), iso(-8 * 24 * 3600 * 1000)];
  for (const d of bad) {
    const body = { event_key: uniq('d'), event_type: 'fall', detected_at: d, activity_code: 'rest' };
    if (d === undefined) delete body.detected_at;
    const r = await api(`/me/devices/${u.deviceId}/events`, { method: 'POST', token: u.token, body });
    assert.equal(r.status, 422, `detected_at=${d} -> ${r.status}`);
  }
  const ok = await phoneEvent(u, u.deviceId, { detected_at: iso(4 * 60 * 1000), event_type: 'manual_sos', activity_code: 'rest' });
  assert.equal(ok.status, 201, ok.text);
});

T('Telefon olay doğrulama 422: activity_code, description, measurement_sample_id', async () => {
  const u = await ownerWithDevice();
  for (const a of ['', 'flying', 'REST', 3]) {
    const body = { event_key: uniq('a'), event_type: 'fall', detected_at: iso(-1000), activity_code: a };
    assert.equal((await api(`/me/devices/${u.deviceId}/events`, { method: 'POST', token: u.token, body })).status, 422, `activity ${a}`);
  }
  // v1.16: activity_code opsiyonel (eksik/null -> 201, activity_code null)
  for (const a of [undefined, null]) {
    const x = await ownerWithDevice();
    const body = { event_key: uniq('a'), event_type: 'fall', detected_at: iso(-1000), activity_code: a };
    if (a === undefined) delete body.activity_code;
    const r = await api(`/me/devices/${x.deviceId}/events`, { method: 'POST', token: x.token, body });
    assert.equal(r.status, 201, `activity ${a}: ${r.text}`);
    assert.equal(r.json.data.event.activity_code, null);
  }
  for (const d of ['', '   ', 'x'.repeat(501), 5, {}, true]) {
    assert.equal((await phoneEvent(u, u.deviceId, { description: d })).status, 422, `description ${JSON.stringify(d).slice(0, 20)}`);
  }
  assert.equal((await phoneEvent(u, u.deviceId, { measurement_sample_id: 'yok-böyle-ölçüm' })).status, 422);
  assert.equal((await phoneEvent(u, u.deviceId, { measurement_sample_id: '' })).status, 422);
  assert.equal((await phoneEvent(u, u.deviceId, { measurement_sample_id: 'x'.repeat(65) })).status, 422);
});

T('description: 500 kod noktası kabul; null/gönderilmeme varsayılan açıklama; özel açıklama saklanır', async () => {
  const u = await ownerWithDevice();
  const long = '😀'.repeat(500);
  const a = await phoneEvent(u, u.deviceId, { description: long, event_type: 'manual_sos', activity_code: 'rest' });
  assert.equal(a.status, 201, a.text);
  assert.equal(a.json.data.event.description, long);
  const u2 = await ownerWithDevice();
  const b = await phoneEvent(u2, u2.deviceId, { description: null });
  assert.equal(b.status, 201, b.text);
  assert.ok(b.json.data.event.description);
  const u3 = await ownerWithDevice();
  const c = await phoneEvent(u3, u3.deviceId, { description: 'Hasta yere düştü' });
  assert.equal(c.json.data.event.description, 'Hasta yere düştü');
});

T('measurement_sample_id: geçerli ölçüm bağlanır; başka profil ölçümü 409', async () => {
  const u = await ownerWithDevice();
  const s = sample({ sample_id: uniq('MS') });
  assert.equal((await measure(u, s)).status, 200);
  const mid = (await q1('SELECT id FROM measurements WHERE sample_id=?', [s.sample_id])).id;
  const r = await phoneEvent(u, u.deviceId, { measurement_sample_id: s.sample_id });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.data.event.measurement_id, String(mid));
  // cihaz başka profile taşındı; eski ölçüm artık güncel profile ait değil
  const p2 = await newProfile(u, 'Yeni');
  const mv = await api(`/devices/${u.deviceId}/transfer`, { method: 'PUT', token: u.token, body: { action: 'move', target_profile_id: p2 } });
  assert.equal(mv.status, 200, mv.text);
  const r2 = await phoneEvent(u, u.deviceId, { measurement_sample_id: s.sample_id });
  assert.equal(r2.status, 409, r2.text);
});

T('Yetki: başkasının cihazı 404; takipçi 403; kimliksiz 401; pasif cihaz 404; geçersiz id', async () => {
  const u = await ownerWithDevice();
  const o = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  assert.equal((await phoneEvent(o, u.deviceId)).status, 404);
  assert.equal((await phoneEvent(f, u.deviceId)).status, 403);
  assert.equal((await api(`/me/devices/${u.deviceId}/events`, { method: 'POST', body: {} })).status, 401);
  assert.ok([400, 404].includes((await phoneEvent(u, 'abc')).status));
  assert.equal((await phoneEvent(u, '99999999')).status, 404);
  await api(`/me/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  assert.equal((await phoneEvent(u, u.deviceId)).status, 404);
});

T('Atanmamış cihaz: olay profile_id=null ile açılır', async () => {
  const u = await ownerWithDevice();
  const d = await newDevice(u);
  const r = await phoneEvent(u, d);
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.data.event.profile_id, null);
  const bn = await notesOf(r.json.data.event.id);
  assert.ok(bn.every((n) => String(n.recipient_user_id) === u.id));
});

// ---------- Tekrar önleme ----------
T('Aynı event_key + aynı payload: 200, deduplicated=true, aynı olay', async () => {
  const u = await ownerWithDevice();
  const body = { event_key: uniq('D'), detected_at: iso(-2000), activity_code: 'stairs', description: 'x' };
  const a = await phoneEvent(u, u.deviceId, body);
  const b = await phoneEvent(u, u.deviceId, body);
  assert.equal(a.status, 201); assert.equal(b.status, 200, b.text);
  assert.equal(b.json.data.deduplicated, true);
  assert.equal(b.json.data.event.id, a.json.data.event.id);
  assert.equal(Number((await q('SELECT COUNT(*) c FROM events WHERE user_id=?', [u.id]))[0].c), 1);
});

T('Aynı event_key farklı payload: 409 (tür/zaman/aktivite/açıklama/ölçüm)', async () => {
  const u = await ownerWithDevice();
  const base = { event_key: uniq('C'), detected_at: iso(-2000), activity_code: 'stairs', description: 'ilk' };
  const s = sample({ sample_id: uniq('MS'), measured_at: iso(-120000) });
  await measure(u, s);
  assert.equal((await phoneEvent(u, u.deviceId, base)).status, 201);
  const variants = [
    { event_type: 'manual_sos' },
    { detected_at: iso(-1000) },
    { activity_code: 'rest' },
    { description: 'ikinci' },
    { description: undefined },
    { measurement_sample_id: s.sample_id },
  ];
  for (const v of variants) {
    const r = await phoneEvent(u, u.deviceId, { ...base, ...v });
    assert.equal(r.status, 409, `${JSON.stringify(v)} -> ${r.status} ${r.text}`);
  }
  assert.equal(Number((await q('SELECT COUNT(*) c FROM events WHERE user_id=?', [u.id]))[0].c), 1);
});

T('Aynı detected_at ms hassasiyeti: farklı saat dilimi yazımı aynı an sayılır (dedupe)', async () => {
  const u = await ownerWithDevice();
  const k = uniq('TZ');
  const a = await phoneEvent(u, u.deviceId, { event_key: k, detected_at: '2026-12-03T12:00:00.000Z' });
  // ileri/geri kural nedeniyle tarih bugüne yakın olmalı; bu yüzden doğrudan şimdi tabanlı:
  const now = new Date(Date.now() - 2000);
  const iso1 = now.toISOString();
  const k2 = uniq('TZ');
  const x = await phoneEvent(u, u.deviceId, { event_key: k2, event_type: 'manual_sos', activity_code: 'rest', detected_at: iso1 });
  const plus3 = new Date(now.getTime() + 3 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  const local = `${plus3.getUTCFullYear()}-${p(plus3.getUTCMonth() + 1)}-${p(plus3.getUTCDate())}T${p(plus3.getUTCHours())}:${p(plus3.getUTCMinutes())}:${p(plus3.getUTCSeconds())}.${String(plus3.getUTCMilliseconds()).padStart(3, '0')}+03:00`;
  const y = await phoneEvent(u, u.deviceId, { event_key: k2, event_type: 'manual_sos', activity_code: 'rest', detected_at: local });
  assert.equal(x.status, 201, x.text);
  assert.equal(y.status, 200, `aynı an farklı yazım: ${y.status} ${y.text}`);
  assert.equal(a.status === 201 || a.status === 422, true);
});

T('Farklı event_key, açık aynı tür olay: aynı olaya birleşir (200); yeni anahtar da kalıcı tekrar önler', async () => {
  const u = await ownerWithDevice();
  const a = await phoneEvent(u, u.deviceId, { event_key: 'K-A' });
  const b = await phoneEvent(u, u.deviceId, { event_key: 'K-B' });
  assert.equal(a.status, 201);
  assert.equal(b.status, 200, b.text);
  assert.equal(b.json.data.event.id, a.json.data.event.id);
  assert.equal(b.json.data.deduplicated, true);
  // K-B aynı payload ile tekrar: yine aynı olay
  const b2 = await phoneEvent(u, u.deviceId, { event_key: 'K-B', detected_at: b.json.data.event.last_detected_at });
  // payload hash farklı olabilir (detected_at); ancak sözleşme "farklı payload 409" der. Burada yalnız aynı id dönmesi veya 409 kabul
  assert.ok([200, 409].includes(b2.status), String(b2.status));
  assert.equal(Number((await q('SELECT COUNT(*) c FROM events WHERE user_id=?', [u.id]))[0].c), 1);
});

T('İptal sonrası eski anahtar yeni alarm üretmez; telefon fall ayrıktır: kapatıldıktan sonra yeni anahtarla yeni olay açar (201)', async () => {
  const u = await ownerWithDevice();
  const DT = iso(-3000);
  const a = (await phoneEvent(u, u.deviceId, { event_key: 'F-1', detected_at: DT })).json.data.event;
  assert.equal((await put(u, a.id, { action: 'cancel' })).status, 200);
  const again = await phoneEvent(u, u.deviceId, { event_key: 'F-1', detected_at: DT });
  assert.equal(again.status, 200); assert.equal(again.json.data.event.id, a.id); assert.equal(again.json.data.event.status, 'cancelled');
  const fresh = await phoneEvent(u, u.deviceId, { event_key: 'F-2', detected_at: DT });
  assert.equal(fresh.status, 201, 'kapatılan telefon fall olayından sonra yeni anahtar yeni olay açar');
  assert.notEqual(fresh.json.data.event.id, a.id);
  assert.equal(fresh.json.data.event.status, 'pending');
  assert.equal(Number((await q('SELECT COUNT(*) c FROM events WHERE user_id=?', [u.id]))[0].c), 2);
});

T('manual_sos: kullanıcı kapatmasından sonra yeni anahtar yeni olay açar; eski anahtar eski olayı döner', async () => {
  const u = await ownerWithDevice();
  const DT = iso(-3000);
  const body = (k) => ({ event_key: k, event_type: 'manual_sos', activity_code: 'rest', detected_at: k === 'S-1' ? DT : iso(-500) });
  const a = (await phoneEvent(u, u.deviceId, body('S-1'))).json.data.event;
  assert.equal(a.status, 'escalated');
  assert.equal((await put(u, a.id, { action: 'resolve' })).status, 200);
  const b = await phoneEvent(u, u.deviceId, body('S-2'));
  assert.equal(b.status, 201, b.text);
  assert.notEqual(b.json.data.event.id, a.id);
  assert.equal(b.json.data.event.status, 'escalated');
  const old = await phoneEvent(u, u.deviceId, body('S-1'));
  assert.equal(old.status, 200);
  assert.equal(old.json.data.event.id, a.id);
  // açık SOS varken yeni anahtar: birleşir
  const c = await phoneEvent(u, u.deviceId, body('S-3'));
  assert.equal(c.status, 200, c.text);
  assert.equal(c.json.data.event.id, b.json.data.event.id);
});

T('manual_sos iptal (resolve) sonrası yeni SOS yeni bildirim üretir (alıcı başına)', async () => {
  const u = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  const body = (k) => ({ event_key: k, event_type: 'manual_sos', activity_code: 'rest' });
  const a = (await phoneEvent(u, u.deviceId, body('N-1'))).json.data.event;
  await put(u, a.id, { action: 'resolve' });
  const b = (await phoneEvent(u, u.deviceId, body('N-2'))).json.data.event;
  const nb = await notesOf(b.id);
  assert.deepEqual(nb.map((n) => String(n.recipient_user_id)).sort(), [u.id, f.id].sort());
  assert.ok(nb.every((n) => n.status === 'queued'));
});

T('Profil taşıma sonrası aynı istek tekrarı ilk olayı döner; yeni profilde kayıt açılmaz', async () => {
  const u = await ownerWithDevice();
  const body = { event_key: 'MOVE-1', detected_at: iso(-3000), activity_code: 'rest', description: 'd' };
  const a = (await phoneEvent(u, u.deviceId, body)).json.data.event;
  const p2 = await newProfile(u, 'Yeni');
  assert.equal((await api(`/devices/${u.deviceId}/transfer`, { method: 'PUT', token: u.token, body: { action: 'move', target_profile_id: p2 } })).status, 200);
  const r = await phoneEvent(u, u.deviceId, body);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.event.id, a.id);
  assert.equal(r.json.data.event.profile_id, u.profileId);
  assert.equal(Number((await q('SELECT COUNT(*) c FROM events WHERE profile_id=?', [p2]))[0].c), 0);
});

T('Dönem kapsamı profil+tür+test: test ve gerçek fall ayrı olay; farklı profil ayrı olay', async () => {
  const u = await ownerWithDevice();
  const a = (await phoneEvent(u, u.deviceId, { event_key: 'T-1', activity_code: 'rest' })).json.data.event;
  const t = await phoneEvent(u, u.deviceId, { event_key: 'T-2', activity_code: 'safe_fall_test' });
  assert.equal(t.status, 201, t.text);
  assert.notEqual(t.json.data.event.id, a.id);
  const p2 = await newProfile(u, 'B'); const d2 = await newDevice(u); await pairDevice(u, p2, d2);
  const o = await phoneEvent(u, d2, { event_key: 'T-3' });
  assert.equal(o.status, 201, o.text);
  assert.notEqual(o.json.data.event.id, a.id);
});

T('Aynı event_key iki farklı cihazda (aynı hesap) bağımsız; cihaz başına benzersiz', async () => {
  const u = await ownerWithDevice();
  const p2 = await newProfile(u, 'B'); const d2 = await newDevice(u); await pairDevice(u, p2, d2);
  const a = await phoneEvent(u, u.deviceId, { event_key: 'SHARED', event_type: 'manual_sos', activity_code: 'rest' });
  const b = await phoneEvent(u, d2, { event_key: 'SHARED', event_type: 'manual_sos', activity_code: 'rest' });
  assert.equal(a.status, 201); assert.equal(b.status, 201, b.text);
  assert.notEqual(a.json.data.event.id, b.json.data.event.id);
});

T('Eşzamanlı aynı anahtarlı 5 istek: tek olay; 1x201 + 4x200', async () => {
  const u = await ownerWithDevice();
  const body = { event_key: 'RACE-1', detected_at: iso(-1000), activity_code: 'rest' };
  const rs = await Promise.all(Array.from({ length: 5 }, () => phoneEvent(u, u.deviceId, body)));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 200, 200, 200, 201], rs.map((r) => r.text).join('|'));
  assert.equal(Number((await q('SELECT COUNT(*) c FROM events WHERE user_id=?', [u.id]))[0].c), 1);
});

T('Eşzamanlı farklı anahtarlı 5 fall: tek açık olay (dönem birleşir)', async () => {
  const u = await ownerWithDevice();
  const DT = iso(-2000);
  const rs = await Promise.all(Array.from({ length: 5 }, (_, i) => phoneEvent(u, u.deviceId, { event_key: `RC-${i}`, detected_at: DT })));
  assert.ok(rs.every((r) => [200, 201].includes(r.status)), rs.map((r) => r.status).join());
  assert.equal(Number((await q('SELECT COUNT(*) c FROM events WHERE user_id=?', [u.id]))[0].c), 1);
});

// ---------- EVENT_COUNTDOWN_SECONDS ----------
T('EVENT_COUNTDOWN_SECONDS=0: fall doğrudan escalated; geçersiz değerlerde 30 sn', async () => {
  const old = env.EVENT_COUNTDOWN_SECONDS;
  try {
    env.EVENT_COUNTDOWN_SECONDS = 0;
    const u = await ownerWithDevice();
    const a = (await phoneEvent(u, u.deviceId)).json.data.event;
    assert.equal(a.status, 'escalated'); assert.equal(a.countdown_seconds, 0); assert.equal(a.deadline_at, a.created_at);
    for (const bad of [-5, 70000, NaN, 1.5]) {
      env.EVENT_COUNTDOWN_SECONDS = bad;
      const u2 = await ownerWithDevice();
      const e = (await phoneEvent(u2, u2.deviceId)).json.data.event;
      assert.equal(e.countdown_seconds, 30, `değer ${bad}`);
      assert.equal(e.status, 'pending');
    }
    env.EVENT_COUNTDOWN_SECONDS = 65535;
    const u3 = await ownerWithDevice();
    const e3 = (await phoneEvent(u3, u3.deviceId)).json.data.event;
    assert.equal(e3.countdown_seconds, 65535);
    assert.equal(new Date(e3.deadline_at) - new Date(e3.created_at), 65535000);
  } finally { env.EVENT_COUNTDOWN_SECONDS = old; }
});

// ---------- Sunucu olayları (ölçümden) ----------
T('Sunucu olayı: warning pending, countdown 0, deadline null, bildirim yok; key srv-<sample>-<tür>', async () => {
  const u = await ownerWithDevice(); await enable(u);
  const s = sample({ sample_id: uniq('W'), heart_rate_bpm: 110, severity_level: 1 });
  assert.equal((await measure(u, s)).status, 200);
  const e = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
  assert.equal(e.severity, 'warning'); assert.equal(e.status, 'pending'); assert.equal(e.countdown_seconds, 0); assert.equal(e.deadline_at, null);
  assert.equal(e.event_key, `srv-${s.sample_id}-high_heart_rate`);
  assert.equal((await notesOf(e.id)).length, 0, 'uyarı bildirimleri varsayılan kapalı');
  const g = (await api(`/events/${e.id}`, { token: u.token })).json.data.event;
  assert.equal(g.deadline_at, null); assert.equal(g.severity, 'warning');
});

T('Warning -> critical aynı olay kimliği; geri sayım kritikleşme anında başlar; paketler uzatmaz', async () => {
  const u = await ownerWithDevice(); await enable(u);
  await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-5000) }));
  const w = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
  const s2 = sample({ heart_rate_bpm: 130, severity_level: 2, measured_at: iso(-3000) });
  await measure(u, s2);
  const c = await q1('SELECT * FROM events WHERE id=?', [w.id]);
  assert.equal(String(c.id), String(w.id));
  assert.equal(c.severity, 'critical'); assert.equal(c.status, 'pending'); assert.equal(c.countdown_seconds, 30);
  assert.equal(String(c.measurement_id), String(w.measurement_id), 'ilk kaynak ölçüm bağı korunur');
  assert.equal(c.event_key, w.event_key);
  const dl1 = new Date(c.deadline_at).getTime();
  assert.ok(Math.abs(dl1 - (Date.now() + 30000)) < 6000, 'deadline sunucu saatinden');
  assert.equal(new Date(c.last_detected_at).toISOString(), s2.measured_at);
  assert.equal(Number((await q('SELECT COUNT(*) c FROM events WHERE user_id=? AND event_type=?', [u.id, 'high_heart_rate']))[0].c), 1);
  await new Promise((r) => setTimeout(r, 1100));
  await measure(u, sample({ heart_rate_bpm: 135, severity_level: 2, measured_at: iso(-1000) }));
  const c2 = await q1('SELECT * FROM events WHERE id=?', [w.id]);
  assert.equal(new Date(c2.deadline_at).getTime(), dl1, 'yeniden gelen paket deadline uzatmaz');
  // önem düşürülmez
  await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-500) }));
  assert.equal((await q1('SELECT severity FROM events WHERE id=?', [w.id])).severity, 'critical');
});

T('Kritik için severity_level=2 gerekir: eşik aşılsa da level 1 ise warning kalır; level 2 ama normal değer olay açmaz', async () => {
  const u = await ownerWithDevice(); await enable(u);
  await measure(u, sample({ heart_rate_bpm: 150, severity_level: 1, measured_at: iso(-4000) }));
  assert.equal((await q1("SELECT severity FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id])).severity, 'warning');
  const u2 = await ownerWithDevice(); await enable(u2);
  await measure(u2, sample({ heart_rate_bpm: 80, severity_level: 2 }));
  assert.equal((await q('SELECT * FROM events WHERE user_id=?', [u2.id])).length, 0);
});

T('is_enabled=false: fizyolojik olay üretilmez; düşme bayrakları yine olay üretir', async () => {
  const u = await ownerWithDevice(); await enable(u, { is_enabled: false });
  await measure(u, sample({ heart_rate_bpm: 190, severity_level: 2, spo2_percent: 80, measured_at: iso(-3000) }));
  assert.equal((await q("SELECT * FROM events WHERE user_id=? AND event_type IN ('high_heart_rate','low_heart_rate','low_spo2')", [u.id])).length, 0);
  await measure(u, sample({ fall_candidate: true, measured_at: iso(-2500) }));
  assert.equal((await q("SELECT * FROM events WHERE user_id=? AND event_type='fall'", [u.id])).length, 0, 'fall_candidate olay açmaz');
  await measure(u, sample({ fall_detected: true, measured_at: iso(-2000) }));
  assert.equal((await q("SELECT * FROM events WHERE user_id=? AND event_type='fall'", [u.id])).length, 1);
});

T('Sunucu olayları eşik sınırları (§7.2): hr/spo2 warning ve critical sınırları', async () => {
  const cases2 = [
    ['hr == warning_high (100) warning', { heart_rate_bpm: 100, severity_level: 1 }, 'high_heart_rate', 'warning'],
    ['hr 99.9 olay yok', { heart_rate_bpm: 99.9, severity_level: 1 }, 'high_heart_rate', null],
    ['hr == critical_high (120) level2 critical', { heart_rate_bpm: 120, severity_level: 2 }, 'high_heart_rate', 'critical'],
    ['hr 119.9 level2 -> warning', { heart_rate_bpm: 119.9, severity_level: 2 }, 'high_heart_rate', 'warning'],
    ['hr 59.9 warning low', { heart_rate_bpm: 59.9, severity_level: 1 }, 'low_heart_rate', 'warning'],
    ['hr == warning_low (60) olay yok', { heart_rate_bpm: 60, severity_level: 1 }, 'low_heart_rate', null],
    ['hr 49.9 level2 critical low', { heart_rate_bpm: 49.9, severity_level: 2 }, 'low_heart_rate', 'critical'],
    ['hr == critical_low (50) level2 -> warning (kritik strict <)', { heart_rate_bpm: 50, severity_level: 2 }, 'low_heart_rate', 'warning'],
    ['spo2 == 95 warning', { spo2_percent: 95, severity_level: 1 }, 'low_spo2', 'warning'],
    ['spo2 95.1 olay yok', { spo2_percent: 95.1, severity_level: 1 }, 'low_spo2', null],
    ['spo2 == 91 level2 critical', { spo2_percent: 91, severity_level: 2 }, 'low_spo2', 'critical'],
    ['spo2 91.1 level2 warning', { spo2_percent: 91.1, severity_level: 2 }, 'low_spo2', 'warning'],
  ];
  const bad = [];
  for (const [name, ov, type, expect] of cases2) {
    const u = await ownerWithDevice(); await enable(u);
    await measure(u, sample({ measured_at: iso(-1000), ...ov }));
    const e = await q1('SELECT * FROM events WHERE user_id=? AND event_type=?', [u.id, type]);
    const got = e ? e.severity : null;
    if (got !== expect) bad.push(`${name}: beklenen ${expect}, gerçek ${got}`);
  }
  assert.deepEqual(bad, []);
});

T('Geçersiz (valid=false) sensör normal sayılmaz: uyarıyı çözmez', async () => {
  const u = await ownerWithDevice(); await enable(u);
  await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-4000) }));
  await measure(u, sample({ heart_rate_bpm: null, heart_rate_valid: false, measured_at: iso(-3000) }));
  assert.equal((await q1("SELECT status FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id])).status, 'pending');
  await measure(u, sample({ heart_rate_bpm: 70, measured_at: iso(-2000) }));
  const e = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
  assert.equal(e.status, 'resolved'); assert.ok(e.condition_cleared_at);
});

T('Normal değer kritik alarmı iptal etmez; condition_cleared_at işlenir; sonra yeni koşul yeni ID açar', async () => {
  const u = await ownerWithDevice(); await enable(u);
  await measure(u, sample({ heart_rate_bpm: 130, severity_level: 2, measured_at: iso(-5000) }));
  const c = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
  assert.equal(c.severity, 'critical');
  await measure(u, sample({ heart_rate_bpm: 70, measured_at: iso(-4000) }));
  const c2 = await evOf(c.id);
  assert.equal(c2.status, 'pending', 'sensör tek başına kritik alarmı iptal etmez');
  assert.ok(c2.condition_cleared_at);
  await measure(u, sample({ heart_rate_bpm: 125, severity_level: 2, measured_at: iso(-3000) }));
  const all = await q("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate' ORDER BY id", [u.id]);
  assert.equal(all.length, 2, 'koşul tekrar başlayınca yeni ID');
});

T('Eski (daha önceki zamanlı) ölçüm koşulu/alarmı değiştirmez; 10 dk eski ölçüm olay açmaz', async () => {
  const u = await ownerWithDevice(); await enable(u);
  await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-2000) }));
  const w = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
  await measure(u, sample({ heart_rate_bpm: 70, measured_at: iso(-60000) }));
  assert.equal((await evOf(w.id)).status, 'pending', 'daha eski normal ölçüm koşulu temizlemez');
  const u2 = await ownerWithDevice(); await enable(u2);
  await measure(u2, sample({ heart_rate_bpm: 140, severity_level: 2, measured_at: iso(-11 * 60 * 1000) }));
  assert.equal((await q('SELECT * FROM events WHERE user_id=?', [u2.id])).length, 0);
});

T('Eşit zamanlı normal gözlem mevcut anormali ezmez; eşit zamanda warning->critical yükselir', async () => {
  const u = await ownerWithDevice(); await enable(u);
  const t = iso(-3000);
  await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: t }));
  await measure(u, sample({ heart_rate_bpm: 70, measured_at: t }));
  const e = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
  assert.equal(e.status, 'pending'); assert.equal(e.condition_cleared_at, null);
  await measure(u, sample({ heart_rate_bpm: 135, severity_level: 2, measured_at: t }));
  assert.equal((await evOf(e.id)).severity, 'critical');
});

T('Warning iptal/çözüm sonrası gerçekten kritikleşirse aynı ID kritik pending olarak yeniden açılır', async () => {
  const u = await ownerWithDevice(); await enable(u);
  await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-4000) }));
  const w = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
  assert.equal((await put(u, w.id, { action: 'cancel', resolution_reason: 'yanlış alarm' })).status, 200);
  await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-3000) }));
  assert.equal((await evOf(w.id)).status, 'cancelled', 'kapalı warning aynı koşul sürerken yeniden açılmaz');
  await measure(u, sample({ heart_rate_bpm: 135, severity_level: 2, measured_at: iso(-2000) }));
  const e = await evOf(w.id);
  assert.equal(e.severity, 'critical'); assert.equal(e.status, 'pending');
  assert.equal(e.resolved_at, null); assert.equal(e.resolution_reason, null);
  assert.ok(e.deadline_at);
});

T('EVENT_COUNTDOWN_SECONDS=0: warning->critical doğrudan escalated', async () => {
  const old = env.EVENT_COUNTDOWN_SECONDS;
  try {
    env.EVENT_COUNTDOWN_SECONDS = 0;
    const u = await ownerWithDevice(); await enable(u);
    await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-3000) }));
    await measure(u, sample({ heart_rate_bpm: 140, severity_level: 2, measured_at: iso(-2000) }));
    const e = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
    assert.equal(e.status, 'escalated'); assert.equal(e.countdown_seconds, 0);
  } finally { env.EVENT_COUNTDOWN_SECONDS = old; }
});

T('Düşme: fall_candidate olay açmaz; fall_detected critical + geri sayım açar; safe_fall_test is_test', async () => {
  const u = await ownerWithDevice(); await enable(u);
  await measure(u, sample({ fall_candidate: true, measured_at: iso(-3000) }));
  assert.equal((await q("SELECT * FROM events WHERE user_id=? AND event_type='fall'", [u.id])).length, 0, 'fall_candidate olay açmaz');
  await measure(u, sample({ fall_candidate: true, fall_detected: true, measured_at: iso(-2000) }));
  const c = await q1("SELECT * FROM events WHERE user_id=? AND event_type='fall'", [u.id]);
  assert.equal(c.severity, 'critical'); assert.equal(c.status, 'pending'); assert.equal(c.countdown_seconds, 30);
  const u2 = await ownerWithDevice();
  await measure(u2, sample({ fall_candidate: true, fall_detected: true, activity_code: 'safe_fall_test', measured_at: iso(-1000) }));
  const t = await q1("SELECT * FROM events WHERE user_id=? AND event_type='fall'", [u2.id]);
  assert.equal(Number(t.is_test), 1);
});

T('Telefon fall ayrık olaydır: daha yeni bir sunucu gözlemi (fall_candidate) olsa da eski zamanlı yeni anahtarlı fall 201 açılır', async () => {
  const u = await ownerWithDevice(); await enable(u);
  await measure(u, sample({ fall_candidate: true, measured_at: iso(-1000) }));
  const r = await phoneEvent(u, u.deviceId, { detected_at: iso(-30000) });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.data.event.event_type, 'fall');
});

T('Sunucu anahtarı çakışması: eski telefon anahtarı srv-… yeni sunucu olayını yutmaz (rastgele anahtar)', async () => {
  const u = await ownerWithDevice(); await enable(u);
  const sid = uniq('SK');
  const key = `srv-${sid}-high_heart_rate`;
  // Eski sürümden kalan telefon kaydı simülasyonu: aynı anahtar bir alias olarak başka bir olaya bağlı
  const a = (await phoneEvent(u, u.deviceId, { event_key: 'legacy-1', event_type: 'manual_sos', activity_code: 'rest' })).json.data.event;
  await q('INSERT INTO event_ingestions (device_id,user_id,event_key,event_id,source,payload_hash) VALUES (?,?,?,?,?,NULL)', [u.deviceId, u.id, key, a.id, 'phone']);
  await measure(u, sample({ sample_id: sid, heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-1000) }));
  const e = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
  assert.ok(e, 'sunucu olayı oluşmalı');
  assert.notEqual(e.event_key, key);
  assert.match(e.event_key, /^srv-/);
});

// ---------- cancel / resolve ----------
T('cancel: pending kritik deadline öncesi -> cancelled; resolved_at ve reason; yanıt şekli', async () => {
  const u = await ownerWithDevice();
  const a = (await phoneEvent(u, u.deviceId)).json.data.event;
  const r = await put(u, a.id, { action: 'cancel', resolution_reason: 'Güvendeyim' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.keys(r.json.data).sort(), ['created_at', 'id', 'resolution_reason', 'resolved_at', 'status', 'updated_at']);
  assert.equal(r.json.data.status, 'cancelled'); assert.equal(r.json.data.resolution_reason, 'Güvendeyim'); assert.ok(r.json.data.resolved_at);
  assert.equal(r.json.data.id, a.id);
  assert.equal((await put(u, a.id, { action: 'cancel' })).status, 409, 'tekrar cancel');
  assert.equal((await put(u, a.id, { action: 'resolve' })).status, 409, 'cancelled -> resolve yok');
});

T('resolve: pending kritik -> resolved; resolved tekrar 409; resolution_reason null kabul', async () => {
  const u = await ownerWithDevice();
  const a = (await phoneEvent(u, u.deviceId)).json.data.event;
  const r = await put(u, a.id, { action: 'resolve', resolution_reason: null });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.status, 'resolved'); assert.equal(r.json.data.resolution_reason, null);
  assert.equal((await put(u, a.id, { action: 'resolve' })).status, 409);
  assert.equal((await put(u, a.id, { action: 'cancel' })).status, 409);
});

T('Deadline geçmiş pending kritik: cancel ve resolve 409 (worker gecikmesi aşılamaz), durum değişmez', async () => {
  const u = await ownerWithDevice();
  const a = (await phoneEvent(u, u.deviceId)).json.data.event;
  await expire(a.id);
  assert.equal((await put(u, a.id, { action: 'cancel' })).status, 409);
  assert.equal((await put(u, a.id, { action: 'resolve' })).status, 409);
  const e = await evOf(a.id);
  assert.equal(e.status, 'pending'); assert.equal(e.resolved_at, null);
  assert.equal(await processExpiredPendingEvents() >= 1, true);
  assert.equal((await evOf(a.id)).status, 'escalated');
});

T('escalated: cancel 409; resolve 200; SOS cancel 409, resolve 200', async () => {
  const u = await ownerWithDevice();
  const a = (await phoneEvent(u, u.deviceId)).json.data.event;
  await expire(a.id); await processExpiredPendingEvents();
  assert.equal((await put(u, a.id, { action: 'cancel' })).status, 409);
  assert.equal((await put(u, a.id, { action: 'resolve', resolution_reason: 'ambulans geldi' })).status, 200);
  const u2 = await ownerWithDevice();
  const s = (await phoneEvent(u2, u2.deviceId, { event_type: 'manual_sos', activity_code: 'rest' })).json.data.event;
  assert.equal((await put(u2, s.id, { action: 'cancel' })).status, 409);
  assert.equal((await put(u2, s.id, { action: 'resolve' })).status, 200);
});

T('Warning olayı cancel/resolve edilebilir (deadline yok)', async () => {
  const u = await ownerWithDevice(); await enable(u);
  await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-3000) }));
  const w = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
  assert.equal((await put(u, w.id, { action: 'resolve' })).status, 200);
  const u2 = await ownerWithDevice(); await enable(u2);
  await measure(u2, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-3000) }));
  const w2 = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u2.id]);
  assert.equal((await put(u2, w2.id, { action: 'cancel' })).status, 200);
});

T('cancel/resolve doğrulama: action, reason, id, sahiplik, rol', async () => {
  const u = await ownerWithDevice();
  const a = (await phoneEvent(u, u.deviceId)).json.data.event;
  for (const act of [undefined, null, '', 'close', 'CANCEL', 5]) assert.equal((await put(u, a.id, act === undefined ? {} : { action: act })).status, 422, `action ${act}`);
  assert.equal((await put(u, a.id, { action: 'cancel', resolution_reason: 'x'.repeat(256) })).status, 422);
  assert.equal((await put(u, a.id, { action: 'cancel', resolution_reason: 5 })).status, 422);
  assert.equal((await put(u, a.id, { action: 'cancel', resolution_reason: '' })).status, 422);
  assert.equal((await put(u, 'abc', { action: 'cancel' })).status, 400);
  assert.equal((await put(u, '0', { action: 'cancel' })).status, 400);
  assert.equal((await put(u, '999999999', { action: 'cancel' })).status, 404);
  const other = await ownerWithDevice();
  assert.equal((await put(other, a.id, { action: 'cancel' })).status, 404, 'başka hesabın olayı');
  const f = await addFollower(u, u.profileId);
  assert.equal((await put(f, a.id, { action: 'cancel' })).status, 403, 'takipçi olayı değiştiremez');
  assert.equal((await evOf(a.id)).status, 'pending');
  assert.equal((await put(u, a.id, { action: 'cancel', resolution_reason: 'ş'.repeat(255) })).status, 200, '255 kod noktası kabul');
});

T('resolution_reason 255 emoji (kod noktası) kabul edilir, kesilmez', async () => {
  const u = await ownerWithDevice();
  const a = (await phoneEvent(u, u.deviceId)).json.data.event;
  const reason = '😀'.repeat(255);
  const r = await put(u, a.id, { action: 'cancel', resolution_reason: reason });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.resolution_reason, reason);
});

T('Eşzamanlı iki cancel: 1x200 + 1x409', async () => {
  const u = await ownerWithDevice();
  const a = (await phoneEvent(u, u.deviceId)).json.data.event;
  const rs = await Promise.all([put(u, a.id, { action: 'cancel' }), put(u, a.id, { action: 'cancel' })]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
});

T('Eşzamanlı cancel ve worker (deadline geçmiş): tutarlı son durum; cancel kabul edildiyse escalated olmaz', async () => {
  for (let i = 0; i < 3; i++) {
    const u = await ownerWithDevice();
    const a = (await phoneEvent(u, u.deviceId)).json.data.event;
    await q('UPDATE events SET created_at=UTC_TIMESTAMP(3)-INTERVAL 2 MINUTE, deadline_at=UTC_TIMESTAMP(3)+INTERVAL 1 SECOND WHERE id=?', [a.id]);
    await new Promise((r) => setTimeout(r, 900));
    const [c] = await Promise.all([put(u, a.id, { action: 'cancel' }), processExpiredPendingEvents()]);
    const e = await evOf(a.id);
    if (c.status === 200) assert.equal(e.status, 'cancelled');
    else { assert.equal(c.status, 409); assert.equal(e.status, 'escalated'); }
  }
});

// ---------- Worker ----------
T('Worker: süresi dolan pending kritik escalated; countdown bildirimi cancelled; emergency owner+takipçi', async () => {
  const u = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  const a = (await phoneEvent(u, u.deviceId)).json.data.event;
  let notes = await notesOf(a.id);
  assert.deepEqual(notes.map((n) => [String(n.recipient_user_id), n.delivery_stage, n.status]), [[u.id, 'countdown', 'queued']]);
  assert.equal(await processExpiredPendingEvents(), 0, 'süresi dolmamış dokunulmaz');
  assert.equal((await evOf(a.id)).status, 'pending');
  await expire(a.id);
  const n = await processExpiredPendingEvents();
  assert.ok(n >= 1);
  const e = await evOf(a.id);
  assert.equal(e.status, 'escalated'); assert.equal(e.resolved_at, null);
  notes = await notesOf(a.id);
  const cd = notes.find((x) => x.delivery_stage === 'countdown');
  assert.equal(cd.status, 'cancelled');
  const em = notes.filter((x) => x.delivery_stage === 'emergency');
  assert.deepEqual(em.map((x) => String(x.recipient_user_id)).sort(), [u.id, f.id].sort());
  assert.ok(em.every((x) => x.status === 'queued' && x.type === 'fall' && x.severity === 'critical'));
  assert.equal(await processExpiredPendingEvents(), 0, 'ikinci çalıştırma idempotent');
  assert.equal((await notesOf(a.id)).filter((x) => x.delivery_stage === 'emergency').length, 2);
});

T('Worker: warning, cancelled, resolved olaylara dokunmaz', async () => {
  const u = await ownerWithDevice(); await enable(u);
  await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-3000) }));
  const w = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
  await q('UPDATE events SET created_at=UTC_TIMESTAMP(3)-INTERVAL 2 MINUTE WHERE id=?', [w.id]);
  const c = (await phoneEvent(u, u.deviceId, { event_key: 'WC' })).json.data.event;
  await put(u, c.id, { action: 'cancel' });
  await q('UPDATE events SET created_at=UTC_TIMESTAMP(3)-INTERVAL 2 MINUTE, deadline_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE id=?', [c.id]);
  await processExpiredPendingEvents();
  assert.equal((await evOf(w.id)).status, 'pending');
  assert.equal((await evOf(c.id)).status, 'cancelled');
});

T('Worker: LIMIT 20 — 25 süresi dolmuş olay iki turda escalated (20 + 5)', async () => {
  const users = [];
  for (let i = 0; i < 25; i++) { const u = await ownerWithDevice(); users.push(u); const a = (await phoneEvent(u, u.deviceId)).json.data.event; u.ev = a.id; }
  // Önceki testlerden kalan süresi dolmuş olay bırakmamak için hepsini işlemden geçir
  await q('UPDATE events SET created_at=UTC_TIMESTAMP(3)-INTERVAL 2 MINUTE, deadline_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE id IN (?)', [users.map((u) => u.ev)]);
  let total = 0, rounds = 0;
  while (rounds < 5) { const n = await processExpiredPendingEvents(); if (!n) break; total += n; rounds++; }
  assert.ok(total >= 25, `toplam ${total}`);
  const left = await q("SELECT COUNT(*) c FROM events WHERE id IN (?) AND status='pending'", [users.map((u) => u.ev)]);
  assert.equal(Number(left[0].c), 0);
});

T('Worker: eşzamanlı iki çalıştırma bildirimi çoğaltmaz', async () => {
  const u = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  const a = (await phoneEvent(u, u.deviceId)).json.data.event;
  await expire(a.id);
  const [x, y] = await Promise.all([processExpiredPendingEvents(), processExpiredPendingEvents()]);
  assert.equal(x + y >= 1, true);
  const em = (await notesOf(a.id)).filter((n) => n.delivery_stage === 'emergency');
  assert.equal(em.length, 2);
  assert.ok(f.id);
});

T('Worker: izin süresi dolmadan iptal edilen takipçi emergency almaz', async () => {
  const u = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  const a = (await phoneEvent(u, u.deviceId)).json.data.event;
  await api(`/access/${f.accessId}`, { method: 'DELETE', token: u.token });
  await expire(a.id);
  await processExpiredPendingEvents();
  const em = (await notesOf(a.id)).filter((n) => n.delivery_stage === 'emergency');
  assert.deepEqual(em.map((n) => String(n.recipient_user_id)), [u.id]);
});

T('Worker: pasif (hesabı silinmiş) takipçi için bildirim üretilmez', async () => {
  const u = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  const a = (await phoneEvent(u, u.deviceId)).json.data.event;
  await q('UPDATE users SET is_active=FALSE WHERE id=?', [f.id]);
  await expire(a.id); await processExpiredPendingEvents();
  const em = (await notesOf(a.id)).filter((n) => n.delivery_stage === 'emergency');
  assert.deepEqual(em.map((n) => String(n.recipient_user_id)), [u.id]);
});

// ---------- Liste / filtre / sayfalama / detay ----------
const seedEvents = async () => {
  const u = await ownerWithDevice(); await enable(u);
  const f = await addFollower(u, u.profileId);
  const mk = async (o) => phoneEvent(u, u.deviceId, o);
  const base = Date.now();
  const at = (ms) => new Date(base - ms).toISOString();
  const e1 = (await mk({ event_key: 'L1', event_type: 'manual_sos', activity_code: 'rest', detected_at: at(5 * 24 * 3600e3) })).json.data.event;
  await put(u, e1.id, { action: 'resolve' });
  const e2 = (await mk({ event_key: 'L2', event_type: 'manual_sos', activity_code: 'rest', detected_at: at(3 * 24 * 3600e3) })).json.data.event;
  await put(u, e2.id, { action: 'resolve' });
  const e3 = (await mk({ event_key: 'L3', event_type: 'fall', activity_code: 'rest', detected_at: at(2 * 24 * 3600e3) })).json.data.event;
  await put(u, e3.id, { action: 'cancel' });
  const e4 = (await mk({ event_key: 'L4', event_type: 'fall', activity_code: 'safe_fall_test', detected_at: at(60000) })).json.data.event;
  await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-1500) }));
  const w = await q1("SELECT id FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
  return { u, f, ids: { e1: e1.id, e2: e2.id, e3: e3.id, e4: e4.id, w: String(w.id) } };
};

T('Liste: sıralama detected_at DESC, id DESC; filtreler status/event_type/severity; toplam/sayfa', async () => {
  const { u, ids } = await seedEvents();
  const all = (await api('/me/events', { token: u.token })).json.data;
  assert.equal(all.pagination.total, 5);
  const order = all.events.map((e) => e.id);
  assert.deepEqual(order, [ids.w, ids.e4, ids.e3, ids.e2, ids.e1], 'detected_at DESC');
  const times = all.events.map((e) => new Date(e.detected_at).getTime());
  assert.deepEqual([...times].sort((a, b) => b - a), times);
  const by = async (qs) => (await api(`/me/events?${qs}`, { token: u.token })).json.data;
  assert.equal((await by('status=resolved')).pagination.total, 2);
  assert.equal((await by('status=cancelled')).pagination.total, 1);
  assert.equal((await by('status=pending')).pagination.total, 2);
  assert.equal((await by('event_type=fall')).pagination.total, 2);
  assert.equal((await by('event_type=manual_sos')).pagination.total, 2);
  assert.equal((await by('event_type=high_heart_rate')).pagination.total, 1);
  assert.equal((await by('severity=warning')).pagination.total, 1);
  assert.equal((await by('severity=critical')).pagination.total, 4);
  assert.equal((await by('event_type=fall&status=cancelled')).pagination.total, 1);
  assert.equal((await by('event_type=high_stress')).pagination.total, 0);
  assert.equal((await by('event_type=high_stress')).pagination.total_pages, 0);
});

T('Aynı detected_at: id DESC ikinci sıralama', async () => {
  const u = await ownerWithDevice();
  const t = iso(-60000);
  const a = (await phoneEvent(u, u.deviceId, { event_key: 'E1', event_type: 'manual_sos', activity_code: 'rest', detected_at: t })).json.data.event;
  await put(u, a.id, { action: 'resolve' });
  const b = (await phoneEvent(u, u.deviceId, { event_key: 'E2', event_type: 'manual_sos', activity_code: 'rest', detected_at: t })).json.data.event;
  const l = (await api('/me/events', { token: u.token })).json.data.events.map((e) => e.id);
  assert.deepEqual(l, [b.id, a.id]);
});

T('Sayfalama: limit/page/total_pages; limit>100 100\'e sınırlanır; taşan sayfa boş liste', async () => {
  const { u } = await seedEvents();
  const p1 = (await api('/me/events?limit=2&page=1', { token: u.token })).json.data;
  assert.equal(p1.events.length, 2); assert.equal(p1.pagination.total_pages, 3); assert.equal(p1.pagination.limit, 2);
  const p3 = (await api('/me/events?limit=2&page=3', { token: u.token })).json.data;
  assert.equal(p3.events.length, 1);
  const p9 = (await api('/me/events?limit=2&page=9', { token: u.token })).json.data;
  assert.equal(p9.events.length, 0); assert.equal(p9.pagination.total, 5);
  const big = (await api('/me/events?limit=500', { token: u.token })).json.data;
  assert.equal(big.pagination.limit, 100);
  const ids = new Set([...p1.events, ...p3.events, ...(await api('/me/events?limit=2&page=2', { token: u.token })).json.data.events].map((e) => e.id));
  assert.equal(ids.size, 5);
});

T('Taşan sayfalama 400 (page çok büyük)', async () => {
  const { u } = await seedEvents();
  const r = await api('/me/events?page=9007199254740991&limit=100', { token: u.token });
  assert.equal(r.status, 400, r.text);
  const r2 = await api('/me/events?page=99999999999999999999&limit=100', { token: u.token });
  assert.equal(r2.status, 400, `çok büyük page: ${r2.status}`);
});

T('Geçersiz filtreler 400: status/event_type/severity, dizi filtre, tarih, ters aralık', async () => {
  const { u } = await seedEvents();
  const bad = ['status=foo', 'status=', 'event_type=bar', 'event_type=FALL', 'severity=low', 'severity=Critical', 'status[]=pending', 'status=pending&status=resolved', 'event_type[a]=fall',
    'start_date=2026-02-30', 'start_date=abc', 'end_date=2026-13-01', 'start_date=2026-12-10&end_date=2026-12-01', 'start_date=2026-12-01T10:00:00', 'start_date=2026-12-01T25:00:00Z', 'start_date[]=2026-12-01', 'end_date='];
  for (const qs of bad) {
    const r = await api(`/me/events?${qs}`, { token: u.token });
    assert.equal(r.status, 400, `${qs} -> ${r.status} ${r.text.slice(0, 120)}`);
  }
});

T('Tarih filtresi: detected_at üzerinde, sınırlar dahil (YYYY-MM-DD ve saat dilimli ISO)', async () => {
  const u = await ownerWithDevice();
  const day = new Date(Date.now() - 2 * 24 * 3600e3);
  const ymd = day.toISOString().slice(0, 10);
  const mk = async (k, ts) => { const e = (await phoneEvent(u, u.deviceId, { event_key: k, event_type: 'manual_sos', activity_code: 'rest', detected_at: ts })).json.data.event; await put(u, e.id, { action: 'resolve' }); return e.id; };
  const a = await mk('D0', `${ymd}T00:00:00.000Z`);
  const b = await mk('D1', `${ymd}T23:59:59.999Z`);
  const c = await mk('D2', new Date(Date.parse(`${ymd}T23:59:59.999Z`) + 1).toISOString());
  const prev = await mk('D3', new Date(Date.parse(`${ymd}T00:00:00.000Z`) - 1).toISOString());
  const ids = async (qs) => (await api(`/me/events?${qs}`, { token: u.token })).json.data.events.map((e) => e.id).sort();
  const iA = `${ymd}T00:00:00.000Z`, iB = `${ymd}T23:59:59.999Z`;
  assert.deepEqual(await ids(`start_date=${iA}&end_date=${iB}`), [a, b].sort(), 'ISO sınırları dahil');
  assert.deepEqual(await ids(`start_date=${iA}`), [a, b, c].sort());
  assert.deepEqual(await ids(`end_date=${iB}`), [a, b, prev].sort());
  assert.deepEqual(await ids(`start_date=${ymd}`), [a, b, c].sort(), 'YYYY-MM-DD start_date günün başlangıcı');
  assert.deepEqual(await ids(`start_date=${ymd}T00:00:00.000Z&end_date=${ymd}T00:00:00.000Z`), [a].sort(), 'tam an dahil');
  assert.deepEqual(await ids(`start_date=${encodeURIComponent(`${ymd}T03:00:00.000+03:00`)}&end_date=${encodeURIComponent(`${ymd}T03:00:00.000+03:00`)}`), [a].sort(), 'saat dilimi dönüşümü');
});

T('end_date=YYYY-MM-DD o günün tamamını kapsar (§1, v1.15)', async () => {
  const u = await ownerWithDevice();
  const ymd = new Date(Date.now() - 2 * 24 * 3600e3).toISOString().slice(0, 10);
  const e = (await phoneEvent(u, u.deviceId, { event_key: 'DD', event_type: 'manual_sos', activity_code: 'rest', detected_at: `${ymd}T15:30:00.000Z` })).json.data.event;
  const r = await api(`/me/events?start_date=${ymd}&end_date=${ymd}`, { token: u.token });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.data.events.map((x) => x.id), [e.id], 'aynı gün start_date=end_date=YYYY-MM-DD gün içindeki olayı döndürmeli');
});

T('Tarih aralığı 7 günle sınırlı değildir (eski geçmiş sorgulanabilir)', async () => {
  const u = await ownerWithDevice();
  const e = (await phoneEvent(u, u.deviceId, { event_type: 'manual_sos', activity_code: 'rest' })).json.data.event;
  await q('UPDATE events SET detected_at=UTC_TIMESTAMP(3)-INTERVAL 400 DAY, created_at=LEAST(created_at, UTC_TIMESTAMP(3)-INTERVAL 400 DAY) WHERE id=?', [e.id]).catch(() => {});
  const r = await api('/me/events?start_date=2020-01-01&end_date=2030-01-01', { token: u.token });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.pagination.total, 1);
});

T('Detay: sahip 200; takipçi izinli 200; izin iptali 404; başka hesap 404; geçersiz id 400', async () => {
  const { u, f, ids } = await seedEvents();
  const get = (t, id) => api(`/events/${id}`, { token: t.token });
  const o = await get(u, ids.e4);
  assert.equal(o.status, 200, o.text);
  assert.deepEqual(Object.keys(o.json.data.event).sort(), EVENT_KEYS);
  assert.equal((await get(f, ids.e4)).status, 200);
  const stranger = await register({ role: 'follower' });
  assert.equal((await get(stranger, ids.e4)).status, 404);
  assert.equal((await api(`/events/${ids.e4}`)).status, 401);
  for (const bad of ['abc', '0', '-1', '1.5', '1e3']) assert.equal((await get(u, bad)).status, 400, bad);
  assert.equal((await get(u, '999999999')).status, 404);
  await api(`/access/${f.accessId}`, { method: 'DELETE', token: u.token });
  assert.equal((await get(f, ids.e4)).status, 404);
  assert.equal((await get(u, ids.e4)).status, 200);
});

T('Detay: profil silinince takipçi 404, sahip geçmişi okur', async () => {
  const u = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  const e = (await phoneEvent(u, u.deviceId)).json.data.event;
  assert.equal((await api(`/profiles/${u.profileId}`, { method: 'DELETE', token: u.token })).status, 200);
  assert.equal((await api(`/events/${e.id}`, { token: f.token })).status, 404);
  assert.equal((await api(`/events/${e.id}`, { token: u.token })).status, 200);
  const list = await api(`/me/events`, { token: u.token });
  assert.equal(list.json.data.pagination.total, 1, 'sahip silinmiş profil geçmişini listeler');
  const pe = await api(`/profiles/${u.profileId}/events`, { token: u.token });
  assert.equal(pe.status, 404);
});

T('Takipçi /users/:id/events: yalnız izinli profillerin birleşimi; profilsiz ve başka profil olayı yok; profile_id ile genişletilemez', async () => {
  const u = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  const p2 = await newProfile(u, 'Gizli'); const d2 = await newDevice(u); await pairDevice(u, p2, d2);
  const free = await newDevice(u);
  const a = (await phoneEvent(u, u.deviceId, { event_key: 'V1' })).json.data.event;
  await phoneEvent(u, d2, { event_key: 'V2' });
  await phoneEvent(u, free, { event_key: 'V3' });
  const r = await api(`/users/${u.id}/events`, { token: f.token });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.data.events.map((e) => e.id), [a.id]);
  const r2 = await api(`/users/${u.id}/events?profile_id=${p2}`, { token: f.token });
  assert.equal(r2.status, 200);
  assert.deepEqual(r2.json.data.events.map((e) => e.id), [a.id], 'profil parametresi kapsamı genişletmez');
  const stranger = await register({ role: 'follower' });
  const r3 = await api(`/users/${u.id}/events`, { token: stranger.token });
  assert.ok([403, 404].includes(r3.status), `${r3.status}`);
  const own = await api('/me/events', { token: u.token });
  assert.equal(own.json.data.pagination.total, 3, 'sahip hepsini görür');
});

T('/profiles/:id/events: sahip ve izinli takipçi okur; filtre/sayfalama aynı; yetkisiz 404', async () => {
  const u = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  await phoneEvent(u, u.deviceId, { event_key: 'PE1' });
  const r = await api(`/profiles/${u.profileId}/events?limit=1&status=pending&event_type=fall`, { token: f.token });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.events.length, 1);
  assert.equal(r.json.data.events[0].profile_id, u.profileId);
  const o = await ownerWithDevice();
  assert.equal((await api(`/profiles/${u.profileId}/events`, { token: o.token })).status, 404);
  assert.equal((await api(`/profiles/${u.profileId}/events?status=zzz`, { token: u.token })).status, 400);
  assert.equal((await api(`/profiles/abc/events`, { token: u.token })).status, 400);
});

T('Takipçi için test olayı: /users/:id/events listesinde test olayı gizli mi? (sözleşme: bildirim yok; liste izne bağlı)', async () => {
  const u = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  await phoneEvent(u, u.deviceId, { event_key: 'TEST-1', activity_code: 'safe_fall_test' });
  const r = await api(`/users/${u.id}/events`, { token: f.token });
  assert.equal(r.status, 200);
  // Sözleşme test olayının takipçiye listelenmesini yasaklamıyor; yalnız bildirimi ve active_event_count'u dışlar.
  // Burada yalnızca bildirim listesinde görünmediğini doğruluyoruz.
  const n = await api('/me/notifications', { token: f.token });
  assert.equal(n.json.data.notifications.length, 0);
});

await runSuite('events', cases);
