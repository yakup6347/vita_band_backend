// Cihaz ekleme/listeleme/pasifleştirme/heartbeat (endpoint.md §3.4-3.7) ve eşleştirme (§15.1-15.3).
import assert from 'node:assert/strict';
import { runSuite, ownerWithDevice, sample, iso } from '../harness.mjs';
import { api, mkProfile, mkDevice, pair, register, sql, uniq, listDevices, transfer } from './fixtures.mjs';

const cases = [];
const t = (n, f) => cases.push([n, f]);
const addDev = (u, body) => api('/me/devices', { method: 'POST', token: u.token, body });

t('cihaz ekleme: yanıt şekli, varsayılanlar, connection nesnesi', async () => {
  const u = await register();
  const r = await addDev(u, { device_code: 'GB-' + uniq('fx'), name: 'Ülgen', firmware_version: '1.0.0' });
  assert.equal(r.status, 201);
  const d = r.json.data.device;
  assert.deepEqual(Object.keys(d).sort(), ['active_activity_code', 'applied_config_version', 'battery_level', 'connection', 'created_at', 'device_code', 'firmware_version', 'id', 'is_active', 'is_connected', 'last_seen_at', 'name', 'paired_at', 'profile_id', 'updated_at', 'user_id'].sort());
  assert.deepEqual(d.connection, { ble_status: 'unknown', ble_state_changed_at: null, last_ble_connected_at: null, last_ble_disconnected_at: null, last_disconnect_reason: null, last_disconnect_unexpected: null, transfer_status: 'none', last_data_received_at: null, last_status_at: null });
  assert.equal(d.is_active, true); assert.equal(d.is_connected, false); assert.equal(d.profile_id, null); assert.equal(d.paired_at, null);
  assert.equal(d.user_id, u.id); assert.equal(d.firmware_version, '1.0.0');
});

t('device_code/name doğrulama: 64/65, boş, boşluk kırpma, tür, eksik alan', async () => {
  const u = await register();
  assert.equal((await addDev(u, { device_code: (uniq('L') + 'C'.repeat(64)).slice(0, 64), name: 'x' })).status, 201);
  assert.equal((await addDev(u, { device_code: 'C'.repeat(65), name: 'x' })).status, 422);
  assert.equal((await addDev(u, { device_code: '', name: 'x' })).status, 422);
  assert.equal((await addDev(u, { device_code: '   ', name: 'x' })).status, 422);
  assert.equal((await addDev(u, { device_code: 12345, name: 'x' })).status, 422);
  assert.equal((await addDev(u, { device_code: uniq('GB') })).status, 422);
  assert.equal((await addDev(u, { name: 'x' })).status, 422);
  assert.equal((await addDev(u, { device_code: uniq('GB'), name: 'n'.repeat(101) })).status, 422);
  assert.equal((await addDev(u, { device_code: uniq('GB'), name: 'x', firmware_version: 'f'.repeat(51) })).status, 422);
  const trimmed = await addDev(u, { device_code: `  ${uniq('GB')}  `, name: '  Ad  ' });
  assert.equal(trimmed.status, 201);
  assert.ok(!/^\s|\s$/.test(trimmed.json.data.device.device_code)); assert.equal(trimmed.json.data.device.name, 'Ad');
});

t('device_code benzersiz: aynı hesapta tekrar 409, başka hesapta 409 (aktif ve pasif)', async () => {
  const a = await register(); const b = await register();
  const code = uniq('GB');
  await addDev(a, { device_code: code, name: 'x' });
  const same = await addDev(a, { device_code: code, name: 'x' });
  assert.equal(same.status, 409); assert.equal(same.json.error.code, 'CONFLICT');
  assert.equal((await addDev(b, { device_code: code, name: 'x' })).status, 409);
  const id = (await listDevices(a))[0].id;
  await api(`/me/devices/${id}`, { method: 'DELETE', token: a.token });
  assert.equal((await addDev(b, { device_code: code, name: 'x' })).status, 409, 'başkasının pasif kaydı da 409');
  // 409 yanıtı başka hesabın varlığını sızdırmaz: ayrıntı içermez
  const r = await addDev(b, { device_code: code, name: 'x' });
  assert.ok(!JSON.stringify(r.json).includes(a.email));
});

