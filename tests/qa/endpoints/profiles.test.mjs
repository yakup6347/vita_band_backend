// profiles/access uç sözleşme testleri (endpoint.md §1, §9, §14.1-14.6).
//   bash tests/qa/reset-db.sh qa_ep_profiles_test
//   QA_DB=qa_ep_profiles_test node tests/qa/endpoints/profiles.test.mjs
import assert from 'node:assert/strict';
import { api, runSuite, pool, sample } from '../harness.mjs';
import * as H from '../harness.mjs';
import {
  PNG, JPEG, WEBP, photoFiles, isIso, isId, keysOf, okEnv, errEnv, checkProfile, checkAccess, mk, mkProfile,
  upload, getPhoto, invite, respond, accept, revoke, dbRow,
} from './profiles.helpers.mjs';

const P = (u, body) => api('/profiles', { method: 'POST', token: u.token, body });
const eq = assert.equal;

const cases = [];
const t = (title, fn) => cases.push([title, fn]);

// ------------------------------------------------------------------ POST /profiles
t('POST /profiles: mutlu yol, zarf, anahtar kümesi, kırpma, null açıklama', async () => {
  const u = await mk();
  const r = await P(u, { first_name: '  Ayşe ', last_name: ' Kılınç  ', description: 'Annem' });
  okEnv(r, 201, 'Profil oluşturuldu.');
  keysOf(r.json.data, ['profile']);
  const p = r.json.data.profile;
  checkProfile(p);
  eq(p.user_id, u.id); eq(p.first_name, 'Ayşe'); eq(p.last_name, 'Kılınç'); eq(p.description, 'Annem');
  eq(p.created_at, p.updated_at);
  assert.ok(Math.abs(Date.now() - Date.parse(p.created_at)) < 60000);
  eq(r.headers.get('cache-control'), 'private, no-store'); // §9.5 kimlik doğrulamalı yanıtlar
  assert.match(r.headers.get('vary') || '', /Authorization/i);
  for (const d of [undefined, '', '   ', null]) {
    const x = await P(u, d === undefined ? { first_name: 'A', last_name: 'B' } : { first_name: 'A', last_name: 'B', description: d });
    eq(x.status, 201, x.text); eq(x.json.data.profile.description, null, `description=${JSON.stringify(d)}`);
    await api(`/profiles/${x.json.data.profile.id}`, { method: 'DELETE', token: u.token });
  }
  const d2 = await P(u, { first_name: 'A', last_name: 'B', description: '  not  ' });
  eq(d2.json.data.profile.description, 'not');
});
t('POST /profiles: istemci id/user_id/photo_url/created_at gönderse de yok sayılır', async () => {
  const u = await mk(); const o = await mk();
  const r = await P(u, { first_name: 'A', last_name: 'B', id: '999999', user_id: o.id, photo_url: '/x', created_at: '2000-01-01T00:00:00.000Z', updated_at: '2000-01-01T00:00:00.000Z' });
  eq(r.status, 201, r.text);
  const p = r.json.data.profile;
  eq(p.user_id, u.id); assert.notEqual(p.id, '999999'); eq(p.photo_url, null); assert.ok(p.created_at.startsWith(String(new Date().getUTCFullYear())));
});
t('POST /profiles: 401 token yok / bozuk', async () => {
  for (const h of [{}, { Authorization: 'Bearer' }, { Authorization: 'Bearer garbage' }, { Authorization: 'Basic abc' }, { Authorization: 'garbage' }]) {
    const r = await api('/profiles', { method: 'POST', headers: h, body: { first_name: 'A', last_name: 'B' } });
    errEnv(r, 401, 'UNAUTHORIZED');
  }
});
t('POST /profiles: follower 403 FORBIDDEN, kayıt oluşmaz', async () => {
  const f = await mk('follower');
  errEnv(await P(f, { first_name: 'A', last_name: 'B' }), 403, 'FORBIDDEN');
  const [[n]] = await pool.query('SELECT COUNT(*) n FROM profiles WHERE user_id = ?', [f.id]); eq(Number(n.n), 0);
});
t('POST /profiles: ad/soyad doğrulaması 422 + details[].field', async () => {
  const u = await mk();
  for (const f of ['first_name', 'last_name']) {
    const base = { first_name: 'A', last_name: 'B' };
    for (const bad of [undefined, null, '', '   ', 5, true, {}, [], 'x'.repeat(101), ` ${'x'.repeat(101)} `]) {
      const body = { ...base }; if (bad !== undefined) body[f] = bad; else delete body[f];
      errEnv(await P(u, body), 422, 'VALIDATION_ERROR', f);
    }
    eq((await P(u, { ...base, [f]: 'x'.repeat(100) })).status, 201, `${f} 100 karakter kabul`);
    const all = await api('/profiles', { token: u.token });
    for (const p of all.json.data.profiles) await api(`/profiles/${p.id}`, { method: 'DELETE', token: u.token });
  }
  const both = await P(u, {});
  errEnv(both, 422, 'VALIDATION_ERROR', 'first_name');
  assert.ok(both.json.error.details.some((d) => d.field === 'last_name'), 'her iki alan bildirilir');
  for (const d of both.json.error.details) { assert.equal(typeof d.field, 'string'); assert.equal(typeof d.reason, 'string'); }
  const [[n]] = await pool.query('SELECT COUNT(*) n FROM profiles WHERE user_id = ? AND deleted_at IS NULL', [u.id]); eq(Number(n.n), 0, 'hatalı istek kayıt bırakmaz');
});
t('POST /profiles: description doğrulaması (500 sınırı, tür)', async () => {
  const u = await mk();
  for (const bad of ['x'.repeat(501), 5, true, {}, []]) errEnv(await P(u, { first_name: 'A', last_name: 'B', description: bad }), 422, 'VALIDATION_ERROR', 'description');
  const ok = await P(u, { first_name: 'A', last_name: 'B', description: 'x'.repeat(500) });
  eq(ok.status, 201, ok.text); eq(ok.json.data.profile.description.length, 500);
});
t('POST /profiles: karakter sayımı (belgede "karakter"): 100 emoji ad kabul edilmeli (bilinen UTF-16 sorunu)', async () => {
  const u = await mk();
  const r = await P(u, { first_name: '😀'.repeat(100), last_name: 'B' });
  eq(r.status, 201, `100 emoji (100 karakter) reddedildi: ${r.text}`);
});
t('POST /profiles: bozuk JSON 400 BAD_REQUEST, dizi gövde 422', async () => {
  const u = await mk();
  errEnv(await api('/profiles', { method: 'POST', token: u.token, body: '{bad json' }), 400, 'BAD_REQUEST');
  const r = await api('/profiles', { method: 'POST', token: u.token, body: [] });
  eq(r.status, 422, r.text);
  errEnv(await api('/profiles', { method: 'POST', token: u.token, body: 'x'.repeat(110 * 1024), headers: { 'Content-Type': 'application/json' } }), 413, 'PAYLOAD_TOO_LARGE');
});
t('POST /profiles: 6. profil 409 (belge örneğiyle aynı details), silinince yer açılır, eşzamanlı istekte de sınır aşılmaz', async () => {
  const u = await mk();
  for (let i = 0; i < 5; i++) await mkProfile(u);
  const r = await P(u, { first_name: 'A', last_name: 'B' });
  errEnv(r, 409, 'CONFLICT', 'profiles');
  eq(r.json.message, 'Bir hesapta en fazla 5 profil olabilir.');
  assert.deepEqual(r.json.error.details, [{ field: 'profiles', reason: 'Profil sınırına ulaşıldı.', max: 5 }]);
  const list = (await api('/profiles', { token: u.token })).json.data.profiles;
  eq((await api(`/profiles/${list[0].id}`, { method: 'DELETE', token: u.token })).status, 200);
  eq((await P(u, { first_name: 'A', last_name: 'B' })).status, 201, 'silinen sınırdan düşer');
  const u2 = await mk();
  for (let i = 0; i < 3; i++) await mkProfile(u2);
  const rs = await Promise.all(Array.from({ length: 6 }, () => P(u2, { first_name: 'A', last_name: 'B' })));
  eq(rs.filter((x) => x.status === 201).length, 2); eq(rs.filter((x) => x.status === 409).length, 4);
  const [[n]] = await pool.query('SELECT COUNT(*) n FROM profiles WHERE user_id = ? AND deleted_at IS NULL', [u2.id]); eq(Number(n.n), 5);
});

