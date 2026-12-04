// Kayıt doğrulaması, mass assignment, giriş ve hata mesajı sızıntıları (endpoint.md §3.1-3.3, §3.13).
// Çalıştırma: bash tests/qa/reset-db.sh qa_auth_test && QA_DB=qa_auth_test node tests/qa/auth/register_login.test.mjs
import assert from 'node:assert/strict';
import { runSuite } from '../harness.mjs';
import { api, sql, reg, login, uniq, PASSWORD, register, userRow, jwt } from './fixtures.mjs';

const em = (p = 'r') => `${uniq(p)}@example.com`;
const body = (o = {}) => ({ full_name: 'QA Kayıt', email: em(), password: PASSWORD, ...o });
const keys = (o) => Object.keys(o).sort();
const USER_KEYS = ['created_at', 'email', 'email_verified', 'email_verified_at', 'full_name', 'id', 'is_active', 'role', 'updated_at'];

const cases = [];
const t = (title, fn) => cases.push([title, fn]);

// ---------------------------------------------------------------- KAYIT
t('kayıt: 201 yanıtı yalnızca sözleşmedeki alanları taşır, hash/token_version sızmaz', async () => {
  const b = body();
  const r = await reg(b);
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(keys(r.json.data.user), USER_KEYS);
  assert.deepEqual(keys(r.json.data), ['user']);
  assert.equal(r.json.data.user.role, 'monitored');
  assert.equal(r.json.data.user.is_active, true);
  assert.equal(r.json.data.user.email_verified, false);
  assert.equal(r.json.data.user.email_verified_at, null);
  assert.match(r.json.data.user.created_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.equal(typeof r.json.data.user.id, 'string');
  assert.equal(r.text.includes('password'), false, 'yanıtta "password" geçmemeli');
  assert.equal(r.text.includes('token_version'), false);
});

t('kayıt: e-posta küçük harfe çevrilir ve kırpılır; farklı yazımla giriş yapılır', async () => {
  const local = uniq('Mixed');
  const r = await reg(body({ email: `  ${local.toUpperCase()}@Example.COM \t` }));
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.data.user.email, `${local}@example.com`.toLowerCase());
  const row = await sql('SELECT email FROM users WHERE id = ?', [r.json.data.user.id]);
  assert.equal(row[0].email, `${local}@example.com`.toLowerCase());
  const l = await login(`${local}@EXAMPLE.com`);
  assert.equal(l.status, 200, l.text);
  assert.equal(l.json.data.user.email, `${local}@example.com`.toLowerCase());
});

t('kayıt: aynı e-posta farklı büyük/küçük harf veya boşlukla 409', async () => {
  const e = em('dup');
  assert.equal((await reg(body({ email: e }))).status, 201);
  for (const v of [e, e.toUpperCase(), ` ${e} `, e.replace('@', '@').replace('example', 'EXAMPLE')]) {
    const r = await reg(body({ email: v }));
    assert.equal(r.status, 409, `${JSON.stringify(v)} → ${r.text}`);
    assert.equal(r.json.error.code, 'CONFLICT');
  }
});

t('kayıt: eşzamanlı 6 kayıt aynı e-posta → tek 201, kalanı 409 (500 yok)', async () => {
  const e = em('race');
  const rs = await Promise.all(Array.from({ length: 6 }, () => reg(body({ email: e }))));
  const st = rs.map((r) => r.status).sort();
  assert.equal(st.filter((s) => s === 201).length, 1, `durumlar: ${st} ${rs.find((r) => r.status >= 500)?.text ?? ''}`);
  assert.ok(st.every((s) => s === 201 || s === 409), `beklenmeyen durum: ${st} ${rs.find((r) => ![201, 409].includes(r.status))?.text}`);
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM users WHERE email = ?', [e]))[0].c), 1);
});

t('kayıt: farklı aksan/harf biçimli ama FARKLI e-posta adresleri ayrı hesap olabilmeli (COLLATE ai_ci tuzağı)', async () => {
  const base = uniq('acc');
  assert.equal((await reg(body({ email: `${base}s@example.com` }))).status, 201);
  // Sözleşme: yalnızca küçük harfe çevirme yapılır; "ş" ile "s" farklı adreslerdir.
  const r = await reg(body({ email: `${base}ş@example.com` }));
  assert.equal(r.status, 201, `farklı adres aksan duyarsız karşılaştırmayla çakışma sayıldı: ${r.status} ${r.text}`);
});

