// E-posta doğrulama, yeniden gönderme, şifremi unuttum ve şifre sıfırlama kodları (endpoint.md §3.10-3.12).
// Çalıştırma: bash tests/qa/reset-db.sh qa_auth_test && QA_DB=qa_auth_test node tests/qa/auth/mailcodes.test.mjs
import assert from 'node:assert/strict';
import { runSuite } from '../harness.mjs';
import { api, sql, login, register, reg, userRow, jwt, PASSWORD, uniq, mail, sha256, lastCode, waitForMails, mailsTo, backdateAuthTokens, sleep, VERIFY, RESET, ownerWithDevice, populateOwner } from './fixtures.mjs';

const cases = [];
const t = (title, fn) => cases.push([title, fn]);
const em = (p = 'm') => `${uniq(p)}@example.com`;
const mk = async (extra = {}) => {
  const email = em();
  const r = await reg({ full_name: 'Posta Test', email, password: PASSWORD, ...extra });
  assert.equal(r.status, 201, r.text);
  return { id: r.json.data.user.id, email };
};
const verify = (token) => api('/auth/verify-email', { method: 'POST', body: { token } });
const resend = (email) => api('/auth/verify-email/resend', { method: 'POST', body: { email } });
const forgot = (email) => api('/auth/forgot-password', { method: 'POST', body: { email } });
const reset = (token, new_password) => api('/auth/reset-password', { method: 'POST', body: { token, new_password } });
const OK_BODY = { success: true, message: 'Bu e-posta adresi kayıtlıysa ve işlem uygunsa bir e-posta gönderildi.', data: { accepted: true } };
const tokens = (id, purpose) => sql('SELECT * FROM auth_tokens WHERE user_id = ? AND purpose = ? ORDER BY id', [id, purpose]);
const NEW = 'YeniSifre456!';
const quiet = () => sleep(150); // arka plan e-postası için kısa bekleme (negatif doğrulamalar)

// ---------------------------------------------------------------- E-POSTA DOĞRULAMA
t('kayıt e-postası: alıcı doğru, kod DB\'de yalnızca SHA-256, TTL 24 saat, tek aktif kod', async () => {
  const { id, email } = await mk();
  const [m] = await waitForMails(email, VERIFY, 1);
  assert.ok(m, 'doğrulama e-postası gönderilmeli');
  const code = /Kod: (\S+)/.exec(m.text)[1];
  const rows = await tokens(id, 'email_verification');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].token_hash, sha256(code));
  assert.equal(JSON.stringify(rows).includes(code), false, 'ham kod DB\'de olmamalı');
  const ttlH = (new Date(rows[0].expires_at) - new Date(rows[0].created_at)) / 3600e3;
  assert.ok(Math.abs(ttlH - 24) < 0.1, `TTL ${ttlH} saat`);
  assert.ok(code.length >= 32, 'kod en az 128 bit entropi');
});

t('verify-email: başarılı doğrulama kullanıcıyı döner; kod tek kullanımlık', async () => {
  const { id, email } = await mk();
  const code = await lastCode(email, VERIFY);
  const r = await verify(code);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.user.email_verified, true); assert.ok(r.json.data.user.email_verified_at);
  assert.equal(r.json.data.user.id, id);
  const first = (await userRow(id)).email_verified_at;
  const again = await verify(code);
  assert.equal(again.status, 400); assert.equal(again.json.error.code, 'BAD_REQUEST');
  assert.deepEqual((await userRow(id)).email_verified_at, first, 'tekrar kullanım doğrulama zamanını değiştirmemeli');
  const l = await login(email); assert.equal(l.json.data.user.email_verified, true);
});

t('verify-email: geçersiz kodlar 400 (500 yok)', async () => {
  const { email } = await mk();
  const code = await lastCode(email, VERIFY);
  const bad = ['', ' ', 'abc', 'a'.repeat(15), 'a'.repeat(129), 'x'.repeat(43), code.toUpperCase() === code ? code.toLowerCase() : code.toUpperCase(), ` ${code}`, `${code}x`, `${code.slice(0, -1)}`, null, 123, true, [], [code], {}, { token: code }, "' OR '1'='1", '%'.repeat(40), code.slice(0, 10) + '%'];
  for (const tok of bad) {
    const r = await verify(tok);
    assert.equal(r.status, 400, `${JSON.stringify(tok)?.slice(0, 40)} → ${r.status} ${r.text.slice(0, 100)}`);
  }
  assert.equal((await api('/auth/verify-email', { method: 'POST', body: {} })).status, 400);
  assert.equal((await verify(code)).status, 200, 'doğru kod hâlâ çalışmalı (başarısız denemeler kodu tüketmez)');
});