// ------------------------------------------------------------------ GET /profiles
t('GET /profiles: mutlu yol, şekil, sıra, max_profiles/remaining_slots', async () => {
  const u = await mk();
  const empty = await api('/profiles', { token: u.token });
  okEnv(empty, 200, 'Profiller getirildi.');
  keysOf(empty.json.data, ['profiles', 'max_profiles', 'remaining_slots']);
  assert.deepEqual(empty.json.data.profiles, []); eq(empty.json.data.max_profiles, 5); eq(empty.json.data.remaining_slots, 5);
  const a = await mkProfile(u, { first_name: 'Birinci' }); const b = await mkProfile(u, { first_name: 'İkinci' }); const c = await mkProfile(u, { first_name: 'Üçüncü' });
  await upload(b.id, PNG, { token: u.token });
  const r = await api('/profiles', { token: u.token });
  eq(typeof r.json.data.max_profiles, 'number'); eq(r.json.data.remaining_slots, 2);
  assert.deepEqual(r.json.data.profiles.map((p) => p.id), [a.id, b.id, c.id]);
  r.json.data.profiles.forEach((p) => checkProfile(p, { photo: p.id === b.id }));
  eq(r.headers.get('cache-control'), 'private, no-store');
});
t('GET /profiles: 401', async () => {
  errEnv(await api('/profiles'), 401, 'UNAUTHORIZED');
  errEnv(await api('/profiles', { headers: { Authorization: 'Bearer x.y.z' } }), 401, 'UNAUTHORIZED');
});
t('GET /profiles: başkasının/silinmiş profil görünmez; follower boş liste + kota değerleri', async () => {
  const u = await mk(); const o = await mk(); const f = await mk('follower');
  await mkProfile(o); const d = await mkProfile(u); await api(`/profiles/${d.id}`, { method: 'DELETE', token: u.token });
  const r = await api('/profiles', { token: u.token }); assert.deepEqual(r.json.data.profiles, []); eq(r.json.data.remaining_slots, 5);
  const fr = await api('/profiles', { token: f.token }); okEnv(fr, 200);
  assert.deepEqual(fr.json.data.profiles, []); eq(fr.json.data.max_profiles, 5); eq(fr.json.data.remaining_slots, 5);
});
t('GET /profiles: yalnız kabul edilmiş izinle paylaşılan profiller (pending/rejected/revoked görünmez), kota tüketmez', async () => {
  const o = await mk(); const v = await mk('follower'); const own = await mk('monitored');
  const [p1, p2, p3, p4] = [await mkProfile(o), await mkProfile(o), await mkProfile(o), await mkProfile(o)];
  const a1 = await invite(o, v, p1.id), a2 = await invite(o, v, p2.id), a3 = await invite(o, v, p3.id); await invite(o, v, p4.id);
  const list = async () => (await api('/profiles', { token: v.token })).json.data.profiles.map((p) => p.id);
  assert.deepEqual(await list(), [], 'pending görünmez');
  await accept(v, a1); eq((await respond(v, a2, 'reject')).status, 200); await accept(v, a3); eq((await revoke(o, a3)).status, 200);
  assert.deepEqual(await list(), [p1.id]);
  // monitored viewer: kendi profilleri + paylaşılan; remaining_slots yalnız kendi
  await mkProfile(own); await mkProfile(own);
  const a = await invite(o, own, p4.id); await accept(own, a);
  const r = await api('/profiles', { token: own.token });
  eq(r.json.data.profiles.length, 3); eq(r.json.data.remaining_slots, 3);
  const sh = r.json.data.profiles.find((p) => p.id === p4.id); eq(sh.user_id, o.id);
});

// ------------------------------------------------------------------ GET /profiles/:id
t('GET /profiles/:id: mutlu yol + zarf', async () => {
  const u = await mk(); const p = await mkProfile(u, { description: 'd' });
  const r = await api(`/profiles/${p.id}`, { token: u.token });
  okEnv(r, 200, 'Profil getirildi.'); keysOf(r.json.data, ['profile']); checkProfile(r.json.data.profile);
  assert.deepEqual(r.json.data.profile, p);
});
t('GET /profiles/:id: 401, 400 (sayı değil), 404 (olmayan/başkasının/silinmiş)', async () => {
  const u = await mk(); const o = await mk(); const p = await mkProfile(u); const op = await mkProfile(o);
  errEnv(await api(`/profiles/${p.id}`), 401, 'UNAUTHORIZED');
  for (const bad of ['abc', '0', '-1', '1.5', '1e3', '01', '%20']) errEnv(await api(`/profiles/${bad}`, { token: u.token }), 400, 'BAD_REQUEST');
  errEnv(await api('/profiles/99999999', { token: u.token }), 404, 'NOT_FOUND');
  errEnv(await api(`/profiles/${op.id}`, { token: u.token }), 404, 'NOT_FOUND');
  const d = await mkProfile(u); await api(`/profiles/${d.id}`, { method: 'DELETE', token: u.token });
  errEnv(await api(`/profiles/${d.id}`, { token: u.token }), 404, 'NOT_FOUND');
});
t('GET /profiles/:id: izleyici durumları (accepted 200; pending/rejected/revoked/izinsiz 404); aynı JWT ile canlı etki', async () => {
  const o = await mk(); const p = await mkProfile(o); const v = await mk('follower'); const x = await mk('follower');
  const get = async (tok = v) => (await api(`/profiles/${p.id}`, { token: tok.token })).status;
  eq(await get(x), 404);
  const id = await invite(o, v, p.id); eq(await get(), 404, 'pending');
  eq((await respond(v, id, 'reject')).status, 200); eq(await get(), 404, 'rejected');
  eq((await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_id: p.id } })).status, 201);
  await accept(v, id); eq(await get(), 200, 'accepted, aynı JWT');
  const g = await api(`/profiles/${p.id}`, { token: v.token }); eq(g.json.data.profile.user_id, o.id);
  eq((await revoke(o, id)).status, 200); eq(await get(), 404, 'revoked: ilk istek');
});