t('eşzamanlı aynı device_code: tam 1 başarı', async () => {
  const code = uniq('GB');
  const us = []; for (let i = 0; i < 4; i++) us.push(await register()); // eşzamanlı register auth tarafında deadlock/409 veriyor (rapora bkz.)
  const rs = await Promise.all(us.map((u) => addDev(u, { device_code: code, name: 'x' })));
  assert.equal(rs.filter((r) => r.status === 201).length, 1, rs.map((r) => r.status).join());
  assert.equal(rs.filter((r) => r.status === 409).length, 3);
  const aynıHesap = await register();
  const code2 = uniq('GB');
  const rs2 = await Promise.all(Array.from({ length: 5 }, () => addDev(aynıHesap, { device_code: code2, name: 'x' })));
  assert.equal(rs2.filter((r) => r.status === 201).length, 1, rs2.map((r) => r.status).join());
  assert.equal(Number((await sql('SELECT COUNT(*) n FROM devices WHERE device_code=?', [code2]))[0].n), 1);
});

t('device_code büyük/küçük harf: farklı yazım ayrı cihaz mı? (belirsiz - kayıt)', async () => {
  const a = await register(); const b = await register();
  const code = 'GB-Abc-' + uniq('x');
  assert.equal((await addDev(a, { device_code: code, name: 'x' })).status, 201);
  const other = await addDev(b, { device_code: code.toLowerCase(), name: 'x' });
  // Sözleşme "benzersiz" der; harf duyarlılığı belirtmez. Çakışma (409) kabul edilebilir, 201 de; 500 olmamalı.
  assert.ok([201, 409].includes(other.status), String(other.status));
});

t('liste: yalnız aktif; include_inactive=true pasifleri de getirir; başkasının cihazı yok', async () => {
  const a = await register(); const b = await register();
  const d1 = await mkDevice(a); const d2 = await mkDevice(a); await mkDevice(b);
  await api(`/me/devices/${d2.id}`, { method: 'DELETE', token: a.token });
  assert.deepEqual((await listDevices(a)).map((d) => d.id), [d1.id]);
  const all = await listDevices(a, '?include_inactive=true');
  assert.deepEqual(all.map((d) => d.id).sort(), [d1.id, d2.id].sort());
  assert.equal(all.find((d) => d.id === d2.id).is_active, false);
  assert.deepEqual((await listDevices(a, '?include_inactive=false')).map((d) => d.id), [d1.id]);
  assert.equal((await api('/me/devices', { token: a.token })).json.data.devices.every((d) => d.user_id === a.id), true);
});

t('pasifleştirme: yanıt şekli, kayıt silinmez, ikinci DELETE 404, başkasının cihazı 404, geçersiz id 400', async () => {
  const a = await register(); const b = await register();
  const d = await mkDevice(a);
  assert.equal((await api(`/me/devices/${d.id}`, { method: 'DELETE', token: b.token })).status, 404);
  assert.equal((await api(`/me/devices/abc`, { method: 'DELETE', token: a.token })).status, 400);
  assert.equal((await api(`/me/devices/${d.id}`, { method: 'DELETE' })).status, 401);
  const r = await api(`/me/devices/${d.id}`, { method: 'DELETE', token: a.token });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json.data).sort(), ['created_at', 'id', 'is_active', 'updated_at']);
  assert.equal(r.json.data.is_active, false);
  assert.equal(Number((await sql('SELECT COUNT(*) n FROM devices WHERE id=?', [d.id]))[0].n), 1);
  assert.equal((await api(`/me/devices/${d.id}`, { method: 'DELETE', token: a.token })).status, 404);
});

