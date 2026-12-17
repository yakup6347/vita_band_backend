// §10-§11: push token, bildirim kuyruğu/alıcılar/tercihler/okundu, push worker (sahte transport).
import { runSuite } from '../harness.mjs';
import { assert, api, register, ownerWithDevice, sample, iso, uniq, q, q1, cfg, putProfile, addFollower, phoneEvent, notesOf, newProfile, newDevice, pairDevice, regToken } from './helpers.mjs';
const { processExpiredPendingEvents } = await import('../../../src/workers/event.worker.js');
const { processQueuedPushNotifications } = await import('../../../src/workers/push.worker.js');
const { env } = await import('../../../src/config/env.js');

const cases = [];
const T = (t, f) => cases.push([t, f]);
const DEFAULTS = { push_enabled: true, sos_enabled: true, fall_enabled: true, critical_enabled: true, warning_enabled: false, sound_enabled: true, vibration_enabled: true };
const prefs = (u, body) => api('/me/notification-preferences', { method: body ? 'PUT' : 'GET', token: u.token, ...(body ? { body } : {}) });
const measure = (u, items) => api(`/me/devices/${u.deviceId}/measurements`, { method: 'POST', token: u.token, body: { measurements: Array.isArray(items) ? items : [items] } });
const enable = async (u) => { assert.equal((await putProfile(u, u.profileId, cfg())).status, 200); };
const sos = async (u, o = {}) => { const r = await phoneEvent(u, u.deviceId, { event_type: 'manual_sos', activity_code: 'rest', ...o }); assert.equal(r.status, 201, r.text); return r.json.data.event; };
const expire = (id) => q('UPDATE events SET created_at=UTC_TIMESTAMP(3)-INTERVAL 2 MINUTE, deadline_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE id=?', [id]);
const withCountdown = async (sec, fn) => { const old = env.EVENT_COUNTDOWN_SECONDS; env.EVENT_COUNTDOWN_SECONDS = sec; try { return await fn(); } finally { env.EVENT_COUNTDOWN_SECONDS = old; } };
const transportOf = (fn) => new Map([['test', { send: fn }]]);
const run = (ids, transports, extra = {}) => processQueuedPushNotifications({ transports, notificationIds: ids.map(String), ...extra });
const recips = (notes) => notes.map((n) => String(n.recipient_user_id)).sort();
const nrow = (id) => q1('SELECT * FROM notifications WHERE id=?', [id]);
const deliveries = (nid) => q('SELECT * FROM push_deliveries WHERE notification_id=? ORDER BY id', [nid]);
const attempts = (nid) => q('SELECT a.* FROM push_attempts a JOIN push_deliveries d ON d.id=a.delivery_id WHERE d.notification_id=? ORDER BY a.id', [nid]);
const invite = async (owner, profileId, viewer) => { const r = await api(`/profiles/${profileId}/access`, { method: 'POST', token: owner.token, body: { viewer_id: viewer.id } }); assert.equal(r.status, 201, r.text); return r.json.data.id; };

// ================= Alıcılar =================
T('SOS alıcıları: yalnız sahip + kabul edilmiş izinli takipçi; bekleyen/reddedilen/iptal/başka profil/acil kişi/telefon kişisi alıcı değil; SMS yok', async () => {
  const u = await ownerWithDevice();
  const acc = await addFollower(u, u.profileId);
  const pend = await register({ role: 'follower' }); await invite(u, u.profileId, pend);
  const rej = await register({ role: 'follower' }); const rejId = await invite(u, u.profileId, rej);
  await api(`/access/${rejId}`, { method: 'PUT', token: rej.token, body: { action: 'reject' } });
  const rev = await addFollower(u, u.profileId); await api(`/access/${rev.accessId}`, { method: 'DELETE', token: u.token });
  const p2 = await newProfile(u, 'B'); const other = await addFollower(u, p2);
  const contact = await register({ role: 'follower' });
  await api('/me/contacts', { method: 'POST', token: u.token, body: { full_name: 'Acil', linked_user_id: contact.id } });
  await api('/me/contacts', { method: 'POST', token: u.token, body: { full_name: 'Tel', phone_number: '+905551230000' } });
  const e = await sos(u);
  const notes = await notesOf(e.id);
  assert.deepEqual(recips(notes), [u.id, acc.id].sort());
  for (const n of notes) {
    assert.equal(n.channel, 'push'); assert.equal(n.recipient_contact_id, null); assert.equal(n.status, 'queued');
    assert.equal(n.delivery_stage, 'emergency'); assert.equal(n.type, 'sos'); assert.equal(n.event_type, 'manual_sos'); assert.equal(n.severity, 'critical');
    assert.equal(n.title, 'SOS Çağrısı');
    const ttl = new Date(n.expires_at).getTime() - Date.now();
    assert.ok(ttl > 55 * 60000 && ttl <= 60 * 60000 + 2000, `expires ${ttl}`);
  }
  assert.equal(Number((await q("SELECT COUNT(*) c FROM notifications WHERE channel='sms' AND event_id=?", [e.id]))[0].c), 0);
  assert.ok(other.id && rej.id && rev.id);
});

T('Düşme: countdown yalnız sahibe (expires=deadline); süre dolunca emergency sahip+takipçi, countdown cancelled', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId);
  const r = await phoneEvent(u, u.deviceId); const e = r.json.data.event;
  let notes = await notesOf(e.id);
  assert.equal(notes.length, 1);
  assert.equal(String(notes[0].recipient_user_id), u.id); assert.equal(notes[0].delivery_stage, 'countdown');
  assert.equal(new Date(notes[0].expires_at).toISOString(), e.deadline_at);
  assert.equal(notes[0].title, 'Düşme Bildirimi'); assert.equal(notes[0].type, 'fall');
  assert.match(notes[0].message, /Geri sayım/);
  await expire(e.id); await processExpiredPendingEvents();
  notes = await notesOf(e.id);
  assert.deepEqual(recips(notes.filter((n) => n.delivery_stage === 'emergency')), [u.id, f.id].sort());
  assert.equal(notes.find((n) => n.delivery_stage === 'countdown').status, 'cancelled');
  assert.match(notes.find((n) => n.delivery_stage === 'emergency').message, /Yeni sağlık olayı/);
});

T('Test olayı (safe_fall_test): yalnız sahibine, başlık TEST: ile; takipçiye hiç', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId);
  const e = await sos(u, { activity_code: 'safe_fall_test' });
  const notes = await notesOf(e.id);
  assert.deepEqual(recips(notes), [u.id]);
  assert.equal(notes[0].title, 'TEST: SOS Çağrısı');
  assert.equal((await api('/me/notifications', { token: f.token })).json.data.notifications.length, 0);
});

T('Profilsiz cihaz olayı: yalnız sahibine bildirim', async () => {
  const u = await ownerWithDevice(); await addFollower(u, u.profileId);
  const d = await newDevice(u);
  const r = await phoneEvent(u, d, { event_type: 'manual_sos', activity_code: 'rest' });
  assert.deepEqual(recips(await notesOf(r.json.data.event.id)), [u.id]);
});

T('Aynı açık olayda tekrar eden SOS/aşama: bildirim satırı çoğalmaz', async () => {
  const u = await ownerWithDevice(); await addFollower(u, u.profileId);
  const e = await sos(u, { event_key: 'A1' });
  await sos(u, { event_key: 'A1' }).catch(() => {});
  await phoneEvent(u, u.deviceId, { event_key: 'A2', event_type: 'manual_sos', activity_code: 'rest' });
  assert.equal((await notesOf(e.id)).length, 2);
});

