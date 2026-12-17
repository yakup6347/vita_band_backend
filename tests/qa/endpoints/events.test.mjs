// Sözleşme testi (alan: events): endpoint.md §1, §2.5, §7, §8, §10, §11, §12, §13.
//   bash tests/qa/reset-db.sh qa_ep_events_test
//   QA_DB=qa_ep_events_test node tests/qa/endpoints/events.test.mjs
import assert from 'node:assert/strict';
import { runSuite, api, register, ownerWithDevice, sample, uniq, iso, pool } from '../harness.mjs';
const { processExpiredPendingEvents } = await import('../../../src/workers/event.worker.js');
const { processQueuedPushNotifications } = await import('../../../src/workers/push.worker.js');

const cases = [];
let current = '';
const noDetails = new Map(); // §12: 422 details alan listesi içermeli; eksik olanlar sonda tek vakada raporlanır
const T = (t, f) => cases.push([t, async () => { current = t; return f(); }]);

// ---------- yardımcılar ----------
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const TYPES = {
  id: (v) => typeof v === 'string' && /^\d+$/.test(v),
  'id?': (v) => v === null || (typeof v === 'string' && /^\d+$/.test(v)),
  s: (v) => typeof v === 'string',
  's?': (v) => v === null || typeof v === 'string',
  b: (v) => typeof v === 'boolean',
  i: (v) => Number.isInteger(v),
  d: (v) => typeof v === 'string' && ISO.test(v),
  'd?': (v) => v === null || (typeof v === 'string' && ISO.test(v)),
  o: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
};
const shape = (obj, spec, label = 'nesne') => {
  assert.ok(TYPES.o(obj), `${label} nesne değil: ${JSON.stringify(obj)}`);
  assert.deepEqual(Object.keys(obj).sort(), Object.keys(spec).sort(), `${label} anahtar kümesi`);
  for (const [k, t] of Object.entries(spec)) assert.ok(TYPES[t](obj[k]), `${label}.${k} (${t}) = ${JSON.stringify(obj[k])}`);
};
const EVENT_SPEC = {
  id: 'id', user_id: 'id', device_id: 'id', measurement_id: 'id?', event_key: 's', event_type: 's', activity_code: 's?', is_test: 'b', status: 's',
  detected_at: 'd', countdown_seconds: 'i', deadline_at: 'd?', resolved_at: 'd?', resolution_reason: 's?', created_at: 'd', updated_at: 'd',
  profile_id: 'id?', severity: 's', description: 's?', last_detected_at: 'd?', condition_cleared_at: 'd?',
};
const PAGE_SPEC = { page: 'i', limit: 'i', total: 'i', total_pages: 'i' };
const CONTACT_SPEC = { id: 'id', user_id: 'id', linked_user_id: 'id?', full_name: 's', phone_number: 's?', priority: 'i', is_active: 'b', phone_verified_at: 'd?', created_at: 'd', updated_at: 'd' };
const TOKEN_SPEC = { id: 'id', user_id: 'id', provider: 's', platform: 's', installation_id: 's', is_active: 'b', created_at: 'd', updated_at: 'd', last_registered_at: 'd', last_used_at: 'd?', revoked_at: 'd?', token_version: 'i', invalidated_at: 'd?', last_error_code: 's?' };
const NOTE_SPEC = {
  id: 'id', event_id: 'id', profile_id: 'id?', recipient_user_id: 'id', recipient_contact_id: 'id?', title: 's', message: 's', type: 's', event_type: 's', severity: 's',
  delivery_stage: 's', navigation: 'o', channel: 's', status: 's', sent_at: 'd?', read_at: 'd?', provider_message_id: 's?', created_at: 'd', updated_at: 'd', expires_at: 'd?', delivery: 'o',
};
const PREF_FIELDS = ['push_enabled', 'sos_enabled', 'fall_enabled', 'critical_enabled', 'warning_enabled', 'sound_enabled', 'vibration_enabled'];
const PREF_DEFAULTS = { push_enabled: true, sos_enabled: true, fall_enabled: true, critical_enabled: true, warning_enabled: false, sound_enabled: true, vibration_enabled: true };

const ok = (r, status, msg) => {
  assert.equal(r.status, status, `HTTP ${r.status} (beklenen ${status}): ${r.text}`);
  if (status < 400) {
    assert.equal(r.json?.success, true);
    if (msg !== undefined) assert.equal(r.json.message, msg);
    assert.ok(typeof r.json.message === 'string' && r.json.data !== undefined);
  }
};
const fail = (r, status, code, field) => {
  assert.equal(r.status, status, `HTTP ${r.status} (beklenen ${status}): ${r.text}`);
  assert.equal(r.json?.success, false);
  assert.deepEqual(Object.keys(r.json).sort(), ['error', 'message', 'success']);
  assert.deepEqual(Object.keys(r.json.error).sort(), ['code', 'details']);
  assert.equal(typeof r.json.message, 'string');
  assert.equal(r.json.error.code, code || ({ 400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT', 422: 'VALIDATION_ERROR' })[status]);
  if (field !== undefined) {
    if (r.json.error.details === null && status === 422) { noDetails.set(r.json.message, `${field} :: ${current.slice(0, 40)}`); return; }
    assert.ok(Array.isArray(r.json.error.details), `details dizi olmalı (§12): ${r.text}`);
    assert.ok(r.json.error.details.some((d) => d.field === field), `details[].field=${field} yok: ${JSON.stringify(r.json.error.details)}`);
  }
};
const q = async (sql, params = []) => (await pool.query(sql, params))[0];
const q1 = async (sql, params = []) => (await q(sql, params))[0];

const mon = () => register({ role: 'monitored' });
const fol = () => register({ role: 'follower' });
const newProfile = async (u, name = 'Ek') => {
  const r = await api('/profiles', { method: 'POST', token: u.token, body: { first_name: name, last_name: 'Test' } });
  assert.equal(r.status, 201, r.text);
  return r.json.data.profile.id;
};
const newDevice = async (u) => {
  const r = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: uniq('GB'), name: 'QA' } });
  assert.equal(r.status, 201, r.text);
  return r.json.data.device.id;
};
const pair = (u, pid, did) => api(`/profiles/${pid}/devices`, { method: 'POST', token: u.token, body: { device_id: did } });
const invite = async (owner, pid, viewer) => {
  const r = await api(`/profiles/${pid}/access`, { method: 'POST', token: owner.token, body: { viewer_id: viewer.id } });
  assert.equal(r.status, 201, r.text);
  return r.json.data.id;
};
const respond = (viewer, accessId, action) => api(`/access/${accessId}`, { method: 'PUT', token: viewer.token, body: { action } });
// accepted | pending | rejected | revoked
const viewerFor = async (owner, pid, state = 'accepted', role = 'follower') => {
  const v = await register({ role });
  const id = await invite(owner, pid, v);
  if (state !== 'pending') {
    if (state === 'rejected') assert.equal((await respond(v, id, 'reject')).status, 200);
    else {
      assert.equal((await respond(v, id, 'accept')).status, 200);
      if (state === 'revoked') assert.equal((await api(`/access/${id}`, { method: 'DELETE', token: owner.token })).status, 200);
    }
  }
  return { ...v, accessId: id };
};
const postEvent = (u, body, deviceId = u.deviceId) => api(`/me/devices/${deviceId}/events`, { method: 'POST', token: u.token, body });
const evBody = (o = {}) => ({ event_key: uniq('EK'), event_type: 'fall', detected_at: iso(-1000), activity_code: 'slow_walk', ...o });
const fallEvent = async (u, o = {}) => { const r = await postEvent(u, evBody(o)); assert.equal(r.status, 201, r.text); return r.json.data.event; };
const sosEvent = async (u, o = {}) => fallEvent(u, { event_type: 'manual_sos', activity_code: 'rest', ...o });
const putEvent = (u, id, body) => api(`/me/events/${id}`, { method: 'PUT', token: u.token, body });
const measure = (u, items) => api(`/me/devices/${u.deviceId}/measurements`, { method: 'POST', token: u.token, body: { measurements: Array.isArray(items) ? items : [items] } });
const THR = (o = {}) => ({
  hr_critical_low_bpm: 50, hr_warning_low_bpm: 60, hr_warning_high_bpm: 100, hr_critical_high_bpm: 120,
  spo2_critical_low_percent: 91, spo2_warning_low_percent: 95, gsr_warning_delta_pct: 10, gsr_high_delta_pct: 20,
  is_enabled: true, activity_id: 0,
  fall_thresholds: { freefall_threshold_mps2: 3, impact_threshold_mps2: 18, still_std_threshold_mps2: 1.4, still_duration_ms: 1000 },
  ...o,
});
const enable = async (u, o = {}) => { const r = await api(`/profiles/${u.profileId}/thresholds`, { method: 'PUT', token: u.token, body: THR(o) }); assert.equal(r.status, 200, r.text); };
const meas = async (u, o) => { const s = sample(o); const r = await measure(u, s); assert.ok(r.status === 200 || r.status === 201, r.text); return s; };
const eventsOf = async (u, qs = '') => { const r = await api(`/me/events${qs}`, { token: u.token }); ok(r, 200); return r.json.data.events; };
const notesOf = (eventId) => q('SELECT * FROM notifications WHERE event_id=? ORDER BY id', [eventId]);
const expire = (id) => q('UPDATE events SET created_at=UTC_TIMESTAMP(3)-INTERVAL 2 MINUTE, deadline_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE id=?', [id]);
const prefs = (u, body) => api('/me/notification-preferences', { method: body ? 'PUT' : 'GET', token: u.token, ...(body ? { body } : {}) });
const regToken = (u, body = {}) => api('/me/push-tokens', { method: 'POST', token: u.token, body: { provider: 'fcm', platform: 'android', installation_id: uniq('INST'), token: uniq('TOK'), ...body } });
const myNotes = async (u, qs = '') => { const r = await api(`/me/notifications${qs}`, { token: u.token }); ok(r, 200); return r.json.data.notifications; };

// ================= §1 genel: kimlik doğrulama =================
T('[hazırlık] süresi dolmuş eski olaylar yok', async () => { for (let i = 0; i < 20; i++) if (!await processExpiredPendingEvents()) break; });

T('§1 401: kapsamdaki TÜM uçlar token yok / bozuk token ile 401 UNAUTHORIZED', async () => {
  const routes = [
    ['POST', '/me/devices/1/events'], ['GET', '/me/events'], ['PUT', '/me/events/1'], ['GET', '/events/1'], ['GET', '/profiles/1/events'], ['GET', '/users/1/events'],
    ['GET', '/me/contacts'], ['POST', '/me/contacts'], ['DELETE', '/me/contacts/1'], ['POST', '/me/push-tokens'], ['DELETE', '/me/push-tokens/1'],
    ['GET', '/me/notifications'], ['PUT', '/me/notifications/1/read'], ['GET', '/me/notification-preferences'], ['PUT', '/me/notification-preferences'],
  ];
  for (const [method, p] of routes) {
    for (const headers of [{}, { Authorization: 'Bearer' }, { Authorization: 'Bearer abc.def.ghi' }, { Authorization: 'Basic Zm9vOmJhcg==' }, { Authorization: 'garbage' }]) {
      const r = await api(p, { method, headers, body: ['GET', 'DELETE'].includes(method) ? undefined : {} });
      assert.equal(r.status, 401, `${method} ${p} ${JSON.stringify(headers)} -> ${r.status} ${r.text}`);
      fail(r, 401);
    }
  }
});

T('§1/§3.13 rol: follower /me/events, olay oluşturma, kişiler için 403; push-token/bildirim/tercih her rolde açık', async () => {
  const f = await fol();
  for (const [method, p, body] of [
    ['POST', '/me/devices/1/events', evBody()], ['GET', '/me/events'], ['PUT', '/me/events/1', { action: 'cancel' }],
    ['GET', '/me/contacts'], ['POST', '/me/contacts', { full_name: 'A', phone_number: '+905551112233' }], ['DELETE', '/me/contacts/1'],
  ]) fail(await api(p, { method, token: f.token, body }), 403);
  fail(await api(`/users/${f.id}/events`, { token: f.token }), 403);
  ok(await regToken(f), 201);
  ok(await api('/me/notifications', { token: f.token }), 200);
  ok(await prefs(f), 200);
  ok(await prefs(f, { ...PREF_DEFAULTS, sos_enabled: false }), 200);
});