t('pasif cihaza heartbeat/status/ölçüm/olay 404; GET status ve connection-events okunabilir', async () => {
  const o = await ownerWithDevice();
  await api(`/me/devices/${o.deviceId}`, { method: 'DELETE', token: o.token });
  const t1 = (path, body) => api(`/me/devices/${o.deviceId}${path}`, { method: 'POST', token: o.token, body });
  assert.equal((await t1('/heartbeat', {})).status, 404);
  assert.equal((await t1('/status', {})).status, 404);
  assert.equal((await t1('/measurements', { measurements: [sample()] })).status, 404);
  assert.equal((await t1('/events', { event_key: uniq('k'), event_type: 'manual_sos', detected_at: iso(-1000), activity_code: 'slow_walk' })).status, 404);
  assert.equal((await api(`/me/devices/${o.deviceId}/status`, { token: o.token })).status, 200);
  assert.equal((await api(`/me/devices/${o.deviceId}/connection-events`, { token: o.token })).status, 200);
});

t('pasifleştirme eşleşmeyi kapatır; profil boşalır; geçmiş device_deactivated; profile yeni bileklik atanabilir', async () => {
  const o = await ownerWithDevice();
  await api(`/me/devices/${o.deviceId}`, { method: 'DELETE', token: o.token });
  const d = (await listDevices(o, '?include_inactive=true')).find((x) => x.id === o.deviceId);
  assert.equal(d.profile_id, null); assert.equal(d.paired_at, null);
  const a = await sql('SELECT unassign_reason FROM device_assignments WHERE device_id=?', [o.deviceId]);
  assert.equal(a[0].unassign_reason, 'device_deactivated');
  const d2 = await mkDevice(o);
  assert.equal((await pair(o, o.profileId, { device_id: d2.id })).status, 201);
});