T('Sunucu kritik hr olayı: tür critical, başlık "Kritik Sağlık Bildirimi", tür-uyumlu', async () => {
  await withCountdown(0, async () => {
    const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId); await enable(u);
    await measure(u, sample({ heart_rate_bpm: 140, severity_level: 2, measured_at: iso(-2000) }));
    const e = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
    const notes = await notesOf(e.id);
    assert.deepEqual(recips(notes), [u.id, f.id].sort());
    for (const n of notes) { assert.equal(n.type, 'critical'); assert.equal(n.title, 'Kritik Sağlık Bildirimi'); assert.equal(n.event_type, 'high_heart_rate'); assert.equal(n.delivery_stage, 'emergency'); }
  });
});

T('Warning: varsayılan kapalı -> bildirim yok; takipçi warning açınca yalnız takipçi alır (stage warning, +5 dk)', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId); await enable(u);
  assert.equal((await prefs(f, { ...DEFAULTS, warning_enabled: true })).status, 200);
  await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-2000) }));
  const e = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
  const notes = await notesOf(e.id);
  assert.deepEqual(recips(notes), [f.id]);
  assert.equal(notes[0].delivery_stage, 'warning'); assert.equal(notes[0].type, 'warning'); assert.equal(notes[0].severity, 'warning'); assert.equal(notes[0].title, 'Sağlık Uyarısı');
  const ttl = new Date(notes[0].expires_at).getTime() - Date.now();
  assert.ok(ttl > 4 * 60000 && ttl <= 5 * 60000 + 2000, `ttl ${ttl}`);
});

T('Warning -> critical: warning bildirimi cancelled; yeni aşama (countdown sahibe); aynı olay kimliği', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId); await enable(u);
  await prefs(f, { ...DEFAULTS, warning_enabled: true });
  await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-4000) }));
  const e = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
  await measure(u, sample({ heart_rate_bpm: 140, severity_level: 2, measured_at: iso(-2000) }));
  const notes = await notesOf(e.id);
  const w = notes.find((n) => n.delivery_stage === 'warning');
  assert.equal(w.status, 'cancelled');
  const cd = notes.find((n) => n.delivery_stage === 'countdown');
  assert.equal(String(cd.recipient_user_id), u.id); assert.equal(cd.status, 'queued');
  await expire(e.id); await processExpiredPendingEvents();
  const em = (await notesOf(e.id)).filter((n) => n.delivery_stage === 'emergency');
  assert.deepEqual(recips(em), [u.id, f.id].sort());
});

T('Warning normale dönünce (resolved) bekleyen warning bildirimi cancelled', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId); await enable(u);
  await prefs(f, { ...DEFAULTS, warning_enabled: true });
  await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-4000) }));
  const e = await q1("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
  await measure(u, sample({ heart_rate_bpm: 70, measured_at: iso(-2000) }));
  assert.equal((await notesOf(e.id))[0].status, 'cancelled');
});

// tercih matrisi: [ad, takipçi tercihleri, sahne, beklenen takipçi bildirimi]
const matrix = [
  ['varsayılan: SOS gider', {}, 'sos', true],
  ['sos_enabled=false: SOS yok', { sos_enabled: false }, 'sos', false],
  ['push_enabled=false: SOS yok', { push_enabled: false }, 'sos', false],
  ['fall_enabled=false: sos yine gider', { fall_enabled: false }, 'sos', true],
  ['critical_enabled=false: SOS yine gider', { critical_enabled: false }, 'sos', true],
  ['varsayılan: düşme (kritik) gider', {}, 'fall', true],
  ['fall_enabled=false: düşme yok', { fall_enabled: false }, 'fall', false],
  ['sos_enabled=false: düşme yine gider', { sos_enabled: false }, 'fall', true],
  ['critical_enabled=false: düşme yine gider', { critical_enabled: false }, 'fall', true],
  ['varsayılan: hr kritik gider', {}, 'hr', true],
  ['critical_enabled=false: hr kritik yok', { critical_enabled: false }, 'hr', false],
  ['fall_enabled=false: hr kritik yine gider', { fall_enabled: false }, 'hr', true],
  ['push_enabled=false: hr yok', { push_enabled: false }, 'hr', false],
  ['varsayılan: hr warning yok', {}, 'hrw', false],
  ['warning_enabled=true: hr warning gider', { warning_enabled: true }, 'hrw', true],
  ['warning_enabled=true, critical_enabled=false: hr warning gider', { warning_enabled: true, critical_enabled: false }, 'hrw', true],
  ['warning_enabled=true, push_enabled=false: hr warning yok', { warning_enabled: true, push_enabled: false }, 'hrw', false],
  ['v1.16 fall_candidate olay açmaz: varsayılan tercihle bildirim yok', {}, 'fallw', false],
  ['v1.16 fall_candidate olay açmaz: warning_enabled=true, fall_enabled=true bile bildirim yok', { warning_enabled: true }, 'fallw', false],
  ['warning_enabled=true, fall_enabled=false: hr warning gider (fall tercihi etkilemez)', { warning_enabled: true, fall_enabled: false }, 'hrw', true],
  ['warning_enabled=false, fall_enabled=true: hr warning yok', { warning_enabled: false, fall_enabled: true }, 'hrw', false],
  ['sound/vibration kapalı bildirimi engellemez', { sound_enabled: false, vibration_enabled: false }, 'sos', true],
];
for (const [name, pv, scene, expected] of matrix) {
  T(`Tercih etkisi: ${name}`, async () => {
    await withCountdown(0, async () => {
      const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId); await enable(u);
      assert.equal((await prefs(f, { ...DEFAULTS, ...pv })).status, 200);
      let eid;
      if (scene === 'sos') eid = (await sos(u)).id;
      else if (scene === 'fall') eid = (await phoneEvent(u, u.deviceId)).json.data.event.id;
      else if (scene === 'hr') { await measure(u, sample({ heart_rate_bpm: 140, severity_level: 2, measured_at: iso(-2000) })); eid = (await q1("SELECT id FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id])).id; }
      else if (scene === 'hrw') { await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-2000) })); eid = (await q1("SELECT id FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id])).id; }
      else {
        await measure(u, sample({ fall_candidate: true, measured_at: iso(-2000) }));
        assert.equal((await q("SELECT id FROM events WHERE user_id=? AND event_type='fall'", [u.id])).length, 0, 'fall_candidate olay açmaz');
        assert.equal(Number((await q('SELECT COUNT(*) c FROM notifications WHERE recipient_user_id=?', [f.id]))[0].c), 0);
        return;
      }
      const got = (await notesOf(eid)).some((n) => String(n.recipient_user_id) === f.id);
      assert.equal(got, expected);
    });
  });
}

T('Sahip tercihi ayrı: sahip push kapalıyken takipçi yine alır; takipçi tercihi sahibi etkilemez', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId);
  await prefs(u, { ...DEFAULTS, sos_enabled: false });
  const e = await sos(u);
  assert.deepEqual(recips(await notesOf(e.id)), [f.id]);
});

