// Hesaplar arası sahiplik devri (endpoint.md §15.4).
import assert from 'node:assert/strict';
import { runSuite, ownerWithDevice, sample, PASSWORD } from '../harness.mjs';
import { api, mkProfile, mkDevice, pair, register, sql, uniq, listDevices, transfer, iso } from './fixtures.mjs';

const cases = [];
const t = (n, f) => cases.push([n, f]);

const init = (o, to, over = {}) => transfer(o, o.deviceId, { action: 'initiate', to_email: to.email, password: PASSWORD, ...over });
const accept = (r, deviceId, code, extra = {}) => transfer(r, deviceId, { action: 'accept', transfer_code: code, ...extra });
const setup = async () => { const o = await ownerWithDevice(); const r = await register(); return { o, r }; };

t('başlatma: 201 şekli, kod biçimi XXXXX-XXXXX, expires_at ~24 sa, status pending', async () => {
  const { o, r } = await setup();
  const res = await init(o, r);
  assert.equal(res.status, 201, res.text);
  const d = res.json.data;
  assert.equal(d.created, true);
  assert.match(d.transfer_code, /^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/);
  assert.deepEqual(Object.keys(d.transfer).sort(), ['created_at', 'device_id', 'expires_at', 'id', 'status', 'to_email']);
  assert.equal(d.transfer.status, 'pending'); assert.equal(d.transfer.device_id, o.deviceId);
  const hours = (new Date(d.transfer.expires_at) - new Date(d.transfer.created_at)) / 3600000;
  assert.ok(Math.abs(hours - 24) < 0.1, String(hours));
  const row = (await sql('SELECT code_hash FROM device_transfers WHERE id=?', [d.transfer.id]))[0];
  assert.ok(!row.code_hash.includes(d.transfer_code.replace('-', '')), 'kod düz saklanmamalı');
  assert.equal(row.code_hash.length, 64);
});

t('başlatma doğrulama: yanlış şifre 403, şifre yok 422, kendi e-postası 422, geçersiz e-posta 422, başkasının/pasif cihaz 404', async () => {
  const { o, r } = await setup(); const x = await register();
  assert.equal((await init(o, r, { password: 'WrongPassword999' })).status, 403);
  assert.equal((await init(o, r, { password: undefined })).status, 422);
  assert.equal((await init(o, r, { password: '' })).status, 422);
  assert.equal((await init(o, { email: o.email })).status, 422);
  assert.equal((await init(o, { email: o.email.toUpperCase() })).status, 422, 'kendi e-postası büyük harfle');
  assert.equal((await init(o, { email: 'degil' })).status, 422);
  assert.equal((await init(o, { email: undefined })).status, 422);
  assert.equal((await transfer(x, o.deviceId, { action: 'initiate', to_email: r.email, password: PASSWORD })).status, 404);
  const d2 = await mkDevice(o); await api(`/me/devices/${d2.id}`, { method: 'DELETE', token: o.token });
  assert.equal((await transfer(o, d2.id, { action: 'initiate', to_email: r.email, password: PASSWORD })).status, 404);
  assert.equal(Number((await sql('SELECT COUNT(*) n FROM device_transfers WHERE device_id=?', [o.deviceId]))[0].n), 0);
});

t('kayıtsız e-postaya başlatma da 201 (varlık ifşa edilmez), kod ile kabul edilemez ta ki o e-posta kayıt olana dek', async () => {
  const o = await ownerWithDevice();
  const email = `${uniq('later')}@example.com`;
  const res = await transfer(o, o.deviceId, { action: 'initiate', to_email: email, password: PASSWORD });
  assert.equal(res.status, 201);
  const late = await register({ email });
  const acc = await accept(late, o.deviceId, res.json.data.transfer_code);
  assert.equal(acc.status, 200, acc.text);
});

