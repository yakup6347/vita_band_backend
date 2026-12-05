// Profil CRUD, 5 profil sınırı, PUT tam değiştirme, yumuşak silme ve etkileri (endpoint.md §14.1-14.5).
import assert from 'node:assert/strict';
import { runSuite, ownerWithDevice, sample } from '../harness.mjs';
import { api, mkProfile, mkDevice, pair, register, sql, uniq, photoFiles, putPhoto, makePng, photoKey, getPhoto } from './fixtures.mjs';

const cases = [];
const t = (n, f) => cases.push([n, f]);

t('profil oluşturma: alan şekli, kırpma, boş description null', async () => {
  const u = await register();
  const r = await api('/profiles', { method: 'POST', token: u.token, body: { first_name: '  Ayşe ', last_name: ' Kılınç  ', description: '   ' } });
  assert.equal(r.status, 201);
  const p = r.json.data.profile;
  assert.deepEqual(Object.keys(p).sort(), ['created_at', 'description', 'first_name', 'id', 'last_name', 'photo_url', 'updated_at', 'user_id']);
  assert.equal(p.first_name, 'Ayşe'); assert.equal(p.last_name, 'Kılınç');
  assert.equal(p.description, null); assert.equal(p.photo_url, null);
  assert.equal(typeof p.id, 'string'); assert.equal(p.user_id, u.id);
});

t('profil doğrulama sınırları: 100/101 karakter, 500/501 description, tür hataları', async () => {
  const u = await register();
  const P = (body) => api('/profiles', { method: 'POST', token: u.token, body });
  assert.equal((await P({ first_name: 'a'.repeat(100), last_name: 'b'.repeat(100), description: 'd'.repeat(500) })).status, 201);
  assert.equal((await P({ first_name: 'a'.repeat(101), last_name: 'b' })).status, 422);
  assert.equal((await P({ first_name: 'a', last_name: 'b'.repeat(101) })).status, 422);
  assert.equal((await P({ first_name: 'a', last_name: 'b', description: 'd'.repeat(501) })).status, 422);
  assert.equal((await P({ first_name: '   ', last_name: 'b' })).status, 422);
  assert.equal((await P({ first_name: 5, last_name: 'b' })).status, 422);
  assert.equal((await P({ first_name: 'a', last_name: 'b', description: 7 })).status, 422);
  assert.equal((await P({ last_name: 'b' })).status, 422);
  assert.equal((await P({})).status, 422);
  const r = await P({ first_name: '', last_name: 'b' });
  assert.equal(r.json.error.code, 'VALIDATION_ERROR');
  assert.ok(r.json.error.details.some((d) => d.field === 'first_name'));
});

t('profil adı Unicode kod noktası olarak sayılır (60 emoji = 60 karakter)', async () => {
  const u = await register();
  const name = '😀'.repeat(60); // 120 UTF-16 birimi, 60 karakter
  const r = await api('/profiles', { method: 'POST', token: u.token, body: { first_name: name, last_name: 'x', description: '😀'.repeat(300) } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.data.profile.first_name, name);
  const r2 = await api('/profiles', { method: 'POST', token: u.token, body: { first_name: '😀'.repeat(101), last_name: 'x' } });
  assert.equal(r2.status, 422);
});

t('istemci photo_url/user_id/id gönderse de yok sayılır', async () => {
  const u = await register(); const o = await register();
  const r = await api('/profiles', { method: 'POST', token: u.token, body: { first_name: 'A', last_name: 'B', photo_url: '/x', user_id: o.id, id: '999', created_at: '2000-01-01T00:00:00.000Z' } });
  assert.equal(r.status, 201);
  assert.equal(r.json.data.profile.photo_url, null);
  assert.equal(r.json.data.profile.user_id, u.id);
  assert.notEqual(r.json.data.profile.id, '999');
  assert.ok(r.json.data.profile.created_at.startsWith(new Date().getUTCFullYear().toString()));
});

t('5 profil sınırı: 6. 409 + ayrıntı; remaining_slots; silince slot boşalır', async () => {
  const u = await register();
  for (let i = 0; i < 5; i++) await mkProfile(u, `P${i}`);
  const r = await api('/profiles', { method: 'POST', token: u.token, body: { first_name: 'Altı', last_name: 'X' } });
  assert.equal(r.status, 409);
  assert.equal(r.json.error.code, 'CONFLICT');
  assert.deepEqual(r.json.error.details, [{ field: 'profiles', reason: 'Profil sınırına ulaşıldı.', max: 5 }]);
  const l = await api('/profiles', { token: u.token });
  assert.equal(l.json.data.profiles.length, 5); assert.equal(l.json.data.max_profiles, 5); assert.equal(l.json.data.remaining_slots, 0);
  const del = await api(`/profiles/${l.json.data.profiles[2].id}`, { method: 'DELETE', token: u.token });
  assert.equal(del.status, 200);
  const l2 = await api('/profiles', { token: u.token });
  assert.equal(l2.json.data.remaining_slots, 1);
  assert.equal((await api('/profiles', { method: 'POST', token: u.token, body: { first_name: 'Yeni', last_name: 'X' } })).status, 201);
});

t('eşzamanlı 10 profil oluşturma tam 5 başarı verir', async () => {
  const u = await register();
  const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => api('/profiles', { method: 'POST', token: u.token, body: { first_name: `C${i}`, last_name: 'X' } })));
  assert.equal(rs.filter((r) => r.status === 201).length, 5, rs.map((r) => r.status).join());
  assert.equal(rs.filter((r) => r.status === 409).length, 5);
  assert.equal(Number((await sql('SELECT COUNT(*) n FROM profiles WHERE user_id=? AND deleted_at IS NULL', [u.id]))[0].n), 5);
});