// ================= Tercih uçları =================
T('Tercih GET varsayılanlar ve şekil; PUT 7 alan zorunlu boolean', async () => {
  const u = await register({ role: 'follower' });
  const g = await prefs(u);
  assert.equal(g.status, 200, g.text);
  assert.deepEqual(g.json.data, { user_id: u.id, ...DEFAULTS, updated_at: null });
  for (const k of Object.keys(DEFAULTS)) {
    const b = { ...DEFAULTS }; delete b[k];
    assert.equal((await prefs(u, b)).status, 422, `${k} eksik`);
    for (const bad of ['true', 1, 0, null, 'false', [], {}]) assert.equal((await prefs(u, { ...DEFAULTS, [k]: bad })).status, 422, `${k}=${JSON.stringify(bad)}`);
  }
  assert.equal((await prefs(u, {})).status, 422);
  assert.equal((await prefs(u)).json.data.updated_at, null, 'başarısız PUT kayıt oluşturmaz');
});

T('Tercih PUT: kaydedilir, updated_at dolar, user_id gövdeden alınmaz, diğer kullanıcılar etkilenmez, ekstra alan yok sayılır', async () => {
  const u = await register({ role: 'follower' }); const o = await register();
  const r = await prefs(u, { ...DEFAULTS, warning_enabled: true, sound_enabled: false, user_id: o.id, evil: 1 });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.user_id, u.id); assert.equal(r.json.data.warning_enabled, true); assert.equal(r.json.data.sound_enabled, false);
  assert.match(r.json.data.updated_at, /Z$/);
  assert.equal((await prefs(u)).json.data.warning_enabled, true);
  assert.equal((await prefs(o)).json.data.warning_enabled, false);
  assert.equal((await prefs(o)).json.data.updated_at, null);
  assert.equal((await api('/me/notification-preferences', { method: 'PUT', body: DEFAULTS })).status, 401);
  assert.deepEqual(Object.keys(r.json.data).sort(), [...Object.keys(DEFAULTS), 'updated_at', 'user_id'].sort());
});

T('Tercih kapatma bekleyen bildirimleri iptal eder (yalnız o kullanıcının); yeniden açma diriltmez', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId);
  const e = await sos(u);
  let notes = await notesOf(e.id);
  const nf = notes.find((n) => String(n.recipient_user_id) === f.id), no = notes.find((n) => String(n.recipient_user_id) === u.id);
  await regToken(f, uniq('IN'), uniq('TK'));
  await prefs(f, { ...DEFAULTS, sos_enabled: false });
  assert.equal((await nrow(nf.id)).status, 'cancelled');
  assert.equal((await nrow(no.id)).status, 'queued');
  await prefs(f, DEFAULTS);
  assert.equal((await nrow(nf.id)).status, 'cancelled', 'yeniden açmak iptal edilmişi göndermez');
  const calls = [];
  await run([nf.id], transportOf(async (a) => { calls.push(a); return { ok: true, messageId: 'x' }; }));
  assert.equal(calls.length, 0);
});

T('Tercih: warning_enabled kapatma bekleyen warning bildirimini iptal eder; kritik dokunulmaz', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId); await enable(u);
  await prefs(f, { ...DEFAULTS, warning_enabled: true });
  await measure(u, sample({ heart_rate_bpm: 110, severity_level: 1, measured_at: iso(-2000) }));
  const e = await q1("SELECT id FROM events WHERE user_id=? AND event_type='high_heart_rate'", [u.id]);
  const w = (await notesOf(e.id))[0]; assert.equal(w.status, 'queued');
  await prefs(f, DEFAULTS);
  assert.equal((await nrow(w.id)).status, 'cancelled');
});

T('Tercih: push_enabled=false tüm bekleyenleri, delivery kayıtlarıyla birlikte iptal eder', async () => {
  const u = await ownerWithDevice();
  const e = await sos(u); const n = (await notesOf(e.id))[0];
  await regToken(u, uniq('IN'), uniq('TK'));
  // delivery oluşsun: hata ile (retryable) kuyrukta bırak
  await run([n.id], transportOf(async () => ({ ok: false, code: 'UNAVAILABLE', retryable: true })));
  assert.equal((await deliveries(n.id)).length, 1);
  await prefs(u, { ...DEFAULTS, push_enabled: false });
  assert.equal((await nrow(n.id)).status, 'cancelled');
  const d = await deliveries(n.id);
  assert.equal(d[0].status, 'cancelled'); assert.equal(d[0].last_error_code, 'PREFERENCE_DISABLED');
});

// ================= Olay kapanışında bildirim iptali =================
T('cancel/resolve bekleyen tüm bildirimleri iptal eder (delivery dahil)', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId);
  const e = (await phoneEvent(u, u.deviceId)).json.data.event;
  await regToken(u, uniq('IN'), uniq('TK'));
  await run((await notesOf(e.id)).map((n) => n.id), transportOf(async () => ({ ok: false, code: 'UNAVAILABLE', retryable: true })));
  assert.equal((await api(`/me/events/${e.id}`, { method: 'PUT', token: u.token, body: { action: 'cancel' } })).status, 200);
  for (const n of await notesOf(e.id)) assert.equal(n.status, 'cancelled');
  for (const d of await deliveries((await notesOf(e.id))[0].id)) assert.equal(d.status, 'cancelled');
  // escalated -> resolve
  const e2 = await sos(u, { event_key: 'R2' });
  assert.equal((await api(`/me/events/${e2.id}`, { method: 'PUT', token: u.token, body: { action: 'resolve' } })).status, 200);
  for (const n of await notesOf(e2.id)) assert.equal(n.status, 'cancelled', 'resolve sonrası queued bildirimler cancelled');
  assert.ok(f.id);
});

// ================= Liste / okundu =================
T('Bildirim listesi: şekil, sıralama id DESC, sayfalama, yalnız kendi bildirimleri', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId);
  const ids = [];
  for (let i = 0; i < 3; i++) { const e = await sos(u, { event_key: `LS${i}` }); ids.push(e.id); await api(`/me/events/${e.id}`, { method: 'PUT', token: u.token, body: { action: 'resolve' } }); }
  const r = await api('/me/notifications?limit=2&page=1', { token: u.token });
  assert.equal(r.status, 200, r.text);
  const d = r.json.data;
  assert.equal(d.pagination.total, 3); assert.equal(d.pagination.total_pages, 2); assert.equal(d.notifications.length, 2);
  const n0 = d.notifications[0];
  assert.deepEqual(Object.keys(n0).sort(), ['channel', 'created_at', 'delivery', 'delivery_stage', 'event_id', 'event_type', 'expires_at', 'id', 'message', 'navigation', 'profile_id', 'provider_message_id', 'read_at', 'recipient_contact_id', 'recipient_user_id', 'sent_at', 'severity', 'status', 'title', 'type', 'updated_at']);
  assert.deepEqual(Object.keys(n0.delivery).sort(), ['attempt_count', 'failed_count', 'last_error_at', 'last_error_code', 'pending_count', 'sent_count']);
  assert.deepEqual(n0.navigation, { screen: 'event_detail', event_id: n0.event_id, profile_id: u.profileId, route: `/events/${n0.event_id}` });
  assert.ok(Number(d.notifications[0].id) > Number(d.notifications[1].id));
  assert.equal(n0.recipient_user_id, u.id); assert.equal(n0.profile_id, u.profileId);
  const all = (await api('/me/notifications', { token: f.token })).json.data;
  assert.equal(all.pagination.total, 3);
  assert.ok(all.notifications.every((n) => n.recipient_user_id === f.id));
  assert.equal((await api('/me/notifications')).status, 401);
  const over = await api('/me/notifications?page=9007199254740991&limit=100', { token: u.token });
  assert.equal(over.status, 400);
  assert.ok(ids.length === 3);
});