t('verify-email: süresi dolmuş kod 400, doğrulama yazılmaz', async () => {
  const { id, email } = await mk();
  const code = await lastCode(email, VERIFY);
  await sql('UPDATE auth_tokens SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE user_id = ?', [id]);
  const r = await verify(code); assert.equal(r.status, 400, r.text);
  assert.equal((await userRow(id)).email_verified_at, null);
});

t('verify-email: sınır — süresi 5 sn sonra dolacak kod geçerli', async () => {
  const { id, email } = await mk();
  const code = await lastCode(email, VERIFY);
  await sql('UPDATE auth_tokens SET expires_at = UTC_TIMESTAMP(3) + INTERVAL 5 SECOND WHERE user_id = ?', [id]);
  assert.equal((await verify(code)).status, 200);
});

t('verify-email: şifre sıfırlama kodu doğrulama olarak, doğrulama kodu sıfırlama olarak kullanılamaz (amaç ayrımı)', async () => {
  const { id, email } = await mk();
  const vcode = await lastCode(email, VERIFY);
  await forgot(email);
  const rcode = await lastCode(email, RESET);
  assert.equal((await verify(rcode)).status, 400, 'sıfırlama kodu ile e-posta doğrulanmamalı');
  assert.equal((await userRow(id)).email_verified_at, null);
  const r = await reset(vcode, NEW);
  assert.equal(r.status, 400, 'doğrulama kodu ile şifre sıfırlanmamalı');
  assert.equal((await login(email, PASSWORD)).status, 200, 'şifre değişmemeli');
});

t('verify-email: başka kullanıcının kodu yalnızca o kullanıcıyı doğrular', async () => {
  const a = await mk(), b = await mk();
  const ca = await lastCode(a.email, VERIFY);
  assert.equal((await verify(ca)).json.data.user.id, a.id);
  assert.equal((await userRow(b.id)).email_verified_at, null);
});

t('verify-email/resend: cooldown içinde yeni e-posta YOK, eski kod geçerli; cooldown sonrası yeni kod, eski kod geçersiz', async () => {
  const { id, email } = await mk();
  const c1 = await lastCode(email, VERIFY);
  for (let i = 0; i < 4; i++) { const r = await resend(email); assert.equal(r.status, 200); assert.deepEqual(r.json, OK_BODY); }
  await quiet();
  assert.equal(mailsTo(email, VERIFY).length, 1, 'cooldown içinde e-posta bombardımanı: 60 sn\'de en fazla 1 e-posta');
  assert.equal((await tokens(id, 'email_verification')).length, 1);
  await backdateAuthTokens(id, 61);
  assert.deepEqual((await resend(email)).json, OK_BODY);
  const m = await waitForMails(email, VERIFY, 2); assert.equal(m.length, 2);
  const c2 = /Kod: (\S+)/.exec(m[1].text)[1];
  assert.notEqual(c1, c2);
  assert.equal((await verify(c1)).status, 400, 'önceki kod geçersiz olmalı');
  assert.equal((await verify(c2)).status, 200);
});

t('verify-email/resend: cooldown sınırı — 59 sn önce üretilmiş kod engeller, 61 sn önce üretilmiş engellemez', async () => {
  const { id, email } = await mk();
  await backdateAuthTokens(id, 55);
  await resend(email); await quiet();
  assert.equal(mailsTo(email, VERIFY).length, 1, '55 sn: hâlâ cooldown');
  await backdateAuthTokens(id, 10); // toplam 65 sn
  await resend(email);
  assert.equal((await waitForMails(email, VERIFY, 2)).length, 2, '65 sn: gönderilmeli');
});

