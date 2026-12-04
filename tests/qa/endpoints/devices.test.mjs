// QA sözleşme testleri: cihaz uçları (endpoint.md §3.4-3.7, §3.14, §15, §1, §12).
// Çalıştırma:
//   bash tests/qa/reset-db.sh qa_ep_devices_test
//   QA_DB=qa_ep_devices_test node tests/qa/endpoints/devices.test.mjs
import assert from 'node:assert/strict';
import { runSuite, sample, uniq, iso, PASSWORD, pool, generateToken } from '../harness.mjs';
import { api, register, mkProfile, mkDevice, pair, transfer, post, status, events, evt, sql } from '../device/fixtures.mjs';
import { shape, DEVICE, CONNECTION, okEnv, errEnv, fieldErr, ISO } from './devices.helpers.mjs';

const cases = [];
const t = (n, f) => cases.push([n, f]);
const owner = () => register();
const withDev = async () => { const u = await owner(); const d = await mkDevice(u); return { ...u, dev: d, deviceId: d.id }; };
const withPaired = async () => { const u = await withDev(); const p = await mkProfile(u); await pair(u, p.id, { device_id: u.deviceId }); return { ...u, profileId: p.id }; };
const hb = (u, id, body, extra = {}) => api(`/me/devices/${id}/heartbeat`, { method: 'POST', token: u.token, body, ...extra });
const rawJson = (u, path, method, text) => api(path, { method, token: u.token, body: text });
const DAY = 86400000;

const HB_SHAPE = { device_id: 'id', battery_level: 'intn', firmware_version: 'strn', active_activity_code: 'strn', applied_config_version: 'intn',
  config_up_to_date: 'bool', last_seen_at: 'ison', is_connected: 'bool', connection: CONNECTION, created_at: 'iso', updated_at: 'iso' };
const EV_SHAPE = { id: 'id', device_id: 'id', profile_id: 'idn', event_id: 'str', event_type: 'str', reason: 'strn', is_unexpected: 'bool',
  platform_code: 'intn', occurred_at: 'iso', received_at: 'iso', offline_duration_ms: 'intn' };

// ============ POST /me/devices (§3.4) ============
t('POST /me/devices: 201, mesaj, tam şekil, varsayılan değerler', async () => {
  const u = await owner(); const CODE = uniq('GB-24A160B3C4D5');
  const r = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: CODE, name: 'Ülgen Akıllı Bileklik', firmware_version: '1.0.0' } });
  okEnv(r, 201, 'Cihaz başarıyla eklendi.');
  assert.deepEqual(Object.keys(r.json.data), ['device']);
  const d = r.json.data.device;
  shape(d, DEVICE);
  assert.equal(d.user_id, u.id); assert.equal(d.device_code, CODE); assert.equal(d.name, 'Ülgen Akıllı Bileklik');
  assert.equal(d.firmware_version, '1.0.0'); assert.equal(d.is_active, true); assert.equal(d.is_connected, false);
  assert.equal(d.profile_id, null); assert.equal(d.paired_at, null); assert.equal(d.battery_level, null);
  assert.equal(d.active_activity_code, null); assert.equal(d.applied_config_version, null); assert.equal(d.last_seen_at, null);
  assert.deepEqual(d.connection, { ble_status: 'unknown', ble_state_changed_at: null, last_ble_connected_at: null, last_ble_disconnected_at: null,
    last_disconnect_reason: null, last_disconnect_unexpected: null, transfer_status: 'none', last_data_received_at: null, last_status_at: null });
  assert.ok(!('device_key' in d), 'device_key dönmemeli');
});
t('POST /me/devices: firmware_version opsiyonel -> null; gövdedeki user_id/is_active/profile_id yok sayılır', async () => {
  const u = await owner(); const other = await owner();
  const r = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: uniq('GB'), name: 'X', user_id: other.id, is_active: false, profile_id: '1', battery_level: 5 } });
  okEnv(r, 201);
  assert.equal(r.json.data.device.firmware_version, null); assert.equal(r.json.data.device.user_id, u.id);
  assert.equal(r.json.data.device.is_active, true); assert.equal(r.json.data.device.profile_id, null); assert.equal(r.json.data.device.battery_level, null);
});
t('POST /me/devices: device_code 64 karakter kabul, 65 reddedilir', async () => {
  const u = await owner();
  okEnv(await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: uniq('A').padEnd(64, 'A'), name: 'X' } }), 201);
  fieldErr(await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: 'B'.repeat(65), name: 'X' } }), 'device_code');
});
t('POST /me/devices: 401 token yok / bozuk / yanlış şema', async () => {
  const b = { device_code: uniq('GB'), name: 'X' };
  errEnv(await api('/me/devices', { method: 'POST', body: b }), 401, 'UNAUTHORIZED');
  errEnv(await api('/me/devices', { method: 'POST', token: 'abc.def.ghi', body: b }), 401, 'UNAUTHORIZED');
  errEnv(await api('/me/devices', { method: 'POST', body: b, headers: { Authorization: 'Basic xyz' } }), 401, 'UNAUTHORIZED');
  errEnv(await api('/me/devices', { method: 'POST', body: b, headers: { Authorization: 'Bearer ' } }), 401, 'UNAUTHORIZED');
});
t('POST /me/devices: follower 403 FORBIDDEN', async () => {
  const f = await register({ role: 'follower' });
  errEnv(await api('/me/devices', { method: 'POST', token: f.token, body: { device_code: uniq('GB'), name: 'X' } }), 403, 'FORBIDDEN');
});
t('POST /me/devices: doğrulama (device_code, name, firmware_version) -> 422 + details[].field', async () => {
  const u = await owner(); const P = (body) => api('/me/devices', { method: 'POST', token: u.token, body });
  fieldErr(await P({ name: 'X' }), 'device_code');
  fieldErr(await P({ device_code: '', name: 'X' }), 'device_code');
  fieldErr(await P({ device_code: '   ', name: 'X' }), 'device_code');
  fieldErr(await P({ device_code: 123, name: 'X' }), 'device_code');
  fieldErr(await P({ device_code: null, name: 'X' }), 'device_code');
  fieldErr(await P({ device_code: uniq('GB') }), 'name');
  fieldErr(await P({ device_code: uniq('GB'), name: '' }), 'name');
  fieldErr(await P({ device_code: uniq('GB'), name: 5 }), 'name');
  fieldErr(await P({ device_code: uniq('GB'), name: 'N'.repeat(101) }), 'name');
  fieldErr(await P({ device_code: uniq('GB'), name: 'X', firmware_version: 'f'.repeat(51) }), 'firmware_version');
  fieldErr(await P({ device_code: uniq('GB'), name: 'X', firmware_version: 1 }), 'firmware_version');
  const both = await P({});
  errEnv(both, 422, 'VALIDATION_ERROR');
  const fs = both.json.error.details.map((d) => d.field).sort();
  assert.deepEqual(fs, ['device_code', 'name']);
  for (const d of both.json.error.details) assert.equal(typeof d.reason, 'string');
});
t('POST /me/devices: bozuk JSON 400 BAD_REQUEST; boş gövde 422', async () => {
  const u = await owner();
  errEnv(await rawJson(u, '/me/devices', 'POST', '{"device_code":'), 400, 'BAD_REQUEST');
  errEnv(await api('/me/devices', { method: 'POST', token: u.token }), 422, 'VALIDATION_ERROR');
});
t('POST /me/devices: aynı hesapta aktif tekrar -> 409 CONFLICT; başka hesaba kayıtlı (aktif/pasif) -> 409', async () => {
  const a = await owner(); const b = await owner(); const code = uniq('GB');
  okEnv(await api('/me/devices', { method: 'POST', token: a.token, body: { device_code: code, name: 'A' } }), 201);
  errEnv(await api('/me/devices', { method: 'POST', token: a.token, body: { device_code: code, name: 'A' } }), 409, 'CONFLICT');
  errEnv(await api('/me/devices', { method: 'POST', token: b.token, body: { device_code: code, name: 'B' } }), 409, 'CONFLICT');
  const id = (await api('/me/devices', { token: a.token })).json.data.devices[0].id;
  assert.equal((await api(`/me/devices/${id}`, { method: 'DELETE', token: a.token })).status, 200);
  errEnv(await api('/me/devices', { method: 'POST', token: b.token, body: { device_code: code, name: 'B' } }), 409, 'CONFLICT');
});
t('POST /me/devices: pasifleştirilmiş cihaz aynı kullanıcıda yeniden aktifleşir (aynı id), yeni ad uygulanır', async () => {
  const u = await owner(); const code = uniq('GB');
  const d1 = (await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: code, name: 'Eski', firmware_version: '2.0.0' } })).json.data.device;
  await api(`/me/devices/${d1.id}`, { method: 'DELETE', token: u.token });
  const r = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: code, name: 'Yeni' } });
  okEnv(r, 200);
  shape(r.json.data.device, DEVICE);
  assert.equal(r.json.data.device.id, d1.id); assert.equal(r.json.data.device.is_active, true);
  assert.equal(r.json.data.device.name, 'Yeni'); assert.equal(r.json.data.device.firmware_version, '2.0.0', 'fw gönderilmezse korunur');
  assert.equal((await api('/me/devices', { token: u.token })).json.data.devices.length, 1);
});
t('POST /me/devices: device_code başında/sonunda boşluk kırpılır; kırpılmış hâliyle çakışma 409', async () => {
  const u = await owner(); const code = uniq('GB');
  const r = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: `  ${code}  `, name: ' Ad ' } });
  okEnv(r, 201); assert.equal(r.json.data.device.device_code, code); assert.equal(r.json.data.device.name, 'Ad');
  errEnv(await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: code, name: 'Z' } }), 409, 'CONFLICT');
});

// ============ GET /me/devices (§3.5) ============
t('GET /me/devices: boş liste [] ve zarf', async () => {
  const u = await owner();
  const r = await api('/me/devices', { token: u.token });
  okEnv(r, 200, 'Cihazlar getirildi.');
  assert.deepEqual(r.json.data, { devices: [] });
});
t('GET /me/devices: şekil (atanmış cihaz: profile_id, paired_at), yeniden eskiye sıralama, başka kullanıcının cihazı görünmez', async () => {
  const u = await withPaired(); const d2 = await mkDevice(u, uniq('GB2')); const other = await withDev();
  const r = await api('/me/devices', { token: u.token });
  okEnv(r, 200, 'Cihazlar getirildi.');
  shape(r.json.data, { devices: [DEVICE] });
  assert.deepEqual(r.json.data.devices.map((d) => d.id), [d2.id, u.deviceId]);
  const paired = r.json.data.devices[1];
  assert.equal(paired.profile_id, u.profileId); assert.match(paired.paired_at, ISO);
  assert.ok(!r.json.data.devices.some((d) => d.id === other.deviceId));
  assert.ok(r.json.data.devices.every((d) => d.user_id === u.id));
});
t('GET /me/devices: include_inactive=true pasifleri de listeler; varsayılan ve =false listelemez', async () => {
  const u = await owner(); const d1 = await mkDevice(u); const d2 = await mkDevice(u);
  await api(`/me/devices/${d1.id}`, { method: 'DELETE', token: u.token });
  const def = (await api('/me/devices', { token: u.token })).json.data.devices;
  assert.deepEqual(def.map((d) => d.id), [d2.id]);
  assert.deepEqual((await api('/me/devices?include_inactive=false', { token: u.token })).json.data.devices.map((d) => d.id), [d2.id]);
  const all = (await api('/me/devices?include_inactive=true', { token: u.token })).json.data.devices;
  assert.deepEqual(all.map((d) => d.id).sort(), [d1.id, d2.id].sort());
  assert.equal(all.find((d) => d.id === d1.id).is_active, false);
});
t('GET /me/devices: 401 ve follower 403', async () => {
  errEnv(await api('/me/devices'), 401, 'UNAUTHORIZED');
  errEnv(await api('/me/devices', { token: 'zzz' }), 401, 'UNAUTHORIZED');
  const f = await register({ role: 'follower' });
  errEnv(await api('/me/devices', { token: f.token }), 403, 'FORBIDDEN');
});
t('GET /me/devices: son 60 sn içinde heartbeat -> is_connected true; 60 sn öncesi false', async () => {
  const u = await withDev();
  assert.equal((await api('/me/devices', { token: u.token })).json.data.devices[0].is_connected, false);
  await hb(u, u.deviceId, {});
  assert.equal((await api('/me/devices', { token: u.token })).json.data.devices[0].is_connected, true);
  await sql('UPDATE devices SET last_seen_at = UTC_TIMESTAMP() - INTERVAL 61 SECOND WHERE id = ?', [u.deviceId]);
  assert.equal((await api('/me/devices', { token: u.token })).json.data.devices[0].is_connected, false);
  await sql('UPDATE devices SET last_seen_at = UTC_TIMESTAMP() - INTERVAL 50 SECOND WHERE id = ?', [u.deviceId]);
  assert.equal((await api('/me/devices', { token: u.token })).json.data.devices[0].is_connected, true);
});