T('Okundu işaretleme: 200, ilk read_at korunur; başkasının 403; yok 404; geçersiz 400; boş gövde/{}', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId);
  const e = await sos(u);
  const nf = (await notesOf(e.id)).find((n) => String(n.recipient_user_id) === f.id);
  const r1 = await api(`/me/notifications/${nf.id}/read`, { method: 'PUT', token: f.token, body: {} });
  assert.equal(r1.status, 200, r1.text);
  assert.deepEqual(Object.keys(r1.json.data).sort(), ['id', 'read_at']);
  await new Promise((r) => setTimeout(r, 30));
  const r2 = await api(`/me/notifications/${nf.id}/read`, { method: 'PUT', token: f.token });
  assert.equal(r2.json.data.read_at, r1.json.data.read_at, 'ilk read_at korunur');
  assert.equal((await api(`/me/notifications/${nf.id}/read`, { method: 'PUT', token: u.token })).status, 403);
  assert.equal((await api(`/me/notifications/${nf.id}/read`, { method: 'PUT' })).status, 401);
  assert.equal((await api('/me/notifications/99999999/read', { method: 'PUT', token: u.token })).status, 404);
  for (const bad of ['abc', '0', '-3', '1.2']) assert.equal((await api(`/me/notifications/${bad}/read`, { method: 'PUT', token: u.token })).status, 400, bad);
  const listed = (await api('/me/notifications', { token: f.token })).json.data.notifications.find((n) => n.id === String(nf.id));
  assert.equal(listed.read_at, r1.json.data.read_at);
  assert.equal((await api('/me/notifications', { token: u.token })).json.data.notifications[0].read_at, null, 'başkasının okuması diğerini etkilemez');
});

T('İzin iptali sonrası takipçi: liste boş, okundu 404; sahip bildirimi etkilenmez', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId);
  const e = await sos(u);
  const nf = (await notesOf(e.id)).find((n) => String(n.recipient_user_id) === f.id);
  await api(`/access/${f.accessId}`, { method: 'DELETE', token: u.token });
  assert.equal((await api('/me/notifications', { token: f.token })).json.data.notifications.length, 0);
  assert.equal((await api(`/me/notifications/${nf.id}/read`, { method: 'PUT', token: f.token })).status, 404);
  assert.equal((await api('/me/notifications', { token: u.token })).json.data.notifications.length, 1);
});

T('Takipçi için test-olayı bildirimi oluşmaz; SQL ile eklenmiş olsa da liste görmez ve worker göndermez', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId);
  const e = await sos(u, { activity_code: 'safe_fall_test' });
  const ins = await q("INSERT INTO notifications (event_id,recipient_user_id,recipient_contact_id,title,message,type,event_type,severity,delivery_stage,channel,status,expires_at,created_at,updated_at) VALUES (?,?,NULL,'t','m','sos','manual_sos','critical','emergency','push','queued',UTC_TIMESTAMP(3)+INTERVAL 1 HOUR,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3))", [e.id, f.id]);
  assert.equal((await api('/me/notifications', { token: f.token })).json.data.notifications.length, 0);
  await regToken(f, uniq('IN'), uniq('TK'));
  const calls = [];
  await run([ins.insertId], transportOf(async (a) => { calls.push(a); return { ok: true, messageId: 'z' }; }));
  assert.equal(calls.length, 0);
  assert.equal((await nrow(ins.insertId)).status, 'cancelled');
});

// ================= Push token =================
const tokBody = (o = {}) => ({ provider: 'test', platform: 'android', installation_id: uniq('INST'), token: uniq('TOKEN'), ...o });
const regRaw = (u, b) => api('/me/push-tokens', { method: 'POST', token: u.token, body: b });

T('Token kaydı: 201, şekil, ham token/hash yok, token_version=1', async () => {
  const u = await register();
  const b = tokBody();
  const r = await regRaw(u, b);
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(Object.keys(r.json.data).sort(), ['created_at', 'id', 'installation_id', 'invalidated_at', 'is_active', 'last_error_code', 'last_registered_at', 'last_used_at', 'platform', 'provider', 'revoked_at', 'token_version', 'updated_at', 'user_id']);
  assert.equal(r.json.data.token_version, 1); assert.equal(r.json.data.is_active, true); assert.equal(r.json.data.user_id, u.id);
  assert.ok(!r.text.includes(b.token));
});

const badTok = [
  ['provider boş', { provider: '' }], ['provider 33 karakter', { provider: 'p'.repeat(33) }], ['provider boşluklu', { provider: 'a b' }], ['provider Unicode', { provider: 'fcmş' }], ['provider eksik', { provider: undefined }], ['provider sayı', { provider: 5 }],
  ['platform windows', { platform: 'windows' }], ['platform eksik', { platform: undefined }], ['platform boş', { platform: '' }],
  ['installation boş', { installation_id: '' }], ['installation 65', { installation_id: 'i'.repeat(65) }], ['installation boşluklu', { installation_id: 'a b' }], ['installation Unicode', { installation_id: 'kurulumş' }], ['installation eksik', { installation_id: undefined }],
  ['token boş', { token: '' }], ['token boşluklu', { token: 'ab cd' }], ['token 4097 bayt', { token: 't'.repeat(4097) }], ['token Unicode', { token: 'tokenş' }], ['token eksik', { token: undefined }], ['token sayı', { token: 12345 }], ['token newline', { token: 'abc\ndef' }], ['token tab', { token: 'abc\tdef' }], ['token kontrol karakteri', { token: 'abc\u0001' }],
];
for (const [name, ov] of badTok) {
  T(`Token doğrulama 422: ${name}`, async () => {
    const u = await register();
    const b = tokBody(ov); for (const k of Object.keys(b)) if (b[k] === undefined) delete b[k];
    const r = await regRaw(u, b);
    assert.equal(r.status, 422, `${r.status} ${r.text.slice(0, 150)}`);
  });
}
T('Token sınırları: provider 32, installation 64, token 4096 bayt kabul', async () => {
  const u = await register();
  const r = await regRaw(u, tokBody({ provider: 'p'.repeat(32), installation_id: 'i'.repeat(64), token: 't'.repeat(4096) }));
  assert.equal(r.status, 201, r.text);
});
T('Token: boşluklu uçlar kırpılır; platform/provider büyük harf normalize edilir', async () => {
  const u = await register();
  const r = await regRaw(u, tokBody({ provider: ' FCM ', platform: ' iOS ' }));
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.data.provider, 'fcm'); assert.equal(r.json.data.platform, 'ios');
});

T('Aynı kurulum aynı token: kuşak artmaz, id aynı; yeni token: kuşak artar; platform değişimi kuşak artırır', async () => {
  const u = await register();
  const inst = uniq('IN');
  const a = (await regRaw(u, tokBody({ installation_id: inst, token: 'TK1' + inst }))).json.data;
  const b = (await regRaw(u, tokBody({ installation_id: inst, token: 'TK1' + inst }))).json.data;
  assert.equal(b.id, a.id); assert.equal(b.token_version, a.token_version);
  const c = (await regRaw(u, tokBody({ installation_id: inst, token: 'TK2' + inst }))).json.data;
  assert.equal(c.id, a.id); assert.equal(c.token_version, a.token_version + 1);
  const d = (await regRaw(u, tokBody({ installation_id: inst, token: 'TK2' + inst, platform: 'ios' }))).json.data;
  assert.equal(d.token_version, c.token_version + 1); assert.equal(d.platform, 'ios');
});