// ================= §7.1 POST /me/devices/:deviceId/events =================
T('§7.1 fall happy path: 201, mesaj, tam anahtar kümesi/tipler, 30 sn sunucu geri sayımı, deduplicated=false', async () => {
  const u = await ownerWithDevice();
  const t0 = Date.now();
  const body = evBody({ detected_at: iso(-5000) });
  const r = await postEvent(u, body);
  ok(r, 201, 'Acil durum olayı oluşturuldu.');
  assert.deepEqual(Object.keys(r.json.data).sort(), ['deduplicated', 'event']);
  assert.equal(r.json.data.deduplicated, false);
  const e = r.json.data.event;
  shape(e, EVENT_SPEC, 'event');
  assert.equal(e.user_id, u.id); assert.equal(e.device_id, u.deviceId); assert.equal(e.profile_id, u.profileId);
  assert.equal(e.event_key, body.event_key); assert.equal(e.event_type, 'fall'); assert.equal(e.activity_code, 'slow_walk');
  assert.equal(e.is_test, false); assert.equal(e.status, 'pending'); assert.equal(e.severity, 'critical');
  assert.equal(e.detected_at, body.detected_at); assert.equal(e.last_detected_at, body.detected_at);
  assert.equal(e.countdown_seconds, 30);
  assert.equal(new Date(e.deadline_at) - new Date(e.created_at), 30000);
  assert.ok(Math.abs(new Date(e.created_at) - t0) < 5000);
  assert.equal(e.resolved_at, null); assert.equal(e.resolution_reason, null); assert.equal(e.condition_cleared_at, null); assert.equal(e.measurement_id, null);
  assert.equal(e.description, 'Kritik: Olası düşme algılandı.');
});

T('§7.1 deadline_at sunucu kabul anından hesaplanır (geç gelen 6 gün önceki / 4 dk ileri detected_at kısaltmaz)', async () => {
  const u = await ownerWithDevice();
  const a = await fallEvent(u, { detected_at: iso(-6 * 24 * 3600 * 1000) });
  assert.equal(new Date(a.deadline_at) - new Date(a.created_at), 30000);
  const u2 = await ownerWithDevice();
  const b = await fallEvent(u2, { detected_at: iso(4 * 60000) });
  assert.equal(new Date(b.deadline_at) - new Date(b.created_at), 30000);
});

T('§7.1 manual_sos: 201, escalated, countdown 0, deadline_at = created_at, critical', async () => {
  const u = await ownerWithDevice();
  const e = await sosEvent(u);
  shape(e, EVENT_SPEC, 'event');
  assert.equal(e.event_type, 'manual_sos'); assert.equal(e.status, 'escalated'); assert.equal(e.severity, 'critical');
  assert.equal(e.countdown_seconds, 0); assert.equal(e.deadline_at, e.created_at);
  assert.equal(e.is_test, false); assert.equal(e.description, 'Kritik: Bileklikten SOS çağrısı gönderildi.');
});

T('§7.1 description: gönderilirse aynen kaydedilir; 500 kod noktası kabul, 501 ve boş metin 422', async () => {
  const u = await ownerWithDevice();
  const e = await fallEvent(u, { description: 'Merdivenden düştü' });
  assert.equal(e.description, 'Merdivenden düştü');
  const u2 = await ownerWithDevice();
  fail(await postEvent(u2, evBody({ description: 'x'.repeat(501) })), 422, 'VALIDATION_ERROR', 'description');
  const u5 = await ownerWithDevice();
  const big = await postEvent(u5, evBody({ description: '😀'.repeat(500) }));
  ok(big, 201); assert.equal([...big.json.data.event.description].length, 500);
  fail(await postEvent(u2, evBody({ description: '' })), 422, 'VALIDATION_ERROR', 'description');
  fail(await postEvent(u2, evBody({ description: 5 })), 422, 'VALIDATION_ERROR', 'description');
  const n = await postEvent(u2, evBody({ description: null }));
  assert.equal(n.status, 201, n.text);
  assert.equal(n.json.data.event.description, 'Kritik: Olası düşme algılandı.');
});

T('§7.1 idempotency: aynı event_key + aynı gövde -> 200 deduplicated=true aynı olay; farklı tür/zaman/aktivite/açıklama -> 409', async () => {
  const u = await ownerWithDevice();
  const body = evBody();
  const a = await postEvent(u, body);
  ok(a, 201);
  const b = await postEvent(u, body);
  ok(b, 200);
  assert.equal(b.json.data.deduplicated, true);
  shape(b.json.data.event, EVENT_SPEC, 'event');
  assert.deepEqual(b.json.data.event, a.json.data.event);
  assert.equal(Number((await q('SELECT COUNT(*) c FROM events WHERE device_id=?', [u.deviceId]))[0].c), 1);
  for (const o of [{ event_type: 'manual_sos' }, { detected_at: iso(-2000) }, { activity_code: 'rest' }, { description: 'başka' }]) {
    fail(await postEvent(u, { ...body, ...o }), 409);
  }
});

T('§7.1 event_key cihaz başına benzersiz: aynı anahtar başka hesapta bağımsız 201; büyük/küçük harf farklı anahtardır', async () => {
  const a = await ownerWithDevice(), b = await ownerWithDevice();
  const key = uniq('Key');
  ok(await postEvent(a, evBody({ event_key: key })), 201);
  ok(await postEvent(b, evBody({ event_key: key })), 201);
  const u = await ownerWithDevice();
  const k = uniq('CaSe');
  ok(await postEvent(u, evBody({ event_key: k, event_type: 'manual_sos', activity_code: 'rest' })), 201);
  const r = await postEvent(u, evBody({ event_key: k.toLowerCase(), event_type: 'manual_sos', activity_code: 'rest' }));
  assert.ok(r.status === 200 || r.status === 201, r.text);
  assert.equal(Number((await q('SELECT COUNT(*) c FROM event_ingestions WHERE device_id=? AND event_key IN (?,?)', [u.deviceId, k, k.toLowerCase()]))[0].c), 2, 'büyük/küçük harf farklı anahtar');
});

T('§7.1 aynı dönemde tek açık olay: farklı event_key ile ikinci fall 200 deduplicated aynı olay; manual_sos açıkken yeni anahtar da birleşir', async () => {
  const u = await ownerWithDevice();
  const a = await fallEvent(u);
  const r = await postEvent(u, evBody({ detected_at: iso(-500) }));
  ok(r, 200);
  assert.equal(r.json.data.deduplicated, true);
  assert.equal(r.json.data.event.id, a.id);
  assert.equal(Number((await q('SELECT COUNT(*) c FROM events WHERE device_id=? AND event_type=?', [u.deviceId, 'fall']))[0].c), 1);
  const s = await sosEvent(u);
  const s2 = await postEvent(u, evBody({ event_type: 'manual_sos', activity_code: 'rest' }));
  ok(s2, 200);
  assert.equal(s2.json.data.event.id, s.id);
});

T('§7.1/§7.4 kapanan olay: telefon fall ayrık olaydır, kapatıldıktan sonra yeni anahtarla yeni olay (201); manual_sos kapatılınca da yeni anahtarla yeni olay (201)', async () => {
  const u = await ownerWithDevice();
  const f = await fallEvent(u);
  ok(await putEvent(u, f.id, { action: 'cancel' }), 200);
  const again = await postEvent(u, evBody());
  ok(again, 201);
  assert.notEqual(again.json.data.event.id, f.id);
  assert.equal(again.json.data.event.status, 'pending');
  const s = await sosEvent(u);
  ok(await putEvent(u, s.id, { action: 'resolve' }), 200);
  const s2 = await postEvent(u, evBody({ event_type: 'manual_sos', activity_code: 'rest' }));
  ok(s2, 201);
  assert.notEqual(s2.json.data.event.id, s.id);
  assert.equal(s2.json.data.event.status, 'escalated');
});

T('§7.1/§7.2 telefon fall ayrıktır: daha yeni gözlem olsa da eski zamanlı yeni anahtarlı fall 201 açılır (409 değil)', async () => {
  const u = await ownerWithDevice(); await enable(u);
  await meas(u, { fall_candidate: true, heart_rate_bpm: 110, measured_at: iso(-1000) });
  const r = await postEvent(u, evBody({ detected_at: iso(-60000) }));
  ok(r, 201);
  assert.equal(r.json.data.event.event_type, 'fall');
  assert.equal(r.json.data.event.severity, 'critical');
});

T('§7.1 safe_fall_test: fall ve manual_sos is_test=true; kabul edilmiş takipçiye bildirim yok', async () => {
  const u = await ownerWithDevice();
  const f = await viewerFor(u, u.profileId);
  const e1 = await fallEvent(u, { activity_code: 'safe_fall_test' });
  assert.equal(e1.is_test, true); assert.equal(e1.status, 'pending'); assert.equal(e1.countdown_seconds, 30);
  const e2 = await sosEvent(u, { activity_code: 'safe_fall_test' });
  assert.equal(e2.is_test, true); assert.equal(e2.status, 'escalated');
  assert.notEqual(e1.id, e2.id);
  for (const e of [e1, e2]) {
    const notes = await notesOf(e.id);
    assert.ok(notes.every((n) => String(n.recipient_user_id) === u.id), 'test olayı yalnız sahibine');
    assert.ok(notes.every((n) => n.channel !== 'sms'));
  }
  assert.equal((await myNotes(f)).length, 0);
  // test olayı normal fall'ı bastırmaz (dönem kapsamı: profil + tür + test modu)
  const normal = await fallEvent(u);
  assert.equal(normal.is_test, false);
});

T('§7.1 validasyon: event_key (eksik, boş, sayı, 65 kod noktası, srv-/SRV- öneki) -> 422 details[].field=event_key; 64 kod noktası kabul', async () => {
  const u = await ownerWithDevice();
  const b = evBody(); delete b.event_key;
  fail(await postEvent(u, b), 422, 'VALIDATION_ERROR', 'event_key');
  for (const v of ['', '   ', 123, null, 'x'.repeat(65), '😀'.repeat(65), 'srv-abc', 'SRV-abc', 'Srv-1']) {
    fail(await postEvent(u, evBody({ event_key: v })), 422, 'VALIDATION_ERROR', 'event_key');
  }
  ok(await postEvent(u, evBody({ event_key: 'k'.repeat(64) })), 201);
  const u2 = await ownerWithDevice();
  ok(await postEvent(u2, evBody({ event_key: '😀'.repeat(64) })), 201);
});

T('§7.1 validasyon: event_type yalnız fall|manual_sos; high_stress/sunucu türleri/bilinmeyen/eksik -> 422 field=event_type', async () => {
  const u = await ownerWithDevice();
  for (const v of ['high_stress', 'high_heart_rate', 'low_heart_rate', 'low_spo2', 'FALL', 'x', '', null, 1]) {
    fail(await postEvent(u, evBody({ event_type: v })), 422, 'VALIDATION_ERROR', 'event_type');
  }
  const b = evBody(); delete b.event_type;
  fail(await postEvent(u, b), 422, 'VALIDATION_ERROR', 'event_type');
  assert.equal(Number((await q('SELECT COUNT(*) c FROM events WHERE device_id=?', [u.deviceId]))[0].c), 0);
});

T('§7.1/§13 validasyon: detected_at (eksik, biçim, geçersiz takvim, >5 dk ileri, >7 gün eski) -> 422 field=detected_at; sınır içi kabul', async () => {
  const u = await ownerWithDevice();
  const b = evBody(); delete b.detected_at;
  fail(await postEvent(u, b), 422, 'VALIDATION_ERROR', 'detected_at');
  for (const v of ['yarın', '2026-12-02', '2026-12-02 12:30:00', 1764678600000, null, '2026-02-30T10:00:00.000Z', '2026-12-02T24:00:00.000Z', iso(6 * 60000), iso(-(7 * 24 * 3600 * 1000 + 60000))]) {
    fail(await postEvent(u, evBody({ detected_at: v })), 422, 'VALIDATION_ERROR', 'detected_at');
  }
  const u2 = await ownerWithDevice();
  ok(await postEvent(u2, evBody({ detected_at: iso(4 * 60000) })), 201);
  const u3 = await ownerWithDevice();
  ok(await postEvent(u3, evBody({ detected_at: iso(-(7 * 24 * 3600 * 1000 - 60000)) })), 201);
  const u4 = await ownerWithDevice();
  const off = new Date(Date.now() - 2000);
  const withOffset = `${new Date(off.getTime() + 3 * 3600000).toISOString().slice(0, 19)}+03:00`;
  const r = await postEvent(u4, evBody({ detected_at: withOffset }));
  ok(r, 201);
  assert.equal(r.json.data.event.detected_at, `${off.toISOString().slice(0, 19)}.000Z`);
});