t('kayıt: aksanlı e-posta ile giriş, aksansız adresin hesabına girmemeli', async () => {
  const base = uniq('acl');
  const u = await register({ email: `${base}s@example.com` });
  const l = await login(`${base}ş@example.com`);
  assert.equal(l.status, 401, `farklı yazımlı adresle başka hesaba giriş yapıldı: ${l.status}`);
  assert.ok(u.id);
});

t('kayıt: geçersiz e-postalar 422', async () => {
  const bad = ['', ' ', 'a', 'a@b', '@example.com', 'a@', 'a b@example.com', 'a@exa mple.com', 'a@@example.com', 123, null, true, [], {}, ['a@example.com'], { a: 1 }];
  for (const e of bad) {
    const r = await reg(body({ email: e }));
    assert.equal(r.status, 422, `${JSON.stringify(e)} → ${r.status} ${r.text}`);
    assert.equal(r.json.error.code, 'VALIDATION_ERROR');
    assert.ok(r.json.error.details.some((d) => d.field === 'email'));
  }
  assert.equal((await reg({ full_name: 'x', password: PASSWORD })).status, 422, 'e-posta yok');
});

t('kayıt: e-posta 254 karakter kabul, 255 → 422', async () => {
  const mk = (n) => `${'a'.repeat(n - '@example.com'.length - 1)}${uniq('').slice(-1)}@example.com`;
  // 254 karakterlik adres benzersiz olmalı: rastgele son karakter yerine tüm adresi uniq ile üret
  const pad = (n) => { const u = uniq('l').replace(/[^a-z0-9]/g, ''); return `${u}${'a'.repeat(n - u.length - '@example.com'.length)}@example.com`; };
  const ok = pad(254); assert.equal(ok.length, 254);
  const r = await reg(body({ email: ok }));
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.data.user.email, ok);
  const l = await login(ok); assert.equal(l.status, 200);
  const tooLong = pad(255); assert.equal(tooLong.length, 255);
  assert.equal((await reg(body({ email: tooLong }))).status, 422);
  assert.ok(mk);
});

t('kayıt: şifre uzunluk sınırları (5 → 422, 6 ve 72 → 201, 73 → 422)', async () => {
  for (const [pw, st] of [['abcde', 422], ['abcdef', 201], ['a'.repeat(72), 201], ['a'.repeat(73), 422], ['', 422]]) {
    const r = await reg(body({ password: pw }));
    assert.equal(r.status, st, `uzunluk ${pw.length} → ${r.status} ${r.text}`);
  }
  for (const bad of [123456, null, true, [], {}, ['abcdefg'], undefined]) {
    const r = await reg(body({ password: bad }));
    assert.equal(r.status, 422, `${JSON.stringify(bad)} → ${r.status}`);
  }
});

t('kayıt: yalnızca boşluktan oluşan 6 karakterlik şifre sözleşmeye göre geçerlidir ve girişte çalışır', async () => {
  const e = em('sp'); const pw = '      ';
  const r = await reg(body({ email: e, password: pw }));
  assert.equal(r.status, 201, r.text);
  assert.equal((await login(e, pw)).status, 200);
});

t('kayıt: çok baytlı Unicode şifre — 72 BAYT üstü 422, 72 bayt kabul; bcrypt kesmesi sessizce geçmez', async () => {
  const c36 = 'ç'.repeat(36);           // 72 bayt
  const c37 = 'ç'.repeat(37);           // 74 bayt
  const e18 = '😀'.repeat(18);          // 72 bayt
  const e19 = '😀'.repeat(19);          // 76 bayt (19 karakter)
  for (const [pw, st, why] of [[c36, 201, '36x ç = 72 bayt'], [c37, 422, '37x ç = 74 bayt'], [e18, 201, '18 emoji = 72 bayt'], [e19, 422, '19 emoji = 76 bayt']]) {
    const email = em('mb');
    const r = await reg(body({ email, password: pw }));
    assert.equal(r.status, st, `${why} → ${r.status} ${r.text}`);
    if (st === 201) assert.equal((await login(email, pw)).status, 200, `${why}: giriş`);
  }
  // Çok baytlı ama bayt olarak ≥ 6, karakter olarak < 6 → 422 (alt sınır karakter bazlı)
  assert.equal((await reg(body({ password: 'çççç' }))).status, 422, '4 karakter (8 bayt) alt sınırın altında');
  assert.equal((await reg(body({ password: 'çççççç' }))).status, 201, '6 karakter (12 bayt)');
});