T('Başka hesabın aktif kurulumunu farklı token ile devralmak 409; aynı token ile devralma kuşak artırır', async () => {
  const a = await register(); const b = await register();
  const inst = uniq('IN'); const tk = uniq('TK');
  const ra = (await regRaw(a, tokBody({ installation_id: inst, token: tk }))).json.data;
  const bad = await regRaw(b, tokBody({ installation_id: inst, token: uniq('OTHER') }));
  assert.equal(bad.status, 409, bad.text);
  assert.equal((await q1('SELECT user_id FROM push_tokens WHERE id=?', [ra.id])).user_id.toString(), a.id);
  const ok = await regRaw(b, tokBody({ installation_id: inst, token: tk }));
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.json.data.user_id, b.id); assert.equal(ok.json.data.token_version, ra.token_version + 1);
});

T('Pasif kurulum başka hesaba farklı tokenla devredilebilir (aktif değilse 409 yok)', async () => {
  const a = await register(); const b = await register();
  const inst = uniq('IN');
  const ra = (await regRaw(a, tokBody({ installation_id: inst }))).json.data;
  assert.equal((await api(`/me/push-tokens/${ra.id}`, { method: 'DELETE', token: a.token })).status, 200);
  const r = await regRaw(b, tokBody({ installation_id: inst, token: uniq('NEW') }));
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.data.user_id, b.id);
});

T('Aynı token farklı kurulumda: eski satır pasifleşir ve ham token temizlenir (çifte teslim yok)', async () => {
  const u = await register(); const tk = uniq('SAME');
  const a = (await regRaw(u, tokBody({ installation_id: uniq('IN'), token: tk }))).json.data;
  const b = (await regRaw(u, tokBody({ installation_id: uniq('IN'), token: tk }))).json.data;
  assert.notEqual(a.id, b.id);
  const old = await q1('SELECT * FROM push_tokens WHERE id=?', [a.id]);
  assert.equal(Number(old.is_active), 0); assert.equal(old.token, null); assert.equal(old.token_hash, null);
  assert.equal(Number((await q1('SELECT is_active FROM push_tokens WHERE id=?', [b.id])).is_active), 1);
});

T('DELETE token: pasifleşir, kuşak artar, token temizlenir; tekrar DELETE kuşak artırmaz; yeniden kayıt etkinleştirir', async () => {
  const u = await register(); const inst = uniq('IN'); const tk = uniq('TK');
  const a = (await regRaw(u, tokBody({ installation_id: inst, token: tk }))).json.data;
  const d = await api(`/me/push-tokens/${a.id}`, { method: 'DELETE', token: u.token });
  assert.equal(d.status, 200, d.text);
  assert.equal(d.json.data.is_active, false); assert.equal(d.json.data.token_version, a.token_version + 1); assert.ok(d.json.data.revoked_at);
  const row = await q1('SELECT * FROM push_tokens WHERE id=?', [a.id]);
  assert.equal(row.token, null); assert.equal(row.token_hash, null);
  const d2 = await api(`/me/push-tokens/${a.id}`, { method: 'DELETE', token: u.token });
  assert.equal(d2.status, 200); assert.equal(d2.json.data.token_version, d.json.data.token_version);
  const re = await regRaw(u, tokBody({ installation_id: inst, token: tk }));
  assert.equal(re.status, 201); assert.equal(re.json.data.is_active, true); assert.equal(re.json.data.revoked_at, null); assert.ok(re.json.data.token_version > d.json.data.token_version);
});

T('DELETE token yetki/doğrulama: başkasının 403 (etkisiz), yok 404, geçersiz 400, kimliksiz 401', async () => {
  const a = await register(); const b = await register();
  const t = (await regRaw(a, tokBody())).json.data;
  assert.equal((await api(`/me/push-tokens/${t.id}`, { method: 'DELETE', token: b.token })).status, 403);
  assert.equal(Number((await q1('SELECT is_active FROM push_tokens WHERE id=?', [t.id])).is_active), 1);
  assert.equal((await api('/me/push-tokens/99999999', { method: 'DELETE', token: a.token })).status, 404);
  for (const bad of ['abc', '0', '-1']) assert.equal((await api(`/me/push-tokens/${bad}`, { method: 'DELETE', token: a.token })).status, 400, bad);
  assert.equal((await api(`/me/push-tokens/${t.id}`, { method: 'DELETE' })).status, 401);
  assert.equal((await api('/me/push-tokens', { method: 'POST', body: tokBody() })).status, 401);
});

T('Takipçi rolü de token kaydeder ve pasifleştirir', async () => {
  const f = await register({ role: 'follower' });
  const r = await regRaw(f, tokBody());
  assert.equal(r.status, 201, r.text);
  assert.equal((await api(`/me/push-tokens/${r.json.data.id}`, { method: 'DELETE', token: f.token })).status, 200);
});

// ================= Push worker =================
const ownerWithToken = async (token = uniq('TK')) => {
  const u = await ownerWithDevice();
  const t = (await regRaw(u, tokBody({ token }))).json.data;
  const e = await sos(u); const n = (await notesOf(e.id))[0];
  return { u, t, e, n };
};

T('Worker: transport yokken configured=false, hiçbir şey değişmez', async () => {
  const { n } = await ownerWithToken();
  const r = await processQueuedPushNotifications({ transports: new Map(), notificationIds: [String(n.id)] });
  assert.deepEqual(r, { configured: false, sent: 0, failed: 0 });
  const x = await nrow(n.id); assert.equal(x.status, 'queued'); assert.equal(x.attempt_count, 0);
});

T('Worker: başarı -> notifications.sent, sent_at, provider_message_id, delivery sent, token last_used_at; ikinci çalıştırma göndermez', async () => {
  const { u, t, n } = await ownerWithToken('SECRET-TOKEN-VALUE');
  const calls = [];
  const tr = transportOf(async (a) => { calls.push(a); return { ok: true, messageId: 'MSG-1' }; });
  const r = await run([n.id], tr);
  assert.deepEqual(r, { configured: true, sent: 1, failed: 0 });
  const x = await nrow(n.id);
  assert.equal(x.status, 'sent'); assert.equal(x.provider_message_id, 'MSG-1'); assert.ok(x.sent_at); assert.equal(x.attempt_count, 1);
  const d = (await deliveries(n.id))[0]; assert.equal(d.status, 'sent'); assert.equal(d.provider_message_id, 'MSG-1'); assert.ok(d.sent_at);
  assert.ok((await q1('SELECT last_used_at FROM push_tokens WHERE id=?', [t.id])).last_used_at);
  assert.equal(calls[0].token, 'SECRET-TOKEN-VALUE'); assert.equal(calls[0].provider, 'test'); assert.equal(calls[0].platform, 'android');
  assert.match(calls[0].idempotencyKey, /^push-delivery:\d+:v1$/);
  assert.ok(calls[0].signal && typeof calls[0].signal.aborted === 'boolean');
  await run([n.id], tr); assert.equal(calls.length, 1);
  const list = await api('/me/notifications', { token: u.token });
  assert.ok(!list.text.includes('SECRET-TOKEN-VALUE'));
  assert.equal(list.json.data.notifications[0].status, 'sent');
  assert.equal(list.json.data.notifications[0].delivery.sent_count, 1);
  assert.equal(list.json.data.notifications[0].provider_message_id, 'MSG-1');
});