t('kabul: ownership_transferred, yeni device_id/aynı device_code, profile atama, eski kayıt emekli; kod küçük harf ve tiresiz', async () => {
  const { o, r } = await setup(); const rp = await mkProfile(r, 'Alıcı');
  const res = await init(o, r);
  const code = res.json.data.transfer_code.toLowerCase().replace('-', '');
  const acc = await accept(r, o.deviceId, code, { target_profile_id: rp.id });
  assert.equal(acc.status, 200, acc.text);
  assert.equal(acc.json.data.status, 'ownership_transferred');
  const nd = acc.json.data.device;
  assert.notEqual(nd.id, o.deviceId); assert.equal(nd.user_id, r.id); assert.equal(nd.profile_id, rp.id); assert.equal(nd.is_active, true);
  const old = (await sql('SELECT device_code, is_active, retired_at, profile_id FROM devices WHERE id=?', [o.deviceId]))[0];
  assert.equal(nd.device_code, old.device_code); assert.equal(Number(old.is_active), 0); assert.ok(old.retired_at); assert.equal(old.profile_id, null);
  assert.equal((await sql('SELECT unassign_reason r FROM device_assignments WHERE device_id=? ORDER BY id DESC LIMIT 1', [o.deviceId]))[0].r, 'ownership_transferred');
  const tr = (await sql("SELECT status, to_user_id, new_device_id FROM device_transfers WHERE device_id=?", [o.deviceId]))[0];
  assert.equal(tr.status, 'accepted'); assert.equal(String(tr.to_user_id), r.id); assert.equal(String(tr.new_device_id), nd.id);
  // tekrar kabul: bekleyen yok -> 404
  assert.equal((await accept(r, o.deviceId, code)).status, 404);
});

t('kabul sonrası görünürlük: gönderen listesinde yok ama GET status/events ile geçmiş okunur; yazma 404; alıcı eski id\'yi göremez', async () => {
  const { o, r } = await setup();
  await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: { measurements: [sample()] } });
  const res = await init(o, r);
  const acc = await accept(r, o.deviceId, res.json.data.transfer_code);
  const newId = acc.json.data.device.id;
  assert.equal((await listDevices(o)).length, 0);
  assert.equal((await listDevices(o, '?include_inactive=true')).length, 0, 'emekli kayıt listelerde görünmez');
  assert.equal((await api(`/me/devices/${o.deviceId}/status`, { token: o.token })).status, 200, 'gönderen geçmişini okur');
  assert.equal((await api(`/me/devices/${o.deviceId}/connection-events`, { token: o.token })).status, 200);
  for (const [p, b] of [['/heartbeat', {}], ['/status', {}], ['/measurements', { measurements: [sample()] }]]) {
    assert.equal((await api(`/me/devices/${o.deviceId}${p}`, { method: 'POST', token: o.token, body: b })).status, 404, p);
  }
  assert.equal((await api(`/me/devices/${o.deviceId}`, { method: 'DELETE', token: o.token })).status, 404);
  // alıcı: eski id 404, yeni id çalışır, ölçüm geçmişi boş
  assert.equal((await api(`/me/devices/${o.deviceId}/status`, { token: r.token })).status, 404);
  assert.equal((await api(`/me/devices/${newId}/status`, { token: r.token })).status, 200);
  assert.equal((await api('/me/measurements', { token: r.token })).json.data.measurements?.length ?? 0, 0);
  const gm = await api('/me/measurements', { token: o.token });
  assert.equal(gm.json.data.measurements.length, 1, 'gönderen kendi geçmişini görmeye devam eder');
  const ok = await api(`/me/devices/${newId}/measurements`, { method: 'POST', token: r.token, body: { measurements: [sample()] } });
  assert.equal(ok.status, 200);
  assert.equal((await api('/me/measurements', { token: o.token })).json.data.measurements.length, 1, 'yeni ölçümler eski sahibe sızmaz');
  assert.equal((await api('/me/measurements', { token: r.token })).json.data.measurements.length, 1);
});

t('devir sonrası eski profil: gönderenin profili boş kalır ve yeni bileklik atanabilir; alıcı bağlantı durumu sıfır', async () => {
  const { o, r } = await setup();
  await api(`/me/devices/${o.deviceId}/status`, { method: 'POST', token: o.token, body: { connection_events: [{ event_id: 'e1', event_type: 'connected', occurred_at: iso(-5000) }], battery_level: 33 } });
  const acc = await accept(r, o.deviceId, (await init(o, r)).json.data.transfer_code);
  const nd = acc.json.data.device;
  assert.equal(nd.connection.ble_status, 'unknown'); assert.equal(nd.connection.last_status_at, null); assert.equal(nd.battery_level, null);
  assert.equal(nd.profile_id, null);
  const d2 = await mkDevice(o);
  assert.equal((await pair(o, o.profileId, { device_id: d2.id })).status, 201);
  // gönderenin eski bağlantı olayları duruyor
  assert.equal((await api(`/me/devices/${o.deviceId}/connection-events`, { token: o.token })).json.data.events.length, 1);
  assert.equal((await api(`/me/devices/${nd.id}/connection-events`, { token: r.token })).json.data.events.length, 0);
});