t('giriş: 72 bayttan uzun parola bcrypt kesmesi nedeniyle kabul edilmemeli (72 bayt şifreye sahip hesap)', async () => {
  const pw = 'Aa1!'.repeat(18); // 72 bayt
  const e = em('trunc');
  assert.equal((await reg(body({ email: e, password: pw }))).status, 201);
  assert.equal((await login(e, pw)).status, 200);
  const l = await login(e, `${pw}KESILECEK-KISIM`);
  assert.equal(l.status, 401, `72 bayttan sonrası yok sayıldı, yanlış şifreyle giriş yapıldı (${l.status})`);
});

t('giriş: şifrede NUL karakter varsa NUL sonrası kısım doğrulamaya katılır', async () => {
  const e = em('nul');
  assert.equal((await reg(body({ email: e, password: 'abcdef\u0000xyz' }))).status, 201);
  assert.equal((await login(e, 'abcdef\u0000xyz')).status, 200);
  assert.equal((await login(e, 'abcdef\u0000other')).status, 401, 'NUL sonrası farklı kısım');
  assert.equal((await login(e, 'abcdef')).status, 401, 'NUL öncesi kısım tek başına');
});

t('kayıt: role doğrulaması', async () => {
  for (const [role, expectStatus] of [[undefined, 201], [null, 201], ['monitored', 201], ['follower', 201]]) {
    const r = await reg(body(role === undefined ? {} : { role }));
    assert.equal(r.status, expectStatus, `${role} → ${r.text}`);
    assert.equal(r.json.data.user.role, role ?? 'monitored');
  }
  for (const role of ['admin', 'ADMIN', 'Monitored', ' follower', 'follower ', '', 'superuser', 1, true, [], ['follower'], {}, 'monitored,follower']) {
    const r = await reg(body({ role }));
    assert.equal(r.status, 422, `${JSON.stringify(role)} → ${r.status} ${r.text}`);
    assert.ok(r.json.error.details.some((d) => d.field === 'role'));
    assert.equal((await sql('SELECT COUNT(*) c FROM users WHERE email = ?', [r.json?.email ?? ''])).length, 1);
  }
});

t('kayıt: monitored için varsayılan eşikler oluşur, follower için oluşmaz', async () => {
  const m = await reg(body({ role: 'monitored' }));
  const f = await reg(body({ role: 'follower' }));
  const th = async (id) => ({
    t: (await sql('SELECT COUNT(*) c FROM thresholds WHERE user_id = ?', [id]))[0].c,
    f: (await sql('SELECT COUNT(*) c FROM fall_thresholds WHERE user_id = ?', [id]))[0].c,
    fe: (await sql('SELECT COUNT(*) c FROM thresholds WHERE user_id = ? AND is_enabled = 1', [id]))[0].c,
  });
  const a = await th(m.json.data.user.id); const b = await th(f.json.data.user.id);
  a.t = Number(a.t); a.f = Number(a.f); a.fe = Number(a.fe); b.t = Number(b.t); b.f = Number(b.f); b.fe = Number(b.fe);
  assert.equal(a.t, 1); assert.ok(a.f >= 9, `düşme eşiği sayısı ${a.f}`); assert.equal(a.fe, 0, 'is_enabled=false olmalı');
  assert.deepEqual(b, { t: 0, f: 0, fe: 0 });
});