T('Worker: payload ham token içermez; data alanları string; delivery_stage/severity doğru', async () => {
  const { n } = await ownerWithToken('RAWTOK-123');
  const calls = [];
  await run([n.id], transportOf(async (a) => { calls.push(a); return { ok: true, messageId: 'M' }; }));
  const p = calls[0].payload;
  assert.ok(!JSON.stringify(p).includes('RAWTOK-123'));
  assert.ok(Object.values(p.data).every((v) => typeof v === 'string'));
  assert.equal(p.data.delivery_stage, 'emergency'); assert.equal(p.data.severity, 'critical'); assert.equal(p.data.type, 'sos');
  assert.equal(p.title, 'SOS Çağrısı');
});

T('Worker: token yok -> NO_ACTIVE_TOKEN, kuyrukta kalır; sonra token kaydı bekleme süresini sıfırlar ve gönderilir', async () => {
  const u = await ownerWithDevice(); const e = await sos(u); const n = (await notesOf(e.id))[0];
  const calls = []; const tr = transportOf(async (a) => { calls.push(a); return { ok: true, messageId: 'M' }; });
  await run([n.id], tr);
  let x = await nrow(n.id); assert.equal(x.status, 'queued'); assert.equal(x.last_error_code, 'NO_ACTIVE_TOKEN'); assert.ok(x.next_attempt_at);
  await run([n.id], tr); assert.equal(calls.length, 0);
  await regRaw(u, tokBody());
  assert.equal((await nrow(n.id)).next_attempt_at, null);
  await run([n.id], tr); assert.equal(calls.length, 1);
  assert.equal((await nrow(n.id)).status, 'sent');
});

T('Worker: yalnız yapılandırılmış sağlayıcının tokenları; farklı sağlayıcı tokenı -> NO_CONFIGURED_TRANSPORT', async () => {
  const u = await ownerWithDevice(); await regRaw(u, tokBody({ provider: 'apns' }));
  const e = await sos(u); const n = (await notesOf(e.id))[0];
  const calls = [];
  await run([n.id], transportOf(async (a) => { calls.push(a); return { ok: true, messageId: 'M' }; }));
  assert.equal(calls.length, 0);
  assert.equal((await nrow(n.id)).last_error_code, 'NO_CONFIGURED_TRANSPORT');
});

T('Worker: çoklu kurulum — biri başarılı biri geçici hata: kısmi sonuç sayaçları, yeniden denemede tamamlanır', async () => {
  const u = await ownerWithDevice();
  await regRaw(u, tokBody({ token: 'TOK-GOOD' })); await regRaw(u, tokBody({ token: 'TOK-FLAKY', platform: 'ios' }));
  const e = await sos(u); const n = (await notesOf(e.id))[0];
  let flaky = 0;
  const tr = transportOf(async (a) => (a.token === 'TOK-FLAKY' && ++flaky === 1 ? { ok: false, code: 'UNAVAILABLE', retryable: true } : { ok: true, messageId: `M-${a.token}` }));
  const r = await run([n.id], tr);
  assert.equal(r.sent, 1); assert.equal(r.failed, 1);
  const list = (await api('/me/notifications', { token: u.token })).json.data.notifications[0];
  assert.equal(list.delivery.sent_count, 1); assert.equal(list.delivery.pending_count, 1); assert.equal(list.delivery.attempt_count, 2);
  assert.equal(list.status, 'queued');
  await q('UPDATE push_deliveries SET next_attempt_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE notification_id=?', [n.id]);
  await q('UPDATE notifications SET next_attempt_at=NULL WHERE id=?', [n.id]);
  await run([n.id], tr);
  assert.equal((await nrow(n.id)).status, 'sent');
  assert.equal(flaky, 2);
});

T('Worker: pasif token ve başka hesabın tokenı kullanılmaz', async () => {
  const u = await ownerWithDevice(); const o = await register();
  const t = (await regRaw(u, tokBody({ token: 'TOK-DEAD' }))).json.data;
  await api(`/me/push-tokens/${t.id}`, { method: 'DELETE', token: u.token });
  await regRaw(o, tokBody({ token: 'TOK-OTHER' }));
  const e = await sos(u); const n = (await notesOf(e.id))[0];
  const calls = [];
  await run([n.id], transportOf(async (a) => { calls.push(a.token); return { ok: true, messageId: 'M' }; }));
  assert.deepEqual(calls, []);
});

T('Worker: geçici hata -> kuyrukta, backoff, aynı idempotency; beşinci hata sonrası failed ve altıncı deneme yok', async () => {
  const { n } = await ownerWithToken();
  const keys = [];
  const tr = transportOf(async (a) => { keys.push(a.idempotencyKey); return { ok: false, code: 'UNAVAILABLE', retryable: true }; });
  for (let i = 0; i < 7; i++) {
    await run([n.id], tr);
    await q('UPDATE push_deliveries SET next_attempt_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE notification_id=? AND status=\'queued\'', [n.id]);
    await q("UPDATE notifications SET next_attempt_at=NULL WHERE id=? AND status='queued'", [n.id]);
  }
  assert.equal(keys.length, 5);
  assert.equal(new Set(keys).size, 1, 'yeniden denemelerde aynı idempotency anahtarı');
  const x = await nrow(n.id); assert.equal(x.status, 'failed'); assert.equal(x.last_error_code, 'UNAVAILABLE');
  const d = (await deliveries(n.id))[0]; assert.equal(d.attempt_count, 5); assert.equal(d.status, 'failed');
  assert.equal((await attempts(n.id)).length, 5);
});

T('Worker: backoff süresi dolmadan yeniden deneme yok; gelecekte next_attempt_at', async () => {
  const { n } = await ownerWithToken();
  let c = 0; const tr = transportOf(async () => { c++; return { ok: false, code: 'UNAVAILABLE', retryable: true }; });
  await run([n.id], tr); await run([n.id], tr); await run([n.id], tr);
  assert.equal(c, 1);
  const d = (await deliveries(n.id))[0];
  const dt = new Date(d.next_attempt_at).getTime() - Date.now();
  assert.ok(dt > 0 && dt < 60000, `backoff ${dt}`);
});

T('Worker: retryable olmayan hata -> failed, yeniden deneme yok', async () => {
  const { n } = await ownerWithToken();
  let c = 0; const tr = transportOf(async () => { c++; return { ok: false, code: 'INVALID_PAYLOAD' }; });
  const r = await run([n.id], tr);
  assert.equal(r.failed, 1);
  await q('UPDATE notifications SET next_attempt_at=NULL WHERE id=?', [n.id]);
  await run([n.id], tr); assert.equal(c, 1);
  assert.equal((await nrow(n.id)).status, 'failed');
});

T('Worker: invalidToken -> token pasif, ham değer temizlenir; retryable=true olsa da yeniden deneme yok', async () => {
  const { t, n } = await ownerWithToken('TOK-INV');
  let c = 0;
  await run([n.id], transportOf(async () => { c++; return { ok: false, code: 'UNREGISTERED', invalidToken: true, retryable: true }; }));
  const row = await q1('SELECT * FROM push_tokens WHERE id=?', [t.id]);
  assert.equal(Number(row.is_active), 0); assert.equal(row.token, null); assert.ok(row.invalidated_at); assert.equal(row.last_error_code, 'UNREGISTERED');
  assert.equal((await nrow(n.id)).status, 'failed');
  await run([n.id], transportOf(async () => { c++; return { ok: true, messageId: 'M' }; }));
  assert.equal(c, 1);
});