t('sınır hesap başınadır: başka hesap etkilenmez', async () => {
  const a = await register(); const b = await register();
  for (let i = 0; i < 5; i++) await mkProfile(a);
  assert.equal((await api('/profiles', { method: 'POST', token: b.token, body: { first_name: 'B', last_name: 'B' } })).status, 201);
});

t('follower profil oluşturamaz/güncelleyemez/silemez (403), kimliksiz 401', async () => {
  const o = await register(); const f = await register({ role: 'follower' });
  const p = await mkProfile(o);
  assert.equal((await api('/profiles', { method: 'POST', token: f.token, body: { first_name: 'A', last_name: 'B' } })).status, 403);
  assert.equal((await api(`/profiles/${p.id}`, { method: 'PUT', token: f.token, body: { first_name: 'A', last_name: 'B', description: null } })).status, 403);
  assert.equal((await api(`/profiles/${p.id}`, { method: 'DELETE', token: f.token })).status, 403);
  assert.equal((await api('/profiles')).status, 401);
  assert.equal((await api('/profiles', { method: 'POST', body: { first_name: 'A', last_name: 'B' } })).status, 401);
});

t('liste sırası oluşturulma sırası; başkasının profili görünmez; detay 404/400', async () => {
  const a = await register(); const b = await register();
  const p1 = await mkProfile(a, 'Bir'); const p2 = await mkProfile(a, 'İki'); const pb = await mkProfile(b, 'Başka');
  const l = await api('/profiles', { token: a.token });
  assert.deepEqual(l.json.data.profiles.map((p) => p.id), [p1.id, p2.id]);
  assert.equal((await api(`/profiles/${pb.id}`, { token: a.token })).status, 404);
  assert.equal((await api(`/profiles/${p1.id}`, { token: a.token })).status, 200);
  for (const bad of ['abc', '0', '-1', '1.5', '01', '1e3']) {
    assert.equal((await api(`/profiles/${bad}`, { token: a.token })).status, 400, `id=${bad}`);
  }
  assert.equal((await api('/profiles/99999999999999999999999', { token: a.token })).status, 404);
  assert.equal((await api('/profiles/18446744073709551616', { token: a.token })).status, 404);
});

t('PUT tam değiştirme: eksik anahtar 422 ve veri değişmez; description null kabul', async () => {
  const u = await register();
  const p = await mkProfile(u, 'Ayşe', 'Kılınç', { description: 'Annem' });
  const put = (body) => api(`/profiles/${p.id}`, { method: 'PUT', token: u.token, body });
  for (const body of [
    { first_name: 'X', last_name: 'Y' },
    { first_name: 'X', description: null },
    { last_name: 'Y', description: null },
    {},
  ]) assert.equal((await put(body)).status, 422, JSON.stringify(body));
  const still = (await api(`/profiles/${p.id}`, { token: u.token })).json.data.profile;
  assert.equal(still.first_name, 'Ayşe'); assert.equal(still.description, 'Annem');
  const ok = await put({ first_name: ' Yeni ', last_name: 'Ad', description: null });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.data.profile.first_name, 'Yeni'); assert.equal(ok.json.data.profile.description, null);
  const ok2 = await put({ first_name: 'Yeni', last_name: 'Ad', description: '' });
  assert.equal(ok2.json.data.profile.description, null);
  assert.equal((await put({ first_name: 'Yeni', last_name: 'Ad', description: 'z'.repeat(501) })).status, 422);
});