T('§7.1/§2.3 validasyon: activity_code opsiyonel (eksik/null -> 201, activity_code null); listede olmayan/sayısal -> 422 field=activity_code; 9 kodun hepsi kabul', async () => {
  const u = await ownerWithDevice();
  const b = evBody(); delete b.activity_code;
  const miss = await postEvent(u, b);
  ok(miss, 201); assert.equal(miss.json.data.event.activity_code, null);
  const u0 = await ownerWithDevice();
  const nul = await postEvent(u0, evBody({ activity_code: null }));
  ok(nul, 201); assert.equal(nul.json.data.event.activity_code, null);
  for (const v of ['running', 8, '', 'REST']) fail(await postEvent(u, evBody({ activity_code: v })), 422, 'VALIDATION_ERROR', 'activity_code');
  for (const a of ['rest', 'slow_walk', 'fast_walk', 'sit_stand', 'carry_swing', 'stairs', 'soft_surface_drop', 'sudden_direction_change', 'safe_fall_test']) {
    const x = await ownerWithDevice();
    const r = await postEvent(x, evBody({ activity_code: a }));
    ok(r, 201);
    assert.equal(r.json.data.event.activity_code, a);
    assert.equal(r.json.data.event.is_test, a === 'safe_fall_test');
  }
});

T('§7.1 measurement_sample_id: geçerli -> measurement_id bağlanır; bilinmeyen -> 422; null/yok -> bağ yok; başka profil geçmişi -> 409', async () => {
  const u = await ownerWithDevice();
  const s = await meas(u, { measured_at: iso(-3000) });
  const e = await fallEvent(u, { measurement_sample_id: s.sample_id });
  assert.ok(/^\d+$/.test(e.measurement_id));
  const m = await q1('SELECT id FROM measurements WHERE device_id=? AND sample_id=?', [u.deviceId, s.sample_id]);
  assert.equal(e.measurement_id, String(m.id));
  // bilinmeyen
  const u2 = await ownerWithDevice();
  fail(await postEvent(u2, evBody({ measurement_sample_id: 'yok-boyle-bir-sample' })), 422, 'VALIDATION_ERROR', 'measurement_sample_id');
  fail(await postEvent(u2, evBody({ measurement_sample_id: 5 })), 422, 'VALIDATION_ERROR', 'measurement_sample_id');
  fail(await postEvent(u2, evBody({ measurement_sample_id: 'x'.repeat(65) })), 422, 'VALIDATION_ERROR', 'measurement_sample_id');
  const n = await postEvent(u2, evBody({ measurement_sample_id: null }));
  ok(n, 201); assert.equal(n.json.data.event.measurement_id, null);
  // başka kullanıcının ölçümü bu cihazda bulunamaz -> 422
  const other = await meas(await ownerWithDevice(), {});
  fail(await postEvent(u2, evBody({ measurement_sample_id: other.sample_id })), 422, 'VALIDATION_ERROR', 'measurement_sample_id');
  // cihaz başka profile taşındıktan sonra eski profildeki ölçüm -> 409
  const u3 = await ownerWithDevice();
  const s3 = await meas(u3, { measured_at: iso(-3000) });
  const p2 = await newProfile(u3, 'Ikinci');
  const mv = await api(`/devices/${u3.deviceId}/transfer`, { method: 'PUT', token: u3.token, body: { action: 'move', target_profile_id: p2 } });
  assert.equal(mv.status, 200, `profil taşıma hazırlığı: ${mv.text}`);
  fail(await postEvent(u3, evBody({ measurement_sample_id: s3.sample_id })), 409);
});

T('§7.1 cihaz/yetki: başkasının cihazı 404, olmayan cihaz 404, geçersiz kimlik 400, pasif cihaz 404', async () => {
  const a = await ownerWithDevice(), b = await ownerWithDevice();
  fail(await postEvent(a, evBody(), b.deviceId), 404);
  fail(await postEvent(a, evBody(), '999999999'), 404);
  fail(await postEvent(a, evBody(), 'abc'), 400);
  fail(await postEvent(a, evBody(), '-1'), 400);
  ok(await api(`/me/devices/${a.deviceId}`, { method: 'DELETE', token: a.token }), 200);
  fail(await postEvent(a, evBody()), 404);
});

T('§12 bozuk JSON gövde -> 400 BAD_REQUEST; boş gövde -> 422', async () => {
  const u = await ownerWithDevice();
  fail(await api(`/me/devices/${u.deviceId}/events`, { method: 'POST', token: u.token, body: '{bad json' }), 400);
  const r = await api(`/me/devices/${u.deviceId}/events`, { method: 'POST', token: u.token, body: {} });
  fail(r, 422, 'VALIDATION_ERROR', 'event_key');
  const fields = r.json.error.details.map((d) => d.field).sort();
  assert.deepEqual(fields, ['detected_at', 'event_key', 'event_type']);
  for (const d of r.json.error.details) assert.ok(typeof d.reason === 'string');
});

T('§13 istemci created_at/updated_at/status/severity gönderse yok sayılır', async () => {
  const u = await ownerWithDevice();
  const r = await postEvent(u, evBody({ created_at: '2020-01-01T00:00:00.000Z', updated_at: '2020-01-01T00:00:00.000Z', status: 'resolved', severity: 'warning', user_id: '1', countdown_seconds: 999, is_test: true }));
  ok(r, 201);
  const e = r.json.data.event;
  assert.equal(e.status, 'pending'); assert.equal(e.severity, 'critical'); assert.equal(e.is_test, false); assert.equal(e.countdown_seconds, 30);
  assert.equal(e.user_id, u.id); assert.ok(e.created_at.startsWith(new Date().getUTCFullYear().toString()));
});

// ================= §7.2 sunucunun ölçümden koşul değerlendirmesi =================
T('§7.2 high_heart_rate warning: pending, countdown 0, deadline null, bildirim yok; srv- anahtarı, measurement_id, detected_at=measured_at', async () => {
  const u = await ownerWithDevice(); await enable(u);
  const s = await meas(u, { heart_rate_bpm: 110, measured_at: iso(-4000), severity_level: 0 });
  const list = await eventsOf(u);
  assert.equal(list.length, 1);
  const e = list[0];
  shape(e, EVENT_SPEC, 'event');
  assert.equal(e.event_type, 'high_heart_rate'); assert.equal(e.severity, 'warning'); assert.equal(e.status, 'pending');
  assert.equal(e.countdown_seconds, 0); assert.equal(e.deadline_at, null);
  assert.equal(e.detected_at, s.measured_at);
  assert.ok(e.event_key.startsWith('srv-'));
  assert.ok(/^\d+$/.test(e.measurement_id)); assert.equal(e.profile_id, u.profileId); assert.equal(e.is_test, false);
  assert.equal(e.description, 'Uyarı: Yüksek nabız algılandı.');
  assert.equal((await notesOf(e.id)).length, 0, 'warning bildirimi (varsayılan tercih) üretilmez');
  // aynı ölçümü yeniden göndermek yeni olay açmaz
  await measure(u, s);
  assert.equal((await eventsOf(u)).length, 1);
});

T('§7.2 eşik sınırları: HR >=100 warning, 99 yok; HR <60 warning, 60 yok; SpO2 <=95 warning, 96 yok', async () => {
  const cases2 = [[100, 98, 'high_heart_rate'], [99, 98, null], [59, 98, 'low_heart_rate'], [60, 98, null], [78, 95, 'low_spo2'], [78, 96, null]];
  for (const [hr, spo2, type] of cases2) {
    const u = await ownerWithDevice(); await enable(u);
    await meas(u, { heart_rate_bpm: hr, spo2_percent: spo2, severity_level: 0 });
    const ev = await eventsOf(u);
    if (type === null) assert.equal(ev.length, 0, `hr=${hr} spo2=${spo2} olay açmamalı`);
    else { assert.equal(ev.length, 1, `hr=${hr} spo2=${spo2}`); assert.equal(ev[0].event_type, type); assert.equal(ev[0].severity, 'warning'); }
  }
});

T('§7.2 kritik: eşik aşımı + severity_level=2 -> critical pending 30 sn; level 2 olmadan warning kalır; level 2 + normal değer olay açmaz', async () => {
  const mk = async (o) => { const u = await ownerWithDevice(); await enable(u); await meas(u, o); return { u, ev: await eventsOf(u) }; };
  let { ev } = await mk({ heart_rate_bpm: 130, severity_level: 2 });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].severity, 'critical'); assert.equal(ev[0].status, 'pending'); assert.equal(ev[0].countdown_seconds, 30);
  assert.equal(new Date(ev[0].deadline_at) - new Date(ev[0].created_at), 30000);
  assert.equal(ev[0].description, 'Kritik: Yüksek nabız algılandı.');
  for (const lvl of [0, 1]) { ({ ev } = await mk({ heart_rate_bpm: 130, severity_level: lvl })); assert.equal(ev.length, 1); assert.equal(ev[0].severity, 'warning'); assert.equal(ev[0].countdown_seconds, 0); }
  ({ ev } = await mk({ heart_rate_bpm: 45, severity_level: 2 })); assert.equal(ev[0].event_type, 'low_heart_rate'); assert.equal(ev[0].severity, 'critical');
  ({ ev } = await mk({ spo2_percent: 90, severity_level: 2 })); assert.equal(ev[0].event_type, 'low_spo2'); assert.equal(ev[0].severity, 'critical');
  ({ ev } = await mk({ heart_rate_bpm: 78, spo2_percent: 98, severity_level: 2 })); assert.equal(ev.length, 0);
});

T('§7.2 geçersiz sensör (null/valid=false) olay açmaz; is_enabled=false fizyolojik olay açmaz ama düşme bayrakları açar', async () => {
  const u = await ownerWithDevice(); await enable(u);
  await meas(u, { heart_rate_bpm: null, heart_rate_valid: false, spo2_percent: null, spo2_valid: false, severity_level: 2 });
  assert.equal((await eventsOf(u)).length, 0);
  const d = await ownerWithDevice(); await enable(d, { is_enabled: false });
  await meas(d, { heart_rate_bpm: 150, severity_level: 2 });
  assert.equal((await eventsOf(d)).length, 0);
  await meas(d, { fall_candidate: true, measured_at: iso(-1000) });
  assert.equal((await eventsOf(d)).length, 0, 'fall_candidate olay açmaz');
  await meas(d, { fall_detected: true, measured_at: iso(-500) });
  const ev = await eventsOf(d);
  assert.equal(ev.length, 1); assert.equal(ev[0].event_type, 'fall'); assert.equal(ev[0].severity, 'critical');
});

T('§7.2 fall: fall_candidate olay açmaz; fall_detected critical + geri sayım açar; candidate sonrası detected aynı koşulu temiz açar', async () => {
  const u = await ownerWithDevice(); await enable(u);
  await meas(u, { fall_candidate: true, measured_at: iso(-5000) });
  let ev = await eventsOf(u);
  assert.equal(ev.length, 0, 'fall_candidate olay açmaz (warning yok)');
  const s2 = await meas(u, { fall_candidate: true, fall_detected: true, measured_at: iso(-2000) });
  ev = await eventsOf(u);
  assert.equal(ev.length, 1);
  const e = ev[0];
  assert.equal(e.event_type, 'fall'); assert.equal(e.severity, 'critical'); assert.equal(e.status, 'pending'); assert.equal(e.countdown_seconds, 30);
  assert.ok(e.deadline_at && new Date(e.deadline_at) > new Date());
  assert.equal(e.detected_at, s2.measured_at);
  assert.equal(e.description, 'Kritik: Olası düşme algılandı.');
});

T('§7.2 normal değer uyarıyı resolved yapar (condition_cleared_at dolar); kritik alarm tek normal paketle iptal edilmez', async () => {
  const u = await ownerWithDevice(); await enable(u);
  await meas(u, { heart_rate_bpm: 110, measured_at: iso(-6000) });
  await meas(u, { heart_rate_bpm: 78, measured_at: iso(-3000) });
  let [e] = await eventsOf(u);
  assert.equal(e.status, 'resolved'); assert.ok(e.resolved_at); assert.ok(e.condition_cleared_at);
  const c = await ownerWithDevice(); await enable(c);
  await meas(c, { heart_rate_bpm: 140, severity_level: 2, measured_at: iso(-6000) });
  await meas(c, { heart_rate_bpm: 78, measured_at: iso(-3000) });
  [e] = await eventsOf(c);
  assert.equal(e.severity, 'critical'); assert.equal(e.status, 'pending'); assert.equal(e.resolved_at, null);
  assert.ok(e.condition_cleared_at, 'koşul normalleşmesi ayrı tutulur');
});