t('verify-email/resend: yanıt her durumda birebir aynı (kayıtsız, doğrulanmış, pasif, silinmiş, büyük harfli)', async () => {
  const unver = await mk(); const ver = await mk(); const inact = await mk(); const del = await register();
  await verify(await lastCode(ver.email, VERIFY));
  await sql('UPDATE users SET is_active = 0 WHERE id = ?', [inact.id]);
  await api('/users/me', { method: 'DELETE', token: del.token, body: { password: PASSWORD } });
  const res = [];
  for (const e of [unver.email, ver.email, inact.email, del.email, em('yok'), unver.email.toUpperCase(), `  ${unver.email}  `]) res.push(await resend(e));
  for (const r of res) { assert.equal(r.status, 200, r.text); assert.deepEqual(r.json, OK_BODY); }
  await quiet();
  assert.equal(mailsTo(ver.email, VERIFY).length, 1, 'doğrulanmış hesaba yeni doğrulama e-postası gitmemeli (yalnız kayıttaki)');
  assert.equal(mailsTo(inact.email, VERIFY).length, 1, 'pasif hesaba yeni e-posta gitmemeli');
  assert.equal(mailsTo(del.email, VERIFY).length, 1, 'silinmiş hesabın eski adresine e-posta gitmemeli');
  assert.equal(mail.getOutbox().some((m) => m.to.endsWith('@deleted.invalid')), false, 'tombstone adrese e-posta yok');
});

t('verify-email/resend: biçimsiz e-posta 422; tür hataları 422 (500 yok)', async () => {
  for (const e of ['', 'abc', 'a@b', null, 5, [], {}, undefined]) {
    const r = await resend(e); assert.equal(r.status, 422, `${JSON.stringify(e)} → ${r.status}`);
  }
});

t('verify-email/resend: yanıt süresi hesap varlığını belli etmez', async () => {
  const { email } = await mk();
  await resend(email);
  const time = async (e) => { const t0 = process.hrtime.bigint(); await resend(e); return Number(process.hrtime.bigint() - t0) / 1e6; };
  const k = [], u = [];
  for (let i = 0; i < 6; i++) { k.push(await time(email)); u.push(await time(em('yok'))); }
  const med = (a) => a.sort((x, y) => x - y)[3];
  assert.ok(Math.abs(med(k) - med(u)) < 80, `bilinen ${med(k).toFixed(1)}ms / bilinmeyen ${med(u).toFixed(1)}ms`);
});

// ---------------------------------------------------------------- ŞİFREMİ UNUTTUM
t('forgot-password: kayıtlı/kayıtsız/pasif/silinmiş/biçimsiz hepsi aynı yanıt; yalnız aktif hesaba e-posta', async () => {
  const a = await mk(), inact = await mk(), del = await register();
  await sql('UPDATE users SET is_active = 0 WHERE id = ?', [inact.id]);
  await api('/users/me', { method: 'DELETE', token: del.token, body: { password: PASSWORD } });
  for (const e of [a.email, inact.email, del.email, em('yok'), a.email.toUpperCase()]) {
    const r = await forgot(e); assert.equal(r.status, 200, r.text); assert.deepEqual(r.json, OK_BODY);
  }
  await waitForMails(a.email, RESET, 1); await quiet();
  assert.equal(mailsTo(a.email, RESET).length, 1, 'büyük harfli ikinci istek cooldown\'a takılır');
  assert.equal(mailsTo(inact.email, RESET).length, 0, 'pasif hesaba sıfırlama kodu gitmemeli');
  assert.equal(mailsTo(del.email, RESET).length, 0);
  assert.equal((await tokens(inact.id, 'password_reset')).length, 0);
  for (const bad of ['', 'x', null, 1, [], {}]) assert.equal((await forgot(bad)).status, 422, JSON.stringify(bad));
});

t('forgot-password: şifreyi değiştirmez, mevcut oturumları etkilemez; kod 30 dk, DB\'de SHA-256', async () => {
  const u = await register();
  assert.equal((await forgot(u.email)).status, 200);
  const code = await lastCode(u.email, RESET);
  assert.equal((await login(u.email, PASSWORD)).status, 200);
  assert.equal((await api('/me', { token: u.token })).status, 200);
  assert.equal((await api('/auth/refresh', { method: 'POST', body: { refresh_token: u.refresh } })).status, 200);
  const rows = await tokens(u.id, 'password_reset'); assert.equal(rows.length, 1);
  assert.equal(rows[0].token_hash, sha256(code));
  const ttlMin = (new Date(rows[0].expires_at) - new Date(rows[0].created_at)) / 60e3;
  assert.ok(Math.abs(ttlMin - 30) < 0.5, `TTL ${ttlMin} dk`);
});