// ------------------------------------------------------------------ PUT /profiles/:id
t('PUT /profiles/:id: tam değiştirme mutlu yol, fotoğraf korunur, updated_at', async () => {
  const u = await mk(); const p = await mkProfile(u, { description: 'eski' });
  await upload(p.id, PNG, { token: u.token });
  await new Promise((r) => setTimeout(r, 20));
  const r = await api(`/profiles/${p.id}`, { method: 'PUT', token: u.token, body: { first_name: ' Yeni ', last_name: 'Ad', description: null } });
  okEnv(r, 200, 'Profil güncellendi.'); keysOf(r.json.data, ['profile']);
  const q = r.json.data.profile; checkProfile(q, { photo: true });
  eq(q.first_name, 'Yeni'); eq(q.description, null); eq(q.id, p.id); eq(q.created_at, p.created_at);
  assert.ok(Date.parse(q.updated_at) >= Date.parse(p.updated_at));
  const e = await api(`/profiles/${p.id}`, { method: 'PUT', token: u.token, body: { first_name: 'A', last_name: 'B', description: '' } });
  eq(e.json.data.profile.description, null, 'boş metin null');
});
t('PUT /profiles/:id: eksik anahtar 422 (her biri), alan doğrulaması', async () => {
  const u = await mk(); const p = await mkProfile(u, { description: 'keep' });
  const full = { first_name: 'A', last_name: 'B', description: 'x' };
  for (const k of ['first_name', 'last_name', 'description']) {
    const b = { ...full }; delete b[k];
    errEnv(await api(`/profiles/${p.id}`, { method: 'PUT', token: u.token, body: b }), 422, 'VALIDATION_ERROR', k);
  }
  errEnv(await api(`/profiles/${p.id}`, { method: 'PUT', token: u.token, body: {} }), 422, 'VALIDATION_ERROR', 'description');
  for (const [f, bad] of [['first_name', ''], ['first_name', 'x'.repeat(101)], ['last_name', null], ['last_name', 3], ['description', 'x'.repeat(501)], ['description', 5]])
    errEnv(await api(`/profiles/${p.id}`, { method: 'PUT', token: u.token, body: { ...full, [f]: bad } }), 422, 'VALIDATION_ERROR', f);
  eq((await api(`/profiles/${p.id}`, { token: u.token })).json.data.profile.description, 'keep', 'hatalı PUT veri değiştirmez');
});
t('PUT /profiles/:id: 401, 403 follower, 404 başkası/silinmiş/olmayan, 400 id; izleyici yazamaz; user_id/photo_url değişmez', async () => {
  const o = await mk(); const p = await mkProfile(o); const body = { first_name: 'Z', last_name: 'Z', description: null };
  eq((await api(`/profiles/${p.id}`, { method: 'PUT', body })).status, 401);
  const f = await mk('follower'); const id = await invite(o, f, p.id); await accept(f, id);
  errEnv(await api(`/profiles/${p.id}`, { method: 'PUT', token: f.token, body }), 403, 'FORBIDDEN');
  const m = await mk(); const mid = await invite(o, m, p.id); await accept(m, mid);
  errEnv(await api(`/profiles/${p.id}`, { method: 'PUT', token: m.token, body }), 404, 'NOT_FOUND');
  const x = await mk();
  errEnv(await api(`/profiles/${p.id}`, { method: 'PUT', token: x.token, body }), 404, 'NOT_FOUND');
  errEnv(await api('/profiles/99999999', { method: 'PUT', token: o.token, body }), 404, 'NOT_FOUND');
  errEnv(await api('/profiles/abc', { method: 'PUT', token: o.token, body }), 400, 'BAD_REQUEST');
  const r = await api(`/profiles/${p.id}`, { method: 'PUT', token: o.token, body: { ...body, user_id: x.id, photo_url: '/hack', id: '1' } });
  eq(r.status, 200); eq(r.json.data.profile.user_id, o.id); eq(r.json.data.profile.photo_url, null); eq(r.json.data.profile.id, p.id);
  const d = await mkProfile(o); await api(`/profiles/${d.id}`, { method: 'DELETE', token: o.token });
  errEnv(await api(`/profiles/${d.id}`, { method: 'PUT', token: o.token, body }), 404, 'NOT_FOUND');
  eq((await api(`/profiles/${p.id}`, { token: f.token })).json.data.profile.first_name, 'Z');
});

// ------------------------------------------------------------------ DELETE /profiles/:id
t('DELETE /profiles/:id: mutlu yol, şekil, sonraki tüm uçlar 404, ikinci silme 404', async () => {
  const u = await mk(); const p = await mkProfile(u);
  const r = await api(`/profiles/${p.id}`, { method: 'DELETE', token: u.token });
  okEnv(r, 200, 'Profil silindi.'); keysOf(r.json.data, ['id', 'deleted_at']);
  eq(r.json.data.id, p.id); assert.ok(isIso(r.json.data.deleted_at));
  for (const [m, path] of [['GET', ''], ['PUT', ''], ['DELETE', ''], ['GET', '/photo'], ['DELETE', '/photo'], ['GET', '/measurements/latest'], ['GET', '/thresholds'], ['GET', '/summary'], ['GET', '/events']]) {
    const x = await api(`/profiles/${p.id}${path}`, { method: m, token: u.token, body: m === 'PUT' ? { first_name: 'A', last_name: 'B', description: null } : undefined });
    errEnv(x, 404, 'NOT_FOUND');
  }
  eq((await upload(p.id, PNG, { token: u.token })).status, 404);
  eq((await api('/me/access', { method: 'POST', token: u.token, body: { viewer_id: (await mk()).id, profile_id: p.id } })).status, 404);
  assert.deepEqual((await api('/profiles', { token: u.token })).json.data.profiles, []);
});
t('DELETE /profiles/:id: 401, 403 follower, 404 başkası, 400 id, izleyici silemez', async () => {
  const o = await mk(); const p = await mkProfile(o);
  eq((await api(`/profiles/${p.id}`, { method: 'DELETE' })).status, 401);
  const f = await mk('follower'); await accept(f, await invite(o, f, p.id));
  errEnv(await api(`/profiles/${p.id}`, { method: 'DELETE', token: f.token }), 403, 'FORBIDDEN');
  const m = await mk(); await accept(m, await invite(o, m, p.id));
  errEnv(await api(`/profiles/${p.id}`, { method: 'DELETE', token: m.token }), 404, 'NOT_FOUND');
  errEnv(await api('/profiles/abc', { method: 'DELETE', token: o.token }), 400, 'BAD_REQUEST');
  eq((await api(`/profiles/${p.id}`, { token: o.token })).status, 200);
});
t('DELETE /profiles/:id: yumuşak silme (satır kalır), fotoğraf dosyası silinir, ölçüm kayıtları korunur, bileklik ayrılır', async () => {
  const o = await H.ownerWithDevice();
  const m = await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: { measurements: [sample()] } });
  eq(m.status, 200, m.text);
  eq((await upload(o.profileId, PNG, { token: o.token })).status, 200);
  const before = photoFiles().length;
  const [[{ n: mBefore }]] = await pool.query('SELECT COUNT(*) n FROM measurements WHERE profile_id = ?', [o.profileId]);
  assert.ok(Number(mBefore) >= 1, 'ölçüm profile bağlı');
  eq((await api(`/profiles/${o.profileId}`, { method: 'DELETE', token: o.token })).status, 200);
  const [[row]] = await pool.query('SELECT deleted_at, photo_key FROM profiles WHERE id = ?', [o.profileId]);
  assert.ok(row && row.deleted_at, 'satır kalır, deleted_at dolu'); eq(row.photo_key, null);
  eq(photoFiles().length, before - 1, 'fotoğraf dosyası silindi');
  const [[{ n: mAfter }]] = await pool.query('SELECT COUNT(*) n FROM measurements WHERE profile_id = ?', [o.profileId]);
  eq(Number(mAfter), Number(mBefore), 'ölçümler silinmez');
  const [[dev]] = await pool.query('SELECT profile_id FROM devices WHERE id = ?', [o.deviceId]); eq(dev.profile_id, null, 'bileklik ayrıldı');
  const dl = await api('/me/devices', { token: o.token }); eq(dl.status, 200);
  const d = dl.json.data.devices.find((x) => x.id === o.deviceId); assert.ok(d, 'cihaz hesapta kalır');
  assert.ok(d.profile_id === null || d.profile_id === undefined);
  const np = await P(o, { first_name: 'Ayşe', last_name: 'Test' }); eq(np.status, 201, 'aynı kişi için yeni profil açılabilir');
});
t('DELETE /profiles/:id: bekleyen/kabul edilmiş izinler iptal edilir; izleyici 404; bekleyen davet kabul edilemez; kayıtlar listede kalır', async () => {
  const o = await mk(); const p = await mkProfile(o); const keep = await mkProfile(o);
  const v1 = await mk('follower'); const v2 = await mk('follower');
  const a1 = await invite(o, v1, p.id), a2 = await invite(o, v2, p.id), k = await invite(o, v1, keep.id);
  await accept(v1, a1); await accept(v1, k);
  eq((await api(`/profiles/${p.id}`, { method: 'DELETE', token: o.token })).status, 200);
  eq((await api(`/profiles/${p.id}`, { token: v1.token })).status, 404);
  errEnv(await respond(v2, a2, 'accept'), 409, 'CONFLICT');
  const out = (await api('/me/access', { token: o.token })).json.data.outgoing;
  const r1 = out.find((x) => x.id === a1), r2 = out.find((x) => x.id === a2), rk = out.find((x) => x.id === k);
  checkAccess(r1, 'revoked'); checkAccess(r2, 'revoked'); assert.ok(isIso(r1.revoked_at)); eq(rk.status, 'accepted', 'diğer profilin izni etkilenmez');
  eq((await api(`/profiles/${keep.id}`, { token: v1.token })).status, 200);
});
t('DELETE /profiles/:id: profil silme yazıldığı gibi tek seferlik (deleted_at değişmez)', async () => {
  const u = await mk(); const p = await mkProfile(u);
  const r = await api(`/profiles/${p.id}`, { method: 'DELETE', token: u.token });
  const [[a]] = await pool.query('SELECT deleted_at FROM profiles WHERE id = ?', [p.id]);
  eq((await api(`/profiles/${p.id}`, { method: 'DELETE', token: u.token })).status, 404);
  const [[b]] = await pool.query('SELECT deleted_at FROM profiles WHERE id = ?', [p.id]);
  eq(String(a.deleted_at), String(b.deleted_at));
  assert.ok(isIso(r.json.data.deleted_at));
});