T('§7.2 10 dk\'dan eski ölçüm olay açmaz ve mevcut koşulu temizlemez; eski zamanlı ölçüm alarmı değiştirmez', async () => {
  const u = await ownerWithDevice(); await enable(u);
  await meas(u, { heart_rate_bpm: 150, severity_level: 2, measured_at: iso(-11 * 60000) });
  assert.equal((await eventsOf(u)).length, 0);
  const w = await ownerWithDevice(); await enable(w);
  await meas(w, { heart_rate_bpm: 110, measured_at: iso(-3000) });
  await meas(w, { heart_rate_bpm: 78, measured_at: iso(-12 * 60000) });
  const [e] = await eventsOf(w);
  assert.equal(e.status, 'pending'); assert.equal(e.condition_cleared_at, null);
  await meas(w, { heart_rate_bpm: 78, measured_at: iso(-60000) });
  assert.equal((await eventsOf(w))[0].status, 'pending', 'daha eski zamanlı normal gözlem koşulu temizlemez');
});

T('§7.2/§7 geri sayım süresi dolunca worker escalated yapar; countdown bildirimleri cancelled, emergency kuyruğa girer', async () => {
  const u = await ownerWithDevice(); await enable(u);
  const f = await viewerFor(u, u.profileId);
  const e = await fallEvent(u);
  let notes = await notesOf(e.id);
  assert.equal(notes.length, 1);
  assert.equal(String(notes[0].recipient_user_id), u.id); assert.equal(notes[0].delivery_stage, 'countdown'); assert.equal(notes[0].status, 'queued');
  await expire(e.id);
  assert.ok(await processExpiredPendingEvents() >= 1);
  const d = await api(`/events/${e.id}`, { token: u.token });
  ok(d, 200);
  assert.equal(d.json.data.event.status, 'escalated');
  notes = await notesOf(e.id);
  assert.equal(notes.find((n) => n.delivery_stage === 'countdown').status, 'cancelled');
  const em = notes.filter((n) => n.delivery_stage === 'emergency');
  assert.deepEqual(em.map((n) => String(n.recipient_user_id)).sort(), [u.id, f.id].sort());
  assert.ok(em.every((n) => n.status === 'queued' && n.type === 'fall' && n.severity === 'critical'));
});

// ================= §7.3 GET /me/events =================
T('§7.3 liste: yanıt şekli, mesaj, pagination anahtarları, sıralama detected_at DESC,id DESC; yalnız kendi olayları', async () => {
  const u = await ownerWithDevice();
  const other = await ownerWithDevice(); await fallEvent(other);
  const a = await fallEvent(u, { detected_at: iso(-5000) });
  const b = await sosEvent(u, { detected_at: iso(-1000) });
  const c = await fallEvent(u, { activity_code: 'safe_fall_test', detected_at: iso(-3000) });
  const r = await api('/me/events', { token: u.token });
  ok(r, 200, 'Acil durum kayıtları getirildi.');
  assert.deepEqual(Object.keys(r.json.data).sort(), ['events', 'pagination']);
  shape(r.json.data.pagination, PAGE_SPEC, 'pagination');
  assert.deepEqual(r.json.data.pagination, { page: 1, limit: 20, total: 3, total_pages: 1 });
  for (const e of r.json.data.events) shape(e, EVENT_SPEC, 'event');
  assert.deepEqual(r.json.data.events.map((e) => e.id), [b.id, c.id, a.id]);
  assert.deepEqual(r.json.data.events[0], b);
});

T('§7.3 liste: boş kullanıcı -> events [] ve pagination total 0', async () => {
  const u = await ownerWithDevice();
  const r = await api('/me/events', { token: u.token });
  ok(r, 200);
  assert.deepEqual(r.json.data.events, []);
  assert.equal(r.json.data.pagination.total, 0); assert.equal(r.json.data.pagination.page, 1);
});

T('§7.3 sayfalama: limit/page, total_pages, id DESC eşit zaman sıralaması; limit>100 sınırlanır', async () => {
  const u = await ownerWithDevice();
  const t = iso(-2000);
  const ids = [];
  for (let i = 0; i < 5; i++) {
    const did = i === 0 ? u.deviceId : await newDevice(u);
    if (i > 0) { const p = await newProfile(u, `P${i}`); assert.equal((await pair(u, p, did)).status, 201); }
    const r = await postEvent(u, evBody({ detected_at: t }), did);
    ok(r, 201); ids.push(r.json.data.event.id);
  }
  const p1 = await api('/me/events?limit=2&page=1', { token: u.token });
  const p3 = await api('/me/events?limit=2&page=3', { token: u.token });
  assert.deepEqual(p1.json.data.pagination, { page: 1, limit: 2, total: 5, total_pages: 3 });
  assert.deepEqual(p1.json.data.events.map((e) => e.id), ids.slice().reverse().slice(0, 2));
  assert.equal(p3.json.data.events.length, 1);
  assert.deepEqual((await api('/me/events?limit=2&page=9', { token: u.token })).json.data.events, []);
  const big = await api('/me/events?limit=1000', { token: u.token });
  ok(big, 200); assert.ok(big.json.data.pagination.limit <= 100);
});

T('§7.3 filtreler: status, event_type, severity, tarih aralığı (sınırlar dahil) ve kombinasyon', async () => {
  const u = await ownerWithDevice(); await enable(u);
  const f = await fallEvent(u, { detected_at: iso(-9000) });
  const s = await sosEvent(u, { detected_at: iso(-5000) });
  ok(await putEvent(u, s.id, { action: 'resolve' }), 200);
  await meas(u, { heart_rate_bpm: 110, measured_at: iso(-2000) });
  const ids = async (qs) => (await eventsOf(u, qs)).map((e) => e.id);
  assert.deepEqual(await ids('?status=resolved'), [s.id]);
  assert.deepEqual(await ids('?status=pending&event_type=fall'), [f.id]);
  assert.equal((await ids('?severity=warning')).length, 1);
  assert.equal((await ids('?severity=critical')).length, 2);
  assert.equal((await ids('?event_type=high_heart_rate')).length, 1);
  assert.deepEqual(await ids('?status=cancelled'), []);
  assert.deepEqual(await ids('?event_type=high_stress'), [], 'high_stress filtrelenebilir (eski kayıtlar)');
  assert.deepEqual(await ids(`?start_date=${encodeURIComponent(f.detected_at)}&end_date=${encodeURIComponent(f.detected_at)}`), [f.id]);
  assert.equal((await ids(`?start_date=${encodeURIComponent(s.detected_at)}`)).length, 2);
  assert.deepEqual(await ids(`?end_date=${encodeURIComponent(iso(-8000))}`), [f.id]);
  const today = new Date().toISOString().slice(0, 10);
  assert.equal((await ids(`?start_date=${today}`)).length, 3, 'YYYY-MM-DD kabul');
  assert.deepEqual(await ids('?start_date=2000-01-01&end_date=2000-01-02'), []);
});

T('§7.3 geçersiz filtre/sorgu -> 400 BAD_REQUEST (geçersiz status/event_type/severity, dizi, geçersiz/ters tarih, taşan sayfalama)', async () => {
  const u = await ownerWithDevice();
  for (const qs of [
    '?status=foo', '?event_type=foo', '?severity=high', '?status=', '?status=pending&status=resolved', '?status[]=pending',
    '?start_date=abc', '?end_date=2026-02-30', '?start_date=2026-13-01', '?start_date=2026-12-02T10:00:00', '?start_date=2026-12-10&end_date=2026-12-01', '?start_date=',
    '?page=99999999999999999999',
  ]) fail(await api(`/me/events${qs}`, { token: u.token }), 400);
});

// ================= §7.4 PUT /me/events/:id =================
T('§7.4 cancel (pending critical): 200, mesaj, 6 anahtar, resolved_at/updated_at; countdown bildirimi cancelled', async () => {
  const u = await ownerWithDevice();
  const e = await fallEvent(u);
  assert.equal((await notesOf(e.id))[0].status, 'queued');
  const r = await putEvent(u, e.id, { action: 'cancel', resolution_reason: 'Kullanıcı güvende olduğunu onayladı.' });
  ok(r, 200, 'Acil durum geri sayımı iptal edildi.');
  shape(r.json.data, { id: 'id', status: 's', resolved_at: 'd', resolution_reason: 's?', created_at: 'd', updated_at: 'd' }, 'data');
  assert.equal(r.json.data.id, e.id); assert.equal(r.json.data.status, 'cancelled');
  assert.equal(r.json.data.resolution_reason, 'Kullanıcı güvende olduğunu onayladı.');
  assert.equal(r.json.data.created_at, e.created_at);
  assert.ok(new Date(r.json.data.resolved_at) >= new Date(e.created_at));
  assert.ok((await notesOf(e.id)).every((n) => n.status === 'cancelled'));
  const d = await api(`/events/${e.id}`, { token: u.token });
  assert.equal(d.json.data.event.status, 'cancelled'); assert.equal(d.json.data.event.resolved_at, r.json.data.resolved_at);
});

T('§7.4 resolve: pending ve escalated çözülür; escalated bildirimleri cancelled; resolution_reason null/yok -> null', async () => {
  const u = await ownerWithDevice();
  const f = await fallEvent(u);
  const r1 = await putEvent(u, f.id, { action: 'resolve' });
  ok(r1, 200);
  assert.equal(r1.json.data.status, 'resolved'); assert.equal(r1.json.data.resolution_reason, null);
  const s = await sosEvent(u);
  assert.ok((await notesOf(s.id)).some((n) => n.status === 'queued'));
  const r2 = await putEvent(u, s.id, { action: 'resolve', resolution_reason: null });
  ok(r2, 200);
  assert.equal(r2.json.data.status, 'resolved'); assert.equal(r2.json.data.resolution_reason, null);
  assert.ok((await notesOf(s.id)).every((n) => n.status === 'cancelled'));
});

T('§7.4 durum makinesi: cancel escalated 409; kapalı olay (cancelled/resolved) için cancel/resolve 409', async () => {
  const u = await ownerWithDevice();
  const s = await sosEvent(u);
  fail(await putEvent(u, s.id, { action: 'cancel' }), 409);
  assert.equal((await q1('SELECT status FROM events WHERE id=?', [s.id])).status, 'escalated');
  ok(await putEvent(u, s.id, { action: 'resolve' }), 200);
  for (const a of ['cancel', 'resolve']) fail(await putEvent(u, s.id, { action: a }), 409);
  const f = await fallEvent(u, { detected_at: iso(-500) });
  ok(await putEvent(u, f.id, { action: 'cancel' }), 200);
  for (const a of ['cancel', 'resolve']) fail(await putEvent(u, f.id, { action: a }), 409);
});

T('§7.4 süresi dolmuş pending kritik (worker çalışmadan) cancel/resolve 409; worker sonrası escalated: cancel 409, resolve 200', async () => {
  const u = await ownerWithDevice();
  const e = await fallEvent(u);
  await expire(e.id);
  fail(await putEvent(u, e.id, { action: 'cancel' }), 409);
  fail(await putEvent(u, e.id, { action: 'resolve' }), 409);
  assert.ok(await processExpiredPendingEvents() >= 1);
  fail(await putEvent(u, e.id, { action: 'cancel' }), 409);
  ok(await putEvent(u, e.id, { action: 'resolve' }), 200);
});

T('§7.4 warning pending cancel / resolve edilebilir (deadline yok)', async () => {
  for (const action of ['cancel', 'resolve']) {
    const u = await ownerWithDevice(); await enable(u);
    await meas(u, { heart_rate_bpm: 110 });
    const [e] = await eventsOf(u);
    assert.equal(e.severity, 'warning');
    const r = await putEvent(u, e.id, { action });
    ok(r, 200); assert.equal(r.json.data.status, action === 'cancel' ? 'cancelled' : 'resolved');
  }
});

T('§7.4 resolve mesajı; safe_fall_test olayında durum geçişleri normal çalışır', async () => {
  const u = await ownerWithDevice();
  const e = await fallEvent(u, { activity_code: 'safe_fall_test' });
  const r = await putEvent(u, e.id, { action: 'cancel' });
  ok(r, 200); assert.equal(r.json.data.status, 'cancelled');
});

