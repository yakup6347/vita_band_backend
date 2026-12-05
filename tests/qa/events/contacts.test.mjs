// §8: acil durum kişileri.
import { runSuite } from '../harness.mjs';
import { assert, api, register, ownerWithDevice, q, q1, uniq, addFollower } from './helpers.mjs';

const cases = [];
const T = (t, f) => cases.push([t, f]);
const add = (u, body) => api('/me/contacts', { method: 'POST', token: u.token, body });
const list = async (u) => (await api('/me/contacts', { token: u.token })).json.data.contacts;
const phone = () => `+9055${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

T('Kişi ekleme: telefon ile 201, alan şekli, varsayılan priority=1', async () => {
  const u = await register();
  const p = phone();
  const r = await add(u, { full_name: '  Ahmet Yılmaz ', phone_number: p });
  assert.equal(r.status, 201, r.text);
  const c = r.json.data;
  assert.deepEqual(Object.keys(c).sort(), ['created_at', 'full_name', 'id', 'is_active', 'linked_user_id', 'phone_number', 'phone_verified_at', 'priority', 'updated_at', 'user_id']);
  assert.equal(c.full_name, 'Ahmet Yılmaz'); assert.equal(c.phone_number, p); assert.equal(c.priority, 1);
  assert.equal(c.is_active, true); assert.equal(c.linked_user_id, null); assert.equal(c.phone_verified_at, null); assert.equal(c.user_id, u.id);
  assert.equal(typeof c.id, 'string');
});

T('Kişi ekleme: linked_user_id ile (telefonsuz) 201; ikisi birlikte 201', async () => {
  const u = await register(); const v = await register({ role: 'follower' }); const w = await register();
  const a = await add(u, { full_name: 'Bağlı', linked_user_id: v.id, priority: 3 });
  assert.equal(a.status, 201, a.text);
  assert.equal(a.json.data.linked_user_id, v.id); assert.equal(a.json.data.phone_number, null); assert.equal(a.json.data.priority, 3);
  const b = await add(u, { full_name: 'İkisi', linked_user_id: w.id, phone_number: phone() });
  assert.equal(b.status, 201, b.text);
});

T('full_name doğrulama 422', async () => {
  const u = await register();
  for (const n of [undefined, null, '', '   ', 5, {}, [], 'x'.repeat(151)]) {
    const body = { phone_number: phone() }; if (n !== undefined) body.full_name = n;
    assert.equal((await add(u, body)).status, 422, `full_name=${JSON.stringify(n)}`);
  }
  assert.equal((await add(u, { full_name: 'x'.repeat(150), phone_number: phone() })).status, 201);
  assert.equal((await add(u, { full_name: 'ş'.repeat(150), phone_number: phone() })).status, 201, '150 Unicode karakter');
});

T('En az biri zorunlu: ne linked_user_id ne phone_number -> 422', async () => {
  const u = await register();
  for (const b of [{ full_name: 'X' }, { full_name: 'X', linked_user_id: null, phone_number: null }, { full_name: 'X', linked_user_id: '' }]) {
    assert.equal((await add(u, b)).status, 422, JSON.stringify(b));
  }
});

const badPhones = ['5551112233', '05551112233', '+90 555 111 22 33', '+90-555-111-22-33', '(555) 111', 'abc', '+', '++905551112233', '+0905551112233', '+1234567890123456', '+9', '+90555111223a', '905551112233', '+90555111223 3', '  ', '', '+٩٠٥٥٥١١١٢٢٣٣'];
for (const p of badPhones) {
  T(`phone_number E.164 dışı reddedilir (422): ${JSON.stringify(p)}`, async () => {
    const u = await register();
    const r = await add(u, { full_name: 'Tel', phone_number: p });
    assert.equal(r.status, 422, `${JSON.stringify(p)} -> ${r.status} ${r.text}`);
  });
}
T('phone_number tür hatası 422: sayı, boolean, dizi', async () => {
  const u = await register();
  for (const p of [905551112233, true, ['+905551112233'], {}]) {
    const r = await add(u, { full_name: 'Tel', phone_number: p });
    assert.equal(r.status, 422, `${JSON.stringify(p)} -> ${r.status}`);
  }
});
for (const p of ['+905551112233', '+14155552671', '+1234567890', '+442071838750', '+123456789012345']) {
  T(`geçerli E.164 kabul: ${p}`, async () => {
    const u = await register();
    const r = await add(u, { full_name: 'Tel', phone_number: p });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.data.phone_number, p);
  });
}

T('linked_user_id kuralları: kendisi 422, biçim 422, olmayan 404, pasif kullanıcı 404', async () => {
  const u = await register();
  assert.equal((await add(u, { full_name: 'Ben', linked_user_id: u.id })).status, 422);
  for (const v of ['abc', '1.5', '-1', '1e3', [], {}, true]) assert.equal((await add(u, { full_name: 'X', linked_user_id: v })).status, 422, JSON.stringify(v));
  assert.equal((await add(u, { full_name: 'X', linked_user_id: '999999999' })).status, 404);
  assert.equal((await add(u, { full_name: 'X', linked_user_id: '0' })).status, 422, 'kimlik 0 geçersiz biçim');
  const gone = await register();
  await q('UPDATE users SET is_active=FALSE WHERE id=?', [gone.id]);
  assert.equal((await add(u, { full_name: 'X', linked_user_id: gone.id })).status, 404);
});

const badPrio = [0, -1, 65536, 1.5, 'abc', '', true, [2], {}, 1e10, '2', '1.0'];
for (const p of badPrio) {
  T(`priority doğrulama: ${JSON.stringify(p)} -> 422 (1-65535 JSON tamsayı)`, async () => {
    const u = await register();
    const r = await add(u, { full_name: 'P', phone_number: phone(), priority: p });
    assert.equal(r.status, 422, `${JSON.stringify(p)} -> ${r.status} ${r.text}`);
  });
}
T('priority sınırları 1 ve 65535 kabul; null varsayılan 1', async () => {
  const u = await register();
  assert.equal((await add(u, { full_name: 'A', phone_number: phone(), priority: 1 })).json.data.priority, 1);
  assert.equal((await add(u, { full_name: 'B', phone_number: phone(), priority: 65535 })).json.data.priority, 65535);
  assert.equal((await add(u, { full_name: 'C', phone_number: phone(), priority: null })).json.data.priority, 1);
});

T('Liste: yalnız aktif, priority ASC sonra id ASC; başka kullanıcının kişileri yok', async () => {
  const u = await register(); const o = await register();
  const mk = async (n, pr) => (await add(u, { full_name: n, phone_number: phone(), priority: pr })).json.data;
  const c3 = await mk('c3', 3); const c1 = await mk('c1', 1); const c1b = await mk('c1b', 1); const c2 = await mk('c2', 2);
  await add(o, { full_name: 'başkası', phone_number: phone() });
  await api(`/me/contacts/${c2.id}`, { method: 'DELETE', token: u.token });
  assert.deepEqual((await list(u)).map((c) => c.full_name), ['c1', 'c1b', 'c3']);
  assert.equal((await list(o)).length, 1);
  assert.ok(c3.id && c1.id && c1b.id);
});

T('Yinelenen aktif telefon/linked_user_id 409', async () => {
  const u = await register(); const v = await register({ role: 'follower' });
  const p = phone();
  assert.equal((await add(u, { full_name: 'A', phone_number: p })).status, 201);
  assert.equal((await add(u, { full_name: 'B', phone_number: p })).status, 409);
  assert.equal((await add(u, { full_name: 'C', linked_user_id: v.id })).status, 201);
  assert.equal((await add(u, { full_name: 'D', linked_user_id: v.id })).status, 409);
  // başka kullanıcı aynı telefonu ekleyebilir
  const o = await register();
  assert.equal((await add(o, { full_name: 'A', phone_number: p })).status, 201);
});

T('Pasifleştirme: 200 is_active=false; tekrar pasifleştirme 200; listede yok; yeniden ekleme yeniden etkinleştirir', async () => {
  const u = await register(); const p = phone();
  const c = (await add(u, { full_name: 'A', phone_number: p, priority: 5 })).json.data;
  const d = await api(`/me/contacts/${c.id}`, { method: 'DELETE', token: u.token });
  assert.equal(d.status, 200, d.text);
  assert.deepEqual(Object.keys(d.json.data).sort(), ['created_at', 'id', 'is_active', 'updated_at']);
  assert.equal(d.json.data.is_active, false);
  assert.equal((await api(`/me/contacts/${c.id}`, { method: 'DELETE', token: u.token })).status, 200);
  assert.equal((await list(u)).length, 0);
  const re = await add(u, { full_name: 'A yeni', phone_number: p, priority: 2 });
  assert.equal(re.status, 201, re.text);
  assert.equal(re.json.data.id, c.id, 'aynı satır yeniden etkinleşir');
  assert.equal(re.json.data.full_name, 'A yeni'); assert.equal(re.json.data.priority, 2); assert.equal(re.json.data.is_active, true);
});

T('Pasifleştirme yetki/doğrulama: başkasının 403, olmayan 404, geçersiz 400, kimliksiz 401, takipçi rolü 403', async () => {
  const u = await register(); const o = await register();
  const c = (await add(u, { full_name: 'A', phone_number: phone() })).json.data;
  assert.equal((await api(`/me/contacts/${c.id}`, { method: 'DELETE', token: o.token })).status, 403);
  assert.equal((await list(u)).length, 1, 'başkasının silme denemesi etkisiz');
  assert.equal((await api('/me/contacts/999999999', { method: 'DELETE', token: u.token })).status, 404);
  for (const bad of ['abc', '-1', '1.5', '0x1']) assert.equal((await api(`/me/contacts/${bad}`, { method: 'DELETE', token: u.token })).status, 400, bad);
  assert.equal((await api(`/me/contacts/${c.id}`, { method: 'DELETE' })).status, 401);
  const f = await register({ role: 'follower' });
  assert.equal((await api('/me/contacts', { token: f.token })).status, 403);
  assert.equal((await add(f, { full_name: 'X', phone_number: phone() })).status, 403);
  assert.equal((await api('/me/contacts')).status, 401);
});

T('Yeniden etkinleştirme: başka aktif kişide kullanılan telefonla çakışırsa 409 (500 değil)', async () => {
  const u = await register(); const v = await register({ role: 'follower' });
  const p1 = phone(), p2 = phone();
  const a = (await add(u, { full_name: 'A', linked_user_id: v.id, phone_number: p1 })).json.data;
  await api(`/me/contacts/${a.id}`, { method: 'DELETE', token: u.token });
  assert.equal((await add(u, { full_name: 'B', phone_number: p2 })).status, 201);
  const r = await add(u, { full_name: 'A2', linked_user_id: v.id, phone_number: p2 });
  assert.equal(r.status, 409, `${r.status} ${r.text}`);
});

T('Yeniden etkinleştirme: pasif kişide kalan telefon başka satıra yazılırken çakışma 409 (500 değil)', async () => {
  const u = await register(); const v = await register({ role: 'follower' });
  const p = phone();
  const a = (await add(u, { full_name: 'A', phone_number: p })).json.data;
  await api(`/me/contacts/${a.id}`, { method: 'DELETE', token: u.token });
  const b = (await add(u, { full_name: 'B', linked_user_id: v.id })).json.data;
  await api(`/me/contacts/${b.id}`, { method: 'DELETE', token: u.token });
  const r = await add(u, { full_name: 'C', linked_user_id: v.id, phone_number: p });
  assert.ok(r.status < 500, `beklenmeyen sunucu hatası: ${r.status} ${r.text}`);
});

T('Yeniden etkinleştirme: telefonsuz yeniden ekleme doğrulanmış telefonlu pasif kişide 500 vermemeli', async () => {
  const u = await register(); const v = await register({ role: 'follower' });
  const c = (await add(u, { full_name: 'A', linked_user_id: v.id, phone_number: phone() })).json.data;
  await q('UPDATE contacts SET phone_verified_at=UTC_TIMESTAMP(3) WHERE id=?', [c.id]);
  await api(`/me/contacts/${c.id}`, { method: 'DELETE', token: u.token });
  const r = await add(u, { full_name: 'A', linked_user_id: v.id });
  assert.equal(r.status, 201, `${r.status} ${r.text}`);
  assert.equal(r.json.data.phone_number, null);
  assert.equal(r.json.data.phone_verified_at, null);
});

T('Yeniden etkinleştirme: telefon değişince phone_verified_at sıfırlanmalı (eski numaranın doğrulaması yeni numaraya geçmemeli)', async () => {
  const u = await register();
  const p1 = phone(), p2 = phone();
  const c = (await add(u, { full_name: 'A', phone_number: p1 })).json.data;
  await q('UPDATE contacts SET phone_verified_at=UTC_TIMESTAMP(3) WHERE id=?', [c.id]);
  await api(`/me/contacts/${c.id}`, { method: 'DELETE', token: u.token });
  // aynı telefon yeniden eklenirse eski doğrulama anlamlı olabilir; farklı numara bağlama yolu: linked_user_id üzerinden
  const v = await register({ role: 'follower' });
  await q('UPDATE contacts SET linked_user_id=? WHERE id=?', [v.id, c.id]);
  const r = await add(u, { full_name: 'A', linked_user_id: v.id, phone_number: p2 });
  assert.equal(r.status, 201, `${r.status} ${r.text}`);
  assert.equal(r.json.data.phone_number, p2);
  assert.equal(r.json.data.phone_verified_at, null, 'yeni numara doğrulanmış sayılmamalı');
});

T('Acil kişi olmak veri görüntüleme izni vermez (profil/eşik/olay okunamaz)', async () => {
  const u = await ownerWithDevice(); const v = await register({ role: 'follower' });
  assert.equal((await add(u, { full_name: 'Yakın', linked_user_id: v.id })).status, 201);
  assert.equal((await api(`/profiles/${u.profileId}/thresholds`, { token: v.token })).status, 404);
  assert.equal((await api(`/profiles/${u.profileId}/events`, { token: v.token })).status, 404);
  const ev = await api(`/users/${u.id}/events`, { token: v.token });
  assert.ok([403, 404].includes(ev.status), String(ev.status));
});

T('Gövde bozuk JSON: 400; boş gövde 422', async () => {
  const u = await register();
  assert.equal((await api('/me/contacts', { method: 'POST', token: u.token, body: '{x', headers: { 'Content-Type': 'application/json' } })).status, 400);
  assert.equal((await api('/me/contacts', { method: 'POST', token: u.token, body: {} })).status, 422);
});

await runSuite('contacts', cases);