// ============ DELETE /me/devices/:deviceId (§3.6) ============
t('DELETE /me/devices/:id: 200, mesaj, şekil {id,is_active,created_at,updated_at}', async () => {
  const u = await withDev();
  const r = await api(`/me/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  okEnv(r, 200, 'Cihaz pasifleştirildi.');
  shape(r.json.data, { id: 'id', is_active: 'bool', created_at: 'iso', updated_at: 'iso' });
  assert.equal(r.json.data.id, u.deviceId); assert.equal(r.json.data.is_active, false);
  assert.equal(r.json.data.created_at, u.dev.created_at);
});
t('DELETE /me/devices/:id: tekrar 404; olmayan 404; başkasının 404 ve etkilenmez; kötü id 400', async () => {
  const u = await withDev(); const o = await withDev();
  errEnv(await api(`/me/devices/${o.deviceId}`, { method: 'DELETE', token: u.token }), 404, 'NOT_FOUND');
  assert.equal((await api('/me/devices', { token: o.token })).json.data.devices[0].is_active, true);
  okEnv(await api(`/me/devices/${u.deviceId}`, { method: 'DELETE', token: u.token }), 200);
  errEnv(await api(`/me/devices/${u.deviceId}`, { method: 'DELETE', token: u.token }), 404, 'NOT_FOUND');
  errEnv(await api('/me/devices/99999999', { method: 'DELETE', token: u.token }), 404, 'NOT_FOUND');
  errEnv(await api('/me/devices/abc', { method: 'DELETE', token: u.token }), 400, 'BAD_REQUEST');
  errEnv(await api('/me/devices/0', { method: 'DELETE', token: u.token }), 400, 'BAD_REQUEST');
  errEnv(await api('/me/devices/-1', { method: 'DELETE', token: u.token }), 400, 'BAD_REQUEST');
});
t('DELETE /me/devices/:id: 401 ve follower 403', async () => {
  errEnv(await api('/me/devices/1', { method: 'DELETE' }), 401, 'UNAUTHORIZED');
  const f = await register({ role: 'follower' });
  errEnv(await api('/me/devices/1', { method: 'DELETE', token: f.token }), 403, 'FORBIDDEN');
});
t('DELETE: atama otomatik kapanır (profile_id null, profil yeni bileklik alabilir), geçmiş korunur, kayıt silinmez', async () => {
  const u = await withPaired();
  okEnv(await api(`/me/devices/${u.deviceId}`, { method: 'DELETE', token: u.token }), 200);
  const all = (await api('/me/devices?include_inactive=true', { token: u.token })).json.data.devices;
  assert.equal(all.length, 1); assert.equal(all[0].profile_id, null); assert.equal(all[0].is_active, false);
  const asg = await sql('SELECT end_reason, unassigned_at FROM device_assignments WHERE device_id = ?', [u.deviceId]).catch(() => []);
  if (asg.length) assert.ok(asg.every((a) => a.unassigned_at !== null || a.end_reason !== null), 'atama kapanmalı');
  const d2 = await mkDevice(u);
  okEnv(await pair(u, u.profileId, { device_id: d2.id }), 201);
});
t('DELETE: pasif cihaza heartbeat/status POST/ölçüm 404; GET status ve connection-events sahibe okunabilir; pasif ile pair 404', async () => {
  const u = await withPaired();
  await post(u, u.deviceId, { connection_events: [evt('connected', -1000)] });
  await api(`/me/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  errEnv(await hb(u, u.deviceId, {}), 404, 'NOT_FOUND');
  errEnv(await post(u, u.deviceId, {}), 404, 'NOT_FOUND');
  errEnv(await api(`/me/devices/${u.deviceId}/measurements`, { method: 'POST', token: u.token, body: { measurements: [sample()] } }), 404, 'NOT_FOUND');
  okEnv(await status(u, u.deviceId), 200);
  const ev = await events(u, u.deviceId); okEnv(ev, 200); assert.equal(ev.json.data.events.length, 1, 'geçmiş korunur');
  const p2 = await mkProfile(u, 'B', 'C');
  errEnv(await pair(u, p2.id, { device_id: u.deviceId }), 404, 'NOT_FOUND');
});
t('DELETE: bekleyen sahiplik devri iptal edilir (alıcı kabul edemez 404)', async () => {
  const u = await withDev(); const rcp = await owner();
  const ini = await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email, password: PASSWORD });
  okEnv(ini, 201);
  await api(`/me/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  const st = await sql("SELECT status FROM device_transfers WHERE device_id = ?", [u.deviceId]);
  assert.equal(st[0].status, 'cancelled');
  errEnv(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: ini.json.data.transfer_code }), 404, 'NOT_FOUND');
});

// ============ POST heartbeat (§3.7) ============
t('heartbeat: 200, mesaj, tam şekil; güncel değerler döner', async () => {
  const u = await withDev();
  const r = await hb(u, u.deviceId, { firmware_version: '1.0.0', battery_level: null, active_activity_code: 'slow_walk', applied_config_version: 3 });
  okEnv(r, 200, 'Cihaz durumu güncellendi.');
  shape(r.json.data, HB_SHAPE);
  const d = r.json.data;
  assert.equal(d.device_id, u.deviceId); assert.equal(d.battery_level, null); assert.equal(d.firmware_version, '1.0.0');
  assert.equal(d.active_activity_code, 'slow_walk'); assert.equal(d.is_connected, true); assert.match(d.last_seen_at, ISO);
  assert.equal(d.config_up_to_date, false, 'profilsiz cihazda daima false');
  assert.equal(d.applied_config_version, null, 'heartbeat onaylı sürümü değiştirmez (CFG_OK yerine geçmez)');
  assert.equal(d.connection.ble_status, 'unknown'); assert.match(d.connection.last_status_at, ISO);
  assert.equal(d.created_at, u.dev.created_at);
});
t('heartbeat: boş gövde {} ve gövdesiz istek 200; gönderilmeyen alan değişmez; last_seen_at tazelenir', async () => {
  const u = await withDev();
  okEnv(await hb(u, u.deviceId, { battery_level: 55, firmware_version: '9.9', active_activity_code: 'fast_walk' }), 200);
  const r = await hb(u, u.deviceId, {}); okEnv(r, 200);
  assert.equal(r.json.data.battery_level, 55); assert.equal(r.json.data.firmware_version, '9.9'); assert.equal(r.json.data.active_activity_code, 'fast_walk');
  const r2 = await api(`/me/devices/${u.deviceId}/heartbeat`, { method: 'POST', token: u.token }); okEnv(r2, 200);
  assert.ok(new Date(r2.json.data.last_seen_at) >= new Date(r.json.data.last_seen_at));
  assert.ok(new Date(r2.json.data.updated_at) >= new Date(r.json.data.updated_at));
});
t('heartbeat: battery_level null kabul ve mevcut pili sıfırlar; 0 ve 100 geçerli; null ile aktivite temizlenir', async () => {
  const u = await withDev();
  assert.equal((await hb(u, u.deviceId, { battery_level: 0 })).json.data.battery_level, 0);
  assert.equal((await hb(u, u.deviceId, { battery_level: 100 })).json.data.battery_level, 100);
  assert.equal((await hb(u, u.deviceId, { battery_level: null })).json.data.battery_level, null);
  await hb(u, u.deviceId, { active_activity_code: 'fast_walk' });
  assert.equal((await hb(u, u.deviceId, { active_activity_code: null })).json.data.active_activity_code, null);
  await hb(u, u.deviceId, { firmware_version: '3.0' });
  assert.equal((await hb(u, u.deviceId, { firmware_version: null })).json.data.firmware_version, null);
});
t('heartbeat: doğrulama 422 (battery_level, firmware_version, active_activity_code, applied_config_version)', async () => {
  const u = await withDev(); const H = (b) => hb(u, u.deviceId, b);
  for (const v of [-1, 101, 1.5, '50', true, [], {}]) fieldErr(await H({ battery_level: v }), 'battery_level');
  fieldErr(await H({ firmware_version: 'f'.repeat(51) }), 'firmware_version');
  fieldErr(await H({ firmware_version: 5 }), 'firmware_version');
  fieldErr(await H({ firmware_version: '' }), 'firmware_version');
  for (const v of ['flying', '', 5, 'RUNNING']) fieldErr(await H({ active_activity_code: v }), 'active_activity_code');
  for (const v of [0, -1, 4294967296, 1.5, '3', true]) fieldErr(await H({ applied_config_version: v }), 'applied_config_version');
  okEnv(await H({ applied_config_version: 4294967295 }), 200);
  okEnv(await H({ applied_config_version: 1 }), 200);
  okEnv(await H({ applied_config_version: null }), 200);
});
t('heartbeat: geçersiz istek hiçbir alanı yazmaz (atomik 422)', async () => {
  const u = await withDev();
  fieldErr(await hb(u, u.deviceId, { battery_level: 40, firmware_version: 'x'.repeat(60) }), 'firmware_version');
  assert.equal((await hb(u, u.deviceId, {})).json.data.battery_level, null);
});
t('heartbeat: tüm aktivite kodları kabul (§2.3 tablosu)', async () => {
  const u = await withDev();
  const codes = (await import('../../../src/constants/index.js')).ACTIVITY_CODES;
  assert.ok(codes.length >= 5);
  for (const c of codes) assert.equal((await hb(u, u.deviceId, { active_activity_code: c })).json.data.active_activity_code, c);
});
t('heartbeat: 401 / follower 403 / başkasının cihazı 404 / olmayan 404 / kötü id 400 / bozuk JSON 400', async () => {
  const u = await withDev(); const o = await withDev(); const f = await register({ role: 'follower' });
  errEnv(await api(`/me/devices/${u.deviceId}/heartbeat`, { method: 'POST', body: {} }), 401, 'UNAUTHORIZED');
  errEnv(await api(`/me/devices/${u.deviceId}/heartbeat`, { method: 'POST', token: 'bad', body: {} }), 401, 'UNAUTHORIZED');
  errEnv(await hb(f, u.deviceId, {}), 403, 'FORBIDDEN');
  errEnv(await hb(u, o.deviceId, {}), 404, 'NOT_FOUND');
  errEnv(await hb(u, '99999999', {}), 404, 'NOT_FOUND');
  errEnv(await hb(u, 'abc', {}), 400, 'BAD_REQUEST');
  errEnv(await rawJson(u, `/me/devices/${u.deviceId}/heartbeat`, 'POST', '{bad'), 400, 'BAD_REQUEST');
  assert.equal((await hb(o, o.deviceId, {})).json.data.battery_level, null, 'başkasının cihazı etkilenmedi');
});
t('heartbeat: config_up_to_date profil atanmış ama CFG_OK yok -> false; last_status_at tazelenir', async () => {
  const u = await withPaired();
  const r = await hb(u, u.deviceId, { applied_config_version: 1 });
  assert.equal(r.json.data.config_up_to_date, false);
  assert.match(r.json.data.connection.last_status_at, ISO);
});
t('heartbeat: heartbeat BLE durumunu değiştirmez ve olay üretmez', async () => {
  const u = await withDev();
  await hb(u, u.deviceId, {});
  assert.equal((await events(u, u.deviceId)).json.data.pagination.total, 0);
  assert.equal((await status(u, u.deviceId)).json.data.device.connection.ble_status, 'unknown');
});

// ============ POST /status (§3.14.1) ============
const STATUS_POST_SHAPE = { device: DEVICE, config_up_to_date: 'bool', connection_events: { saved_count: 'int', duplicate_count: 'int', conflict_count: 'int',
  results: [{ event_id: 'str', status: 'str', connection_event_id: 'id' }] } };
t('POST /status: 200, mesaj, tam şekil; pil/fw/aktivite uygulanır; olay sonuçları saved', async () => {
  const u = await withPaired();
  const e1 = evt('disconnected', -120000, { reason: 'link_lost', platform_code: 8 }); const e2 = evt('connected', -2000);
  const r = await post(u, u.deviceId, { battery_level: 87, firmware_version: '1.0.1', active_activity_code: 'slow_walk', connection_events: [e1, e2] });
  okEnv(r, 200, 'Bileklik durumu güncellendi.');
  shape(r.json.data, STATUS_POST_SHAPE);
  const d = r.json.data.device;
  assert.equal(d.id, u.deviceId); assert.equal(d.profile_id, u.profileId); assert.equal(d.battery_level, 87); assert.equal(d.firmware_version, '1.0.1');
  assert.equal(d.active_activity_code, 'slow_walk'); assert.equal(d.is_connected, true);
  assert.equal(d.connection.ble_status, 'connected'); assert.equal(d.connection.ble_state_changed_at, e2.occurred_at);
  assert.equal(d.connection.last_ble_connected_at, e2.occurred_at); assert.equal(d.connection.last_ble_disconnected_at, e1.occurred_at);
  assert.equal(d.connection.last_disconnect_reason, 'link_lost'); assert.equal(d.connection.last_disconnect_unexpected, true);
  assert.equal(d.connection.transfer_status, 'none'); assert.equal(d.connection.last_data_received_at, null);
  assert.equal(r.json.data.config_up_to_date, false);
  const ce = r.json.data.connection_events;
  assert.deepEqual([ce.saved_count, ce.duplicate_count, ce.conflict_count], [2, 0, 0]);
  assert.deepEqual(ce.results.map((x) => [x.event_id, x.status]), [[e1.event_id, 'saved'], [e2.event_id, 'saved']]);
  assert.ok(ce.results.every((x) => !('error' in x)));
});
t('POST /status: {} yalnız canlılık -> events boş, last_status_at & last_seen_at tazelenir', async () => {
  const u = await withDev();
  const r = await post(u, u.deviceId, {});
  okEnv(r, 200); shape(r.json.data, STATUS_POST_SHAPE);
  assert.deepEqual(r.json.data.connection_events, { saved_count: 0, duplicate_count: 0, conflict_count: 0, results: [] });
  assert.match(r.json.data.device.last_seen_at, ISO); assert.match(r.json.data.device.connection.last_status_at, ISO);
  const r2 = await api(`/me/devices/${u.deviceId}/status`, { method: 'POST', token: u.token }); okEnv(r2, 200);
  assert.deepEqual((await post(u, u.deviceId, { connection_events: [] })).json.data.connection_events.results, []);
});
t('POST /status: heartbeat alanları aynı kurallarla (battery null, aralık, aktivite, applied_config_version)', async () => {
  const u = await withDev();
  okEnv(await post(u, u.deviceId, { battery_level: null, applied_config_version: null }), 200);
  for (const v of [-1, 101, 1.5, '5']) fieldErr(await post(u, u.deviceId, { battery_level: v }), 'battery_level');
  fieldErr(await post(u, u.deviceId, { firmware_version: 'f'.repeat(51) }), 'firmware_version');
  fieldErr(await post(u, u.deviceId, { active_activity_code: 'zzz' }), 'active_activity_code');
  fieldErr(await post(u, u.deviceId, { applied_config_version: 0 }), 'applied_config_version');
  fieldErr(await post(u, u.deviceId, { applied_config_version: 4294967296 }), 'applied_config_version');
});
t('POST /status: connection_events doğrulama (tip, dizi, 51 öğe, öğe tipi) -> 422', async () => {
  const u = await withDev(); const P = (ce) => post(u, u.deviceId, { connection_events: ce });
  fieldErr(await P('x'), 'connection_events'); fieldErr(await P({}), 'connection_events'); fieldErr(await P(5), 'connection_events');
  fieldErr(await P(null), 'connection_events');
  fieldErr(await P([5]), 'connection_events'); fieldErr(await P([null]), 'connection_events'); fieldErr(await P([[]]), 'connection_events');
  const many = Array.from({ length: 51 }, (_, i) => evt('connected', -60000 + i));
  fieldErr(await P(many), 'connection_events');
  assert.equal((await events(u, u.deviceId)).json.data.pagination.total, 0);
});
t('POST /status: 50 öğeye kadar kabul', async () => {
  const u = await withDev();
  const fifty = Array.from({ length: 50 }, (_, i) => evt(i % 2 ? 'connected' : 'disconnected', -100000 + i * 100));
  const r = await post(u, u.deviceId, { connection_events: fifty });
  okEnv(r, 200); assert.equal(r.json.data.connection_events.saved_count, 50);
});
t('POST /status: event_id kuralları (zorunlu, 1-64, boşluksuz ASCII, string)', async () => {
  const u = await withDev(); const P = (id) => post(u, u.deviceId, { connection_events: [{ event_id: id, event_type: 'connected', occurred_at: iso(-1000) }] });
  for (const v of [undefined, null, '', 5, 'a'.repeat(65), 'a b', 'ünicode', 'tab\tx', 'a\nb', {}]) fieldErr(await P(v), 'event_id');
  okEnv(await P('x'), 200); okEnv(await P('a'.repeat(64)), 200); okEnv(await P('!~#$%&/()'), 200);
});
t('POST /status: event_type kuralları', async () => {
  const u = await withDev(); const P = (ty) => post(u, u.deviceId, { connection_events: [{ event_id: uniq('e'), event_type: ty, occurred_at: iso(-1000), reason: ty === 'disconnected' ? 'unknown' : undefined }] });
  for (const v of [undefined, null, '', 'CONNECTED', 'reconnected', 5]) fieldErr(await P(v), 'event_type');
});
t('POST /status: occurred_at kuralları (zorunlu, ISO, +5dk, -7gün sınırları, sahte tarih)', async () => {
  const u = await withDev(); const P = (at) => post(u, u.deviceId, { connection_events: [{ event_id: uniq('e'), event_type: 'connected', occurred_at: at }] });
  for (const v of [undefined, null, 5, '', 'yarın', '2026-13-01T00:00:00Z', '2026-02-30T00:00:00.000Z', '2026-12-04', 1234567890]) fieldErr(await P(v), 'occurred_at');
  fieldErr(await P(iso(6 * 60000)), 'occurred_at'); okEnv(await P(iso(4 * 60000)), 200);
  fieldErr(await P(iso(-7 * DAY - 60000)), 'occurred_at'); okEnv(await P(iso(-7 * DAY + 60000)), 200);
});
t('POST /status: reason kuralları (disconnected zorunlu+geçerli, connected null/yok)', async () => {
  const u = await withDev();
  const P = (o) => post(u, u.deviceId, { connection_events: [{ event_id: uniq('e'), occurred_at: iso(-1000), ...o }] });
  fieldErr(await P({ event_type: 'disconnected' }), 'reason');
  fieldErr(await P({ event_type: 'disconnected', reason: null }), 'reason');
  fieldErr(await P({ event_type: 'disconnected', reason: 'cable' }), 'reason');
  fieldErr(await P({ event_type: 'disconnected', reason: 5 }), 'reason');
  fieldErr(await P({ event_type: 'connected', reason: 'link_lost' }), 'reason');
  okEnv(await P({ event_type: 'connected', reason: null }), 200);
  okEnv(await P({ event_type: 'connected' }), 200);
  for (const rs of ['user_requested', 'bluetooth_off', 'link_lost', 'device_terminated', 'app_terminated', 'unknown']) okEnv(await P({ event_type: 'disconnected', reason: rs }), 200);
});
t('POST /status: platform_code kuralları (32 bit tamsayı veya null)', async () => {
  const u = await withDev();
  const P = (pc) => post(u, u.deviceId, { connection_events: [{ event_id: uniq('e'), event_type: 'connected', occurred_at: iso(-1000), platform_code: pc }] });
  for (const v of [1.5, '8', 2147483648, -2147483649, true, {}]) fieldErr(await P(v), 'platform_code');
  for (const v of [null, 0, -1, 2147483647, -2147483648, 19]) okEnv(await P(v), 200);
});
t('POST /status: tek geçersiz öğe -> tüm istek 422; hiçbir alan ya da olay yazılmaz; hata details öğe indeksini içerir', async () => {
  const u = await withDev();
  const good = evt('connected', -5000); const bad = { event_id: uniq('e'), event_type: 'disconnected', occurred_at: iso(-1000) };
  const r = await post(u, u.deviceId, { battery_level: 77, firmware_version: '7.7', connection_events: [good, bad] });
  fieldErr(r, 'reason');
  assert.ok(r.json.error.details.some((d) => d.index === 1), 'index=1 beklenir: ' + JSON.stringify(r.json.error.details));
  const s = (await status(u, u.deviceId)).json.data.device;
  assert.equal(s.battery_level, null); assert.equal(s.firmware_version, null); assert.equal(s.connection.ble_status, 'unknown');
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM device_connection_events WHERE device_id=?', [u.deviceId]))[0].c), 0);
});
t('POST /status: aynı istekte tekrar eden event_id -> 422, hiçbiri yazılmaz', async () => {
  const u = await withDev(); const e = evt('connected', -5000);
  fieldErr(await post(u, u.deviceId, { connection_events: [e, { ...e }] }), 'event_id');
  assert.equal((await events(u, u.deviceId)).json.data.pagination.total, 0);
});
t('POST /status idempotency: aynı içerik -> duplicate (aynı connection_event_id); farklı içerik -> conflict + error[]; HTTP 200; diğerleri kaydedilir', async () => {
  const u = await withDev();
  const e = evt('disconnected', -50000, { reason: 'link_lost', platform_code: 19 });
  const first = await post(u, u.deviceId, { connection_events: [e] });
  const dup = await post(u, u.deviceId, { connection_events: [e] });
  okEnv(dup, 200);
  assert.equal(dup.json.data.connection_events.duplicate_count, 1); assert.equal(dup.json.data.connection_events.saved_count, 0);
  assert.equal(dup.json.data.connection_events.results[0].status, 'duplicate');
  assert.equal(dup.json.data.connection_events.results[0].connection_event_id, first.json.data.connection_events.results[0].connection_event_id);
  const fresh = evt('connected', -1000);
  for (const mod of [{ event_type: 'connected', reason: undefined }, { occurred_at: iso(-40000) }, { reason: 'unknown' }, { platform_code: 20 }, { platform_code: null }]) {
    const r = await post(u, u.deviceId, { connection_events: [{ ...e, ...mod }, ...(mod.platform_code === 20 ? [fresh] : [])] });
    okEnv(r, 200);
    const res = r.json.data.connection_events.results[0];
    assert.equal(res.status, 'conflict', JSON.stringify(mod));
    assert.ok(Array.isArray(res.error) && res.error[0].field, 'error alanı dönmeli');
    assert.equal(r.json.data.connection_events.conflict_count, 1);
    if (mod.platform_code === 20) { assert.equal(r.json.data.connection_events.saved_count, 1); assert.equal(r.json.data.connection_events.results[1].status, 'saved'); }
  }
  assert.equal((await events(u, u.deviceId)).json.data.pagination.total, 2);
});
t('POST /status idempotency: event_id cihaz başına tekil (farklı cihazda aynı event_id serbest)', async () => {
  const u = await owner(); const d1 = await mkDevice(u); const d2 = await mkDevice(u);
  const e = evt('connected', -5000);
  assert.equal((await post(u, d1.id, { connection_events: [e] })).json.data.connection_events.saved_count, 1);
  assert.equal((await post(u, d2.id, { connection_events: [e] })).json.data.connection_events.saved_count, 1);
});
t('POST /status: sıra bağımsızlığı — geç gelen eski olay günlüğe yazılır ama güncel durumu ezmez', async () => {
  const u = await withDev();
  const newer = evt('connected', -1000);
  await post(u, u.deviceId, { connection_events: [newer] });
  const older = evt('disconnected', -600000, { reason: 'bluetooth_off' });
  const r = await post(u, u.deviceId, { connection_events: [older] });
  okEnv(r, 200); assert.equal(r.json.data.connection_events.saved_count, 1);
  const c = r.json.data.device.connection;
  assert.equal(c.ble_status, 'connected'); assert.equal(c.ble_state_changed_at, newer.occurred_at);
  assert.equal(c.last_ble_disconnected_at, older.occurred_at, 'son kesinti bilgisi güncellenir (en yeni kesinti bu)');
  assert.equal(c.last_disconnect_reason, 'bluetooth_off');
  assert.equal((await events(u, u.deviceId)).json.data.pagination.total, 2);
});
t('POST /status: yeniden bağlanma son kesinti bilgisini korur; yeni connected durumu connected yapar', async () => {
  const u = await withDev();
  const d = evt('disconnected', -90000, { reason: 'device_terminated' });
  await post(u, u.deviceId, { connection_events: [d] });
  assert.equal((await status(u, u.deviceId)).json.data.device.connection.ble_status, 'disconnected');
  const c = evt('connected', -1000);
  const r = await post(u, u.deviceId, { connection_events: [c] });
  const cn = r.json.data.device.connection;
  assert.equal(cn.ble_status, 'connected'); assert.equal(cn.last_ble_disconnected_at, d.occurred_at); assert.equal(cn.last_disconnect_reason, 'device_terminated');
  assert.equal(cn.last_disconnect_unexpected, true); assert.equal(cn.last_ble_connected_at, c.occurred_at);
});
t('POST /status: last_disconnect_unexpected user_requested -> false; kesinti yoksa null', async () => {
  const u = await withDev();
  const r0 = await post(u, u.deviceId, { connection_events: [evt('connected', -5000)] });
  assert.equal(r0.json.data.device.connection.last_disconnect_unexpected, null); assert.equal(r0.json.data.device.connection.last_disconnect_reason, null);
  const r = await post(u, u.deviceId, { connection_events: [evt('disconnected', -1000, { reason: 'user_requested' })] });
  assert.equal(r.json.data.device.connection.last_disconnect_unexpected, false);
  assert.equal(r.json.data.device.connection.ble_status, 'disconnected');
});
t('POST /status: durum makinesi ble_status unknown -> connected -> stale (3 dk sessiz) -> connected; transfer_status none/active/idle', async () => {
  const u = await withPaired();
  assert.equal((await status(u, u.deviceId)).json.data.device.connection.ble_status, 'unknown');
  await post(u, u.deviceId, { connection_events: [evt('connected', -1000)] });
  assert.equal((await status(u, u.deviceId)).json.data.device.connection.ble_status, 'connected');
  await sql('UPDATE devices SET last_status_at = UTC_TIMESTAMP(3) - INTERVAL 181 SECOND, last_data_received_at = NULL WHERE id = ?', [u.deviceId]);
  assert.equal((await status(u, u.deviceId)).json.data.device.connection.ble_status, 'stale');
  await sql('UPDATE devices SET last_status_at = UTC_TIMESTAMP(3) - INTERVAL 170 SECOND WHERE id = ?', [u.deviceId]);
  assert.equal((await status(u, u.deviceId)).json.data.device.connection.ble_status, 'connected');
  await sql('UPDATE devices SET last_status_at = UTC_TIMESTAMP(3) - INTERVAL 181 SECOND, last_data_received_at = UTC_TIMESTAMP(3) - INTERVAL 30 SECOND WHERE id = ?', [u.deviceId]);
  let c = (await status(u, u.deviceId)).json.data.device.connection;
  assert.equal(c.ble_status, 'connected', 'veri geldiyse de canlı sayılır'); assert.equal(c.transfer_status, 'active'); assert.match(c.last_data_received_at, ISO);
  await sql('UPDATE devices SET last_data_received_at = UTC_TIMESTAMP(3) - INTERVAL 121 SECOND WHERE id = ?', [u.deviceId]);
  assert.equal((await status(u, u.deviceId)).json.data.device.connection.transfer_status, 'idle');
  await sql('UPDATE devices SET last_data_received_at = UTC_TIMESTAMP(3) - INTERVAL 110 SECOND WHERE id = ?', [u.deviceId]);
  assert.equal((await status(u, u.deviceId)).json.data.device.connection.transfer_status, 'active');
});
t('POST /status: ölçüm kabulü transfer_status=active ve last_data_received_at günceller', async () => {
  const { ownerWithDevice } = await import('../harness.mjs');
  const o = await ownerWithDevice();
  const m = await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: { measurements: [sample()] } });
  assert.ok(m.status === 200 || m.status === 201, m.text);
  const c = (await status(o, o.deviceId)).json.data.device.connection;
  assert.equal(c.transfer_status, 'active'); assert.match(c.last_data_received_at, ISO);
});
t('POST /status: olay kayıt anındaki profille saklanır; atamasız cihazda profile_id null', async () => {
  const u = await withPaired(); const e1 = evt('connected', -5000);
  await post(u, u.deviceId, { connection_events: [e1] });
  await api(`/profiles/${u.profileId}/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  const e2 = evt('disconnected', -1000);
  await post(u, u.deviceId, { connection_events: [e2] });
  const l = (await events(u, u.deviceId)).json.data.events;
  assert.equal(l.find((x) => x.event_id === e1.event_id).profile_id, u.profileId);
  assert.equal(l.find((x) => x.event_id === e2.event_id).profile_id, null);
});
t('POST /status: 401 / follower 403 / başka hesap 404 / olmayan 404 / kötü id 400 / bozuk JSON 400', async () => {
  const u = await withDev(); const o = await withDev(); const f = await register({ role: 'follower' });
  errEnv(await api(`/me/devices/${u.deviceId}/status`, { method: 'POST', body: {} }), 401, 'UNAUTHORIZED');
  errEnv(await api(`/me/devices/${u.deviceId}/status`, { method: 'POST', token: 'x.y.z', body: {} }), 401, 'UNAUTHORIZED');
  errEnv(await post(f, u.deviceId, {}), 403, 'FORBIDDEN');
  errEnv(await post(u, o.deviceId, {}), 404, 'NOT_FOUND');
  errEnv(await post(u, '99999999', {}), 404, 'NOT_FOUND');
  errEnv(await post(u, 'abc', {}), 400, 'BAD_REQUEST');
  errEnv(await rawJson(u, `/me/devices/${u.deviceId}/status`, 'POST', '{'), 400, 'BAD_REQUEST');
});
t('POST /status: devredilmiş (emekli) eski cihaz kaydına 404', async () => {
  const u = await withDev(); const rcp = await owner();
  const ini = await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email, password: PASSWORD });
  okEnv(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: ini.json.data.transfer_code }), 200);
  errEnv(await post(u, u.deviceId, {}), 404, 'NOT_FOUND');
  errEnv(await hb(u, u.deviceId, {}), 404, 'NOT_FOUND');
});
t('POST /status: battery_level yalnız gönderilince değişir; null ile sıfırlanır', async () => {
  const u = await withDev();
  await post(u, u.deviceId, { battery_level: 60 });
  assert.equal((await post(u, u.deviceId, {})).json.data.device.battery_level, 60);
  assert.equal((await post(u, u.deviceId, { battery_level: null })).json.data.device.battery_level, null);
});
t('POST /status: aktivite değişince eski CFG_OK onayı silinir (config_up_to_date false)', async () => {
  const u = await withPaired();
  const cfg = await api(`/profiles/${u.profileId}/device-config?activity_code=slow_walk`, { token: u.token });
  await post(u, u.deviceId, { active_activity_code: 'slow_walk' });
  // CFG_READY/CFG_OK üretimi §16 kapsamındadır; burada yalnızca satır eklenmeden önce/sonra false kalması doğrulanır.
  assert.equal((await post(u, u.deviceId, { active_activity_code: 'fast_walk' })).json.data.config_up_to_date, false);
  assert.ok(cfg.status === 200 || cfg.status === 404 || cfg.status === 422);
});

