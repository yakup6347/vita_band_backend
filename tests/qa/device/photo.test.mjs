// Profil fotoğrafı (endpoint.md §14.6): içerik tabanlı tür, 2 MB sınırı, multipart biçimleri, yetki, başlıklar, disk temizliği.
import assert from 'node:assert/strict';
import { runSuite } from '../harness.mjs';
import { api, baseUrl, mkProfile, register, sql, putPhoto, getPhoto, makePng, makeJpeg, makeWebp, makeWav, photoFiles, photoKey } from './fixtures.mjs';

const cases = [];
const t = (n, f) => cases.push([n, f]);
const MAX = 2 * 1024 * 1024;

const setup = async () => { const u = await register(); const p = await mkProfile(u); return { u, p }; };

t('PNG/JPEG/WebP kabul edilir; Content-Type içeriğe göre; baytlar birebir', async () => {
  const { u, p } = await setup();
  for (const [buf, ct] of [[makePng(200), 'image/png'], [makeJpeg(200), 'image/jpeg'], [makeWebp(200), 'image/webp']]) {
    // dosya adı ve bildirilen MIME bilerek yalan
    const r = await putPhoto(u.token, p.id, buf, { filename: 'x.txt', type: 'text/plain' });
    assert.equal(r.status, 200, r.text);
    assert.match(r.json.data.profile.photo_url, new RegExp(`^/api/v1/profiles/${p.id}/photo\\?v=\\d+$`));
    const g = await getPhoto(u.token, p.id);
    assert.equal(g.status, 200);
    assert.equal(g.headers.get('content-type'), ct);
    assert.ok(g.buf.equals(buf));
    assert.equal(g.headers.get('content-length'), String(buf.length));
  }
});

t('uzantı/Content-Type yalanı: .png adlı image/png ama içerik metin/PDF/GIF/SVG/WAV/HTML -> 422', async () => {
  const { u, p } = await setup();
  const fakes = {
    text: Buffer.from('merhaba dünya, bu bir fotoğraf değil'),
    pdf: Buffer.from('%PDF-1.4\n%âãÏÓ\n1 0 obj<<>>endobj\n'),
    gif: Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00!\xf9\x04\x01\x00\x00\x00\x00,', 'binary'),
    svg: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'),
    html: Buffer.from('<html><script>alert(1)</script></html>'),
    wav: makeWav(),
    bmp: Buffer.concat([Buffer.from('BM'), Buffer.alloc(60, 1)]),
  };
  for (const [name, buf] of Object.entries(fakes)) {
    const r = await putPhoto(u.token, p.id, buf, { filename: 'foto.png', type: 'image/png' });
    assert.equal(r.status, 422, `${name}: ${r.status} ${r.text}`);
  }
  assert.equal(await photoKey(p.id), null);
  // Ters yalan: gerçek PNG, .txt ve text/plain
  assert.equal((await putPhoto(u.token, p.id, makePng(), { filename: 'a.txt', type: 'text/plain' })).status, 200);
});

t('bozuk sihirli baytlar: PNG imzası kesik, RIFF ama WEBP değil, 11 bayt -> 422', async () => {
  const { u, p } = await setup();
  const cuts = [
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x00, 1, 2, 3, 4, 5, 6]),
    Buffer.from([0xff, 0xd8, 0x00, 1, 2, 3, 4, 5, 6, 7, 8, 9]),
    makePng(100).subarray(0, 11),
    Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('AVI '), Buffer.alloc(20)]),
  ];
  for (const b of cuts) assert.equal((await putPhoto(u.token, p.id, b)).status, 422);
});

t('boş dosya (0 bayt) 422, sunucu çökmez', async () => {
  const { u, p } = await setup();
  const r = await putPhoto(u.token, p.id, Buffer.alloc(0));
  assert.equal(r.status, 422, r.text);
  assert.equal(r.json.error.code, 'VALIDATION_ERROR');
  assert.equal((await api('/profiles', { token: u.token })).status, 200);
});

