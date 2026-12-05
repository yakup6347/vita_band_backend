// §16.3, §2.4, §3.7: CFG_READY/CFG_OK/CFG_ERR senkronizasyonu.
import { runSuite } from '../harness.mjs';
import { assert, api, register, ownerWithDevice, q, q1, cfg, putProfile, getProfile, syncReq, heartbeat, newProfile, newDevice, pairDevice, addFollower, MAXV } from './helpers.mjs';

const cases = [];
const T = (t, f) => cases.push([t, f]);

const ready = (u, version = 1, deviceId = u.deviceId) => syncReq(u, u.profileId, { device_id: deviceId, config_version: version, status: 'CFG_READY' });
const done = (u, status, sync_id, version = 1, deviceId = u.deviceId) => syncReq(u, u.profileId, { device_id: deviceId, config_version: version, status, sync_id });
const ver = async (u) => (await getProfile(u, u.profileId)).json.data.config_version;
const dev = async (u) => (await api('/me/devices', { token: u.token })).json.data.devices.find((d) => d.id === u.deviceId);
const ok = async (u) => { const r = await ready(u, await ver(u)); assert.equal(r.status, 200, r.text); const v = r.json.data.sync.config_version; const o = await done(u, 'CFG_OK', r.json.data.sync.sync_id, v); assert.equal(o.status, 200, o.text); return o; };

T('READY: 200, 32-hex sync_id, ~5 dk geçerlilik, onaysız, config_up_to_date=false', async () => {
  const u = await ownerWithDevice();
  const r = await ready(u);
  assert.equal(r.status, 200, r.text);
  const s = r.json.data.sync;
  assert.match(s.sync_id, /^[a-f0-9]{32}$/);
  assert.equal(s.status, 'CFG_READY');
  assert.equal(s.confirmed_at, null);
  assert.equal(s.device_id, u.deviceId);
  assert.equal(s.profile_id, u.profileId);
  assert.equal(s.config_version, 1);
  assert.equal(s.activity_id, 0);
  const dt = new Date(s.expires_at).getTime() - Date.now();
  assert.ok(dt > 4.5 * 60000 && dt <= 5 * 60000 + 2000, `expires dt=${dt}`);
  assert.equal(r.json.data.config_up_to_date, false);
  const d = await dev(u);
  assert.equal(d.applied_config_version, null, 'READY uygulanmış sürümü değiştirmez');
  assert.equal(d.active_activity_code, null);
  const g = (await getProfile(u, u.profileId)).json.data;
  assert.equal(g.sync.status, 'CFG_READY');
  assert.equal(g.config_up_to_date, false);
});

T('READY -> OK: config_up_to_date true, cihaz applied_config_version/active_activity_code güncellenir', async () => {
  const u = await ownerWithDevice();
  await putProfile(u, u.profileId, cfg({ activity_id: 2 }));
  const v = await ver(u);
  const r = await ready(u, v);
  const o = await done(u, 'CFG_OK', r.json.data.sync.sync_id, v);
  assert.equal(o.status, 200, o.text);
  assert.equal(o.json.data.sync.status, 'CFG_OK');
  assert.ok(o.json.data.sync.confirmed_at);
  assert.equal(o.json.data.sync.activity_id, 2);
  assert.equal(o.json.data.sync.sync_id, r.json.data.sync.sync_id);
  assert.equal(o.json.data.config_up_to_date, true);
  const d = await dev(u);
  assert.equal(d.applied_config_version, v);
  assert.equal(d.active_activity_code, 'fast_walk');
  assert.equal((await getProfile(u, u.profileId)).json.data.config_up_to_date, true);
});

T('READY -> ERR: başarı değil, applied değişmez, config_up_to_date=false', async () => {
  const u = await ownerWithDevice();
  const r = await ready(u);
  const e = await done(u, 'CFG_ERR', r.json.data.sync.sync_id);
  assert.equal(e.status, 200, e.text);
  assert.equal(e.json.data.sync.status, 'CFG_ERR');
  assert.equal(e.json.data.sync.confirmed_at, null);
  assert.equal(e.json.data.config_up_to_date, false);
  assert.equal((await dev(u)).applied_config_version, null);
});