// ------------------------------------------------------------------ PHOTO
t('PUT /profiles/:id/photo: JPEG/PNG/WebP mutlu yol, data.profile şekli, photo_url, GET baytlar+başlıklar', async () => {
  const u = await mk();
  for (const [buf, ct, fn] of [[JPEG, 'image/jpeg', 'a.jpg'], [PNG, 'image/png', 'a.png'], [WEBP, 'image/webp', 'a.webp']]) {
    const p = await mkProfile(u);
    const r = await upload(p.id, buf, { token: u.token, filename: fn, type: ct });
    okEnv(r, 200, 'Profil fotoğrafı güncellendi.'); keysOf(r.json.data, ['profile']); checkProfile(r.json.data.profile, { photo: true });
    const g = await getPhoto(p.id, u.token);
    eq(g.status, 200); eq(g.headers.get('content-type'), ct); assert.ok(g.buf.equals(buf), 'bayt eşitliği');
    eq(g.headers.get('cache-control'), 'private, no-store'); assert.match(g.headers.get('vary') || '', /Authorization/i);
    eq(g.headers.get('x-content-type-options'), 'nosniff'); eq(g.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    const gp = await api(`/profiles/${p.id}`, { token: u.token }); eq(gp.json.data.profile.photo_url, r.json.data.profile.photo_url);
    eq((await api('/profiles', { token: u.token })).json.data.profiles.find((x) => x.id === p.id).photo_url, r.json.data.profile.photo_url);
    await api(`/profiles/${p.id}`, { method: 'DELETE', token: u.token });
  }
});
t('GET /profiles/:id/photo: Range/koşullu istek yok sayılır (200 tam dosya); fotoğraf yoksa 404; 401; 400', async () => {
  const u = await mk(); const p = await mkProfile(u);
  errEnv(await api(`/profiles/${p.id}/photo`, { token: u.token }), 404, 'NOT_FOUND');
  errEnv(await api(`/profiles/${p.id}/photo`), 401, 'UNAUTHORIZED');
  errEnv(await api('/profiles/abc/photo', { token: u.token }), 400, 'BAD_REQUEST');
  await upload(p.id, PNG, { token: u.token });
  const res = await fetch(`${H.baseUrl}/profiles/${p.id}/photo`, { headers: { Authorization: `Bearer ${u.token}`, Range: 'bytes=0-3', 'If-None-Match': '*', 'If-Match': 'x' } });
  eq(res.status, 200); eq(Buffer.from(await res.arrayBuffer()).length, PNG.length);
  const raw = await fetch(`${H.baseUrl}/profiles/${p.id}/photo`, { headers: { Authorization: 'Bearer nope' } }); eq(raw.status, 401);
});
t('PUT photo: değiştirme eski dosyayı siler, photo_url ?v= değişir; DELETE photo idempotent ve dosyayı siler', async () => {
  const u = await mk(); const p = await mkProfile(u);
  const base = photoFiles().length;
  const a = await upload(p.id, PNG, { token: u.token }); eq(photoFiles().length, base + 1);
  await new Promise((r) => setTimeout(r, 15));
  const b = await upload(p.id, JPEG, { token: u.token, type: 'image/jpeg', filename: 'a.jpg' });
  eq(photoFiles().length, base + 1, 'eski dosya silindi');
  assert.notEqual(a.json.data.profile.photo_url, b.json.data.profile.photo_url);
  eq((await getPhoto(p.id, u.token)).headers.get('content-type'), 'image/jpeg');
  const d = await api(`/profiles/${p.id}/photo`, { method: 'DELETE', token: u.token });
  okEnv(d, 200); keysOf(d.json.data, ['profile']); checkProfile(d.json.data.profile); eq(d.json.data.profile.photo_url, null);
  eq(photoFiles().length, base, 'dosya diskten silindi');
  eq((await getPhoto(p.id, u.token)).status, 404);
  const d2 = await api(`/profiles/${p.id}/photo`, { method: 'DELETE', token: u.token });
  okEnv(d2, 200); eq(d2.json.data.profile.photo_url, null);
});
t('PUT photo: geçersiz içerik 422 (metin, <12 bayt, GIF, sahte MIME/uzantı), içerik MIME/ada bakılmaksızın belirlenir', async () => {
  const u = await mk(); const p = await mkProfile(u);
  const bad = [['metin', Buffer.from('hello world, not an image at all'), 'image/png', 'a.png'], ['kısa', Buffer.from([0xff, 0xd8, 0xff]), 'image/jpeg', 'a.jpg'],
    ['GIF', Buffer.from('GIF89a' + '\0'.repeat(30), 'binary'), 'image/gif', 'a.gif'], ['boş', Buffer.alloc(0), 'image/png', 'a.png'],
    ['svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'image/png', 'a.png']];
  for (const [n, buf, type, filename] of bad) { const r = await upload(p.id, buf, { token: u.token, type, filename }); errEnv(r, 422, 'VALIDATION_ERROR', 'photo'); }
  eq((await api(`/profiles/${p.id}`, { token: u.token })).json.data.profile.photo_url, null, 'hatalı yükleme kayıt değiştirmez');
  // PNG baytları, JPEG MIME + .txt adıyla -> içeriğe bakılır, kabul
  const ok = await upload(p.id, PNG, { token: u.token, type: 'text/plain', filename: 'x.txt' }); eq(ok.status, 200, ok.text);
  eq((await getPhoto(p.id, u.token)).headers.get('content-type'), 'image/png');
  eq(photoFiles().filter((f) => !/^[0-9a-f]{32}\.(jpg|png|webp)$/.test(f)).length, 0);
});
t('PUT photo: boyut sınırı 2 MB (tam sınır kabul, +1 bayt 413 PAYLOAD_TOO_LARGE)', async () => {
  const u = await mk(); const p = await mkProfile(u);
  const big = (n) => Buffer.concat([PNG, Buffer.alloc(n - PNG.length)]);
  const ok = await upload(p.id, big(2 * 1024 * 1024), { token: u.token }); eq(ok.status, 200, ok.text.slice(0, 200));
  const before = photoFiles().length;
  const r = await upload(p.id, big(2 * 1024 * 1024 + 1), { token: u.token }); errEnv(r, 413, 'PAYLOAD_TOO_LARGE');
  eq(photoFiles().length, before, 'dosya yazılmaz');
  errEnv(await upload(p.id, big(5 * 1024 * 1024), { token: u.token }), 413, 'PAYLOAD_TOO_LARGE');
});
t('PUT photo: yanlış alan adı / ikinci dosya / ek alan / dosyasız / multipart olmayan istek 422', async () => {
  const u = await mk(); const p = await mkProfile(u);
  errEnv(await upload(p.id, PNG, { token: u.token, field: 'file' }), 422, 'VALIDATION_ERROR');
  errEnv(await upload(p.id, PNG, { token: u.token, second: true }), 422, 'VALIDATION_ERROR');
  errEnv(await upload(p.id, PNG, { token: u.token, extra: 'note' }), 422, 'VALIDATION_ERROR');
  errEnv(await upload(p.id, null, { token: u.token }), 422, 'VALIDATION_ERROR');
  const j = await api(`/profiles/${p.id}/photo`, { method: 'PUT', token: u.token, body: {} });
  eq(j.status, 422, j.text);
  eq((await api(`/profiles/${p.id}`, { token: u.token })).json.data.profile.photo_url, null);
});
t('PUT photo: 401, 403 follower, 404 başkası/silinmiş/olmayan, 400 id (dosya okunmadan); izleyici yükleyemez/silemez', async () => {
  const o = await mk(); const p = await mkProfile(o);
  errEnv(await upload(p.id, PNG, {}), 401, 'UNAUTHORIZED');
  errEnv(await upload(p.id, PNG, { headers: { Authorization: 'Bearer junk' } }), 401, 'UNAUTHORIZED');
  const f = await mk('follower'); await accept(f, await invite(o, f, p.id));
  errEnv(await upload(p.id, PNG, { token: f.token }), 403, 'FORBIDDEN');
  errEnv(await api(`/profiles/${p.id}/photo`, { method: 'DELETE', token: f.token }), 403, 'FORBIDDEN');
  const m = await mk(); await accept(m, await invite(o, m, p.id));
  errEnv(await upload(p.id, PNG, { token: m.token }), 404, 'NOT_FOUND');
  errEnv(await api(`/profiles/${p.id}/photo`, { method: 'DELETE', token: m.token }), 404, 'NOT_FOUND');
  const x = await mk(); errEnv(await upload(p.id, PNG, { token: x.token }), 404, 'NOT_FOUND');
  errEnv(await upload('99999999', PNG, { token: o.token }), 404, 'NOT_FOUND');
  // geçersiz kimlik + bozuk gövde: kimlik/sahiplik önce
  errEnv(await upload('abc', Buffer.from('junk'), { token: o.token }), 400, 'BAD_REQUEST');
  errEnv(await upload(p.id, Buffer.from('junk'), { token: x.token }), 404, 'NOT_FOUND');
  errEnv(await api('/profiles/abc/photo', { method: 'DELETE', token: o.token }), 400, 'BAD_REQUEST');
  errEnv(await api('/profiles/99999999/photo', { method: 'DELETE', token: o.token }), 404, 'NOT_FOUND');
  errEnv(await api(`/profiles/${p.id}/photo`, { method: 'DELETE' }), 401, 'UNAUTHORIZED');
});
t('GET photo: izleyici durumları (accepted 200 + bayt; pending/rejected/revoked/izinsiz 404), canlı iptal', async () => {
  const o = await mk(); const p = await mkProfile(o); await upload(p.id, PNG, { token: o.token });
  const v = await mk('follower'); const x = await mk('follower');
  const st = async (u = v) => (await getPhoto(p.id, u.token)).status;
  eq(await st(x), 404);
  const id = await invite(o, v, p.id); eq(await st(), 404);
  await respond(v, id, 'reject'); eq(await st(), 404);
  await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_id: p.id } });
  await accept(v, id); const g = await getPhoto(p.id, v.token); eq(g.status, 200); assert.ok(g.buf.equals(PNG));
  await revoke(v, id); eq(await st(), 404, 'izleyici kendi iptalinden sonra');
  eq((await getPhoto(p.id, o.token)).status, 200);
});