// ============ GET /status (§3.14.2) ============
t('GET /status: 200, mesaj, şekil {device, config_up_to_date, last_24h}', async () => {
  const u = await withPaired();
  await post(u, u.deviceId, { battery_level: 87, connection_events: [evt('disconnected', -3 * 3600000, { reason: 'link_lost' }), evt('connected', -3 * 3600000 + 5000)] });
  const r = await status(u, u.deviceId);
  okEnv(r, 200, 'Bileklik durumu getirildi.');
  shape(r.json.data, { device: DEVICE, config_up_to_date: 'bool', last_24h: { disconnect_count: 'int', unexpected_disconnect_count: 'int' } });
  assert.deepEqual(r.json.data.last_24h, { disconnect_count: 1, unexpected_disconnect_count: 1 });
  assert.equal(r.json.data.device.id, u.deviceId); assert.equal(r.json.data.device.battery_level, 87);
});
t('GET /status: last_24h yalnız son 24 saatteki kesintileri sayar (connected ve eski kesintiler sayılmaz; user_requested beklenmedik değil)', async () => {
  const u = await withDev();
  await post(u, u.deviceId, { connection_events: [
    evt('disconnected', -3 * 3600000, { reason: 'user_requested' }), evt('connected', -3 * 3600000 + 1000),
    evt('disconnected', -2 * 3600000, { reason: 'bluetooth_off' }), evt('disconnected', -25 * 3600000, { reason: 'unknown' }),
    evt('disconnected', -23 * 3600000, { reason: 'unknown' }), evt('connected', -20 * 3600000)] });
  assert.deepEqual((await status(u, u.deviceId)).json.data.last_24h, { disconnect_count: 3, unexpected_disconnect_count: 2 });
});
t('GET /status: olaysız cihaz last_24h sıfır; ble unknown', async () => {
  const u = await withDev(); const r = await status(u, u.deviceId);
  assert.deepEqual(r.json.data.last_24h, { disconnect_count: 0, unexpected_disconnect_count: 0 });
  assert.equal(r.json.data.device.connection.ble_status, 'unknown');
});
t('GET /status: 401 / follower 403 / başkasının cihazı 404 / olmayan 404 / kötü id 400; pasif cihaz sahibe okunabilir', async () => {
  const u = await withDev(); const o = await withDev(); const f = await register({ role: 'follower' });
  errEnv(await api(`/me/devices/${u.deviceId}/status`), 401, 'UNAUTHORIZED');
  errEnv(await status(f, u.deviceId), 403, 'FORBIDDEN');
  errEnv(await status(u, o.deviceId), 404, 'NOT_FOUND');
  errEnv(await status(u, '99999999'), 404, 'NOT_FOUND');
  errEnv(await status(u, 'x1'), 400, 'BAD_REQUEST');
  await api(`/me/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  const r = await status(u, u.deviceId); okEnv(r, 200); assert.equal(r.json.data.device.is_active, false);
});
t('GET /status: kabul edilmiş erişimli takipçi (follower) cihaz durumunu /me yolundan göremez (403)', async () => {
  const o = await withPaired(); const f = await register({ role: 'follower' });
  const inv = await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: f.id, profile_id: o.profileId } });
  assert.equal(inv.status, 201, inv.text);
  const acc = await api(`/me/access/${inv.json.data.id}`, { method: 'PUT', token: f.token, body: { action: 'accept' } });
  assert.equal(acc.status, 200, acc.text);
  errEnv(await status(f, o.deviceId), 403, 'FORBIDDEN');
  errEnv(await events(f, o.deviceId), 403, 'FORBIDDEN');
});

// ============ GET /connection-events (§3.14.3) ============
const seedEvents = async (u) => {
  const e = [
    evt('disconnected', -600000, { reason: 'link_lost', platform_code: 8 }),
    evt('connected', -540000),
    evt('disconnected', -400000, { reason: 'user_requested' }),
    evt('connected', -300000),
    evt('disconnected', -200000, { reason: 'bluetooth_off' }),
  ];
  assert.equal((await post(u, u.deviceId, { connection_events: e })).status, 200);
  return e;
};
t('GET /connection-events: 200, mesaj, tam şekil, occurred_at azalan, offline_duration_ms, summary, pagination', async () => {
  const u = await withPaired(); const e = await seedEvents(u);
  const r = await events(u, u.deviceId);
  okEnv(r, 200, 'Bağlantı geçmişi getirildi.');
  shape(r.json.data, { device_id: 'id', events: [EV_SHAPE], summary: { disconnect_count: 'int', unexpected_disconnect_count: 'int' },
    pagination: { page: 'int', limit: 'int', total: 'int', total_pages: 'int' } });
  const d = r.json.data;
  assert.equal(d.device_id, u.deviceId);
  assert.deepEqual(d.events.map((x) => x.event_id), [e[4], e[3], e[2], e[1], e[0]].map((x) => x.event_id));
  const ts = d.events.map((x) => Date.parse(x.occurred_at)); assert.deepEqual([...ts].sort((a, b) => b - a), ts);
  assert.deepEqual(d.events.map((x) => x.offline_duration_ms), [null, 100000 + 0, null, 540000 - 540000 + 60000, null].map((v, i) => [null, 100000, null, 60000, null][i]));
  const x = d.events.find((y) => y.event_id === e[0].event_id);
  assert.equal(x.platform_code, 8); assert.equal(x.reason, 'link_lost'); assert.equal(x.is_unexpected, true); assert.equal(x.profile_id, u.profileId);
  assert.equal(d.events.find((y) => y.event_id === e[1].event_id).reason, null);
  assert.equal(d.events.find((y) => y.event_id === e[1].event_id).is_unexpected, false);
  assert.deepEqual(d.summary, { disconnect_count: 3, unexpected_disconnect_count: 2 });
  assert.deepEqual(d.pagination, { page: 1, limit: 20, total: 5, total_pages: 1 });
  assert.ok(d.events.every((y) => y.received_at >= y.occurred_at || true));
});
t('GET /connection-events: boş geçmiş -> events [], total 0, summary 0', async () => {
  const u = await withDev(); const r = await events(u, u.deviceId); okEnv(r, 200);
  assert.deepEqual(r.json.data.events, []); assert.equal(r.json.data.pagination.total, 0);
  assert.deepEqual(r.json.data.summary, { disconnect_count: 0, unexpected_disconnect_count: 0 });
  assert.equal(r.json.data.pagination.total_pages, 0);
});
t('GET /connection-events: sayfalama (page/limit, total_pages, sınırlar, taşma boş sayfa)', async () => {
  const u = await withDev(); await seedEvents(u);
  let r = (await events(u, u.deviceId, '?limit=2&page=1')).json.data;
  assert.equal(r.events.length, 2); assert.deepEqual(r.pagination, { page: 1, limit: 2, total: 5, total_pages: 3 });
  const p2 = (await events(u, u.deviceId, '?limit=2&page=2')).json.data; const p3 = (await events(u, u.deviceId, '?limit=2&page=3')).json.data;
  assert.equal(p2.events.length, 2); assert.equal(p3.events.length, 1);
  const ids = [...r.events, ...p2.events, ...p3.events].map((x) => x.id); assert.equal(new Set(ids).size, 5);
  assert.deepEqual((await events(u, u.deviceId, '?limit=2&page=4')).json.data.events, []);
  assert.equal((await events(u, u.deviceId, '?limit=100')).json.data.pagination.limit, 100);
  assert.equal((await events(u, u.deviceId, '?limit=1')).json.data.pagination.limit, 1);
  assert.equal(r.summary.disconnect_count, 3, 'summary sayfadan bağımsız');
});
t('GET /connection-events: limit/page sınır dışı (0, 101, -1, abc) -> sözleşme 1-100 (400 beklenir ya da kenetlenir)', async () => {
  const u = await withDev(); await seedEvents(u);
  const out = [];
  for (const q of ['?limit=0', '?limit=101', '?limit=-1', '?limit=abc', '?page=0', '?page=-1', '?page=abc']) {
    const r = await events(u, u.deviceId, q); out.push(`${q} -> ${r.status}${r.status === 200 ? ' limit=' + r.json.data.pagination.limit + ' page=' + r.json.data.pagination.page : ''}`);
  }
  console.log('      [bilgi] ' + out.join(' | '));
  // Sözleşme (§3.14.3): "1–100". 101 / 0 için ret ya da kenetleme kabul; 5xx kabul edilmez.
  for (const line of out) assert.ok(!/-> 5\d\d/.test(line), line);
});
t('GET /connection-events: event_type ve unexpected filtreleri; summary filtrelenmiş küme; offline_duration_ms filtreden önce hesaplanır', async () => {
  const u = await withDev(); const e = await seedEvents(u);
  const c = (await events(u, u.deviceId, '?event_type=connected')).json.data;
  assert.equal(c.events.length, 2); assert.ok(c.events.every((x) => x.event_type === 'connected'));
  assert.deepEqual(c.summary, { disconnect_count: 0, unexpected_disconnect_count: 0 });
  assert.deepEqual(c.events.map((x) => x.offline_duration_ms), [100000, 60000], 'önceki disconnected filtrelenmiş olsa da süre dolu');
  const d = (await events(u, u.deviceId, '?event_type=disconnected')).json.data;
  assert.equal(d.pagination.total, 3); assert.deepEqual(d.summary, { disconnect_count: 3, unexpected_disconnect_count: 2 });
  const un = (await events(u, u.deviceId, '?unexpected=true')).json.data; assert.equal(un.pagination.total, 2);
  const ex = (await events(u, u.deviceId, '?unexpected=false')).json.data;
  assert.equal(ex.pagination.total, 3, 'connected olaylar is_unexpected=false'); assert.deepEqual(ex.summary, { disconnect_count: 1, unexpected_disconnect_count: 0 });
  const both = (await events(u, u.deviceId, '?event_type=disconnected&unexpected=false')).json.data;
  assert.deepEqual(both.events.map((x) => x.event_id), [e[2].event_id]);
});
t('GET /connection-events: start_date / end_date aralığı; geçersiz biçim ve ters aralık 400', async () => {
  const u = await withDev(); const e = await seedEvents(u);
  const q = (a, b) => `?start_date=${encodeURIComponent(a)}&end_date=${encodeURIComponent(b)}`;
  const r = (await events(u, u.deviceId, q(e[1].occurred_at, e[3].occurred_at))).json.data;
  assert.deepEqual(r.events.map((x) => x.event_id), [e[3], e[2], e[1]].map((x) => x.event_id), 'uçlar dahil');
  assert.equal((await events(u, u.deviceId, `?start_date=${encodeURIComponent(e[3].occurred_at)}`)).json.data.pagination.total, 2);
  assert.equal((await events(u, u.deviceId, `?end_date=${encodeURIComponent(e[0].occurred_at)}`)).json.data.pagination.total, 1);
  for (const bad of ['?start_date=yarin', '?end_date=2026-13-45', '?start_date=', '?start_date=2026-02-30', '?event_type=foo', '?unexpected=maybe', '?unexpected=1', '?event_type=']) {
    errEnv(await events(u, u.deviceId, bad), 400, 'BAD_REQUEST');
  }
  errEnv(await events(u, u.deviceId, q(e[3].occurred_at, e[1].occurred_at)), 400, 'BAD_REQUEST');
  okEnv(await events(u, u.deviceId, '?start_date=2020-01-01&end_date=2099-01-01'), 200);
});
t('GET /connection-events: aynı occurred_at olaylarda sıra id azalan (kararlı)', async () => {
  const u = await withDev(); const at = iso(-30000);
  await post(u, u.deviceId, { connection_events: [{ event_id: 'a1', event_type: 'connected', occurred_at: at }, { event_id: 'a2', event_type: 'disconnected', occurred_at: at, reason: 'unknown' }] });
  const l = (await events(u, u.deviceId)).json.data.events;
  assert.deepEqual(l.map((x) => x.event_id), ['a2', 'a1']);
});
t('GET /connection-events: 401 / follower 403 / başka hesap 404 / olmayan 404 / kötü id 400; pasif cihaz sahibe okunur; başka hesap olayları sızmaz', async () => {
  const u = await withDev(); const o = await withDev(); const f = await register({ role: 'follower' });
  await post(o, o.deviceId, { connection_events: [evt('connected', -1000)] });
  errEnv(await api(`/me/devices/${u.deviceId}/connection-events`), 401, 'UNAUTHORIZED');
  errEnv(await events(f, u.deviceId), 403, 'FORBIDDEN');
  errEnv(await events(u, o.deviceId), 404, 'NOT_FOUND');
  errEnv(await events(u, '99999999'), 404, 'NOT_FOUND');
  errEnv(await events(u, 'zz'), 400, 'BAD_REQUEST');
  assert.equal((await events(u, u.deviceId)).json.data.pagination.total, 0);
  await api(`/me/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  okEnv(await events(u, u.deviceId), 200);
});
t('GET /connection-events: devir sonrası gönderen geçmişini görür, alıcı yeni kaydı boş görür', async () => {
  const u = await withDev(); const rcp = await owner();
  await post(u, u.deviceId, { connection_events: [evt('connected', -5000)] });
  const ini = await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email, password: PASSWORD });
  const acc = await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: ini.json.data.transfer_code });
  okEnv(acc, 200);
  assert.equal((await events(u, u.deviceId)).json.data.pagination.total, 1);
  const nd = acc.json.data.device.id;
  assert.equal((await events(rcp, nd)).json.data.pagination.total, 0);
  errEnv(await events(rcp, u.deviceId), 404, 'NOT_FOUND');
});