t('PUT: photo_url/user_id yok sayılır, fotoğraf değişmez, id/created_at korunur', async () => {
  const u = await register(); const o = await register();
  const p = await mkProfile(u);
  assert.equal((await putPhoto(u.token, p.id, makePng())).status, 200);
  const before = (await api(`/profiles/${p.id}`, { token: u.token })).json.data.profile;
  const r = await api(`/profiles/${p.id}`, { method: 'PUT', token: u.token, body: { first_name: 'N', last_name: 'M', description: null, photo_url: null, user_id: o.id } });
  assert.equal(r.status, 200);
  assert.equal(r.json.data.profile.photo_url, before.photo_url);
  assert.equal(r.json.data.profile.user_id, u.id);
  assert.equal(r.json.data.profile.created_at, before.created_at);
});

t('PUT/DELETE başkasının profili 404, geçersiz id 400', async () => {
  const a = await register(); const b = await register();
  const p = await mkProfile(a);
  assert.equal((await api(`/profiles/${p.id}`, { method: 'PUT', token: b.token, body: { first_name: 'x', last_name: 'y', description: null } })).status, 404);
  assert.equal((await api(`/profiles/${p.id}`, { method: 'DELETE', token: b.token })).status, 404);
  assert.equal((await api('/profiles/abc', { method: 'PUT', token: a.token, body: { first_name: 'x', last_name: 'y', description: null } })).status, 400);
  assert.equal((await api('/profiles/abc', { method: 'DELETE', token: a.token })).status, 400);
});

t('silme: yumuşak (satır kalır), yanıt şekli, tüm /profiles/{id} uçları 404, ikinci silme 404', async () => {
  const u = await register();
  const p = await mkProfile(u);
  const d = await api(`/profiles/${p.id}`, { method: 'DELETE', token: u.token });
  assert.equal(d.status, 200);
  assert.deepEqual(Object.keys(d.json.data).sort(), ['deleted_at', 'id']);
  assert.equal(d.json.data.id, p.id);
  const row = (await sql('SELECT deleted_at FROM profiles WHERE id=?', [p.id]))[0];
  assert.ok(row && row.deleted_at);
  for (const [m, path, body] of [
    ['GET', ''], ['PUT', '', { first_name: 'a', last_name: 'b', description: null }], ['DELETE', ''],
    ['GET', '/photo'], ['PUT', '/devices', { device_id: '1' }], ['GET', '/measurements/latest'], ['GET', '/summary'], ['GET', '/events'],
    ['GET', '/thresholds'], ['DELETE', '/photo'],
  ]) {
    const r = await api(`/profiles/${p.id}${path}`, { method: m === 'PUT' && path === '/devices' ? 'POST' : m, token: u.token, body });
    assert.equal(r.status, 404, `${m} ${path} -> ${r.status} ${r.text}`);
  }
  assert.equal((await api('/profiles', { token: u.token })).json.data.profiles.length, 0);
});

t('silinen profil: bağlı bileklik ayrılır, atama geçmişi profile_deleted, bileklik aktif kalır', async () => {
  const o = await ownerWithDevice();
  const del = await api(`/profiles/${o.profileId}`, { method: 'DELETE', token: o.token });
  assert.equal(del.status, 200);
  const dev = (await api('/me/devices', { token: o.token })).json.data.devices.find((d) => d.id === o.deviceId);
  assert.ok(dev); assert.equal(dev.profile_id, null); assert.equal(dev.paired_at, null); assert.equal(dev.is_active, true);
  const asg = await sql('SELECT unassign_reason, unassigned_at FROM device_assignments WHERE device_id=?', [o.deviceId]);
  assert.equal(asg.length, 1); assert.equal(asg[0].unassign_reason, 'profile_deleted'); assert.ok(asg[0].unassigned_at);
  // Aynı bileklik yeni profile atanabilir
  const np = await mkProfile(o, 'Yeni');
  assert.equal((await pair(o, np.id, { device_id: o.deviceId })).status, 201);
});

t('silinen profile bileklik eşleştirilemez/taşınamaz (404)', async () => {
  const u = await register();
  const p = await mkProfile(u); const q = await mkProfile(u, 'Q');
  const d = await mkDevice(u);
  await api(`/profiles/${p.id}`, { method: 'DELETE', token: u.token });
  assert.equal((await pair(u, p.id, { device_id: d.id })).status, 404);
  assert.equal((await pair(u, p.id, { device_code: 'GB-NEW-' + uniq(), name: 'n' })).status, 404);
  const tr = await api(`/devices/${d.id}/transfer`, { method: 'PUT', token: u.token, body: { action: 'move', target_profile_id: p.id } });
  assert.equal(tr.status, 404);
  // Başarısız yeni-kayıt eşleştirmesi cihaz kaydını geri sarmalı (transaction)
  const rows = await sql("SELECT COUNT(*) n FROM devices WHERE user_id=? AND device_code LIKE 'GB-NEW-%'", [u.id]);
  assert.equal(Number(rows[0].n), 0, 'eşleştirme başarısızsa cihaz kaydı oluşmamalı');
  assert.ok(q);
});