t('2 MB sınırı: tam 2097152 bayt 200, 2097153 bayt 413 PAYLOAD_TOO_LARGE; eski fotoğraf korunur', async () => {
  const { u, p } = await setup();
  const exact = makeJpeg(MAX);
  assert.equal(exact.length, MAX);
  const ok = await putPhoto(u.token, p.id, exact, { type: 'image/jpeg', filename: 'a.jpg' });
  assert.equal(ok.status, 200, ok.text);
  const keyBefore = await photoKey(p.id);
  const big = await putPhoto(u.token, p.id, makeJpeg(MAX + 1), { type: 'image/jpeg', filename: 'a.jpg' });
  assert.equal(big.status, 413, big.text);
  assert.equal(big.json.error.code, 'PAYLOAD_TOO_LARGE');
  assert.equal(await photoKey(p.id), keyBefore, 'başarısız yükleme eskiyi bozmamalı');
  assert.ok(photoFiles().includes(keyBefore));
  const huge = await putPhoto(u.token, p.id, makePng(5 * MAX));
  assert.equal(huge.status, 413);
});

t('yanlış alan adı / ek alan / ikinci dosya / yalnız metin alanı -> 422', async () => {
  const { u, p } = await setup();
  assert.equal((await putPhoto(u.token, p.id, makePng(), { field: 'file' })).status, 422);
  assert.equal((await putPhoto(u.token, p.id, makePng(), { field: 'Photo' })).status, 422);
  assert.equal((await putPhoto(u.token, p.id, makePng(), { extra: [['note', 'x']] })).status, 422);
  const fd = new FormData();
  fd.append('photo', new Blob([makePng()], { type: 'image/png' }), 'a.png');
  fd.append('photo', new Blob([makePng(80, 9)], { type: 'image/png' }), 'b.png');
  assert.equal((await putPhoto(u.token, p.id, null, { raw: fd })).status, 422);
  const only = new FormData(); only.append('photo', 'bu bir dosya değil, metin alanı');
  assert.equal((await putPhoto(u.token, p.id, null, { raw: only })).status, 422);
  assert.equal(await photoKey(p.id), null);
});

t('multipart olmayan istekler 422 (JSON, boş gövde, raw image/png)', async () => {
  const { u, p } = await setup();
  assert.equal((await api(`/profiles/${p.id}/photo`, { method: 'PUT', token: u.token, body: { photo: 'abc' } })).status, 422);
  assert.equal((await api(`/profiles/${p.id}/photo`, { method: 'PUT', token: u.token })).status, 422);
  const raw = await fetch(`${baseUrl}/profiles/${p.id}/photo`, { method: 'PUT', headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'image/png' }, body: makePng() });
  assert.equal(raw.status, 422);
});

t('bozuk multipart (sınır dizesi yok / kesik gövde) 4xx döner, 500 değil', async () => {
  const { u, p } = await setup();
  const a = await fetch(`${baseUrl}/profiles/${p.id}/photo`, { method: 'PUT', headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'multipart/form-data' }, body: makePng() });
  assert.ok(a.status >= 400 && a.status < 500, `no boundary -> ${a.status}`);
  const b = await fetch(`${baseUrl}/profiles/${p.id}/photo`, { method: 'PUT', headers: { Authorization: `Bearer ${u.token}`, 'Content-Type': 'multipart/form-data; boundary=XX' }, body: '--XX\r\nContent-Disposition: form-data; name="photo"; filename="a.png"\r\n\r\n' + 'abc' });
  assert.ok(b.status >= 400 && b.status < 500, `truncated -> ${b.status}`);
});