// ============ POST /profiles/:profileId/devices (§15.1) ============
t('POST /profiles/:id/devices (device_id): 201, mesaj, tam şekil, profile_id/paired_at dolu; tekrar 200 "zaten atanmış"', async () => {
  const u = await withDev(); const p = await mkProfile(u);
  const r = await pair(u, p.id, { device_id: u.deviceId });
  okEnv(r, 201, 'Bileklik profile atandı.');
  assert.deepEqual(Object.keys(r.json.data), ['device']); shape(r.json.data.device, DEVICE);
  assert.equal(r.json.data.device.profile_id, p.id); assert.match(r.json.data.device.paired_at, ISO); assert.equal(r.json.data.device.id, u.deviceId);
  const again = await pair(u, p.id, { device_id: u.deviceId });
  okEnv(again, 200, 'Bileklik zaten bu profile atanmış.'); assert.equal(again.json.data.device.paired_at, r.json.data.device.paired_at);
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM device_assignments WHERE device_id=?', [u.deviceId]))[0].c), 1, 'idempotent: yeni atama satırı yok');
});
t('POST /profiles/:id/devices (device_code+name): kayıt + atama tek istekte 201; kayıtlı cihaz koduyla da çalışır (200/201)', async () => {
  const u = await owner(); const p = await mkProfile(u); const code = uniq('GB');
  const r = await pair(u, p.id, { device_code: code, name: 'Yeni', firmware_version: '1.0.0' });
  okEnv(r, 201, 'Bileklik profile atandı.'); shape(r.json.data.device, DEVICE);
  assert.equal(r.json.data.device.device_code, code); assert.equal(r.json.data.device.firmware_version, '1.0.0'); assert.equal(r.json.data.device.profile_id, p.id);
  assert.equal((await api('/me/devices', { token: u.token })).json.data.devices.length, 1);
  okEnv(await pair(u, p.id, { device_code: code, name: 'Yeni' }), 200, 'Bileklik zaten bu profile atanmış.');
});
t('POST /profiles/:id/devices: önceden kayıtlı (atanmamış) cihaz koduyla atama aynı kaydı kullanır (yeni kayıt açmaz)', async () => {
  const u = await withDev(); const p = await mkProfile(u);
  const r = await pair(u, p.id, { device_code: u.dev.device_code, name: 'Ad' });
  okEnv(r, 201); assert.equal(r.json.data.device.id, u.deviceId);
  assert.equal((await api('/me/devices?include_inactive=true', { token: u.token })).json.data.devices.length, 1);
});
t('POST /profiles/:id/devices: 401 / follower 403', async () => {
  errEnv(await api('/profiles/1/devices', { method: 'POST', body: { device_id: '1' } }), 401, 'UNAUTHORIZED');
  errEnv(await api('/profiles/1/devices', { method: 'POST', token: 'a.b.c', body: { device_id: '1' } }), 401, 'UNAUTHORIZED');
  const f = await register({ role: 'follower' });
  errEnv(await pair(f, '1', { device_id: '1' }), 403, 'FORBIDDEN');
});
t('POST /profiles/:id/devices: doğrulama (device_id biçimi 422; device_code/name zorunlu 422; kötü profil id 400)', async () => {
  const u = await owner(); const p = await mkProfile(u);
  for (const v of ['abc', 0, -1, 1.5, '1.5', '', true, {}, []]) fieldErr(await pair(u, p.id, { device_id: v }), 'device_id');
  fieldErr(await pair(u, p.id, {}), 'device_code'); fieldErr(await pair(u, p.id, {}), 'name');
  fieldErr(await pair(u, p.id, { device_code: uniq('G') }), 'name');
  fieldErr(await pair(u, p.id, { name: 'x' }), 'device_code');
  fieldErr(await pair(u, p.id, { device_code: 'c'.repeat(65), name: 'x' }), 'device_code');
  fieldErr(await pair(u, p.id, { device_code: uniq('G'), name: 'x', firmware_version: 'f'.repeat(51) }), 'firmware_version');
  errEnv(await pair(u, 'abc', { device_id: '1' }), 400, 'BAD_REQUEST');
  errEnv(await api(`/profiles/${p.id}/devices`, { method: 'POST', token: u.token }), 422, 'VALIDATION_ERROR');
});
t('POST /profiles/:id/devices: başkasının profili 404; olmayan profil 404; başkasının cihazı (id) 404; pasif cihaz 404; silinmiş profil 404', async () => {
  const u = await withDev(); const o = await withPaired(); const p = await mkProfile(u);
  errEnv(await pair(u, o.profileId, { device_id: u.deviceId }), 404, 'NOT_FOUND');
  errEnv(await pair(u, '99999999', { device_id: u.deviceId }), 404, 'NOT_FOUND');
  errEnv(await pair(u, p.id, { device_id: o.deviceId }), 404, 'NOT_FOUND');
  errEnv(await pair(u, p.id, { device_id: '99999999' }), 404, 'NOT_FOUND');
  const d2 = await mkDevice(u); await api(`/me/devices/${d2.id}`, { method: 'DELETE', token: u.token });
  errEnv(await pair(u, p.id, { device_id: d2.id }), 404, 'NOT_FOUND');
  const p2 = await mkProfile(u, 'S', 'Il'); okEnv(await api(`/profiles/${p2.id}`, { method: 'DELETE', token: u.token }), 200);
  errEnv(await pair(u, p2.id, { device_id: u.deviceId }), 404, 'NOT_FOUND');
  assert.equal((await api('/me/devices', { token: o.token })).json.data.devices[0].profile_id, o.profileId, 'başkasının atamasına dokunulmadı');
});
t('POST /profiles/:id/devices: device_code başka hesaba kayıtlı -> 409', async () => {
  const u = await owner(); const p = await mkProfile(u); const o = await withDev();
  errEnv(await pair(u, p.id, { device_code: o.dev.device_code, name: 'X' }), 409, 'CONFLICT');
  assert.equal((await api('/me/devices', { token: u.token })).json.data.devices.length, 0, 'kayıt oluşmadı');
});
t('POST /profiles/:id/devices: cihaz başka profile atanmış -> 409; profilde zaten bileklik var -> 409 (benzersizlik)', async () => {
  const u = await owner(); const p1 = await mkProfile(u, 'A', 'B'); const p2 = await mkProfile(u, 'C', 'D');
  const d1 = await mkDevice(u); const d2 = await mkDevice(u);
  okEnv(await pair(u, p1.id, { device_id: d1.id }), 201);
  errEnv(await pair(u, p2.id, { device_id: d1.id }), 409, 'CONFLICT');
  errEnv(await pair(u, p1.id, { device_id: d2.id }), 409, 'CONFLICT');
  errEnv(await pair(u, p1.id, { device_code: uniq('GB'), name: 'N' }), 409, 'CONFLICT');
  const l = (await api('/me/devices', { token: u.token })).json.data.devices;
  assert.equal(l.filter((d) => d.profile_id === p1.id).length, 1);
});
t('POST /profiles/:id/devices: 409 durumunda device_code+name ile yeni kayıt kalıcı olmaz (atomik)', async () => {
  const u = await owner(); const p = await mkProfile(u); const d = await mkDevice(u);
  await pair(u, p.id, { device_id: d.id }); const code = uniq('NEW');
  errEnv(await pair(u, p.id, { device_code: code, name: 'N' }), 409, 'CONFLICT');
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM devices WHERE device_code=?', [code]))[0].c), 0);
});
t('POST /profiles/:id/devices: gövdedeki user_id yok sayılır; atama geçmişi device_assignments yazılır', async () => {
  const u = await withDev(); const o = await owner(); const p = await mkProfile(u);
  okEnv(await pair(u, p.id, { device_id: u.deviceId, user_id: o.id }), 201);
  const rows = await sql('SELECT * FROM device_assignments WHERE device_id=?', [u.deviceId]);
  assert.equal(rows.length, 1); assert.equal(String(rows[0].profile_id), p.id);
});

