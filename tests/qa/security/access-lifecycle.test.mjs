// §9 erişim yaşam döngüsü ve yetki testleri. Çalıştırma: QA_DB=qa_security_test node tests/qa/security/access-lifecycle.test.mjs
import assert from 'node:assert/strict';
import { api, runSuite, register, sample, uniq, iso, pool, PASSWORD } from '../harness.mjs';
import { upload, PNG, invite, accept, revoke } from './fixtures.mjs';

// Taze sahip: 2 profil, 2 bileklik, ölçüm, SOS olayı (p1/p2), fotoğraf
const kit = async () => {
  const o = await register({ name: 'Kit Sahibi' });
  const out = { o, p: [], d: [], e: [] };
  for (let i = 0; i < 2; i++) {
    const p = await api('/profiles', { method: 'POST', token: o.token, body: { first_name: `KP${i}-${uniq('n')}`, last_name: 'S' } });
    assert.equal(p.status, 201, p.text);
    const pid = p.json.data.profile.id;
    const d = await api('/me/devices', { method: 'POST', token: o.token, body: { device_code: uniq('GBL'), name: 'B' } });
    assert.equal(d.status, 201, d.text);
    const did = d.json.data.device.id;
    assert.equal((await api(`/profiles/${pid}/devices`, { method: 'POST', token: o.token, body: { device_id: did } })).status, 201);
    assert.equal((await upload(pid, PNG, { token: o.token })).status, 200);
    assert.equal((await api(`/me/devices/${did}/measurements`, { method: 'POST', token: o.token, body: { measurements: [sample({ sample_id: uniq('S'), heart_rate_bpm: 70 + i })] } })).status, 200);
    out.p.push(pid); out.d.push(did);
  }
  return out;
};
const sos = async (k, i) => {
  const r = await api(`/me/devices/${k.d[i]}/events`, { method: 'POST', token: k.o.token, body: { event_key: uniq('EV'), event_type: 'manual_sos', detected_at: iso(-300), activity_code: 'rest' } });
  assert.equal(r.status, 201, r.text);
  return r.json.data.event.id;
};
const viewer = (role = 'follower') => register({ role });

const readAll = async (v, k, i, eventId) => {
  const p = k.p[i], o = k.o.id, t = v.token, out = {};
  for (const [name, path] of Object.entries({
    profile: `/profiles/${p}`, latest: `/profiles/${p}/measurements/latest`, history: `/profiles/${p}/measurements`, summary: `/profiles/${p}/summary`,
    events: `/profiles/${p}/events`, thresholds: `/profiles/${p}/thresholds`, photo: `/profiles/${p}/photo`, event: `/events/${eventId}`,
    uLatest: `/users/${o}/measurements/latest`, uHistory: `/users/${o}/measurements`, uSummary: `/users/${o}/summary`, uThresholds: `/users/${o}/thresholds`, uEvents: `/users/${o}/events`,
  })) out[name] = (await api(path, { token: t })).status;
  return out;
};
const allStatus = (m, want) => Object.entries(m).filter(([k, s]) => (typeof want === 'function' ? !want(k, s) : s !== want)).map(([k, s]) => `${k}=${s}`);