t('kayıt: mass assignment — is_active, role, token_version, id, email_verified_at, deleted_at vb. yok sayılır', async () => {
  const extra = {
    is_active: false, isActive: false, id: '999999', user_id: '999999', token_version: 77, email_verified_at: '2020-01-01T00:00:00Z', email_verified: true,
    deleted_at: '2020-01-01T00:00:00Z', data_purged_at: '2020-01-01T00:00:00Z', password_hash: '$2a$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ012', created_at: '2001-01-01T00:00:00Z',
    is_admin: true, admin: true, permissions: ['*'], roles: ['admin'], __proto__: { role: 'admin' },
  };
  const e = em('mass');
  const r = await reg(body({ email: e, ...extra }));
  assert.equal(r.status, 201, r.text);
  const u = r.json.data.user;
  assert.notEqual(u.id, '999999'); assert.equal(u.is_active, true); assert.equal(u.role, 'monitored');
  assert.equal(u.email_verified, false); assert.ok(!u.created_at.startsWith('2001'));
  const row = await userRow(u.id);
  assert.equal(Number(row.token_version), 0); assert.equal(Number(row.is_active), 1);
  assert.equal(row.email_verified_at, null); assert.equal(row.deleted_at, null); assert.equal(row.data_purged_at, null);
  assert.notEqual(row.password_hash, extra.password_hash);
  assert.equal((await login(e)).status, 200, 'gerçek şifreyle giriş');
});

t('kayıt: role=follower + is_active/role=admin birlikte → follower kalır', async () => {
  const r = await reg(body({ role: 'follower', is_active: false, token_version: 5 }));
  assert.equal(r.status, 201); assert.equal(r.json.data.user.role, 'follower'); assert.equal(r.json.data.user.is_active, true);
});

t('kayıt: full_name doğrulaması (boş, boşluk, 151 → 422; 150 → 201; kırpma; tür)', async () => {
  for (const n of ['', '   ', 'x'.repeat(151), 12, null, [], {}, undefined]) {
    const r = await reg(body({ full_name: n }));
    assert.equal(r.status, 422, `${JSON.stringify(n)?.slice(0, 20)} → ${r.status}`);
    assert.ok(r.json.error.details.some((d) => d.field === 'full_name'));
  }
  const r150 = await reg(body({ full_name: 'ş'.repeat(150) }));
  assert.equal(r150.status, 201, r150.text);
  const trimmed = await reg(body({ full_name: '  Ad Soyad  ' }));
  assert.equal(trimmed.json.data.user.full_name, 'Ad Soyad');
  const emoji = await reg(body({ full_name: '😀 Ad' }));
  assert.equal(emoji.status, 201, 'utf8mb4 (emoji) ad kabul edilmeli: ' + emoji.text);
  assert.equal(emoji.json.data.user.full_name, '😀 Ad');
});

t('kayıt: bozuk/boş/dizi gövde ve yanlış Content-Type → 4xx, asla 5xx', async () => {
  const cases2 = [
    ['{bozuk', { 'Content-Type': 'application/json' }],
    ['', { 'Content-Type': 'application/json' }],
    ['[]', { 'Content-Type': 'application/json' }],
    ['null', { 'Content-Type': 'application/json' }],
    ['"str"', { 'Content-Type': 'application/json' }],
    ['full_name=a&email=b', { 'Content-Type': 'application/x-www-form-urlencoded' }],
    ['{"full_name":"a"}', { 'Content-Type': 'text/plain' }],
  ];
  for (const [b, headers] of cases2) {
    for (const path of ['/auth/register', '/auth/login', '/auth/refresh', '/auth/logout', '/auth/verify-email', '/auth/verify-email/resend', '/auth/forgot-password', '/auth/reset-password']) {
      const r = await api(path, { method: 'POST', body: b, headers });
      assert.ok(r.status >= 400 && r.status < 500, `${path} ${JSON.stringify(b)} ${headers['Content-Type']} → ${r.status} ${r.text.slice(0, 120)}`);
      assert.ok(r.json && r.json.success === false && r.json.error?.code, `${path}: hata gövdesi biçimi`);
    }
  }
});

t('kayıt: 100 KB üstü JSON gövdesi 413', async () => {
  const r = await reg(body({ full_name: 'x'.repeat(150 * 1024) }));
  assert.equal(r.status, 413, r.text.slice(0, 100));
  assert.equal(r.json.error.code, 'PAYLOAD_TOO_LARGE');
});