// ------------------------------------------------------------------ ACCESS: invite
const checkInvite = (r, o, v, p, status = 201) => {
  okEnv(r, status, 'Erişim isteği gönderildi.');
  checkAccess(r.json.data, 'pending');
  eq(r.json.data.owner_id, o.id); eq(r.json.data.viewer_id, v.id); eq(r.json.data.profile_id, p);
  eq(r.json.data.accepted_at, null); eq(r.json.data.revoked_at, null);
};
t('POST /me/access, /users/:id/access, /profiles/:id/access: mutlu yol ve tek-yol eşdeğerliği', async () => {
  const o = await mk(); const [p1, p2, p3] = [await mkProfile(o), await mkProfile(o), await mkProfile(o)];
  const v = await mk('follower');
  checkInvite(await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_id: p1.id } }), o, v, p1.id);
  checkInvite(await api(`/users/${o.id}/access`, { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_id: p2.id } }), o, v, p2.id);
  checkInvite(await api(`/profiles/${p3.id}/access`, { method: 'POST', token: o.token, body: { viewer_id: v.id } }), o, v, p3.id);
  // yoldaki profil esas alınır
  const w = await mk('follower');
  const r = await api(`/profiles/${p1.id}/access`, { method: 'POST', token: o.token, body: { viewer_id: w.id, profile_id: p2.id } });
  checkInvite(r, o, w, p1.id);
  eq((await api('/me/access', { token: v.token })).json.data.incoming.length, 3);
});
t('POST /me/access: tek aktif profil varsa profile_id otomatik seçilir; birden çoksa 422', async () => {
  const o = await mk(); const p = await mkProfile(o); const v = await mk('follower');
  checkInvite(await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id } }), o, v, p.id);
  const o2 = await mk(); await mkProfile(o2); await mkProfile(o2);
  errEnv(await api('/me/access', { method: 'POST', token: o2.token, body: { viewer_id: v.id } }), 422, 'VALIDATION_ERROR');
  const o3 = await mk(); // profilsiz
  const r = await api('/me/access', { method: 'POST', token: o3.token, body: { viewer_id: v.id } }); eq(r.status, 422, r.text);
});
t('POST access: 401 (üç yol), follower 403 (üç yol), monitored başkasının profili 404', async () => {
  const o = await mk(); const p = await mkProfile(o); const v = await mk('follower'); const f = await mk('follower'); const m = await mk();
  for (const path of ['/me/access', `/users/${o.id}/access`, `/profiles/${p.id}/access`]) {
    const body = { viewer_id: v.id, profile_id: p.id };
    errEnv(await api(path, { method: 'POST', body }), 401, 'UNAUTHORIZED');
    errEnv(await api(path, { method: 'POST', token: 'junk', body }), 401, 'UNAUTHORIZED');
    errEnv(await api(path, { method: 'POST', token: f.token, body }), 403, 'FORBIDDEN');
    errEnv(await api(path, { method: 'POST', token: m.token, body }), 404, 'NOT_FOUND');
  }
  const [[n]] = await pool.query('SELECT COUNT(*) n FROM access_permissions WHERE owner_id = ?', [o.id]); eq(Number(n.n), 0);
});
t('POST /users/:ownerId/access: başka hesap 404, geçersiz id 400, follower 403, kendi id mutlu yol', async () => {
  const o = await mk(); const p = await mkProfile(o); const v = await mk('follower'); const f = await mk('follower'); const x = await mk();
  const body = { viewer_id: v.id, profile_id: p.id };
  errEnv(await api(`/users/${x.id}/access`, { method: 'POST', token: o.token, body }), 404, 'NOT_FOUND');
  for (const bad of ['abc', '0', '-3', '1.5']) errEnv(await api(`/users/${bad}/access`, { method: 'POST', token: o.token, body }), 400, 'BAD_REQUEST');
  errEnv(await api(`/users/${f.id}/access`, { method: 'POST', token: f.token, body }), 403, 'FORBIDDEN');
  errEnv(await api(`/users/${o.id}/access`, { method: 'POST', token: f.token, body }), 403, 'FORBIDDEN');
  checkInvite(await api(`/users/${o.id}/access`, { method: 'POST', token: o.token, body }), o, v, p.id);
});
t('POST access: alan doğrulaması 422 (viewer_id eksik/geçersiz/kendisi, profile_id geçersiz), olmayan hedef 404', async () => {
  const o = await mk(); const p = await mkProfile(o); const v = await mk('follower');
  for (const bad of [undefined, null, '', 'abc', '0', '-1', '1.5', {}, [], true]) {
    const body = { profile_id: p.id }; if (bad !== undefined) body.viewer_id = bad;
    const r = await api('/me/access', { method: 'POST', token: o.token, body }); eq(r.status, 422, `viewer_id=${JSON.stringify(bad)}: ${r.text}`);
    assert.equal(r.json.error.code, 'VALIDATION_ERROR');
  }
  const self = await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: o.id, profile_id: p.id } }); eq(self.status, 422);
  for (const bad of ['abc', '0', -1, 1.5, {}, [], true, null]) {
    const r = await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_id: bad } });
    eq(r.status, 422, `profile_id=${JSON.stringify(bad)}: ${r.text}`);
  }
  errEnv(await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: '99999999', profile_id: p.id } }), 404, 'NOT_FOUND');
  errEnv(await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_id: '99999999' } }), 404, 'NOT_FOUND');
  errEnv(await api('/me/access', { method: 'POST', token: o.token, body: '{bad' }), 400, 'BAD_REQUEST');
  const [[n]] = await pool.query('SELECT COUNT(*) n FROM access_permissions WHERE owner_id = ?', [o.id]); eq(Number(n.n), 0);
});
t('POST access: silinmiş profil 404; başkasının profili 404; yolda geçersiz profil kimliği', async () => {
  const o = await mk(); const p = await mkProfile(o); const v = await mk('follower'); const x = await mk(); const xp = await mkProfile(x);
  errEnv(await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_id: xp.id } }), 404, 'NOT_FOUND');
  const d = await mkProfile(o); await api(`/profiles/${d.id}`, { method: 'DELETE', token: o.token });
  errEnv(await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_id: d.id } }), 404, 'NOT_FOUND');
  errEnv(await api(`/profiles/${d.id}/access`, { method: 'POST', token: o.token, body: { viewer_id: v.id } }), 404, 'NOT_FOUND');
  // endpoint.md §9.1 yoldaki geçersiz profil kimliği için durum belirtmez; 400 (§14.3 ile tutarlı) veya 422 kabul
  const bp = await api('/profiles/abc/access', { method: 'POST', token: o.token, body: { viewer_id: v.id } }); assert.ok([400, 422].includes(bp.status), bp.text);
  void p;
});
t('POST access: yinelenen davet (pending/accepted) 409; rejected/revoked yeniden pending (aynı kayıt, tarihler sıfırlanır)', async () => {
  const o = await mk(); const p = await mkProfile(o); const v = await mk('follower');
  const id = await invite(o, v, p.id);
  for (const path of ['/me/access', `/users/${o.id}/access`, `/profiles/${p.id}/access`]) errEnv(await api(path, { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_id: p.id } }), 409, 'CONFLICT');
  await accept(v, id);
  errEnv(await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_id: p.id } }), 409, 'CONFLICT');
  await revoke(o, id);
  const r = await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_id: p.id } });
  checkInvite(r, o, v, p.id); eq(r.json.data.id, id, 'aynı kayıt yeniden kullanılır');
  eq((await api(`/profiles/${p.id}`, { token: v.token })).status, 404, 'yeniden pending: veri açılmaz');
  eq((await respond(v, id, 'reject')).status, 200);
  const r2 = await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_id: p.id } });
  checkInvite(r2, o, v, p.id); eq(r2.json.data.id, id);
  const [[n]] = await pool.query('SELECT COUNT(*) n FROM access_permissions WHERE profile_id = ? AND viewer_id = ?', [p.id, v.id]); eq(Number(n.n), 1);
});
t('POST access: farklı owner/profil aynı izleyiciye bağımsız kayıt; iki ayrı izleyici aynı profile (çoklu takip)', async () => {
  const o1 = await mk(); const o2 = await mk(); const p1 = await mkProfile(o1); const p2 = await mkProfile(o2);
  const v = await mk('follower'); const w = await mk('follower');
  const a = await invite(o1, v, p1.id), b = await invite(o2, v, p2.id), c = await invite(o1, w, p1.id);
  await accept(v, a); await accept(v, b); await accept(w, c);
  eq((await api(`/profiles/${p1.id}`, { token: v.token })).status, 200); eq((await api(`/profiles/${p2.id}`, { token: v.token })).status, 200);
  eq((await api(`/profiles/${p1.id}`, { token: w.token })).status, 200); eq((await api(`/profiles/${p2.id}`, { token: w.token })).status, 404);
  eq((await api('/profiles', { token: v.token })).json.data.profiles.length, 2);
  eq((await revoke(o1, a)).status, 200);
  eq((await api(`/profiles/${p1.id}`, { token: v.token })).status, 404, 'v p1 kaybeder');
  eq((await api(`/profiles/${p2.id}`, { token: v.token })).status, 200, 'v p2 korur');
  eq((await api(`/profiles/${p1.id}`, { token: w.token })).status, 200, 'w etkilenmez');
});
t('POST access: profile_ids (çoklu) 201 şekli, sayaçlar, kısmi yazım yok, 200 değişmedi, yeniden davet', async () => {
  const o = await mk(); const ps = []; for (let i = 0; i < 5; i++) ps.push(await mkProfile(o));
  const v = await mk('follower'); const ids = ps.map((p) => p.id);
  const r = await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_ids: ids.slice(0, 2) } });
  okEnv(r, 201, 'Erişim isteği gönderildi.'); keysOf(r.json.data, ['permissions', 'created_count', 'reissued_count', 'unchanged_count']);
  eq(r.json.data.permissions.length, 2); r.json.data.permissions.forEach((a, i) => { checkAccess(a, 'pending'); eq(a.profile_id, ids[i]); });
  assert.deepEqual([r.json.data.created_count, r.json.data.reissued_count, r.json.data.unchanged_count], [2, 0, 0]);
  const same = await api(`/users/${o.id}/access`, { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_ids: ids.slice(0, 2) } });
  okEnv(same, 200); assert.deepEqual([same.json.data.created_count, same.json.data.reissued_count, same.json.data.unchanged_count], [0, 0, 2]);
  const mix = await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_ids: ids.slice(0, 3) } });
  okEnv(mix, 201); assert.deepEqual([mix.json.data.created_count, mix.json.data.reissued_count, mix.json.data.unchanged_count], [1, 0, 2]);
  const aid = r.json.data.permissions[0].id; await accept(v, aid); await revoke(o, aid);
  const re = await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_ids: ids.slice(0, 2) } });
  okEnv(re, 201); assert.deepEqual([re.json.data.created_count, re.json.data.reissued_count, re.json.data.unchanged_count], [0, 1, 1]);
  const w = await mk('follower');
  const bad = await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: w.id, profile_ids: [ids[0], '99999999'] } });
  errEnv(bad, 404, 'NOT_FOUND');
  const [[n]] = await pool.query('SELECT COUNT(*) n FROM access_permissions WHERE viewer_id = ?', [w.id]); eq(Number(n.n), 0, 'kısmi davet yok');
  const all = await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: w.id, profile_ids: ids } }); okEnv(all, 201); eq(all.json.data.created_count, 5);
});
t('POST access: profile_ids doğrulaması 422 (boş/null/6 öğe/tekrar/öğe türü/profile_id ile birlikte); başkasının profili 404', async () => {
  const o = await mk(); const p = await mkProfile(o); const v = await mk('follower'); const x = await mk(); const xp = await mkProfile(x);
  const bads = [[], null, 'a', {}, ['1', '2', '3', '4', '5', '6'], [p.id, p.id], [[p.id]], [{}], [null], ['abc'], ['0'], [-1], [1.5], [true]];
  for (const bad of bads) {
    const r = await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_ids: bad } });
    eq(r.status, 422, `profile_ids=${JSON.stringify(bad)}: ${r.text}`); eq(r.json.error.code, 'VALIDATION_ERROR');
  }
  eq((await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_ids: [p.id], profile_id: p.id } })).status, 422);
  eq((await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_ids: [xp.id] } })).status, 404);
  eq((await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: v.id, profile_ids: [p.id, xp.id] } })).status, 404);
  eq((await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: o.id, profile_ids: [p.id] } })).status, 422);
  errEnv(await api('/me/access', { method: 'POST', token: (await mk('follower')).token, body: { viewer_id: v.id, profile_ids: [p.id] } }), 403, 'FORBIDDEN');
  const [[n]] = await pool.query('SELECT COUNT(*) n FROM access_permissions WHERE owner_id = ?', [o.id]); eq(Number(n.n), 0);
});