T('§7.4 validasyon: action eksik/geçersiz -> 422 field=action; resolution_reason 256 kod noktası / sayı -> 422 (kesilmez); 255 kabul', async () => {
  const u = await ownerWithDevice();
  const e = await fallEvent(u);
  for (const body of [{}, { action: 'close' }, { action: 'CANCEL' }, { action: null }, { action: 1 }]) fail(await putEvent(u, e.id, body), 422, 'VALIDATION_ERROR', 'action');
  fail(await putEvent(u, e.id, { action: 'cancel', resolution_reason: 'x'.repeat(256) }), 422, 'VALIDATION_ERROR', 'resolution_reason');
  fail(await putEvent(u, e.id, { action: 'cancel', resolution_reason: 123 }), 422, 'VALIDATION_ERROR', 'resolution_reason');
  fail(await putEvent(u, e.id, { action: 'cancel', resolution_reason: '' }), 422, 'VALIDATION_ERROR', 'resolution_reason');
  assert.equal((await q1('SELECT status FROM events WHERE id=?', [e.id])).status, 'pending', 'hatalı istek durumu değiştirmemeli');
  const r = await putEvent(u, e.id, { action: 'cancel', resolution_reason: '😀'.repeat(255) });
  ok(r, 200); assert.equal([...r.json.data.resolution_reason].length, 255);
});

T('§7.4 yetki: yalnız sahibi; başka kullanıcı 404, kabul edilmiş izleyici (follower 403 rol, monitored izleyici 404), yok 404, geçersiz kimlik 400', async () => {
  const u = await ownerWithDevice();
  const e = await fallEvent(u);
  const other = await ownerWithDevice();
  fail(await putEvent(other, e.id, { action: 'cancel' }), 404);
  const f = await viewerFor(u, u.profileId);
  fail(await putEvent(f, e.id, { action: 'cancel' }), 403);
  const mv = await viewerFor(u, u.profileId, 'accepted', 'monitored');
  fail(await putEvent(mv, e.id, { action: 'cancel' }), 404);
  fail(await putEvent(u, '99999999', { action: 'cancel' }), 404);
  for (const id of ['abc', '-1', '1.5', '0x1']) fail(await putEvent(u, id, { action: 'cancel' }), 400);
  assert.equal((await q1('SELECT status FROM events WHERE id=?', [e.id])).status, 'pending');
});

// ================= §7.6 GET /events/:id =================
T('§7.6 detay: sahibi 200, mesaj, {event} şekli; kabul edilmiş izleyici 200 aynı içerik', async () => {
  const u = await ownerWithDevice();
  const e = await fallEvent(u);
  const r = await api(`/events/${e.id}`, { token: u.token });
  ok(r, 200, 'Olay detayı getirildi.');
  assert.deepEqual(Object.keys(r.json.data), ['event']);
  shape(r.json.data.event, EVENT_SPEC, 'event');
  assert.deepEqual(r.json.data.event, e);
  const f = await viewerFor(u, u.profileId);
  const fr = await api(`/events/${e.id}`, { token: f.token });
  ok(fr, 200);
  assert.deepEqual(fr.json.data.event, e);
});

T('§7.6 izleyici durumları: pending/rejected/revoked izleyici 404; ilgisiz kullanıcı 404; başka profil izni 404', async () => {
  const u = await ownerWithDevice();
  const e = await fallEvent(u);
  for (const st of ['pending', 'rejected', 'revoked']) {
    const v = await viewerFor(u, u.profileId, st);
    fail(await api(`/events/${e.id}`, { token: v.token }), 404);
  }
  fail(await api(`/events/${e.id}`, { token: (await fol()).token }), 404);
  fail(await api(`/events/${e.id}`, { token: (await mon()).token }), 404);
  const p2 = await newProfile(u, 'B');
  const v2 = await viewerFor(u, p2);
  fail(await api(`/events/${e.id}`, { token: v2.token }), 404);
});

T('§7.6 izin iptali sonraki okumayı kapatır; profil silinince izleyici 404, sahip geçmişi okur', async () => {
  const u = await ownerWithDevice();
  const e = await fallEvent(u);
  const v = await viewerFor(u, u.profileId);
  ok(await api(`/events/${e.id}`, { token: v.token }), 200);
  ok(await api(`/access/${v.accessId}`, { method: 'DELETE', token: u.token }), 200);
  fail(await api(`/events/${e.id}`, { token: v.token }), 404);
  const u2 = await ownerWithDevice();
  const e2 = await fallEvent(u2);
  const v2 = await viewerFor(u2, u2.profileId);
  ok(await api(`/profiles/${u2.profileId}`, { method: 'DELETE', token: u2.token }), 200);
  fail(await api(`/events/${e2.id}`, { token: v2.token }), 404);
  const own = await api(`/events/${e2.id}`, { token: u2.token });
  ok(own, 200);
  assert.equal(own.json.data.event.id, e2.id);
});

T('§7.6 geçersiz kimlik 400; olmayan 404', async () => {
  const u = await ownerWithDevice();
  for (const id of ['abc', '-1', '1.5', '1e3', '%20']) fail(await api(`/events/${id}`, { token: u.token }), 400);
  fail(await api('/events/999999999', { token: u.token }), 404);
});

T('§7.6 follower rolü kendi olayı olmadığı için yalnız izinli olay; /events/:id her rolde çalışır (follower 200)', async () => {
  const u = await ownerWithDevice();
  const e = await sosEvent(u);
  const f = await viewerFor(u, u.profileId);
  const r = await api(`/events/${e.id}`, { token: f.token });
  ok(r, 200); assert.equal(r.json.data.event.event_type, 'manual_sos');
});

// ================= §7.5 GET /profiles/:profileId/events =================
T('§7.5 profil olayları: sahibi 200 (mesaj, şekil, profile_id dolu); yalnız o profil; filtreler uygulanır', async () => {
  const u = await ownerWithDevice();
  const p2 = await newProfile(u, 'B'); const d2 = await newDevice(u); assert.equal((await pair(u, p2, d2)).status, 201);
  const a = await fallEvent(u);
  const b = await postEvent(u, evBody({ event_type: 'manual_sos', activity_code: 'rest' }), d2);
  ok(b, 201);
  const r = await api(`/profiles/${u.profileId}/events`, { token: u.token });
  ok(r, 200, 'Profil olayları getirildi.');
  assert.deepEqual(Object.keys(r.json.data).sort(), ['events', 'pagination']);
  shape(r.json.data.pagination, PAGE_SPEC);
  assert.deepEqual(r.json.data.events.map((e) => e.id), [a.id]);
  shape(r.json.data.events[0], EVENT_SPEC);
  assert.equal(r.json.data.events[0].profile_id, u.profileId);
  const r2 = await api(`/profiles/${p2}/events?status=escalated&event_type=manual_sos`, { token: u.token });
  assert.deepEqual(r2.json.data.events.map((e) => e.id), [b.json.data.event.id]);
  fail(await api(`/profiles/${u.profileId}/events?status=zzz`, { token: u.token }), 400);
  fail(await api(`/profiles/${u.profileId}/events?start_date=2026-12-10&end_date=2026-12-01`, { token: u.token }), 400);
  fail(await api(`/profiles/${u.profileId}/events?page=99999999999999999999`, { token: u.token }), 400);
});

T('§7.5 izleyici: kabul edilmiş follower okur; pending/rejected/revoked, başka profil izni, ilgisiz kullanıcı 404; olmayan 404; geçersiz id 400', async () => {
  const u = await ownerWithDevice();
  const e = await fallEvent(u);
  const f = await viewerFor(u, u.profileId);
  const r = await api(`/profiles/${u.profileId}/events`, { token: f.token });
  ok(r, 200); assert.deepEqual(r.json.data.events.map((x) => x.id), [e.id]);
  for (const st of ['pending', 'rejected', 'revoked']) fail(await api(`/profiles/${u.profileId}/events`, { token: (await viewerFor(u, u.profileId, st)).token }), 404);
  const p2 = await newProfile(u, 'B');
  fail(await api(`/profiles/${u.profileId}/events`, { token: (await viewerFor(u, p2)).token }), 404);
  fail(await api(`/profiles/${u.profileId}/events`, { token: (await fol()).token }), 404);
  fail(await api(`/profiles/${u.profileId}/events`, { token: (await ownerWithDevice()).token }), 404);
  fail(await api('/profiles/99999999/events', { token: u.token }), 404);
  fail(await api('/profiles/abc/events', { token: u.token }), 400);
});

T('§7.5 silinmiş profil 404 (sahibine de); izin iptali okumayı kapatır', async () => {
  const u = await ownerWithDevice();
  await fallEvent(u);
  const v = await viewerFor(u, u.profileId);
  ok(await api(`/profiles/${u.profileId}/events`, { token: v.token }), 200);
  ok(await api(`/access/${v.accessId}`, { method: 'DELETE', token: u.token }), 200);
  fail(await api(`/profiles/${u.profileId}/events`, { token: v.token }), 404);
  ok(await api(`/profiles/${u.profileId}`, { method: 'DELETE', token: u.token }), 200);
  fail(await api(`/profiles/${u.profileId}/events`, { token: u.token }), 404);
});

// ================= §7.3 GET /users/:id/events =================
T('§7.3 /users/:id/events: kendi hesabı (monitored) 200; follower yalnız izinli profillerin birleşimini görür', async () => {
  const u = await ownerWithDevice();
  const pB = await newProfile(u, 'B'), dB = await newDevice(u); assert.equal((await pair(u, pB, dB)).status, 201);
  const pC = await newProfile(u, 'C'), dC = await newDevice(u); assert.equal((await pair(u, pC, dC)).status, 201);
  const a = await fallEvent(u);
  const b = (await postEvent(u, evBody({ detected_at: iso(-500) }), dB)).json.data.event;
  const c = (await postEvent(u, evBody({ detected_at: iso(-300) }), dC)).json.data.event;
  const own = await api(`/users/${u.id}/events`, { token: u.token });
  ok(own, 200, 'Acil durum kayıtları getirildi.');
  assert.deepEqual(own.json.data.events.map((e) => e.id), [c.id, b.id, a.id]);
  const f = await viewerFor(u, u.profileId);
  assert.equal((await api(`/access/${await invite(u, pB, f)}`, { method: 'PUT', token: f.token, body: { action: 'accept' } })).status, 200);
  const r = await api(`/users/${u.id}/events`, { token: f.token });
  ok(r, 200);
  shape(r.json.data.pagination, PAGE_SPEC);
  assert.deepEqual(r.json.data.events.map((e) => e.id), [b.id, a.id], 'yalnız izinli profiller (C yok)');
  for (const e of r.json.data.events) shape(e, EVENT_SPEC);
  // profil parametresiyle kapsam genişletilemez
  const r2 = await api(`/users/${u.id}/events?profile_id=${pC}&profileId=${pC}`, { token: f.token });
  ok(r2, 200);
  assert.ok(!r2.json.data.events.some((e) => e.id === c.id));
  // filtreler
  assert.deepEqual((await api(`/users/${u.id}/events?event_type=manual_sos`, { token: f.token })).json.data.events, []);
  fail(await api(`/users/${u.id}/events?status=zzz`, { token: f.token }), 400);
  fail(await api(`/users/${u.id}/events?page=99999999999999999999`, { token: f.token }), 400);
});

T('§1/§7.3 /users/:id/events izin durumları: pending/rejected/revoked/izinsiz/olmayan kullanıcı 403; geçersiz id 400; monitored izleyici (kabul) 200', async () => {
  const u = await ownerWithDevice();
  const e = await fallEvent(u);
  for (const st of ['pending', 'rejected', 'revoked']) fail(await api(`/users/${u.id}/events`, { token: (await viewerFor(u, u.profileId, st)).token }), 403);
  fail(await api(`/users/${u.id}/events`, { token: (await fol()).token }), 403);
  fail(await api(`/users/${u.id}/events`, { token: (await ownerWithDevice()).token }), 403);
  fail(await api('/users/99999999/events', { token: u.token }), 403);
  fail(await api('/users/abc/events', { token: u.token }), 400);
  const mv = await viewerFor(u, u.profileId, 'accepted', 'monitored');
  const r = await api(`/users/${u.id}/events`, { token: mv.token });
  ok(r, 200); assert.deepEqual(r.json.data.events.map((x) => x.id), [e.id]);
  // yalnız GET: izleyici yazamaz
  fail(await api(`/users/${u.id}/events`, { method: 'POST', token: mv.token, body: {} }), 404);
});

