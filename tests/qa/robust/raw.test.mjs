// Ham HTTP davranışı: bozuk JSON, Content-Type/kodlama, gövde boyutu, Authorization, URL, bilinmeyen rota/metot, fotoğraf yükleme.
// Çalıştır: bash tests/qa/reset-db.sh qa_robust_test && QA_DB=qa_robust_test node tests/qa/robust/raw.test.mjs
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import net from 'node:net';
import { runSuite, baseUrl } from '../harness.mjs';
import { api, makeCtx, envelopeProblems, uniq } from './lib.mjs';

let ctx;
const okEnvelope = (r, status, code) => {
  assert.equal(r.status, status, `HTTP ${r.status} ${r.text.slice(0, 200)}`);
  const pr = envelopeProblems(r);
  assert.deepEqual(pr, [], pr.join('; '));
  if (code) assert.equal(r.json.error.code, code);
};
const clientErr = (r) => {
  assert.ok(r.status >= 400 && r.status < 500, `4xx beklenir, gelen ${r.status}: ${r.text.slice(0, 200)}`);
  const pr = envelopeProblems(r);
  assert.deepEqual(pr, [], pr.join('; '));
};
const fetchRaw = async (path, init) => {
  const res = await fetch(baseUrl + path, init);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, text, headers: res.headers };
};
// Node http istemcisini atlayıp TCP ile ham istek (çok uzun URL vb. için)
const tcp = (rawReq) => new Promise((resolve) => {
  const u = new URL(baseUrl);
  const s = net.connect(Number(u.port), u.hostname, () => s.write(rawReq));
  let buf = '';
  s.on('data', (d) => { buf += d.toString('utf8'); });
  s.on('close', () => resolve(buf));
  s.on('error', () => resolve(buf));
  setTimeout(() => { s.destroy(); }, 4000);
});
const prefix = () => new URL(baseUrl).pathname;