// ------------------------------------------------------------------ ACCESS: list
t('GET /me/access: şekil, incoming/outgoing ayrımı, her iki rol, üçüncü kişi görmez, 401', async () => {
  const o = await mk(); const p = await mkProfile(o); const v = await mk('follower'); const x = await mk('follower');
  const e = await api('/me/access', { token: v.token }); okEnv(e, 200, 'Erişim izinleri getirildi.'); keysOf(e.json.data, ['incoming', 'outgoing']);
  assert.deepEqual(e.json.data, { incoming: [], outgoing: [] });
  const id = await invite(o, v, p.id);
  const vi = await api('/me/access', { token: v.token }); eq(vi.json.data.incoming.length, 1); eq(vi.json.data.outgoing.length, 0);
  checkAccess(vi.json.data.incoming[0], 'pending'); eq(vi.json.data.incoming[0].id, id);
  const ow = await api('/me/access', { token: o.token }); eq(ow.json.data.outgoing.length, 1); eq(ow.json.data.incoming.length, 0);
  assert.deepEqual(ow.json.data.outgoing[0], vi.json.data.incoming[0]);
  assert.deepEqual((await api('/me/access', { token: x.token })).json.data, { incoming: [], outgoing: [] });
  errEnv(await api('/me/access'), 401, 'UNAUTHORIZED');
  errEnv(await api('/me/access', { token: 'x' }), 401, 'UNAUTHORIZED');
  // monitored hem owner hem viewer olabilir
  const m = await mk(); const mp = await mkProfile(m); const id2 = await invite(o, m, p.id); const id3 = await invite(m, o, mp.id);
  const mm = (await api('/me/access', { token: m.token })).json.data; eq(mm.incoming[0].id, id2); eq(mm.outgoing[0].id, id3);
});
t('GET /me/access: iptal/ret kayıtları tarihçede kalır ama veri açmaz; profil silinince bile listelenir', async () => {
  const o = await mk(); const p = await mkProfile(o); const v = await mk('follower');
  const id = await invite(o, v, p.id); await accept(v, id); await revoke(o, id);
  const r = (await api('/me/access', { token: v.token })).json.data.incoming; eq(r[0].status, 'revoked'); assert.ok(isIso(r[0].accepted_at)); assert.ok(isIso(r[0].revoked_at));
  eq((await api(`/profiles/${p.id}`, { token: v.token })).status, 404);
  eq((await api(`/users/${o.id}/measurements/latest`, { token: v.token })).status, 403);
});