T('Tamamlanmış sonuç değiştirilemez: ERR->OK 409, OK->ERR 409; aynı sonuç idempotent', async () => {
  const u = await ownerWithDevice();
  let r = await ready(u);
  let sid = r.json.data.sync.sync_id;
  assert.equal((await done(u, 'CFG_ERR', sid)).status, 200);
  assert.equal((await done(u, 'CFG_ERR', sid)).status, 200, 'ERR tekrarı idempotent');
  assert.equal((await done(u, 'CFG_OK', sid)).status, 409, 'ERR -> OK 409');
  r = await ready(u); sid = r.json.data.sync.sync_id;
  const o1 = await done(u, 'CFG_OK', sid);
  const o2 = await done(u, 'CFG_OK', sid);
  assert.equal(o2.status, 200, o2.text);
  assert.equal(o2.json.data.sync.confirmed_at, o1.json.data.sync.confirmed_at, 'OK tekrarı confirmed_at değiştirmez');
  assert.equal(o2.json.data.config_up_to_date, true);
  assert.equal((await done(u, 'CFG_ERR', sid)).status, 409, 'OK -> ERR 409');
  assert.equal((await getProfile(u, u.profileId)).json.data.config_up_to_date, true, 'reddedilen ERR onayı bozmaz');
});

T('Yeni READY eskisini geçersiz kılar; eski sync_id OK 409, yeni OK 200', async () => {
  const u = await ownerWithDevice();
  const a = (await ready(u)).json.data.sync.sync_id;
  const b = (await ready(u)).json.data.sync.sync_id;
  assert.notEqual(a, b);
  assert.equal((await done(u, 'CFG_OK', a)).status, 409);
  assert.equal((await done(u, 'CFG_ERR', a)).status, 409);
  assert.equal((await done(u, 'CFG_OK', b)).status, 200);
  assert.equal((await q('SELECT * FROM device_config_sync WHERE device_id=?', [u.deviceId])).length, 1, 'cihaz başına tek kayıt');
});

T('OK sonrası yeni READY: onay geçersizleşir (config_up_to_date false) ve eski token OK tekrarı 409', async () => {
  const u = await ownerWithDevice();
  const o = await ok(u);
  const old = o.json.data.sync.sync_id;
  const r = await ready(u);
  assert.equal(r.status, 200);
  assert.equal(r.json.data.config_up_to_date, false, 'yeni READY başarı değildir');
  assert.equal((await getProfile(u, u.profileId)).json.data.config_up_to_date, false);
  assert.equal((await done(u, 'CFG_OK', old)).status, 409);
});

T('Süre dolumu: süresi geçmiş READY için OK/ERR 409; yeni READY çalışır', async () => {
  const u = await ownerWithDevice();
  const r = await ready(u);
  const sid = r.json.data.sync.sync_id;
  await q('UPDATE device_config_sync SET expires_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE device_id=?', [u.deviceId]);
  assert.equal((await done(u, 'CFG_OK', sid)).status, 409);
  assert.equal((await done(u, 'CFG_ERR', sid)).status, 409);
  assert.equal((await dev(u)).applied_config_version, null);
  const r2 = await ready(u);
  assert.equal(r2.status, 200);
  assert.equal((await done(u, 'CFG_OK', r2.json.data.sync.sync_id)).status, 200);
});

T('Süre sınırı: bitişten 1 sn önce OK kabul', async () => {
  const u = await ownerWithDevice();
  const sid = (await ready(u)).json.data.sync.sync_id;
  await q('UPDATE device_config_sync SET expires_at=UTC_TIMESTAMP(3)+INTERVAL 2 SECOND WHERE device_id=?', [u.deviceId]);
  assert.equal((await done(u, 'CFG_OK', sid)).status, 200);
});