t('yeniden aktifleştirme: aynı device_code aynı id ile 200, ad güncellenir, profil boş, is_active true', async () => {
  const a = await register();
  const code = uniq('GB');
  const d = await addDev(a, { device_code: code, name: 'Eski', firmware_version: '1.0.0' });
  const id = d.json.data.device.id;
  await api(`/me/devices/${id}`, { method: 'DELETE', token: a.token });
  const r = await addDev(a, { device_code: code, name: 'Yeni Ad' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.device.id, id);
  assert.equal(r.json.data.device.name, 'Yeni Ad');
  assert.equal(r.json.data.device.is_active, true);
  assert.equal(r.json.data.device.firmware_version, '1.0.0', 'gönderilmeyen firmware korunur');
  assert.deepEqual((await listDevices(a)).map((x) => x.id), [id]);
  assert.equal((await api(`/me/devices/${id}/heartbeat`, { method: 'POST', token: a.token, body: {} })).status, 200);
});

t('follower /me/devices uçlarına 403, kimliksiz 401', async () => {
  const f = await register({ role: 'follower' });
  assert.equal((await api('/me/devices', { token: f.token })).status, 403);
  assert.equal((await addDev(f, { device_code: uniq('GB'), name: 'x' })).status, 403);
  assert.equal((await api('/me/devices')).status, 401);
});

t('başka hesabın cihazı: heartbeat/status/GET status/connection-events/ölçüm 404', async () => {
  const o = await ownerWithDevice(); const x = await register();
  const id = o.deviceId;
  for (const [m, p, b] of [['POST', '/heartbeat', {}], ['POST', '/status', {}], ['GET', '/status'], ['GET', '/connection-events'], ['POST', '/measurements', { measurements: [sample()] }]]) {
    const r = await api(`/me/devices/${id}${p}`, { method: m, token: x.token, body: b });
    assert.equal(r.status, 404, `${m} ${p}`);
  }
  for (const bad of ['abc', '0', '1.2']) assert.equal((await api(`/me/devices/${bad}/status`, { token: x.token })).status, 400);
  assert.equal((await api('/me/devices/99999999999999999999999/status', { token: x.token })).status, 404);
});

t('heartbeat: boş gövde last_seen/last_status_at tazeler, alanlar değişmez; kısmi güncelleme', async () => {
  const o = await ownerWithDevice();
  const hb = (body) => api(`/me/devices/${o.deviceId}/heartbeat`, { method: 'POST', token: o.token, body });
  const r1 = await hb({ firmware_version: '2.0.0', battery_level: 55, active_activity_code: 'slow_walk' });
  assert.equal(r1.status, 200, r1.text);
  const d = r1.json.data;
  assert.equal(d.firmware_version, '2.0.0'); assert.equal(d.battery_level, 55); assert.equal(d.active_activity_code, 'slow_walk');
  assert.equal(d.is_connected, true); assert.ok(d.connection.last_status_at); assert.equal(d.config_up_to_date, false);
  assert.deepEqual(Object.keys(d).sort(), ['active_activity_code', 'applied_config_version', 'battery_level', 'config_up_to_date', 'connection', 'created_at', 'device_id', 'firmware_version', 'is_connected', 'last_seen_at', 'updated_at']);
  const r2 = await hb({});
  assert.equal(r2.json.data.firmware_version, '2.0.0'); assert.equal(r2.json.data.battery_level, 55);
  const r3 = await hb({ battery_level: null });
  assert.equal(r3.json.data.battery_level, null); assert.equal(r3.json.data.firmware_version, '2.0.0');
  const r4 = await hb({ firmware_version: null, active_activity_code: null });
  assert.equal(r4.json.data.firmware_version, null); assert.equal(r4.json.data.active_activity_code, null);
});

t('heartbeat doğrulama: pil 0-100 tamsayı, aktivite, applied_config_version, firmware uzunluğu -> 422 ve hiçbir şey yazılmaz', async () => {
  const o = await ownerWithDevice();
  const hb = (body) => api(`/me/devices/${o.deviceId}/heartbeat`, { method: 'POST', token: o.token, body });
  await hb({ battery_level: 40, firmware_version: '1.1.1' });
  for (const body of [
    { battery_level: 101 }, { battery_level: -1 }, { battery_level: 50.5 }, { battery_level: '50' }, { battery_level: true },
    { active_activity_code: 'flying' }, { active_activity_code: 5 },
    { applied_config_version: 0 }, { applied_config_version: 4294967296 }, { applied_config_version: 1.5 }, { applied_config_version: '3' },
    { firmware_version: 'f'.repeat(51) }, { firmware_version: 7 },
    { firmware_version: '9.9.9', battery_level: 999 }, // kısmi geçerli + geçersiz: hiçbiri yazılmamalı
  ]) {
    const r = await hb(body);
    assert.equal(r.status, 422, JSON.stringify(body) + ' ' + r.text);
  }
  for (const body of [{ battery_level: 0 }, { battery_level: 100 }, { applied_config_version: 1 }, { applied_config_version: 4294967295 }, { applied_config_version: null }]) {
    assert.equal((await hb(body)).status, 200, JSON.stringify(body));
  }
  const cur = (await api('/me/devices', { token: o.token })).json.data.devices.find((d) => d.id === o.deviceId);
  assert.equal(cur.firmware_version, '1.1.1', '422 sonrası firmware değişmemeli');
  assert.equal(cur.battery_level, 100);
  assert.equal(cur.applied_config_version, null, 'heartbeat onaylı sürümü değiştirmez');
});

t('is_connected 60 sn penceresi: last_seen_at geri alınınca false', async () => {
  const o = await ownerWithDevice();
  await api(`/me/devices/${o.deviceId}/heartbeat`, { method: 'POST', token: o.token, body: {} });
  const get = async () => (await listDevices(o)).find((d) => d.id === o.deviceId);
  assert.equal((await get()).is_connected, true);
  await sql('UPDATE devices SET last_seen_at = UTC_TIMESTAMP() - INTERVAL 50 SECOND WHERE id=?', [o.deviceId]);
  assert.equal((await get()).is_connected, true);
  await sql('UPDATE devices SET last_seen_at = UTC_TIMESTAMP() - INTERVAL 70 SECOND WHERE id=?', [o.deviceId]);
  assert.equal((await get()).is_connected, false);
});

// ---------- Eşleştirme ----------

t('eşleştirme device_id ile: 201, ikinci kez aynı eşleştirme 200 (değişmez paired_at)', async () => {
  const u = await register(); const p = await mkProfile(u); const d = await mkDevice(u);
  const r = await pair(u, p.id, { device_id: d.id });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.data.device.profile_id, p.id); assert.ok(r.json.data.device.paired_at);
  const again = await pair(u, p.id, { device_id: d.id });
  assert.equal(again.status, 200);
  assert.equal(again.json.data.device.paired_at, r.json.data.device.paired_at);
  assert.equal(Number((await sql('SELECT COUNT(*) n FROM device_assignments WHERE device_id=?', [d.id]))[0].n), 1);
});