t('kayıt: SQL/NoSQL benzeri girdiler güvenle işlenir', async () => {
  const r = await reg(body({ email: "x'; DROP TABLE users;--@example.com", full_name: "Robert'); DROP TABLE users;--" }));
  assert.ok([201, 422].includes(r.status), r.text);
  assert.equal((await sql('SELECT COUNT(*) c FROM users'))[0].c > 0, true);
  const r2 = await reg(body({ email: { $ne: null } }));
  assert.equal(r2.status, 422);
  const l = await api('/auth/login', { method: 'POST', body: { email: { $gt: '' }, password: { $gt: '' } } });
  assert.ok([400, 401, 422].includes(l.status), `login obje gövdesi → ${l.status}`);
});

// ---------------------------------------------------------------- GİRİŞ
t('giriş: yanıt biçimi, JWT içeriği ve süreler', async () => {
  const e = em('li'); await reg(body({ email: e }));
  const l = await login(e);
  assert.equal(l.status, 200, l.text);
  const d = l.json.data;
  assert.deepEqual(keys(d), ['access_token', 'expires_in', 'refresh_expires_in', 'refresh_token', 'token_type', 'user']);
  assert.equal(d.token_type, 'Bearer'); assert.equal(d.expires_in, 3600); assert.equal(d.refresh_expires_in, 30 * 86400);
  assert.deepEqual(keys(d.user), USER_KEYS);
  assert.equal(d.user.email_verified, false, 'doğrulanmamış hesap girebilir');
  const p = jwt.decode(d.access_token);
  assert.equal(p.userId, d.user.id); assert.equal(p.tv, 0); assert.match(p.fid, /^[0-9a-f]{32}$/);
  assert.equal(p.exp - p.iat, 3600);
  assert.equal(jwt.decode(d.access_token, { complete: true }).header.alg, 'HS256');
  assert.ok(d.refresh_token.length >= 32);
  assert.notEqual(d.refresh_token, d.access_token);
  // Ham refresh token DB'de yok; yalnızca SHA-256
  const rows = await sql('SELECT token_hash FROM refresh_tokens WHERE user_id = ?', [d.user.id]);
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].token_hash, d.refresh_token);
  const all = JSON.stringify(await sql('SELECT * FROM refresh_tokens WHERE user_id = ?', [d.user.id]));
  assert.equal(all.includes(d.refresh_token), false);
  assert.equal(l.text.includes('password_hash'), false);
});

t('giriş: yanlış şifre ve olmayan hesap aynı 401 yanıtını verir (gövde birebir aynı)', async () => {
  const e = em('enum'); await reg(body({ email: e }));
  const wrong = await login(e, 'YanlisSifre999');
  const none = await login(em('yok'), 'YanlisSifre999');
  assert.equal(wrong.status, 401); assert.equal(none.status, 401);
  assert.deepEqual(wrong.json, none.json, 'mesaj/kod/ayrıntı farkı hesap varlığını sızdırır');
  assert.equal(wrong.json.error.code, 'UNAUTHORIZED');
  assert.equal(wrong.json.error.details, null);
});

t('giriş: pasif hesap — şifre doğruysa 403, yanlışsa 401 (pasiflik sızmaz)', async () => {
  const u = await register();
  await sql('UPDATE users SET is_active = 0 WHERE id = ?', [u.id]);
  const ok = await login(u.email); assert.equal(ok.status, 403, ok.text);
  assert.equal(ok.json.error.code, 'FORBIDDEN');
  const bad = await login(u.email, 'YanlisSifre999');
  assert.equal(bad.status, 401, 'şifre yanlışken pasiflik bilgisi verilmemeli');
  assert.deepEqual(bad.json, (await login(em('yok'), 'YanlisSifre999')).json);
  assert.equal((await sql('SELECT COUNT(*) c FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL', [u.id]))[0].c >= 0, true);
  // Pasif hesaba yeni oturum açılmamış olmalı
  const before = (await sql('SELECT COUNT(*) c FROM refresh_tokens WHERE user_id = ?', [u.id]))[0].c;
  await login(u.email);
  assert.equal((await sql('SELECT COUNT(*) c FROM refresh_tokens WHERE user_id = ?', [u.id]))[0].c, before);
});