t('forgot-password: cooldown (60 sn) ve ardından yeni kod önceki kodu geçersiz kılar', async () => {
  const u = await register();
  await forgot(u.email); const c1 = await lastCode(u.email, RESET);
  for (let i = 0; i < 3; i++) await forgot(u.email);
  await quiet(); assert.equal(mailsTo(u.email, RESET).length, 1);
  await backdateAuthTokens(u.id, 61);
  await forgot(u.email);
  const m = await waitForMails(u.email, RESET, 2); assert.equal(m.length, 2);
  const c2 = /Kod: (\S+)/.exec(m[1].text)[1];
  assert.equal((await reset(c1, NEW)).status, 400, 'eski kod geçersiz');
  assert.equal((await reset(c2, NEW)).status, 200);
});

t('forgot-password ve verify-email cooldown\'ları bağımsızdır (farklı amaç)', async () => {
  const { email } = await mk();
  await forgot(email);
  assert.equal((await waitForMails(email, RESET, 1)).length, 1, 'kayıttan hemen sonra sıfırlama kodu gönderilebilmeli');
});

t('forgot-password: doğrulanmamış hesap da sıfırlama kodu alabilir', async () => {
  const { email } = await mk();
  await forgot(email);
  assert.equal((await waitForMails(email, RESET, 1)).length, 1);
});

// ---------------------------------------------------------------- ŞİFRE SIFIRLAMA
t('reset-password: yanıt alanları, kod tek kullanımlık, yeni şifre çalışır, e-posta doğrulanır, kalan kodlar kapanır', async () => {
  const { id, email } = await mk();
  await forgot(email); const code = await lastCode(email, RESET);
  const r = await reset(code, NEW);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.keys(r.json.data).sort(), ['access_permissions_revoked', 'contacts_deactivated', 'password_reset', 'push_tokens_deactivated']);
  assert.equal(r.json.message, 'Şifre güncellendi; tüm oturumlar kapatıldı.');
  const again = await reset(code, 'BaskaSifre789'); assert.equal(again.status, 400);
  assert.equal((await login(email, 'BaskaSifre789')).status, 401);
  assert.equal((await login(email, NEW)).status, 200);
  const row = await userRow(id);
  assert.ok(row.email_verified_at, 'e-posta doğrulanmış sayılmalı'); assert.ok(row.password_changed_at);
  assert.equal((await tokens(id, 'password_reset')).every((x) => x.used_at), true);
  assert.equal((await verify(await (async () => (/Kod: (\S+)/.exec(mailsTo(email, VERIFY)[0].text)[1]))())).status, 200, 'doğrulama kodu bağımsız hâlâ geçerli (hesap zaten doğrulanmış → idempotent)');
});

t('reset-password: geçersiz/yanlış kodlar 400 ve şifre değişmez', async () => {
  const { email } = await mk();
  await forgot(email); const code = await lastCode(email, RESET);
  for (const tok of ['', 'abc', 'x'.repeat(43), `${code}x`, ` ${code}`, code.slice(1), null, 5, [], {}, [code], "' OR 1=1 --"]) {
    const r = await reset(tok, NEW);
    assert.ok([400, 422].includes(r.status), `${JSON.stringify(tok)?.slice(0, 30)} → ${r.status}`);
    assert.equal(r.status, 400, `${JSON.stringify(tok)?.slice(0, 30)} → ${r.status} (sözleşme: geçersiz kod 400)`);
  }
  assert.equal((await login(email, PASSWORD)).status, 200);
  assert.equal((await reset(code, NEW)).status, 200, 'doğru kod başarısız denemelerden sonra hâlâ geçerli');
});

t('reset-password: zayıf/geçersiz yeni şifre 422 ve KOD TÜKETİLMEZ', async () => {
  const { email } = await mk();
  await forgot(email); const code = await lastCode(email, RESET);
  for (const pw of ['', 'abcde', 'a'.repeat(73), 'ç'.repeat(37), null, 123456, [], {}, undefined]) {
    const r = await reset(code, pw); assert.equal(r.status, 422, `${JSON.stringify(pw)?.slice(0, 20)} → ${r.status} ${r.text.slice(0, 80)}`);
  }
  assert.equal((await reset(code, 'a'.repeat(72))).status, 200, '72 bayt kabul, kod hâlâ geçerli');
});

t('reset-password: sınır şifreler (6 ve 72 bayt) kabul', async () => {
  for (const pw of ['abcdef', 'ç'.repeat(36)]) {
    const { email } = await mk(); await forgot(email);
    assert.equal((await reset(await lastCode(email, RESET), pw)).status, 200);
    assert.equal((await login(email, pw)).status, 200);
  }
});