const cases = [
  ['davet: yalnız sahip gönderir (follower 403, başka monitored 404, kendi kendine 422, olmayan hesap 404)', async () => {
    const k = await kit(); const f = await viewer(); const m = await viewer('monitored'); const x = await viewer();
    assert.equal((await api('/me/access', { method: 'POST', token: f.token, body: { viewer_id: x.id, profile_id: k.p[0] } })).status, 403);
    assert.equal((await api('/me/access', { method: 'POST', token: m.token, body: { viewer_id: x.id, profile_id: k.p[0] } })).status, 404, 'başkasının profiline davet 404');
    assert.equal((await api(`/users/${k.o.id}/access`, { method: 'POST', token: m.token, body: { viewer_id: x.id, profile_id: k.p[0] } })).status, 404);
    assert.equal((await api(`/profiles/${k.p[0]}/access`, { method: 'POST', token: m.token, body: { viewer_id: x.id } })).status, 404);
    assert.equal((await api(`/profiles/${k.p[0]}/access`, { method: 'POST', token: f.token, body: { viewer_id: x.id } })).status, 403);
    assert.equal((await api('/me/access', { method: 'POST', token: k.o.token, body: { viewer_id: k.o.id, profile_id: k.p[0] } })).status, 422);
    assert.equal((await api('/me/access', { method: 'POST', token: k.o.token, body: { viewer_id: '99999999', profile_id: k.p[0] } })).status, 404);
    const [[n]] = await pool.query('SELECT COUNT(*) n FROM access_permissions WHERE owner_id = ?', [k.o.id]);
    assert.equal(Number(n.n), 0, 'reddedilen davetler kayıt bırakmaz');
  }],
  ['davet: kabul edilmiş izin sahibi olmayan biri profil sahibi gibi davranıp tekrar davet edemez (izleyici zinciri yok)', async () => {
    const k = await kit(); const v = await viewer('monitored'); const x = await viewer();
    await accept(v, await invite(k.o, v, k.p[0]));
    // izinli izleyici (monitored) başkasına davet gönderemez: profil kendisinin değil
    for (const path of ['/me/access', `/users/${k.o.id}/access`, `/profiles/${k.p[0]}/access`]) {
      const r = await api(path, { method: 'POST', token: v.token, body: { viewer_id: x.id, profile_id: k.p[0] } });
      assert.equal(r.status, 404, `${path} -> ${r.status}`);
    }
    // izleyici kayıt id'siyle sahibi gibi iptal edemez ama kendi izlediğini iptal edebilir
    const [[row]] = await pool.query('SELECT COUNT(*) n FROM access_permissions WHERE viewer_id = ?', [x.id]);
    assert.equal(Number(row.n), 0);
  }],
  ['yanıt: yalnız davetli kabul/ret eder; sahip ve üçüncü kişi 403; mass assignment alanları yok sayılır', async () => {
    const k = await kit(); const v = await viewer(); const x = await viewer(); const y = await viewer('monitored');
    const id = await invite(k.o, v, k.p[0]);
    for (const [who, tok] of [['sahip', k.o.token], ['üçüncü', x.token], ['monitored üçüncü', y.token]]) {
      for (const path of [`/me/access/${id}`, `/access/${id}`]) {
        const r = await api(path, { method: 'PUT', token: tok, body: { action: 'accept' } });
        assert.equal(r.status, 403, `${who} ${path} -> ${r.status}`);
      }
    }
    assert.equal((await api(`/me/access/${id}`, { method: 'PUT', token: null, body: { action: 'accept' } })).status, 401);
    let [[row]] = await pool.query('SELECT status FROM access_permissions WHERE id = ?', [id]);
    assert.equal(row.status, 'pending');
    // viewer reject gönderirken status/owner/viewer/profile alanlarını manipüle eder
    const r = await api(`/me/access/${id}`, { method: 'PUT', token: v.token, body: { action: 'reject', status: 'accepted', owner_id: x.id, viewer_id: x.id, profile_id: k.p[1], accepted_at: iso() } });
    assert.equal(r.status, 200);
    [[row]] = await pool.query('SELECT * FROM access_permissions WHERE id = ?', [id]);
    assert.equal(row.status, 'rejected'); assert.equal(String(row.owner_id), k.o.id); assert.equal(String(row.viewer_id), v.id); assert.equal(String(row.profile_id), k.p[0]); assert.equal(row.accepted_at, null);
    assert.equal((await api(`/profiles/${k.p[0]}`, { token: v.token })).status, 404, 'reddedilen izin veri açmaz');
    assert.equal((await api(`/me/access/${id}`, { method: 'PUT', token: v.token, body: { action: 'accept' } })).status, 409, 'reddedilmiş kayıt tekrar kabul edilemez');
  }],
  ['yanıt: geçersiz id / SQL enjeksiyon / olmayan kayıt', async () => {
    const f = await viewer();
    for (const id of ['abc', '1%20OR%201%3D1', '0', '-1', '1.5', '1;DROP%20TABLE%20users', '%27']) {
      for (const [m, p] of [['PUT', `/me/access/${id}`], ['DELETE', `/me/access/${id}`]]) {
        const r = await api(p, { method: m, token: f.token, body: { action: 'accept' } });
        assert.equal(r.status, 400, `${m} ${p} -> ${r.status} ${r.text}`);
      }
    }
    assert.equal((await api('/me/access/99999999', { method: 'PUT', token: f.token, body: { action: 'accept' } })).status, 404);
  }],
  ['iptal: sahip iptali aynı JWT ile tüm okuma uçlarında ANINDA etkili (profil 404, legacy 403)', async () => {
    const k = await kit(); const v = await viewer();
    const id = await invite(k.o, v, k.p[0]); await accept(v, id);
    const ev = await sos(k, 0);
    const before = await readAll(v, k, 0, ev);
    assert.deepEqual(allStatus(before, 200), [], `iptal öncesi hepsi 200 olmalı: ${JSON.stringify(before)}`);
    const nBefore = (await api('/me/notifications', { token: v.token })).json.data.notifications;
    assert.ok(nBefore.length >= 1);
    assert.equal((await api('/profiles', { token: v.token })).json.data.profiles.length, 1);
    await revoke(k.o, id);
    const after = await readAll(v, k, 0, ev);
    const wrong = allStatus(after, (name, s) => (name.startsWith('u') ? s === 403 : s === 404));
    assert.deepEqual(wrong, [], `iptal sonrası: ${JSON.stringify(after)}`);
    assert.equal((await api('/profiles', { token: v.token })).json.data.profiles.length, 0);
    assert.equal((await api('/me/notifications', { token: v.token })).json.data.notifications.length, 0, 'iptal sonrası bildirimler görünmez');
    assert.equal((await api(`/me/notifications/${nBefore[0].id}/read`, { method: 'PUT', token: v.token, body: {} })).status, 404, 'artık izinli olmayan bildirim 404');
    // İzin tarihçesi kendi listesinde kalır ama veri açmaz
    const mine = (await api('/me/access', { token: v.token })).json.data.incoming;
    assert.equal(mine.find((x) => x.id === id).status, 'revoked');
  }],
  ['iptal: izleyicinin kendi iptali de aynı etkiyi verir; ikinci iptal 409', async () => {
    const k = await kit(); const v = await viewer(); const ev = await sos(k, 0);
    const id = await invite(k.o, v, k.p[0]); await accept(v, id);
    await revoke(v, id);
    const after = await readAll(v, k, 0, ev);
    assert.deepEqual(allStatus(after, (n, s) => (n.startsWith('u') ? s === 403 : s === 404)), [], JSON.stringify(after));
    assert.equal((await api(`/me/access/${id}`, { method: 'DELETE', token: v.token })).status, 409);
    assert.equal((await api(`/me/access/${id}`, { method: 'DELETE', token: k.o.token })).status, 409);
  }],
  ['iptal: üçüncü kişi iptal edemez (403) ve izleyici sahibin diğer izleyicisini iptal edemez', async () => {
    const k = await kit(); const v1 = await viewer(); const v2 = await viewer(); const x = await viewer('monitored');
    const i1 = await invite(k.o, v1, k.p[0]); await accept(v1, i1);
    const i2 = await invite(k.o, v2, k.p[0]); await accept(v2, i2);
    for (const t of [x.token, v2.token]) assert.equal((await api(`/me/access/${i1}`, { method: 'DELETE', token: t })).status, 403);
    assert.equal((await api(`/access/${i1}`, { method: 'DELETE', token: x.token })).status, 403);
    assert.equal((await api(`/profiles/${k.p[0]}`, { token: v1.token })).status, 200, 'v1 etkilenmedi');
    await revoke(k.o, i1);
    assert.equal((await api(`/profiles/${k.p[0]}`, { token: v2.token })).status, 200, 'iptal diğer izleyiciyi etkilemez');
  }],
  ['iptal: profil başına bağımsız — p1 iptal olunca /users/:id yalnız kalan p2\'yi birleştirir', async () => {
    const k = await kit(); const v = await viewer();
    const i1 = await invite(k.o, v, k.p[0]); await accept(v, i1);
    const i2 = await invite(k.o, v, k.p[1]); await accept(v, i2);
    const both = await api(`/users/${k.o.id}/measurements?limit=50`, { token: v.token });
    assert.equal(new Set(both.json.data.measurements.map((m) => m.profile_id)).size, 2);
    assert.equal((await api(`/users/${k.o.id}/thresholds`, { token: v.token })).status, 409, 'çok profilde açık seçim gerekir');
    await revoke(k.o, i1);
    const rest = await api(`/users/${k.o.id}/measurements?limit=50`, { token: v.token });
    assert.deepEqual([...new Set(rest.json.data.measurements.map((m) => m.profile_id))], [k.p[1]]);
    assert.equal((await api(`/profiles/${k.p[0]}`, { token: v.token })).status, 404);
    assert.equal((await api(`/profiles/${k.p[1]}`, { token: v.token })).status, 200);
    assert.equal((await api(`/users/${k.o.id}/thresholds?profile_id=${k.p[0]}`, { token: v.token })).status, 404);
    await revoke(k.o, i2);
    assert.equal((await api(`/users/${k.o.id}/measurements`, { token: v.token })).status, 403, 'hiç izin kalmayınca 403');
  }],
  ['iptal: bekleyen davet iptal edilirse sonradan kabul edilemez (409) ve veri açmaz', async () => {
    const k = await kit(); const v = await viewer();
    const id = await invite(k.o, v, k.p[0]);
    assert.equal((await api(`/profiles/${k.p[0]}`, { token: v.token })).status, 404, 'bekleyen davet veri açmaz');
    assert.equal((await api(`/users/${k.o.id}/measurements`, { token: v.token })).status, 403);
    await revoke(k.o, id);
    assert.equal((await api(`/me/access/${id}`, { method: 'PUT', token: v.token, body: { action: 'accept' } })).status, 409);
    assert.equal((await api(`/profiles/${k.p[0]}`, { token: v.token })).status, 404);
  }],
  ['yeniden davet: iptal edilmiş izin yeniden pending olur, viewer kabul etmeden veri açılmaz', async () => {
    const k = await kit(); const v = await viewer();
    const id = await invite(k.o, v, k.p[0]); await accept(v, id); await revoke(k.o, id);
    const again = await api('/me/access', { method: 'POST', token: k.o.token, body: { viewer_id: v.id, profile_id: k.p[0] } });
    assert.equal(again.status, 201); assert.equal(again.json.data.status, 'pending'); assert.equal(again.json.data.revoked_at, null); assert.equal(again.json.data.accepted_at, null);
    assert.equal((await api(`/profiles/${k.p[0]}`, { token: v.token })).status, 404);
    assert.equal((await api(`/users/${k.o.id}/summary`, { token: v.token })).status, 403);
    // tekrar davet 409 (tek profil)
    assert.equal((await api('/me/access', { method: 'POST', token: k.o.token, body: { viewer_id: v.id, profile_id: k.p[0] } })).status, 409);
    await accept(v, again.json.data.id);
    assert.equal((await api(`/profiles/${k.p[0]}`, { token: v.token })).status, 200);
  }],
  ['profile_ids: sahip olunmayan/silinmiş/olmayan profil içeren çoklu davet 404 ve HİÇ kısmi kayıt yazmaz', async () => {
    const k = await kit(); const other = await kit(); const v = await viewer();
    const gone = await api('/profiles', { method: 'POST', token: k.o.token, body: { first_name: 'Silinecek', last_name: 'S' } });
    const goneId = gone.json.data.profile.id;
    assert.equal((await api(`/profiles/${goneId}`, { method: 'DELETE', token: k.o.token })).status, 200);
    for (const ids of [[k.p[0], other.p[0]], [k.p[0], goneId], [k.p[0], '99999999'], [other.p[0], k.p[0], k.p[1]]]) {
      const r = await api('/me/access', { method: 'POST', token: k.o.token, body: { viewer_id: v.id, profile_ids: ids } });
      assert.equal(r.status, 404, `${JSON.stringify(ids)} -> ${r.status} ${r.text}`);
      const [[n]] = await pool.query('SELECT COUNT(*) n FROM access_permissions WHERE viewer_id = ?', [v.id]);
      assert.equal(Number(n.n), 0, `kısmi davet yazıldı: ${JSON.stringify(ids)}`);
    }
    // /users/:id/access yolu ile aynı
    const r2 = await api(`/users/${k.o.id}/access`, { method: 'POST', token: k.o.token, body: { viewer_id: v.id, profile_ids: [k.p[0], other.p[0]] } });
    assert.equal(r2.status, 404);
    const [[n2]] = await pool.query('SELECT COUNT(*) n FROM access_permissions WHERE viewer_id = ?', [v.id]);
    assert.equal(Number(n2.n), 0);
  }],
  ['profile_ids: doğrulama (boş, null, tekrar, nesne öğesi, >5, profile_id ile birlikte, sayısal olmayan) 422 ve kayıt yok', async () => {
    const k = await kit(); const v = await viewer();
    const bad = [[], null, [k.p[0], k.p[0]], [{ a: 1 }], [[k.p[0]]], ['1 OR 1=1'], ['abc'], [0], [-1], [1.5], ['1', '2', '3', '4', '5', '6'], { 0: k.p[0] }, k.p[0], 'x'];
    for (const ids of bad) {
      const r = await api('/me/access', { method: 'POST', token: k.o.token, body: { viewer_id: v.id, profile_ids: ids } });
      assert.equal(r.status, 422, `${JSON.stringify(ids)} -> ${r.status} ${r.text}`);
    }
    const both = await api('/me/access', { method: 'POST', token: k.o.token, body: { viewer_id: v.id, profile_id: k.p[0], profile_ids: [k.p[1]] } });
    assert.equal(both.status, 422);
    const [[n]] = await pool.query('SELECT COUNT(*) n FROM access_permissions WHERE viewer_id = ?', [v.id]);
    assert.equal(Number(n.n), 0);
  }],
  ['profile_ids: çoklu davet başarılı, mevcut kabul edilmiş izin bozulmaz; paralel çift istek mükerrer kayıt/500 üretmez', async () => {
    const k = await kit(); const v = await viewer();
    const i1 = await invite(k.o, v, k.p[0]); await accept(v, i1);
    const r = await api('/me/access', { method: 'POST', token: k.o.token, body: { viewer_id: v.id, profile_ids: [k.p[0], k.p[1]] } });
    assert.equal(r.status, 201); assert.equal(r.json.data.created_count, 1); assert.equal(r.json.data.unchanged_count, 1);
    const st = Object.fromEntries(r.json.data.permissions.map((p) => [p.profile_id, p.status]));
    assert.equal(st[k.p[0]], 'accepted', 'kabul edilmiş izin pending\'e düşmez'); assert.equal(st[k.p[1]], 'pending');
    assert.equal((await api(`/profiles/${k.p[0]}`, { token: v.token })).status, 200);
    const v2 = await viewer();
    const res = await Promise.all(Array.from({ length: 6 }, () => api('/me/access', { method: 'POST', token: k.o.token, body: { viewer_id: v2.id, profile_ids: [k.p[0], k.p[1]] } })));
    for (const x of res) assert.ok([200, 201].includes(x.status), `paralel -> ${x.status} ${x.text}`);
    const [[n]] = await pool.query('SELECT COUNT(*) n FROM access_permissions WHERE viewer_id = ?', [v2.id]);
    assert.equal(Number(n.n), 2);
  }],
  ['silinen profil: bekleyen/kabul izinler iptal, davet kabul edilemez, izleyici erişemez, fotoğraf 404', async () => {
    const k = await kit(); const v = await viewer(); const w = await viewer(); const ev = await sos(k, 0);
    const acc = await invite(k.o, v, k.p[0]); await accept(v, acc);
    const pend = await invite(k.o, w, k.p[0]);
    assert.equal((await api(`/profiles/${k.p[0]}`, { method: 'DELETE', token: k.o.token })).status, 200);
    const rows = (await api('/me/access', { token: k.o.token })).json.data.outgoing.filter((x) => x.profile_id === k.p[0]);
    assert.ok(rows.length === 2 && rows.every((x) => x.status === 'revoked'), JSON.stringify(rows));
    assert.equal((await api(`/me/access/${pend}`, { method: 'PUT', token: w.token, body: { action: 'accept' } })).status, 409);
    const after = await readAll(v, k, 0, ev);
    assert.deepEqual(allStatus(after, (n, s) => (n.startsWith('u') ? s === 403 : s === 404)), [], JSON.stringify(after));
    // sahip silinmiş profilin geçmiş olayını görebilir (sözleşme §7.6), izleyici göremez
    assert.equal((await api(`/events/${ev}`, { token: k.o.token })).status, 200);
    assert.equal((await api(`/events/${ev}`, { token: v.token })).status, 404);
    assert.equal((await api(`/profiles/${k.p[0]}/photo`, { token: k.o.token })).status, 404);
    // yeniden davet silinmiş profile 404
    assert.equal((await api('/me/access', { method: 'POST', token: k.o.token, body: { viewer_id: v.id, profile_id: k.p[0] } })).status, 404);
  }],
  ['silinen sahip hesabı: izleyici anında erişemez; sahibin eski JWT\'si 401; davet kabul edilemez', async () => {
    const k = await kit(); const v = await viewer(); const w = await viewer(); const ev = await sos(k, 0);
    const acc = await invite(k.o, v, k.p[0]); await accept(v, acc);
    const pend = await invite(k.o, w, k.p[1]);
    const del = await api('/users/me', { method: 'DELETE', token: k.o.token, body: { password: PASSWORD } });
    assert.equal(del.status, 200, del.text);
    const after = await readAll(v, k, 0, ev);
    assert.deepEqual(allStatus(after, (n, s) => (n.startsWith('u') ? s === 403 : s === 404)), [], JSON.stringify(after));
    assert.equal((await api(`/me/access/${pend}`, { method: 'PUT', token: w.token, body: { action: 'accept' } })).status, 409);
    assert.equal((await api('/me', { token: k.o.token })).status, 401);
    assert.equal((await api('/me/notifications', { token: v.token })).json.data.notifications.length, 0);
    const [[a]] = await pool.query('SELECT COUNT(*) n FROM access_permissions WHERE owner_id = ? AND status IN (\'pending\',\'accepted\')', [k.o.id]);
    assert.equal(Number(a.n), 0, 'silinen hesabın tüm izinleri iptal');
  }],
  ['silinen izleyici hesabı: sahibin giden izinleri iptal, eski JWT 401, sahibin verisi etkilenmez', async () => {
    const k = await kit(); const v = await viewer(); const keep = await viewer();
    const acc = await invite(k.o, v, k.p[0]); await accept(v, acc);
    const acc2 = await invite(k.o, keep, k.p[0]); await accept(keep, acc2);
    assert.equal((await api('/users/me', { method: 'DELETE', token: v.token, body: { password: PASSWORD } })).status, 200);
    assert.equal((await api(`/profiles/${k.p[0]}`, { token: v.token })).status, 401);
    const out = (await api('/me/access', { token: k.o.token })).json.data.outgoing;
    assert.equal(out.find((x) => x.id === acc).status, 'revoked');
    assert.equal(out.find((x) => x.id === acc2).status, 'accepted');
    assert.equal((await api(`/profiles/${k.p[0]}`, { token: keep.token })).status, 200);
  }],
  ['çoklu sahip: aynı izleyici iki sahibi izler; birini iptal diğerini etkilemez; /me/access yalnız kendi kayıtları', async () => {
    const k1 = await kit(), k2 = await kit(), v = await viewer(), x = await viewer();
    const a1 = await invite(k1.o, v, k1.p[0]); await accept(v, a1);
    const a2 = await invite(k2.o, v, k2.p[0]); await accept(v, a2);
    const mine = (await api('/me/access', { token: v.token })).json.data;
    assert.equal(mine.incoming.length, 2); assert.equal(mine.outgoing.length, 0);
    const o1 = (await api('/me/access', { token: k1.o.token })).json.data;
    assert.equal(o1.outgoing.length, 1); assert.equal(o1.outgoing[0].id, a1); assert.equal(o1.incoming.length, 0);
    const xs = (await api('/me/access', { token: x.token })).json.data;
    assert.deepEqual([xs.incoming.length, xs.outgoing.length], [0, 0]);
    assert.equal((await api(`/users/${k1.o.id}/measurements`, { token: v.token })).status, 200);
    assert.equal((await api(`/users/${k2.o.id}/measurements`, { token: v.token })).status, 200);
    await revoke(k1.o, a1);
    assert.equal((await api(`/users/${k1.o.id}/measurements`, { token: v.token })).status, 403);
    assert.equal((await api(`/users/${k2.o.id}/measurements`, { token: v.token })).status, 200);
    // izin zinciri: v, k1'in sahibi değildir; k2 verisi k1 yolundan okunamaz
    assert.equal((await api(`/profiles/${k2.p[0]}`, { token: v.token })).status, 200);
    assert.equal((await api(`/profiles/${k1.p[0]}`, { token: v.token })).status, 404);
  }],
  ['izin okuma-yazma ayrımı: kabul edilmiş izleyici hiçbir yazma/sahip işlemi yapamaz', async () => {
    const k = await kit(); const v = await viewer('monitored'); const f = await viewer(); const ev = await sos(k, 0);
    const th0 = (await api(`/profiles/${k.p[0]}/thresholds`, { token: k.o.token })).json.data;
    const { sync, config_up_to_date, profile_id, config_version, ...thBody } = th0;
    for (const who of [v, f]) {
      const id = await invite(k.o, who, k.p[0]); await accept(who, id);
    }
    const tries = [
      ['PUT', `/profiles/${k.p[0]}`, { first_name: 'H', last_name: 'H', description: null }], ['DELETE', `/profiles/${k.p[0]}`],
      ['PUT', `/profiles/${k.p[0]}/thresholds`, thBody], ['DELETE', `/profiles/${k.p[0]}/photo`], ['POST', `/profiles/${k.p[0]}/devices`, { device_id: k.d[0] }],
      ['DELETE', `/profiles/${k.p[0]}/devices/${k.d[0]}`], ['PUT', `/me/events/${ev}`, { action: 'resolve' }],
      ['POST', `/me/devices/${k.d[0]}/measurements`, { measurements: [sample()] }], ['POST', `/me/devices/${k.d[0]}/events`, { event_key: 'X', event_type: 'manual_sos', detected_at: iso(), activity_code: 'rest' }],
      ['DELETE', `/me/devices/${k.d[0]}`], ['PUT', `/devices/${k.d[0]}/transfer`, { action: 'move', target_profile_id: k.p[1] }],
      ['POST', '/measurements/batch', { profile_id: k.p[0], device_id: k.d[0], measurements: [{ sample_id: uniq('HB'), measured_at: iso(-1000), heart_rate: 77, spo2: 97, gsr_change: 1, fall_candidate: 0, level: 0 }] }],
    ];
    for (const who of [v, f]) for (const [m, p, b] of tries) {
      const r = await api(p, { method: m, token: who.token, body: b });
      assert.ok([403, 404].includes(r.status), `${who === v ? 'monitored' : 'follower'} ${m} ${p} -> ${r.status} ${r.text}`);
    }
    const [[p]] = await pool.query('SELECT deleted_at FROM profiles WHERE id = ?', [k.p[0]]); assert.equal(p.deleted_at, null);
    const [[e]] = await pool.query('SELECT status FROM events WHERE id = ?', [ev]); assert.equal(e.status, 'escalated');
  }],
  ['bildirim: iptal edilen izleyici için olay sonrası yeni bildirim üretilmez; iptal öncesi bildirim görünmez olur', async () => {
    const k = await kit(); const v = await viewer();
    const id = await invite(k.o, v, k.p[0]); await accept(v, id);
    await revoke(k.o, id);
    await sos(k, 0);
    const [[n]] = await pool.query('SELECT COUNT(*) n FROM notifications WHERE recipient_user_id = ?', [v.id]);
    assert.equal(Number(n.n), 0, 'iptal edilmiş izleyiciye bildirim kuyruğa alınmamalı');
    assert.equal((await api('/me/notifications', { token: v.token })).json.data.notifications.length, 0);
  }],
  ['bekleyen davet bildirim/okuma yetkisi vermez; kabul sonrası aynı JWT ile yeni ölçüm hemen okunur (token yenileme gerekmez)', async () => {
    const k = await kit(); const v = await viewer();
    const id = await invite(k.o, v, k.p[0]);
    assert.equal((await api(`/profiles/${k.p[0]}/measurements/latest`, { token: v.token })).status, 404);
    await accept(v, id);
    const before = (await api(`/profiles/${k.p[0]}/measurements/latest`, { token: v.token })).json.data.measurement;
    await api(`/me/devices/${k.d[0]}/measurements`, { method: 'POST', token: k.o.token, body: { measurements: [sample({ sample_id: uniq('NEW'), measured_at: iso(-100), heart_rate_bpm: 99 })] } });
    const after = (await api(`/profiles/${k.p[0]}/measurements/latest`, { token: v.token })).json.data.measurement;
    assert.equal(after.heart_rate_bpm, 99); assert.notEqual(after.id, before.id);
  }],
  ['aktarım/devir: sahibi olmayan hesap bileklik devrini kabul/iptal/başlatamaz ve alıcının deneme hakkını tüketmez', async () => {
    const k = await kit(); const rcv = await register(); const evil = await register();
    const init = await api(`/devices/${k.d[0]}/transfer`, { method: 'PUT', token: k.o.token, body: { action: 'initiate', to_email: rcv.email, password: PASSWORD } });
    assert.equal(init.status, 201, init.text);
    const code = init.json.data.transfer_code;
    for (let i = 0; i < 7; i++) {
      const r = await api(`/devices/${k.d[0]}/transfer`, { method: 'PUT', token: evil.token, body: { action: 'accept', transfer_code: 'AAAAA-BBBBB' } });
      assert.equal(r.status, 404, `saldırgan deneme ${i} -> ${r.status}`);
    }
    const stolen = await api(`/devices/${k.d[0]}/transfer`, { method: 'PUT', token: evil.token, body: { action: 'accept', transfer_code: code } });
    assert.equal(stolen.status, 404, 'doğru kodu bilse bile e-posta eşleşmeyen hesap kabul edemez');
    assert.equal((await api(`/devices/${k.d[0]}/transfer`, { method: 'PUT', token: evil.token, body: { action: 'cancel' } })).status, 404);
    assert.equal((await api(`/devices/${k.d[0]}/transfer`, { method: 'PUT', token: evil.token, body: { action: 'initiate', to_email: evil.email.replace('@', '+x@'), password: PASSWORD } })).status, 404);
    const [[d]] = await pool.query('SELECT user_id FROM devices WHERE id = ?', [k.d[0]]); assert.equal(String(d.user_id), k.o.id);
    const ok = await api(`/devices/${k.d[0]}/transfer`, { method: 'PUT', token: rcv.token, body: { action: 'accept', transfer_code: code } });
    assert.equal(ok.status, 200, `alıcı kabul: ${ok.status} ${ok.text}`);
  }],
  ['devir: sahip şifresiz/yanlış şifreyle başlatamaz, başkasının cihazı için şifre kâhini olmaz', async () => {
    const k = await kit(); const evil = await register(); const rcv = await register();
    const wrong = await api(`/devices/${k.d[0]}/transfer`, { method: 'PUT', token: k.o.token, body: { action: 'initiate', to_email: rcv.email, password: 'Wrong12345' } });
    assert.equal(wrong.status, 403);
    const nopw = await api(`/devices/${k.d[0]}/transfer`, { method: 'PUT', token: k.o.token, body: { action: 'initiate', to_email: rcv.email } });
    assert.ok([400, 422].includes(nopw.status));
    const foreign = await api(`/devices/${k.d[0]}/transfer`, { method: 'PUT', token: evil.token, body: { action: 'initiate', to_email: rcv.email, password: 'Wrong12345' } });
    assert.equal(foreign.status, 404, 'başkasının cihazı + yanlış şifre -> 404 (şifre denemesi yapılmaz)');
  }],
];

await runSuite('Erişim yaşam döngüsü (§9)', cases);