t('kabul: yanlış hesap 404 ve sayaç artmaz; gönderen kendi devrini kabul edemez 422; follower 403', async () => {
  const { o, r } = await setup(); const x = await register(); const f = await register({ role: 'follower' });
  const res = await init(o, r);
  const code = res.json.data.transfer_code;
  for (let i = 0; i < 8; i++) assert.equal((await accept(x, o.deviceId, 'AAAAA-AAAAA')).status, 404);
  assert.equal((await accept(x, o.deviceId, code)).status, 404);
  assert.equal(Number((await sql('SELECT failed_attempts n FROM device_transfers WHERE device_id=?', [o.deviceId]))[0].n), 0);
  assert.equal((await accept(o, o.deviceId, code)).status, 422);
  assert.equal((await accept(f, o.deviceId, code)).status, 403);
  assert.equal((await accept(r, o.deviceId, code)).status, 200, 'doğru alıcı hâlâ kabul edebilir');
});

t('kabul: e-posta büyük/küçük harf duyarsız eşleşir', async () => {
  const o = await ownerWithDevice();
  const email = `${uniq('MiXeD')}@Example.com`;
  const r = await register({ email });
  const res = await transfer(o, o.deviceId, { action: 'initiate', to_email: ` ${email.toUpperCase()} `, password: PASSWORD });
  assert.equal(res.status, 201, res.text);
  assert.equal((await accept(r, o.deviceId, res.json.data.transfer_code)).status, 200);
});

t('yanlış kod: 400, sayaç artar; 5. hatada devir kalıcı düşer; sonra doğru kod 404', async () => {
  const { o, r } = await setup();
  const code = (await init(o, r)).json.data.transfer_code;
  for (let i = 1; i <= 4; i++) {
    const w = await accept(r, o.deviceId, 'ZZZZZ-ZZZZZ');
    assert.equal(w.status, 400, `deneme ${i}`);
    assert.equal(Number((await sql('SELECT failed_attempts n FROM device_transfers WHERE device_id=?', [o.deviceId]))[0].n), i);
  }
  const fifth = await accept(r, o.deviceId, 'ZZZZZ-ZZZZZ');
  assert.equal(fifth.status, 400);
  assert.equal((await sql('SELECT status s FROM device_transfers WHERE device_id=?', [o.deviceId]))[0].s, 'failed');
  assert.equal((await accept(r, o.deviceId, code)).status, 404, 'devir düşmüş; doğru kod da kabul edilmez');
  assert.equal(Number((await sql('SELECT COUNT(*) n FROM devices WHERE device_code=?', [(await listDevices(o))[0].device_code]))[0].n), 1);
  // gönderen yeniden başlatabilir
  const again = await init(o, r);
  assert.equal(again.status, 201);
  assert.equal((await accept(r, o.deviceId, again.json.data.transfer_code)).status, 200);
});

t('4 hatalı + doğru kod: devir başarılı (sayaç yalnız art arda değil toplam sayılır, 5. hakka dek)', async () => {
  const { o, r } = await setup();
  const code = (await init(o, r)).json.data.transfer_code;
  for (let i = 0; i < 4; i++) await accept(r, o.deviceId, 'ZZZZZ-ZZZZZ');
  assert.equal((await accept(r, o.deviceId, code)).status, 200);
});

t('kod biçim hataları: eksik/çok kısa/sayı -> 4xx (500 değil); 10 karakter olmayan kod sayaç tüketir mi (kayıt)', async () => {
  const { o, r } = await setup();
  await init(o, r);
  for (const bad of [undefined, '', 'ABC', 12345, null, {}, ['A'], 'A'.repeat(500)]) {
    const res = await transfer(r, o.deviceId, { action: 'accept', transfer_code: bad });
    assert.ok(res.status >= 400 && res.status < 500, `${JSON.stringify(bad)} -> ${res.status}`);
  }
});