T('Onaylı sonuç süre dolsa da idempotent okunur (OK tekrarı 200)', async () => {
  const u = await ownerWithDevice();
  const sid = (await ok(u)).json.data.sync.sync_id;
  await q('UPDATE device_config_sync SET expires_at=UTC_TIMESTAMP(3)-INTERVAL 1 HOUR WHERE device_id=?', [u.deviceId]);
  const r = await done(u, 'CFG_OK', sid);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.config_up_to_date, true, 'onay kalıcıdır; süre yalnız bekleyen READY için');
});

T('Yanlış / bilinmeyen sync_id 409; READY yokken OK 409', async () => {
  const u = await ownerWithDevice();
  assert.equal((await done(u, 'CFG_OK', 'a'.repeat(32))).status, 409, 'kayıt yok');
  await ready(u);
  assert.equal((await done(u, 'CFG_OK', 'b'.repeat(32))).status, 409, 'yanlış token');
});

T('Başka cihazın sync_id değeri bu cihaz için kullanılamaz', async () => {
  const a = await ownerWithDevice();
  const b = await ownerWithDevice();
  const sa = (await ready(a)).json.data.sync.sync_id;
  await ready(b);
  assert.equal((await done(b, 'CFG_OK', sa)).status, 409);
});

const bad422 = [
  ['status geçersiz', { status: 'OK' }],
  ['status küçük harf', { status: 'cfg_ok', sync_id: 'a'.repeat(32) }],
  ['status eksik', { status: undefined }],
  ['READY ile sync_id gönderilmiş', { status: 'CFG_READY', sync_id: 'a'.repeat(32) }],
  ['READY ile sync_id null', { status: 'CFG_READY', sync_id: null }],
  ['OK sync_id eksik', { status: 'CFG_OK' }],
  ['OK sync_id kısa', { status: 'CFG_OK', sync_id: 'abc' }],
  ['OK sync_id büyük harf', { status: 'CFG_OK', sync_id: 'A'.repeat(32) }],
  ['OK sync_id 33 hane', { status: 'CFG_OK', sync_id: 'a'.repeat(33) }],
  ['OK sync_id sayı', { status: 'CFG_OK', sync_id: 12345678901234567890123456789012 }],
  ['ERR sync_id eksik', { status: 'CFG_ERR' }],
  ['config_version 0', { config_version: 0 }],
  ['config_version negatif', { config_version: -1 }],
  ['config_version 1.5', { config_version: 1.5 }],
  ['config_version string', { config_version: '1' }],
  ['config_version 4294967296', { config_version: MAXV + 1 }],
  ['config_version eksik', { config_version: undefined }],
  ['device_id eksik', { device_id: undefined }],
  ['device_id "abc"', { device_id: 'abc' }],
  ['device_id "0"', { device_id: '0' }],
  ['device_id "-1"', { device_id: '-1' }],
];
for (const [name, ov] of bad422) {
  T(`Sync doğrulama 422: ${name}`, async () => {
    const u = await ownerWithDevice();
    const body = { device_id: u.deviceId, config_version: 1, status: 'CFG_READY', ...ov };
    for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
    const r = await syncReq(u, u.profileId, body);
    assert.equal(r.status, 422, r.text);
  });
}

T('Sync: boş gövde 422', async () => {
  const u = await ownerWithDevice();
  assert.equal((await syncReq(u, u.profileId, {})).status, 422);
});

T('Sync: profil güncel sürümü değilse (stale / ileri) 409', async () => {
  const u = await ownerWithDevice();
  assert.equal((await ready(u, 2)).status, 409, 'henüz olmayan sürüm');
  await putProfile(u, u.profileId, cfg());
  assert.equal((await ready(u, 1)).status, 409, 'eski sürüm');
  assert.equal((await ready(u, 2)).status, 200);
});