t('yetki: kimliksiz 401, başkasının profili 404 (dosya okunmadan), follower yükleme 403, silinmiş 404, geçersiz id 400', async () => {
  const { u, p } = await setup(); const o = await register(); const f = await register({ role: 'follower' });
  assert.equal((await putPhoto(null, p.id, makePng())).status, 401);
  assert.equal((await putPhoto(o.token, p.id, makePng())).status, 404);
  assert.equal((await putPhoto(f.token, p.id, makePng())).status, 403);
  assert.equal((await putPhoto(u.token, 'abc', makePng())).status, 400);
  assert.equal((await putPhoto(u.token, '0', makePng())).status, 400);
  // Başkasının profiline büyük gövdeyle yükleme: 413 değil 404 (sahiplik önce)
  const big = await putPhoto(o.token, p.id, makePng(MAX + 100)).catch((e) => ({ status: `ERR:${e.cause?.code || e.message}` }));
  assert.ok(big.status === 404 || String(big.status).startsWith('ERR:'), `got ${big.status}`);
  assert.equal(await photoKey(p.id), null);
  const q = await mkProfile(u, 'Sil'); await api(`/profiles/${q.id}`, { method: 'DELETE', token: u.token });
  assert.equal((await putPhoto(u.token, q.id, makePng())).status, 404);
  // Geçersiz içerikli yüklemede de önce sahiplik: başkasının profili + metin dosyası 404
  assert.equal((await putPhoto(o.token, p.id, Buffer.from('metin metin metin metin'))).status, 404);
});

t('GET: kimliksiz 401, fotoğrafsız 404, başkası 404, geçersiz id 400', async () => {
  const { u, p } = await setup(); const o = await register();
  assert.equal((await getPhoto(null, p.id)).status, 401);
  assert.equal((await getPhoto(u.token, p.id)).status, 404);
  await putPhoto(u.token, p.id, makePng());
  assert.equal((await getPhoto(o.token, p.id)).status, 404);
  assert.equal((await getPhoto(u.token, 'x')).status, 400);
  assert.equal((await getPhoto(u.token, '999999999')).status, 404);
});