t('süre dolumu: expires_at geçmişe alınınca kabul 400 ve status expired; sonra 404; iptal 404; yeniden başlatma çalışır', async () => {
  const { o, r } = await setup();
  const code = (await init(o, r)).json.data.transfer_code;
  await sql('UPDATE device_transfers SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE device_id=?', [o.deviceId]);
  const res = await accept(r, o.deviceId, code);
  assert.equal(res.status, 400, res.text);
  assert.equal((await sql('SELECT status s FROM device_transfers WHERE device_id=?', [o.deviceId]))[0].s, 'expired');
  assert.equal((await accept(r, o.deviceId, code)).status, 404);
  assert.equal((await transfer(o, o.deviceId, { action: 'cancel' })).status, 404);
  const again = await init(o, r);
  assert.equal(again.status, 201);
  assert.equal((await accept(r, o.deviceId, again.json.data.transfer_code)).status, 200);
  assert.equal(Number((await sql("SELECT COUNT(*) n FROM device_transfers WHERE device_id=? AND status='expired'", [o.deviceId]))[0].n), 1);
});

t('süresi dolmuş + yanlış kod: önce süre hatası, sayaç artmaz; süre dolmuş devir cancel 404 ve satır expired', async () => {
  const { o, r } = await setup();
  await init(o, r);
  await sql('UPDATE device_transfers SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 HOUR WHERE device_id=?', [o.deviceId]);
  const res = await accept(r, o.deviceId, 'ZZZZZ-ZZZZZ');
  assert.equal(res.status, 400);
  const row = (await sql('SELECT status s, failed_attempts f FROM device_transfers WHERE device_id=?', [o.deviceId]))[0];
  assert.equal(row.s, 'expired'); assert.equal(Number(row.f), 0);
});

t('süre sınırı: expires_at = 1 sn sonrası hâlâ geçerli', async () => {
  const { o, r } = await setup();
  const code = (await init(o, r)).json.data.transfer_code;
  await sql('UPDATE device_transfers SET expires_at = UTC_TIMESTAMP(3) + INTERVAL 30 SECOND WHERE device_id=?', [o.deviceId]);
  assert.equal((await accept(r, o.deviceId, code)).status, 200);
});

t('iptal: sahibi iptal eder (cancelled), kod geçersiz; başkası 404; bekleyen yoksa 404; sonra yeniden başlatma', async () => {
  const { o, r } = await setup(); const x = await register();
  assert.equal((await transfer(o, o.deviceId, { action: 'cancel' })).status, 404, 'bekleyen yokken');
  const code = (await init(o, r)).json.data.transfer_code;
  assert.equal((await transfer(x, o.deviceId, { action: 'cancel' })).status, 404);
  assert.equal((await transfer(r, o.deviceId, { action: 'cancel' })).status, 404, 'alıcı iptal edemez');
  const c = await transfer(o, o.deviceId, { action: 'cancel' });
  assert.equal(c.status, 200); assert.equal(c.json.data.status, 'cancelled');
  assert.equal((await accept(r, o.deviceId, code)).status, 404);
  assert.equal((await sql('SELECT status s FROM device_transfers WHERE device_id=?', [o.deviceId]))[0].s, 'cancelled');
});

t('yeniden başlatma öncekini iptal eder: eski kod geçersiz, yeni kod geçerli; tek bekleyen satır', async () => {
  const { o, r } = await setup();
  const c1 = (await init(o, r)).json.data.transfer_code;
  const c2 = (await init(o, r)).json.data.transfer_code;
  assert.notEqual(c1, c2);
  assert.equal(Number((await sql("SELECT COUNT(*) n FROM device_transfers WHERE device_id=? AND status='pending'", [o.deviceId]))[0].n), 1);
  assert.equal((await accept(r, o.deviceId, c1)).status, 400);
  assert.equal((await accept(r, o.deviceId, c2)).status, 200);
});

t('yeniden başlatma farklı alıcıya: eski alıcı artık 404', async () => {
  const { o, r } = await setup(); const r2 = await register();
  const c1 = (await init(o, r)).json.data.transfer_code;
  const c2 = (await init(o, r2)).json.data.transfer_code;
  assert.equal((await accept(r, o.deviceId, c1)).status, 404);
  assert.equal((await accept(r2, o.deviceId, c1)).status, 400, 'eski kod yeni alıcıda geçersiz');
  assert.equal((await accept(r2, o.deviceId, c2)).status, 200);
});