T('Eşik PUT eski sync kaydını siler: sync null, OK ile eski sync_id 409', async () => {
  const u = await ownerWithDevice();
  const sid = (await ready(u)).json.data.sync.sync_id;
  const p = await putProfile(u, u.profileId, cfg({ hr_warning_high_bpm: 105 }));
  assert.equal(p.status, 200);
  assert.equal(p.json.data.sync, null);
  assert.equal((await q('SELECT * FROM device_config_sync WHERE profile_id=?', [u.profileId])).length, 0);
  assert.equal((await done(u, 'CFG_OK', sid, 1)).status, 409);
  assert.equal((await done(u, 'CFG_OK', sid, 2)).status, 409);
  assert.equal((await getProfile(u, u.profileId)).json.data.sync, null);
});

T('Onaydan sonra eşik PUT: config_up_to_date false; yeni READY/OK ile tekrar true', async () => {
  const u = await ownerWithDevice();
  await ok(u);
  assert.equal((await getProfile(u, u.profileId)).json.data.config_up_to_date, true);
  const p = await putProfile(u, u.profileId, cfg({ hr_warning_high_bpm: 106 }));
  assert.equal(p.json.data.config_up_to_date, false);
  assert.equal((await getProfile(u, u.profileId)).json.data.config_up_to_date, false);
  await ok(u);
  assert.equal((await getProfile(u, u.profileId)).json.data.config_up_to_date, true);
});

T('Legacy düşme/eşik PUT da sync kaydını geçersiz kılar', async () => {
  const u = await ownerWithDevice();
  await ok(u);
  const r = await api('/me/fall-thresholds/rest', { method: 'PUT', token: u.token, body: { freefall_threshold_mps2: 3, impact_threshold_mps2: 19, still_std_threshold_mps2: 1.4, still_duration_ms: 1000 } });
  assert.equal(r.status, 200);
  const g = (await getProfile(u, u.profileId)).json.data;
  assert.equal(g.sync, null);
  assert.equal(g.config_up_to_date, false);
  await ok(u);
  const { fall_thresholds, activity_id, ...phys } = cfg({ hr_warning_high_bpm: 107 });
  assert.equal((await api('/me/thresholds', { method: 'PUT', token: u.token, body: phys })).status, 200);
  assert.equal((await getProfile(u, u.profileId)).json.data.config_up_to_date, false);
});

T('Aktivite değişimi (PUT activity_id): önceki onay geçersiz; yeni OK active_activity_code günceller', async () => {
  const u = await ownerWithDevice();
  await ok(u);
  assert.equal((await dev(u)).active_activity_code, 'rest');
  await putProfile(u, u.profileId, cfg({ activity_id: 4 }));
  assert.equal((await getProfile(u, u.profileId)).json.data.config_up_to_date, false);
  await ok(u);
  assert.equal((await dev(u)).active_activity_code, 'carry_swing');
  assert.equal((await getProfile(u, u.profileId)).json.data.config_up_to_date, true);
});

T('Heartbeat applied_config_version beyanı onay üretmez (sync yokken ve READY varken)', async () => {
  const u = await ownerWithDevice();
  const h = await heartbeat(u, u.deviceId, { applied_config_version: 1, active_activity_code: 'rest' });
  assert.equal(h.status, 200, h.text);
  assert.equal(h.json.data.config_up_to_date, false);
  assert.equal((await getProfile(u, u.profileId)).json.data.config_up_to_date, false);
  await ready(u);
  const h2 = await heartbeat(u, u.deviceId, { applied_config_version: 1, active_activity_code: 'rest' });
  assert.equal(h2.json.data.config_up_to_date, false);
  const g = (await getProfile(u, u.profileId)).json.data;
  assert.equal(g.config_up_to_date, false);
  assert.equal(g.sync.status, 'CFG_READY', 'heartbeat READY kaydını OK yapmaz');
});