const cases = [
  ['bilgi: bağlam kur', async () => { ctx = await makeCtx(); }],
  ['bozuk JSON → 400 BAD_REQUEST zarfı (auth uçları)', async () => {
    for (const b of ['{', '{"a":', '{"email":"x",}', "{'a':1}", 'undefined', '{"a":1}}', '\u0000', '{"a":"\\x"}', '[1,']) okEnvelope(await api('/auth/login', { method: 'POST', body: b }), 400, 'BAD_REQUEST');
  }],
  ['bozuk JSON → 400 (korumalı uç, geçerli token)', async () => {
    okEnvelope(await api('/me/contacts', { method: 'POST', token: ctx.owner.token, body: '{bad' }), 400, 'BAD_REQUEST');
  }],
  ['bozuk JSON + token yok: 400 mü 401 mi (bilgi) — zarf geçerli olmalı', async () => {
    const r = await api('/me/contacts', { method: 'POST', body: '{bad' });
    clientErr(r);
  }],
  ['kök gövde olarak ilkel değer (null, sayı, string, true) → 400 ve zarf', async () => {
    for (const b of ['null', '0', '"x"', 'true', '1e309']) clientErr(await api('/auth/login', { method: 'POST', body: b }));
  }],
  ['kök gövde dizi → 4xx (500 değil) tüm yazma uçlarında', async () => {
    for (const [m, p, t] of [['POST', '/auth/login'], ['POST', '/me/contacts', ctx.owner.token], ['PUT', '/me/thresholds', ctx.owner.token], ['POST', '/profiles', ctx.owner.token], ['PUT', '/me/notification-preferences', ctx.owner.token], ['POST', '/measurements/batch', ctx.owner.token], ['POST', `/me/devices/${ctx.d1}/measurements`, ctx.owner.token], ['POST', '/support/tickets', ctx.owner.token], ['DELETE', '/users/me', ctx.owner.token]]) {
      clientErr(await api(p, { method: m, token: t, body: '[]' }));
      clientErr(await api(p, { method: m, token: t, body: '[{"a":1}]' }));
    }
  }],
  ['boş gövde + application/json → 4xx zarf (500 değil)', async () => {
    clientErr(await api('/auth/login', { method: 'POST', body: '', headers: { 'Content-Type': 'application/json' } }));
    clientErr(await api('/me/contacts', { method: 'POST', token: ctx.owner.token, body: '', headers: { 'Content-Type': 'application/json' } }));
  }],
  ['yanlış Content-Type (text/plain, form, xml, yok) → 4xx zarf', async () => {
    for (const ct of ['text/plain', 'application/xml', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/octet-stream']) {
      clientErr(await api('/auth/login', { method: 'POST', body: '{"email":"a@b.co","password":"123456"}', headers: { 'Content-Type': ct } }));
    }
    clientErr(await api('/auth/login', { method: 'POST', body: '{"email":"a@b.co","password":"123456"}', headers: { 'Content-Type': '' } }));
  }],
  ['form-urlencoded iç içe/dizi anahtarları 500 üretmez', async () => {
    for (const b of ['email[a][b][c]=1&password[]=x', 'email=a&password[$ne]=1', 'a[]=1&a[]=2', 'email=' + 'a'.repeat(50000), 'a[' .repeat(2000) + '=1', '__proto__[x]=1&constructor[prototype][y]=1']) {
      clientErr(await api('/auth/login', { method: 'POST', body: b, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }));
    }
  }],
  ['100 KB üstü JSON gövde → 413 PAYLOAD_TOO_LARGE (§12)', async () => {
    const big = JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(110 * 1024) });
    okEnvelope(await api('/auth/login', { method: 'POST', body: big }), 413, 'PAYLOAD_TOO_LARGE');
    okEnvelope(await api('/me/contacts', { method: 'POST', token: ctx.owner.token, body: big }), 413, 'PAYLOAD_TOO_LARGE');
  }],
  ['100 KB sınırı: ~99 KB gövde kabul (413 değil)', async () => {
    const r = await api('/auth/login', { method: 'POST', body: JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(99 * 1024) }) });
    assert.notEqual(r.status, 413);
    clientErr(r);
  }],
  ['çok büyük gövde urlencoded → 413 zarfı', async () => {
    okEnvelope(await api('/auth/login', { method: 'POST', body: 'a=' + 'x'.repeat(120 * 1024), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }), 413, 'PAYLOAD_TOO_LARGE');
  }],
  ['gzip bombası (küçük sıkıştırılmış, 10 MB açılmış) → 413, bellek şişmez', async () => {
    const z = zlib.gzipSync(Buffer.alloc(10 * 1024 * 1024, 0x20));
    const r = await fetchRaw('/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }, body: z });
    assert.ok([400, 413].includes(r.status), `HTTP ${r.status}`);
    assert.deepEqual(envelopeProblems(r), []);
  }],
  ['bozuk gzip gövdesi ve desteklenmeyen Content-Encoding → 4xx zarf', async () => {
    for (const enc of ['gzip', 'deflate', 'br', 'compress', 'zstd']) {
      const r = await fetchRaw('/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Encoding': enc }, body: Buffer.from('not-compressed') });
      clientErr(r);
    }
  }],
  ['charset farklı JSON (latin1/utf-16/geçersiz) → 4xx zarf (§12 dışı 415 bilgi)', async () => {
    for (const ct of ['application/json; charset=latin1', 'application/json; charset=utf-16', 'application/json; charset=bogus']) {
      const r = await api('/auth/login', { method: 'POST', body: '{"email":"a@b.co","password":"123456"}', headers: { 'Content-Type': ct } });
      clientErr(r);
    }
  }],
  ['geçersiz UTF-8 bayt dizisi gövdede → 4xx zarf', async () => {
    const r = await fetchRaw('/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0xfe, 0xc0, 0x80, 0x22, 0x7d]) });
    clientErr(r);
  }],
  ['UTF-8 BOM ile başlayan JSON', async () => {
    const r = await fetchRaw('/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: Buffer.from('﻿{"email":"a@b.co","password":"123456"}') });
    clientErr(r);
  }],
  ['Authorization varyasyonları → 401 UNAUTHORIZED zarfı', async () => {
    for (const h of ['', ' ', 'Bearer', 'Bearer ', 'Bearer   ', 'bearer abc', 'Basic Zm9vOmJhcg==', 'Bearer ' + 'a'.repeat(7000), 'Bearer a.b.c', 'Bearer null', 'Bearer undefined', 'Bearer ' + 'é', 'Token abc', 'Bearer\tabc']) {
      let r;
      try { r = await api('/me', { headers: { Authorization: h } }); } catch (e) { continue; /* istemci başlığı reddetti */ }
      okEnvelope(r, 401, 'UNAUTHORIZED');
    }
  }],
  ['alg:none ve kurcalanmış JWT → 401', async () => {
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const none = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ userId: ctx.owner.id })}.`;
    okEnvelope(await api('/me', { token: none }), 401, 'UNAUTHORIZED');
    const good = ctx.owner.token.split('.');
    okEnvelope(await api('/me', { token: `${good[0]}.${b64({ userId: '1' })}.${good[2]}` }), 401, 'UNAUTHORIZED');
    okEnvelope(await api('/me', { token: `${good[0]}.${good[1]}.` }), 401, 'UNAUTHORIZED');
  }],
  ['token ve bozuk gövde birlikte, yazma ucunda sırayla 4xx zarf', async () => {
    clientErr(await api('/me/thresholds', { method: 'PUT', token: 'x', body: '{' }));
  }],
  ['çok uzun id (path) → 4xx zarf, 500 değil', async () => {
    for (const p of [`/me/events/${'9'.repeat(5000)}`, `/profiles/${'9'.repeat(5000)}`, `/devices/${'9'.repeat(3000)}/transfer`, `/me/access/${'9'.repeat(2000)}`, `/support/tickets/${'9'.repeat(4000)}`, `/me/devices/${'9'.repeat(4000)}/heartbeat`]) {
      for (const m of ['GET', 'PUT', 'DELETE', 'POST']) clientErr(await api(p, { method: m, token: ctx.owner.token, body: m === 'GET' ? undefined : {} }));
    }
  }],
  ['çok uzun URL (8 KB) → 404 zarf; 100 KB → sunucu 431/414 ile süreci korur (bilgi)', async () => {
    const r1 = await api('/' + 'a'.repeat(8000));
    okEnvelope(r1, 404, 'NOT_FOUND');
    const resp = await tcp(`GET ${prefix()}/${'a'.repeat(100000)} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
    assert.match(resp, /^HTTP\/1\.1 (431|414|404|400)/, resp.slice(0, 100));
    // sunucu hâlâ ayakta
    assert.equal((await api('/health')).status, 200);
  }],
  ['çok uzun sorgu dizgesi ve çok sayıda parametre → 4xx/2xx, 500 değil', async () => {
    for (const q of ['?' + 'a=1&'.repeat(5000), `?page=${'9'.repeat(400)}`, `?limit=${'9'.repeat(400)}`, '?a[b][c][d][e][f][g][h][i][j][k]=1', '?page[]=1&page[]=2', '?status[$ne]=x', '?%E0%A4%A=1', '?page=1e9&limit=1e9', '?page=-1&limit=-1', '?page=0x10', '?start_date[]=a', '?device_id[]=1&device_id[]=2', '?profile_id=%00']) {
      for (const p of ['/me/events', '/me/measurements', '/me/notifications', '/support/tickets', '/me/devices/1/connection-events', '/me/summary', '/profiles', '/me/access']) {
        const r = await api(p + q, { token: ctx.owner.token });
        assert.ok(r.status < 500, `${p}${q.slice(0, 40)} -> ${r.status} ${r.text.slice(0, 150)}`);
        // 431: Node HTTP ayrıştırıcısı başlık/istek satırı sınırında isteği uygulamaya ulaşmadan keser (zarf yok)
        if (r.status === 431) continue;
        assert.deepEqual(envelopeProblems(r), [], `${p}${q.slice(0, 40)}`);
      }
    }
  }],
  ['bozuk yüzde kodlaması yolda (%E0%A4%A) → 400 BAD_REQUEST zarfı', async () => {
    // Rota eşleşen yollarda parametre çözülemezse 400; hiçbir rotayla eşleşmeyen yol 404 (iki durumda da §12 zarfı)
    for (const p of ['/me/events/%E0%A4%A', '/profiles/%', '/support/tickets/%zz', '/%E0%A4%A']) {
      const r = await api(p, { token: ctx.owner.token });
      okEnvelope(r, r.status === 404 ? 404 : 400, r.status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST');
    }
  }],
  ['bilinmeyen rota → 404 NOT_FOUND zarfı (her metotta)', async () => {
    for (const m of ['GET', 'POST', 'PUT', 'DELETE', 'PATCH']) {
      okEnvelope(await api('/nope', { method: m, body: m === 'GET' ? undefined : {} }), 404, 'NOT_FOUND');
      okEnvelope(await api('/me/nope', { method: m, token: ctx.owner.token, body: m === 'GET' ? undefined : {} }), 404, 'NOT_FOUND');
    }
    okEnvelope(await fetchRaw('/../../nope'), 404, 'NOT_FOUND');
    const root = await fetch(new URL(baseUrl).origin + '/nope');
    assert.equal(root.status, 404);
    assert.equal((await root.json()).error.code, 'NOT_FOUND');
  }],
  ['kimliksiz bilinmeyen alt rota: 401 mi 404 mü (tutarlılık — bilgi, zarf geçerli)', async () => {
    for (const p of ['/me/nope', '/profiles/1/nope/x', '/access', '/events', '/support/nope']) {
      const r = await api(p);
      clientErr(r);
    }
  }],
  ['yanlış HTTP metodu → tutarlı hata zarfı (405 yok; 404 beklenir)', async () => {
    for (const [m, p] of [['DELETE', '/auth/login'], ['GET', '/auth/login'], ['PUT', '/auth/register'], ['PATCH', '/me/thresholds'], ['POST', '/me'], ['GET', '/measurements/batch'], ['PUT', '/support/tickets'], ['DELETE', '/support/tickets/1'], ['POST', '/app/version'], ['PUT', '/health'], ['POST', '/health']]) {
      const r = await api(p, { method: m, token: ctx.owner.token, body: m === 'GET' ? undefined : {} });
      clientErr(r);
    }
  }],
  ['OPTIONS/HEAD → çökmez', async () => {
    for (const m of ['OPTIONS', 'HEAD']) {
      for (const p of ['/health', '/me', '/auth/login', '/nope']) {
        const r = await fetch(baseUrl + p, { method: m, headers: { Origin: 'http://x', 'Access-Control-Request-Method': 'POST' } });
        assert.ok(r.status < 500, `${m} ${p} ${r.status}`);
      }
    }
  }],
  ['yanıt başlıkları: JSON uçlarında Content-Type application/json', async () => {
    for (const p of ['/health', '/nope', '/me']) {
      const r = await api(p);
      assert.match(r.headers.get('content-type') || '', /application\/json/);
    }
  }],
  ['hata yanıtı bozuk istekte iç ayrıntı sızdırmaz (stack/yol/SQL)', async () => {
    for (const b of ['{', '{"email":{"$ne":1},"password":1}']) {
      const r = await api('/auth/login', { method: 'POST', body: b });
      assert.ok(!/node_modules|\.js:\d+|SELECT |at \w+ \(/i.test(r.text), r.text.slice(0, 300));
    }
  }],
  ['yazma uçlarında prototype kirletme denemesi etkisiz', async () => {
    await api('/me/contacts', { method: 'POST', token: ctx.owner.token, body: '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted2":"yes"}},"full_name":"P","phone_number":"+905550000001","priority":1}' });
    assert.equal({}.polluted, undefined);
    assert.equal({}.polluted2, undefined);
    const r = await api('/profiles', { method: 'POST', token: ctx.owner.token, body: '{"__proto__":{"first_name":"X"}}' });
    clientErr(r);
  }],
];

// Fotoğraf yükleme uçları (multipart)
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const photo = (token, form, id) => fetchRaw(`/profiles/${id ?? ctx.p1}/photo`, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: form });
cases.push(
  ['fotoğraf: geçerli PNG → 200', async () => {
    const f = new FormData(); f.append('photo', new Blob([png], { type: 'image/png' }), 'a.png');
    const r = await photo(ctx.owner.token, f); assert.equal(r.status, 200, r.text);
  }],
  ['fotoğraf: dosya yok / yanlış alan adı / ikinci dosya / ek alan → 422 VALIDATION_ERROR', async () => {
    const f1 = new FormData(); okEnvelope(await photo(ctx.owner.token, f1), 422, 'VALIDATION_ERROR');
    const f2 = new FormData(); f2.append('file', new Blob([png], { type: 'image/png' }), 'a.png'); okEnvelope(await photo(ctx.owner.token, f2), 422, 'VALIDATION_ERROR');
    const f3 = new FormData(); f3.append('photo', new Blob([png], { type: 'image/png' }), 'a.png'); f3.append('photo', new Blob([png], { type: 'image/png' }), 'b.png'); okEnvelope(await photo(ctx.owner.token, f3), 422, 'VALIDATION_ERROR');
    const f4 = new FormData(); f4.append('photo', new Blob([png], { type: 'image/png' }), 'a.png'); f4.append('extra', 'x'); okEnvelope(await photo(ctx.owner.token, f4), 422, 'VALIDATION_ERROR');
  }],
  ['fotoğraf: içerik PNG değil (MIME yalan) → 422; boş dosya → 422', async () => {
    const f = new FormData(); f.append('photo', new Blob([Buffer.from('hello text')], { type: 'image/png' }), 'a.png'); okEnvelope(await photo(ctx.owner.token, f), 422, 'VALIDATION_ERROR');
    const g = new FormData(); g.append('photo', new Blob([], { type: 'image/png' }), 'a.png'); clientErr(await photo(ctx.owner.token, g));
    const h = new FormData(); h.append('photo', new Blob([png.subarray(0, 20)], { type: 'image/png' }), 'a.png'); clientErr(await photo(ctx.owner.token, h));
  }],
  ['fotoğraf: >2 MB → 413 PAYLOAD_TOO_LARGE', async () => {
    const f = new FormData(); f.append('photo', new Blob([Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)])], { type: 'image/png' }), 'a.png');
    okEnvelope(await photo(ctx.owner.token, f), 413, 'PAYLOAD_TOO_LARGE');
  }],
  ['fotoğraf: uzun/yolsuz dosya adı, null bayt, Unicode ad → 500 değil', async () => {
    for (const name of ['../../etc/passwd.png', 'a'.repeat(5000) + '.png', 'x\u0000.png', '😀.png', '\ud800.png', 'con.png']) {
      const f = new FormData(); f.append('photo', new Blob([png], { type: 'image/png' }), name);
      const r = await photo(ctx.owner.token, f); assert.ok(r.status < 500, `${name.slice(0, 20)} -> ${r.status} ${r.text.slice(0, 150)}`);
      assert.deepEqual(envelopeProblems(r), []);
    }
  }],
  ['fotoğraf: bozuk multipart (sınır yok, kesik gövde, JSON gövde) → 4xx zarf', async () => {
    const h = (ct) => ({ Authorization: `Bearer ${ctx.owner.token}`, 'Content-Type': ct });
    for (const [ct, body] of [['multipart/form-data', 'abc'], ['multipart/form-data; boundary=', 'abc'], ['multipart/form-data; boundary=XX', '--XX\r\nContent-Disposition: form-data; name="photo"; filename="a.png"\r\n\r\nPNGDATA'], ['multipart/form-data; boundary=XX', '--XX--'], ['application/json', '{}'], ['multipart/form-data; boundary=XX', '--XX\r\nContent-Disposition: form-data; name="photo"\r\n\r\nxx\r\n--XX--']]) {
      const r = await fetchRaw(`/profiles/${ctx.p1}/photo`, { method: 'PUT', headers: h(ct), body });
      clientErr(r);
    }
  }],
  ['fotoğraf: başkasının/olmayan profil ve rol kontrolü → 404/403 zarfı, dosya işlenmeden', async () => {
    const f = () => { const x = new FormData(); x.append('photo', new Blob([png], { type: 'image/png' }), 'a.png'); return x; };
    okEnvelope(await photo(ctx.follower.token, f()), 403, 'FORBIDDEN');
    okEnvelope(await photo(ctx.owner.token, f(), '999999999'), 404, 'NOT_FOUND');
    okEnvelope(await photo(ctx.owner.token, f(), 'abc'), 400, 'BAD_REQUEST');
  }],
  ['fotoğraf: DELETE gövdeyle ve yok profilde → zarf', async () => {
    clientErr(await api('/profiles/999999999/photo', { method: 'DELETE', token: ctx.owner.token }));
  }],
);

await runSuite('raw', cases);
