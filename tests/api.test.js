// ÜLGEN API v1.7 entegrasyon testleri.
// UYARI: Başlangıçta bağlandığı veritabanındaki TÜM kayıtları siler. Yalnızca ayrı bir test veritabanında çalıştırın.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import app from '../src/app.js';
import pool from '../src/config/db.js';
import { env } from '../src/config/env.js';
import { processExpiredPendingEvents } from '../src/workers/event.worker.js';
import { clearOutbox, getOutbox } from '../src/services/mail.service.js';
import { generateToken } from '../src/utils/jwt.js';
import { PHOTO_DIR } from '../src/services/profile.service.js';
import { cleanupOrphanPhotos } from '../src/workers/photo.cleanup.js';
import fs from 'node:fs';
import path from 'node:path';

let server;
let baseUrl;

const api = async (path, { method = 'GET', token = null, body = undefined } = {}) => {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
};

const cleanDatabase = async () => {
  if (!/test/i.test(env.DB.database)) {
    throw new Error(`Testler yalnızca adında "test" geçen bir veritabanında çalışır (şu an: ${env.DB.database}).`);
  }
  for (const t of [
    'notifications',
    'push_tokens',
    'contacts',
    'events',
    'fall_thresholds',
    'thresholds',
    'access_permissions',
    'measurements',
    'device_transfers',
    'device_assignments',
    'devices',
    'refresh_tokens',
    'auth_tokens',
    'profiles',
    'users',
  ]) {
    await pool.query(`DELETE FROM ${t}`);
  }
};

const iso = (msFromNow = 0) => new Date(Date.now() + msFromNow).toISOString();
let sampleSeq = 0;
const sample = (overrides = {}) => ({
  sample_id: `S-${++sampleSeq}`,
  measured_at: iso(-1000),
  activity_code: 'slow_walk',
  config_version: 1,
  heart_rate_bpm: 78,
  heart_rate_valid: true,
  spo2_percent: 98,
  spo2_valid: true,
  gsr_change_pct: 12,
  gsr_baseline_valid: true,
  fall_candidate: false,
  severity_level: 0,
  ...overrides,
});