T('§7.3 profil silinince/izin iptalinde takipçi o profilin olaylarını /users/:id/events içinde görmez', async () => {
  const u = await ownerWithDevice();
  const pB = await newProfile(u, 'B'), dB = await newDevice(u); assert.equal((await pair(u, pB, dB)).status, 201);
  const a = await fallEvent(u);
  const b = (await postEvent(u, evBody({ detected_at: iso(-500) }), dB)).json.data.event;
  const f = await viewerFor(u, u.profileId);
  const aid = await invite(u, pB, f); assert.equal((await respond(f, aid, 'accept')).status, 200);
  assert.equal((await api(`/users/${u.id}/events`, { token: f.token })).json.data.events.length, 2);
  ok(await api(`/profiles/${pB}`, { method: 'DELETE', token: u.token }), 200);
  const r = await api(`/users/${u.id}/events`, { token: f.token });
  ok(r, 200);
  assert.deepEqual(r.json.data.events.map((e) => e.id), [a.id]);
  assert.ok(!r.json.data.events.some((e) => e.id === b.id));
});

// ================= §8 acil kişiler =================
T('§8.2/§8.1 kişi ekleme: telefonla 201, tek kişi nesnesi (10 anahtar); linked_user_id ile; liste priority ASC,id ASC', async () => {
  const u = await mon();
  const lu = await fol();
  const r = await api('/me/contacts', { method: 'POST', token: u.token, body: { linked_user_id: null, full_name: 'Ahmet Yılmaz', phone_number: '+905551112233', priority: 2 } });
  ok(r, 201);
  shape(r.json.data, CONTACT_SPEC, 'contact');
  assert.equal(r.json.data.user_id, u.id); assert.equal(r.json.data.linked_user_id, null); assert.equal(r.json.data.full_name, 'Ahmet Yılmaz');
  assert.equal(r.json.data.phone_number, '+905551112233'); assert.equal(r.json.data.priority, 2); assert.equal(r.json.data.is_active, true); assert.equal(r.json.data.phone_verified_at, null);
  const r2 = await api('/me/contacts', { method: 'POST', token: u.token, body: { linked_user_id: lu.id, full_name: 'Uygulama Kullanıcı', priority: 1 } });
  ok(r2, 201);
  shape(r2.json.data, CONTACT_SPEC);
  assert.equal(r2.json.data.linked_user_id, lu.id); assert.equal(r2.json.data.phone_number, null);
  const r3 = await api('/me/contacts', { method: 'POST', token: u.token, body: { full_name: 'Ikisi Birden', phone_number: '+905550000001', linked_user_id: (await fol()).id, priority: 2 } });
  ok(r3, 201);
  const list = await api('/me/contacts', { token: u.token });
  ok(list, 200, 'Acil durum kişileri getirildi.');
  assert.deepEqual(Object.keys(list.json.data), ['contacts']);
  assert.deepEqual(list.json.data.contacts.map((c) => c.id), [r2.json.data.id, r.json.data.id, r3.json.data.id]);
  for (const c of list.json.data.contacts) shape(c, CONTACT_SPEC);
});

T('§8.1 liste: boş -> []; yalnız aktif; başka kullanıcının kişileri görünmez', async () => {
  const u = await mon(), o = await mon();
  assert.deepEqual((await api('/me/contacts', { token: u.token })).json.data.contacts, []);
  const a = (await api('/me/contacts', { method: 'POST', token: u.token, body: { full_name: 'A', phone_number: '+905551110001' } })).json.data;
  const b = (await api('/me/contacts', { method: 'POST', token: u.token, body: { full_name: 'B', phone_number: '+905551110002' } })).json.data;
  await api('/me/contacts', { method: 'POST', token: o.token, body: { full_name: 'Başkası', phone_number: '+905551110003' } });
  ok(await api(`/me/contacts/${a.id}`, { method: 'DELETE', token: u.token }), 200);
  const list = (await api('/me/contacts', { token: u.token })).json.data.contacts;
  assert.deepEqual(list.map((c) => c.id), [b.id]);
});

T('§8.2 validasyon: full_name eksik/boş/>150; ne linked_user_id ne phone_number; priority 0/65536/1.5/metin/-1 -> 422 details[].field', async () => {
  const u = await mon();
  const base = { full_name: 'Ali', phone_number: '+905551112233' };
  const post = (b) => api('/me/contacts', { method: 'POST', token: u.token, body: b });
  fail(await post({ phone_number: '+905551112233' }), 422, 'VALIDATION_ERROR', 'full_name');
  fail(await post({ ...base, full_name: '' }), 422, 'VALIDATION_ERROR', 'full_name');
  fail(await post({ ...base, full_name: '   ' }), 422, 'VALIDATION_ERROR', 'full_name');
  fail(await post({ ...base, full_name: 'x'.repeat(151) }), 422, 'VALIDATION_ERROR', 'full_name');
  fail(await post({ ...base, full_name: 123 }), 422, 'VALIDATION_ERROR', 'full_name');
  fail(await post({ full_name: 'Ali' }), 422, 'VALIDATION_ERROR');
  fail(await post({ full_name: 'Ali', linked_user_id: null, phone_number: null }), 422, 'VALIDATION_ERROR');
  for (const p of [0, 65536, 1.5, 'abc', -1]) fail(await post({ ...base, priority: p }), 422, 'VALIDATION_ERROR', 'priority');
  ok(await post({ ...base, priority: 65535 }), 201);
});

T('§8.2 validasyon: phone_number E.164 biçiminde olmalı (+905551112233); geçersiz biçim 422 field=phone_number', async () => {
  const u = await mon();
  const accepted = [];
  for (const p of ['abc', '05551112233', '+90 555 111 22 33', '905551112233', '+0551112233', '+', '+9055511122334455667', '++905551112233', '12345', '']) {
    const r = await api('/me/contacts', { method: 'POST', token: u.token, body: { full_name: 'Ali', phone_number: p } });
    if (r.status === 201) accepted.push(p); else fail(r, 422, 'VALIDATION_ERROR', 'phone_number');
  }
  assert.deepEqual(accepted, [], 'E.164 olmayan telefon 201 ile kabul edildi');
});

T('§8.2 linked_user_id: kendisi 422, geçersiz biçim 422, olmayan kullanıcı 404; yinelenen aktif kişi 409; pasif kişi yeniden eklenince aktifleşir', async () => {
  const u = await mon(), lu = await fol();
  const post = (b) => api('/me/contacts', { method: 'POST', token: u.token, body: b });
  fail(await post({ full_name: 'Ben', linked_user_id: u.id }), 422, 'VALIDATION_ERROR', 'linked_user_id');
  fail(await post({ full_name: 'X', linked_user_id: 'abc' }), 422, 'VALIDATION_ERROR', 'linked_user_id');
  fail(await post({ full_name: 'X', linked_user_id: '99999999' }), 404);
  const a = await post({ full_name: 'L', linked_user_id: lu.id }); ok(a, 201);
  fail(await post({ full_name: 'L2', linked_user_id: lu.id }), 409);
  const p = await post({ full_name: 'T', phone_number: '+905559998877' }); ok(p, 201);
  fail(await post({ full_name: 'T2', phone_number: '+905559998877' }), 409);
  ok(await api(`/me/contacts/${p.json.data.id}`, { method: 'DELETE', token: u.token }), 200);
  const again = await post({ full_name: 'T3', phone_number: '+905559998877' });
  ok(again, 201);
  assert.equal(again.json.data.is_active, true);
  assert.equal((await api('/me/contacts', { token: u.token })).json.data.contacts.filter((c) => c.phone_number === '+905559998877').length, 1);
});

T('§8.3 pasifleştirme: 200, mesaj, 4 anahtar, is_active=false; tekrar çağrı 200; listeden düşer; kişi kaydı silinmez', async () => {
  const u = await mon();
  const c = (await api('/me/contacts', { method: 'POST', token: u.token, body: { full_name: 'A', phone_number: '+905551234567' } })).json.data;
  const r = await api(`/me/contacts/${c.id}`, { method: 'DELETE', token: u.token });
  ok(r, 200, 'Acil durum kişisi pasifleştirildi.');
  shape(r.json.data, { id: 'id', is_active: 'b', created_at: 'd', updated_at: 'd' }, 'data');
  assert.equal(r.json.data.id, c.id); assert.equal(r.json.data.is_active, false); assert.equal(r.json.data.created_at, c.created_at);
  assert.equal((await q1('SELECT is_active FROM contacts WHERE id=?', [c.id])).is_active, 0);
  ok(await api(`/me/contacts/${c.id}`, { method: 'DELETE', token: u.token }), 200);
});

T('§8.3 yetki: başkasının kişisi 403/404 (değişmez), olmayan 404, geçersiz kimlik 400', async () => {
  const u = await mon(), o = await mon();
  const c = (await api('/me/contacts', { method: 'POST', token: u.token, body: { full_name: 'A', phone_number: '+905551234568' } })).json.data;
  const r = await api(`/me/contacts/${c.id}`, { method: 'DELETE', token: o.token });
  assert.ok(r.status === 403 || r.status === 404, `beklenmeyen ${r.status}`);
  fail(r, r.status);
  assert.equal((await q1('SELECT is_active FROM contacts WHERE id=?', [c.id])).is_active, 1);
  fail(await api('/me/contacts/99999999', { method: 'DELETE', token: u.token }), 404);
  for (const id of ['abc', '-1', '1.5']) fail(await api(`/me/contacts/${id}`, { method: 'DELETE', token: u.token }), 400);
});

T('§8/§11 acil kişi olmak veri izni vermez ve tek başına bildirim almaz; kişi telefon SMS kuyruğu oluşmaz', async () => {
  const u = await ownerWithDevice();
  const c = await fol();
  ok(await api('/me/contacts', { method: 'POST', token: u.token, body: { full_name: 'Kişi', linked_user_id: c.id } }), 201);
  await api('/me/contacts', { method: 'POST', token: u.token, body: { full_name: 'Tel', phone_number: '+905550001122' } });
  const e = await sosEvent(u);
  fail(await api(`/events/${e.id}`, { token: c.token }), 404);
  fail(await api(`/users/${u.id}/events`, { token: c.token }), 403);
  assert.equal((await myNotes(c)).length, 0);
  const notes = await notesOf(e.id);
  assert.deepEqual(notes.map((n) => String(n.recipient_user_id)), [u.id]);
  assert.ok(notes.every((n) => n.channel !== 'sms' && n.recipient_contact_id === null));
});

// ================= §10 push token =================
T('§10.1 kayıt: 201, mesaj, 15 anahtar, ham token/hash yok; token_version 1; last_used_at/revoked_at null', async () => {
  const u = await fol();
  const body = { provider: 'fcm', platform: 'android', installation_id: uniq('APP'), token: uniq('FCM_TOKEN') };
  const r = await api('/me/push-tokens', { method: 'POST', token: u.token, body });
  ok(r, 201, 'Bildirim tokenı kaydedildi.');
  shape(r.json.data, TOKEN_SPEC, 'token');
  const t = r.json.data;
  assert.equal(t.user_id, u.id); assert.equal(t.provider, 'fcm'); assert.equal(t.platform, 'android'); assert.equal(t.installation_id, body.installation_id);
  assert.equal(t.is_active, true); assert.equal(t.token_version, 1); assert.equal(t.revoked_at, null); assert.equal(t.last_used_at, null);
  assert.equal(t.invalidated_at, null); assert.equal(t.last_error_code, null);
  assert.ok(!r.text.includes(body.token), 'ham token yanıtta olmamalı');
  assert.equal((await regToken(await mon(), { platform: 'ios' })).json.data.platform, 'ios');
});

T('§10.1 aynı provider+installation_id güncellenir: aynı token -> aynı id, token_version değişmez; farklı token/platform -> sürüm artar', async () => {
  const u = await fol();
  const inst = uniq('I');
  const a = (await regToken(u, { installation_id: inst, token: 'TOK-A' })).json.data;
  const b = await regToken(u, { installation_id: inst, token: 'TOK-A' });
  assert.ok(b.status === 201 || b.status === 200, b.text);
  assert.equal(b.json.data.id, a.id); assert.equal(b.json.data.token_version, 1);
  const c = (await regToken(u, { installation_id: inst, token: 'TOK-B' })).json.data;
  assert.equal(c.id, a.id); assert.equal(c.token_version, 2);
  const d = (await regToken(u, { installation_id: inst, token: 'TOK-B', platform: 'ios' })).json.data;
  assert.equal(d.id, a.id); assert.equal(d.token_version, 3); assert.equal(d.platform, 'ios');
  assert.equal(Number((await q('SELECT COUNT(*) c FROM push_tokens WHERE installation_id=?', [inst]))[0].c), 1);
});