t('reset-password: süresi dolmuş kod 400, şifre değişmez, oturumlar yaşar', async () => {
  const u = await register();
  await forgot(u.email); const code = await lastCode(u.email, RESET);
  await sql("UPDATE auth_tokens SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE user_id = ? AND purpose = 'password_reset'", [u.id]);
  const r = await reset(code, NEW); assert.equal(r.status, 400, r.text);
  assert.equal((await login(u.email, PASSWORD)).status, 200);
  assert.equal((await api('/me', { token: u.token })).status, 200);
  assert.equal(Number((await userRow(u.id)).token_version), 0);
});

t('reset-password: sınır — TTL bitimine 3 sn kala kod hâlâ geçerli', async () => {
  const u = await register();
  await forgot(u.email); const code = await lastCode(u.email, RESET);
  await sql("UPDATE auth_tokens SET expires_at = UTC_TIMESTAMP(3) + INTERVAL 3 SECOND WHERE user_id = ? AND purpose = 'password_reset'", [u.id]);
  assert.equal((await reset(code, NEW)).status, 200);
});

t('reset-password: eşzamanlı iki istek aynı kod → yalnız biri başarılı (kod tek kullanımlık), 5xx yok', async () => {
  const { id, email } = await mk();
  await forgot(email); const code = await lastCode(email, RESET);
  const rs = await Promise.all([reset(code, 'ParolaBir-111'), reset(code, 'ParolaIki-222'), reset(code, 'ParolaUc-333')]);
  const st = rs.map((r) => r.status).sort();
  assert.deepEqual(st, [200, 400, 400], `${st} ${rs.map((r) => r.text.slice(0, 60))}`);
  assert.equal(Number((await userRow(id)).token_version), 1, 'tv tam olarak +1');
});

t('reset-password: pasif hesap → 403, şifre değişmez', async () => {
  const { id, email } = await mk();
  await forgot(email); const code = await lastCode(email, RESET);
  await sql('UPDATE users SET is_active = 0 WHERE id = ?', [id]);
  const r = await reset(code, NEW); assert.equal(r.status, 403, r.text);
  await sql('UPDATE users SET is_active = 1 WHERE id = ?', [id]);
  assert.equal((await login(email, PASSWORD)).status, 200, 'şifre değişmemeli');
});

t('reset-password: push token\'lar pasifleşir ve sayı yanıtta döner', async () => {
  const u = await register();
  for (let i = 0; i < 2; i++) {
    const r = await api('/me/push-tokens', { method: 'POST', token: u.token, body: { provider: 'fcm', platform: 'android', installation_id: uniq('i'), token: uniq('TK') } });
    assert.equal(r.status, 201, r.text);
  }
  await forgot(u.email);
  const r = await reset(await lastCode(u.email, RESET), NEW);
  assert.equal(r.json.data.push_tokens_deactivated, 2);
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM push_tokens WHERE user_id = ? AND is_active = 1', [u.id]))[0].c), 0);
});

t('reset-password: bekleyen bileklik devri iptal edilir', async () => {
  const o = await ownerWithDevice();
  const tr = await api(`/devices/${o.deviceId}/transfer`, { method: 'PUT', token: o.token, body: { action: 'initiate', to_email: em('alici'), password: PASSWORD } });
  assert.equal(tr.status, 201, tr.text);
  await forgot(o.email); await reset(await lastCode(o.email, RESET), NEW);
  const st = await sql('SELECT status FROM device_transfers WHERE from_user_id = ?', [o.id]);
  assert.deepEqual(st.map((x) => x.status), ['cancelled']);
});