const runTests = async () => {
  await cleanDatabase();

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  let passed = 0;
  const check = async (name, fn) => {
    await fn();
    passed += 1;
    console.log(`✅ [${passed}] ${name}`);
  };

  const register = async (full_name, email, role) => {
    const r = await api('/auth/register', { method: 'POST', body: { full_name, email, password: 'StrongPassword123', ...(role ? { role } : {}) } });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const l = await api('/auth/login', { method: 'POST', body: { email, password: 'StrongPassword123' } });
    assert.equal(l.status, 200);
    return { id: l.json.data.user.id, token: l.json.data.access_token, refresh: l.json.data.refresh_token };
  };

  // E-posta outbox'ından son kodu okur (yalnızca NODE_ENV=test)
  const lastMailCode = (to, subjectPart) => {
    const mail = getOutbox().filter((m) => m.to === to && m.subject.includes(subjectPart)).pop();
    return mail ? mail.text.match(/Kod: (\S+)/)[1] : null;
  };

  let owner;
  let viewer;
  let other;
  let deviceId;
  const measurementsPath = () => `/me/devices/${deviceId}/measurements`;
  const send = (items, token = owner.token) =>
    api(measurementsPath(), { method: 'POST', token, body: { measurements: items } });

  try {
    await check('Health, Swagger ve 404 formatı', async () => {
      const h = await api('/health');
      assert.equal(h.status, 200);
      assert.equal(h.json.data.version, '1.7.0');

      const origin = baseUrl.replace('/api/v1', '');
      assert.match(await (await fetch(`${origin}/api-docs/`)).text(), /swagger-ui/i);
      const spec = await (await fetch(`${origin}/api-docs.json`)).json();
      assert.equal(spec.openapi, '3.0.3');
      assert.ok(spec.paths['/api/v1/me/devices/{deviceId}/measurements'].post);
      assert.ok(spec.paths['/api/v1/measurements/batch'].post);
      assert.ok(spec.paths['/api/v1/me/device-config/{activityCode}'].get);
      assert.ok(spec.paths['/api/v1/auth/refresh'].post);
      assert.ok(spec.paths['/api/v1/auth/reset-password'].post);
      assert.ok(spec.paths['/api/v1/profiles/{profileId}/photo'].put.requestBody.content['multipart/form-data']);
      assert.ok(spec.paths['/api/v1/devices/{deviceId}/transfer'].put);
      assert.equal(spec.paths['/api/v1/device/measurements'], undefined);

      const nf = await api('/device/measurements', { method: 'POST', body: {} });
      assert.equal(nf.status, 404);
      assert.equal(nf.json.error.code, 'NOT_FOUND');
    });

    await check('Kayıt: doğrulama, çakışma, varsayılan eşikler', async () => {
      const bad = await api('/auth/register', { method: 'POST', body: { full_name: 'X', email: 'gecersiz', password: 'StrongPassword123' } });
      assert.equal(bad.status, 422);

      owner = await register('Meryem Kılınç', 'meryem@example.com');
      viewer = await register('Ahmet Yılmaz', 'ahmet@example.com', 'follower');
      other = await register('Başka Kullanıcı', 'baska@example.com');

      const dup = await api('/auth/register', { method: 'POST', body: { full_name: 'X', email: 'MERYEM@example.com', password: 'StrongPassword123' } });
      assert.equal(dup.status, 409);

      const badRole = await api('/auth/register', { method: 'POST', body: { full_name: 'X', email: 'rol@example.com', password: 'StrongPassword123', role: 'admin' } });
      assert.equal(badRole.status, 422);
      const [[{ fc }]] = await pool.query('SELECT COUNT(*) fc FROM thresholds WHERE user_id = ?', [viewer.id]);
      assert.equal(Number(fc), 0, 'follower hesap için eşik oluşturulmaz');

      const [[t]] = await pool.query('SELECT * FROM thresholds WHERE user_id = ?', [owner.id]);
      assert.equal(Number(t.hr_critical_high_bpm), 120);
      assert.equal(Number(t.is_enabled), 0);
      assert.equal(Number(t.config_version), 1);
      const [[{ n }]] = await pool.query('SELECT COUNT(*) n FROM fall_thresholds WHERE user_id = ?', [owner.id]);
      assert.equal(Number(n), 9);
    });

    await check('Giriş, GET /me ve pasif hesapta e-posta gizliliği', async () => {
      const me = await api('/me', { token: owner.token });
      assert.equal(me.status, 200);
      assert.equal(me.json.data.email, 'meryem@example.com');
      assert.equal(me.json.data.role, 'monitored');
      assert.equal(me.json.data.email_verified, false);
      assert.equal(me.json.data.password_hash, undefined);
      const legacyMe = await api('/users/me', { token: viewer.token });
      assert.equal(legacyMe.status, 200, 'geriye dönük GET /users/me');
      assert.equal(legacyMe.json.data.role, 'follower');

      const login = await api('/auth/login', { method: 'POST', body: { email: 'meryem@example.com', password: 'StrongPassword123' } });
      assert.equal(login.json.data.user.role, 'monitored');
      assert.ok(login.json.data.refresh_token);
      assert.equal(login.json.data.refresh_expires_in, 30 * 24 * 3600);

      await register('Pasif', 'pasif@example.com');
      await pool.query("UPDATE users SET is_active = FALSE WHERE email = 'pasif@example.com'");
      const wrong = await api('/auth/login', { method: 'POST', body: { email: 'pasif@example.com', password: 'yanlis-sifre' } });
      assert.equal(wrong.status, 401);
      const right = await api('/auth/login', { method: 'POST', body: { email: 'pasif@example.com', password: 'StrongPassword123' } });
      assert.equal(right.status, 403);

      assert.equal((await api('/me')).status, 401);
    });

    await check('Roller: follower veri sahibi işlemlerini yapamaz', async () => {
      for (const [method, path, body] of [
        ['POST', '/me/devices', { device_code: 'F-1', name: 'X' }],
        ['GET', '/me/summary'],
        ['GET', '/me/thresholds'],
        ['POST', '/me/contacts', { full_name: 'X', phone_number: '+905550001111' }],
        ['POST', '/me/access', { viewer_id: owner.id }],
      ]) {
        const r = await api(path, { method, token: viewer.token, body });
        assert.equal(r.status, 403, `${method} ${path}`);
      }
      assert.equal((await api('/me/notifications', { token: viewer.token })).status, 200);
      assert.equal((await api('/me/access', { token: viewer.token })).status, 200);
      // Aynı kural /users/<kendi_id> yolunda da geçerli
      assert.equal((await api(`/users/${viewer.id}/summary`, { token: viewer.token })).status, 403);
      // Kullanıcı kimliği olmayan (imzalı) token → 500 değil 401
      assert.equal((await api('/me', { token: generateToken({ foo: 1 }) })).status, 401);
    });

    await check('Oturum: refresh rotasyonu, tekrar kullanım tespiti, logout', async () => {
      const s = await register('Oturum', 'oturum@example.com');
      const r1 = await api('/auth/refresh', { method: 'POST', body: { refresh_token: s.refresh } });
      assert.equal(r1.status, 200);
      assert.notEqual(r1.json.data.refresh_token, s.refresh, 'her yenilemede yeni token');
      assert.equal(r1.json.data.user.role, 'monitored');
      assert.equal((await api('/me', { token: r1.json.data.access_token })).status, 200);

      // Eski (rotated) token tekrar kullanılırsa: 401 ve tüm oturum ailesi kapanır
      assert.equal((await api('/auth/refresh', { method: 'POST', body: { refresh_token: s.refresh } })).status, 401);
      assert.equal((await api('/auth/refresh', { method: 'POST', body: { refresh_token: r1.json.data.refresh_token } })).status, 401);
      assert.equal((await api('/me', { token: r1.json.data.access_token })).status, 401, 'çalıntı tespitinde erişim token\'ı da ölür');

      assert.equal((await api('/auth/refresh', { method: 'POST', body: {} })).status, 422);
      assert.equal((await api('/auth/refresh', { method: 'POST', body: { refresh_token: 'x'.repeat(43) } })).status, 401);

      // Tek oturum çıkışı: diğer oturum etkilenmez
      const a = (await api('/auth/login', { method: 'POST', body: { email: 'oturum@example.com', password: 'StrongPassword123' } })).json.data;
      const b = (await api('/auth/login', { method: 'POST', body: { email: 'oturum@example.com', password: 'StrongPassword123' } })).json.data;
      const out = await api('/auth/logout', { method: 'POST', body: { refresh_token: a.refresh_token } });
      assert.equal(out.json.data.revoked_sessions, 1);
      assert.equal((await api('/me', { token: a.access_token })).status, 401, 'çıkışta erişim token\'ı hemen geçersiz');
      assert.equal((await api('/me', { token: b.access_token })).status, 200, 'diğer oturum etkilenmez');
      assert.equal((await api('/auth/refresh', { method: 'POST', body: { refresh_token: a.refresh_token } })).status, 401);
      const bRef = await api('/auth/refresh', { method: 'POST', body: { refresh_token: b.refresh_token } });
      assert.equal(bRef.status, 200);
      assert.equal((await api('/auth/logout', { method: 'POST', body: { refresh_token: a.refresh_token } })).status, 200, 'idempotent');
      // Kapanmış (eski/çalıntı) token ile tüm oturumlar kapatılamaz
      const dos = await api('/auth/logout', { method: 'POST', body: { refresh_token: a.refresh_token, all_sessions: true } });
      assert.equal(dos.json.data.revoked_sessions, 0);
      assert.equal((await api('/me', { token: bRef.json.data.access_token })).status, 200);

      // Tüm oturumlar: refresh'ler ve süresi dolmamış access token'lar geçersiz
      const all = await api('/auth/logout', { method: 'POST', body: { refresh_token: bRef.json.data.refresh_token, all_sessions: true } });
      assert.equal(all.json.data.all_sessions, true);
      assert.equal((await api('/me', { token: bRef.json.data.access_token })).status, 401);
      assert.equal((await api('/auth/refresh', { method: 'POST', body: { refresh_token: bRef.json.data.refresh_token } })).status, 401);

      // Token verildikten sonra token_version değiştiyse (ör. sıfırlamayla yarışan giriş) refresh reddedilir
      const st = await register('Surum', 'surum@example.com');
      await pool.query("UPDATE users SET token_version = token_version + 1 WHERE email = 'surum@example.com'");
      assert.equal((await api('/auth/refresh', { method: 'POST', body: { refresh_token: st.refresh } })).status, 401);
      const [[stale]] = await pool.query("SELECT revoke_reason FROM refresh_tokens WHERE user_id = ?", [st.id]);
      assert.equal(stale.revoke_reason, 'stale_version');

      // Pasif hesap refresh yapamaz
      const p = await register('Pasif2', 'pasif2@example.com');
      await pool.query("UPDATE users SET is_active = FALSE WHERE email = 'pasif2@example.com'");
      assert.equal((await api('/auth/refresh', { method: 'POST', body: { refresh_token: p.refresh } })).status, 403);
    });

    await check('E-posta doğrulama ve şifre sıfırlama', async () => {
      clearOutbox();
      await register('Doğrula', 'dogrula@example.com');
      const code = lastMailCode('dogrula@example.com', 'doğrulayın');
      assert.ok(code, 'kayıtta doğrulama e-postası');

      assert.equal((await api('/auth/verify-email', { method: 'POST', body: { token: 'yanlis-kod-yanlis-kod' } })).status, 400);
      const v = await api('/auth/verify-email', { method: 'POST', body: { token: code } });
      assert.equal(v.status, 200);
      assert.equal(v.json.data.user.email_verified, true);
      assert.equal((await api('/auth/verify-email', { method: 'POST', body: { token: code } })).status, 400, 'tek kullanımlık');

      // Hesap varlığı ifşa edilmez
      const unknown = await api('/auth/forgot-password', { method: 'POST', body: { email: 'yok@example.com' } });
      const known = await api('/auth/forgot-password', { method: 'POST', body: { email: 'dogrula@example.com' } });
      assert.equal(unknown.status, 200);
      assert.equal(known.status, 200);
      assert.equal(unknown.json.message, known.json.message);
      assert.equal(getOutbox().filter((m) => m.to === 'yok@example.com').length, 0);
      const again = await api('/auth/forgot-password', { method: 'POST', body: { email: 'dogrula@example.com' } });
      assert.equal(again.status, 200);
      assert.equal(getOutbox().filter((m) => m.to === 'dogrula@example.com' && m.subject.includes('Şifre')).length, 1, 'bekleme süresi içinde ikinci e-posta yok');

      const session = (await api('/auth/login', { method: 'POST', body: { email: 'dogrula@example.com', password: 'StrongPassword123' } })).json.data;
      const reset = lastMailCode('dogrula@example.com', 'Şifre');
      assert.equal((await api('/auth/reset-password', { method: 'POST', body: { token: reset, new_password: '123' } })).status, 422);
      const done = await api('/auth/reset-password', { method: 'POST', body: { token: reset, new_password: 'YeniSifre456' } });
      assert.equal(done.status, 200);
      assert.equal((await api('/auth/reset-password', { method: 'POST', body: { token: reset, new_password: 'BaskaSifre789' } })).status, 400, 'tek kullanımlık');
      // Eski oturumlar kapandı, eski şifre çalışmaz, yenisi çalışır
      assert.equal((await api('/me', { token: session.access_token })).status, 401);
      assert.equal((await api('/auth/refresh', { method: 'POST', body: { refresh_token: session.refresh_token } })).status, 401);
      assert.equal((await api('/auth/login', { method: 'POST', body: { email: 'dogrula@example.com', password: 'StrongPassword123' } })).status, 401);
      assert.equal((await api('/auth/login', { method: 'POST', body: { email: 'dogrula@example.com', password: 'YeniSifre456' } })).status, 200);

      assert.equal(done.json.data.access_permissions_revoked, 0, 'doğrulanmış hesapta izinlere dokunulmaz');

      // Hiç doğrulanmamış hesapta sıfırlama: önceden bırakılmış izin, acil kişi ve push token temizlenir
      const pre = await register('Önceden', 'onceden@example.com');
      await api('/me/access', { method: 'POST', token: pre.token, body: { viewer_id: other.id } });
      await api('/me/contacts', { method: 'POST', token: pre.token, body: { full_name: 'Saldırgan', phone_number: '+905550009999' } });
      await api('/me/push-tokens', { method: 'POST', token: pre.token, body: { provider: 'fcm', platform: 'android', installation_id: 'ATT-1', token: 'ATT' } });
      await api('/auth/forgot-password', { method: 'POST', body: { email: 'onceden@example.com' } });
      const preReset = await api('/auth/reset-password', { method: 'POST', body: { token: lastMailCode('onceden@example.com', 'Şifre'), new_password: 'Kurtarildi1' } });
      assert.equal(preReset.status, 200);
      assert.equal(preReset.json.data.access_permissions_revoked, 1);
      assert.equal(preReset.json.data.contacts_deactivated, 1);
      assert.equal(preReset.json.data.push_tokens_deactivated, 1);

      // Doğrulanmamış hesap giriş yapabilir (şimdilik zorunlu değil); yeniden gönderme genel cevap döner
      const resend = await api('/auth/verify-email/resend', { method: 'POST', body: { email: 'meryem@example.com' } });
      assert.equal(resend.status, 200);
      const [[tok]] = await pool.query("SELECT COUNT(*) n FROM auth_tokens WHERE token_hash REGEXP '^[0-9a-f]{64}$'");
      assert.ok(Number(tok.n) > 0, 'kodlar yalnızca hash olarak saklanır');
    });

    await check('Profiller: oluşturma, 5 profil sınırı, güncelleme, yumuşak silme', async () => {
      const pu = await register('Profil Sahibi', 'profil@example.com');
      const P = (pathSuffix = '', opts = {}) => api(`/profiles${pathSuffix}`, { token: pu.token, ...opts });

      assert.equal((await api('/profiles', { method: 'POST', token: viewer.token, body: { first_name: 'A', last_name: 'B' } })).status, 403, 'follower profil açamaz');
      assert.equal((await api('/profiles')).status, 401);

      const bad = await P('', { method: 'POST', body: { first_name: 'Ayşe' } });
      assert.equal(bad.status, 422);
      assert.equal(bad.json.error.details[0].field, 'last_name');

      const ids = [];
      for (let i = 1; i <= 5; i++) {
        const r = await P('', { method: 'POST', body: { first_name: `Ad${i}`, last_name: 'Soyad', description: i === 1 ? '  Annem  ' : undefined } });
        assert.equal(r.status, 201, JSON.stringify(r.json));
        ids.push(r.json.data.profile.id);
      }
      const first = (await P(`/${ids[0]}`)).json.data.profile;
      assert.deepEqual(Object.keys(first).sort(), ['created_at', 'description', 'first_name', 'id', 'last_name', 'photo_url', 'updated_at', 'user_id']);
      assert.equal(first.description, 'Annem');
      assert.equal(first.photo_url, null);

      const sixth = await P('', { method: 'POST', body: { first_name: 'Altı', last_name: 'X' } });
      assert.equal(sixth.status, 409, '6. profil reddedilir');
      const list = await P();
      assert.equal(list.json.data.profiles.length, 5);
      assert.equal(list.json.data.remaining_slots, 0);
      assert.deepEqual(list.json.data.profiles.map((x) => x.id), ids, 'oluşturma sırası korunur');

      // Başkasının profili: varlığı da ifşa edilmez (404)
      assert.equal((await api(`/profiles/${ids[0]}`, { token: owner.token })).status, 404);
      assert.equal((await api(`/profiles/${ids[0]}`, { method: 'PUT', token: owner.token, body: { first_name: 'X', last_name: 'Y', description: null } })).status, 404);
      assert.equal((await P('/abc')).status, 400);

      // PUT tam değiştirme: description anahtarı zorunlu
      assert.equal((await P(`/${ids[0]}`, { method: 'PUT', body: { first_name: 'Ayşe', last_name: 'Kılınç' } })).status, 422);
      const upd = await P(`/${ids[0]}`, { method: 'PUT', body: { first_name: 'Ayşe', last_name: 'Kılınç', description: '' } });
      assert.equal(upd.status, 200);
      assert.equal(upd.json.data.profile.first_name, 'Ayşe');
      assert.equal(upd.json.data.profile.description, null);

      // Fotoğraf
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
      const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]);
      const upload = async (pid, buf, { name = 'photo', filename = 'a.png', type = 'image/png', token = pu.token, extra } = {}) => {
        const fd = new FormData();
        fd.append(name, new Blob([buf], { type }), filename);
        if (extra) fd.append('photo', new Blob([buf], { type }), 'b.png');
        const res = await fetch(`${baseUrl}/profiles/${pid}/photo`, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: fd });
        return { status: res.status, json: await res.json() };
      };
      const keyOf = async (pid) => (await pool.query('SELECT photo_key FROM profiles WHERE id = ?', [pid]))[0][0].photo_key;

      assert.equal((await upload(ids[0], Buffer.from('<?php echo 1; ?> sahte png içeriği'), { filename: 'x.png' })).status, 422, 'içerik PNG değil');
      assert.equal((await upload(ids[0], png, { name: 'resim' })).status, 422, 'yanlış alan adı');
      assert.equal((await upload(ids[0], png, { extra: true })).status, 422, 'birden fazla dosya');
      const tooBig = Buffer.concat([png, Buffer.alloc(env.PROFILE_PHOTO_MAX_BYTES, 0)]);
      assert.equal((await upload(ids[0], tooBig)).status, 413);
      assert.equal((await upload(ids[0], png, { token: owner.token })).status, 404, 'başkasının profiline yüklenemez');
      assert.equal((await upload(ids[0], Buffer.from('resim degil'), { token: owner.token })).status, 404, 'sahiplik dosya içeriğinden önce kontrol edilir');
      assert.equal((await upload('abc', png)).status, 400);
      const jsonPhoto = await P(`/${ids[0]}/photo`, { method: 'PUT', body: { photo: 'x' } });
      assert.equal(jsonPhoto.status, 422, 'multipart olmayan istek');

      const up = await upload(ids[0], png, { type: 'application/octet-stream' });
      assert.equal(up.status, 200, JSON.stringify(up.json));
      assert.match(up.json.data.profile.photo_url, new RegExp(`^/api/v1/profiles/${ids[0]}/photo\\?v=\\d+$`));
      const key1 = await keyOf(ids[0]);
      assert.ok(fs.existsSync(path.join(PHOTO_DIR, key1)));

      const origin = baseUrl.replace('/api/v1', '');
      const photoRes = await fetch(origin + up.json.data.profile.photo_url, { headers: { Authorization: `Bearer ${pu.token}` } });
      assert.equal(photoRes.status, 200);
      assert.equal(photoRes.headers.get('content-type'), 'image/png');
      assert.match(photoRes.headers.get('cache-control'), /private/);
      assert.ok(Buffer.from(await photoRes.arrayBuffer()).equals(png));
      assert.equal(photoRes.headers.get('x-content-type-options'), 'nosniff');
      assert.match(photoRes.headers.get('content-security-policy'), /sandbox/);
      // Range / koşullu istek başlıkları işlenmez: her zaman tam görsel döner (hata yanıtı görsel başlığıyla gitmez)
      for (const h of [{ Range: 'bytes=999999999-' }, { 'If-Match': '"x"' }, { 'If-Unmodified-Since': 'Mon, 01 Jan 2001 00:00:00 GMT' }]) {
        const r = await fetch(origin + up.json.data.profile.photo_url, { headers: { Authorization: `Bearer ${pu.token}`, ...h } });
        assert.equal(r.status, 200, JSON.stringify(h));
        assert.equal(r.headers.get('content-type'), 'image/png');
      }
      assert.equal((await fetch(origin + up.json.data.profile.photo_url)).status, 401, 'fotoğraf kimlik doğrulama ister');
      assert.equal((await fetch(origin + up.json.data.profile.photo_url, { headers: { Authorization: `Bearer ${owner.token}` } })).status, 404);

      // Değiştirme: eski dosya diskten silinir
      const up2 = await upload(ids[0], jpg, { filename: 'b.jpg', type: 'image/jpeg' });
      assert.equal(up2.status, 200);
      const key2 = await keyOf(ids[0]);
      assert.match(key2, /\.jpg$/);
      assert.equal(fs.existsSync(path.join(PHOTO_DIR, key1)), false, 'eski fotoğraf silindi');

      const delPhoto = await P(`/${ids[0]}/photo`, { method: 'DELETE' });
      assert.equal(delPhoto.json.data.profile.photo_url, null);
      assert.equal(fs.existsSync(path.join(PHOTO_DIR, key2)), false);
      assert.equal((await P(`/${ids[0]}/photo`)).status, 404);

      // Yumuşak silme: kayıt kalır, fotoğraf silinir, sınırdan düşer
      await upload(ids[1], png);
      const key3 = await keyOf(ids[1]);
      const del = await P(`/${ids[1]}`, { method: 'DELETE' });
      assert.equal(del.status, 200);
      assert.ok(del.json.data.deleted_at);
      assert.equal((await P(`/${ids[1]}`)).status, 404);
      assert.equal((await P(`/${ids[1]}`, { method: 'DELETE' })).status, 404);
      assert.equal(fs.existsSync(path.join(PHOTO_DIR, key3)), false, 'silinen profilin fotoğrafı silindi');
      const [[softRow]] = await pool.query('SELECT deleted_at, first_name FROM profiles WHERE id = ?', [ids[1]]);
      assert.ok(softRow.deleted_at, 'satır veritabanında duruyor');
      assert.equal((await P()).json.data.remaining_slots, 1);
      assert.equal((await P('', { method: 'POST', body: { first_name: 'Yeni', last_name: 'Profil', description: null } })).status, 201);

      // Hata kodları: express/body-parser hataları doğru error.code ile döner
      const big = await fetch(`${baseUrl}/profiles/${ids[0]}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${pu.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ first_name: 'x'.repeat(200 * 1024), last_name: 'y', description: null }),
      });
      assert.equal(big.status, 413);
      assert.equal((await big.json()).error.code, 'PAYLOAD_TOO_LARGE');
      const badUri = await fetch(`${baseUrl}/profiles/%E0%A4%A`, { headers: { Authorization: `Bearer ${pu.token}` } });
      assert.equal(badUri.status, 400);
      assert.equal((await badUri.json()).error.code, 'BAD_REQUEST');

      // Sahipsiz dosya temizliği: eski ve referanssız dosya silinir; yeni dosya ve kayıtlı fotoğraf kalır
      await upload(ids[0], png);
      const kept = await keyOf(ids[0]);
      const oldOrphan = path.join(PHOTO_DIR, 'a'.repeat(32) + '.png');
      const freshOrphan = path.join(PHOTO_DIR, 'b'.repeat(32) + '.png');
      fs.writeFileSync(oldOrphan, png);
      fs.writeFileSync(freshOrphan, png);
      const past = new Date(Date.now() - 2 * 3600 * 1000);
      fs.utimesSync(oldOrphan, past, past);
      fs.utimesSync(path.join(PHOTO_DIR, kept), past, past);
      const cleaned = await cleanupOrphanPhotos({ minAgeMs: 3600 * 1000 });
      assert.equal(cleaned.removed, 1);
      assert.equal(fs.existsSync(oldOrphan), false);
      assert.equal(fs.existsSync(freshOrphan), true, 'yeni dosyaya dokunulmaz');
      assert.equal(fs.existsSync(path.join(PHOTO_DIR, kept)), true, 'kayıtlı fotoğraf korunur');
      fs.unlinkSync(freshOrphan);
      await P(`/${ids[0]}/photo`, { method: 'DELETE' });
    });

    await check('Bileklik–profil eşleştirme, aktarım ve hesaplar arası devir', async () => {
      const A = await register('Eşleştiren', 'esles@example.com');
      const B = await register('Alıcı', 'alici@example.com');
      const C = await register('Üçüncü', 'ucuncu@example.com');
      const mk = async (u, fn) => (await api('/profiles', { method: 'POST', token: u.token, body: { first_name: fn, last_name: 'X' } })).json.data.profile.id;
      const [p1, p2, p3] = [await mk(A, 'P1'), await mk(A, 'P2'), await mk(A, 'P3')];
      const bp = await mk(B, 'BP');
      const dev = async (u, code) => (await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: code, name: code } })).json.data.device.id;
      const d1 = await dev(A, 'PAIR-1');
      const d2 = await dev(A, 'PAIR-2');
      const pair = (u, pid, body) => api(`/profiles/${pid}/devices`, { method: 'POST', token: u.token, body });
      const transfer = (u, did, body) => api(`/devices/${did}/transfer`, { method: 'PUT', token: u.token, body });
      const sendM = (u, did, sid) => api(`/me/devices/${did}/measurements`, { method: 'POST', token: u.token, body: { measurements: [sample({ sample_id: sid })] } });
      const profileOf = async (sid) => (await pool.query('SELECT profile_id FROM measurements WHERE sample_id = ?', [sid]))[0][0].profile_id;

      // Eşleştirme kuralları
      const pr = await pair(A, p1, { device_id: d1 });
      assert.equal(pr.status, 201, JSON.stringify(pr.json));
      assert.equal(pr.json.data.device.profile_id, p1);
      assert.ok(pr.json.data.device.paired_at);
      assert.equal((await pair(A, p1, { device_id: d1 })).status, 200, 'aynı eşleştirme idempotent');
      assert.equal((await pair(A, p1, { device_id: d2 })).status, 409, 'profilde zaten bileklik var');
      assert.equal((await pair(A, p2, { device_id: d1 })).status, 409, 'bileklik başka profilde (aktarım gerekir)');
      assert.equal((await pair(B, bp, { device_id: d2 })).status, 404, 'başka hesabın bilekliği atanamaz');
      assert.equal((await pair(B, bp, { device_code: 'PAIR-2', name: 'x' })).status, 409, 'başka hesaba kayıtlı kod');
      assert.equal((await pair(A, bp, { device_id: d2 })).status, 404, 'başka hesabın profiline atanamaz');
      assert.equal((await pair(A, p1, { device_id: 0 })).status, 422, 'sıfır device_id reddedilir');
      assert.equal((await pair(viewer, p1, { device_id: d1 })).status, 403, 'follower eşleştiremez');
      assert.equal((await api(`/profiles/${p1}/devices/${d1}`, { method: 'DELETE', token: viewer.token })).status, 403, 'follower ayıramaz');
      for (const act of ['move', 'initiate', 'accept', 'cancel']) {
        assert.equal((await transfer(viewer, d1, { action: act })).status, 403, `follower ${act} yapamaz`);
      }
      // device_code ile kaydet + eşleştir
      const byCode = await pair(A, p3, { device_code: 'PAIR-3', name: 'Yeni' });
      assert.equal(byCode.status, 201);
      const d3 = byCode.json.data.device.id;
      const listed = (await api('/me/devices', { token: A.token })).json.data.devices;
      assert.equal(listed.find((d) => d.id === d1).profile_id, p1);

      // Ölçüm profili kayıt anında yazılır; aktarımda eski ölçüm eski profilde kalır
      await sendM(A, d1, 'PR-1');
      assert.equal(String(await profileOf('PR-1')), p1);
      assert.equal((await transfer(A, d1, { target_profile_id: p3 })).status, 409, 'hedef profilin bilekliği var');
      assert.equal((await transfer(A, d1, {})).status, 422, 'target_profile_id zorunlu');
      assert.equal((await transfer(A, d1, { target_profile_id: 0 })).status, 422, 'target_profile_id 0 olamaz');
      assert.equal((await transfer(A, d1, { target_profile_id: bp })).status, 404, 'başka hesabın profiline aktarılamaz');
      const mvSame = await transfer(A, d1, { target_profile_id: p1 });
      assert.equal(mvSame.status, 200);
      assert.equal(mvSame.json.data.status, 'unchanged');
      const mv = await transfer(A, d1, { target_profile_id: p2 });
      assert.equal(mv.status, 200);
      assert.equal(mv.json.data.status, 'moved');
      assert.equal(mv.json.data.device.profile_id, p2);
      await sendM(A, d1, 'PR-2');
      assert.equal(String(await profileOf('PR-2')), p2);
      assert.equal(String(await profileOf('PR-1')), p1, 'eski ölçüm eski profilde');
      await sendM(A, d2, 'PR-0');
      assert.equal(await profileOf('PR-0'), null, 'atanmamış bileklikten gelen ölçüm');
      const [hist] = await pool.query('SELECT profile_id, unassign_reason FROM device_assignments WHERE device_id = ? ORDER BY id', [d1]);
      assert.deepEqual(hist.map((h) => [String(h.profile_id), h.unassign_reason]), [[p1, 'moved'], [p2, null]]);

      // Ayırma, atanmamış bilekliği move ile atama, profil silme ve pasifleştirme eşleştirmeyi kapatır
      assert.equal((await api(`/profiles/${p1}/devices/${d1}`, { method: 'DELETE', token: A.token })).status, 404, 'yanlış profil');
      const un = await api(`/profiles/${p2}/devices/${d1}`, { method: 'DELETE', token: A.token });
      assert.equal(un.json.data.device.profile_id, null);
      const mvUnpaired = await transfer(A, d1, { target_profile_id: p2 });
      assert.equal(mvUnpaired.status, 200);
      assert.equal(mvUnpaired.json.data.status, 'moved');
      await api(`/profiles/${p2}`, { method: 'DELETE', token: A.token });
      assert.equal((await transfer(A, d1, { target_profile_id: p2 })).status, 404, 'silinmiş profile aktarılamaz');
      assert.equal((await api('/me/devices', { token: A.token })).json.data.devices.find((d) => d.id === d1).profile_id, null, 'silinen profil bilekliği bırakır');
      // Pasifleştirme bekleyen devri de iptal eder
      const initD3 = await transfer(A, d3, { action: 'initiate', to_email: 'alici@example.com', password: 'StrongPassword123' });
      assert.equal(initD3.status, 201);
      await api(`/me/devices/${d3}`, { method: 'DELETE', token: A.token });
      assert.equal((await transfer(B, d3, { action: 'accept', transfer_code: initD3.json.data.transfer_code })).status, 404, 'pasifleştirme devri iptal eder');
      const [[d3row]] = await pool.query('SELECT profile_id FROM devices WHERE id = ?', [d3]);
      assert.equal(d3row.profile_id, null, 'pasifleştirilen bileklik profilden ayrılır');
      const reasons = (await pool.query('SELECT unassign_reason r FROM device_assignments WHERE unassigned_at IS NOT NULL'))[0].map((x) => x.r);
      for (const r of ['moved', 'unpaired', 'profile_deleted', 'device_deactivated']) assert.ok(reasons.includes(r), r);

      // Hesaplar arası devir: A → B (d2), açık olay + ölçüm izolasyonu + K-1/Y-1/Y-2/O-2 korumaları
      await pair(A, p1, { device_id: d2 });
      await sendM(A, d2, 'PR-OLD');
      const oldEv = await api(`/me/devices/${d2}/events`, {
        method: 'POST',
        token: A.token,
        body: { event_key: 'EV-OLD-TRANSFER', event_type: 'fall', detected_at: new Date().toISOString(), activity_code: 'rest' },
      });
      assert.equal(oldEv.status, 201);
      assert.equal((await transfer(A, '999999', { action: 'initiate', to_email: 'alici@example.com', password: 'yanlis' })).status, 404, 'sahip olunmayan cihaz şifre kâhini olmaz');
      assert.equal((await transfer(A, d2, { action: 'initiate', to_email: 'alici@example.com', password: 'yanlis' })).status, 403);
      assert.equal((await transfer(A, d2, { action: 'initiate', to_email: 'esles@example.com', password: 'StrongPassword123' })).status, 422, 'kendine devir');
      const initOld = await transfer(A, d2, { action: 'initiate', to_email: 'alici@example.com', password: 'StrongPassword123' });
      assert.equal(initOld.status, 201);
      // Yeni devir başlatma öncekini iptal eder
      const init = await transfer(A, d2, { action: 'initiate', to_email: 'ALICI@example.com', password: 'StrongPassword123' });
      assert.equal(init.status, 201, JSON.stringify(init.json));
      const code = init.json.data.transfer_code;
      assert.match(code, /^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
      const [[tr]] = await pool.query('SELECT code_hash FROM device_transfers WHERE id = ?', [init.json.data.transfer.id]);
      assert.notEqual(tr.code_hash, code.replace('-', ''), 'kod yalnızca hash olarak saklanır');

      assert.equal((await transfer(A, d2, { action: 'accept', transfer_code: code })).status, 422, 'gönderen kabul edemez');
      // Üçüncü kişi (C) 6 kez denese bile 404 alır, devri göremez ve B'nin deneme hakkını yakamaz (K-1)
      for (let i = 0; i < 6; i++) {
        assert.equal((await transfer(C, d2, { action: 'accept', transfer_code: code })).status, 404, 'yanlış alıcı 404');
      }
      const [[trAfterC]] = await pool.query('SELECT failed_attempts, status FROM device_transfers WHERE id = ?', [init.json.data.transfer.id]);
      assert.equal(Number(trAfterC.failed_attempts), 0, 'başka hesabın denemesi sayacı artırmaz');
      assert.equal(trAfterC.status, 'pending');

      assert.equal((await transfer(B, d2, { action: 'accept', transfer_code: initOld.json.data.transfer_code })).status, 400, 'önceki iptal edilen kod geçersiz');
      assert.equal((await transfer(B, d2, { action: 'accept', transfer_code: 'AAAAA-AAAAA' })).status, 400, 'yanlış kod');
      // Geçersiz/yabancı target_profile_id devri tüketmez (O-2)
      assert.equal((await transfer(B, d2, { action: 'accept', transfer_code: code, target_profile_id: 0 })).status, 422, 'sıfır target_profile_id reddedilir');
      assert.equal((await transfer(B, d2, { action: 'accept', transfer_code: code, target_profile_id: p1 })).status, 404, 'yabancı profil 404, devri tüketmez');

      // Paralel iki accept: yalnızca biri 200, diğeri 404/409
      const [acc1, acc2] = await Promise.all([
        transfer(B, d2, { action: 'accept', transfer_code: code.toLowerCase(), target_profile_id: bp }),
        transfer(B, d2, { action: 'accept', transfer_code: code.toLowerCase(), target_profile_id: bp }),
      ]);
      const accOk = [acc1, acc2].filter((r) => r.status === 200);
      assert.equal(accOk.length, 1, `paralel accept tek başarı: ${acc1.status}/${acc2.status}`);
      const acc = accOk[0];
      const newId = acc.json.data.device.id;
      assert.notEqual(newId, d2, 'yeni sahip için yeni kayıt');
      assert.equal(acc.json.data.device.device_code, 'PAIR-2');
      assert.equal(acc.json.data.device.profile_id, bp);
      assert.equal((await transfer(B, d2, { action: 'accept', transfer_code: code })).status, 404, 'kod tek kullanımlık');
      const [[trAssign]] = await pool.query(
        "SELECT unassign_reason FROM device_assignments WHERE device_id = ? AND unassign_reason = 'ownership_transferred'",
        [d2]
      );
      assert.ok(trAssign, 'ownership_transferred atama geçmişinde');

      // Eski sahibin verisi eski sahipte kalır, yeni sahibe sızmaz; emekli cihaz hiçbir listede/uçta görünmez (Y-1, Y-2)
      assert.equal((await api('/me/devices', { token: A.token })).json.data.devices.some((d) => d.id === d2), false);
      assert.equal((await api('/me/devices?include_inactive=true', { token: A.token })).json.data.devices.some((d) => d.id === d2), false, 'emekli cihaz include_inactive ile de listelenmez');
      assert.equal((await sendM(A, d2, 'PR-X')).status, 404, 'eski sahip ölçüm gönderemez');
      assert.equal((await api(`/me/devices/${d2}/heartbeat`, { method: 'POST', token: A.token, body: {} })).status, 404, 'emekli cihaza heartbeat 404');
      assert.equal((await api(`/me/devices/${d2}/events`, { method: 'POST', token: A.token, body: { event_key: 'EV-RETIRED', event_type: 'manual_sos', detected_at: new Date().toISOString(), activity_code: 'rest' } })).status, 404, 'emekli cihaza olay 404');
      assert.equal((await api(`/me/devices/${d2}`, { method: 'DELETE', token: A.token })).status, 404, 'emekli cihaz pasifleştirilemez');
      assert.equal((await transfer(A, d2, { action: 'initiate', to_email: 'alici@example.com', password: 'StrongPassword123' })).status, 404, 'emekli cihaz devredilemez');

      const bHist = (await api('/me/measurements', { token: B.token })).json.data.measurements;
      assert.equal(bHist.length, 0, 'yeni sahip eski ölçümleri görmez');
      assert.equal((await api('/me/events', { token: B.token })).json.data.events.length, 0, 'yeni sahip eski olayları görmez');
      const aCancelEv = await api(`/me/events/${oldEv.json.data.event.id}`, { method: 'PUT', token: A.token, body: { action: 'cancel' } });
      assert.equal(aCancelEv.status, 200, 'eski sahip kendi açık olayını yönetebilir');
      const aHist = (await api(`/me/measurements?device_id=${d2}`, { token: A.token })).json.data.measurements;
      assert.ok(aHist.some((m) => m.sample_id === 'PR-OLD'), 'eski sahip kendi geçmişini görür');
      await sendM(B, newId, 'PR-NEW');
      assert.equal(String(await profileOf('PR-NEW')), bp);
      assert.equal((await pair(A, p3, { device_code: 'PAIR-2', name: 'geri al' })).status, 409, 'eski sahip kodu yeniden kaydedemez');

      // 5 hatalı denemede devir kalıcı olarak düşer; süre dolumu; iptal; target_profile_id olmadan kabul; geri devir
      const init2 = await transfer(B, newId, { action: 'initiate', to_email: 'ucuncu@example.com', password: 'StrongPassword123' });
      for (let i = 0; i < 5; i++) await transfer(C, newId, { action: 'accept', transfer_code: 'BBBBB-BBBBB' });
      assert.equal((await transfer(C, newId, { action: 'accept', transfer_code: init2.json.data.transfer_code })).status, 404, '5 hatadan sonra devir yok');

      // Süresi dolmuş devir: accept 400 + expired, cancel 404 + expired
      const initExp1 = await transfer(B, newId, { action: 'initiate', to_email: 'ucuncu@example.com', password: 'StrongPassword123' });
      await pool.query('UPDATE device_transfers SET expires_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 MINUTE) WHERE id = ?', [initExp1.json.data.transfer.id]);
      assert.equal((await transfer(C, newId, { action: 'accept', transfer_code: initExp1.json.data.transfer_code })).status, 400, 'süresi dolmuş kod 400');
      assert.equal((await pool.query('SELECT status FROM device_transfers WHERE id = ?', [initExp1.json.data.transfer.id]))[0][0].status, 'expired');

      const initExp2 = await transfer(B, newId, { action: 'initiate', to_email: 'ucuncu@example.com', password: 'StrongPassword123' });
      await pool.query('UPDATE device_transfers SET expires_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 MINUTE) WHERE id = ?', [initExp2.json.data.transfer.id]);
      assert.equal((await transfer(B, newId, { action: 'cancel' })).status, 404, 'süresi dolmuş devir iptal edilemez');
      assert.equal((await pool.query('SELECT status FROM device_transfers WHERE id = ?', [initExp2.json.data.transfer.id]))[0][0].status, 'expired');

      const init3 = await transfer(B, newId, { action: 'initiate', to_email: 'ucuncu@example.com', password: 'StrongPassword123' });
      assert.equal(init3.status, 201);
      assert.equal((await transfer(C, newId, { action: 'cancel' })).status, 404, 'yalnızca sahip iptal eder');
      assert.equal((await transfer(B, newId, { action: 'cancel' })).status, 200);
      assert.equal((await transfer(C, newId, { action: 'accept', transfer_code: init3.json.data.transfer_code })).status, 404);
      assert.equal((await transfer(B, newId, { action: 'teleport' })).status, 422);

      // Şifre sıfırlama bekleyen devri iptal eder (Y-3)
      const initReset = await transfer(B, newId, { action: 'initiate', to_email: 'esles@example.com', password: 'StrongPassword123' });
      assert.equal(initReset.status, 201);
      const resetRaw = 'reset-cancels-transfer-token-0001';
      await pool.query(
        `INSERT INTO auth_tokens (user_id, purpose, token_hash, expires_at)
         VALUES (?, 'password_reset', ?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 30 MINUTE))`,
        [B.id, crypto.createHash('sha256').update(resetRaw).digest('hex')]
      );
      assert.equal((await api('/auth/reset-password', { method: 'POST', body: { token: resetRaw, new_password: 'NewPassword123' } })).status, 200);
      assert.equal((await transfer(A, newId, { action: 'accept', transfer_code: initReset.json.data.transfer_code })).status, 404, 'şifre sıfırlama bekleyen devri iptal eder');

      // B → A geri devir (target_profile_id olmadan) + A listesinde tek kayıt
      const bRelogin = await api('/auth/login', { method: 'POST', body: { email: 'alici@example.com', password: 'NewPassword123' } });
      B.token = bRelogin.json.data.access_token;
      const initBack = await transfer(B, newId, { action: 'initiate', to_email: 'esles@example.com', password: 'NewPassword123' });
      assert.equal(initBack.status, 201);
      const accBack = await transfer(A, newId, { action: 'accept', transfer_code: initBack.json.data.transfer_code });
      assert.equal(accBack.status, 200);
      assert.equal(accBack.json.data.device.profile_id, null);
      const aAllDevs = (await api('/me/devices?include_inactive=true', { token: A.token })).json.data.devices;
      assert.equal(aAllDevs.filter((d) => d.device_code === 'PAIR-2').length, 1, 'geri devirde tek kayıt görünür');

      // Eşzamanlılık: aynı profile iki farklı bileklik, aynı bilekliği iki profile, iki kullanıcının aynı yeni device_code'u kaydetmesi
      const p4 = await mk(A, 'P4');
      const p5 = await mk(A, 'P5');
      const d4 = await dev(A, 'RACE-DEV-1');
      const d5 = await dev(A, 'RACE-DEV-2');
      const sameProf = await Promise.all([pair(A, p4, { device_id: d4 }), pair(A, p4, { device_id: d5 })]);
      assert.deepEqual(sameProf.map((r) => r.status).sort(), [201, 409], 'aynı profile paralel eşleştirme');
      const loserDev = sameProf[0].status === 409 ? d4 : d5;
      const p6 = await mk(A, 'P6');
      const sameDev = await Promise.all([pair(A, p5, { device_id: loserDev }), pair(A, p6, { device_id: loserDev })]);
      assert.deepEqual(sameDev.map((r) => r.status).sort(), [201, 409], 'aynı bilekliği iki profile paralel eşleştirme');
      const sameCode = await Promise.all([
        api('/me/devices', { method: 'POST', token: A.token, body: { device_code: 'RACE-SHARED-CODE', name: 'A' } }),
        api('/me/devices', { method: 'POST', token: C.token, body: { device_code: 'RACE-SHARED-CODE', name: 'C' } }),
      ]);
      assert.deepEqual(sameCode.map((r) => r.status).sort(), [201, 409], 'iki kullanıcı aynı yeni device_code paralel kayıt');
    });

    await check('Cihaz: ekleme, listeleme, sahiplik, pasifleştirme, heartbeat', async () => {
      const add = await api('/me/devices', { method: 'POST', token: owner.token, body: { device_code: 'GB-24A160B3C4D5', name: 'Ülgen Bileklik', firmware_version: '1.0.0' } });
      assert.equal(add.status, 201);
      assert.equal(add.json.data.device_key, undefined);
      assert.equal(add.json.data.device.is_active, true);
      assert.equal(add.json.data.device.is_connected, false);
      deviceId = add.json.data.device.id;

      const taken = await api('/me/devices', { method: 'POST', token: other.token, body: { device_code: 'GB-24A160B3C4D5', name: 'X' } });
      assert.equal(taken.status, 409);

      // Başkasının cihazına yazamaz → 404
      const foreign = await send([sample()], other.token);
      assert.equal(foreign.status, 404);

      const hb = await api(`/me/devices/${deviceId}/heartbeat`, { method: 'POST', token: owner.token, body: { battery_level: null, active_activity_code: 'slow_walk', applied_config_version: 1 } });
      assert.equal(hb.status, 200);
      assert.equal(hb.json.data.is_connected, true);
      assert.equal(hb.json.data.config_up_to_date, true);
      const badHb = await api(`/me/devices/${deviceId}/heartbeat`, { method: 'POST', token: owner.token, body: { active_activity_code: 'walking' } });
      assert.equal(badHb.status, 422);
      const hugeHb = await api(`/me/devices/${deviceId}/heartbeat`, { method: 'POST', token: owner.token, body: { applied_config_version: 4294967296 } });
      assert.equal(hugeHb.status, 422);

      const off = await api(`/me/devices/${deviceId}`, { method: 'DELETE', token: owner.token });
      assert.equal(off.json.data.is_active, false);
      assert.equal((await send([sample()])).status, 404);
      assert.equal((await api('/me/devices', { token: owner.token })).json.data.devices.length, 0);
      assert.equal((await api('/me/devices?include_inactive=true', { token: owner.token })).json.data.devices.length, 1);

      const again = await api('/me/devices', { method: 'POST', token: owner.token, body: { device_code: 'GB-24A160B3C4D5', name: 'Ülgen Bileklik' } });
      assert.equal(again.status, 200);
      assert.equal(again.json.data.device.id, deviceId);
      assert.equal(again.json.data.device.is_active, true);
    });

    await check('Ölçüm: toplu gönderim, null/-1/metin boolean, idempotency', async () => {
      const ok = await send([
        sample({ sample_id: 'A-1', heart_rate_bpm: 78.456 }),
        sample({ sample_id: 'A-2', heart_rate_bpm: null, heart_rate_valid: false, spo2_percent: null, spo2_valid: false, gsr_change_pct: null, gsr_baseline_valid: false }),
      ]);
      assert.equal(ok.status, 200, JSON.stringify(ok.json));
      assert.equal(ok.json.data.created_count, 2);

      // Aynı paket tekrar: fazla ondalık yüzünden yanlış conflict OLMAMALI
      const retry = await send([sample({ sample_id: 'A-1', heart_rate_bpm: 78.456, measured_at: ok.json.data.results[0].measured_at })]);
      assert.equal(retry.json.data.results[0].status, 'duplicate');

      const changed = await send([sample({ sample_id: 'A-1', heart_rate_bpm: 90 })]);
      assert.equal(changed.json.data.results[0].status, 'conflict');

      const minusOne = await send([sample(), sample({ heart_rate_bpm: -1, heart_rate_valid: false })]);
      assert.equal(minusOne.status, 422);
      assert.equal(minusOne.json.error.details[0].index, 1);
      assert.equal(minusOne.json.error.details[0].field, 'heart_rate_bpm');

      assert.equal((await send([sample({ heart_rate_valid: 'false' })])).status, 422);
      assert.equal((await send([sample({ activity_code: 'walking' })])).status, 422);
      assert.equal((await send([sample({ gsr_raw: -1 })])).status, 422);
      assert.equal((await send([sample({ gsr_raw: 1250, gsr_valid: false })])).status, 422);
      assert.equal((await send([sample({ config_version: 4294967296 })])).status, 422, 'INT UNSIGNED üstü 500 değil 422');
      assert.equal((await send([sample({ measured_at: iso(10 * 60 * 1000) })])).status, 422);
      assert.equal((await send([sample({ measured_at: iso(-8 * 24 * 3600 * 1000) })])).status, 422);
      assert.equal((await send(Array.from({ length: 61 }, () => sample()))).status, 422);
      assert.equal((await send([])).status, 422);

      // Hiçbir hatalı istek kayıt bırakmamalı
      const [[{ n }]] = await pool.query('SELECT COUNT(*) n FROM measurements WHERE device_id = ?', [deviceId]);
      assert.equal(Number(n), 2);

      const [[row]] = await pool.query("SELECT gsr_valid, movement, fall_detected, impact_g, wear_detected FROM measurements WHERE sample_id = 'A-1'");
      assert.equal(Number(row.gsr_valid), 1);
      assert.equal(row.movement, null, 'gönderilmeyen hareket unknown uydurulmaz');
      assert.equal(row.fall_detected, null);
      assert.equal(row.impact_g, null);
      assert.equal(row.wear_detected, null);
    });

    await check('Ölçüm okuma: latest + last_valid, geçmiş filtresi, özet', async () => {
      const latest = await api('/me/measurements/latest', { token: owner.token });
      assert.equal(latest.status, 200);
      const m = latest.json.data.measurement;
      assert.equal(m.sample_id, 'A-2');
      assert.equal(m.profile_id, null);
      assert.equal(m.heart_rate_bpm, null);
      assert.equal(m.activity_code, 'slow_walk');
      assert.equal(m.movement, null);
      assert.equal(m.fall_detected, null);
      assert.equal(m.impact_g, null);
      assert.equal(m.wear_detected, null);
      assert.equal(m.stress_index, null);
      assert.equal(m.stress_valid, false);
      assert.equal(latest.json.data.last_valid.heart_rate_bpm.value, 78.46);

      const hist = await api(`/me/measurements?device_id=${deviceId}&page=1&limit=1`, { token: owner.token });
      assert.equal(hist.json.data.pagination.total, 2);
      assert.equal(hist.json.data.measurements.length, 1);
      const badRange = await api(`/me/measurements?start_date=${iso()}&end_date=${iso(-3600e3)}`, { token: owner.token });
      assert.equal(badRange.status, 400);

      const sum = await api('/me/summary', { token: owner.token });
      assert.equal(sum.json.data.device.id, deviceId);
      assert.equal(sum.json.data.device.is_connected, true);
      assert.equal(sum.json.data.active_event_count, 0);
    });

    await check('Eşikler: tam değiştirme, aralıklar, düşme eşikleri, config_version, cihaz ayarı', async () => {
      const get = await api('/me/thresholds', { token: owner.token });
      assert.equal(get.json.data.hr_warning_high_bpm, 100);
      assert.equal(get.json.data.config_version, 1);

      const partial = await api('/me/thresholds', { method: 'PUT', token: owner.token, body: { hr_critical_high_bpm: 130 } });
      assert.equal(partial.status, 422);
      const after = await api('/me/thresholds', { token: owner.token });
      assert.equal(after.json.data.hr_critical_low_bpm, 50, 'kısmi PUT eşikleri silmemeli');

      const full = {
        hr_critical_low_bpm: 50,
        hr_warning_low_bpm: 60,
        hr_warning_high_bpm: 100,
        hr_critical_high_bpm: 120,
        spo2_critical_low_percent: 91,
        spo2_warning_low_percent: 95,
        gsr_warning_delta_pct: 10,
        gsr_high_delta_pct: 20,
        is_enabled: true,
      };
      assert.equal((await api('/me/thresholds', { method: 'PUT', token: owner.token, body: { ...full, hr_warning_low_bpm: 130 } })).status, 422);
      assert.equal((await api('/me/thresholds', { method: 'PUT', token: owner.token, body: { ...full, is_enabled: 'true' } })).status, 422);
      const put = await api('/me/thresholds', { method: 'PUT', token: owner.token, body: full });
      assert.equal(put.status, 200);
      assert.equal(put.json.data.is_enabled, true);
      assert.equal(put.json.data.config_version, 2);

      const falls = await api('/me/fall-thresholds', { token: owner.token });
      assert.equal(falls.json.data.fall_thresholds.length, 9);
      assert.equal(falls.json.data.fall_thresholds[0].activity_code, 'rest');
      assert.equal(falls.json.data.config_version, 2);

      const badFall = await api('/me/fall-thresholds/slow_walk', { method: 'PUT', token: owner.token, body: { freefall_threshold_mps2: 3, impact_threshold_mps2: 2, still_std_threshold_mps2: 1.4, still_duration_ms: 1000 } });
      assert.equal(badFall.status, 422);
      const putFall = await api('/me/fall-thresholds/slow_walk', { method: 'PUT', token: owner.token, body: { freefall_threshold_mps2: 3, impact_threshold_mps2: 20, still_std_threshold_mps2: 1.4, still_duration_ms: 1000 } });
      assert.equal(putFall.status, 200);
      assert.equal(putFall.json.data.impact_threshold_mps2, 20);
      assert.equal(putFall.json.data.config_version, 3);
      assert.equal((await api('/me/fall-thresholds/walking', { token: owner.token })).status, 404);

      const cfg = await api('/me/device-config/slow_walk', { token: owner.token });
      assert.equal(cfg.status, 200);
      assert.equal(cfg.json.data.config_version, 3);
      assert.deepEqual(cfg.json.data.ble_commands, [
        'BEGIN',
        'ACT,1',
        'HR,50,60,100,120',
        'O2,91,95',
        'GS,10,20',
        'F1,3.0,20.0',
        'F2,1.4,1000',
        'COMMIT',
      ]);

      const hb = await api(`/me/devices/${deviceId}/heartbeat`, { method: 'POST', token: owner.token, body: { applied_config_version: 1 } });
      assert.equal(hb.json.data.config_up_to_date, false);
    });

    await check('Acil kişiler', async () => {
      const self = await api('/me/contacts', { method: 'POST', token: owner.token, body: { linked_user_id: owner.id, full_name: 'Ben' } });
      assert.equal(self.status, 422);
      const add = await api('/me/contacts', { method: 'POST', token: owner.token, body: { linked_user_id: viewer.id, full_name: 'Ahmet Yılmaz', phone_number: '+905551112233', priority: 1 } });
      assert.equal(add.status, 201);
      const bigPriority = await api('/me/contacts', { method: 'POST', token: owner.token, body: { full_name: 'X', phone_number: '+905551230000', priority: 70000 } });
      assert.equal(bigPriority.status, 422, 'SMALLINT UNSIGNED üstü 500 değil 422');
      const sms = await api('/me/contacts', { method: 'POST', token: owner.token, body: { full_name: 'Komşu', phone_number: '+905550000000', priority: 2 } });
      assert.equal(sms.status, 201);
      const tmp = await api('/me/contacts', { method: 'POST', token: owner.token, body: { full_name: 'Geçici', phone_number: '+905559999999', priority: 3 } });
      const del = await api(`/me/contacts/${tmp.json.data.id}`, { method: 'DELETE', token: owner.token });
      assert.equal(del.json.data.is_active, false);
      const list = await api('/me/contacts', { token: owner.token });
      assert.equal(list.json.data.contacts.length, 2);
      assert.equal((await api(`/me/contacts/${add.json.data.id}`, { method: 'DELETE', token: other.token })).status, 403);
    });

    await check('Sunucu olayları: severity 2 + kritik eşik, tekrar önleme, eski veri', async () => {
      // Uyarı seviyesi olay üretmez
      await send([sample({ heart_rate_bpm: 150, severity_level: 1 })]);
      // Kritik seviyede 3 ardışık paket → tek olay
      await send([1, 2, 3].map((i) => sample({ heart_rate_bpm: 150, severity_level: 2, measured_at: iso(-i * 1000) })));
      const [[{ n }]] = await pool.query("SELECT COUNT(*) n FROM events WHERE event_type = 'high_heart_rate'");
      assert.equal(Number(n), 1);
      // 20 dakikalık tampon verisi olay üretmez
      await send([sample({ spo2_percent: 80, severity_level: 2, measured_at: iso(-20 * 60 * 1000) })]);
      const [[{ s }]] = await pool.query("SELECT COUNT(*) s FROM events WHERE event_type = 'low_spo2'");
      assert.equal(Number(s), 0);

      const ev = await api('/me/events?status=pending', { token: owner.token });
      assert.equal(ev.json.data.events.length, 1);
      assert.match(ev.json.data.events[0].event_key, /^srv-/);
      assert.equal(ev.json.data.events[0].activity_code, 'slow_walk');
      const cancel = await api(`/me/events/${ev.json.data.events[0].id}`, { method: 'PUT', token: owner.token, body: { action: 'cancel', resolution_reason: 'İyiyim.' } });
      assert.equal(cancel.json.data.status, 'cancelled');
    });

    await check('Telefon olayları: fall, tekrar önleme, manual_sos, test modu, worker', async () => {
      const post = (body) => api(`/me/devices/${deviceId}/events`, { method: 'POST', token: owner.token, body });
      const fall = { event_key: 'EV-FALL-1', event_type: 'fall', detected_at: iso(-500), activity_code: 'slow_walk', measurement_sample_id: 'A-1' };

      const f1 = await post(fall);
      assert.equal(f1.status, 201, JSON.stringify(f1.json));
      assert.equal(f1.json.data.event.status, 'pending');
      assert.equal(f1.json.data.event.countdown_seconds, env.EVENT_COUNTDOWN_SECONDS);
      assert.ok(f1.json.data.event.measurement_id);

      const sameKey = await post(fall);
      assert.equal(sameKey.status, 200);
      assert.equal(sameKey.json.data.deduplicated, true);
      const openDup = await post({ ...fall, event_key: 'EV-FALL-2' });
      assert.equal(openDup.json.data.event.id, f1.json.data.event.id);

      assert.equal((await post({ ...fall, event_key: 'EV-HR', event_type: 'high_heart_rate' })).status, 422);

      const sos = await post({ event_key: 'EV-SOS-1', event_type: 'manual_sos', detected_at: iso(), activity_code: 'rest' });
      assert.equal(sos.status, 201);
      assert.equal(sos.json.data.event.status, 'escalated');
      assert.equal(sos.json.data.event.countdown_seconds, 0);
      const [sosNotifs] = await pool.query("SELECT channel, recipient_contact_id FROM notifications WHERE event_id = ? AND type = 'emergency'", [sos.json.data.event.id]);
      assert.equal(sosNotifs.length, 3, 'push yakın + sms komşu + kullanıcının kendisi');

      const testFall = await post({ event_key: 'EV-TEST-1', event_type: 'fall', detected_at: iso(), activity_code: 'safe_fall_test' });
      assert.equal(testFall.status, 201);
      assert.equal(testFall.json.data.event.is_test, true);
      assert.notEqual(testFall.json.data.event.id, f1.json.data.event.id, 'test olayı gerçek açık olayla birleşmemeli');

      const sum = await api('/me/summary', { token: owner.token });
      assert.equal(sum.json.data.active_event_count, 2, 'pending fall + escalated sos; test olayı sayılmaz');

      await pool.query("UPDATE events SET deadline_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND, created_at = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE WHERE status = 'pending'");
      assert.equal(await processExpiredPendingEvents(), 2);
      const [testNotifs] = await pool.query("SELECT recipient_contact_id FROM notifications WHERE event_id = ? AND type = 'emergency'", [testFall.json.data.event.id]);
      assert.equal(testNotifs.length, 1);
      assert.equal(testNotifs[0].recipient_contact_id, null, 'test olayında acil kişilere bildirim gitmez');

      const cancelEsc = await api(`/me/events/${f1.json.data.event.id}`, { method: 'PUT', token: owner.token, body: { action: 'cancel' } });
      assert.equal(cancelEsc.status, 409);
      const resolve = await api(`/me/events/${f1.json.data.event.id}`, { method: 'PUT', token: owner.token, body: { action: 'resolve' } });
      assert.equal(resolve.json.data.status, 'resolved');
      assert.equal((await api(`/me/events/${f1.json.data.event.id}`, { method: 'PUT', token: other.token, body: { action: 'resolve' } })).status, 404);
    });

    await check('Erişim izinleri ve /users/:id salt okuma', async () => {
      assert.equal((await api(`/users/${owner.id}/summary`, { token: viewer.token })).status, 403);

      const req = await api('/me/access', { method: 'POST', token: owner.token, body: { viewer_id: viewer.id } });
      assert.equal(req.status, 201);
      assert.equal(req.json.data.owner_id, owner.id);
      assert.equal((await api('/me/access', { method: 'POST', token: owner.token, body: { viewer_id: viewer.id } })).status, 409);

      const incoming = await api('/me/access', { token: viewer.token });
      assert.equal(incoming.json.data.incoming.length, 1);
      assert.equal((await api(`/me/access/${req.json.data.id}`, { method: 'PUT', token: owner.token, body: { action: 'accept' } })).status, 403);
      const acc = await api(`/me/access/${req.json.data.id}`, { method: 'PUT', token: viewer.token, body: { action: 'accept' } });
      assert.equal(acc.json.data.status, 'accepted');

      for (const p of ['summary', 'measurements/latest', 'measurements', 'thresholds', 'events']) {
        const r = await api(`/users/${owner.id}/${p}`, { token: viewer.token });
        assert.equal(r.status, 200, `/users/:id/${p}`);
      }
      assert.equal((await api(`/users/${owner.id}/thresholds`, { method: 'PUT', token: viewer.token, body: {} })).status, 404);
      assert.equal((await api(`/users/${owner.id}/summary`, { token: other.token })).status, 403);

      const rev = await api(`/me/access/${req.json.data.id}`, { method: 'DELETE', token: owner.token });
      assert.equal(rev.json.data.status, 'revoked');
      assert.equal((await api(`/users/${owner.id}/summary`, { token: viewer.token })).status, 403);
    });

    await check('Push token', async () => {
      const reg = await api('/me/push-tokens', { method: 'POST', token: viewer.token, body: { provider: 'fcm', platform: 'android', installation_id: 'APP-1', token: 'FCM_TOKEN_1' } });
      assert.equal(reg.status, 201);
      assert.equal(reg.json.data.token, undefined);
      const nonAscii = await api('/me/push-tokens', { method: 'POST', token: viewer.token, body: { provider: 'fçm', platform: 'android', installation_id: 'kurulum-ğ', token: 'X' } });
      assert.equal(nonAscii.status, 422, 'ascii_bin sütununa ASCII dışı değer 500 değil 422');
      const del = await api(`/me/push-tokens/${reg.json.data.id}`, { method: 'DELETE', token: viewer.token });
      assert.equal(del.json.data.is_active, false);
    });

    await check('Bildirimler: listeleme ve okundu', async () => {
      const list = await api('/me/notifications?page=1&limit=20', { token: viewer.token });
      assert.equal(list.status, 200);
      assert.ok(list.json.data.notifications.length >= 1);
      const first = list.json.data.notifications[0];
      assert.equal(first.type, 'emergency');
      assert.equal(first.created_at, undefined);
      const read = await api(`/me/notifications/${first.id}/read`, { method: 'PUT', token: viewer.token, body: {} });
      assert.ok(read.json.data.read_at);
      assert.equal((await api(`/me/notifications/${first.id}/read`, { method: 'PUT', token: owner.token, body: {} })).status, 403);
    });

    await check('Flutter toplu ölçüm: POST /measurements/batch (kısmi başarı, 100 sınır, eşleşme, tekrar, olay)', async () => {
      const U = await register('Batch Sahip', 'batch@example.com');
      const O = await register('Batch Başka', 'batch-other@example.com');
      const mkProf = async (u, fn) =>
        (await api('/profiles', { method: 'POST', token: u.token, body: { first_name: fn, last_name: 'Y' } })).json.data.profile.id;
      const p1 = await mkProf(U, 'Anne');
      const p2 = await mkProf(U, 'Baba');
      const op = await mkProf(O, 'Yabancı');

      const dev1 = (await api('/me/devices', { method: 'POST', token: U.token, body: { device_code: 'BATCH-DEV-1', name: 'B1' } })).json.data.device.id;
      const dev2 = (await api('/me/devices', { method: 'POST', token: U.token, body: { device_code: 'BATCH-DEV-2', name: 'B2' } })).json.data.device.id;
      const odev = (await api('/me/devices', { method: 'POST', token: O.token, body: { device_code: 'BATCH-OTHER', name: 'BO' } })).json.data.device.id;

      const batch = (body, token = U.token) => api('/measurements/batch', { method: 'POST', token, body });
      const bItem = (sid, overrides = {}) => ({
        sample_id: sid,
        measured_at: iso(-1000),
        heart_rate: 78,
        spo2: 98,
        gsr_change: 12,
        fall_candidate: 0,
        level: 1,
        ...overrides,
      });

      // Rol, zarf doğrulaması, sahiplik ve aktif eşleşme kontrolleri
      assert.equal((await batch({ profile_id: p1, device_id: dev1, measurements: [bItem('B-0')] }, viewer.token)).status, 403, 'follower gönderemez');
      assert.equal((await batch({ profile_id: [Number(p1)], device_id: dev1, measurements: [bItem('B-0')] })).status, 422, 'dizi kimlik reddedilir');
      assert.equal((await batch({ profile_id: 0, device_id: dev1, measurements: [bItem('B-0')] })).status, 422, 'sıfır profile_id reddedilir');
      assert.equal((await batch({ profile_id: p1, device_id: dev1, measurements: [] })).status, 422, 'boş dizi reddedilir');
      assert.equal(
        (await batch({ profile_id: p1, device_id: dev1, measurements: Array.from({ length: 101 }, (_, i) => bItem(`OVER-${i}`)) })).status,
        422,
        '101 öğe reddedilir'
      );
      assert.equal((await batch({ profile_id: p1, device_id: dev1, measurements: [bItem('B-UNPAIRED')] })).status, 409, 'atanmamış bileklik 409');

      await api(`/profiles/${p1}/devices`, { method: 'POST', token: U.token, body: { device_id: dev1 } });
      assert.equal((await batch({ profile_id: p2, device_id: dev1, measurements: [bItem('B-WRONG-PROF')] })).status, 409, 'farklı profile atanmış bileklik 409');
      assert.equal((await batch({ profile_id: op, device_id: dev1, measurements: [bItem('B-FOREIGN-PROF')] })).status, 404, 'başkasının profili 404');
      assert.equal((await batch({ profile_id: p1, device_id: odev, measurements: [bItem('B-FOREIGN-DEV')] })).status, 404, 'başkasının bilekliği 404');

      // Tüm öğeleri hatalı istek last_seen_at alanını güncellememeli
      const allBad = await batch({
        profile_id: Number(p1),
        device_id: Number(dev1),
        measurements: [bItem('BAD-ONLY', { heart_rate: -1 })],
      });
      assert.equal(allBad.status, 200);
      assert.equal(allBad.json.data.failed_count, 1);
      const [[devBefore]] = await pool.query('SELECT last_seen_at FROM devices WHERE id = ?', [dev1]);
      assert.equal(devBefore.last_seen_at, null, 'tümü hatalıysa last_seen_at güncellenmez');

      // Kısmi başarı: geçerli + null sensör + aynı istekte tekrar + farklı veriyle çakışma + hatalı öğeler
      const fixedTs = iso(-2000);
      const mix = await batch({
        profile_id: Number(p1),
        device_id: Number(dev1),
        measurements: [
          bItem('MB-1', { measured_at: fixedTs, heart_rate: 82.345, spo2: 97, gsr_change: 15, fall_candidate: 1, level: 1 }),
          bItem('MB-NULLS', { heart_rate: null, spo2: null, gsr_change: null, fall_candidate: 0, level: 0 }),
          bItem('MB-1', { measured_at: fixedTs, heart_rate: 82.345, spo2: 97, gsr_change: 15, fall_candidate: true, level: 1 }), // aynı istekte duplicate
          bItem('MB-1', { measured_at: fixedTs, heart_rate: 99, spo2: 97, gsr_change: 15, fall_candidate: 1, level: 1 }), // aynı istekte conflict → failed
          bItem('MB-NEG', { heart_rate: -1 }),
          bItem('MB-RANGE', { spo2: 105, level: 5, fall_candidate: 2 }),
          'not-an-object',
        ],
      });
      assert.equal(mix.status, 200, JSON.stringify(mix.json));
      assert.equal(mix.json.data.profile_id, p1);
      assert.equal(mix.json.data.device_id, dev1);
      assert.equal(mix.json.data.total_count, 7);
      assert.equal(mix.json.data.saved_count, 2);
      assert.equal(mix.json.data.duplicate_count, 1);
      assert.equal(mix.json.data.failed_count, 4);
      const res = mix.json.data.results;
      assert.equal(res[0].status, 'saved');
      assert.ok(res[0].measurement_id);
      assert.equal(res[1].status, 'saved');
      assert.equal(res[2].status, 'duplicate');
      assert.equal(res[2].measurement_id, res[0].measurement_id, 'ikinci kayıt oluşmaz, aynı measurement_id döner');
      assert.equal(res[3].status, 'failed');
      assert.equal(res[3].measurement_id, res[0].measurement_id);
      assert.ok(Array.isArray(res[3].error) && res[3].error.length > 0);
      assert.equal(res[4].status, 'failed');
      assert.equal(res[4].measurement_id, null);
      assert.equal(res[5].status, 'failed');
      assert.equal(res[5].error.length, 3);
      assert.equal(res[6].status, 'failed');
      assert.equal(res[6].sample_id, null);

      // Veritabanı alan eşlemesi kontrolü (profile_id, *_valid, received_at, null activity_code/config_version)
      const [[mb1Row]] = await pool.query('SELECT * FROM measurements WHERE id = ?', [res[0].measurement_id]);
      assert.equal(String(mb1Row.profile_id), p1);
      assert.equal(Number(mb1Row.heart_rate_bpm), 82.35);
      assert.equal(Number(mb1Row.heart_rate_valid), 1);
      assert.equal(Number(mb1Row.gsr_change_pct), 15);
      assert.equal(Number(mb1Row.gsr_baseline_valid), 1);
      assert.equal(Number(mb1Row.gsr_valid), 1);
      assert.equal(Number(mb1Row.fall_candidate), 1);
      assert.equal(Number(mb1Row.severity_level), 1);
      assert.equal(mb1Row.activity_code, null);
      assert.equal(mb1Row.config_version, null);
      assert.ok(mb1Row.received_at);

      const [[nullRow]] = await pool.query('SELECT * FROM measurements WHERE id = ?', [res[1].measurement_id]);
      assert.equal(nullRow.heart_rate_bpm, null);
      assert.equal(Number(nullRow.heart_rate_valid), 0);
      assert.equal(nullRow.spo2_percent, null);
      assert.equal(Number(nullRow.spo2_valid), 0);
      assert.equal(nullRow.gsr_change_pct, null);
      assert.equal(Number(nullRow.gsr_baseline_valid), 0);
      assert.equal(Number(nullRow.gsr_valid), 0);

      // Yeniden gönderim, tümü duplicate iken last_seen_at korunumu ve eski uçla (/me/devices/:id/measurements) çapraz idempotency
      const oldSeen = '2026-12-01 00:00:00';
      await pool.query('UPDATE devices SET last_seen_at = ? WHERE id = ?', [oldSeen, dev1]);
      const retry = await batch({
        profile_id: p1,
        device_id: dev1,
        measurements: [bItem('MB-1', { measured_at: fixedTs, heart_rate: 82.35, spo2: 97, gsr_change: 15, fall_candidate: 1, level: 1 })],
      });
      assert.equal(retry.json.data.results[0].status, 'duplicate');
      assert.equal(retry.json.data.results[0].measurement_id, res[0].measurement_id);
      const devAfterDup = (await api('/me/devices', { token: U.token })).json.data.devices.find((d) => d.id === dev1);
      assert.equal(devAfterDup.last_seen_at, '2026-12-01T00:00:00.000Z', 'tümü duplicate ise last_seen_at değişmez');

      // Çapraz uç idempotency: /me/devices/:id/measurements → /measurements/batch ve tersi
      const crossTs = iso(-1500);
      const legCreate = await api(`/me/devices/${dev1}/measurements`, {
        method: 'POST',
        token: U.token,
        body: { measurements: [sample({ sample_id: 'CROSS-1', measured_at: crossTs, activity_code: 'slow_walk', config_version: 1, heart_rate_bpm: 78, spo2_percent: 98, gsr_change_pct: 12, fall_candidate: false, severity_level: 0 })] },
      });
      assert.equal(legCreate.json.data.created_count, 1);
      const batchCrossDup = await batch({
        profile_id: p1,
        device_id: dev1,
        measurements: [bItem('CROSS-1', { measured_at: crossTs, activity_code: 'slow_walk', config_version: 1, heart_rate: 78, spo2: 98, gsr_change: 12, fall_candidate: 0, level: 0 })],
      });
      assert.equal(batchCrossDup.json.data.results[0].status, 'duplicate', 'eski uçtan gelen kayıt yeni uçta duplicate');

      // Flutter 6 haneli mikrosaniye zaman damgası (Y-1) ve geçersiz takvim taşması kontrolü
      const microTs = fixedTs.replace(/\.\d{3}Z$/, '.123456Z');
      const microRes = await batch({
        profile_id: p1,
        device_id: dev1,
        measurements: [
          bItem('MB-MICRO', { measured_at: microTs }),
          bItem('MB-BAD-CAL', { measured_at: '2026-02-29T12:00:00.000Z' }),
        ],
      });
      assert.equal(microRes.json.data.results[0].status, 'saved', '6 haneli mikrosaniye kabul edilir');
      assert.equal(microRes.json.data.results[1].status, 'failed', '2026-02-29 takvimde yok → failed');

      // Gövde kenar durumları: JSON dizisi [] → 400, Content-Type olmadan boş gövde → 422
      assert.equal((await batch([])).status, 400, 'JSON dizi gövdesi 400');
      const rawEmpty = await fetch(`${baseUrl}/measurements/batch`, { method: 'POST', headers: { Authorization: `Bearer ${U.token}` } });
      assert.equal(rawEmpty.status, 422, 'boş gövde 422');

      // Bileklik başka profile taşındıktan sonra eski profildeki sample_id yeni profilde duplicate sayılmaz (O-1)
      const p3 = await mkProf(U, 'Kardeş');
      await api(`/devices/${dev1}/transfer`, { method: 'PUT', token: U.token, body: { action: 'move', target_profile_id: p3 } });
      const crossProfDup = await batch({
        profile_id: p3,
        device_id: dev1,
        measurements: [bItem('MB-1', { measured_at: fixedTs, heart_rate: 82.35, spo2: 97, gsr_change: 15, fall_candidate: 1, level: 1 })],
      });
      assert.equal(crossProfDup.json.data.results[0].status, 'failed', 'farklı profildeki eski sample_id yeni profilde duplicate sayılmaz');
      await api(`/devices/${dev1}/transfer`, { method: 'PUT', token: U.token, body: { action: 'move', target_profile_id: p1 } });

      // Tam 100 öğe + paralel iki istek yarışı
      const hundred = Array.from({ length: 100 }, (_, i) => bItem(`H100-${i}`, { measured_at: fixedTs }));
      const [pA, pB] = await Promise.all([
        batch({ profile_id: p1, device_id: dev1, measurements: hundred }),
        batch({ profile_id: p1, device_id: dev1, measurements: hundred }),
      ]);
      assert.equal(pA.status, 200);
      assert.equal(pB.status, 200);
      assert.deepEqual(
        [pA.json.data.saved_count, pB.json.data.saved_count].sort((a, b) => a - b),
        [0, 100],
        '100 öğeli paralel gönderimde mükerrer kayıt oluşmaz'
      );

      // Eşikler etkinleştirildiğinde level=2 kritik ölçüm sunucu olayı üretir
      await api('/me/thresholds', {
        method: 'PUT',
        token: U.token,
        body: {
          hr_critical_low_bpm: 50,
          hr_warning_low_bpm: 60,
          hr_warning_high_bpm: 100,
          hr_critical_high_bpm: 120,
          spo2_critical_low_percent: 91,
          spo2_warning_low_percent: 95,
          gsr_warning_delta_pct: 10,
          gsr_high_delta_pct: 20,
          is_enabled: true,
        },
      });
      const crit = await batch({
        profile_id: p1,
        device_id: dev1,
        measurements: [bItem('MB-CRIT', { heart_rate: 145, level: 2, activity_code: 'rest', config_version: 2 })],
      });
      assert.equal(crit.json.data.saved_count, 1);
      const uEvents = (await api('/me/events', { token: U.token })).json.data.events;
      assert.ok(uEvents.some((ev) => ev.event_type === 'high_heart_rate'), 'kritik ölçüm sunucu olayı üretir');

      // Pasif cihaz, emekli cihaz, silinmiş profil ve pasif kullanıcı kontrolleri
      const dev3 = (await api('/me/devices', { method: 'POST', token: U.token, body: { device_code: 'BATCH-RET', name: 'BR' } })).json.data.device.id;
      const trInit = await api(`/devices/${dev3}/transfer`, {
        method: 'PUT',
        token: U.token,
        body: { action: 'initiate', to_email: 'batch-other@example.com', password: 'StrongPassword123' },
      });
      await api(`/devices/${dev3}/transfer`, {
        method: 'PUT',
        token: O.token,
        body: { action: 'accept', transfer_code: trInit.json.data.transfer_code },
      });
      assert.equal((await batch({ profile_id: p1, device_id: dev3, measurements: [bItem('B-RETIRED')] })).status, 404, 'emekli cihaz 404');

      await api(`/profiles/${p2}/devices`, { method: 'POST', token: U.token, body: { device_id: dev2 } });
      await api(`/me/devices/${dev2}`, { method: 'DELETE', token: U.token });
      assert.equal((await batch({ profile_id: p2, device_id: dev2, measurements: [bItem('B-OFF')] })).status, 404, 'pasif cihaz 404');
      await api(`/profiles/${p2}`, { method: 'DELETE', token: U.token });
      assert.equal((await batch({ profile_id: p2, device_id: dev1, measurements: [bItem('B-DELP')] })).status, 404, 'silinmiş profil 404');

      await pool.query('UPDATE users SET is_active = FALSE WHERE id = ?', [U.id]);
      assert.equal((await batch({ profile_id: p1, device_id: dev1, measurements: [bItem('B-INACT')] })).status, 401, 'pasif hesap gönderemez');
    });

    await check('Genişletilmiş ölçüm veri modeli: fall_detected, impact_g, gsr_raw, stress_index, movement, wear_detected ve kalıcı profile_id', async () => {
      const E = await register('Genişletilmiş Sahip', 'ext@example.com');
      const pA = (await api('/profiles', { method: 'POST', token: E.token, body: { first_name: 'ProfilA', last_name: 'Z' } })).json.data.profile.id;
      const pB = (await api('/profiles', { method: 'POST', token: E.token, body: { first_name: 'ProfilB', last_name: 'Z' } })).json.data.profile.id;
      const dE = (await api(`/profiles/${pA}/devices`, { method: 'POST', token: E.token, body: { device_code: 'EXT-DEV-1', name: 'ExtBand' } })).json.data.device.id;

      const t1 = iso(-3000);
      const t2 = iso(-2000);
      const t3 = iso(-1000);
      const batchE = (body) => api('/measurements/batch', { method: 'POST', token: E.token, body });

      // 1) Tüm genişletilmiş alanlar dolu + tüm opsiyonel alanlar gönderilmemiş (uydurma yok, null kalır) + hatalı kombinasyonlar
      const r1 = await batchE({
        profile_id: pA,
        device_id: dE,
        measurements: [
          {
            sample_id: 'EXT-FULL',
            measured_at: t1,
            heart_rate: 88,
            spo2: 97,
            gsr_change: null,
            gsr_raw: 2048,
            stress_index: 64.3219,
            fall_candidate: 1,
            fall_detected: 1,
            impact_g: 4.12567,
            level: 2,
            movement: 'merdiven',
            wear_detected: 1,
            activity_code: 'stairs',
            config_version: 2,
          },
          {
            sample_id: 'EXT-MINIMAL',
            measured_at: t2,
            heart_rate: null,
            spo2: null,
            gsr_change: null,
            fall_candidate: 0,
            level: 0,
          },
          // Çelişkili geçerlilik bayrakları ve sınır dışı değerler → failed
          { sample_id: 'EXT-BAD-HRV', measured_at: t1, heart_rate: null, heart_rate_valid: 1, spo2: 98, gsr_change: 10, fall_candidate: 0, level: 0 },
          { sample_id: 'EXT-BAD-GSRV', measured_at: t1, heart_rate: 75, spo2: 98, gsr_change: null, gsr_raw: 500, gsr_valid: 0, fall_candidate: 0, level: 0 },
          { sample_id: 'EXT-BAD-STRV', measured_at: t1, heart_rate: 75, spo2: 98, gsr_change: 10, stress_index: null, stress_valid: true, fall_candidate: 0, level: 0 },
          { sample_id: 'EXT-BAD-VALS', measured_at: t1, heart_rate: 75, spo2: 98, gsr_change: 10, fall_candidate: 0, level: 0, impact_g: -1, gsr_raw: 4294967296, stress_index: 1001, movement: '', fall_detected: 2, wear_detected: 'evet' },
        ],
      });
      assert.equal(r1.status, 200, JSON.stringify(r1.json));
      assert.equal(r1.json.data.saved_count, 2);
      assert.equal(r1.json.data.failed_count, 4);
      assert.equal(r1.json.data.results[5].error.length, 6, '6 genişletilmiş alan hatası ayrı ayrı raporlanır');

      // 2) Fazla ondalıklı genişletilmiş alanlarla tekrar gönderim → duplicate; tek alan değişirse → failed
      const dupCheck = await batchE({
        profile_id: pA,
        device_id: dE,
        measurements: [
          {
            sample_id: 'EXT-FULL',
            measured_at: t1,
            heart_rate: 88,
            spo2: 97,
            gsr_change: null,
            gsr_raw: 2048,
            stress_index: 64.322,
            fall_candidate: true,
            fall_detected: true,
            impact_g: 4.1257,
            level: 2,
            movement: 'merdiven',
            wear_detected: true,
            activity_code: 'stairs',
            config_version: 2,
          },
          {
            sample_id: 'EXT-FULL',
            measured_at: t1,
            heart_rate: 88,
            spo2: 97,
            gsr_change: null,
            gsr_raw: 2048,
            stress_index: 64.322,
            fall_candidate: true,
            fall_detected: false, // değişti → conflict/failed
            impact_g: 4.1257,
            level: 2,
            movement: 'merdiven',
            wear_detected: true,
            activity_code: 'stairs',
            config_version: 2,
          },
        ],
      });
      assert.equal(dupCheck.json.data.results[0].status, 'duplicate');
      assert.equal(dupCheck.json.data.results[1].status, 'failed');

      // 3) Eski v1.2 ucundan da genişletilmiş alanlar kaydedilebilir
      const legExt = await api(`/me/devices/${dE}/measurements`, {
        method: 'POST',
        token: E.token,
        body: {
          measurements: [
            sample({
              sample_id: 'EXT-LEGACY',
              measured_at: t3,
              fall_detected: false,
              impact_g: 1.25,
              gsr_raw: 1500,
              stress_index: 22.5,
              movement: 'walk',
              wear_detected: true,
            }),
          ],
        },
      });
      assert.equal(legExt.status, 200, JSON.stringify(legExt.json));
      assert.equal(legExt.json.data.created_count, 1);

      // 4) Bileklik başka profile taşındıktan sonra da geçmiş ölçümler eski profile_id'yi korur ve tüm alanlar okunur
      await api(`/devices/${dE}/transfer`, { method: 'PUT', token: E.token, body: { action: 'move', target_profile_id: pB } });
      const histE = (await api('/me/measurements?limit=10', { token: E.token })).json.data.measurements;
      const bySid = Object.fromEntries(histE.map((x) => [x.sample_id, x]));

      assert.equal(bySid['EXT-FULL'].profile_id, pA, 'aktarım sonrası eski ölçümün profile_id alanı değişmez');
      assert.equal(bySid['EXT-FULL'].gsr_raw, 2048);
      assert.equal(bySid['EXT-FULL'].gsr_valid, true, 'gsr_change null olsa da gsr_raw doluysa gsr_valid true');
      assert.equal(bySid['EXT-FULL'].gsr_baseline_valid, false);
      assert.equal(bySid['EXT-FULL'].stress_index, 64.322);
      assert.equal(bySid['EXT-FULL'].stress_valid, true);
      assert.equal(bySid['EXT-FULL'].fall_candidate, true);
      assert.equal(bySid['EXT-FULL'].fall_detected, true);
      assert.equal(bySid['EXT-FULL'].impact_g, 4.1257);
      assert.equal(bySid['EXT-FULL'].movement, 'merdiven');
      assert.equal(bySid['EXT-FULL'].wear_detected, true);

      assert.equal(bySid['EXT-MINIMAL'].profile_id, pA);
      assert.equal(bySid['EXT-MINIMAL'].gsr_raw, null);
      assert.equal(bySid['EXT-MINIMAL'].gsr_valid, false);
      assert.equal(bySid['EXT-MINIMAL'].stress_index, null);
      assert.equal(bySid['EXT-MINIMAL'].stress_valid, false);
      assert.equal(bySid['EXT-MINIMAL'].fall_detected, null, 'gönderilmeyen fall_detected false uydurulmaz');
      assert.equal(bySid['EXT-MINIMAL'].impact_g, null);
      assert.equal(bySid['EXT-MINIMAL'].movement, null, 'gönderilmeyen movement unknown uydurulmaz');
      assert.equal(bySid['EXT-MINIMAL'].wear_detected, null, 'gönderilmeyen wear_detected false uydurulmaz');

      assert.equal(bySid['EXT-LEGACY'].profile_id, pA);
      assert.equal(bySid['EXT-LEGACY'].fall_detected, false);
      assert.equal(bySid['EXT-LEGACY'].impact_g, 1.25);

      const sumE = (await api('/me/summary', { token: E.token })).json.data.latest_measurement;
      assert.equal(sumE.profile_id, pA);
      assert.equal(sumE.fall_detected, false);
      assert.equal(sumE.impact_g, 1.25);
    });

    console.log(`\n🎉 TÜM TESTLER BAŞARIYLA GEÇTİ (${passed}/${passed})`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
};

runTests().catch((err) => {
  console.error('❌ Test başarısız:', err);
  process.exit(1);
});