t('eşleştirme device_code ile: kayıtsız cihaz kaydedilip atanır (201); kayıtlı kod yeniden kullanılır; gövde numeric device_id', async () => {
  const u = await register(); const p = await mkProfile(u); const q = await mkProfile(u, 'Q');
  const code = uniq('GB');
  const r = await pair(u, p.id, { device_code: code, name: 'Yeni', firmware_version: '1.2.3' });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.data.device.device_code, code); assert.equal(r.json.data.device.firmware_version, '1.2.3'); assert.equal(r.json.data.device.profile_id, p.id);
  const again = await pair(u, p.id, { device_code: code, name: 'Yeni' });
  assert.equal(again.status, 200);
  assert.equal((await listDevices(u)).length, 1);
  // sayı olarak device_id kabul (isIdString sayı kabul eder)
  const d = await mkDevice(u);
  const num = await pair(u, q.id, { device_id: Number(d.id) });
  assert.equal(num.status, 201, num.text);
});

t('eşleştirme doğrulama: device_id ve device_code yok/geçersiz -> 422; profil id geçersiz 400; başka hesabın cihazı/profili 404', async () => {
  const u = await register(); const x = await register();
  const p = await mkProfile(u); const d = await mkDevice(u); const xp = await mkProfile(x, 'X'); const xd = await mkDevice(x);
  assert.equal((await pair(u, p.id, {})).status, 422);
  assert.equal((await pair(u, p.id, { device_id: 'abc' })).status, 422);
  assert.equal((await pair(u, p.id, { device_id: '0' })).status, 422);
  assert.equal((await pair(u, p.id, { device_id: -1 })).status, 422);
  assert.equal((await pair(u, p.id, { device_id: 1.5 })).status, 422);
  assert.equal((await pair(u, p.id, { device_code: uniq('GB') })).status, 422);
  assert.equal((await pair(u, 'abc', { device_id: d.id })).status, 400);
  assert.equal((await pair(u, xp.id, { device_id: d.id })).status, 404);
  assert.equal((await pair(u, p.id, { device_id: xd.id })).status, 404);
  assert.equal((await pair(u, p.id, { device_id: '99999999999999999999999' })).status, 404);
  assert.equal((await pair(u, p.id, { device_id: Number.MAX_SAFE_INTEGER })).status, 404);
  const other = await pair(u, p.id, { device_code: xd.device_code, name: 'x' });
  assert.equal(other.status, 409, 'başka hesabın device_code\'u');
  const f = await register({ role: 'follower' });
  assert.equal((await pair(f, p.id, { device_id: d.id })).status, 403);
});

t('bir profilde tek bileklik: ikincisi 409; ilk bileklik etkilenmez', async () => {
  const u = await register(); const p = await mkProfile(u); const d1 = await mkDevice(u); const d2 = await mkDevice(u);
  assert.equal((await pair(u, p.id, { device_id: d1.id })).status, 201);
  const r = await pair(u, p.id, { device_id: d2.id });
  assert.equal(r.status, 409); assert.equal(r.json.error.code, 'CONFLICT');
  const l = await listDevices(u);
  assert.equal(l.find((d) => d.id === d1.id).profile_id, p.id); assert.equal(l.find((d) => d.id === d2.id).profile_id, null);
  // device_code yolu da aynı: ikinci cihaz ile yeni kayıt açılmamalı
  const r2 = await pair(u, p.id, { device_code: uniq('GB'), name: 'y' });
  assert.equal(r2.status, 409);
  assert.equal((await listDevices(u)).length, 2, '409 sonrası fazladan cihaz kaydı oluşmamalı');
});