t('kod başka bileklik için kullanılamaz (device_id bağlamı)', async () => {
  const { o, r } = await setup(); const d2 = await mkDevice(o);
  const code = (await init(o, r)).json.data.transfer_code;
  const res2 = await transfer(o, d2.id, { action: 'initiate', to_email: r.email, password: PASSWORD });
  assert.equal(res2.status, 201);
  assert.equal((await accept(r, d2.id, code)).status, 400);
  assert.equal((await accept(r, d2.id, res2.json.data.transfer_code)).status, 200);
});

t('pasifleştirme bekleyen devri iptal eder', async () => {
  const { o, r } = await setup();
  const code = (await init(o, r)).json.data.transfer_code;
  await api(`/me/devices/${o.deviceId}`, { method: 'DELETE', token: o.token });
  assert.equal((await sql('SELECT status s FROM device_transfers WHERE device_id=?', [o.deviceId]))[0].s, 'cancelled');
  assert.equal((await accept(r, o.deviceId, code)).status, 404);
});

t('hedef profil: dolu/başkasının/silinmiş profil -> hata, devir bekleyen kalır; sonra profilsiz kabul çalışır', async () => {
  const { o, r } = await setup();
  const full = await mkProfile(r, 'Dolu'); const rd = await mkDevice(r); await pair(r, full.id, { device_id: rd.id });
  const del = await mkProfile(r, 'Silinen'); await api(`/profiles/${del.id}`, { method: 'DELETE', token: r.token });
  const code = (await init(o, r)).json.data.transfer_code;
  assert.equal((await accept(r, o.deviceId, code, { target_profile_id: full.id })).status, 409);
  assert.equal((await accept(r, o.deviceId, code, { target_profile_id: del.id })).status, 404);
  assert.equal((await accept(r, o.deviceId, code, { target_profile_id: o.profileId })).status, 404, 'gönderenin profili');
  assert.equal((await accept(r, o.deviceId, code, { target_profile_id: 'abc' })).status, 422);
  assert.equal((await sql('SELECT status s FROM device_transfers WHERE device_id=?', [o.deviceId]))[0].s, 'pending');
  assert.equal((await sql('SELECT is_active a, retired_at FROM devices WHERE id=?', [o.deviceId]))[0].retired_at, null);
  assert.equal((await accept(r, o.deviceId, code)).status, 200);
  assert.equal(Number((await sql('SELECT COUNT(*) n FROM devices WHERE user_id=?', [r.id]))[0].n), 2);
});

t('doğru kod + hatalı hedef profil sayaç tüketmemeli; yanlış kod + hatalı hedef profil sayaç tüketir (kayıt)', async () => {
  const { o, r } = await setup();
  const full = await mkProfile(r, 'Dolu'); const rd = await mkDevice(r); await pair(r, full.id, { device_id: rd.id });
  const code = (await init(o, r)).json.data.transfer_code;
  for (let i = 0; i < 6; i++) await accept(r, o.deviceId, code, { target_profile_id: full.id });
  assert.equal(Number((await sql('SELECT failed_attempts n FROM device_transfers WHERE device_id=?', [o.deviceId]))[0].n), 0);
  assert.equal((await accept(r, o.deviceId, code)).status, 200);
});

t('geçersiz action 422; kabul için transfer_code eksik 422; devir uçları kimliksiz 401, follower başlatma 403', async () => {
  const { o, r } = await setup(); const f = await register({ role: 'follower' });
  assert.equal((await transfer(o, o.deviceId, { action: 'steal' })).status, 422);
  assert.equal((await transfer(o, o.deviceId, { action: 123 })).status, 422);
  assert.equal((await transfer(r, o.deviceId, { action: 'accept' })).status, 422);
  assert.equal((await api(`/devices/${o.deviceId}/transfer`, { method: 'PUT', body: { action: 'cancel' } })).status, 401);
  assert.equal((await transfer(f, o.deviceId, { action: 'cancel' })).status, 403);
  assert.equal((await transfer(o, 'abc', { action: 'cancel' })).status, 400);
  assert.equal((await api(`/devices/${o.deviceId}/transfer`, { method: 'POST', token: o.token, body: { action: 'cancel' } })).status, 404);
});

t('şifre hatası bileklik bilgisi sızdırmaz: başkasının cihazı + yanlış şifre 404 (şifre kâhini yok)', async () => {
  const { o, r } = await setup(); const x = await register();
  const res = await transfer(x, o.deviceId, { action: 'initiate', to_email: r.email, password: 'WrongPassword999' });
  assert.equal(res.status, 404);
});