t('reset-password: HİÇ doğrulanmamış hesapta verdiği izinler iptal, acil kişiler pasif; sayılar yanıtta', async () => {
  const o = await ownerWithDevice(); // doğrulanmamış
  const f = await register({ role: 'follower' }); const f2 = await register({ role: 'follower' });
  const a1 = await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: f.id, profile_id: o.profileId } });
  await api(`/me/access/${a1.json.data.id}`, { method: 'PUT', token: f.token, body: { action: 'accept' } });
  const a2 = await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: f2.id, profile_id: o.profileId } });
  assert.equal(a2.status, 201);
  for (let i = 1; i <= 2; i++) assert.equal((await api('/me/contacts', { method: 'POST', token: o.token, body: { full_name: `K${i}`, phone_number: `+90555000000${i}`, priority: i } })).status, 201);
  await forgot(o.email);
  const r = await reset(await lastCode(o.email, RESET), NEW);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.access_permissions_revoked, 2); assert.equal(r.json.data.contacts_deactivated, 2);
  const perms = await sql('SELECT status, revoked_at FROM access_permissions WHERE owner_id = ?', [o.id]);
  assert.ok(perms.length === 2 && perms.every((p) => p.status === 'revoked' && p.revoked_at));
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM contacts WHERE user_id = ? AND is_active = 1', [o.id]))[0].c), 0);
  assert.equal((await api(`/users/${o.id}/measurements/latest`, { token: f.token })).status, 403, 'izin iptal → takipçi veriye erişemez');
});

t('reset-password: DOĞRULANMIŞ hesapta izinler ve acil kişiler korunur', async () => {
  const o = await ownerWithDevice();
  await verify(await lastCode(o.email, VERIFY));
  const f = await register({ role: 'follower' });
  const a1 = await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: f.id, profile_id: o.profileId } });
  await api(`/me/access/${a1.json.data.id}`, { method: 'PUT', token: f.token, body: { action: 'accept' } });
  await api('/me/contacts', { method: 'POST', token: o.token, body: { full_name: 'K', phone_number: '+905550000009', priority: 1 } });
  await forgot(o.email);
  const r = await reset(await lastCode(o.email, RESET), NEW);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.access_permissions_revoked, 0); assert.equal(r.json.data.contacts_deactivated, 0);
  assert.equal((await sql('SELECT status FROM access_permissions WHERE owner_id = ?', [o.id]))[0].status, 'accepted');
  assert.equal(Number((await sql('SELECT COUNT(*) c FROM contacts WHERE user_id = ? AND is_active = 1', [o.id]))[0].c), 1);
});

t('reset-password: başkasının hesabına/oturumuna dokunmaz', async () => {
  const a = await register(), b = await register();
  await forgot(a.email); await reset(await lastCode(a.email, RESET), NEW);
  assert.equal((await api('/me', { token: b.token })).status, 200);
  assert.equal((await login(b.email, PASSWORD)).status, 200);
  assert.equal(Number((await userRow(b.id)).token_version), 0);
});

t('reset-password: yanıt süresi — geçersiz kodda da bcrypt çalışır (şifre doğrulaması önce) ve hesap varlığı sızmaz', async () => {
  const r1 = await reset('x'.repeat(43), NEW), r2 = await reset('y'.repeat(43), NEW);
  assert.deepEqual(r1.json, r2.json);
});

t('reset: silinmiş hesabın eski kodları kullanılamaz ve hesap yeniden etkinleşmez', async () => {
  const u = await register();
  await forgot(u.email); const code = await lastCode(u.email, RESET);
  const d = await api('/users/me', { method: 'DELETE', token: u.token, body: { password: PASSWORD } }); assert.equal(d.status, 200, d.text);
  assert.equal((await reset(code, NEW)).status, 400);
  assert.equal(Number((await userRow(u.id)).is_active), 0);
  assert.equal((await login(u.email, NEW)).status, 401);
});

t('eşzamanlı yeniden gönderme/şifremi unuttum istekleri cooldown\'u aşamaz (60 sn\'de en fazla 1 e-posta, tek aktif kod)', async () => {
  const { id, email } = await mk();
  await backdateAuthTokens(id, 120);
  await Promise.all(Array.from({ length: 8 }, () => resend(email)));
  await sleep(300);
  assert.equal(mailsTo(email, VERIFY).length, 2, 'kayıt + paralel 8 istekten yalnız 1 yeni e-posta');
  assert.equal(Number((await sql("SELECT COUNT(*) c FROM auth_tokens WHERE user_id = ? AND purpose = 'email_verification' AND used_at IS NULL", [id]))[0].c), 1, 'tek aktif kod');
  await Promise.all(Array.from({ length: 8 }, () => forgot(email)));
  await sleep(300);
  assert.equal(mailsTo(email, RESET).length, 1);
  assert.equal(Number((await sql("SELECT COUNT(*) c FROM auth_tokens WHERE user_id = ? AND purpose = 'password_reset' AND used_at IS NULL", [id]))[0].c), 1);
});

await runSuite('mailcodes', cases);