T('Heartbeat: ERR sonrası beyan onay üretmez', async () => {
  const u = await ownerWithDevice();
  const sid = (await ready(u)).json.data.sync.sync_id;
  await done(u, 'CFG_ERR', sid);
  const h = await heartbeat(u, u.deviceId, { applied_config_version: 1, active_activity_code: 'rest' });
  assert.equal(h.json.data.config_up_to_date, false);
});

T('Heartbeat: onay sonrası alan göndermeyen heartbeat onayı korur; aynı aktivite beyanı korur', async () => {
  const u = await ownerWithDevice();
  await ok(u);
  const h = await heartbeat(u, u.deviceId, { firmware_version: '1.0.1' });
  assert.equal(h.status, 200, h.text);
  assert.equal(h.json.data.config_up_to_date, true, 'gönderilmeyen alan değişiklik değildir');
  const h2 = await heartbeat(u, u.deviceId, { active_activity_code: 'rest' });
  assert.equal(h2.json.data.config_up_to_date, true);
  const h3 = await heartbeat(u, u.deviceId, { applied_config_version: 1 });
  assert.equal(h3.json.data.config_up_to_date, true);
  assert.equal((await getProfile(u, u.profileId)).json.data.config_up_to_date, true);
});

T('Heartbeat: onaydan sonra farklı aktivite bildirimi onayı siler; eski aktiviteye dönüş diriltmez', async () => {
  const u = await ownerWithDevice();
  await ok(u);
  const h = await heartbeat(u, u.deviceId, { active_activity_code: 'stairs' });
  assert.equal(h.json.data.config_up_to_date, false);
  assert.equal((await getProfile(u, u.profileId)).json.data.sync, null, 'eski onay silinir');
  const back = await heartbeat(u, u.deviceId, { active_activity_code: 'rest' });
  assert.equal(back.json.data.config_up_to_date, false, 'eski aktiviteye dönüş başarı üretmez');
  assert.equal((await getProfile(u, u.profileId)).json.data.config_up_to_date, false);
  await ok(u);
  assert.equal((await getProfile(u, u.profileId)).json.data.config_up_to_date, true);
});

T('Heartbeat: active_activity_code null onayı siler', async () => {
  const u = await ownerWithDevice();
  await ok(u);
  const h = await heartbeat(u, u.deviceId, { active_activity_code: null });
  assert.equal(h.json.data.config_up_to_date, false);
  assert.equal((await getProfile(u, u.profileId)).json.data.config_up_to_date, false);
  assert.equal((await heartbeat(u, u.deviceId, { active_activity_code: 'rest' })).json.data.config_up_to_date, false);
});

T('Heartbeat: applied_config_version null veya farklı sayı onaylı sürümü değiştirmez/silmez', async () => {
  const u = await ownerWithDevice();
  await ok(u);
  const h = await heartbeat(u, u.deviceId, { applied_config_version: null });
  assert.equal(h.status, 200, h.text);
  const d = await dev(u);
  assert.equal(d.applied_config_version, 1, 'beyan onaylı sürümü değiştirmez');
  assert.equal((await heartbeat(u, u.deviceId, { applied_config_version: 77 })).status, 200);
  assert.equal((await dev(u)).applied_config_version, 1);
  assert.equal((await getProfile(u, u.profileId)).json.data.config_up_to_date, true);
});

T('Heartbeat doğrulama: applied_config_version 0 / 4294967296 / 1.5 / string 422; geçersiz aktivite 422', async () => {
  const u = await ownerWithDevice();
  for (const v of [0, MAXV + 1, 1.5, '1', -1]) {
    assert.equal((await heartbeat(u, u.deviceId, { applied_config_version: v })).status, 422, String(v));
  }
  assert.equal((await heartbeat(u, u.deviceId, { active_activity_code: 'flying' })).status, 422);
  assert.equal((await heartbeat(u, u.deviceId, { applied_config_version: MAXV })).status, 200);
});