T('§10.1 başka hesabın aktif kurulumunu farklı token ile devralmak 409; aynı token ile (doğrulama) devir mümkün', async () => {
  const a = await fol(), b = await mon();
  const inst = uniq('SH');
  const first = (await regToken(a, { installation_id: inst, token: 'OWNER-TOKEN' })).json.data;
  fail(await regToken(b, { installation_id: inst, token: 'OTHER-TOKEN' }), 409);
  assert.equal(String((await q1('SELECT user_id FROM push_tokens WHERE id=?', [first.id])).user_id), a.id);
  const take = await regToken(b, { installation_id: inst, token: 'OWNER-TOKEN' });
  ok(take, 201);
  assert.equal(take.json.data.user_id, b.id); assert.equal(take.json.data.token_version, 2);
});

T('§10.1 aynı token başka kurulumla gelirse eski kayıt pasifleşir; pasifleşen kayıt yeniden kaydedilince aktifleşir (revoked_at null)', async () => {
  const u = await fol();
  const a = (await regToken(u, { installation_id: uniq('X1'), token: 'SAME-T' })).json.data;
  const b = (await regToken(u, { installation_id: uniq('X2'), token: 'SAME-T' })).json.data;
  assert.notEqual(a.id, b.id);
  assert.equal((await q1('SELECT is_active FROM push_tokens WHERE id=?', [a.id])).is_active, 0);
  const del = await api(`/me/push-tokens/${b.id}`, { method: 'DELETE', token: u.token }); ok(del, 200);
  const re = await regToken(u, { installation_id: b.installation_id, token: 'SAME-T' });
  ok(re, 201);
  assert.equal(re.json.data.id, b.id); assert.equal(re.json.data.is_active, true); assert.equal(re.json.data.revoked_at, null);
  assert.equal(re.json.data.token_version, del.json.data.token_version + 1);
});

T('§10.1 validasyon: provider/platform/installation_id/token kuralları -> 422 details[].field', async () => {
  const u = await fol();
  const bad = async (o, field) => fail(await regToken(u, o), 422, 'VALIDATION_ERROR', field);
  await bad({ platform: 'windows' }, 'platform'); await bad({ platform: '' }, 'platform'); await bad({ platform: null }, 'platform'); await bad({ platform: 1 }, 'platform');
  await bad({ provider: '' }, 'provider'); await bad({ provider: 'f cm' }, 'provider'); await bad({ provider: 'x'.repeat(33) }, 'provider'); await bad({ provider: 'fçm' }, 'provider'); await bad({ provider: 5 }, 'provider');
  await bad({ installation_id: '' }, 'installation_id'); await bad({ installation_id: 'a b' }, 'installation_id'); await bad({ installation_id: 'i'.repeat(65) }, 'installation_id'); await bad({ installation_id: 'kurulum-ş' }, 'installation_id');
  await bad({ token: '' }, 'token'); await bad({ token: 'a b' }, 'token'); await bad({ token: 'ğ'.repeat(10) }, 'token'); await bad({ token: 't'.repeat(4097) }, 'token'); await bad({ token: 12345 }, 'token'); await bad({ token: null }, 'token');
  for (const k of ['provider', 'platform', 'installation_id', 'token']) {
    const body = { provider: 'fcm', platform: 'android', installation_id: uniq('I'), token: 'T' }; delete body[k];
    fail(await api('/me/push-tokens', { method: 'POST', token: u.token, body }), 422, 'VALIDATION_ERROR', k);
  }
  ok(await regToken(u, { provider: 'p'.repeat(32), installation_id: 'i'.repeat(64), token: 't'.repeat(4096) }), 201);
});

T('§10.2 pasifleştirme: 200, mesaj, 15 anahtar, is_active=false, revoked_at dolu, token_version+1; tekrar çağrı 200 sürüm değişmez; ham token yok', async () => {
  const u = await fol();
  const t = (await regToken(u)).json.data;
  const r = await api(`/me/push-tokens/${t.id}`, { method: 'DELETE', token: u.token });
  ok(r, 200, 'Bildirim tokenı pasifleştirildi.');
  shape(r.json.data, TOKEN_SPEC, 'token');
  assert.equal(r.json.data.id, t.id); assert.equal(r.json.data.is_active, false); assert.ok(r.json.data.revoked_at);
  assert.equal(r.json.data.token_version, t.token_version + 1); assert.equal(r.json.data.installation_id, t.installation_id);
  const again = await api(`/me/push-tokens/${t.id}`, { method: 'DELETE', token: u.token });
  ok(again, 200); assert.equal(again.json.data.token_version, r.json.data.token_version); assert.equal(again.json.data.revoked_at, r.json.data.revoked_at);
  const row = await q1('SELECT token, token_hash FROM push_tokens WHERE id=?', [t.id]);
  assert.equal(row.token, null);
});

T('§10.2 yetki: başkasının token\'ı 403/404 (değişmez); olmayan 404; geçersiz kimlik 400; monitored rol de çağırabilir', async () => {
  const a = await fol(), b = await mon();
  const t = (await regToken(a)).json.data;
  const r = await api(`/me/push-tokens/${t.id}`, { method: 'DELETE', token: b.token });
  assert.ok(r.status === 403 || r.status === 404);
  fail(r, r.status);
  assert.equal((await q1('SELECT is_active FROM push_tokens WHERE id=?', [t.id])).is_active, 1);
  fail(await api('/me/push-tokens/99999999', { method: 'DELETE', token: a.token }), 404);
  for (const id of ['abc', '-1', '1.5']) fail(await api(`/me/push-tokens/${id}`, { method: 'DELETE', token: a.token }), 400);
  const mt = (await regToken(b)).json.data;
  ok(await api(`/me/push-tokens/${mt.id}`, { method: 'DELETE', token: b.token }), 200);
});

// ================= §11 bildirimler =================
T('§11.1 bildirim listesi: şekil (23 alan, navigation, delivery), type/title eşleşmesi, boş liste, yalnız kendi bildirimleri', async () => {
  const u = await ownerWithDevice(), o = await ownerWithDevice();
  assert.deepEqual(await myNotes(u), []);
  const r0 = await api('/me/notifications', { token: u.token });
  assert.deepEqual(r0.json.data.pagination.total, 0);
  await sosEvent(o);
  const e = await sosEvent(u);
  const r = await api('/me/notifications', { token: u.token });
  ok(r, 200, 'Bildirimler getirildi.');
  assert.deepEqual(Object.keys(r.json.data).sort(), ['notifications', 'pagination']);
  shape(r.json.data.pagination, PAGE_SPEC);
  assert.equal(r.json.data.notifications.length, 1);
  const n = r.json.data.notifications[0];
  shape(n, NOTE_SPEC, 'notification');
  shape(n.navigation, { screen: 's', event_id: 'id', profile_id: 'id?', route: 's' }, 'navigation');
  shape(n.delivery, { attempt_count: 'i', sent_count: 'i', failed_count: 'i', pending_count: 'i', last_error_code: 's?', last_error_at: 'd?' }, 'delivery');
  assert.equal(n.event_id, e.id); assert.equal(n.profile_id, u.profileId); assert.equal(n.recipient_user_id, u.id); assert.equal(n.recipient_contact_id, null);
  assert.equal(n.type, 'sos'); assert.equal(n.event_type, 'manual_sos'); assert.equal(n.severity, 'critical'); assert.equal(n.delivery_stage, 'emergency');
  assert.equal(n.channel, 'push'); assert.equal(n.status, 'queued'); assert.equal(n.sent_at, null); assert.equal(n.read_at, null); assert.equal(n.provider_message_id, null);
  assert.deepEqual(n.navigation, { screen: 'event_detail', event_id: e.id, profile_id: u.profileId, route: `/events/${e.id}` });
  assert.ok(n.expires_at && new Date(n.expires_at) > new Date());
  assert.deepEqual(n.delivery, { attempt_count: 0, sent_count: 0, failed_count: 0, pending_count: 0, last_error_code: null, last_error_at: null });
  assert.equal(r.json.data.pagination.total, 1);
});

T('§11.1 type eşlemesi: fall countdown->type fall; kritik fizyolojik -> critical; warning (tercih açık) -> warning', async () => {
  const u = await ownerWithDevice(); await enable(u);
  assert.equal((await prefs(u, { ...PREF_DEFAULTS, warning_enabled: true })).status, 200);
  const f = await fallEvent(u);
  await meas(u, { heart_rate_bpm: 140, severity_level: 2, measured_at: iso(-3000) });
  await meas(u, { spo2_percent: 94, severity_level: 0, measured_at: iso(-2000) });
  const notes = await myNotes(u);
  const by = (t) => notes.find((n) => n.event_type === t);
  assert.equal(by('fall').type, 'fall'); assert.equal(by('fall').delivery_stage, 'countdown'); assert.equal(by('fall').event_id, f.id);
  assert.equal(by('high_heart_rate').type, 'critical'); assert.equal(by('high_heart_rate').delivery_stage, 'countdown');
  assert.equal(by('low_spo2').type, 'warning'); assert.equal(by('low_spo2').severity, 'warning'); assert.equal(by('low_spo2').delivery_stage, 'warning');
  for (const n of notes) shape(n, NOTE_SPEC);
});

T('§11.1 sayfalama: id DESC sırası, limit/page, total_pages; taşan sayfalama 400', async () => {
  const u = await ownerWithDevice();
  for (let i = 0; i < 3; i++) { await sosEvent(u); const [{ id }] = await q('SELECT id FROM events WHERE user_id=? AND status=? ORDER BY id DESC LIMIT 1', [u.id, 'escalated']); await putEvent(u, String(id), { action: 'resolve' }); }
  const all = await myNotes(u);
  assert.equal(all.length, 3);
  assert.deepEqual(all.map((n) => Number(n.id)), all.map((n) => Number(n.id)).sort((a, b) => b - a));
  const r = await api('/me/notifications?limit=2&page=2', { token: u.token });
  ok(r, 200);
  assert.deepEqual(r.json.data.pagination, { page: 2, limit: 2, total: 3, total_pages: 2 });
  assert.equal(r.json.data.notifications.length, 1);
  assert.equal(r.json.data.notifications[0].id, all[2].id);
  ok(await api('/me/notifications?limit=1000', { token: u.token }), 200);
  fail(await api('/me/notifications?page=99999999999999999999', { token: u.token }), 400);
});

T('§11 alıcılar: manual_sos -> sahip + kabul edilmiş takipçi; pending/rejected/revoked/başka profil izinli yok; takipçi listesinde kendi bildirimi şekli doğru', async () => {
  const u = await ownerWithDevice();
  const acc = await viewerFor(u, u.profileId);
  const others = [await viewerFor(u, u.profileId, 'pending'), await viewerFor(u, u.profileId, 'rejected'), await viewerFor(u, u.profileId, 'revoked')];
  const p2 = await newProfile(u, 'B'); const other = await viewerFor(u, p2);
  const e = await sosEvent(u);
  const notes = await notesOf(e.id);
  assert.deepEqual(notes.map((n) => String(n.recipient_user_id)).sort(), [u.id, acc.id].sort());
  const fl = await myNotes(acc);
  assert.equal(fl.length, 1); shape(fl[0], NOTE_SPEC);
  assert.equal(fl[0].recipient_user_id, acc.id); assert.equal(fl[0].event_id, e.id);
  for (const x of [...others, other]) assert.equal((await myNotes(x)).length, 0);
});

T('§11 countdown yalnız sahibe; warning olayı varsayılan tercihle bildirim üretmez; warning_enabled açılırsa yalnız sahip/izinli alır', async () => {
  const u = await ownerWithDevice(); await enable(u);
  const f = await viewerFor(u, u.profileId);
  await meas(u, { heart_rate_bpm: 110, measured_at: iso(-4000) });
  assert.equal((await myNotes(u)).length, 0);
  const u2 = await ownerWithDevice(); await enable(u2);
  const f2 = await viewerFor(u2, u2.profileId);
  assert.equal((await prefs(u2, { ...PREF_DEFAULTS, warning_enabled: true })).status, 200);
  assert.equal((await prefs(f2, { ...PREF_DEFAULTS, warning_enabled: true })).status, 200);
  await meas(u2, { heart_rate_bpm: 110, measured_at: iso(-4000) });
  const o = await myNotes(u2), v = await myNotes(f2);
  assert.equal(o.length, 1); assert.equal(o[0].delivery_stage, 'warning'); assert.equal(o[0].type, 'warning');
  assert.equal(v.length, 1);
  const fall = await fallEvent(u2);
  assert.deepEqual((await notesOf(fall.id)).map((n) => [String(n.recipient_user_id), n.delivery_stage]), [[u2.id, 'countdown']]);
  assert.equal((await myNotes(f)).length, 0);
});