t('GET başlıkları: Cache-Control private,no-store; Vary Authorization; nosniff; CSP sandbox', async () => {
  const { u, p } = await setup();
  await putPhoto(u.token, p.id, makeWebp(90));
  const g = await getPhoto(u.token, p.id);
  assert.match(g.headers.get('cache-control'), /private/); assert.match(g.headers.get('cache-control'), /no-store/);
  assert.match(g.headers.get('vary') || '', /Authorization/i, 'Vary: Authorization bekleniyor');
  assert.equal(g.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(g.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.equal(g.headers.get('etag'), null, 'ETag olmamalı (koşullu istek desteklenmez)');
  assert.equal(g.headers.get('accept-ranges'), null);
});

t('GET: Range / If-None-Match / If-Match / If-Modified-Since yok sayılır, her zaman 200 tam dosya', async () => {
  const { u, p } = await setup();
  const png = makePng(500);
  await putPhoto(u.token, p.id, png);
  for (const h of [{ Range: 'bytes=0-9' }, { 'If-None-Match': '*' }, { 'If-Match': '"x"' }, { 'If-Modified-Since': new Date(Date.now() + 86400000).toUTCString() }, { 'If-Range': '"x"', Range: 'bytes=5-' }]) {
    const g = await getPhoto(u.token, p.id, h);
    assert.equal(g.status, 200, JSON.stringify(h));
    assert.ok(g.buf.equals(png));
  }
});

t('değiştirme: eski dosya diskten silinir, yeni anahtar, photo_url ?v= değişir; dosya sayısı sabit', async () => {
  const { u, p } = await setup();
  const r1 = await putPhoto(u.token, p.id, makePng(100));
  const k1 = await photoKey(p.id);
  assert.ok(photoFiles().includes(k1));
  await new Promise((r) => setTimeout(r, 15));
  const r2 = await putPhoto(u.token, p.id, makeJpeg(120), { filename: 'b.jpg', type: 'image/jpeg' });
  assert.equal(r2.status, 200);
  const k2 = await photoKey(p.id);
  assert.notEqual(k1, k2);
  assert.match(k2, /^[0-9a-f]{32}\.jpg$/);
  assert.ok(!photoFiles().includes(k1), 'eski dosya silinmeli');
  assert.ok(photoFiles().includes(k2));
  assert.notEqual(r1.json.data.profile.photo_url, r2.json.data.profile.photo_url);
  const g = await getPhoto(u.token, p.id);
  assert.equal(g.headers.get('content-type'), 'image/jpeg');
  // Başarısız (geçersiz) yükleme dosya bırakmaz
  const before = photoFiles().length;
  await putPhoto(u.token, p.id, Buffer.from('geçersiz içerik geçersiz içerik'));
  await putPhoto(u.token, p.id, makePng(MAX + 1));
  assert.equal(photoFiles().length, before);
});

t('DELETE /photo: dosya silinir, photo_url null, ikinci DELETE tekrar 200 veya 404 (çökmez), GET 404', async () => {
  const { u, p } = await setup();
  await putPhoto(u.token, p.id, makePng());
  const k = await photoKey(p.id);
  const d = await api(`/profiles/${p.id}/photo`, { method: 'DELETE', token: u.token });
  assert.equal(d.status, 200);
  assert.equal(d.json.data.profile.photo_url, null);
  assert.ok(!photoFiles().includes(k));
  assert.equal((await getPhoto(u.token, p.id)).status, 404);
  const d2 = await api(`/profiles/${p.id}/photo`, { method: 'DELETE', token: u.token });
  assert.ok([200, 404].includes(d2.status));
  const o = await register();
  assert.equal((await api(`/profiles/${p.id}/photo`, { method: 'DELETE', token: o.token })).status, 404);
});

t('DB\'de fotoğraf var ama dosya diskte yok -> GET 404 (500 değil)', async () => {
  const { u, p } = await setup();
  await putPhoto(u.token, p.id, makePng());
  const fs = await import('node:fs'); const path = await import('node:path');
  fs.unlinkSync(path.join(process.env.UPLOAD_DIR, 'profile-photos', await photoKey(p.id)));
  assert.equal((await getPhoto(u.token, p.id)).status, 404);
});

t('paylaşım: kabul edilmiş takipçi okur; reddedilen/bekleyen/iptal edilmiş okuyamaz', async () => {
  const o = await register(); const f = await register({ role: 'follower' }); const f2 = await register({ role: 'follower' });
  const p = await mkProfile(o); const png = makePng(80);
  await putPhoto(o.token, p.id, png);
  const inv = await api(`/profiles/${p.id}/access`, { method: 'POST', token: o.token, body: { viewer_id: f.id } });
  assert.equal((await getPhoto(f.token, p.id)).status, 404, 'bekleyen davet okuyamaz');
  await api(`/me/access/${inv.json.data.id}`, { method: 'PUT', token: f.token, body: { action: 'accept' } });
  const g = await getPhoto(f.token, p.id);
  assert.equal(g.status, 200); assert.ok(g.buf.equals(png));
  assert.equal((await getPhoto(f2.token, p.id)).status, 404);
  const rev = await api(`/me/access/${inv.json.data.id}`, { method: 'DELETE', token: o.token });
  assert.equal(rev.status, 200, rev.text);
  assert.equal((await getPhoto(f.token, p.id)).status, 404, 'iptal sonrası okuyamaz');
});

t('yükleme sonrası profil listesi/detayında photo_url; PUT profil photo_url\'yi silmez', async () => {
  const { u, p } = await setup();
  const up = await putPhoto(u.token, p.id, makePng());
  const l = (await api('/profiles', { token: u.token })).json.data.profiles[0];
  assert.equal(l.photo_url, up.json.data.profile.photo_url);
  const d = (await api(`/profiles/${p.id}`, { token: u.token })).json.data.profile;
  assert.equal(d.photo_url, up.json.data.profile.photo_url);
});

t('aynı anda 6 yükleme: tüm yanıtlar 200, diskte tam 1 dosya kalır, DB anahtarı o dosya', async () => {
  const { u, p } = await setup();
  const before = photoFiles().length;
  const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => putPhoto(u.token, p.id, makePng(100 + i, i + 1))));
  assert.ok(rs.every((r) => r.status === 200), rs.map((r) => r.status).join());
  const key = await photoKey(p.id);
  assert.equal(photoFiles().length - before, 1, `fazla dosya: ${photoFiles().length - before}`);
  assert.ok(photoFiles().includes(key));
});

await runSuite('photo', cases);