T('Worker: iki tokenlı kullanıcıda biri geçersiz: diğeri gönderilir; bildirim sent', async () => {
  const u = await ownerWithDevice();
  const bad = (await regRaw(u, tokBody({ token: 'TOK-BAD' }))).json.data; const good = (await regRaw(u, tokBody({ token: 'TOK-GOOD' }))).json.data;
  const e = await sos(u); const n = (await notesOf(e.id))[0];
  await run([n.id], transportOf(async (a) => (a.token === 'TOK-BAD' ? { ok: false, code: 'UNREGISTERED', invalidToken: true } : { ok: true, messageId: 'G' })));
  assert.equal(Number((await q1('SELECT is_active FROM push_tokens WHERE id=?', [bad.id])).is_active), 0);
  assert.equal(Number((await q1('SELECT is_active FROM push_tokens WHERE id=?', [good.id])).is_active), 1);
  assert.equal((await nrow(n.id)).status, 'sent');
});

T('Worker: zaman aşımı -> SEND_TIMEOUT, signal abort, belirsiz (unknown) ve otomatik tekrar yok; token yenilemek yasağı kaldırmaz', async () => {
  const { u, n } = await ownerWithToken();
  let c = 0; let sig;
  const hang = transportOf((a) => { c++; sig = a.signal; return new Promise(() => {}); });
  const t0 = Date.now();
  const r = await run([n.id], hang, { timeoutMs: 150 });
  assert.ok(Date.now() - t0 < 3000, 'zaman aşımı hızlı dönmeli');
  assert.equal(r.failed, 1);
  assert.equal(sig.aborted, true, 'signal abort edilmeli');
  const x = await nrow(n.id); assert.equal(x.status, 'failed'); assert.equal(x.last_error_code, 'SEND_TIMEOUT');
  const at = (await attempts(n.id))[0]; assert.equal(at.status, 'unknown'); assert.equal(at.error_code, 'SEND_TIMEOUT');
  const d = (await deliveries(n.id))[0]; assert.equal(d.status, 'failed');
  await q('UPDATE notifications SET next_attempt_at=NULL WHERE id=?', [n.id]);
  await run([n.id], hang, { timeoutMs: 150 }); assert.equal(c, 1);
  // token yenileme (yeni kuşak) yeniden gönderim üretmemeli
  const old = await q1("SELECT installation_id FROM push_tokens WHERE user_id=? AND is_active=1", [u.id]);
  await regRaw(u, tokBody({ installation_id: old.installation_id, token: uniq('REFRESHED') }));
  await run([n.id], hang, { timeoutMs: 150 });
  assert.equal(c, 1, 'zaman aşımı sonrası token yenilemek gönderimi tekrarlamamalı');
  assert.equal((await nrow(n.id)).status, 'failed');
});

T('Worker: timeoutMs < 100 ms 100 ms\'ye yükseltilir; > 15 sn 15 sn ile sınırlanır (hızlı dönüş)', async () => {
  const { n } = await ownerWithToken();
  const t0 = Date.now();
  await run([n.id], transportOf(() => new Promise(() => {})), { timeoutMs: 1 });
  const dt = Date.now() - t0;
  assert.ok(dt >= 90 && dt < 3000, `süre ${dt}`);
});

T('Worker: transport istisna fırlatırsa TRANSPORT_ERROR, belirsiz; yeniden deneme yok; hata metni sızmaz', async () => {
  const { u, n } = await ownerWithToken();
  let c = 0;
  await run([n.id], transportOf(async () => { c++; throw new Error('secret provider detail token=abcdef'); }));
  const x = await nrow(n.id);
  assert.equal(x.status, 'failed'); assert.equal(x.last_error_code, 'TRANSPORT_ERROR');
  assert.equal((await attempts(n.id))[0].status, 'unknown');
  await run([n.id], transportOf(async () => { c++; return { ok: true, messageId: 'M' }; })); assert.equal(c, 1);
  const list = await api('/me/notifications', { token: u.token });
  assert.ok(!list.text.includes('secret provider detail'));
});

const weird = [
  ['ok:true messageId yok', { ok: true }], ['ok:true messageId boş', { ok: true, messageId: '' }], ['ok:true messageId sayı', { ok: true, messageId: 5 }],
  ['ok:true messageId 256 karakter', { ok: true, messageId: 'm'.repeat(256) }], ['ok:true messageId Unicode', { ok: true, messageId: 'mesajş' }], ['ok:true messageId newline', { ok: true, messageId: 'a\nb' }],
  ['ok "true" (string)', { ok: 'true', messageId: 'x' }], ['undefined sonuç', undefined], ['null sonuç', null],
];
for (const [name, res] of weird) {
  T(`Worker: tuhaf sağlayıcı yanıtı güvenli işlenir (başarı sayılmaz): ${name}`, async () => {
    const { n } = await ownerWithToken();
    let c = 0;
    const r = await run([n.id], transportOf(async () => { c++; return res; }));
    assert.equal(r.sent, 0, 'başarı uydurulmamalı');
    const x = await nrow(n.id);
    assert.notEqual(x.status, 'sent');
    assert.equal(x.provider_message_id, null);
    await q('UPDATE notifications SET next_attempt_at=NULL WHERE id=?', [n.id]);
    await q("UPDATE push_deliveries SET next_attempt_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE notification_id=?", [n.id]);
    await run([n.id], transportOf(async () => { c++; return { ok: true, messageId: 'late' }; }));
    assert.equal(c, 1, 'belirsiz sonuçlu gönderim otomatik tekrarlanmamalı');
  });
}
T('Worker: messageId 255 ASCII karakter kabul', async () => {
  const { n } = await ownerWithToken();
  const r = await run([n.id], transportOf(async () => ({ ok: true, messageId: 'm'.repeat(255) })));
  assert.equal(r.sent, 1);
});

T('Worker: hata kodu temizlenir (küçük harf/boşluklu -> PROVIDER_ERROR; geçerli kod korunur); invalidToken+ambiguous token silmez', async () => {
  const a = await ownerWithToken();
  await run([a.n.id], transportOf(async () => ({ ok: false, code: 'bad code with spaces' })));
  assert.equal((await nrow(a.n.id)).last_error_code, 'PROVIDER_ERROR');
  const b = await ownerWithToken();
  await run([b.n.id], transportOf(async () => ({ ok: false, code: 'unregistered-lower' })));
  assert.equal((await nrow(b.n.id)).last_error_code, 'PROVIDER_ERROR');
  const c = await ownerWithToken();
  await run([c.n.id], transportOf(async () => ({ ok: false, code: 'NOT_REGISTERED/404', invalidToken: true, ambiguous: true })));
  assert.equal(Number((await q1('SELECT is_active FROM push_tokens WHERE id=?', [c.t.id])).is_active), 1, 'belirsiz sonuçta token silinmemeli');
  assert.equal((await nrow(c.n.id)).last_error_code, 'NOT_REGISTERED/404');
});