// ------------------------------------------------------------------ ACCESS: respond
t('PUT /me/access/:id + PUT /access/:id: accept/reject mutlu yol, şekil, zarf, tarihler', async () => {
  const o = await mk(); const [p1, p2, p3, p4] = [await mkProfile(o), await mkProfile(o), await mkProfile(o), await mkProfile(o)];
  const v = await mk('follower');
  for (const [pid, action, base, status] of [[p1.id, 'accept', '/me/access', 'accepted'], [p2.id, 'reject', '/me/access', 'rejected'], [p3.id, 'accept', '/access', 'accepted'], [p4.id, 'reject', '/access', 'rejected']]) {
    const id = await invite(o, v, pid);
    const r = await respond(v, id, action, base);
    okEnv(r, 200, 'Erişim isteği güncellendi.'); checkAccess(r.json.data, status);
    eq(r.json.data.id, id); eq(r.json.data.owner_id, o.id); eq(r.json.data.viewer_id, v.id); eq(r.json.data.profile_id, pid);
    if (status === 'accepted') assert.ok(isIso(r.json.data.accepted_at)); else eq(r.json.data.accepted_at, null);
    eq(r.json.data.revoked_at, null);
  }
});
t('PUT access/:id: yalnız davet edilen yanıtlar (owner/üçüncü kişi 403), 401, 404, 400, 422 action', async () => {
  const o = await mk(); const p = await mkProfile(o); const v = await mk('follower'); const x = await mk('follower');
  const id = await invite(o, v, p.id);
  for (const base of ['/me/access', '/access']) {
    errEnv(await respond(o, id, 'accept', base), 403, 'FORBIDDEN');
    errEnv(await respond(x, id, 'accept', base), 403, 'FORBIDDEN');
    errEnv(await api(`${base}/${id}`, { method: 'PUT', body: { action: 'accept' } }), 401, 'UNAUTHORIZED');
    errEnv(await api(`${base}/99999999`, { method: 'PUT', token: v.token, body: { action: 'accept' } }), 404, 'NOT_FOUND');
    for (const bad of ['abc', '0', '-1', '1.5']) errEnv(await api(`${base}/${bad}`, { method: 'PUT', token: v.token, body: { action: 'accept' } }), 400, 'BAD_REQUEST');
    for (const bad of [undefined, null, '', 'ACCEPT', 'approve', 'revoke', 1, true, ['accept']]) {
      const r = await api(`${base}/${id}`, { method: 'PUT', token: v.token, body: bad === undefined ? {} : { action: bad } });
      errEnv(r, 422, 'VALIDATION_ERROR');
    }
  }
  eq((await api('/me/access', { token: v.token })).json.data.incoming[0].status, 'pending', 'başarısız denemeler durumu değiştirmez');
  errEnv(await api(`/me/access/${id}`, { method: 'PUT', token: v.token, body: '{bad' }), 400, 'BAD_REQUEST');
});
t('PUT access/:id: ikinci yanıt 409 (accept→accept, accept→reject, reject→accept, revoked→accept); monitored izleyici de yanıtlar', async () => {
  const o = await mk(); const [p1, p2, p3] = [await mkProfile(o), await mkProfile(o), await mkProfile(o)]; const v = await mk('monitored');
  const a = await invite(o, v, p1.id), b = await invite(o, v, p2.id), c = await invite(o, v, p3.id);
  await accept(v, a); errEnv(await respond(v, a, 'accept'), 409, 'CONFLICT'); errEnv(await respond(v, a, 'reject'), 409, 'CONFLICT');
  await respond(v, b, 'reject'); errEnv(await respond(v, b, 'accept'), 409, 'CONFLICT');
  await revoke(o, c); errEnv(await respond(v, c, 'accept'), 409, 'CONFLICT');
  eq((await api(`/profiles/${p3.id}`, { token: v.token })).status, 404);
  const r = await Promise.all([respond(v, (await invite(o, await mk('follower'), p1.id)), 'accept')]); void r;
  // eşzamanlı çift kabul: biri 200, biri 409
  const w = await mk('follower'); const d = await invite(o, w, p2.id);
  const rs = await Promise.all([respond(w, d, 'accept'), respond(w, d, 'accept'), respond(w, d, 'reject')]);
  eq(rs.filter((x) => x.status === 200).length, 1, rs.map((x) => x.status).join()); eq(rs.filter((x) => x.status === 409).length, 2);
});
t('PUT access/:id: kabul sonrası aynı JWT ile canlı okuma açılır (token yenileme yok); reddet açmaz', async () => {
  const o = await mk(); const p = await mkProfile(o); const v = await mk('follower'); const w = await mk('follower');
  const id = await invite(o, v, p.id); const id2 = await invite(o, w, p.id);
  eq((await api(`/profiles/${p.id}/measurements/latest`, { token: v.token })).status, 404);
  eq((await api(`/users/${o.id}/measurements/latest`, { token: v.token })).status, 403);
  await accept(v, id); await respond(w, id2, 'reject');
  const l = await api(`/profiles/${p.id}/measurements/latest`, { token: v.token }); eq(l.status, 200, l.text);
  assert.notEqual((await api(`/users/${o.id}/measurements/latest`, { token: v.token })).status, 403);
  eq((await api(`/profiles/${p.id}/measurements/latest`, { token: w.token })).status, 404);
  eq((await api(`/users/${o.id}/measurements/latest`, { token: w.token })).status, 403);
  eq((await api(`/profiles/${p.id}/thresholds`, { token: v.token })).status, 200);
});