T('Ayırma: sync silinir, applied sürüm/aktivite temizlenir, eski sync_id OK 409', async () => {
  const u = await ownerWithDevice();
  const sid = (await ok(u)).json.data.sync.sync_id;
  assert.equal((await dev(u)).applied_config_version, 1);
  const un = await api(`/profiles/${u.profileId}/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  assert.equal(un.status, 200, un.text);
  assert.equal((await q('SELECT * FROM device_config_sync WHERE device_id=?', [u.deviceId])).length, 0);
  const d = await dev(u);
  assert.equal(d.applied_config_version, null, 'ayırma uygulanmış sürümü temizler');
  assert.equal(d.active_activity_code, null);
  assert.equal((await done(u, 'CFG_OK', sid)).status, 409, 'cihaz atanmamış');
  assert.equal((await ready(u)).status, 409, 'atanmamış cihaz READY 409');
});

T('Ayırıp aynı profile geri atama eski token\'ı diriltmez; onay yok', async () => {
  const u = await ownerWithDevice();
  const sid = (await ok(u)).json.data.sync.sync_id;
  await api(`/profiles/${u.profileId}/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  const re = await pairDevice(u, u.profileId, u.deviceId);
  assert.equal(re.status, 201, re.text);
  assert.equal((await done(u, 'CFG_OK', sid)).status, 409);
  const g = (await getProfile(u, u.profileId)).json.data;
  assert.equal(g.config_up_to_date, false);
  assert.equal(g.sync, null);
  assert.equal((await dev(u)).applied_config_version, null);
  // heartbeat ile eski beyan da onay vermez
  assert.equal((await heartbeat(u, u.deviceId, { applied_config_version: 1, active_activity_code: 'rest' })).json.data.config_up_to_date, false);
});

T('Ayırma sonrası READY (bekleyen) eski token diriltilemez', async () => {
  const u = await ownerWithDevice();
  const sid = (await ready(u)).json.data.sync.sync_id;
  await api(`/profiles/${u.profileId}/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  await pairDevice(u, u.profileId, u.deviceId);
  assert.equal((await done(u, 'CFG_OK', sid)).status, 409);
});

T('Taşıma (transfer move): eski profilde sync silinir, applied temizlenir; eski profil onayı yok', async () => {
  const u = await ownerWithDevice();
  const p2 = await newProfile(u, 'Hedef');
  const sid = (await ok(u)).json.data.sync.sync_id;
  const mv = await api(`/devices/${u.deviceId}/transfer`, { method: 'PUT', token: u.token, body: { action: 'move', target_profile_id: p2 } });
  assert.equal(mv.status, 200, mv.text);
  assert.equal((await q('SELECT * FROM device_config_sync WHERE profile_id=?', [u.profileId])).length, 0);
  assert.equal((await dev(u)).applied_config_version, null);
  assert.equal((await done(u, 'CFG_OK', sid)).status, 409, 'eski profil: cihaz atanmış değil');
  const g1 = (await getProfile(u, u.profileId)).json.data;
  assert.equal(g1.config_up_to_date, false);
  // yeni profilde: sürüm 1 (varsayılan), eski onay geçmez
  const g2 = (await getProfile(u, p2)).json.data;
  assert.equal(g2.config_up_to_date, false);
  assert.equal(g2.sync, null);
  const r = await syncReq(u, p2, { device_id: u.deviceId, config_version: g2.config_version, status: 'CFG_READY' });
  assert.equal(r.status, 200, r.text);
  const o = await syncReq(u, p2, { device_id: u.deviceId, config_version: g2.config_version, status: 'CFG_OK', sync_id: r.json.data.sync.sync_id });
  assert.equal(o.json.data.config_up_to_date, true);
  // eski sync_id yeni profilde de geçmez
  assert.equal((await syncReq(u, p2, { device_id: u.deviceId, config_version: g2.config_version, status: 'CFG_OK', sync_id: sid })).status, 409);
});

T('Sync başka profile atanmış cihaz için 409; atanmamış cihaz 409; başkasının cihazı 404; pasif cihaz 404', async () => {
  const u = await ownerWithDevice();
  const p2 = await newProfile(u, 'İkinci');
  // u.deviceId, profil u.profileId'ye bağlı. p2 üzerinden sync -> cihaz bu profile atanmamış
  const g2 = (await getProfile(u, p2)).json.data;
  assert.equal((await syncReq(u, p2, { device_id: u.deviceId, config_version: g2.config_version, status: 'CFG_READY' })).status, 409);
  const free = await newDevice(u);
  assert.equal((await syncReq(u, p2, { device_id: free, config_version: g2.config_version, status: 'CFG_READY' })).status, 409, 'atanmamış cihaz');
  const other = await ownerWithDevice();
  assert.equal((await syncReq(u, u.profileId, { device_id: other.deviceId, config_version: 1, status: 'CFG_READY' })).status, 404, 'başkasının cihazı');
  assert.equal((await syncReq(u, u.profileId, { device_id: '99999999', config_version: 1, status: 'CFG_READY' })).status, 404, 'olmayan cihaz');
  // pasifleştirme
  const dd = await api(`/me/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  assert.equal(dd.status, 200, dd.text);
  assert.equal((await ready(u)).status, 404);
});

T('Cihaz pasifleştirme eski sync kaydını geçersiz kılar', async () => {
  const u = await ownerWithDevice();
  const sid = (await ok(u)).json.data.sync.sync_id;
  await api(`/me/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  assert.equal((await done(u, 'CFG_OK', sid)).status, 404);
  const g = (await getProfile(u, u.profileId)).json.data;
  assert.equal(g.config_up_to_date, false, 'profilin aktif cihazı yok');
});

T('Yetki: takipçi sync 403; başka sahip 404; kimliksiz 401; silinmiş profil 404', async () => {
  const u = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  const body = { device_id: u.deviceId, config_version: 1, status: 'CFG_READY' };
  assert.equal((await syncReq(f, u.profileId, body)).status, 403);
  const o = await ownerWithDevice();
  assert.equal((await syncReq(o, u.profileId, body)).status, 404);
  assert.equal((await api(`/profiles/${u.profileId}/thresholds/sync`, { method: 'POST', body })).status, 401);
  const p = await newProfile(u, 'Sil');
  const d = await newDevice(u);
  await pairDevice(u, p, d);
  await api(`/profiles/${p}`, { method: 'DELETE', token: u.token });
  assert.equal((await syncReq(u, p, { device_id: d, config_version: 1, status: 'CFG_READY' })).status, 404);
});

T('Profil silme eski sync\'i geçersiz kılar (kayıt kalmaz ya da okunamaz)', async () => {
  const u = await ownerWithDevice();
  await ok(u);
  const del = await api(`/profiles/${u.profileId}`, { method: 'DELETE', token: u.token });
  assert.equal(del.status, 200, del.text);
  assert.equal((await getProfile(u, u.profileId)).status, 404);
  const rows = await q('SELECT * FROM device_config_sync WHERE device_id=?', [u.deviceId]);
  assert.equal(rows.length, 0, 'silinen profile ait sync kaydı bırakılmamalı');
  assert.equal((await dev(u)).applied_config_version, null, 'ayrılan cihazın uygulanmış sürümü temizlenmeli');
});

T('READY eksik/aralık dışı profil eşiğinde 409 (kayıt oluşmaz)', async () => {
  const u = await ownerWithDevice();
  await q('UPDATE profile_thresholds SET is_enabled=0, hr_warning_low_bpm=NULL WHERE profile_id=?', [u.profileId]);
  assert.equal((await ready(u)).status, 409);
  assert.equal((await q('SELECT * FROM device_config_sync WHERE profile_id=?', [u.profileId])).length, 0);
  await q('UPDATE profile_thresholds SET hr_warning_low_bpm=60, hr_warning_high_bpm=200, hr_critical_high_bpm=210 WHERE profile_id=?', [u.profileId]);
  assert.equal((await ready(u)).status, 409, 'firmware aralığı dışında READY üretilmemeli');
});

T('Sync sürümü üst sınırda: config_version=4294967295 ile READY/OK çalışır', async () => {
  const u = await ownerWithDevice();
  await q('UPDATE profile_thresholds SET config_version=? WHERE profile_id=?', [MAXV, u.profileId]);
  const r = await ready(u, MAXV);
  assert.equal(r.status, 200, r.text);
  const o = await done(u, 'CFG_OK', r.json.data.sync.sync_id, MAXV);
  assert.equal(o.status, 200, o.text);
  assert.equal(o.json.data.sync.config_version, MAXV);
  assert.equal((await dev(u)).applied_config_version, MAXV);
});

T('Eşzamanlı iki READY: tek kayıt, yalnız son üretilen token geçerli', async () => {
  const u = await ownerWithDevice();
  const [a, b] = await Promise.all([ready(u), ready(u)]);
  assert.equal(a.status, 200, a.text);
  assert.equal(b.status, 200, b.text);
  const rows = await q('SELECT sync_id FROM device_config_sync WHERE device_id=?', [u.deviceId]);
  assert.equal(rows.length, 1);
  const results = await Promise.all([a, b].map((x) => done(u, 'CFG_OK', x.json.data.sync.sync_id)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
});

T('Eşzamanlı iki OK (aynı token): ikisi de 200 (idempotent)', async () => {
  const u = await ownerWithDevice();
  const sid = (await ready(u)).json.data.sync.sync_id;
  const rs = await Promise.all([done(u, 'CFG_OK', sid), done(u, 'CFG_OK', sid)]);
  assert.deepEqual(rs.map((r) => r.status), [200, 200]);
});

T('Eşzamanlı eşik PUT + OK: ya sürüm 409 ya OK sonrası PUT onayı siler; kalıcı yanlış onay yok', async () => {
  const u = await ownerWithDevice();
  for (let i = 0; i < 5; i++) {
    const v = await ver(u);
    const sid = (await ready(u, v)).json.data.sync.sync_id;
    const [p, o] = await Promise.all([putProfile(u, u.profileId, cfg({ hr_warning_high_bpm: 100 + i + 1 })), done(u, 'CFG_OK', sid, v)]);
    assert.equal(p.status, 200, p.text);
    assert.ok([200, 409].includes(o.status), String(o.status));
    const g = (await getProfile(u, u.profileId)).json.data;
    assert.equal(g.config_up_to_date, false, `tur ${i}: PUT sonrası onay geçerli kalmamalı`);
  }
});

T('GET profil thresholds: sync alan şekli ve zaman damgaları ISO', async () => {
  const u = await ownerWithDevice();
  await ok(u);
  const s = (await getProfile(u, u.profileId)).json.data.sync;
  assert.deepEqual(Object.keys(s).sort(), ['activity_id', 'config_version', 'confirmed_at', 'device_id', 'expires_at', 'profile_id', 'status', 'sync_id', 'updated_at']);
  for (const k of ['expires_at', 'confirmed_at', 'updated_at']) assert.match(s[k], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
});

T('Takipçi GET: sync ve config_up_to_date görülür ama sync_id sızıntısı sözleşmedeki alanlarla sınırlı', async () => {
  const u = await ownerWithDevice();
  await ready(u);
  const f = await addFollower(u, u.profileId);
  const g = (await getProfile(f, u.profileId)).json.data;
  assert.ok(g.sync);
  // Sözleşme sync_id'yi yanıtta tanımlar; takipçinin sync_id ile OK/ERR yazma yetkisi yoktur
  const r = await syncReq(f, u.profileId, { device_id: u.deviceId, config_version: 1, status: 'CFG_OK', sync_id: g.sync.sync_id });
  assert.equal(r.status, 403);
});

await runSuite('sync', cases);