t('giriş: e-posta büyük/küçük harf ve boşluk duyarsız; şifre duyarlı', async () => {
  const e = em('case'); await reg(body({ email: e }));
  assert.equal((await login(`  ${e.toUpperCase()}  `)).status, 200);
  assert.equal((await login(e, PASSWORD.toLowerCase())).status, 401);
  assert.equal((await login(e, `${PASSWORD} `)).status, 401, 'sondaki boşluk farklı şifredir');
});

t('giriş: eksik/yanlış türde alanlar 4xx (500 yok)', async () => {
  const e = em('bad'); await reg(body({ email: e }));
  for (const b of [{}, { email: e }, { password: PASSWORD }, { email: e, password: '' }, { email: '', password: PASSWORD }, { email: e, password: 123 }, { email: [e], password: PASSWORD }, { email: e, password: [PASSWORD] }, { email: null, password: null }, { email: e, password: { a: 1 } }]) {
    const r = await api('/auth/login', { method: 'POST', body: b });
    assert.ok([400, 401, 422].includes(r.status), `${JSON.stringify(b)} → ${r.status} ${r.text}`);
  }
});

t('giriş: her giriş ayrı oturum açar (farklı aile), diğer oturumlar etkilenmez', async () => {
  const u = await register();
  const l2 = await login(u.email); const l3 = await login(u.email);
  const fids = [u.token, l2.json.data.access_token, l3.json.data.access_token].map((x) => jwt.decode(x).fid);
  assert.equal(new Set(fids).size, 3);
  for (const tok of [u.token, l2.json.data.access_token, l3.json.data.access_token]) assert.equal((await api('/me', { token: tok })).status, 200);
});

t('giriş: yanıt süresi hesap varlığını belli etmez (olmayan hesap için de bcrypt çalışır)', async () => {
  const e = em('tm'); await reg(body({ email: e }));
  const time = async (email) => { const t0 = process.hrtime.bigint(); await login(email, 'YanlisSifre999'); return Number(process.hrtime.bigint() - t0) / 1e6; };
  await time(e); await time(em('warm'));
  const known = []; const unknown = [];
  for (let i = 0; i < 5; i++) { known.push(await time(e)); unknown.push(await time(em('yok'))); }
  const med = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
  assert.ok(med(unknown) > med(known) * 0.5, `olmayan hesap belirgin hızlı: bilinen ${med(known).toFixed(0)}ms / olmayan ${med(unknown).toFixed(0)}ms`);
});

t('giriş: silinmiş (anonimleşmiş) hesap eski e-posta, tombstone e-posta ve "!" şifresiyle girilemez', async () => {
  const u = await register();
  const d = await api('/users/me', { method: 'DELETE', token: u.token, body: { password: PASSWORD } });
  assert.equal(d.status, 200, d.text);
  const row = await userRow(u.id);
  for (const [email, pw] of [[u.email, PASSWORD], [row.email, PASSWORD], [row.email, '!'], [row.email, row.password_hash]]) {
    const r = await login(email, pw);
    assert.equal(r.status, 401, `${email.slice(0, 20)} → ${r.status} ${r.text}`);
  }
});

t('/me: yanıt alanları ve Cache-Control: no-store', async () => {
  const u = await register();
  const r = await api('/me', { token: u.token });
  assert.equal(r.status, 200); assert.deepEqual(keys(r.json.data), USER_KEYS);
  assert.match(r.headers.get('cache-control') ?? '', /no-store/);
  const r2 = await api('/users/me', { token: u.token });
  assert.deepEqual(r2.json.data, r.json.data, '/users/me ile aynı yanıt');
});

t('rol değiştirilemez: /me üzerinde PUT/PATCH ile role gönderimi etkisiz', async () => {
  const f = await register({ role: 'follower' });
  for (const method of ['PUT', 'PATCH', 'POST']) {
    const r = await api('/me', { method, token: f.token, body: { role: 'monitored', is_active: false, full_name: 'X' } });
    assert.ok([403, 404, 405].includes(r.status), `${method} /me → ${r.status}`);
  }
  assert.equal((await userRow(f.id)).role, 'follower');
});

await runSuite('register_login', cases);