// ------------------------------------------------------------------ ACCESS: revoke
t('DELETE /me/access/:id + /access/:id: owner ve viewer iptal edebilir; şekil; accepted_at korunur', async () => {
  const o = await mk(); const [p1, p2, p3] = [await mkProfile(o), await mkProfile(o), await mkProfile(o)]; const v = await mk('follower');
  const a = await invite(o, v, p1.id); await accept(v, a);
  const r = await revoke(o, a); okEnv(r, 200, 'Erişim izni iptal edildi.'); checkAccess(r.json.data, 'revoked');
  assert.ok(isIso(r.json.data.accepted_at)); assert.ok(isIso(r.json.data.revoked_at)); eq(r.json.data.id, a);
  const b = await invite(o, v, p2.id); await accept(v, b);
  const r2 = await revoke(v, b, '/access'); okEnv(r2, 200, 'Erişim izni iptal edildi.'); checkAccess(r2.json.data, 'revoked');
  const c = await invite(o, v, p3.id); // pending iptali, reddedilmiş iptali
  const r3 = await revoke(v, c); okEnv(r3, 200); eq(r3.json.data.accepted_at, null); assert.ok(isIso(r3.json.data.revoked_at));
  const d = await invite(o, v, p3.id); eq(d, c);
  await respond(v, d, 'reject'); const r4 = await revoke(o, d, '/access'); eq(r4.status, 200, r4.text); eq(r4.json.data.status, 'revoked');
});
t('DELETE access/:id: üçüncü kişi 403, 401, 404, 400, ikinci iptal 409 (belgesiz davranış)', async () => {
  const o = await mk(); const p = await mkProfile(o); const v = await mk('follower'); const x = await mk('monitored');
  const a = await invite(o, v, p.id); await accept(v, a);
  for (const base of ['/me/access', '/access']) {
    errEnv(await revoke(x, a, base), 403, 'FORBIDDEN');
    errEnv(await api(`${base}/${a}`, { method: 'DELETE' }), 401, 'UNAUTHORIZED');
    errEnv(await revoke(o, '99999999', base), 404, 'NOT_FOUND');
    for (const bad of ['abc', '0', '-1']) errEnv(await revoke(o, bad, base), 400, 'BAD_REQUEST');
  }
  eq((await api(`/profiles/${p.id}`, { token: v.token })).status, 200, 'başarısız iptaller etkisiz');
  eq((await revoke(o, a)).status, 200);
  const again = await revoke(v, a); eq(again.status, 409, again.text); eq(again.json.error.code, 'CONFLICT');
});
t('DELETE access/:id: iptalden sonra aynı JWT ile ilk istek engellenir (profil/foto/eşik/latest/legacy); owner iptali ve viewer iptali', async () => {
  const o = await mk(); const p = await mkProfile(o); await upload(p.id, PNG, { token: o.token }); const v = await mk('follower'); const w = await mk('follower');
  const a = await invite(o, v, p.id), b = await invite(o, w, p.id); await accept(v, a); await accept(w, b);
  const probe = async (u) => [(await api(`/profiles/${p.id}`, { token: u.token })).status, (await getPhoto(p.id, u.token)).status,
    (await api(`/profiles/${p.id}/thresholds`, { token: u.token })).status, (await api(`/profiles/${p.id}/measurements/latest`, { token: u.token })).status,
    (await api(`/profiles/${p.id}/summary`, { token: u.token })).status, (await api(`/users/${o.id}/measurements/latest`, { token: u.token })).status];
  assert.ok((await probe(v)).every((s) => s !== 404 && s !== 403), 'önce açık: ' + (await probe(v)));
  await revoke(o, a);
  assert.deepEqual(await probe(v), [404, 404, 404, 404, 404, 403]);
  assert.ok((await probe(w)).every((s) => s !== 404 && s !== 403), 'diğer izleyici etkilenmez');
  await revoke(w, b); assert.deepEqual(await probe(w), [404, 404, 404, 404, 404, 403]);
  eq((await getPhoto(p.id, o.token)).status, 200, 'sahibi etkilenmez');
});
t('DELETE access: legacy /users/:id okuması kalan izinli profilleri birleştirir (yalnız kalan profil)', async () => {
  const o = await mk(); const [p1, p2] = [await mkProfile(o), await mkProfile(o)]; const v = await mk('follower');
  const a = await invite(o, v, p1.id), b = await invite(o, v, p2.id); await accept(v, a); await accept(v, b);
  const before = await api(`/users/${o.id}/measurements/latest`, { token: v.token }); assert.ok(before.status < 400, before.text);
  await revoke(o, a);
  const mid = await api(`/users/${o.id}/measurements/latest`, { token: v.token }); assert.ok(mid.status < 400, 'p2 izni kaldığı için erişim sürer: ' + mid.status);
  await revoke(o, b);
  eq((await api(`/users/${o.id}/measurements/latest`, { token: v.token })).status, 403);
});
t('Cache başlıkları: kimlik doğrulamalı JSON yanıtları private,no-store + Vary: Authorization', async () => {
  const o = await mk(); const p = await mkProfile(o); const v = await mk('follower'); const id = await invite(o, v, p.id);
  for (const r of [await api('/profiles', { token: o.token }), await api(`/profiles/${p.id}`, { token: o.token }), await api('/me/access', { token: v.token }), await respond(v, id, 'accept')]) {
    eq(r.headers.get('cache-control'), 'private, no-store'); assert.match(r.headers.get('vary') || '', /Authorization/i);
  }
});
t('Genel kurallar §1: tüm yanıt kimlikleri string, zamanlar ISO UTC, hata zarfı error.code/details', async () => {
  const o = await mk(); const p = await mkProfile(o); const v = await mk('follower');
  const id = await invite(o, v, p.id);
  const l = (await api('/me/access', { token: o.token })).json; const walk = (x, path = '') => {
    if (Array.isArray(x)) return x.forEach((y, i) => walk(y, `${path}[${i}]`));
    if (x && typeof x === 'object') return Object.entries(x).forEach(([k, y]) => {
      if (k === 'id' || k.endsWith('_id')) assert.ok(y === null || isId(y), `${path}.${k}=${y}`);
      if (k.endsWith('_at') && y !== null) assert.ok(isIso(y), `${path}.${k}=${y}`);
      walk(y, `${path}.${k}`);
    });
  }; walk(l); void id;
  const e = await api('/profiles/abc', { token: o.token }); keysOf(e.json.error, ['code', 'details']);
  const e2 = await api('/profiles', { method: 'POST', token: o.token, body: {} }); assert.ok(Array.isArray(e2.json.error.details));
});
t('Auth: süresi dolmuş/yanlış imzalı token 401', async () => {
  const o = await mk();
  const [h, b] = o.token.split('.');
  errEnv(await api('/profiles', { token: `${h}.${b}.AAAA` }), 401, 'UNAUTHORIZED');
  errEnv(await api('/me/access', { token: `${h}.${b}` }), 401, 'UNAUTHORIZED');
});

await runSuite('profiles endpoint sözleşmesi', cases);