t('bir bileklik tek profilde: başka profile POST 409 (aktarım için transfer)', async () => {
  const u = await register(); const p = await mkProfile(u); const q = await mkProfile(u, 'Q'); const d = await mkDevice(u);
  await pair(u, p.id, { device_id: d.id });
  const r = await pair(u, q.id, { device_id: d.id });
  assert.equal(r.status, 409);
  assert.equal((await listDevices(u))[0].profile_id, p.id);
});

t('eşzamanlı: aynı bileklik 2 profile / 2 bileklik aynı profile -> tam 1 başarı', async () => {
  const u = await register(); const p = await mkProfile(u); const q = await mkProfile(u, 'Q');
  const d = await mkDevice(u); const d2 = await mkDevice(u); const d3 = await mkDevice(u);
  const r1 = await Promise.all([pair(u, p.id, { device_id: d.id }), pair(u, q.id, { device_id: d.id })]);
  assert.deepEqual(r1.map((r) => r.status).sort(), [201, 409]);
  const p3 = await mkProfile(u, 'R');
  const r2 = await Promise.all([pair(u, p3.id, { device_id: d2.id }), pair(u, p3.id, { device_id: d3.id })]);
  assert.deepEqual(r2.map((r) => r.status).sort(), [201, 409]);
  assert.equal(Number((await sql('SELECT COUNT(*) n FROM device_assignments WHERE unassigned_at IS NULL AND user_id=?', [u.id]))[0].n), 2);
});

t('ayırma: bileklik aktif kalır, profile_id null, geçmiş unpaired; yeniden eşleştirilebilir; tekrar ayırma 404', async () => {
  const o = await ownerWithDevice();
  const r = await api(`/profiles/${o.profileId}/devices/${o.deviceId}`, { method: 'DELETE', token: o.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.data.device.profile_id, null); assert.equal(r.json.data.device.is_active, true); assert.equal(r.json.data.device.paired_at, null);
  assert.equal((await sql('SELECT unassign_reason r FROM device_assignments WHERE device_id=?', [o.deviceId]))[0].r, 'unpaired');
  assert.equal((await api(`/profiles/${o.profileId}/devices/${o.deviceId}`, { method: 'DELETE', token: o.token })).status, 404);
  assert.equal((await pair(o, o.profileId, { device_id: o.deviceId })).status, 201);
  assert.equal(Number((await sql('SELECT COUNT(*) n FROM device_assignments WHERE device_id=?', [o.deviceId]))[0].n), 2);
});

t('ayırma: yanlış profil, başkasının cihazı, geçersiz id', async () => {
  const o = await ownerWithDevice(); const x = await register(); const q = await mkProfile(o, 'Q');
  assert.equal((await api(`/profiles/${q.id}/devices/${o.deviceId}`, { method: 'DELETE', token: o.token })).status, 404);
  assert.equal((await api(`/profiles/${o.profileId}/devices/${o.deviceId}`, { method: 'DELETE', token: x.token })).status, 404);
  assert.equal((await api(`/profiles/abc/devices/${o.deviceId}`, { method: 'DELETE', token: o.token })).status, 400);
  assert.equal((await api(`/profiles/${o.profileId}/devices/xyz`, { method: 'DELETE', token: o.token })).status, 400);
  assert.equal((await listDevices(o))[0].profile_id, o.profileId);
});

t('ölçüm profil_id\'si eşleşmeyi izler; ayırma/taşıma sonrası eski ölçüm eski profilde kalır; atamasız ölçüm profile null', async () => {
  const o = await ownerWithDevice(); const q = await mkProfile(o, 'İkinci');
  const send = () => api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: { measurements: [sample()] } });
  assert.equal((await send()).status, 200);
  assert.equal((await transfer(o, o.deviceId, { action: 'move', target_profile_id: q.id })).status, 200);
  assert.equal((await send()).status, 200);
  await api(`/profiles/${q.id}/devices/${o.deviceId}`, { method: 'DELETE', token: o.token });
  assert.equal((await send()).status, 200);
  const m = await sql('SELECT profile_id FROM measurements WHERE device_id=? ORDER BY id', [o.deviceId]);
  assert.deepEqual(m.map((r) => (r.profile_id === null ? null : String(r.profile_id))), [o.profileId, q.id, null]);
});