t('silinen profil erişim izinleri iptal olur; takipçi 404 görür, listede kalmaz', async () => {
  const o = await register(); const f = await register({ role: 'follower' });
  const p = await mkProfile(o);
  const inv = await api(`/profiles/${p.id}/access`, { method: 'POST', token: o.token, body: { viewer_id: f.id } });
  assert.equal(inv.status, 201, inv.text);
  const acc = await api(`/me/access/${inv.json.data.id}`, { method: 'PUT', token: f.token, body: { action: 'accept' } });
  assert.equal(acc.status, 200, acc.text);
  assert.equal((await api(`/profiles/${p.id}`, { token: f.token })).status, 200);
  assert.deepEqual((await api('/profiles', { token: f.token })).json.data.profiles.map((x) => x.id), [p.id]);
  await api(`/profiles/${p.id}`, { method: 'DELETE', token: o.token });
  assert.equal((await api(`/profiles/${p.id}`, { token: f.token })).status, 404);
  assert.equal((await api(`/profiles/${p.id}/measurements/latest`, { token: f.token })).status, 404);
  assert.equal((await api('/profiles', { token: f.token })).json.data.profiles.length, 0);
  const st = await sql('SELECT status, revoked_at FROM access_permissions WHERE profile_id=?', [p.id]);
  assert.equal(st[0].status, 'revoked'); assert.ok(st[0].revoked_at);
  // Silinmiş profilin izni yeniden davet edilemez
  assert.equal((await api(`/profiles/${p.id}/access`, { method: 'POST', token: o.token, body: { viewer_id: f.id } })).status, 404);
});

t('takipçi: kota tüketmez; yazma 403; sahibi olmayan profil güncelleyemez', async () => {
  const o = await register(); const f = await register({ role: 'follower' });
  const p = await mkProfile(o);
  const inv = await api(`/profiles/${p.id}/access`, { method: 'POST', token: o.token, body: { viewer_id: f.id } });
  await api(`/me/access/${inv.json.data.id}`, { method: 'PUT', token: f.token, body: { action: 'accept' } });
  const l = await api('/profiles', { token: f.token });
  assert.equal(l.json.data.remaining_slots, 5, 'follower için de max-kendi sayısı (5)');
  assert.equal((await api(`/profiles/${p.id}`, { method: 'PUT', token: f.token, body: { first_name: 'h', last_name: 'k', description: null } })).status, 403);
  const lo = await api('/profiles', { token: o.token });
  assert.equal(lo.json.data.remaining_slots, 4);
});

t('silinen profilde ölçüm kayıtları korunur (hard delete yok)', async () => {
  const o = await ownerWithDevice();
  const r = await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: { measurements: [sample()] } });
  assert.equal(r.status, 200, r.text);
  await api(`/profiles/${o.profileId}`, { method: 'DELETE', token: o.token });
  const m = await sql('SELECT profile_id FROM measurements WHERE device_id=?', [o.deviceId]);
  assert.equal(m.length, 1); assert.equal(String(m[0].profile_id), o.profileId);
});

t('profil silinince fotoğraf dosyası diskten silinir ve alan temizlenir', async () => {
  const u = await register(); const p = await mkProfile(u);
  assert.equal((await putPhoto(u.token, p.id, makePng(100))).status, 200);
  const key = await photoKey(p.id);
  assert.ok(photoFiles().includes(key));
  await api(`/profiles/${p.id}`, { method: 'DELETE', token: u.token });
  assert.ok(!photoFiles().includes(key), 'dosya silinmeli');
  const row = (await sql('SELECT photo_key, photo_content_type FROM profiles WHERE id=?', [p.id]))[0];
  assert.equal(row.photo_key, null); assert.equal(row.photo_content_type, null);
});

t('bozuk JSON gövde 400; JSON olmayan Content-Type ile POST profil 422', async () => {
  const u = await register();
  const bad = await api('/profiles', { method: 'POST', token: u.token, body: '{"first_name":', headers: { 'Content-Type': 'application/json' } });
  assert.ok([400, 422].includes(bad.status), String(bad.status));
  assert.notEqual(bad.status, 500);
  const txt = await api('/profiles', { method: 'POST', token: u.token, body: 'first_name=A', headers: { 'Content-Type': 'text/plain' } });
  assert.equal(txt.status, 422);
});

t('eşzamanlı sil + sil: biri 200 diğeri 404', async () => {
  const u = await register(); const p = await mkProfile(u);
  const rs = await Promise.all([1, 2, 3].map(() => api(`/profiles/${p.id}`, { method: 'DELETE', token: u.token })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 404, 404]);
});

await runSuite('profiles', cases);