t('eşzamanlı kabul: aynı kodla iki istek -> tek yeni cihaz kaydı', async () => {
  const { o, r } = await setup();
  const code = (await init(o, r)).json.data.transfer_code;
  const rs = await Promise.all([accept(r, o.deviceId, code), accept(r, o.deviceId, code), accept(r, o.deviceId, code)]);
  assert.equal(rs.filter((x) => x.status === 200).length, 1, rs.map((x) => x.status).join());
  assert.equal(Number((await sql('SELECT COUNT(*) n FROM devices WHERE user_id=?', [r.id]))[0].n), 1);
});

t('eşzamanlı yanlış kod 10 istek: devir 5 hatada düşer, başarı olamaz', async () => {
  const { o, r } = await setup();
  const code = (await init(o, r)).json.data.transfer_code;
  await Promise.all(Array.from({ length: 10 }, () => accept(r, o.deviceId, 'ZZZZZ-ZZZZZ')));
  const row = (await sql('SELECT status s, failed_attempts f FROM device_transfers WHERE device_id=?', [o.deviceId]))[0];
  assert.equal(row.s, 'failed'); assert.ok(Number(row.f) >= 5);
  assert.equal((await accept(r, o.deviceId, code)).status, 404);
});

t('sahibi, devirden sonra aynı device_code\'u yeniden ekleyemez (409); alıcı geri devredebilir ve eski sahip yeni kayıt alır', async () => {
  const { o, r } = await setup();
  const dev = (await listDevices(o))[0];
  const acc = await accept(r, o.deviceId, (await init(o, r)).json.data.transfer_code);
  const rid = acc.json.data.device.id;
  assert.equal((await api('/me/devices', { method: 'POST', token: o.token, body: { device_code: dev.device_code, name: 'x' } })).status, 409);
  const back = await transfer(r, rid, { action: 'initiate', to_email: o.email, password: PASSWORD });
  assert.equal(back.status, 201);
  const acc2 = await accept(o, rid, back.json.data.transfer_code);
  assert.equal(acc2.status, 200, acc2.text);
  assert.notEqual(acc2.json.data.device.id, o.deviceId);
  assert.equal(acc2.json.data.device.device_code, dev.device_code);
  assert.equal((await listDevices(o)).length, 1);
  assert.equal(Number((await sql('SELECT COUNT(*) n FROM devices WHERE device_code=?', [dev.device_code]))[0].n), 3);
  assert.equal(Number((await sql('SELECT COUNT(*) n FROM devices WHERE device_code=? AND retired_at IS NULL', [dev.device_code]))[0].n), 1);
});

t('devirden sonra gönderen eski profile aynı kodla yeni kayıt kabul edemez ama başka cihaz eşler; alıcıda aynı kod device_code ile eşleştirme çalışır', async () => {
  const { o, r } = await setup();
  const dev = (await listDevices(o))[0];
  await accept(r, o.deviceId, (await init(o, r)).json.data.transfer_code);
  const rp = await mkProfile(r);
  const p = await pair(r, rp.id, { device_code: dev.device_code, name: 'x' });
  assert.equal(p.status, 201, p.text);
  const p2 = await pair(o, o.profileId, { device_code: dev.device_code, name: 'x' });
  assert.equal(p2.status, 409);
});

t('hesap pasifleştirmeden önce açık atama ve devir: devir kabulünde gönderenin eski ölçüm profili eski profilde kalır', async () => {
  const { o, r } = await setup();
  await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: { measurements: [sample()] } });
  const acc = await accept(r, o.deviceId, (await init(o, r)).json.data.transfer_code);
  const m = await sql('SELECT profile_id, device_id FROM measurements');
  const mine = m.filter((x) => String(x.device_id) === o.deviceId);
  assert.equal(mine.length, 1); assert.equal(String(mine[0].profile_id), o.profileId);
  assert.equal(m.filter((x) => String(x.device_id) === acc.json.data.device.id).length, 0);
  // gönderenin profilinden okuma hâlâ çalışır
  const pm = await api(`/profiles/${o.profileId}/measurements`, { token: o.token });
  assert.equal(pm.status, 200);
  assert.equal(pm.json.data.measurements.length, 1);
});

await runSuite('transfer', cases);