T('Worker: süresi dolmuş bildirim gönderilmez (cancelled NOT_ELIGIBLE)', async () => {
  const { n } = await ownerWithToken();
  await q('UPDATE notifications SET expires_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE id=?', [n.id]);
  let c = 0;
  await run([n.id], transportOf(async () => { c++; return { ok: true, messageId: 'M' }; }));
  assert.equal(c, 0); assert.equal((await nrow(n.id)).status, 'cancelled');
});

T('Worker: olay kapatılmışsa (SQL ile) kuyruktaki bildirim gönderilmez', async () => {
  const { e, n } = await ownerWithToken();
  await q("UPDATE events SET status='resolved', resolved_at=UTC_TIMESTAMP(3) WHERE id=?", [e.id]);
  let c = 0;
  await run([n.id], transportOf(async () => { c++; return { ok: true, messageId: 'M' }; }));
  assert.equal(c, 0); assert.equal((await nrow(n.id)).status, 'cancelled');
});

T('Worker: countdown bildirimi olay escalated olduktan sonra gönderilmez; emergency pending olayda gönderilmez', async () => {
  const u = await ownerWithDevice(); await regRaw(u, tokBody());
  const e = (await phoneEvent(u, u.deviceId)).json.data.event;
  const cd = (await notesOf(e.id))[0];
  await q("UPDATE events SET status='escalated' WHERE id=?", [e.id]);
  let c = 0; const tr = transportOf(async () => { c++; return { ok: true, messageId: 'M' }; });
  await run([cd.id], tr);
  assert.equal(c, 0); assert.equal((await nrow(cd.id)).status, 'cancelled');
});

T('Worker: tercih sonradan kapatılmışsa (SQL ile, iptal yapılmadan) gönderilmez', async () => {
  const { u, n } = await ownerWithToken();
  await q('INSERT INTO notification_preferences (user_id,push_enabled,sos_enabled,fall_enabled,critical_enabled,warning_enabled,sound_enabled,vibration_enabled) VALUES (?,1,0,1,1,0,1,1)', [u.id]);
  let c = 0;
  await run([n.id], transportOf(async () => { c++; return { ok: true, messageId: 'M' }; }));
  assert.equal(c, 0); assert.equal((await nrow(n.id)).status, 'cancelled');
});

T('Worker: alıcı hesabı pasifse gönderilmez; izin iptal edilmiş takipçiye gönderilmez', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId); await regRaw(f, tokBody());
  const e = await sos(u); const nf = (await notesOf(e.id)).find((n) => String(n.recipient_user_id) === f.id);
  await q('UPDATE users SET is_active=FALSE WHERE id=?', [f.id]);
  let c = 0;
  await run([nf.id], transportOf(async () => { c++; return { ok: true, messageId: 'M' }; }));
  assert.equal(c, 0); assert.equal((await nrow(nf.id)).status, 'cancelled');
});

T('Worker: sahip hesabı pasifse takipçiye gönderilmez', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId); await regRaw(f, tokBody());
  const e = await sos(u); const nf = (await notesOf(e.id)).find((n) => String(n.recipient_user_id) === f.id);
  await q('UPDATE users SET is_active=FALSE WHERE id=?', [u.id]);
  let c = 0;
  await run([nf.id], transportOf(async () => { c++; return { ok: true, messageId: 'M' }; }));
  assert.equal(c, 0);
});

T('Worker: profil silindikten sonra takipçiye gönderilmez', async () => {
  const u = await ownerWithDevice(); const f = await addFollower(u, u.profileId); await regRaw(f, tokBody());
  const e = await sos(u); const nf = (await notesOf(e.id)).find((n) => String(n.recipient_user_id) === f.id);
  assert.equal((await api(`/profiles/${u.profileId}`, { method: 'DELETE', token: u.token })).status, 200);
  let c = 0;
  await run([nf.id], transportOf(async () => { c++; return { ok: true, messageId: 'M' }; }));
  assert.equal(c, 0);
  assert.equal((await api('/me/notifications', { token: f.token })).json.data.notifications.length, 0);
});

T('Worker: notificationIds ve limit doğrulaması', async () => {
  const tr = transportOf(async () => ({ ok: true, messageId: 'M' }));
  await assert.rejects(() => processQueuedPushNotifications({ transports: tr, notificationIds: [] }));
  await assert.rejects(() => processQueuedPushNotifications({ transports: tr, notificationIds: ['abc'] }));
  await assert.rejects(() => processQueuedPushNotifications({ transports: tr, notificationIds: ['0'] }));
  await assert.rejects(() => processQueuedPushNotifications({ transports: tr, notificationIds: Array.from({ length: 101 }, (_, i) => String(i + 1)) }));
  await assert.rejects(() => processQueuedPushNotifications({ transports: tr, notificationIds: 'x' }));
});

T('Worker: limit=1 yalnız bir bildirimi işler; limit geçersizse varsayılan', async () => {
  const a = await ownerWithToken(), b = await ownerWithToken(), c = await ownerWithToken();
  const ids = [a.n.id, b.n.id, c.n.id];
  let calls = 0; const tr = transportOf(async () => { calls++; return { ok: true, messageId: 'M' }; });
  const r = await run(ids, tr, { limit: 1 });
  assert.equal(r.sent, 1); assert.equal(calls, 1);
  const r0 = await run(ids, tr, { limit: 0 });
  assert.equal(r0.sent, 1, 'limit 0 en az 1');
  const rn = await run(ids, tr, { limit: 'abc' });
  assert.equal(rn.sent, 1);
});

T('Worker: eşzamanlı iki çalıştırma aynı kurulum için tek gönderim', async () => {
  const { n } = await ownerWithToken();
  let c = 0; const tr = transportOf(async () => { c++; await new Promise((r) => setTimeout(r, 100)); return { ok: true, messageId: 'M' }; });
  await Promise.all([run([n.id], tr), run([n.id], tr), run([n.id], tr)]);
  assert.equal(c, 1);
  assert.equal((await nrow(n.id)).status, 'sent');
});

T('Worker: gönderim sırasında token pasifleştirilirse (ağdan önce) gönderilmez / sonuç tutarlı', async () => {
  const { u, t, n } = await ownerWithToken();
  await api(`/me/push-tokens/${t.id}`, { method: 'DELETE', token: u.token });
  let c = 0;
  await run([n.id], transportOf(async () => { c++; return { ok: true, messageId: 'M' }; }));
  assert.equal(c, 0);
});

T('Worker: gönderim sırasında tercih PUT bekler; iptal yanıtından sonra yeni gönderim başlamaz', async () => {
  const { u, n } = await ownerWithToken();
  const gate = {}; gate.p = new Promise((r) => { gate.go = r; });
  let started = 0;
  const tr = transportOf(async () => { started++; await gate.p; return { ok: true, messageId: 'M' }; });
  const w = run([n.id], tr);
  await new Promise((r) => setTimeout(r, 200));
  const pr = prefs(u, { ...DEFAULTS, push_enabled: false });
  await new Promise((r) => setTimeout(r, 200));
  gate.go(); await w; const pres = await pr;
  assert.equal(pres.status, 200);
  assert.equal(started, 1);
  // PUT sonrası: bildirim ya sent (provider önceden kabul etti) ya cancelled; yeni gönderim olmamalı
  let c = 0;
  await run([n.id], transportOf(async () => { c++; return { ok: true, messageId: 'M2' }; }));
  assert.equal(c, 0);
});

await runSuite('notifications', cases);