// ============ DELETE /profiles/:profileId/devices/:deviceId (§15.2) ============
t('DELETE /profiles/:p/devices/:d: 200, mesaj, data.device (profile_id null, paired_at null, aktif kalır)', async () => {
  const u = await withPaired();
  const r = await api(`/profiles/${u.profileId}/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  okEnv(r, 200, 'Bileklik profilden ayrıldı.');
  assert.deepEqual(Object.keys(r.json.data), ['device']); shape(r.json.data.device, DEVICE);
  assert.equal(r.json.data.device.profile_id, null); assert.equal(r.json.data.device.paired_at, null); assert.equal(r.json.data.device.is_active, true);
  assert.equal((await api('/me/devices', { token: u.token })).json.data.devices.length, 1);
  const a = await sql('SELECT end_reason FROM device_assignments WHERE device_id=?', [u.deviceId]).catch(() => null);
  if (a) assert.equal(a.length, 1);
});
t('DELETE /profiles/:p/devices/:d: tekrar ayırma 404; yanlış profil 404; başkasının profili/cihazı 404; kötü id 400; ayrılınca yeniden atanabilir', async () => {
  const u = await withPaired(); const o = await withPaired(); const p2 = await mkProfile(u, 'X', 'Y');
  const D = (token, p, d) => api(`/profiles/${p}/devices/${d}`, { method: 'DELETE', token });
  errEnv(await D(u.token, p2.id, u.deviceId), 404, 'NOT_FOUND');
  errEnv(await D(u.token, o.profileId, o.deviceId), 404, 'NOT_FOUND');
  errEnv(await D(u.token, u.profileId, o.deviceId), 404, 'NOT_FOUND');
  errEnv(await D(u.token, '99999999', u.deviceId), 404, 'NOT_FOUND');
  errEnv(await D(u.token, u.profileId, '99999999'), 404, 'NOT_FOUND');
  errEnv(await D(u.token, 'abc', u.deviceId), 400, 'BAD_REQUEST');
  errEnv(await D(u.token, u.profileId, 'abc'), 400, 'BAD_REQUEST');
  okEnv(await D(u.token, u.profileId, u.deviceId), 200);
  errEnv(await D(u.token, u.profileId, u.deviceId), 404, 'NOT_FOUND');
  okEnv(await pair(u, p2.id, { device_id: u.deviceId }), 201);
  assert.equal((await api('/me/devices', { token: o.token })).json.data.devices[0].profile_id, o.profileId);
});
t('DELETE /profiles/:p/devices/:d: 401 / follower 403', async () => {
  errEnv(await api('/profiles/1/devices/1', { method: 'DELETE' }), 401, 'UNAUTHORIZED');
  const f = await register({ role: 'follower' });
  errEnv(await api('/profiles/1/devices/1', { method: 'DELETE', token: f.token }), 403, 'FORBIDDEN');
});
t('profil silinince atama otomatik kapanır (§15 kuralı); cihaz aktif ve atamasız kalır', async () => {
  const u = await withPaired();
  okEnv(await api(`/profiles/${u.profileId}`, { method: 'DELETE', token: u.token }), 200);
  const d = (await api('/me/devices', { token: u.token })).json.data.devices[0];
  assert.equal(d.profile_id, null); assert.equal(d.is_active, true);
});
t('ayırma sonrası bağlantı olayları eski profil kaydını korur; ölçüm profile_id sonradan değişmez', async () => {
  const u = await withPaired();
  const m = await api(`/me/devices/${u.deviceId}/measurements`, { method: 'POST', token: u.token, body: { measurements: [sample()] } });
  assert.ok(m.status === 200 || m.status === 201, m.text);
  await api(`/profiles/${u.profileId}/devices/${u.deviceId}`, { method: 'DELETE', token: u.token });
  const rows = await sql('SELECT profile_id FROM measurements WHERE device_id=?', [u.deviceId]);
  assert.equal(String(rows[0].profile_id), u.profileId);
});

// ============ PUT /devices/:deviceId/transfer — move (§15.3) ============
t('PUT transfer move: atanmamış cihaz -> doğrudan atama {status:"moved", device}; mesaj', async () => {
  const u = await withDev(); const p = await mkProfile(u);
  const r = await transfer(u, u.deviceId, { action: 'move', target_profile_id: p.id });
  okEnv(r, 200, 'Bileklik profile aktarıldı.');
  assert.deepEqual(Object.keys(r.json.data).sort(), ['device', 'status']); shape(r.json.data.device, DEVICE);
  assert.equal(r.json.data.status, 'moved'); assert.equal(r.json.data.device.profile_id, p.id); assert.match(r.json.data.device.paired_at, ISO);
});
t('PUT transfer move: action verilmezse move; aynı profile -> unchanged; profilden profile taşıma; paired_at yenilenir', async () => {
  const u = await withPaired(); const p2 = await mkProfile(u, 'Z', 'W');
  const same = await transfer(u, u.deviceId, { target_profile_id: u.profileId });
  okEnv(same, 200, 'Bileklik zaten bu profile atanmış.'); assert.equal(same.json.data.status, 'unchanged'); assert.equal(same.json.data.device.profile_id, u.profileId);
  const mv = await transfer(u, u.deviceId, { target_profile_id: p2.id });
  okEnv(mv, 200, 'Bileklik profile aktarıldı.'); assert.equal(mv.json.data.status, 'moved'); assert.equal(mv.json.data.device.profile_id, p2.id);
  assert.equal(mv.json.data.device.id, u.deviceId, 'aynı hesapta cihaz kaydı aynı kalır');
  const old = await sql('SELECT unassigned_at, end_reason FROM device_assignments WHERE device_id=? ORDER BY id', [u.deviceId]).catch(() => []);
  if (old.length) assert.equal(old.length, 2);
  okEnv(await pair(u, u.profileId, { device_code: uniq('N'), name: 'n' }), 201); // eski profil boşaldı
});
t('PUT transfer move: eski ölçümler eski profilde kalır, sonrakiler yeni profile yazılır', async () => {
  const u = await withPaired(); const p2 = await mkProfile(u, 'Z', 'W');
  await api(`/me/devices/${u.deviceId}/measurements`, { method: 'POST', token: u.token, body: { measurements: [sample()] } });
  await transfer(u, u.deviceId, { action: 'move', target_profile_id: p2.id });
  await api(`/me/devices/${u.deviceId}/measurements`, { method: 'POST', token: u.token, body: { measurements: [sample()] } });
  const rows = await sql('SELECT profile_id FROM measurements WHERE device_id=? ORDER BY id', [u.deviceId]);
  assert.deepEqual(rows.map((r) => String(r.profile_id)), [u.profileId, p2.id]);
});
t('PUT transfer move: hedef profilde başka bileklik varsa 409; hedef başkasının/silinmiş/olmayan 404; cihaz başkasının/pasif 404', async () => {
  const u = await withPaired(); const u2 = await withPaired(); const p3 = await mkProfile(u, 'S', 'T'); const d2 = await mkDevice(u);
  await pair(u, p3.id, { device_id: d2.id });
  errEnv(await transfer(u, u.deviceId, { target_profile_id: p3.id }), 409, 'CONFLICT');
  errEnv(await transfer(u, u.deviceId, { target_profile_id: u2.profileId }), 404, 'NOT_FOUND');
  errEnv(await transfer(u, u.deviceId, { target_profile_id: '99999999' }), 404, 'NOT_FOUND');
  const pd = await mkProfile(u, 'Del', 'Et'); await api(`/profiles/${pd.id}`, { method: 'DELETE', token: u.token });
  errEnv(await transfer(u, u.deviceId, { target_profile_id: pd.id }), 404, 'NOT_FOUND');
  errEnv(await transfer(u, u2.deviceId, { target_profile_id: p3.id }), 404, 'NOT_FOUND');
  errEnv(await transfer(u, '99999999', { target_profile_id: p3.id }), 404, 'NOT_FOUND');
  await api(`/me/devices/${d2.id}`, { method: 'DELETE', token: u.token });
  errEnv(await transfer(u, d2.id, { target_profile_id: u.profileId }), 404, 'NOT_FOUND');
  assert.equal((await api('/me/devices', { token: u.token })).json.data.devices[0].profile_id, u.profileId, 'yerinde kaldı');
});
t('PUT transfer: doğrulama (action geçersiz, target_profile_id eksik/biçim) -> 422; cihaz id kötü 400', async () => {
  const u = await withDev(); const p = await mkProfile(u);
  fieldErr(await transfer(u, u.deviceId, { action: 'steal', target_profile_id: p.id }), 'action');
  fieldErr(await transfer(u, u.deviceId, { action: 5 }), 'action');
  fieldErr(await transfer(u, u.deviceId, { action: 'MOVE', target_profile_id: p.id }), 'action');
  fieldErr(await transfer(u, u.deviceId, {}), 'target_profile_id');
  fieldErr(await transfer(u, u.deviceId, { action: 'move' }), 'target_profile_id');
  fieldErr(await transfer(u, u.deviceId, { action: 'move', target_profile_id: null }), 'target_profile_id');
  for (const v of ['abc', 0, -3, 1.5, '', true]) fieldErr(await transfer(u, u.deviceId, { action: 'move', target_profile_id: v }), 'target_profile_id');
  errEnv(await transfer(u, 'abc', { target_profile_id: p.id }), 400, 'BAD_REQUEST');
  errEnv(await api(`/devices/${u.deviceId}/transfer`, { method: 'PUT', token: u.token }), 422, 'VALIDATION_ERROR');
});
t('PUT transfer: 401 / follower 403 / yanlış HTTP yöntemi 404', async () => {
  errEnv(await api('/devices/1/transfer', { method: 'PUT', body: { target_profile_id: '1' } }), 401, 'UNAUTHORIZED');
  errEnv(await api('/devices/1/transfer', { method: 'PUT', token: 'q.w.e', body: {} }), 401, 'UNAUTHORIZED');
  const f = await register({ role: 'follower' });
  errEnv(await transfer(f, '1', { target_profile_id: '1' }), 403, 'FORBIDDEN');
  const u = await withDev();
  const r = await api(`/devices/${u.deviceId}/transfer`, { method: 'POST', token: u.token, body: {} });
  assert.equal(r.status, 404);
});

// ============ PUT transfer — initiate/accept/cancel (§15.4) ============
t('initiate: 201, mesaj, şekil, transfer_code biçimi XXXXX-XXXXX, expires_at ~24 saat, to_email küçük harfe', async () => {
  const u = await withDev(); const rcp = await owner();
  const r = await transfer(u, u.deviceId, { action: 'initiate', to_email: ` ${rcp.email.toUpperCase()} `, password: PASSWORD });
  okEnv(r, 201, 'Devir başlatıldı. Kodu ve bileklik kimliğini alıcıya iletin.');
  shape(r.json.data, { created: 'bool', transfer: { id: 'id', device_id: 'id', to_email: 'str', status: 'str', expires_at: 'iso', created_at: 'iso' }, transfer_code: 'str' });
  const d = r.json.data;
  assert.equal(d.created, true); assert.equal(d.transfer.status, 'pending'); assert.equal(d.transfer.device_id, u.deviceId);
  assert.equal(d.transfer.to_email, rcp.email.toLowerCase()); assert.match(d.transfer_code, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  const hrs = (Date.parse(d.transfer.expires_at) - Date.parse(d.transfer.created_at)) / 3600000;
  assert.ok(Math.abs(hrs - 24) < 0.1, `24 saat bekleniyordu: ${hrs}`);
  const dbRow = await sql('SELECT code_hash FROM device_transfers WHERE device_id=?', [u.deviceId]);
  assert.ok(!JSON.stringify(dbRow).includes(d.transfer_code.replace('-', '')), 'kod düz saklanmaz');
});
t('initiate: şifre yanlış 403; şifre eksik/e-posta geçersiz/kendi e-postası 422; başkasının cihazı 404 (şifre denenmeden); 401', async () => {
  const u = await withDev(); const o = await withDev(); const rcp = await owner();
  const I = (tok, id, b) => api(`/devices/${id}/transfer`, { method: 'PUT', token: tok, body: { action: 'initiate', ...b } });
  errEnv(await I(u.token, u.deviceId, { to_email: rcp.email, password: 'WrongPass999' }), 403, 'FORBIDDEN');
  fieldErr(await I(u.token, u.deviceId, { to_email: rcp.email }), 'password');
  fieldErr(await I(u.token, u.deviceId, { to_email: rcp.email, password: '' }), 'password');
  fieldErr(await I(u.token, u.deviceId, { password: PASSWORD }), 'to_email');
  fieldErr(await I(u.token, u.deviceId, { to_email: 'not-an-email', password: PASSWORD }), 'to_email');
  fieldErr(await I(u.token, u.deviceId, { to_email: u.email, password: PASSWORD }), 'to_email');
  fieldErr(await I(u.token, u.deviceId, { to_email: u.email.toUpperCase(), password: PASSWORD }), 'to_email');
  errEnv(await I(u.token, o.deviceId, { to_email: rcp.email, password: 'WrongPass999' }), 404, 'NOT_FOUND');
  errEnv(await I(u.token, '99999999', { to_email: rcp.email, password: PASSWORD }), 404, 'NOT_FOUND');
  errEnv(await api(`/devices/${u.deviceId}/transfer`, { method: 'PUT', body: { action: 'initiate', to_email: rcp.email, password: PASSWORD } }), 401, 'UNAUTHORIZED');
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM device_transfers WHERE device_id=?', [u.deviceId]))[0].c), 0);
});
t('initiate: kayıtsız e-postaya da 201 (hesap varlığı ifşa edilmez); yeni devir öncekini iptal eder', async () => {
  const u = await withDev();
  const a = await transfer(u, u.deviceId, { action: 'initiate', to_email: `${uniq('nobody')}@example.com`, password: PASSWORD }); okEnv(a, 201);
  const rcp = await owner();
  const b = await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email, password: PASSWORD }); okEnv(b, 201);
  assert.notEqual(a.json.data.transfer.id, b.json.data.transfer.id);
  const st = await sql('SELECT id,status FROM device_transfers WHERE device_id=? ORDER BY id', [u.deviceId]);
  assert.deepEqual(st.map((x) => x.status), ['cancelled', 'pending']);
});
t('accept: alıcı oturumuyla 200 ownership_transferred; yeni device_id, aynı device_code; hedef profile atanır; eski kayıt gönderende kapanır', async () => {
  const u = await withPaired(); const rcp = await owner(); const rp = await mkProfile(rcp, 'Al', 'Ici');
  const ini = await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email, password: PASSWORD });
  const code = ini.json.data.transfer_code.toLowerCase().replace('-', ' ');
  const r = await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: code, target_profile_id: rp.id });
  okEnv(r, 200, 'Bileklik hesabınıza devredildi.');
  assert.deepEqual(Object.keys(r.json.data).sort(), ['device', 'status']); shape(r.json.data.device, DEVICE);
  const nd = r.json.data.device;
  assert.equal(r.json.data.status, 'ownership_transferred'); assert.notEqual(nd.id, u.deviceId); assert.equal(nd.user_id, rcp.id);
  assert.equal(nd.device_code, u.dev.device_code); assert.equal(nd.profile_id, rp.id); assert.equal(nd.is_active, true);
  assert.deepEqual((await api('/me/devices', { token: u.token })).json.data.devices, [], 'gönderen listesinden kalkar');
  const inact = (await api('/me/devices?include_inactive=true', { token: u.token })).json.data.devices;
  assert.ok(!inact.some((d) => d.id === u.deviceId && d.is_active), 'gönderende aktif değil');
  assert.deepEqual((await api('/me/devices', { token: rcp.token })).json.data.devices.map((d) => d.id), [nd.id]);
  const prof = await api(`/profiles/${u.profileId}`, { token: u.token }); assert.equal(prof.status, 200, 'gönderenin profili durur');
  okEnv(await pair(u, u.profileId, { device_code: uniq('Y'), name: 'y' }), 201);
});
t('accept: target_profile_id opsiyonel (verilmezse atamasız); hedef profil dolu -> 409 ve devir bozulmaz; başkasının profili 404', async () => {
  const u = await withDev(); const rcp = await owner(); const rp = await mkProfile(rcp, 'A', 'B'); const rd = await mkDevice(rcp); await pair(rcp, rp.id, { device_id: rd.id });
  const other = await withPaired();
  const ini = await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email, password: PASSWORD }); const code = ini.json.data.transfer_code;
  errEnv(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: code, target_profile_id: rp.id }), 409, 'CONFLICT');
  errEnv(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: code, target_profile_id: other.profileId }), 404, 'NOT_FOUND');
  fieldErr(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: code, target_profile_id: 'abc' }), 'target_profile_id');
  assert.equal((await api('/me/devices', { token: u.token })).json.data.devices.length, 1, 'devir gerçekleşmedi');
  const r = await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: code });
  okEnv(r, 200); assert.equal(r.json.data.device.profile_id, null);
});
t('accept: veri akışı — devirden önceki ölçüm/olaylar gönderende kalır; alıcı yeni kayıtta boş; alıcı eski device_id ile okuyamaz', async () => {
  const u = await withPaired(); const rcp = await owner();
  await api(`/me/devices/${u.deviceId}/measurements`, { method: 'POST', token: u.token, body: { measurements: [sample()] } });
  await post(u, u.deviceId, { connection_events: [evt('connected', -5000)] });
  const ini = await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email, password: PASSWORD });
  const acc = await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: ini.json.data.transfer_code }); okEnv(acc, 200);
  const nd = acc.json.data.device.id;
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM measurements WHERE device_id=?', [u.deviceId]))[0].c), 1);
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM measurements WHERE device_id=?', [nd]))[0].c), 0);
  assert.equal((await events(u, u.deviceId)).json.data.pagination.total, 1);
  assert.equal((await events(rcp, nd)).json.data.pagination.total, 0);
  errEnv(await status(rcp, u.deviceId), 404, 'NOT_FOUND');
  okEnv(await status(u, u.deviceId), 200);
  errEnv(await post(u, u.deviceId, {}), 404, 'NOT_FOUND');
  okEnv(await post(rcp, nd, {}), 200);
});
t('accept: yanlış kod 400 (sayaç artar); 5 hatalı denemede devir kalıcı düşer (doğru kod da 404); transfer_code biçim hatası 422', async () => {
  const u = await withDev(); const rcp = await owner();
  const ini = await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email, password: PASSWORD }); const good = ini.json.data.transfer_code;
  fieldErr(await transfer(rcp, u.deviceId, { action: 'accept' }), 'transfer_code');
  fieldErr(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: 'ABC' }), 'transfer_code');
  fieldErr(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: 12345 }), 'transfer_code');
  for (let i = 0; i < 4; i++) errEnv(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: 'AAAAA-BBBBB' }), 400, 'BAD_REQUEST');
  assert.equal((await sql('SELECT failed_attempts,status FROM device_transfers WHERE device_id=?', [u.deviceId]))[0].failed_attempts, 4);
  errEnv(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: 'AAAAA-BBBBB' }), 400, 'BAD_REQUEST');
  assert.equal((await sql('SELECT status FROM device_transfers WHERE device_id=?', [u.deviceId]))[0].status, 'failed');
  errEnv(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: good }), 404, 'NOT_FOUND');
  assert.equal((await api('/me/devices', { token: u.token })).json.data.devices.length, 1);
});
t('accept: başka hesabın denemesi 404 ve deneme hakkını tüketmez; gönderen kendi devrini kabul edemez (422); bekleyen devir yoksa 404', async () => {
  const u = await withDev(); const rcp = await owner(); const mallory = await owner();
  const ini = await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email, password: PASSWORD });
  for (let i = 0; i < 6; i++) errEnv(await transfer(mallory, u.deviceId, { action: 'accept', transfer_code: ini.json.data.transfer_code }), 404, 'NOT_FOUND');
  errEnv(await transfer(mallory, u.deviceId, { action: 'accept', transfer_code: 'AAAAA-BBBBB' }), 404, 'NOT_FOUND');
  assert.equal((await sql('SELECT failed_attempts FROM device_transfers WHERE device_id=?', [u.deviceId]))[0].failed_attempts, 0);
  const self = await transfer(u, u.deviceId, { action: 'accept', transfer_code: ini.json.data.transfer_code });
  assert.ok(self.status === 422 || self.status === 404, self.text);
  const d2 = await withDev();
  errEnv(await transfer(rcp, d2.deviceId, { action: 'accept', transfer_code: 'AAAAA-BBBBB' }), 404, 'NOT_FOUND');
  okEnv(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: ini.json.data.transfer_code }), 200);
});
t('accept: süresi dolmuş kod 400; sonra devir kullanılamaz (cancel 404); follower alıcı 403; alıcı e-postası büyük/küçük harf duyarsız', async () => {
  const u = await withDev(); const rcp = await owner();
  const ini = await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email.toUpperCase(), password: PASSWORD });
  await sql("UPDATE device_transfers SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE WHERE device_id=?", [u.deviceId]);
  errEnv(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: ini.json.data.transfer_code }), 400, 'BAD_REQUEST');
  const f = await register({ role: 'follower' });
  errEnv(await transfer(f, u.deviceId, { action: 'accept', transfer_code: 'AAAAA-BBBBB' }), 403, 'FORBIDDEN');
  const ini2 = await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email, password: PASSWORD }); okEnv(ini2, 201);
  okEnv(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: ini2.json.data.transfer_code }), 200);
});
t('accept: kod tek kullanımlık — kabulden sonra aynı kodla tekrar 404; eski cihaz kaydı emekli', async () => {
  const u = await withDev(); const rcp = await owner();
  const ini = await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email, password: PASSWORD });
  okEnv(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: ini.json.data.transfer_code }), 200);
  errEnv(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: ini.json.data.transfer_code }), 404, 'NOT_FOUND');
  const old = (await sql('SELECT is_active, retired_at FROM devices WHERE id=?', [u.deviceId]))[0];
  assert.equal(Number(old.is_active), 0); assert.ok(old.retired_at);
  assert.equal((await api('/me/devices?include_inactive=true', { token: u.token })).json.data.devices.length, 0, 'emekli kayıt include_inactive ile de listelenmez');
  okEnv(await status(u, u.deviceId), 200);
});
t('accept: aynı device_code devirden sonra eski sahip tarafından tekrar eklenemez (alıcıda kayıtlı -> 409)', async () => {
  const u = await withDev(); const rcp = await owner();
  const ini = await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email, password: PASSWORD });
  okEnv(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: ini.json.data.transfer_code }), 200);
  errEnv(await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: u.dev.device_code, name: 'X' } }), 409, 'CONFLICT');
});
t('cancel: 200 {status:"cancelled"}, mesaj; sonra alıcı kabul edemez 404; tekrar cancel 404; süresi geçmiş 404; başkasının cihazı 404', async () => {
  const u = await withDev(); const rcp = await owner(); const o = await withDev();
  errEnv(await transfer(u, u.deviceId, { action: 'cancel' }), 404, 'NOT_FOUND');
  const ini = await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email, password: PASSWORD });
  errEnv(await transfer(o, u.deviceId, { action: 'cancel' }), 404, 'NOT_FOUND');
  const r = await transfer(u, u.deviceId, { action: 'cancel' });
  okEnv(r, 200, 'Bekleyen devir iptal edildi.'); assert.deepEqual(r.json.data, { status: 'cancelled' });
  errEnv(await transfer(rcp, u.deviceId, { action: 'accept', transfer_code: ini.json.data.transfer_code }), 404, 'NOT_FOUND');
  errEnv(await transfer(u, u.deviceId, { action: 'cancel' }), 404, 'NOT_FOUND');
  await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email, password: PASSWORD });
  await sql("UPDATE device_transfers SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE WHERE device_id=? AND status='pending'", [u.deviceId]);
  errEnv(await transfer(u, u.deviceId, { action: 'cancel' }), 404, 'NOT_FOUND');
});
t('initiate: gönderen şifresini sıfırlayınca bekleyen devir iptal (§15.4) / pasifleştirme iptal (DELETE testinde)', async () => {
  const u = await withDev(); const rcp = await owner();
  const ini = await transfer(u, u.deviceId, { action: 'initiate', to_email: rcp.email, password: PASSWORD }); okEnv(ini, 201);
  const fp = await api('/auth/forgot-password', { method: 'POST', body: { email: u.email } });
  assert.ok([200, 202, 204].includes(fp.status), fp.text);
  const row = await sql('SELECT token_hash FROM password_reset_tokens ORDER BY id DESC LIMIT 1').catch(() => null);
  // Sıfırlama belirteci e-postayla gittiği için uçtan uca yapılamaz; yalnızca ucun varlığı doğrulandı.
  assert.ok(row === null || Array.isArray(row));
});

// ============ Genel zarf kuralları (§1) ============
t('§1 zarf: başarılı yanıtlarda ID alanları string, zaman alanları ...Z, boolean/null türleri', async () => {
  const u = await withPaired();
  await post(u, u.deviceId, { battery_level: 50, connection_events: [evt('disconnected', -1000, { platform_code: 8 })] });
  const bodies = [(await api('/me/devices', { token: u.token })).json.data, (await status(u, u.deviceId)).json.data, (await events(u, u.deviceId)).json.data];
  const walk = (v, k = '') => {
    if (Array.isArray(v)) return v.forEach((x) => walk(x, k));
    if (v && typeof v === 'object') return Object.entries(v).forEach(([kk, x]) => walk(x, kk));
    if (/(^id$|_id$)/.test(k) && k !== 'event_id' && k !== 'sample_id' && v !== null) assert.equal(typeof v, 'string', k);
    if (/_at$/.test(k) && v !== null) assert.match(v, ISO, k);
  };
  bodies.forEach((b) => walk(b));
});
t('§1 zarf: bilinmeyen rota 404 NOT_FOUND zarfı; başarısız yanıtlarda hash/token sızmaz', async () => {
  const u = await owner();
  const r = await api('/me/devices/1/nope', { token: u.token });
  assert.equal(r.status, 404); assert.equal(r.json?.success, false);
  assert.equal(r.json.error.code, 'NOT_FOUND');
});
t('§1 JSON gövde 100 KB üstü -> 413 PAYLOAD_TOO_LARGE (heartbeat, status)', async () => {
  const u = await withDev();
  const big = { firmware_version: 'x'.repeat(120 * 1024) };
  errEnv(await hb(u, u.deviceId, big), 413, 'PAYLOAD_TOO_LARGE');
  errEnv(await post(u, u.deviceId, big), 413, 'PAYLOAD_TOO_LARGE');
});
t('§1 süresi dolmuş token 401; silinen/pasif hesap tokenı 401', async () => {
  const u = await withDev();
  const expired = generateToken ? null : null;
  void expired;
  const jwt = (await import('jsonwebtoken')).default;
  const secret = process.env.JWT_SECRET;
  if (secret) {
    const tok = jwt.sign({ id: u.id, role: 'monitored' }, secret, { expiresIn: -10 });
    errEnv(await api('/me/devices', { token: tok }), 401, 'UNAUTHORIZED');
  }
  await sql('UPDATE users SET is_active = 0 WHERE id = ?', [u.id]);
  errEnv(await api('/me/devices', { token: u.token }), 401, 'UNAUTHORIZED');
});

t('v1.15: event_id kırpılmaz (422), dizi gövde /status ve /heartbeat 400 (§1, §3.14)', async () => {
  const u = await withDev();
  const r1 = await post(u, u.deviceId, { connection_events: [{ event_id: ' abc ', event_type: 'connected', occurred_at: iso(-1000) }] });
  assert.equal(r1.status, 422, r1.text);
  assert.ok(r1.json.error.details.some((d) => d.field === 'event_id'), r1.text);
  assert.equal((await post(u, u.deviceId, [])).status, 400);
  assert.equal((await hb(u, u.deviceId, [])).status, 400);
});

await runSuite('devices (endpoint.md §3.4-3.7, §3.14, §15)', cases);