t('aynı hesapta taşıma: move, unchanged, action yok = move, geçmiş moved; hedefte bileklik varsa 409; hedef başkasının/silinmiş 404', async () => {
  const u = await register(); const p = await mkProfile(u); const q = await mkProfile(u, 'Q'); const r3 = await mkProfile(u, 'R');
  const d = await mkDevice(u); const d2 = await mkDevice(u);
  await pair(u, p.id, { device_id: d.id });
  const mv = await transfer(u, d.id, { action: 'move', target_profile_id: q.id });
  assert.equal(mv.status, 200, mv.text); assert.equal(mv.json.data.status, 'moved'); assert.equal(mv.json.data.device.profile_id, q.id);
  const un = await transfer(u, d.id, { target_profile_id: q.id });
  assert.equal(un.status, 200); assert.equal(un.json.data.status, 'unchanged');
  const asg = await sql('SELECT unassign_reason r, unassigned_at FROM device_assignments WHERE device_id=? ORDER BY id', [d.id]);
  assert.equal(asg.length, 2); assert.equal(asg[0].r, 'moved'); assert.equal(asg[1].unassigned_at, null);
  await pair(u, r3.id, { device_id: d2.id });
  const occ = await transfer(u, d.id, { action: 'move', target_profile_id: r3.id });
  assert.equal(occ.status, 409);
  assert.equal((await listDevices(u)).find((x) => x.id === d.id).profile_id, q.id);
  const x = await register(); const xp = await mkProfile(x);
  assert.equal((await transfer(u, d.id, { target_profile_id: xp.id })).status, 404);
  assert.equal((await transfer(u, d.id, {})).status, 422);
  assert.equal((await transfer(u, d.id, { target_profile_id: 'abc' })).status, 422);
  assert.equal((await transfer(u, d.id, { target_profile_id: '99999999999999999999999' })).status, 404);
  assert.equal((await transfer(u, d.id, { action: 'fly', target_profile_id: q.id })).status, 422);
  assert.equal((await transfer(u, 'abc', { target_profile_id: q.id })).status, 400);
  assert.equal((await transfer(x, d.id, { target_profile_id: xp.id })).status, 404);
});

t('atanmamış bileklik move ile doğrudan atanır (moved); pasif cihaz 404', async () => {
  const u = await register(); const p = await mkProfile(u); const d = await mkDevice(u); const e = await mkDevice(u);
  const r = await transfer(u, d.id, { action: 'move', target_profile_id: p.id });
  assert.equal(r.status, 200); assert.equal(r.json.data.status, 'moved'); assert.equal(r.json.data.device.profile_id, p.id);
  await api(`/me/devices/${e.id}`, { method: 'DELETE', token: u.token });
  const q = await mkProfile(u, 'Q');
  assert.equal((await transfer(u, e.id, { target_profile_id: q.id })).status, 404);
  assert.equal((await pair(u, q.id, { device_id: e.id })).status, 404);
});

t('pasif cihaz device_code ile eşleştirilirse yeniden aktifleşir ve atanır (kayıt §3.6 + §15.1)', async () => {
  const u = await register(); const p = await mkProfile(u);
  const code = uniq('GB'); const d = await addDev(u, { device_code: code, name: 'a' });
  await api(`/me/devices/${d.json.data.device.id}`, { method: 'DELETE', token: u.token });
  const r = await pair(u, p.id, { device_code: code, name: 'a' });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.data.device.id, d.json.data.device.id); assert.equal(r.json.data.device.is_active, true); assert.equal(r.json.data.device.profile_id, p.id);
});

t('eşleştirme/ayırma bileklik ayarını sıfırlar: applied_config_version ve active_activity_code null', async () => {
  const o = await ownerWithDevice();
  await api(`/me/devices/${o.deviceId}/heartbeat`, { method: 'POST', token: o.token, body: { active_activity_code: 'slow_walk' } });
  await api(`/profiles/${o.profileId}/devices/${o.deviceId}`, { method: 'DELETE', token: o.token });
  const d = (await listDevices(o))[0];
  assert.equal(d.active_activity_code, null); assert.equal(d.applied_config_version, null);
});

await runSuite('devices', cases);