T('§11 fall_candidate olay/bildirim üretmez (v1.16); warning bildirimi (high_heart_rate) warning_enabled tercihine bağlıdır', async () => {
  const mk = async (p, m) => { const u = await ownerWithDevice(); await enable(u); await prefs(u, { ...PREF_DEFAULTS, ...p }); await meas(u, m); return myNotes(u); };
  assert.equal((await mk({ warning_enabled: true, fall_enabled: true }, { fall_candidate: true })).length, 0);
  assert.equal((await mk({ warning_enabled: true }, { heart_rate_bpm: 110 })).length, 1);
  assert.equal((await mk({ warning_enabled: false }, { heart_rate_bpm: 110 })).length, 0);
});

T('§11.3 tercihler: tür kapalıysa bildirim üretilmez (push_enabled/sos_enabled/fall_enabled/critical_enabled), sahip ve takipçi ayrı tercih', async () => {
  const u = await ownerWithDevice();
  const f = await viewerFor(u, u.profileId);
  assert.equal((await prefs(u, { ...PREF_DEFAULTS, push_enabled: false })).status, 200);
  assert.equal((await prefs(f, { ...PREF_DEFAULTS, sos_enabled: false })).status, 200);
  const e = await sosEvent(u);
  assert.equal((await notesOf(e.id)).length, 0);
  const u2 = await ownerWithDevice(); const f2 = await viewerFor(u2, u2.profileId);
  assert.equal((await prefs(f2, { ...PREF_DEFAULTS, sos_enabled: false })).status, 200);
  const e2 = await sosEvent(u2);
  assert.deepEqual((await notesOf(e2.id)).map((n) => String(n.recipient_user_id)), [u2.id]);
  const u3 = await ownerWithDevice(); await prefs(u3, { ...PREF_DEFAULTS, fall_enabled: false });
  const e3 = await fallEvent(u3);
  assert.equal((await notesOf(e3.id)).length, 0);
  const u4 = await ownerWithDevice(); await enable(u4); await prefs(u4, { ...PREF_DEFAULTS, critical_enabled: false });
  await meas(u4, { heart_rate_bpm: 140, severity_level: 2 });
  assert.equal((await myNotes(u4)).length, 0);
});

T('§11.3 tercih kapatmak bekleyen gönderimleri iptal eder; yeniden açmak canlandırmaz', async () => {
  const u = await ownerWithDevice();
  const e = await sosEvent(u);
  assert.equal((await myNotes(u))[0].status, 'queued');
  assert.equal((await prefs(u, { ...PREF_DEFAULTS, sos_enabled: false })).status, 200);
  assert.equal((await myNotes(u))[0].status, 'cancelled');
  assert.equal((await prefs(u, PREF_DEFAULTS)).status, 200);
  assert.equal((await myNotes(u))[0].status, 'cancelled');
  assert.equal((await notesOf(e.id))[0].status, 'cancelled');
});

T('§11.2 okundu: 200, mesaj, {id, read_at}; tekrar çağrı ilk read_at korur; listede read_at görünür', async () => {
  const u = await ownerWithDevice();
  await sosEvent(u);
  const [n] = await myNotes(u);
  const r = await api(`/me/notifications/${n.id}/read`, { method: 'PUT', token: u.token, body: {} });
  ok(r, 200, 'Bildirim okundu olarak işaretlendi.');
  shape(r.json.data, { id: 'id', read_at: 'd' }, 'data');
  assert.equal(r.json.data.id, n.id);
  await new Promise((res) => setTimeout(res, 30));
  const r2 = await api(`/me/notifications/${n.id}/read`, { method: 'PUT', token: u.token, body: {} });
  ok(r2, 200); assert.equal(r2.json.data.read_at, r.json.data.read_at);
  assert.equal((await myNotes(u))[0].read_at, r.json.data.read_at);
  const noBody = await api(`/me/notifications/${n.id}/read`, { method: 'PUT', token: u.token });
  ok(noBody, 200);
});

T('§11.2 yetki: başkasının bildirimi 403; olmayan 404; geçersiz kimlik 400; izin kalkınca kendi bildirimi 404', async () => {
  const u = await ownerWithDevice();
  const f = await viewerFor(u, u.profileId);
  await sosEvent(u);
  const [un] = await myNotes(u), [fn] = await myNotes(f);
  fail(await api(`/me/notifications/${un.id}/read`, { method: 'PUT', token: f.token, body: {} }), 403);
  fail(await api(`/me/notifications/${fn.id}/read`, { method: 'PUT', token: u.token, body: {} }), 403);
  assert.equal((await q1('SELECT read_at FROM notifications WHERE id=?', [un.id])).read_at, null);
  fail(await api('/me/notifications/99999999/read', { method: 'PUT', token: u.token, body: {} }), 404);
  for (const id of ['abc', '-1', '1.5']) fail(await api(`/me/notifications/${id}/read`, { method: 'PUT', token: u.token, body: {} }), 400);
  ok(await api(`/access/${f.accessId}`, { method: 'DELETE', token: u.token }), 200);
  fail(await api(`/me/notifications/${fn.id}/read`, { method: 'PUT', token: f.token, body: {} }), 404);
  assert.deepEqual(await myNotes(f), [], 'izin kalkınca geçmiş bildirim okuması kapanır');
  assert.equal((await myNotes(u)).length, 1);
});

T('§11 test olayı bildirimi takipçide görünmez; sahibinde "TEST:" başlığıyla olabilir', async () => {
  const u = await ownerWithDevice();
  const f = await viewerFor(u, u.profileId);
  await sosEvent(u, { activity_code: 'safe_fall_test' });
  assert.deepEqual(await myNotes(f), []);
});

T('§11 push worker: kayıtlı aktif token + sahte taşıyıcı -> bildirim sent, sent_at/provider_message_id dolu, delivery sayaçları; pasif token ile gönderilmez', async () => {
  const u = await ownerWithDevice();
  const calls = [];
  const transports = new Map([['test', { send: async (a) => { calls.push(a); return { ok: true, messageId: `MSG-${calls.length}` }; } }]]);
  const t = (await regToken(u, { provider: 'test', token: uniq('TT') })).json.data;
  const e = await sosEvent(u);
  const [n0] = await notesOf(e.id);
  await processQueuedPushNotifications({ transports, notificationIds: [String(n0.id)] });
  assert.equal(calls.length, 1);
  const [n] = await myNotes(u);
  assert.equal(n.status, 'sent'); assert.ok(n.sent_at); assert.ok(ISO.test(n.sent_at)); assert.equal(n.provider_message_id, 'MSG-1');
  assert.equal(n.delivery.sent_count, 1); assert.equal(n.delivery.attempt_count, 1); assert.equal(n.delivery.failed_count, 0); assert.equal(n.delivery.pending_count, 0);
  shape(n, NOTE_SPEC);
  // pasif token
  const u2 = await ownerWithDevice();
  const t2 = (await regToken(u2, { provider: 'test', token: uniq('TT') })).json.data;
  ok(await api(`/me/push-tokens/${t2.id}`, { method: 'DELETE', token: u2.token }), 200);
  const e2 = await sosEvent(u2);
  const [m0] = await notesOf(e2.id);
  const before = calls.length;
  await processQueuedPushNotifications({ transports, notificationIds: [String(m0.id)] });
  assert.equal(calls.length, before, 'pasif token ile gönderim yapılmamalı');
  assert.notEqual((await myNotes(u2))[0].status, 'sent');
  assert.ok(t.id);
});

T('§11.1 olay kapanınca kuyruktaki bildirim cancelled görünür; kapalı olay bildirimi listeden silinmez', async () => {
  const u = await ownerWithDevice();
  const e = await fallEvent(u);
  assert.equal((await myNotes(u))[0].status, 'queued');
  ok(await putEvent(u, e.id, { action: 'cancel' }), 200);
  const [n] = await myNotes(u);
  assert.equal(n.status, 'cancelled'); assert.equal(n.event_id, e.id);
});

// ================= §11.3 tercihler =================
T('§11.3 GET: kaydedilmemiş varsayılanlar (8 alan, updated_at null), mesaj', async () => {
  const u = await mon();
  const r = await prefs(u);
  ok(r, 200, 'Bildirim tercihleri getirildi.');
  assert.deepEqual(Object.keys(r.json.data).sort(), ['user_id', ...PREF_FIELDS, 'updated_at'].sort());
  assert.deepEqual(r.json.data, { user_id: u.id, ...PREF_DEFAULTS, updated_at: null });
  for (const k of PREF_FIELDS) assert.equal(typeof r.json.data[k], 'boolean');
});

T('§11.3 PUT: 200, GET ile aynı alanlar, updated_at ISO; GET kalıcı döner; başka kullanıcıyı etkilemez; her iki rol', async () => {
  for (const role of ['monitored', 'follower']) {
    const u = await register({ role }), o = await register({ role });
    const body = { push_enabled: false, sos_enabled: false, fall_enabled: true, critical_enabled: false, warning_enabled: true, sound_enabled: false, vibration_enabled: false };
    const r = await prefs(u, body);
    ok(r, 200);
    assert.deepEqual(Object.keys(r.json.data).sort(), ['user_id', ...PREF_FIELDS, 'updated_at'].sort());
    assert.deepEqual({ ...r.json.data, updated_at: undefined }, { user_id: u.id, ...body, updated_at: undefined });
    assert.ok(ISO.test(r.json.data.updated_at));
    const g = await prefs(u);
    assert.deepEqual(g.json.data, r.json.data);
    assert.deepEqual((await prefs(o)).json.data, { user_id: o.id, ...PREF_DEFAULTS, updated_at: null });
    const again = await prefs(u, PREF_DEFAULTS);
    assert.deepEqual({ ...again.json.data, updated_at: undefined }, { user_id: u.id, ...PREF_DEFAULTS, updated_at: undefined });
  }
});

T('§11.3 PUT validasyon: yedi alanın tamamı JSON boolean zorunlu; eksik/metin/sayı/null -> 422 details[].field', async () => {
  const u = await mon();
  for (const k of PREF_FIELDS) {
    const miss = { ...PREF_DEFAULTS }; delete miss[k];
    fail(await prefs(u, miss), 422, 'VALIDATION_ERROR', k);
    for (const v of ['true', 'false', 1, 0, null, 'yes', []]) fail(await prefs(u, { ...PREF_DEFAULTS, [k]: v }), 422, 'VALIDATION_ERROR', k);
  }
  const e = await prefs(u, {});
  fail(e, 422, 'VALIDATION_ERROR');
  assert.deepEqual((e.json.error.details || []).map((d) => d.field).sort(), [...PREF_FIELDS].sort());
  assert.equal((await prefs(u)).json.data.updated_at, null, 'hatalı istek kaydetmemeli');
});

// ================= çoklu / son kontroller =================
T('§1 kimlikler string, zamanlar ISO UTC; tüm olay/bildirim/kişi/token yanıtlarında sayısal kimlik yok', async () => {
  const u = await ownerWithDevice();
  const f = await viewerFor(u, u.profileId);
  await regToken(u, { provider: 'test' });
  await api('/me/contacts', { method: 'POST', token: u.token, body: { full_name: 'A', phone_number: '+905551230099' } });
  const e = await sosEvent(u);
  const walk = (v, path) => {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${path}[${i}]`));
    if (v && typeof v === 'object') return Object.entries(v).forEach(([k, x]) => {
      if (/(^|_)id$/.test(k) && x !== null) assert.equal(typeof x, 'string', `${path}.${k} string olmalı`);
      if (/_at$/.test(k) && x !== null) assert.ok(ISO.test(x), `${path}.${k} ISO UTC: ${x}`);
      walk(x, `${path}.${k}`);
    });
  };
  for (const p of ['/me/events', '/me/contacts', '/me/notifications', `/events/${e.id}`, `/profiles/${u.profileId}/events`, `/users/${u.id}/events`]) walk((await api(p, { token: u.token })).json.data, p);
  walk((await api('/me/notifications', { token: f.token })).json.data, 'follower notes');
});

T('§12 VALIDATION_ERROR yanıtlarında error.details alan listesi (details[].field) bulunmalı', async () => {
  assert.equal(noDetails.size, 0, `details=null dönen 422 yanıtları:\n${[...noDetails].map(([m, w]) => `  - "${m}" (alan ${w})`).join('\n')}`);
});

await runSuite('endpoints/events', cases);
