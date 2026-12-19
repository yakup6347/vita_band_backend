// ÜLGEN API v1.16 entegrasyon testleri.
// UYARI: Başlangıçta bağlandığı veritabanındaki TÜM kayıtları siler. Yalnızca ayrı bir test veritabanında çalıştırın.
import assert from 'node:assert/strict';
import { processQueuedPushNotifications } from '../src/workers/push.worker.js';
import { DEFAULT_NOTIFICATION_PREFERENCES } from '../src/services/notification.policy.js';
import { invalidateTokenSnapshot } from '../src/services/pushToken.service.js';
import crypto from 'node:crypto';
import http from 'node:http';
import app from '../src/app.js';
import pool from '../src/config/db.js';
import { env } from '../src/config/env.js';
import { processExpiredPendingEvents } from '../src/workers/event.worker.js';
import { purgeDeletedAccounts } from '../src/workers/account.purge.js';
import { clearAppVersionCache } from '../src/services/appVersion.service.js';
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
    'support_tickets',
    'push_attempts',
    'push_deliveries',
    'notifications',
    'notification_preferences',
    'push_tokens',
    'contacts',
    'event_ingestions',
    'event_conditions',
    'events',
    'device_config_sync',
    'profile_fall_thresholds',
    'profile_thresholds',
    'fall_thresholds',
    'thresholds',
    'access_permissions',
    'measurements',
    'device_transfers',
    'device_assignments',
    'device_connection_events',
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
      assert.equal(h.json.data.version, '1.16.0');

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
      assert.ok(spec.paths['/api/v1/me/devices/{deviceId}/status'].post);
      assert.ok(spec.paths['/api/v1/me/devices/{deviceId}/status'].get);
      assert.ok(spec.paths['/api/v1/me/devices/{deviceId}/connection-events'].get);
      assert.ok(spec.paths['/api/v1/users/me'].delete);
      assert.ok(spec.paths['/api/v1/app/version'].get);
      assert.ok(spec.paths['/api/v1/support/tickets'].post);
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
      assert.equal(Number(n), 10, '9 aktivite + firmware 255 yuvası (general)');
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
      await api('/profiles', { method: 'POST', token: pre.token, body: { first_name: 'Önceden', last_name: 'Profil' } });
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
      assert.equal(hb.json.data.config_up_to_date, false, 'heartbeat CFG_OK yerine geçmez');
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
      assert.equal(falls.json.data.fall_thresholds.length, 10);
      assert.equal(falls.json.data.fall_thresholds[0].activity_code, 'rest');
      assert.equal(falls.json.data.fall_thresholds[9].activity_code, 'general');
      assert.equal(falls.json.data.fall_thresholds[0].freefall_threshold_mps2, 5.5, 'firmware v4 varsayılanı');
      assert.equal(falls.json.data.config_version, 2);

      const badFall = await api('/me/fall-thresholds/slow_walk', { method: 'PUT', token: owner.token, body: { freefall_threshold_mps2: 3, impact_threshold_mps2: 2, still_std_threshold_mps2: 1.4, still_duration_ms: 1000 } });
      assert.equal(badFall.status, 422);
      const putFall = await api('/me/fall-thresholds/slow_walk', { method: 'PUT', token: owner.token, body: { freefall_threshold_mps2: 3, impact_threshold_mps2: 20, still_std_threshold_mps2: 1.4, still_duration_ms: 1000 } });
      assert.equal(putFall.status, 200, JSON.stringify(putFall.json));
      assert.equal(putFall.json.data.impact_threshold_mps2, 20);
      assert.equal(putFall.json.data.config_version, 3);
      assert.equal((await api('/me/fall-thresholds/walking', { token: owner.token })).status, 404);

      const cfg = await api('/me/device-config/slow_walk', { token: owner.token });
      assert.equal(cfg.status, 200);
      assert.equal(cfg.json.data.config_version, 3);
      assert.deepEqual(cfg.json.data.ble_commands, [
        'BEGIN,3',
        'HR,50,60,100,120',
        'O2,91,95',
        'GS,10,20',
        'F1,0,5.5,18.0',
        'F1,1,3.0,20.0',
        'F1,2,5.5,24.0',
        'F1,3,5.5,20.0',
        'F1,4,5.5,20.0',
        'F1,5,5.5,24.0',
        'F1,255,5.5,20.0',
        'F2,0,1.4,5000',
        'F2,1,1.4,1000',
        'F2,2,1.4,5000',
        'F2,3,1.4,5000',
        'F2,4,1.4,5000',
        'F2,5,1.4,5000',
        'F2,255,1.4,5000',
        'COMMIT',
      ]);
      assert.equal(cfg.json.data.activity_code, undefined, 'v1.16: paket aktiviteden bağımsız');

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
      // Uyarı aynı olayın kritikleşmesinden önce bildirim üretmez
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
      const [sosNotifs] = await pool.query("SELECT channel, recipient_contact_id FROM notifications WHERE event_id = ? AND delivery_stage = 'emergency'", [sos.json.data.event.id]);
      assert.equal(sosNotifs.length, 1, 'kabul edilmiş profil izni olmadan acil kişi push alıcısı olmaz; SMS üretilmez');

      const testFall = await post({ event_key: 'EV-TEST-1', event_type: 'fall', detected_at: iso(), activity_code: 'safe_fall_test' });
      assert.equal(testFall.status, 201);
      assert.equal(testFall.json.data.event.is_test, true);
      assert.notEqual(testFall.json.data.event.id, f1.json.data.event.id, 'test olayı gerçek açık olayla birleşmemeli');

      const sum = await api('/me/summary', { token: owner.token });
      assert.equal(sum.json.data.active_event_count, 2, 'pending fall + escalated sos; test olayı sayılmaz');

      await pool.query("UPDATE events SET deadline_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND, created_at = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE WHERE status = 'pending'");
      assert.equal(await processExpiredPendingEvents(), 2);
      const [testNotifs] = await pool.query("SELECT recipient_contact_id FROM notifications WHERE event_id = ? AND delivery_stage = 'emergency'", [testFall.json.data.event.id]);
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

      await api('/profiles', { method: 'POST', token: owner.token, body: { first_name: 'Meryem', last_name: 'Profil' } });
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
      assert.equal((await api(`/users/${owner.id}/measurements`, { token: viewer.token })).json.data.pagination.total, 0, 'profilsiz geçmiş yakına açılmaz');
      assert.equal((await api(`/users/${owner.id}/measurements/latest`, { token: viewer.token })).json.data.measurement, null);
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
      const N=await register('Bildirim Sahibi','notification-fixture@example.com');
      const np=(await api('/profiles',{method:'POST',token:N.token,body:{first_name:'Bildirim',last_name:'Profil'}})).json.data.profile.id;
      const ni=(await api(`/profiles/${np}/access`,{method:'POST',token:N.token,body:{viewer_id:viewer.id}})).json.data;
      await api(`/access/${ni.id}`,{method:'PUT',token:viewer.token,body:{action:'accept'}});
      const nd=(await api(`/profiles/${np}/devices`,{method:'POST',token:N.token,body:{device_code:'NOTIFICATION-FIX',name:'N'}})).json.data.device.id;
      await api(`/me/devices/${nd}/events`,{method:'POST',token:N.token,body:{event_key:'NOTIFICATION-FIX-E',event_type:'manual_sos',detected_at:iso(),activity_code:'rest'}});

      const list = await api('/me/notifications?page=1&limit=20', { token: viewer.token });
      assert.equal(list.status, 200);
      assert.ok(list.json.data.notifications.length >= 1);
      const first = list.json.data.notifications[0];
      assert.equal(first.type, 'sos');
      assert.equal(first.delivery_stage,'emergency');
      assert.ok(first.created_at);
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
      const enabledProfile = await api(`/me/thresholds?profile_id=${p1}`, {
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
      assert.equal(enabledProfile.status, 200, JSON.stringify(enabledProfile.json));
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

      // Unicode bozulması, sınır yuvarlaması ve uçlar arası tekrar gönderim.
      const edgeBase = { measured_at: t1, heart_rate: 30, spo2: 100, gsr_change: null, fall_candidate: 0, level: 0 };
      const edgeItems = [
        { ...edgeBase, sample_id: 'EXT-ZERO', stress_index: 0, impact_g: 0 },
        { ...edgeBase, sample_id: 'EXT-MAX', heart_rate: 250, stress_index: 999.9999, impact_g: 999.99999, gsr_raw: 4294967295, movement: '🚶'.repeat(32) },
        { ...edgeBase, sample_id: 'EXT-UNICODE', movement: '\ud800' },
        { ...edgeBase, sample_id: 'EXT-\udfff' },
        { ...edgeBase, sample_id: 'EXT-MOVE-LONG', movement: '🚶'.repeat(33) },
        { ...edgeBase, sample_id: 'EXT-NULL-FLAG', heart_rate_valid: null },
      ];
      const edges = await batchE({ profile_id: pA, device_id: dE, measurements: edgeItems });
      assert.equal(edges.status, 200, JSON.stringify(edges.json));
      assert.deepEqual(edges.json.data.results.map(x => x.status), ['saved', 'saved', 'failed', 'failed', 'failed', 'failed']);
      const edgeDup = await batchE({ profile_id: pA, device_id: dE, measurements: edgeItems.slice(0, 2) });
      assert.equal(edgeDup.json.data.duplicate_count, 2);
      const crossDup = await batchE({ profile_id: pA, device_id: dE, measurements: [{
        ...edgeBase, sample_id: 'EXT-LEGACY', measured_at: t3, activity_code: 'slow_walk', config_version: 1,
        heart_rate: 78, spo2: 98, gsr_change: 12, fall_detected: 0, impact_g: 1.25,
        gsr_raw: 1500, stress_index: 22.5, movement: 'walk', wear_detected: 1,
      }] });
      assert.equal(crossDup.json.data.duplicate_count, 1, JSON.stringify(crossDup.json));
      const [[edgeRow]] = await pool.execute('SELECT impact_g, stress_index, movement FROM measurements WHERE device_id = ? AND sample_id = ?', [dE, 'EXT-MAX']);
      assert.equal(Number(edgeRow.impact_g), 1000);
      assert.equal(Number(edgeRow.stress_index), 1000);
      assert.equal(edgeRow.movement, '🚶'.repeat(32));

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

    await check('Profil bazlı okuma ve izinler: izolasyon, aktarım geçmişi, eski uçlar, iptal ve silme', async () => {
      const U = await register('Profil Kapsam', 'scope@example.com');
      const V = await register('Profil Takip', 'scope-view@example.com', 'follower');
      const X = await register('Yabancı', 'scope-other@example.com');
      const prof = async name => (await api('/profiles', { method: 'POST', token: U.token, body: { first_name: name, last_name: 'K' } })).json.data.profile.id;
      const a = await prof('A'), b = await prof('B');
      const d = (await api(`/profiles/${a}/devices`, { method: 'POST', token: U.token, body: { device_code: 'SCOPE-D', name: 'Scope' } })).json.data.device.id;
      const write = async (p, sid, hr, ts) => {
        const r = await api('/measurements/batch', { method: 'POST', token: U.token, body: { profile_id: p, device_id: d, measurements: [{ sample_id: sid, measured_at: ts, heart_rate: hr, spo2: 98, gsr_change: 10, fall_candidate: 0, level: 0 }] } });
        assert.equal(r.json.data.saved_count, 1, JSON.stringify(r.json));
      };
      await write(a, 'SCOPE-A', 70, iso(-3000));
      const eventA = await api(`/me/devices/${d}/events`, { method: 'POST', token: U.token, body: { event_key: 'SCOPE-EA', event_type: 'manual_sos', detected_at: iso(), activity_code: 'rest' } });
      assert.equal(eventA.status, 201);
      await api(`/devices/${d}/transfer`, { method: 'PUT', token: U.token, body: { action: 'move', target_profile_id: b } });
      await write(b, 'SCOPE-B', 110, iso(-1000));
      const eventB = await api(`/me/devices/${d}/events`, { method: 'POST', token: U.token, body: { event_key: 'SCOPE-EB', event_type: 'manual_sos', detected_at: iso(), activity_code: 'rest' } });
      assert.equal(eventB.status, 201, 'başka profildeki açık olay birleştirilmez');
      assert.equal((await api('/me/access', { method: 'POST', token: U.token, body: { viewer_id: V.id } })).status, 422, 'çok profilde profile_id zorunlu');
      assert.equal((await api(`/profiles/${a}/access`, { method: 'POST', token: X.token, body: { viewer_id: V.id } })).status, 404);
      assert.equal((await api(`/profiles/${a}/access`, { method: 'POST', token: U.token, body: { viewer_id: [V.id] } })).status, 422);
      const invite = await api(`/profiles/${a}/access`, { method: 'POST', token: U.token, body: { viewer_id: V.id } });
      assert.equal(invite.status, 201, JSON.stringify(invite.json));
      assert.equal(invite.json.data.profile_id, a);
      assert.equal((await api(`/profiles/${a}`, { token: V.token })).status, 404, 'bekleyen izin okunamaz');
      await api(`/me/access/${invite.json.data.id}`, { method: 'PUT', token: V.token, body: { action: 'accept' } });
      const photoBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
      const photoBody = new FormData(); photoBody.append('photo', new Blob([photoBytes], { type: 'image/png' }), 'a.png');
      assert.equal((await fetch(`${baseUrl}/profiles/${a}/photo`, { method: 'PUT', headers: { Authorization: `Bearer ${U.token}` }, body: photoBody })).status, 200);
      const sharedPhoto = await fetch(`${baseUrl}/profiles/${a}/photo`, { headers: { Authorization: `Bearer ${V.token}` } });
      assert.equal(sharedPhoto.status, 200);
      assert.deepEqual(Buffer.from(await sharedPhoto.arrayBuffer()), photoBytes);
      const c = await prof('Yeni');
      assert.deepEqual((await api('/profiles', { token: V.token })).json.data.profiles.map(p => p.id), [a]);
      for (const suffix of ['', '/measurements/latest', '/measurements', '/summary', '/photo']) {
        assert.equal((await api(`/profiles/${b}${suffix}`, { token: V.token })).status, 404, suffix);
        assert.equal((await api(`/profiles/${c}${suffix}`, { token: V.token })).status, 404, 'yeni profil otomatik açılmaz');
      }
      const latest = await api(`/profiles/${a}/measurements/latest`, { token: V.token });
      assert.equal(latest.json.data.measurement.sample_id, 'SCOPE-A');
      assert.equal(latest.json.data.last_valid.heart_rate_bpm.value, 70);
      const oldLatest = await api(`/users/${U.id}/measurements/latest`, { token: V.token });
      assert.equal(oldLatest.json.data.measurement.sample_id, 'SCOPE-A');
      const sum = (await api(`/users/${U.id}/summary`, { token: V.token })).json.data;
      assert.equal(sum.latest_measurement.heart_rate_bpm, 70);
      assert.equal(sum.device, null, 'izin verilmeyen güncel profilin cihazı gizlenir');
      assert.equal(sum.active_event_count, 1);
      const events = (await api(`/users/${U.id}/events`, { token: V.token })).json.data.events;
      assert.deepEqual(events.map(e => e.id), [eventA.json.data.event.id]);
      const history = await api(`/profiles/${a}/measurements?page=1&limit=1`, { token: V.token });
      assert.equal(history.json.data.pagination.total, 1);
      assert.equal(history.json.data.measurements[0].profile_id, a);
      const filtered = await api(`/profiles/${a}/measurements?start_date=${encodeURIComponent(iso(1000))}`, { token: V.token });
      assert.equal(filtered.json.data.pagination.total, 0);
      assert.equal((await api(`/profiles/${a}/measurements?start_date=oops`, { token: V.token })).status, 400);
      assert.equal((await api(`/profiles/${a}/measurements?start_date=2030-01-02&end_date=2020-01-01`, { token: V.token })).status, 400);
      assert.equal((await api(`/profiles/${a}`, { method: 'PUT', token: V.token, body: { first_name: 'X', last_name: 'X', description: null } })).status, 403);
      assert.equal((await api(`/profiles/${a}`, { method: 'DELETE', token: V.token })).status, 403);
      const inviteB = await api('/me/access', { method: 'POST', token: U.token, body: { viewer_id: V.id, profile_id: b } });
      assert.equal(inviteB.status, 201);
      await api(`/me/access/${inviteB.json.data.id}`, { method: 'PUT', token: V.token, body: { action: 'accept' } });
      const union = await api(`/users/${U.id}/measurements`, { token: V.token });
      assert.equal(union.json.data.pagination.total, 2);
      await api(`/me/access/${invite.json.data.id}`, { method: 'DELETE', token: U.token });
      assert.equal((await api(`/profiles/${a}/summary`, { token: V.token })).status, 404);
      assert.equal((await fetch(`${baseUrl}/profiles/${a}/photo`, { headers: { Authorization: `Bearer ${V.token}` } })).status, 404);
      assert.deepEqual((await api(`/users/${U.id}/measurements`, { token: V.token })).json.data.measurements.map(m => m.sample_id), ['SCOPE-B']);
      await api(`/profiles/${b}`, { method: 'DELETE', token: U.token });
      assert.equal((await api(`/users/${U.id}/summary`, { token: V.token })).status, 403);
      assert.deepEqual((await api('/profiles', { token: V.token })).json.data.profiles, []);
      const ownHistory = await api('/me/measurements', { token: U.token });
      assert.equal(ownHistory.json.data.pagination.total, 2, 'sahibin eski hesap ucu silinmiş profil geçmişini korur');
      assert.equal((await api(`/profiles/${b}/summary`, { token: U.token })).status, 404);
      const raceInvite = await api(`/profiles/${c}/access`, { method: 'POST', token: U.token, body: { viewer_id: V.id } });
      const [raceAccept, raceDelete] = await Promise.all([
        api(`/me/access/${raceInvite.json.data.id}`, { method: 'PUT', token: V.token, body: { action: 'accept' } }),
        api(`/profiles/${c}`, { method: 'DELETE', token: U.token }),
      ]);
      assert.equal(raceDelete.status, 200, JSON.stringify(raceDelete.json));
      assert.ok([200,409].includes(raceAccept.status), JSON.stringify(raceAccept.json));
      const [[racePerm]] = await pool.execute('SELECT status FROM access_permissions WHERE id = ?', [raceInvite.json.data.id]);
      assert.equal(racePerm.status, 'revoked', 'eşzamanlı kabul/silme sonunda izin kapalıdır');
      assert.equal((await api(`/profiles/${c}/summary`, { token: V.token })).status, 404);
      const [dormant] = await pool.execute("INSERT INTO access_permissions (owner_id, viewer_id, profile_id, status) VALUES (?, ?, NULL, 'pending')", [U.id, V.id]);
      assert.equal((await api(`/me/access/${dormant.insertId}`, { method: 'PUT', token: V.token, body: { action: 'accept' } })).status, 409, 'profilsiz eski davet kabul edilip yetki açamaz');
      assert.equal((await api(`/me/access/${dormant.insertId}`, { method: 'PUT', token: V.token, body: { action: 'reject' } })).json.data.status, 'rejected', 'profilsiz eski davet reddedilebilir');

    });

    await check('Profil eşikleri ve CFG senkronizasyonu: izolasyon, sürüm, tekrar/taşıma ve ölçüm değerlendirmesi', async () => {
      const U = await register('Ayar Sahibi','config@example.com');
      const V = await register('Ayar Takipçi','config-view@example.com','follower');
      const X = await register('Ayar Yabancı','config-other@example.com');
      const prof = async name => (await api('/profiles',{method:'POST',token:U.token,body:{first_name:name,last_name:'C'}})).json.data.profile.id;
      const a = await prof('A'), b = await prof('B');
      const d = (await api(`/profiles/${a}/devices`,{method:'POST',token:U.token,body:{device_code:'CONFIG-D',name:'Config'}})).json.data.device.id;
      const get = (p,token=U.token) => api(`/profiles/${p}/thresholds`,{token});
      const put = (p,body,token=U.token) => api(`/profiles/${p}/thresholds`,{method:'PUT',token,body});
      const settings = {hr_critical_low_bpm:50,hr_warning_low_bpm:60,hr_warning_high_bpm:100,hr_critical_high_bpm:180,spo2_critical_low_percent:91,spo2_warning_low_percent:95,gsr_warning_delta_pct:10,gsr_high_delta_pct:20,is_enabled:true,activity_id:1,fall_thresholds:{freefall_threshold_mps2:3,impact_threshold_mps2:20,still_std_threshold_mps2:1.4,still_duration_ms:1000}};
      assert.equal((await get(a)).json.data.config_version,1);
      assert.equal((await get(a)).json.data.sync,null);
      assert.equal((await put(a,{hr_critical_high_bpm:180})).status,422);
      assert.equal((await put(a,{...settings,hr_critical_low_bpm:50.001,hr_warning_low_bpm:50.002})).status,422,'DB hassasiyetinde eşitlenen nabız eşikleri reddedilir');
      assert.equal((await put(a,{...settings,fall_thresholds:{...settings.fall_thresholds,freefall_threshold_mps2:5,impact_threshold_mps2:5.00001}})).status,422);
      assert.equal((await put(a,{...settings,activity_id:9})).status,422);
      assert.equal((await put(a,{...settings,fall_thresholds:{...settings.fall_thresholds,freefall_threshold_mps2:5.5,impact_threshold_mps2:10.5}})).status,422,'firmware v4: darbe > serbest düşüş + 5');
      assert.equal((await put(a,{...settings,fall_thresholds:{...settings.fall_thresholds,still_duration_ms:10001}})).status,422);
      assert.equal((await put(a,settings,X.token)).status,404);
      assert.equal((await get(a,V.token)).status,404);
      assert.equal((await put(a,settings,V.token)).status,403);
      let changed = await put(a,settings);
      assert.equal(changed.status,200,JSON.stringify(changed.json));
      let version = changed.json.data.config_version;
      assert.equal(version,2);
      assert.equal((await get(b)).json.data.hr_critical_high_bpm,120);
      assert.equal((await get(b)).json.data.is_enabled,false);
      const c = await prof('Yeni');
      assert.equal((await get(c)).json.data.hr_critical_high_bpm,120,'yeni profil başka profilin değişen eşiklerini almaz');
      const cfg = await api(`/profiles/${a}/device-config`,{token:U.token});
      assert.equal(cfg.status,200,JSON.stringify(cfg.json));
      assert.equal(cfg.json.data.activity_id,undefined,'v1.16: paket tüm yuvaları içerir');
      assert.equal(cfg.json.data.ble_commands[0],`BEGIN,${version}`);
      assert.equal(cfg.json.data.ble_commands[1],'HR,50,60,100,180');
      assert.ok(cfg.json.data.ble_commands.includes('F1,1,3.0,20.0'),'activity_id 1 = slow_walk yuvası');
      assert.ok(cfg.json.data.ble_commands.includes('F1,255,5.5,20.0'));
      assert.equal(cfg.json.data.ble_commands.length,19);
      assert.equal((await api('/me/thresholds',{token:U.token})).status,409);
      assert.equal((await api(`/me/thresholds?profile_id=${a}`,{token:U.token})).json.data.hr_critical_high_bpm,180);
      const invite = await api(`/profiles/${a}/access`,{method:'POST',token:U.token,body:{viewer_id:V.id}});
      await api(`/me/access/${invite.json.data.id}`,{method:'PUT',token:V.token,body:{action:'accept'}});
      assert.equal((await get(a,V.token)).status,200);
      assert.equal((await api(`/users/${U.id}/thresholds`,{token:V.token})).json.data.hr_critical_high_bpm,180);
      assert.equal((await api(`/users/${U.id}/thresholds?profile_id=${b}`,{token:V.token})).status,404);
      assert.equal((await api(`/profiles/${a}/device-config`,{token:V.token})).status,403);
      const sync = (status,extra={},p=a,token=U.token) => api(`/profiles/${p}/thresholds/sync`,{method:'POST',token,body:{device_id:d,config_version:version,status,...extra}});
      const heartbeat = body => api(`/me/devices/${d}/heartbeat`,{method:'POST',token:U.token,body});
      assert.equal((await heartbeat({applied_config_version:version,active_activity_code:'slow_walk'})).json.data.config_up_to_date,false);
      assert.equal((await heartbeat({})).json.data.applied_config_version,null);
      assert.equal((await sync('CFG_OK',{sync_id:'a'.repeat(32)})).status,409);
      assert.equal((await sync('CFG_OK')).status,422);
      assert.equal((await sync('CFG_READY',{config_version:4294967296})).status,422);
      assert.equal((await sync('CFG_READY',{},a,V.token)).status,403);
      assert.equal((await sync('CFG_READY',{config_version:1})).status,409);
      assert.equal((await sync('CFG_READY',{config_version:1},b)).status,409);
      const ready1 = await sync('CFG_READY');
      assert.equal(ready1.status,200,JSON.stringify(ready1.json));
      assert.equal(ready1.json.data.config_up_to_date,false);
      const oldToken = ready1.json.data.sync.sync_id;
      const ready2 = await sync('CFG_READY');
      const token2 = ready2.json.data.sync.sync_id;
      assert.notEqual(token2,oldToken);
      assert.equal((await sync('CFG_OK',{sync_id:oldToken})).status,409);
      const failed = await sync('CFG_ERR',{sync_id:token2});
      assert.equal(failed.json.data.config_up_to_date,false);
      assert.equal((await sync('CFG_ERR',{sync_id:token2})).status,200);
      assert.equal((await sync('CFG_OK',{sync_id:token2})).status,409);
      const ready3 = await sync('CFG_READY');
      const token3 = ready3.json.data.sync.sync_id;
      const ok = await sync('CFG_OK',{sync_id:token3});
      assert.equal(ok.json.data.config_up_to_date,true,JSON.stringify(ok.json));
      assert.equal((await sync('CFG_OK',{sync_id:token3})).json.data.config_up_to_date,true);
      assert.equal((await sync('CFG_ERR',{sync_id:token3})).status,409);
      assert.equal((await get(a)).json.data.config_up_to_date,true);
      assert.equal((await heartbeat({applied_config_version:999})).json.data.applied_config_version,version,'heartbeat onaylı sürümü ezemez');
      assert.equal((await heartbeat({active_activity_code:'rest'})).json.data.config_up_to_date,true,'v1.16: algılanan aktivite ayar onayını bozmaz');
      assert.equal((await heartbeat({active_activity_code:null})).json.data.config_up_to_date,true);
      assert.equal((await sync('CFG_OK',{sync_id:token3})).json.data.config_up_to_date,true,'aynı sonucun tekrarı idempotent');
      const restoreReady = await sync('CFG_READY');
      assert.equal((await sync('CFG_OK',{sync_id:restoreReady.json.data.sync.sync_id})).json.data.config_up_to_date,true);
      const updates = await Promise.all([put(a,settings),put(a,settings)]);
      assert.deepEqual(updates.map(r=>r.json.data.config_version).sort((x,y)=>x-y),[3,4]);
      version = 4;
      assert.equal((await get(a)).json.data.sync,null);
      assert.equal((await heartbeat({})).json.data.config_up_to_date,false);
      assert.equal((await sync('CFG_OK',{sync_id:token3})).status,409,'eski deneme yeni sürüm için kullanılamaz');
      const exp = await sync('CFG_READY');
      await pool.execute('UPDATE device_config_sync SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE device_id = ?',[d]);
      assert.equal((await sync('CFG_OK',{sync_id:exp.json.data.sync.sync_id})).status,409);
      const newest = await sync('CFG_READY');
      const newestId = newest.json.data.sync.sync_id;
      await api(`/devices/${d}/transfer`,{method:'PUT',token:U.token,body:{action:'move',target_profile_id:b}});
      assert.equal((await heartbeat({})).json.data.applied_config_version,null);
      await api(`/devices/${d}/transfer`,{method:'PUT',token:U.token,body:{action:'move',target_profile_id:a}});
      assert.equal((await sync('CFG_OK',{sync_id:newestId})).status,409,'gidip geri atamada eski sync geçmez');
      await pool.execute('UPDATE profile_thresholds SET config_version = 4294967295 WHERE profile_id = ?',[a]);
      assert.equal((await put(a,settings)).status,409);
      await pool.execute('UPDATE profile_thresholds SET config_version = ? WHERE profile_id = ?',[version,a]);
      const sendCrit = async (p,sid) => {
        const r = await api('/measurements/batch',{method:'POST',token:U.token,body:{profile_id:p,device_id:d,measurements:[{sample_id:sid,measured_at:iso(),heart_rate:150,spo2:98,gsr_change:10,fall_candidate:0,level:2}]}});
        assert.equal(r.json.data.saved_count,1,JSON.stringify(r.json));
      };
      await sendCrit(a,'CONFIG-CRIT-A');
      const aWarnings = (await api('/me/events',{token:U.token})).json.data.events;
      assert.equal(aWarnings.length,1,'profil A uyarı sınırı 100');
      assert.equal(aWarnings[0].severity,'warning','kritik sınırı 180 olduğundan kritik değildir');
      assert.equal((await put(b,{...settings,hr_critical_high_bpm:120})).status,200);
      await api(`/devices/${d}/transfer`,{method:'PUT',token:U.token,body:{action:'move',target_profile_id:b}});
      await sendCrit(b,'CONFIG-CRIT-B');
      const events = (await api('/me/events',{token:U.token})).json.data.events;
      assert.equal(events.length,2);
      assert.equal(events.filter(e=>e.severity==='critical').length,1);
      assert.equal(events[0].event_type,'high_heart_rate');
      const readyB = await sync('CFG_READY',{config_version:2},b);
      assert.equal(readyB.status,200,JSON.stringify(readyB.json));
      const syncB = readyB.json.data.sync.sync_id;
      await api(`/profiles/${b}/devices/${d}`,{method:'DELETE',token:U.token});
      assert.equal((await sync('CFG_OK',{config_version:2,sync_id:syncB},b)).status,409);
      await api(`/profiles/${b}/devices`,{method:'POST',token:U.token,body:{device_id:d}});
      assert.equal((await sync('CFG_OK',{config_version:2,sync_id:syncB},b)).status,409);
      await api(`/profiles/${b}`,{method:'DELETE',token:U.token});
      assert.equal((await get(b)).status,404);
      await api(`/me/access/${invite.json.data.id}`,{method:'DELETE',token:U.token});
      assert.equal((await get(a,V.token)).status,404);
      assert.equal((await put(a,{...settings,activity_id:2,fall_thresholds:{...settings.fall_thresholds,impact_threshold_mps2:22}})).status,200);
      assert.equal((await api(`/me/fall-thresholds/slow_walk?profile_id=${a}`,{token:U.token})).json.data.impact_threshold_mps2,20,'diğer aktivite eşikleri korunur');
      assert.equal((await api(`/me/fall-thresholds?profile_id=${a}`,{token:U.token})).json.data.fall_thresholds.length,10);
      await pool.execute('UPDATE profile_thresholds SET hr_critical_low_bpm = NULL,is_enabled = FALSE WHERE profile_id = ?',[a]);
      assert.equal((await get(a)).json.data.hr_critical_low_bpm,null,'bilinmeyen eşik uydurulmaz');
      assert.equal((await api(`/profiles/${a}/device-config`,{token:U.token})).status,409,'eksik eşik BLE komutuna çevrilmez');
      assert.equal((await put(a,settings)).status,200);
    });

    await check('Olay dönemleri, önem yükselmesi, deadline, filtreler, yetki ve kalıcı tekrar anahtarları', async () => {
      const U = await register('Olay Sahibi','episode@example.com');
      const V = await register('Olay Takipçi','episode-view@example.com','follower');
      const X = await register('Olay Yabancı','episode-other@example.com');
      const prof = async name => (await api('/profiles',{method:'POST',token:U.token,body:{first_name:name,last_name:'E'}})).json.data.profile.id;
      const a = await prof('A'), b = await prof('B');
      const d = (await api(`/profiles/${a}/devices`,{method:'POST',token:U.token,body:{device_code:'EPISODE-D',name:'Episode'}})).json.data.device.id;
      const config = {hr_critical_low_bpm:50,hr_warning_low_bpm:60,hr_warning_high_bpm:100,hr_critical_high_bpm:120,spo2_critical_low_percent:91,spo2_warning_low_percent:95,gsr_warning_delta_pct:10,gsr_high_delta_pct:20,is_enabled:true,activity_id:0,fall_thresholds:{freefall_threshold_mps2:3,impact_threshold_mps2:18,still_std_threshold_mps2:1.4,still_duration_ms:1000}};
      assert.equal((await api(`/profiles/${a}/thresholds`,{method:'PUT',token:U.token,body:config})).status,200);
      const base = Date.now()-120000;
      let seq = 0, clock = 0;
      const time = () => new Date(base+(++clock)*1000).toISOString();
      const write = async (overrides={},profile=a) => {
        const m = {sample_id:`EPISODE-M-${++seq}`,measured_at:time(),heart_rate:78,spo2:98,gsr_change:5,fall_candidate:0,fall_detected:false,level:0,activity_code:'rest',...overrides};
        const r = await api('/measurements/batch',{method:'POST',token:U.token,body:{profile_id:profile,device_id:d,measurements:[m]}});
        assert.equal(r.status,200,JSON.stringify(r.json)); assert.equal(r.json.data.saved_count,1,JSON.stringify(r.json));
        return {...m,id:r.json.data.results[0].measurement_id};
      };
      const list = async suffix => {
        const r = await api(`/profiles/${a}/events${suffix || ''}`,{token:U.token}); assert.equal(r.status,200,JSON.stringify(r.json)); return r.json.data;
      };
      const detail = async (id,token=U.token) => api(`/events/${id}`,{token});
      const close = (id,action='cancel',token=U.token,extra={}) => api(`/me/events/${id}`,{method:'PUT',token,body:{action,...extra}});
      const phone = body => api(`/me/devices/${d}/events`,{method:'POST',token:U.token,body});
      await write({level:2});
      assert.equal((await list()).pagination.total,0,'level tek başına olay üretemez');
      const first = await write({heart_rate:110,level:1});
      const warning = (await list()).events[0];
      assert.equal(warning.severity,'warning'); assert.equal(warning.profile_id,a);
      assert.equal(warning.deadline_at,null); assert.equal(warning.countdown_seconds,0);
      assert.ok(warning.description); assert.equal(warning.measurement_id,first.id);
      const [[{n:warningNotifications}]] = await pool.execute('SELECT COUNT(*) n FROM notifications WHERE event_id = ?',[warning.id]);
      assert.equal(Number(warningNotifications),0,'uyarı bildirim üretmez');
      await write({heart_rate:null,level:2});
      assert.equal((await detail(warning.id)).json.data.event.condition_cleared_at,null,'null sensör normal sayılmaz');
      await write({heart_rate:145,level:2});
      const critical = (await detail(warning.id)).json.data.event;
      assert.equal(critical.id,warning.id); assert.equal(critical.severity,'critical'); assert.ok(critical.deadline_at);
      assert.equal(critical.measurement_id,first.id,'ilk tetikleyen ölçüm bağı korunur');
      assert.ok(critical.last_detected_at > warning.last_detected_at);
      await write({heart_rate:146,level:2});
      assert.equal((await detail(critical.id)).json.data.event.deadline_at,critical.deadline_at,'paket timerı uzatmaz');
      assert.equal((await list()).pagination.total,1);
      const [[{n:countdownNotifications}]] = await pool.execute("SELECT COUNT(*) n FROM notifications WHERE event_id = ? AND delivery_stage = 'countdown'",[critical.id]);
      assert.equal(Number(countdownNotifications),1);
      assert.equal((await close(critical.id)).status,200);
      await write({heart_rate:148,level:2});
      assert.equal((await list()).pagination.total,1,'kapatılmış kritik koşul sürerken yeni alarm açılmaz');
      assert.equal((await detail(critical.id)).json.data.event.status,'cancelled');
      const normal = await write();
      assert.ok((await detail(critical.id)).json.data.event.condition_cleared_at);
      await write({heart_rate:149,level:2,measured_at:new Date(new Date(normal.measured_at).getTime()-500).toISOString()});
      assert.equal((await list()).pagination.total,1,'sırasız eski paket koşulu diriltmez');
      await write({heart_rate:150,level:2});
      const next = (await list()).events[0];
      assert.notEqual(next.id,critical.id,'iyileşme sonrası yeni dönem yeni olaydır');
      assert.equal((await api(`/events/${next.id}`)).status,401);
      assert.equal((await detail('bad')).status,400);
      assert.equal((await detail(next.id,X.token)).status,404);
      assert.equal((await detail(next.id,V.token)).status,404);
      const invite = await api(`/profiles/${a}/access`,{method:'POST',token:U.token,body:{viewer_id:V.id}});
      await api(`/me/access/${invite.json.data.id}`,{method:'PUT',token:V.token,body:{action:'accept'}});
      assert.equal((await detail(next.id,V.token)).status,200);
      assert.equal((await close(next.id,'cancel',V.token)).status,403);
      assert.equal((await close(next.id,'cancel',X.token)).status,404);
      const filtered = await list('?event_type=high_heart_rate&severity=critical&status=pending&page=1&limit=1');
      assert.equal(filtered.pagination.total,1); assert.equal(filtered.events[0].id,next.id);
      for (const q of ['event_type=nope','status=nope','severity=nope','event_type[]=fall','start_date[]=2026-01-01','start_date=2026-02-30','start_date=0999-01-01','start_date=2026-12-03T24:00:00Z','start_date=2030-01-01&end_date=2020-01-01','page='+ '9'.repeat(300)]) {
        assert.equal((await api(`/profiles/${a}/events?${q}`,{token:U.token})).status,400,q);
      }
      assert.equal((await list('?start_date=2030-01-01')).pagination.total,0);
      assert.equal((await api(`/profiles/${b}/events`,{token:V.token})).status,404);
      await pool.execute('UPDATE events SET created_at = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE,deadline_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE id = ?',[next.id]);
      assert.equal((await close(next.id)).status,409,'worker çalışmasa bile deadline sonrası cancel yok');
      assert.equal((await close(next.id,'resolve')).status,409,'resolve ile deadline denetimi aşılamaz');
      assert.equal((await api('/me/contacts',{method:'POST',token:U.token,body:{full_name:'İzinli Takipçi',linked_user_id:V.id,priority:1}})).status,201);
      await Promise.all([processExpiredPendingEvents(),processExpiredPendingEvents()]);
      assert.equal((await detail(next.id)).json.data.event.status,'escalated');
      const [[{n:emergencies}]] = await pool.execute("SELECT COUNT(*) n FROM notifications WHERE event_id = ? AND delivery_stage = 'emergency'",[next.id]);
      assert.equal(Number(emergencies),2,'paralel worker alıcı bildirimini çoğaltmaz');
      assert.equal((await close(next.id,'resolve')).status,200);
      await write({heart_rate:150,level:2});
      assert.equal((await list()).pagination.total,2,'çözme tek başına fizyolojik iyileşme değildir');
      await write();
      // Uyarı kapatılmış olsa bile gerçekten kritikleşirse aynı kimlikte alarm açılır.
      await write({heart_rate:110,level:1});
      const closedWarning = (await list()).events[0];
      assert.equal((await close(closedWarning.id)).status,200);
      await write({heart_rate:145,level:2});
      assert.equal((await detail(closedWarning.id)).json.data.event.status,'pending');
      assert.equal((await detail(closedWarning.id)).json.data.event.severity,'critical');
      await write();
      const fallSample = await write({fall_candidate:1});
      assert.equal((await list('?event_type=fall')).pagination.total,0,'v1.16: fall_candidate yalnızca saklanır, olay açmaz');
      const fallBody = {event_key:'EPISODE-FALL-1',event_type:'fall',detected_at:time(),activity_code:'rest',measurement_sample_id:fallSample.sample_id,description:'Telefon düşme tespiti'};
      const promoted = await phone(fallBody);
      assert.equal(promoted.status,201,JSON.stringify(promoted.json));
      const fallWarning = promoted.json.data.event;
      assert.equal(fallWarning.severity,'critical'); assert.ok(fallWarning.deadline_at);
      assert.equal(promoted.json.data.event.description,'Telefon düşme tespiti');
      await write({fall_candidate:1});
      assert.equal((await list('?event_type=fall')).pagination.total,1,'E,FALL ile aynı anda gelen aday bayrağı ikinci olay açmaz');
      const aliasBody = {...fallBody,event_key:'EPISODE-FALL-2'};
      assert.equal((await phone(aliasBody)).json.data.event.id,fallWarning.id);
      assert.equal((await phone({...fallBody,description:'Farklı veri'})).status,409);
      assert.equal((await phone({...fallBody,event_key:'srv-prohibited'})).status,422);
      assert.equal((await phone({...fallBody,event_key:'EPISODE-LONG-DESC',description:'a'.repeat(501)})).status,422);
      assert.equal((await close(fallWarning.id,'cancel',U.token,{resolution_reason:'a'.repeat(256)})).status,422);
      await write();
      assert.equal((await phone(aliasBody)).json.data.event.id,fallWarning.id,'birleşen anahtar normalleşme sonrasında da eski olayı döndürür');
      await write({fall_candidate:1,fall_detected:true,level:0});
      const fallNext = (await list('?event_type=fall')).events[0];
      assert.notEqual(fallNext.id,fallWarning.id); assert.equal(fallNext.severity,'critical');
      assert.equal((await close(fallWarning.id)).status,200);
      // Unicode öneki sunucu anahtarıyla aynı sayılmamalı.
      const unicodeKey = 'śrv-UNICODE-fall';
      const unicodePhone = await phone({event_key:unicodeKey,event_type:'manual_sos',detected_at:time(),activity_code:'rest'});
      assert.equal(unicodePhone.status,201,JSON.stringify(unicodePhone.json));
      await write({sample_id:'UNICODE',fall_candidate:1,fall_detected:true});
      const [[unicodeAlias]] = await pool.execute("SELECT event_id FROM event_ingestions WHERE device_id = ? AND event_key = 'srv-UNICODE-fall'",[d]);
      assert.notEqual(String(unicodeAlias.event_id),unicodePhone.json.data.event.id);
      assert.equal((await detail(String(unicodeAlias.event_id))).json.data.event.event_type,'fall');
      // Önceki sürümden kalmış tam srv- anahtarı da yeni sunucu alarmını yutamaz.
      const [poison] = await pool.execute(`INSERT INTO events (user_id,device_id,profile_id,event_key,event_type,status,severity,detected_at,last_detected_at,countdown_seconds,deadline_at)
        VALUES (?,?,?,'srv-LEGACY-COLLISION-fall','manual_sos','escalated','critical',UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),0,UTC_TIMESTAMP(3))`,[U.id,d,a]);
      await pool.execute("INSERT INTO event_ingestions (device_id,user_id,event_key,event_id,source) VALUES (?,?,'srv-LEGACY-COLLISION-fall',?,'legacy')",[d,U.id,poison.insertId]);
      await write({sample_id:'LEGACY-COLLISION',fall_candidate:1,fall_detected:true});
      const [[{n:fallbackAliases}]] = await pool.execute("SELECT COUNT(*) n FROM event_ingestions WHERE device_id = ? AND event_id = ? AND source = 'server'",[d,fallNext.id]);
      assert.ok(Number(fallbackAliases)>=2);
      await api(`/devices/${d}/transfer`,{method:'PUT',token:U.token,body:{action:'move',target_profile_id:b}});
      assert.equal((await phone({...fallBody,event_key:'EPISODE-WRONG-PROFILE',detected_at:time()})).status,409);
      assert.equal((await phone({...fallBody,event_key:'EPISODE-NO-MEASUREMENT',measurement_sample_id:'not-found',detected_at:time()})).status,422);
      assert.equal((await phone(aliasBody)).json.data.event.id,fallWarning.id,'aynı telefon isteği taşıma sonrasında da eski olayı döndürür');
      const sosBody = {event_key:'EPISODE-SOS-1',event_type:'manual_sos',detected_at:time(),activity_code:'rest'};
      const sos = await phone(sosBody); assert.equal(sos.status,201); assert.equal(sos.json.data.event.status,'escalated');
      const sosAlias = {...sosBody,event_key:'EPISODE-SOS-2',detected_at:time()};
      assert.equal((await phone(sosAlias)).json.data.event.id,sos.json.data.event.id);
      const oldSos = await phone({...sosBody,event_key:'EPISODE-SOS-OLD-TIME'});
      assert.equal(oldSos.json.data.event.id,sos.json.data.event.id);
      assert.equal(oldSos.json.data.event.last_detected_at,sosAlias.detected_at,'eski SOS tekrarı son gözlem zamanını geri alamaz');
      assert.equal((await close(sos.json.data.event.id,'resolve')).status,200);
      const newSos = await phone({...sosBody,event_key:'EPISODE-SOS-3',detected_at:time()});
      assert.equal(newSos.status,201); assert.notEqual(newSos.json.data.event.id,sos.json.data.event.id);
      assert.equal((await phone(sosAlias)).json.data.event.id,sos.json.data.event.id);
      assert.equal((await detail(newSos.json.data.event.id,V.token)).status,404);
      const followerEvents = await api(`/users/${U.id}/events`,{token:V.token});
      assert.ok(followerEvents.json.data.events.every(e=>e.profile_id===a),'eski uç başka profili sızdırmaz');
      const future = Date.now();
      assert.equal((await api(`/profiles/${b}/thresholds`,{method:'PUT',token:U.token,body:config})).status,200);
      await write({sample_id:'FUTURE-WARN',measured_at:new Date(future+120000).toISOString(),heart_rate:110,level:1},b);
      const bFall = (await api(`/profiles/${b}/events?event_type=high_heart_rate`,{token:U.token})).json.data.events[0];
      await write({sample_id:'FUTURE-OLDER-NORMAL',measured_at:new Date(future+60000).toISOString()},b);
      assert.equal((await detail(bFall.id)).json.data.event.condition_cleared_at,null,'farklı gelecek örnekleri kırpılıp eski normal kritik koşulu silemez');
      await write({sample_id:'FUTURE-CRIT',measured_at:new Date(future+180000).toISOString(),heart_rate:145,level:2},b);
      assert.equal((await detail(bFall.id)).json.data.event.severity,'critical');
      assert.equal((await api(`/profiles/${b}/events?event_type=high_heart_rate`,{token:U.token})).json.data.pagination.total,1);
      await api(`/profiles/${a}`,{method:'DELETE',token:U.token});
      assert.equal((await detail(next.id,V.token)).status,404);
      assert.equal((await detail(next.id)).status,200,'sahip silinmiş profil olay geçmişini korur');
    });

    await check('Takip ilişkileri: çoklu profil/kişi, yol uyumu, canlı okuma ve tüm okumalarda anında iptal', async () => {
      const A = await register('Erişim Sahibi A','access-a@example.com');
      const B = await register('Erişim Sahibi B','access-b@example.com');
      const F = await register('Takipçi F','access-f@example.com','follower');
      const V = await register('Takipçi V','access-v@example.com','follower');
      const profile = async (u,name) => (await api('/profiles',{method:'POST',token:u.token,body:{first_name:name,last_name:'Access'}})).json.data.profile.id;
      const a1=await profile(A,'A1'),a2=await profile(A,'A2'),a3=await profile(A,'Paylaşılmayan'),b1=await profile(B,'B1');
      const device = async (u,p,code) => (await api(`/profiles/${p}/devices`,{method:'POST',token:u.token,body:{device_code:code,name:code}})).json.data.device.id;
      const d1=await device(A,a1,'ACCESS-A1'),d2=await device(A,a2,'ACCESS-A2'),db=await device(B,b1,'ACCESS-B1');
      let tick=0;const base=Date.now()-10000;
      const write = async(u,p,d,hr) => {
        const sid=`ACCESS-M-${++tick}`;
        const r=await api('/measurements/batch',{method:'POST',token:u.token,body:{profile_id:p,device_id:d,measurements:[{sample_id:sid,measured_at:new Date(base+tick*1000).toISOString(),heart_rate:hr,spo2:98,gsr_change:5,fall_candidate:0,level:0}]}});
        assert.equal(r.json.data.saved_count,1,JSON.stringify(r.json));return sid;
      };
      await write(A,a1,d1,70);const a2sid=await write(A,a2,d2,90);await write(B,b1,db,80);
      const invite = body => api(`/users/${A.id}/access`,{method:'POST',token:A.token,body});
      for (const body of [{viewer_id:F.id,profile_ids:[]},{viewer_id:F.id,profile_ids:[a1,a1]},{viewer_id:F.id,profile_ids:[[a1]]},{viewer_id:F.id,profile_id:a1,profile_ids:[a1]},{viewer_id:F.id,profile_ids:null},{viewer_id:[F.id],profile_ids:[a1]}]) {
        assert.equal((await invite(body)).status,422,JSON.stringify(body));
      }
      assert.equal((await invite({viewer_id:V.id,profile_ids:[a3,b1]})).status,404);
      const [[{n:partial}]]=await pool.execute('SELECT COUNT(*) n FROM access_permissions WHERE owner_id = ? AND viewer_id = ?',[A.id,V.id]);assert.equal(Number(partial),0,'geçersiz seçim kısmi davet bırakmaz');
      assert.equal((await api(`/users/${B.id}/access`,{method:'POST',token:A.token,body:{viewer_id:F.id,profile_ids:[b1]}})).status,404);
      assert.equal((await api('/users/bad/access',{method:'POST',token:A.token,body:{viewer_id:F.id,profile_ids:[a1]}})).status,400);
      assert.equal((await api(`/users/${A.id}/access`,{method:'POST',token:F.token,body:{viewer_id:V.id,profile_ids:[a1]}})).status,403);
      assert.equal((await api(`/users/${A.id}/access`,{method:'POST',body:{viewer_id:F.id,profile_ids:[a1]}})).status,401);
      const batch=await invite({viewer_id:F.id,profile_ids:[a1,a2]});assert.equal(batch.status,201,JSON.stringify(batch.json));
      assert.equal(batch.json.data.created_count,2);const [pa1,pa2]=batch.json.data.permissions;
      assert.deepEqual(batch.json.data.permissions.map(p=>p.profile_id),[a1,a2]);
      assert.equal((await invite({viewer_id:F.id,profile_ids:[a1,a2]})).status,200,'bekleyen toplu istek tekrar gönderilebilir');
      assert.equal((await api(`/profiles/${a1}/measurements/latest`,{token:F.token})).status,404);
      assert.equal((await api(`/users/${A.id}/measurements/latest`,{token:F.token})).status,403);
      for(const actor of [A,B,V]) for(const action of ['accept','reject']) {
        assert.equal((await api(`/access/${pa1.id}`,{method:'PUT',token:actor.token,body:{action}})).status,403,'yalnız davet alıcısı yanıtlar');
      }
      const accepted=await api(`/access/${pa1.id}`,{method:'PUT',token:F.token,body:{action:'accept'}});assert.equal(accepted.status,200);
      assert.equal((await api(`/access/${pa2.id}`,{method:'PUT',token:F.token,body:{action:'reject'}})).json.data.status,'rejected');
      const reissue=await invite({viewer_id:F.id,profile_ids:[a1,a2]});assert.equal(reissue.status,201);
      assert.equal(reissue.json.data.unchanged_count,1);assert.equal(reissue.json.data.reissued_count,1);
      assert.equal(reissue.json.data.permissions[0].accepted_at,accepted.json.data.accepted_at,'seçimde mevcut kabul yeniden onay istemez');
      assert.equal((await api(`/profiles/${a2}/measurements/latest`,{token:F.token})).status,404);
      await api(`/me/access/${pa2.id}`,{method:'PUT',token:F.token,body:{action:'accept'}});
      const repeated=await invite({viewer_id:F.id,profile_ids:[a1,a2]});assert.equal(repeated.status,200);assert.equal(repeated.json.data.unchanged_count,2);
      assert.equal((await api(`/profiles/${a3}`,{token:F.token})).status,404,'seçilmeyen profil kapalıdır');
      const pv=(await api(`/profiles/${a1}/access`,{method:'POST',token:A.token,body:{viewer_id:V.id}})).json.data;
      await api(`/access/${pv.id}`,{method:'PUT',token:V.token,body:{action:'accept'}});
      const pb=(await api('/me/access',{method:'POST',token:B.token,body:{viewer_id:F.id,profile_id:b1}})).json.data;
      await api(`/access/${pb.id}`,{method:'PUT',token:F.token,body:{action:'accept'}});
      const incoming=(await api('/me/access',{token:F.token})).json.data;
      assert.deepEqual(new Set(incoming.incoming.map(p=>p.owner_id)),new Set([A.id,B.id]));assert.equal(incoming.incoming.length,3);assert.equal(incoming.outgoing.length,0);
      assert.equal((await api('/me/access',{token:V.token})).json.data.incoming.length,1,'başkasının erişim isteği listelenmez');
      assert.equal((await api('/me/access',{token:A.token})).json.data.outgoing.length,3,'bir sahip birden fazla takipçi destekler');
      const latestSid=await write(A,a1,d1,75);
      assert.equal((await api(`/profiles/${a1}/measurements/latest`,{token:F.token})).json.data.measurement.sample_id,latestSid,'aynı JWT yeni gelen canlı veriyi okur');
      assert.equal((await api(`/profiles/${a1}/measurements`,{token:F.token})).json.data.pagination.total,2);
      assert.equal((await api(`/users/${A.id}/measurements`,{token:F.token})).json.data.pagination.total,3);
      assert.equal((await api(`/users/${B.id}/measurements`,{token:F.token})).json.data.pagination.total,1,'bir takipçi birden fazla sahibin verisini okur');
      const event=async(u,d,key)=>(await api(`/me/devices/${d}/events`,{method:'POST',token:u.token,body:{event_key:key,event_type:'manual_sos',detected_at:iso(),activity_code:'rest'}})).json.data.event;
      const ea1=await event(A,d1,'ACCESS-EA1'),ea2=await event(A,d2,'ACCESS-EA2'),eb=await event(B,db,'ACCESS-EB');
      assert.equal((await api(`/events/${ea1.id}`,{token:F.token})).status,200);
      assert.equal((await api(`/profiles/${a1}/events`,{token:F.token})).json.data.events[0].id,ea1.id);
      const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==','base64');
      const fd=new FormData();fd.append('photo',new Blob([bytes],{type:'image/png'}),'access.png');
      assert.equal((await fetch(`${baseUrl}/profiles/${a1}/photo`,{method:'PUT',headers:{Authorization:`Bearer ${A.token}`},body:fd})).status,200);
      const photo=await fetch(`${baseUrl}/profiles/${a1}/photo`,{headers:{Authorization:`Bearer ${F.token}`}});assert.equal(photo.status,200);assert.match(photo.headers.get('cache-control'),/no-store/);
      const warm=await fetch(`${baseUrl}/profiles/${a1}/measurements/latest`,{headers:{Authorization:`Bearer ${F.token}`}});assert.equal(warm.status,200);assert.match(warm.headers.get('cache-control'),/no-store/);assert.match(warm.headers.get('vary'),/Authorization/i);
      const etag=warm.headers.get('etag');
      assert.equal((await api(`/access/${pb.id}`,{method:'DELETE',token:A.token})).status,403,'başka sahibin ilişkisi iptal edilemez');
      assert.equal((await api(`/access/${pa1.id}`,{method:'DELETE',token:V.token})).status,403,'başka takipçinin ilişkisi iptal edilemez');
      assert.equal((await api(`/access/${pa1.id}`,{method:'DELETE',token:A.token})).status,200);
      // Aynı JWT; yeniden giriş/yenileme gerekmeksizin tüm profil okumaları kapanır.
      for(const suffix of ['','/measurements/latest','/measurements','/summary','/thresholds','/events','/photo']) {
        assert.equal((await api(`/profiles/${a1}${suffix}`,{token:F.token})).status,404,suffix);
      }
      assert.equal((await api(`/events/${ea1.id}`,{token:F.token})).status,404);
      const conditional=await fetch(`${baseUrl}/profiles/${a1}/measurements/latest`,{headers:{Authorization:`Bearer ${F.token}`,...(etag?{'If-None-Match':etag}:{})}});assert.equal(conditional.status,404);assert.match(conditional.headers.get('cache-control'),/no-store/);
      assert.deepEqual(new Set((await api('/profiles',{token:F.token})).json.data.profiles.map(p=>p.id)),new Set([a2,b1]));
      const union=(await api(`/users/${A.id}/measurements`,{token:F.token})).json.data;
      assert.equal(union.pagination.total,1);assert.equal(union.measurements[0].profile_id,a2);
      const live=(await api(`/users/${A.id}/measurements/latest`,{token:F.token})).json.data;assert.equal(live.measurement.sample_id,a2sid);assert.equal(live.last_valid.heart_rate_bpm.value,90);
      const summary=(await api(`/users/${A.id}/summary`,{token:F.token})).json.data;assert.equal(summary.latest_measurement.profile_id,a2);assert.equal(summary.device.id,d2);assert.equal(summary.active_event_count,1);
      assert.deepEqual((await api(`/users/${A.id}/events`,{token:F.token})).json.data.events.map(e=>e.id),[ea2.id]);
      assert.equal((await api(`/users/${A.id}/thresholds?profile_id=${a1}`,{token:F.token})).status,404);
      assert.equal((await api(`/users/${A.id}/thresholds`,{token:F.token})).status,200,'kalan izinli profil eşiği okunur');
      assert.equal((await api(`/profiles/${a1}/measurements/latest`,{token:V.token})).status,200,'diğer takipçinin ayrı izni etkilenmez');
      assert.equal((await api(`/access/${pa2.id}`,{method:'DELETE',token:F.token})).status,200,'takipçi kendi ilişkisini bırakabilir');
      for(const path of ['measurements/latest','measurements','summary','thresholds','events']) assert.equal((await api(`/users/${A.id}/${path}`,{token:F.token})).status,403,path);
      assert.equal((await api(`/events/${ea2.id}`,{token:F.token})).status,404);
      assert.equal((await api(`/profiles/${b1}/measurements/latest`,{token:F.token})).status,200,'diğer hesap izni korunur');
      await api(`/me/access/${pb.id}`,{method:'DELETE',token:F.token});
      assert.deepEqual((await api('/profiles',{token:F.token})).json.data.profiles,[]);
      assert.equal((await api(`/events/${eb.id}`,{token:F.token})).status,404);
      assert.ok((await api('/me/access',{token:F.token})).json.data.incoming.every(p=>p.status==='revoked'),'kendi izin tarihçesi görünür kalır');
      const retry=await invite({viewer_id:F.id,profile_ids:[a1]});assert.equal(retry.json.data.permissions[0].status,'pending');
      assert.equal((await api(`/profiles/${a1}`,{token:F.token})).status,404,'yeniden davet kabul edilmeden erişim açılmaz');
      const [acceptRace,revokeRace]=await Promise.all([
        api(`/access/${pa1.id}`,{method:'PUT',token:F.token,body:{action:'accept'}}),
        api(`/me/access/${pa1.id}`,{method:'DELETE',token:A.token}),
      ]);
      assert.ok([200,409].includes(acceptRace.status));assert.equal(revokeRace.status,200);
      assert.equal((await api(`/profiles/${a1}/measurements/latest`,{token:F.token})).status,404,'kabul/iptal yarışında iptal edilmiş izin geri dirilmez');
      const [[final]]=await pool.execute('SELECT status FROM access_permissions WHERE id=?',[pa1.id]);assert.equal(final.status,'revoked');
    });

    await check('Push: kategoriler, tercihler, izinli alıcı, Android/iOS sözleşmesi, retry, invalid token ve kuyruk kurtarma', async () => {
      const U=await register('Push Sahibi','push-u@example.com');
      const F=await register('Push Takipçi','push-f@example.com','follower');
      const G=await register('İzinsiz Acil Kişi','push-g@example.com','follower');
      const E=await register('Push Hata Sahibi','push-e@example.com');
      const profile=async(u,name)=>(await api('/profiles',{method:'POST',token:u.token,body:{first_name:name,last_name:'Push'}})).json.data.profile.id;
      const a=await profile(U,'A'),b=await profile(U,'B'),ep=await profile(E,'E');
      const device=async(u,p,code)=>(await api(`/profiles/${p}/devices`,{method:'POST',token:u.token,body:{device_code:code,name:code}})).json.data.device.id;
      const d=await device(U,a,'PUSH-A'),db=await device(U,b,'PUSH-B'),de=await device(E,ep,'PUSH-E');
      const invite=(await api(`/profiles/${a}/access`,{method:'POST',token:U.token,body:{viewer_id:F.id}})).json.data;
      await api(`/access/${invite.id}`,{method:'PUT',token:F.token,body:{action:'accept'}});
      await api('/me/contacts',{method:'POST',token:U.token,body:{full_name:'İzinsiz kişi',linked_user_id:G.id,priority:1}});
      const prefs=(u,body)=>api('/me/notification-preferences',{method:body?'PUT':'GET',token:u.token,...(body?{body}:{})});
      const defaults={...DEFAULT_NOTIFICATION_PREFERENCES};
      assert.equal((await api('/me/notification-preferences')).status,401);
      const initial=(await prefs(F)).json.data;assert.equal(initial.warning_enabled,false);assert.equal(initial.user_id,F.id);assert.equal(initial.updated_at,null);
      assert.equal((await prefs(F,{push_enabled:true})).status,422);
      assert.equal((await prefs(F,{...defaults,sound_enabled:'true'})).status,422);
      const scoped=(await prefs(F,{...defaults,user_id:U.id})).json.data;assert.equal(scoped.user_id,F.id);assert.equal((await prefs(U)).json.data.updated_at,null);
      const reg=async(u,installation,token,platform='android')=>{
        const r=await api('/me/push-tokens',{method:'POST',token:u.token,body:{provider:'test',platform,installation_id:installation,token}});
        assert.equal(r.status,201,JSON.stringify(r.json));assert.equal(r.json.data.token,undefined);assert.equal(r.json.data.token_hash,undefined);return r.json.data;
      };
      await reg(U,'PUSH-U-INSTALL','TEST-TOKEN-U');
      const fa=await reg(F,'PUSH-F-ANDROID','TEST-TOKEN-F-A');
      const fi=await reg(F,'PUSH-F-IOS','TEST-TOKEN-F-I','ios');
      await reg(G,'PUSH-G-INSTALL','TEST-TOKEN-G');
      let et=await reg(E,'PUSH-E-INSTALL','TEST-TOKEN-E-1');
      assert.equal((await reg(E,'PUSH-E-INSTALL','TEST-TOKEN-E-1')).token_version,et.token_version,'aynı token yeniden kaydında kuşak gereksiz artmaz');
      let key=0,lastE=null;
      const emit=async(u,dev)=>(await api(`/me/devices/${dev}/events`,{method:'POST',token:u.token,body:{event_key:`PUSH-SOS-${++key}`,event_type:'manual_sos',detected_at:iso(),activity_code:'rest'}})).json.data.event;
      const notifications=async eid=>(await pool.execute('SELECT n.*,e.profile_id FROM notifications n JOIN events e ON e.id=n.event_id WHERE n.event_id=? ORDER BY n.id',[eid]))[0];
      const freshE=async()=>{
        if(lastE)assert.equal((await api(`/me/events/${lastE}`,{method:'PUT',token:E.token,body:{action:'resolve'}})).status,200);
        const ev=await emit(E,de);lastE=ev.id;return (await notifications(ev.id))[0];
      };
      const event=await emit(U,d);const rows=await notifications(event.id);assert.equal(rows.length,2,'yalnız sahibi ve kabul edilmiş profil takipçisi');
      assert.ok(rows.every(n=>String(n.recipient_user_id)!==G.id && n.channel==='push' && n.recipient_contact_id===null));
      const nf=rows.find(n=>String(n.recipient_user_id)===F.id);
      assert.equal(nf.type,'sos');assert.equal(nf.event_type,'manual_sos');assert.equal(nf.severity,'critical');assert.equal(nf.delivery_stage,'emergency');
      await emit(U,d);assert.equal((await notifications(event.id)).length,2,'aynı açık olay/alıcı/aşama için kayıt çoğalmaz');
      const noProvider=await processQueuedPushNotifications();assert.equal(noProvider.configured,false);
      assert.equal((await pool.execute('SELECT attempt_count FROM notifications WHERE id=?',[nf.id]))[0][0].attempt_count,0,'sağlayıcı yokken gönderildi/başarısız uydurulmaz');
      const calls=[],seen=new Map();
      const transport={send:async args=>{calls.push(args);if(seen.has(args.idempotencyKey))return seen.get(args.idempotencyKey);const result={ok:true,messageId:`mock-${seen.size+1}`};seen.set(args.idempotencyKey,result);return result;}};
      const transports=new Map([['test',transport]]);
      const run=(ids,extra={})=>processQueuedPushNotifications({transports,notificationIds:ids.map(String),...extra});
      const [r1,r2]=await Promise.all([run(rows.map(n=>n.id)),run(rows.map(n=>n.id))]);
      assert.equal(r1.sent+r2.sent,3,'sahibin bir ve takipçinin iki kurulumu gönderilir');assert.equal(calls.length,3);assert.equal(seen.size,3,'idempotency anahtarı kurulumlar arasında çakışmaz');
      await run(rows.map(n=>n.id));assert.equal(calls.length,3,'sent kurulum ikinci kez gönderilmez');
      const android=calls.find(c=>c.token==='TEST-TOKEN-F-A').payload,ios=calls.find(c=>c.token==='TEST-TOKEN-F-I').payload;
      assert.equal(android.android.priority,'high');assert.equal(android.android.channel_id,'ulgen_sos_sound_vibrate','SOS ayrı kanal grubunu kullanır');assert.equal(android.android.visibility,'private');
      assert.equal(ios.ios.push_type,'alert');assert.equal(ios.ios.priority,10);assert.equal(ios.ios.category,'ULGEN_EVENT');assert.equal(ios.ios.sound,'default');
      for(const c of calls){assert.ok(Object.values(c.payload.data).every(v=>typeof v==='string'));assert.equal(c.payload.data.event_id,event.id);assert.equal(c.payload.data.route,`/events/${event.id}`);}
      const list=(await api('/me/notifications',{token:F.token})).json.data.notifications;
      const view=list.find(n=>n.id===String(nf.id));assert.equal(view.navigation.route,`/events/${event.id}`);assert.equal(view.delivery.sent_count,2);assert.equal(view.delivery.attempt_count,2);
      assert.ok(!JSON.stringify(list).includes('TEST-TOKEN-F-'));
      const quiet={...defaults,warning_enabled:true,sound_enabled:false,vibration_enabled:false};await prefs(F,quiet);
      const config={hr_critical_low_bpm:50,hr_warning_low_bpm:60,hr_warning_high_bpm:100,hr_critical_high_bpm:120,spo2_critical_low_percent:91,spo2_warning_low_percent:95,gsr_warning_delta_pct:10,gsr_high_delta_pct:20,is_enabled:true,activity_id:0,fall_thresholds:{freefall_threshold_mps2:3,impact_threshold_mps2:18,still_std_threshold_mps2:1.4,still_duration_ms:1000}};
      await api(`/profiles/${a}/thresholds`,{method:'PUT',token:U.token,body:config});
      let sampleSeq=0;const base=Date.now()-60000;
      const measure=async extra=>{
        const sid=`PUSH-M-${++sampleSeq}`;const r=await api('/measurements/batch',{method:'POST',token:U.token,body:{profile_id:a,device_id:d,measurements:[{sample_id:sid,measured_at:new Date(base+sampleSeq*1000).toISOString(),heart_rate:78,spo2:98,gsr_change:5,fall_candidate:0,level:0,activity_code:'rest',...extra}]}});assert.equal(r.json.data.saved_count,1,JSON.stringify(r.json));return sid;
      };
      await measure({heart_rate:110,level:1});
      const [[warning]]=await pool.execute("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate' ORDER BY id DESC LIMIT 1",[U.id]);
      const wr=await notifications(warning.id);assert.equal(wr.length,1,'uyarı tercihi kapalı sahibi almaz, açık takipçi alır');assert.equal(wr[0].type,'warning');assert.equal(wr[0].severity,'warning');
      const before=calls.length;await run([wr[0].id]);assert.equal(calls.length-before,2);
      for(const c of calls.slice(before)){assert.equal(c.payload.android.priority,'normal');assert.match(c.payload.android.channel_id,/warnings_silent_still/);assert.equal(c.payload.ios.priority,5);assert.equal(c.payload.ios.sound,null);assert.equal(c.payload.android.vibration_enabled,false);}
      assert.equal((await api(`/me/notifications/${wr[0].id}/read`,{method:'PUT',token:F.token})).status,200);
      assert.equal((await api(`/me/notifications/${wr[0].id}/read`,{method:'PUT',token:F.token})).status,200,'okundu idempotent');
      await prefs(F,{...quiet,fall_enabled:false});
      await measure({fall_candidate:1});const [[noFall]]=await pool.execute("SELECT COUNT(*) n FROM events WHERE user_id=? AND event_type='fall'",[U.id]);assert.equal(Number(noFall.n),0,'v1.16: düşme adayı olay/bildirim üretmez');
      await prefs(F,quiet);await measure({fall_candidate:1,fall_detected:true});const [[fall]]=await pool.execute("SELECT * FROM events WHERE user_id=? AND event_type='fall' ORDER BY id DESC LIMIT 1",[U.id]);
      const countdown=await notifications(fall.id);assert.equal(countdown.length,1);assert.equal(countdown[0].type,'fall');assert.equal(countdown[0].delivery_stage,'countdown');assert.equal(String(countdown[0].recipient_user_id),U.id);
      await pool.execute('UPDATE events SET created_at=UTC_TIMESTAMP(3)-INTERVAL 1 MINUTE,deadline_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE id=?',[fall.id]);
      await Promise.all([processExpiredPendingEvents(),processExpiredPendingEvents()]);
      const fallRows=await notifications(fall.id);assert.equal(fallRows.filter(n=>n.delivery_stage==='emergency').length,2);assert.equal(fallRows.find(n=>n.delivery_stage==='countdown').status,'cancelled');
      await measure({heart_rate:145,level:2});
      const [[critical]]=await pool.execute("SELECT * FROM events WHERE user_id=? AND event_type='high_heart_rate' ORDER BY id DESC LIMIT 1",[U.id]);assert.ok((await notifications(critical.id)).some(n=>n.type==='critical'));
      // Kanal eşleşmesi: kritik düşme ve kritik nabız alerts grubunda; tercih son eki alıcının tercihidir.
      const chanFrom=async ids=>{const s=calls.length;await run(ids);return calls.slice(s).filter(c=>c.platform==='android');};
      // (Takipçinin düşme bildirimi aşağıdaki izin iptali testinde kuyrukta kalmalı; yalnız sahibininki gönderilir.)
      const fallCh=await chanFrom(fallRows.filter(n=>n.delivery_stage==='emergency' && String(n.recipient_user_id)===U.id).map(n=>n.id));
      assert.equal(fallCh.length,1);assert.equal(fallCh[0].payload.android.channel_id,'ulgen_alerts_sound_vibrate','kritik düşme alerts');
      const hrCh=await chanFrom((await notifications(critical.id)).filter(n=>n.type==='critical').map(n=>n.id));
      // Kritik nabız geri sayım aşamasında yalnız sahibine bildirilir (§11).
      assert.equal(hrCh.length,1);assert.equal(hrCh[0].token,'TEST-TOKEN-U');assert.equal(hrCh[0].payload.android.channel_id,'ulgen_alerts_sound_vibrate','kritik nabız alerts');
      // safe_fall_test: is_test=true olay yalnız sahibine bildirilir; SOS kanal grubu korunur.
      const testSos=(await api(`/me/devices/${d}/events`,{method:'POST',token:U.token,body:{event_key:'PUSH-TEST-SOS-1',event_type:'manual_sos',detected_at:iso(),activity_code:'safe_fall_test'}})).json.data.event;
      assert.equal(testSos.is_test,true);const testRows=await notifications(testSos.id);
      assert.ok(testRows.length>0);assert.ok(testRows.every(n=>String(n.recipient_user_id)===U.id),'test olayı takipçiye gitmez');
      const testCh=await chanFrom(testRows.map(n=>n.id));assert.ok(testCh.length>0);
      assert.ok(testCh.every(c=>c.token==='TEST-TOKEN-U' && c.payload.android.channel_id==='ulgen_sos_sound_vibrate'));
      // Kuyrukta beklerken izin iptali: liste/read ve gönderim aynı anda kapsamı yeniden denetler.
      const followerFall=fallRows.find(n=>n.delivery_stage==='emergency' && String(n.recipient_user_id)===F.id);
      await api(`/access/${invite.id}`,{method:'DELETE',token:U.token});
      assert.equal((await api('/me/notifications',{token:F.token})).json.data.notifications.some(n=>n.event_id===fall.id),false);
      assert.equal((await api(`/me/notifications/${followerFall.id}/read`,{method:'PUT',token:F.token})).status,404);
      const cc=calls.length;await run([followerFall.id]);assert.equal(calls.length,cc);assert.equal((await pool.execute('SELECT status FROM notifications WHERE id=?',[followerFall.id]))[0][0].status,'cancelled');
      const other=await emit(U,db);assert.ok((await notifications(other.id)).every(n=>String(n.recipient_user_id)!==F.id),'başka profil izni bildirim vermez');
      // Kesin geçici hata yalnız bounded backoff sonrasında tekrar denenir.
      let n=await freshE(),tries=0;const retryCalls=[];
      const retryMap=new Map([['test',{send:async args=>{retryCalls.push(args);return ++tries===1?{ok:false,code:'UNAVAILABLE',retryable:true}:{ok:true,messageId:'retry-ok'};}}]]);
      await processQueuedPushNotifications({transports:retryMap,notificationIds:[String(n.id)]});assert.equal(tries,1);
      await processQueuedPushNotifications({transports:retryMap,notificationIds:[String(n.id)]});assert.equal(tries,1,'backoff atlanmaz');
      await pool.execute('UPDATE push_deliveries SET next_attempt_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE notification_id=?',[n.id]);await pool.execute('UPDATE notifications SET next_attempt_at=NULL WHERE id=?',[n.id]);
      await processQueuedPushNotifications({transports:retryMap,notificationIds:[String(n.id)]});assert.equal(tries,2);assert.equal(retryCalls[0].idempotencyKey,retryCalls[1].idempotencyKey);
      assert.equal((await pool.execute('SELECT status FROM notifications WHERE id=?',[n.id]))[0][0].status,'sent');
      const capped=await freshE();let cappedCalls=0;const capMap=new Map([['test',{send:async()=>{cappedCalls++;return {ok:false,code:'UNAVAILABLE',retryable:true};}}]]);
      for(let i=0;i<5;i++){
        await processQueuedPushNotifications({transports:capMap,notificationIds:[String(capped.id)]});
        if(i<4){await pool.execute('UPDATE push_deliveries SET next_attempt_at=UTC_TIMESTAMP(3)-INTERVAL 1 SECOND WHERE notification_id=?',[capped.id]);await pool.execute('UPDATE notifications SET next_attempt_at=NULL WHERE id=?',[capped.id]);}
      }
      assert.equal(cappedCalls,5);assert.equal((await pool.execute('SELECT status FROM notifications WHERE id=?',[capped.id]))[0][0].status,'failed');
      await processQueuedPushNotifications({transports:capMap,notificationIds:[String(capped.id)]});assert.equal(cappedCalls,5,'beş denemeden sonra sınır aşılmaz');
      // Kesin geçersiz token silinmez: pasiflenir, hassas değerleri temizlenir ve yenileme ile onarılır.
      n=await freshE();const [[old]]=await pool.execute('SELECT * FROM push_tokens WHERE id=?',[et.id]);
      await processQueuedPushNotifications({transports:new Map([['test',{send:async()=>({ok:false,code:'UNREGISTERED',invalidToken:true})}]]),notificationIds:[String(n.id)]});
      let [[token]]=await pool.execute('SELECT * FROM push_tokens WHERE id=?',[et.id]);assert.equal(Number(token.is_active),0);assert.equal(token.token,null);assert.equal(token.token_hash,null);assert.ok(token.invalidated_at);
      et=await reg(E,'PUSH-E-INSTALL','TEST-TOKEN-E-2');assert.ok(et.token_version>Number(old.token_version));
      const [late]=await invalidateTokenSnapshot(pool,old,'UNREGISTERED');assert.equal(late.affectedRows,0,'eski callback yeni tokenı silemez');
      await run([n.id]);assert.equal((await pool.execute('SELECT status FROM notifications WHERE id=?',[n.id]))[0][0].status,'sent');
      n=await freshE();await processQueuedPushNotifications({transports:new Map([['test',{send:async()=>({ok:false,code:'INVALID_PAYLOAD'})}]]),notificationIds:[String(n.id)]});
      assert.equal((await pool.execute('SELECT is_active FROM push_tokens WHERE id=?',[et.id]))[0][0].is_active,1,'payload hatası tokenı geçersiz saymaz');
      et=await reg(E,'PUSH-E-INSTALL','TEST-TOKEN-E-3');assert.equal((await pool.execute('SELECT status FROM notifications WHERE id=?',[n.id]))[0][0].status,'failed','token değişimi payload hatasını otomatik tekrarlamaz');
      // Timeout sonucu bilinmiyor: token rotasyonu dahil otomatik yeniden gönderim yasaktır.
      n=await freshE();let timeoutCalls=0;
      await processQueuedPushNotifications({transports:new Map([['test',{send:async()=>{timeoutCalls++;return new Promise(()=>{});}}]]),notificationIds:[String(n.id)],timeoutMs:100});
      assert.equal(timeoutCalls,1);assert.equal(Number((await pool.execute("SELECT COUNT(*) c FROM push_attempts a JOIN push_deliveries d ON d.id=a.delivery_id WHERE d.notification_id=? AND a.status='unknown'",[n.id]))[0][0].c),1);
      et=await reg(E,'PUSH-E-INSTALL','TEST-TOKEN-E-4');const startCalls=calls.length;await run([n.id]);assert.equal(calls.length,startCalls);assert.equal((await pool.execute('SELECT status FROM notifications WHERE id=?',[n.id]))[0][0].status,'failed');
      const seed=async(n,status='sending',stale=false)=>{
        const [[t]]=await pool.execute('SELECT * FROM push_tokens WHERE id=?',[et.id]);const claim=crypto.randomBytes(16).toString('hex');
        const [r]=await pool.execute(`INSERT INTO push_deliveries (notification_id,push_token_id,recipient_user_id,token_version,token_hash,platform,status,attempt_count,claim_id,claimed_at) VALUES (?,?,?,?,?,? ,?,1,?,${stale?'UTC_TIMESTAMP(3)-INTERVAL 2 MINUTE':'UTC_TIMESTAMP(3)'})`,[n.id,t.id,E.id,t.token_version,t.token_hash,t.platform,status,claim]);
        if(status==='sending')await pool.execute("INSERT INTO push_attempts (delivery_id,claim_id,token_version,attempt_no,status) VALUES (?,?,?,1,'sending')",[r.insertId,claim,t.token_version]);
        await pool.execute('UPDATE notifications SET status=?,attempt_count=1 WHERE id=?',[status,n.id]);return r.insertId;
      };
      n=await freshE();const abandoned=await seed(n,'sending',true);const prevCalls=calls.length;await run([n.id]);assert.equal(calls.length,prevCalls);
      assert.equal((await pool.execute('SELECT last_error_code FROM push_deliveries WHERE id=?',[abandoned]))[0][0].last_error_code,'AMBIGUOUS_DELIVERY');
      et=await reg(E,'PUSH-E-INSTALL','TEST-TOKEN-E-5');await run([n.id]);assert.equal(calls.length,prevCalls,'çökme belirsizliği kuşak değişince dirilmez');
      const recent=await freshE();const recentId=await seed(recent,'sending',false);
      et=await reg(E,'PUSH-E-INSTALL','TEST-TOKEN-E-RECENT-ROTATION');const beforeRecovery=calls.length;
      await run([recent.id]);assert.equal(calls.length,beforeRecovery,'bir dakika dolmadan kuşak değişse de göndermiş olabilecek claim tekrarlanmaz');
      assert.equal((await pool.execute('SELECT status FROM push_attempts WHERE delivery_id=?',[recentId]))[0][0].status,'unknown');
      assert.equal((await pool.execute('SELECT status FROM notifications WHERE id=?',[recent.id]))[0][0].status,'failed');
      n=await freshE();const prepared=await seed(n);await prefs(E,{...defaults,push_enabled:false});
      const [[attempt]]=await pool.execute('SELECT status,completed_at FROM push_attempts WHERE delivery_id=?',[prepared]);assert.equal(attempt.status,'cancelled');assert.ok(attempt.completed_at,'tercih iptali kalıcı günlüğü de kapatır');
      await prefs(E,defaults);assert.equal((await pool.execute('SELECT status FROM notifications WHERE id=?',[n.id]))[0][0].status,'cancelled','yeniden açma eski iptali diriltmez');
      n=await freshE();await seed(n,'queued');await api(`/me/push-tokens/${et.id}`,{method:'DELETE',token:E.token});
      await run([n.id]);assert.equal((await pool.execute('SELECT status FROM notifications WHERE id=?',[n.id]))[0][0].status,'cancelled','pasif kurulum queued kalarak yeni SOSları aç bırakmaz');
      et=await reg(E,'PUSH-E-INSTALL','TEST-TOKEN-E-6');
      n=await freshE();await processQueuedPushNotifications({transports:new Map([['other',transport]]),notificationIds:[String(n.id)]});
      const [[deferred]]=await pool.execute('SELECT next_attempt_at,last_error_code FROM notifications WHERE id=?',[n.id]);assert.ok(deferred.next_attempt_at);assert.equal(deferred.last_error_code,'NO_CONFIGURED_TRANSPORT');
      // Başka hesaba taşınmış aynı fiziksel token, eski sahibin bekleyen bildirimini alamaz.
      const shifted=await freshE();await seed(shifted,'queued');
      assert.equal((await api('/me/push-tokens',{method:'POST',token:U.token,body:{provider:'test',platform:'android',installation_id:'PUSH-E-INSTALL',token:'ATTACKER-DIFFERENT-TOKEN'}})).status,409);
      await reg(U,'PUSH-E-INSTALL','TEST-TOKEN-E-6');const noLeak=calls.length;await run([shifted.id]);assert.equal(calls.length,noLeak);assert.equal((await pool.execute('SELECT status FROM notifications WHERE id=?',[shifted.id]))[0][0].status,'cancelled');
      assert.equal((await api(`/me/push-tokens/${et.id}`,{method:'DELETE',token:E.token})).status,403,'eski sahip yeni hesabın tokenını pasifleyemez');
      // Aynı token farklı installation'a taşındığında eski audit FK korunur.
      const moved=await reg(U,'PUSH-E-NEW-INSTALL','TEST-TOKEN-E-6');assert.notEqual(moved.id,et.id);
      const [[retired]]=await pool.execute('SELECT is_active,token FROM push_tokens WHERE id=?',[et.id]);assert.equal(retired.is_active,0);assert.equal(retired.token,null);
      assert.ok((await pool.execute('SELECT COUNT(*) c FROM push_attempts'))[0][0].c>0);
    });

    await check('Bileklik bağlantı durumu: BLE/aktarım ayrımı, kesinti günlüğü, yeniden bağlanma', async () => {
      const B = await register('Bağlantı Test', 'baglanti@example.com');
      const O = await register('Bağlantı Başka', 'baglanti-baska@example.com');
      const F = await register('Bağlantı Takipçi', 'baglanti-takip@example.com', 'follower');
      const add = await api('/me/devices', { method: 'POST', token: B.token, body: { device_code: 'GB-CONN-0001', name: 'Bağlantı Bileklik', firmware_version: '1.0.0' } });
      assert.equal(add.status, 201);
      const d = add.json.data.device.id;
      assert.deepEqual(add.json.data.device.connection, {
        ble_status: 'unknown', ble_state_changed_at: null, last_ble_connected_at: null, last_ble_disconnected_at: null,
        last_disconnect_reason: null, last_disconnect_unexpected: null, transfer_status: 'none', last_data_received_at: null, last_status_at: null,
      }, 'bilinmeyen BLE durumu uydurulmaz');
      const status = (body, token = B.token, id = d) => api(`/me/devices/${id}/status`, { method: 'POST', token, body });
      const getStatus = (token = B.token, id = d) => api(`/me/devices/${id}/status`, { token });
      const at = (ms) => new Date(t0 - ms).toISOString();
      const t0 = Date.now();
      const evCount = async () => Number((await pool.execute('SELECT COUNT(*) c FROM device_connection_events WHERE device_id = ?', [d]))[0][0].c);

      // Bağlantı kuruldu: pil, firmware ve BLE durumu tek istekte; veri aktarımı henüz yok (ayrı alanlar).
      const c1 = await status({ battery_level: 87, firmware_version: '1.0.1', active_activity_code: 'rest',
        connection_events: [{ event_id: 'C-1', event_type: 'connected', occurred_at: at(60000) }] });
      assert.equal(c1.status, 200, JSON.stringify(c1.json));
      let dev = c1.json.data.device;
      assert.equal(dev.battery_level, 87);
      assert.equal(dev.firmware_version, '1.0.1');
      assert.equal(dev.active_activity_code, 'rest');
      assert.equal(dev.connection.ble_status, 'connected');
      assert.equal(dev.connection.last_ble_connected_at, at(60000));
      assert.equal(dev.connection.ble_state_changed_at, at(60000));
      assert.equal(dev.connection.transfer_status, 'none', 'BLE bağlı olsa da sunucuya veri gelmedi');
      assert.ok(dev.connection.last_status_at);
      assert.equal(c1.json.data.config_up_to_date, false);
      assert.deepEqual(c1.json.data.connection_events.results, [{ event_id: 'C-1', status: 'saved', connection_event_id: c1.json.data.connection_events.results[0].connection_event_id }]);

      // Başarılı veri aktarımı: ölçüm kaydı sunucu zamanıyla last_data_received_at'i günceller.
      const s1 = sample();
      assert.equal((await api(`/me/devices/${d}/measurements`, { method: 'POST', token: B.token, body: { measurements: [s1] } })).status, 200);
      let st = await getStatus();
      assert.equal(st.status, 200);
      assert.equal(st.json.data.device.connection.transfer_status, 'active');
      const firstReceived = st.json.data.device.connection.last_data_received_at;
      assert.ok(firstReceived);
      // Tekrar gönderilen (duplicate) ölçüm de aktarımın çalıştığını gösterir.
      await pool.execute('UPDATE devices SET last_data_received_at = UTC_TIMESTAMP(3) - INTERVAL 10 MINUTE WHERE id = ?', [d]);
      assert.equal((await getStatus()).json.data.device.connection.transfer_status, 'idle');
      assert.equal((await api(`/me/devices/${d}/measurements`, { method: 'POST', token: B.token, body: { measurements: [s1] } })).json.data.duplicate_count, 1);
      assert.equal((await getStatus()).json.data.device.connection.transfer_status, 'active');

      // Beklenmedik kesinti kaydı; aktarım durumu BLE'den bağımsız kalır.
      const d1 = { event_id: 'D-1', event_type: 'disconnected', occurred_at: at(30000), reason: 'link_lost', platform_code: 8 };
      const disc = await status({ connection_events: [d1] });
      dev = disc.json.data.device;
      assert.equal(dev.connection.ble_status, 'disconnected');
      assert.equal(dev.connection.last_disconnect_reason, 'link_lost');
      assert.equal(dev.connection.last_disconnect_unexpected, true);
      assert.equal(dev.connection.last_ble_disconnected_at, at(30000));
      assert.equal(dev.connection.transfer_status, 'active', 'BLE kesintisi sunucu aktarım durumunu değiştirmez');

      // Idempotency: aynı olay tekrar → duplicate; aynı kimlik farklı içerik → conflict (kısmi başarı, 200).
      assert.equal((await status({ connection_events: [d1] })).json.data.connection_events.duplicate_count, 1);
      const conf = await status({ connection_events: [{ ...d1, reason: 'bluetooth_off' }, { event_id: 'D-X', event_type: 'disconnected', occurred_at: at(29000), reason: 'user_requested' }] });
      assert.equal(conf.status, 200);
      assert.equal(conf.json.data.connection_events.conflict_count, 1);
      assert.equal(conf.json.data.connection_events.saved_count, 1);
      assert.equal(conf.json.data.connection_events.results[0].error[0].field, 'event_id');
      assert.equal(conf.json.data.device.connection.last_disconnect_reason, 'user_requested');
      assert.equal(conf.json.data.device.connection.last_disconnect_unexpected, false, 'kullanıcı isteğiyle kesinti beklenmedik sayılmaz');

      // Yeniden bağlanma: durum ve pil güncellenir, son kesinti bilgisi korunur.
      const re = await status({ battery_level: 80, connection_events: [{ event_id: 'C-2', event_type: 'connected', occurred_at: at(10000) }] });
      dev = re.json.data.device;
      assert.equal(dev.connection.ble_status, 'connected');
      assert.equal(dev.connection.last_ble_connected_at, at(10000));
      assert.equal(dev.connection.last_ble_disconnected_at, at(29000));
      assert.equal(dev.battery_level, 80);
      assert.equal(dev.firmware_version, '1.0.1', 'gönderilmeyen alan değişmez');

      // Çevrimdışı tampondan geç gelen eski olay güncel durumu ezmez ama günlüğe yazılır.
      const late = await status({ connection_events: [{ event_id: 'D-0', event_type: 'disconnected', occurred_at: at(45000), reason: 'app_terminated' }] });
      assert.equal(late.json.data.connection_events.saved_count, 1);
      assert.equal(late.json.data.device.connection.ble_status, 'connected');
      assert.equal(late.json.data.device.connection.last_disconnect_reason, 'user_requested');

      // Geçmiş: yeni → eski, yeniden bağlanmada çevrimdışı süre, özet ve filtreler.
      const h = await api(`/me/devices/${d}/connection-events`, { token: B.token });
      assert.equal(h.status, 200);
      assert.deepEqual(h.json.data.events.map((e) => e.event_id), ['C-2', 'D-X', 'D-1', 'D-0', 'C-1']);
      assert.equal(h.json.data.events[0].offline_duration_ms, 19000);
      assert.equal(h.json.data.events[4].offline_duration_ms, null);
      assert.equal(h.json.data.events[2].platform_code, 8);
      assert.equal(h.json.data.events[2].is_unexpected, true);
      assert.deepEqual(h.json.data.summary, { disconnect_count: 3, unexpected_disconnect_count: 2 });
      assert.equal(h.json.data.pagination.total, 5);
      const unexpected = await api(`/me/devices/${d}/connection-events?unexpected=true`, { token: B.token });
      assert.deepEqual(unexpected.json.data.events.map((e) => e.event_id), ['D-1', 'D-0']);
      const conn = await api(`/me/devices/${d}/connection-events?event_type=connected&limit=1`, { token: B.token });
      assert.equal(conn.json.data.events.length, 1);
      assert.equal(conn.json.data.events[0].offline_duration_ms, 19000, 'süre filtreden önce hesaplanır');
      assert.equal(conn.json.data.pagination.total_pages, 2);
      const ranged = await api(`/me/devices/${d}/connection-events?start_date=${encodeURIComponent(at(35000))}&end_date=${encodeURIComponent(at(5000))}`, { token: B.token });
      assert.deepEqual(ranged.json.data.events.map((e) => e.event_id), ['C-2', 'D-X', 'D-1']);
      for (const q of ['event_type=lost', 'unexpected=1', 'start_date=2026-02-30', `start_date=${encodeURIComponent(at(0))}&end_date=${encodeURIComponent(at(60000))}`]) {
        assert.equal((await api(`/me/devices/${d}/connection-events?${q}`, { token: B.token })).status, 400, q);
      }

      // Telefon sessiz kalırsa "connected" bildirimi bayatlar; heartbeat/durum bildirimi tazeler.
      await pool.execute('UPDATE devices SET last_status_at = UTC_TIMESTAMP(3) - INTERVAL 10 MINUTE, last_data_received_at = UTC_TIMESTAMP(3) - INTERVAL 10 MINUTE WHERE id = ?', [d]);
      st = await getStatus();
      assert.equal(st.json.data.device.connection.ble_status, 'stale');
      assert.equal(st.json.data.device.connection.transfer_status, 'idle');
      assert.deepEqual(st.json.data.last_24h, { disconnect_count: 3, unexpected_disconnect_count: 2 });
      const hb = await api(`/me/devices/${d}/heartbeat`, { method: 'POST', token: B.token, body: {} });
      assert.equal(hb.json.data.connection.ble_status, 'connected', 'eski heartbeat ucu da son bildirim zamanını tazeler');
      assert.equal(hb.json.data.connection.transfer_status, 'idle');
      assert.equal((await status({})).status, 200, 'boş gövde: yalnızca canlılık bildirimi');

      // Doğrulama: hatalı istek bütünüyle reddedilir, hiçbir olay yazılmaz.
      const before = await evCount();
      const ok = { event_id: 'V-OK', event_type: 'connected', occurred_at: at(1000) };
      for (const body of [
        { connection_events: [ok, { event_id: 'V-1', event_type: 'connected', occurred_at: at(1000), reason: 'link_lost' }] },
        { connection_events: [ok, { event_id: 'V-2', event_type: 'disconnected', occurred_at: at(1000) }] },
        { connection_events: [ok, { event_id: 'V-3', event_type: 'disconnected', occurred_at: at(1000), reason: 'out_of_range' }] },
        { connection_events: [ok, { ...ok }] },
        { connection_events: [ok, { event_id: 'V-4', event_type: 'connected', occurred_at: new Date(t0 - 8 * 86400000).toISOString() }] },
        { connection_events: [ok, { event_id: 'V-5', event_type: 'connected', occurred_at: new Date(t0 + 10 * 60000).toISOString() }] },
        { connection_events: [ok, { event_id: 'V-6', event_type: 'disconnected', occurred_at: at(1000), reason: 'link_lost', platform_code: 1.5 }] },
        { connection_events: [ok, { event_id: 'V 7', event_type: 'connected', occurred_at: at(1000) }] },
        { connection_events: [ok, { event_id: 'V-8', event_type: 'reconnected', occurred_at: at(1000) }] },
        { connection_events: [ok, null] },
        { connection_events: ok },
        { connection_events: Array.from({ length: 51 }, (_, i) => ({ ...ok, event_id: `V-B-${i}` })) },
        { connection_events: [ok], battery_level: 101 },
      ]) {
        const r = await status(body);
        assert.equal(r.status, 422, JSON.stringify(body).slice(0, 120));
        assert.equal(r.json.error.code, 'VALIDATION_ERROR');
      }
      assert.equal(await evCount(), before);

      // Yetki: başka hesap 404, takipçi rolü 403, geçersiz kimlik 400.
      assert.equal((await status({}, O.token)).status, 404);
      assert.equal((await getStatus(O.token)).status, 404);
      assert.equal((await api(`/me/devices/${d}/connection-events`, { token: O.token })).status, 404);
      assert.equal((await status({}, F.token)).status, 403);
      assert.equal((await getStatus(F.token)).status, 403);
      assert.equal((await getStatus(B.token, 'abc')).status, 400);

      // Pasif cihaz: yeni durum yazılamaz, geçmiş okunabilir; yeniden ekleyince aynı kayıt geri gelir.
      assert.equal((await api(`/me/devices/${d}`, { method: 'DELETE', token: B.token })).status, 200);
      assert.equal((await status({ connection_events: [ok] })).status, 404);
      assert.equal((await getStatus()).status, 200);
      assert.equal((await api(`/me/devices/${d}/connection-events`, { token: B.token })).json.data.events.length, 5);
      const again = await api('/me/devices', { method: 'POST', token: B.token, body: { device_code: 'GB-CONN-0001', name: 'Bağlantı Bileklik' } });
      assert.equal(again.json.data.device.id, d);

      // Özet ucu bağlantı durumunu da döndürür.
      const sum = await api('/me/summary', { token: B.token });
      assert.equal(sum.status, 200);
      assert.equal(sum.json.data.device.connection.last_disconnect_reason, 'user_requested');
      const list = await api('/me/devices', { token: B.token });
      assert.equal(list.json.data.devices[0].connection.last_ble_connected_at, at(10000));
    });

    await check('Hesap silme, uygulama sürüm kontrolü ve destek talepleri', async () => {
      const raw = async (path, { method = 'GET', token, body, headers = {} } = {}) => {
        const h = { ...headers };
        if (token) h.Authorization = `Bearer ${token}`;
        if (body !== undefined) h['Content-Type'] = 'application/json';
        const r = await fetch(`${baseUrl}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, headers: r.headers, json: await r.json() };
      };
      const app = (version, platform = 'android') => ({ 'X-App-Platform': platform, 'X-App-Version': version });
      const S = await register('Destek Kullanıcı', 'destek@example.com');
      const X = await register('Başka Destek', 'baska-destek@example.com');
      const XF = await register('Takipçi Destek', 'takipci-destek@example.com', 'follower');

      try {
        // --- Sürüm sorgusu ---
        await pool.execute(`UPDATE app_versions SET minimum_version = '1.2.0', latest_version = '1.4.0',
          store_url = 'https://play.google.com/store/apps/details?id=com.ulgen', message = 'Yeni sürüm hazır' WHERE platform = 'android'`);
        clearAppVersionCache();
        let v = await api('/app/version?platform=android&version=1.1.9%2B7');
        assert.equal(v.status, 200, JSON.stringify(v.json));
        assert.deepEqual({ ...v.json.data, updated_at: undefined }, {
          platform: 'android', current_version: '1.1.9+7', minimum_version: '1.2.0', latest_version: '1.4.0',
          update_required: true, update_available: true, store_url: 'https://play.google.com/store/apps/details?id=com.ulgen',
          message: 'Yeni sürüm hazır', updated_at: undefined,
        });
        v = await api('/app/version?platform=ANDROID&version=1.3.10');
        assert.equal(v.json.data.update_required, false);
        assert.equal(v.json.data.update_available, true, '1.3.10 < 1.4.0 (sayısal karşılaştırma)');
        v = await api('/app/version?platform=android&version=1.10.0');
        assert.equal(v.json.data.update_available, false, '1.10.0 > 1.4.0 (metin değil sayı)');
        v = await api('/app/version?platform=ios');
        assert.equal(v.json.data.current_version, null);
        assert.equal(v.json.data.update_required, null);
        assert.equal(v.json.data.minimum_version, '1.0.0');
        for (const q of ['', '?platform=web', '?platform=android&version=1.2', '?platform=android&version=abc', '?platform=android&version=1.2.3-beta']) {
          assert.equal((await api(`/app/version${q}`)).status, 400, q);
        }

        // --- Sürüm kontrolü (X-App-*) ---
        const old = await raw('/me', { token: S.token, headers: app('1.1.9+40') });
        assert.equal(old.status, 426);
        assert.equal(old.json.error.code, 'APP_UPDATE_REQUIRED');
        assert.equal(old.json.error.details.minimum_version, '1.2.0');
        assert.equal(old.json.error.details.store_url, 'https://play.google.com/store/apps/details?id=com.ulgen');
        assert.equal((await raw('/auth/login', { method: 'POST', headers: app('1.0.0'), body: { email: 'destek@example.com', password: 'StrongPassword123' } })).status, 426, 'eski sürüm giriş yapamaz');
        assert.equal((await raw('/me', { token: S.token, headers: app('1.2.0') })).status, 200);
        assert.equal((await raw('/me', { token: S.token })).status, 200, 'başlıksız istemci etkilenmez');
        assert.equal((await raw('/me', { token: S.token, headers: app('0.9.0', 'ios') })).status, 426, 'platform politikası ayrı');
        assert.equal((await raw('/me', { token: S.token, headers: app('1.0.0', 'ios') })).status, 200);
        assert.equal((await raw('/me', { token: S.token, headers: app('x') })).status, 400);
        assert.equal((await raw('/me', { token: S.token, headers: { 'X-App-Version': '1.2.0' } })).status, 400, 'platform başlığı eksik');
        assert.equal((await raw('/health', { headers: app('1.0.0') })).status, 200);
        assert.equal((await raw('/app/version?platform=android', { headers: app('1.0.0') })).status, 200);

        // --- Destek talepleri ---
        const ticket = (body, token = S.token, headers = {}) => raw('/support/tickets', { method: 'POST', token, body, headers });
        const base = { category: 'bug', subject: 'Bileklik bağlantısı kopuyor', message: 'Yürüyüşte bağlantı sık sık kopuyor.' };
        const t1 = await ticket({ ...base, error_code: 'BLE_GATT_133' }, S.token, app('1.1.0'));
        assert.equal(t1.status, 201, 'eski sürüm de destek talebi açabilir');
        assert.equal(t1.json.data.ticket.app_version, '1.1.0', 'sürüm başlıktan alınır');
        assert.equal(t1.json.data.ticket.platform, 'android');
        assert.equal(t1.json.data.ticket.error_code, 'BLE_GATT_133');
        assert.equal(t1.json.data.ticket.status, 'open');
        const t2 = await ticket({ ...base, category: 'account', app_version: '1.3.0+12', platform: 'ios', os_version: 'iOS 18.1', device_model: 'iPhone 15', error_code: 'VALIDATION_ERROR' }, S.token, app('1.2.0'));
        assert.equal(t2.json.data.ticket.app_version, '1.3.0+12', 'gövde başlığa üstün gelir');
        assert.equal(t2.json.data.ticket.platform, 'ios');
        assert.equal((await ticket(base)).json.data.ticket.app_version, null);
        for (const body of [
          { ...base, category: 'spam' },
          { ...base, subject: '   ' },
          { category: 'bug', subject: 'X' },
          { ...base, message: 'x'.repeat(5001) },
          { ...base, error_code: 'kötü kod' },
          { ...base, error_code: 'X'.repeat(65) },
          { ...base, app_version: '1.2' },
          { ...base, platform: 'web' },
          { ...base, os_version: 'x'.repeat(51) },
        ]) {
          const r = await ticket(body);
          assert.equal(r.status, 422, JSON.stringify(body).slice(0, 80));
        }
        const list = await raw('/support/tickets', { token: S.token });
        assert.equal(list.json.data.pagination.total, 3);
        assert.equal(list.json.data.tickets[2].id, t1.json.data.ticket.id, 'yeni → eski');
        assert.equal((await raw(`/support/tickets/${t1.json.data.ticket.id}`, { token: S.token })).json.data.ticket.subject, base.subject);
        assert.equal((await raw(`/support/tickets/${t1.json.data.ticket.id}`, { token: X.token })).status, 404, 'başkasının talebi görünmez');
        assert.equal((await raw('/support/tickets/abc', { token: S.token })).status, 400);
        assert.equal((await raw('/support/tickets?status=x', { token: S.token })).status, 400);
        assert.equal((await raw('/support/tickets', { method: 'POST', body: base })).status, 401);
        assert.equal((await ticket(base, XF.token)).status, 201, 'takipçi rolü de destek talebi açar');
        for (let i = 0; i < 17; i += 1) await pool.execute("INSERT INTO support_tickets (user_id, category, subject, message) VALUES (?, 'other', 'x', 'x')", [S.id]);
        const limited = await ticket(base);
        assert.equal(limited.status, 429);
        assert.equal(limited.json.error.code, 'TOO_MANY_REQUESTS');

        // --- Hesap silme: veri hazırlığı ---
        const D = await register('Silinecek Kişi', 'silinecek@example.com');
        const V = await register('Silinecek Takipçi', 'silinecek-takip@example.com', 'follower');
        const pid = (await api('/profiles', { method: 'POST', token: D.token, body: { first_name: 'Ayşe', last_name: 'Demir', description: 'Annem' } })).json.data.profile.id;
        const did = (await api('/me/devices', { method: 'POST', token: D.token, body: { device_code: 'GB-DEL-0001', name: 'Annemin bilekliği' } })).json.data.device.id;
        assert.equal((await api(`/profiles/${pid}/devices`, { method: 'POST', token: D.token, body: { device_id: did } })).status, 201);
        const inv = await api('/me/access', { method: 'POST', token: D.token, body: { viewer_id: V.id, profile_id: pid } });
        await api(`/me/access/${inv.json.data.id}`, { method: 'PUT', token: V.token, body: { action: 'accept' } });
        assert.equal((await api(`/profiles/${pid}/measurements/latest`, { token: V.token })).status, 200);
        for (const u of [D, V]) {
          assert.equal((await api('/me/push-tokens', { method: 'POST', token: u.token, body: { provider: 'fcm', platform: 'android', installation_id: `DEL-${u.id}`, token: `DEL-TOKEN-${u.id}` } })).status, 201);
        }
        await api('/me/contacts', { method: 'POST', token: D.token, body: { full_name: 'Komşu', phone_number: '+905550001122' } });
        const vContact = await api('/me/contacts', { method: 'POST', token: X.token, body: { linked_user_id: D.id, full_name: 'Silinecek' } });
        assert.equal(vContact.status, 201);
        const ms = await api(`/me/devices/${did}/measurements`, { method: 'POST', token: D.token, body: { measurements: [sample(), sample(), sample()] } });
        assert.equal(ms.json.data.created_count, 3);
        await api(`/me/devices/${did}/status`, { method: 'POST', token: D.token, body: { connection_events: [{ event_id: 'DEL-C1', event_type: 'connected', occurred_at: iso(-5000) }] } });
        const sos = await api(`/me/devices/${did}/events`, { method: 'POST', token: D.token, body: { event_key: 'DEL-SOS', event_type: 'manual_sos', detected_at: iso(-1000), activity_code: 'rest' } });
        assert.equal(sos.json.data.event.status, 'escalated');
        const [[{ q }]] = await pool.execute("SELECT COUNT(*) q FROM notifications WHERE event_id = ? AND recipient_user_id = ? AND status = 'queued'", [sos.json.data.event.id, V.id]);
        assert.ok(Number(q) >= 1, 'takipçiye SOS bildirimi kuyrukta');
        const dt = await ticket({ ...base, error_code: 'E_DEL' }, D.token);
        // Bu hesaba gönderilmiş, bekleyen bileklik devri
        const otherDev = (await api('/me/devices', { method: 'POST', token: X.token, body: { device_code: 'GB-DEL-GIFT', name: 'Hediye' } })).json.data.device.id;
        const gift = await api(`/devices/${otherDev}/transfer`, { method: 'PUT', token: X.token, body: { action: 'initiate', to_email: 'silinecek@example.com', password: 'StrongPassword123' } });
        assert.equal(gift.status, 201, JSON.stringify(gift.json));

        // --- Doğrulama ---
        const del = (token, body) => raw('/users/me', { method: 'DELETE', token, body });
        assert.equal((await del(D.token, {})).status, 422);
        assert.equal((await del(D.token, { password: 'YanlisSifre123' })).status, 403);
        assert.equal((await api('/me', { token: D.token })).status, 200, 'hatalı şifre hiçbir şeyi değiştirmez');
        assert.equal((await raw('/users/me', { method: 'DELETE' })).status, 401);

        // --- Silme ---
        const gone = await del(D.token, { password: 'StrongPassword123' });
        assert.equal(gone.status, 200, JSON.stringify(gone.json));
        assert.equal(gone.json.data.user_id, D.id);
        assert.ok(gone.json.data.deleted_at);
        assert.equal(gone.json.data.data_purge_after, gone.json.data.deleted_at, 'varsayılan saklama 0 gün');
        assert.equal(gone.json.data.revoked_access_count, 1);
        assert.equal(gone.json.data.deactivated_push_token_count, 1);

        assert.equal((await api('/me', { token: D.token })).status, 401, 'erişim token geçersiz');
        assert.equal((await api('/auth/refresh', { method: 'POST', body: { refresh_token: D.refresh } })).status, 401);
        assert.equal((await api('/auth/login', { method: 'POST', body: { email: 'silinecek@example.com', password: 'StrongPassword123' } })).status, 401);
        assert.equal((await del(D.token, { password: 'StrongPassword123' })).status, 401);

        const [[u]] = await pool.execute('SELECT * FROM users WHERE id = ?', [D.id]);
        assert.match(u.email, new RegExp(`^deleted-${D.id}-[0-9a-f]{16}@deleted\\.invalid$`));
        assert.equal(u.full_name, 'Silinmiş kullanıcı');
        assert.equal(u.password_hash, '!');
        assert.equal(Number(u.is_active), 0);
        assert.ok(u.deleted_at);
        assert.equal(u.data_purged_at, null);
        const one = async (sql, args) => (await pool.execute(sql, args))[0][0];
        assert.equal((await one('SELECT status FROM access_permissions WHERE id = ?', [inv.json.data.id])).status, 'revoked');
        assert.equal((await api(`/profiles/${pid}/measurements/latest`, { token: V.token })).status, 404, 'takipçi erişimi anında biter');
        assert.equal((await one('SELECT status, resolution_reason FROM events WHERE id = ?', [sos.json.data.event.id])).status, 'cancelled');
        assert.equal(Number((await one("SELECT COUNT(*) c FROM notifications WHERE event_id = ? AND status IN ('queued','sending')", [sos.json.data.event.id])).c), 0);
        const tok = await one('SELECT is_active, token, token_hash FROM push_tokens WHERE user_id = ?', [D.id]);
        assert.deepEqual([Number(tok.is_active), tok.token, tok.token_hash], [0, null, null]);
        assert.equal(Number((await one('SELECT is_active FROM push_tokens WHERE user_id = ?', [V.id])).is_active), 1, 'takipçinin token’ı etkilenmez');
        const prof = await one('SELECT first_name, last_name, description, deleted_at FROM profiles WHERE id = ?', [pid]);
        assert.deepEqual([prof.first_name, prof.last_name, prof.description], ['Silinmiş', 'Profil', null]);
        assert.ok(prof.deleted_at);
        const dev = await one('SELECT is_active, retired_at, profile_id, name FROM devices WHERE id = ?', [did]);
        assert.deepEqual([Number(dev.is_active), dev.profile_id, dev.name], [0, null, 'Silinmiş bileklik']);
        assert.ok(dev.retired_at);
        assert.equal((await one('SELECT unassign_reason FROM device_assignments WHERE device_id = ? ORDER BY id DESC LIMIT 1', [did])).unassign_reason, 'account_deleted');
        assert.equal(Number((await one('SELECT COUNT(*) c FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL', [D.id])).c), 0);
        assert.equal(Number((await one('SELECT is_active FROM contacts WHERE id = ?', [vContact.json.data.contact?.id ?? vContact.json.data.id])).is_active), 0, 'başkasının bu hesaba bağlı kişisi pasif');
        const giftRow = await one('SELECT status, to_email FROM device_transfers WHERE device_id = ?', [otherDev]);
        assert.deepEqual([giftRow.status, giftRow.to_email], ['cancelled', u.email]);
        // Bileklik kodu ve e-posta serbest kalır
        assert.equal((await api('/me/devices', { method: 'POST', token: X.token, body: { device_code: 'GB-DEL-0001', name: 'Yeni sahip' } })).status, 201);
        const again = await api('/auth/register', { method: 'POST', body: { full_name: 'Yeni Kayıt', email: 'silinecek@example.com', password: 'StrongPassword123' } });
        assert.equal(again.status, 201);
        assert.notEqual(again.json.data.user?.id ?? again.json.data.id, D.id);

        // Takipçi hesabını silerse veri sahibi tarafındaki ilişkiler de kapanır
        const O2 = await register('Sahip İki', 'sahip-iki@example.com');
        const p2 = (await api('/profiles', { method: 'POST', token: O2.token, body: { first_name: 'B', last_name: 'C' } })).json.data.profile.id;
        const inv2 = await api('/me/access', { method: 'POST', token: O2.token, body: { viewer_id: V.id, profile_id: p2 } });
        await api(`/me/access/${inv2.json.data.id}`, { method: 'PUT', token: V.token, body: { action: 'accept' } });
        assert.equal((await del(V.token, { password: 'StrongPassword123' })).status, 200);
        assert.equal((await one('SELECT status FROM access_permissions WHERE id = ?', [inv2.json.data.id])).status, 'revoked');
        assert.equal(Number((await one("SELECT COUNT(*) c FROM notifications WHERE recipient_user_id = ? AND status IN ('queued','sending')", [V.id])).c), 0);

        // --- Kalıcı temizlik ---
        const early = await purgeDeletedAccounts({ retentionDays: 1, limit: 50 });
        assert.equal(early.length, 0, 'saklama süresi dolmadan silinmez');
        const purged = await purgeDeletedAccounts({ retentionDays: 0, limit: 50, batchSize: 2 });
        const mine = purged.find((r) => r.user_id === D.id);
        assert.ok(mine, JSON.stringify(purged));
        assert.equal(mine.removed.measurements, 3, 'parça parça silindi');
        assert.equal(mine.removed.events, 1);
        assert.ok(purged.find((r) => r.user_id === V.id));
        for (const [sql, args] of [
          ['SELECT COUNT(*) c FROM measurements WHERE device_id = ?', [did]],
          ['SELECT COUNT(*) c FROM events WHERE user_id = ?', [D.id]],
          ['SELECT COUNT(*) c FROM notifications WHERE recipient_user_id IN (?, ?)', [D.id, V.id]],
          ['SELECT COUNT(*) c FROM device_connection_events WHERE user_id = ?', [D.id]],
          ['SELECT COUNT(*) c FROM contacts WHERE user_id = ?', [D.id]],
          ['SELECT COUNT(*) c FROM push_tokens WHERE user_id IN (?, ?)', [D.id, V.id]],
          ['SELECT COUNT(*) c FROM refresh_tokens WHERE user_id = ?', [D.id]],
          ['SELECT COUNT(*) c FROM access_permissions WHERE owner_id = ? OR viewer_id = ?', [D.id, D.id]],
          ['SELECT COUNT(*) c FROM thresholds WHERE user_id = ?', [D.id]],
          ['SELECT COUNT(*) c FROM profile_thresholds WHERE user_id = ?', [D.id]],
          ['SELECT COUNT(*) c FROM event_conditions WHERE user_id = ?', [D.id]],
        ]) {
          assert.equal(Number((await one(sql, args)).c), 0, sql);
        }
        const kept = await one('SELECT subject, message, error_code, content_deleted_at FROM support_tickets WHERE id = ?', [dt.json.data.ticket.id]);
        assert.deepEqual([kept.subject, kept.message, kept.error_code], ['[silindi]', '[silindi]', 'E_DEL'], 'teknik alanlar istatistik için kalır');
        assert.ok((await one('SELECT data_purged_at FROM users WHERE id = ?', [D.id])).data_purged_at);
        assert.equal((await purgeDeletedAccounts({ retentionDays: 0, limit: 50 })).length, 0, 'ikinci çalışma boş');
      } finally {
        await pool.execute("UPDATE app_versions SET minimum_version = '1.0.0', latest_version = '1.0.0', store_url = NULL, message = NULL");
        clearAppVersionCache();
      }
    });

    await check('v1.15 QA düzeltmeleri: 422 details, E.164, sayfalama/tarih, ms hassasiyet, aksan, karakter sayımı', async () => {
      const Q = await register('QA Sahip', 'qa-fix-owner@example.com');
      const Q2 = await register('QA Diğer', 'qa-fix-other@example.com');
      const hasField = (r, field) => {
        assert.equal(r.status, 422, JSON.stringify(r.json));
        assert.ok(Array.isArray(r.json.error.details) && r.json.error.details.some((d) => d.field === field), JSON.stringify(r.json));
      };

      // Girişte eksik alan: 422 + details
      const lg = await api('/auth/login', { method: 'POST', body: { email: 'qa-fix-owner@example.com' } });
      hasField(lg, 'password');
      hasField(await api('/auth/login', { method: 'POST', body: {} }), 'email');

      // Profilsiz hesap: düşme eşiği GET güncel tek sayacı döndürür
      await api('/me/fall-thresholds/slow_walk', { method: 'PUT', token: Q.token, body: { freefall_threshold_mps2: 3, impact_threshold_mps2: 20, still_std_threshold_mps2: 1.4, still_duration_ms: 1000 } });
      const ver = (await api('/me/thresholds', { token: Q.token })).json.data.config_version;
      assert.equal((await api('/me/fall-thresholds/rest', { token: Q.token })).json.data.config_version, ver);
      assert.equal((await api('/me/device-config/rest', { token: Q.token })).json.message, 'Cihaz ayarı hazırlandı.');

      // Karakter sayımı: 100 emoji kabul, 101 red; kayıt adı da kod noktası sayar
      const emoji100 = '😀'.repeat(100);
      const pr = await api('/profiles', { method: 'POST', token: Q.token, body: { first_name: emoji100, last_name: 'Test' } });
      assert.equal(pr.status, 201, JSON.stringify(pr.json));
      hasField(await api('/profiles', { method: 'POST', token: Q.token, body: { first_name: `${emoji100}😀`, last_name: 'Test' } }), 'first_name');
      hasField(await api('/profiles', { method: 'POST', token: Q.token, body: { first_name: 'A\uD800', last_name: 'Test' } }), 'first_name');
      assert.equal((await api('/auth/register', { method: 'POST', body: { full_name: '😀'.repeat(150), email: 'qa-fix-emoji@example.com', password: 'StrongPassword123' } })).status, 201);
      const profileId = pr.json.data.profile.id;

      const dv = await api('/me/devices', { method: 'POST', token: Q.token, body: { device_code: 'GB-QA-FIX-1', name: 'QA' } });
      const did = dv.json.data.device.id;
      assert.equal((await api(`/profiles/${profileId}/devices`, { method: 'POST', token: Q.token, body: { device_id: did } })).status, 201);
      const sampleItem = (sample_id, measured_at) => ({
        sample_id, measured_at, activity_code: 'rest', config_version: 1, heart_rate_bpm: 70, heart_rate_valid: true,
        spo2_percent: 98, spo2_valid: true, gsr_change_pct: 5, gsr_baseline_valid: true, fall_candidate: false, severity_level: 0,
      });

      // last_seen_at milisaniyeyi korur, ileri yuvarlanmaz
      const at = new Date(Date.now() - 60_000);
      at.setUTCMilliseconds(890);
      const ms = await api(`/me/devices/${did}/measurements`, { method: 'POST', token: Q.token, body: { measurements: [sampleItem('qa-e', at.toISOString())] } });
      assert.equal(ms.json.data.results[0].status, 'created', JSON.stringify(ms.json));
      assert.equal((await api('/me/summary', { token: Q.token })).json.data.device.last_seen_at, at.toISOString());

      // sample_id aksan duyarlı, büyük/küçük harf duyarsız
      const accent = await api(`/me/devices/${did}/measurements`, { method: 'POST', token: Q.token, body: { measurements: [sampleItem('qa-é', new Date(Date.now() - 30_000).toISOString())] } });
      assert.equal(accent.json.data.results[0].status, 'created', 'e ile é farklı sample_id');
      const upper = await api(`/me/devices/${did}/measurements`, { method: 'POST', token: Q.token, body: { measurements: [sampleItem('QA-E', at.toISOString())] } });
      assert.equal(upper.json.data.results[0].status, 'duplicate', 'büyük/küçük harf duyarsız');

      // Ölçüm geçmişi: taşan sayfa ve geçersiz tarihler 400
      assert.equal((await api('/me/measurements?page=99999999999999999999', { token: Q.token })).status, 400);
      assert.equal((await api('/me/measurements?start_date=2026-02-30T00:00:00Z', { token: Q.token })).status, 400);
      assert.equal((await api('/me/measurements?start_date=2026-02-01T00:00:00', { token: Q.token })).status, 400);
      assert.equal((await api('/me/measurements?start_date=2020-01-01&end_date=2099-01-01', { token: Q.token })).json.data.measurements.length, 2);

      // Cihaz: dizi gövde 400, event_id kırpılmaz
      assert.equal((await api(`/me/devices/${did}/heartbeat`, { method: 'POST', token: Q.token, body: [] })).status, 400);
      assert.equal((await api(`/me/devices/${did}/status`, { method: 'POST', token: Q.token, body: [] })).status, 400);
      const trimmed = await api(`/me/devices/${did}/status`, { method: 'POST', token: Q.token, body: { connection_events: [{ event_id: ' abc ', event_type: 'connected', occurred_at: new Date().toISOString() }] } });
      hasField(trimmed, 'event_id');

      // Acil kişi: E.164 ve details
      for (const phone of ['abc', '05551112233', '+90 555 111 22 33', '905551112233', '+0551112233', '+', '++905551112233', '+9055511122334455']) {
        hasField(await api('/me/contacts', { method: 'POST', token: Q.token, body: { full_name: 'Ali', phone_number: phone } }), 'phone_number');
      }
      assert.equal((await api('/me/contacts', { method: 'POST', token: Q.token, body: { full_name: 'Ali', phone_number: '+905551112233' } })).status, 201);
      hasField(await api('/me/contacts', { method: 'POST', token: Q.token, body: { full_name: '', phone_number: '+905551112234' } }), 'full_name');
      hasField(await api('/me/contacts', { method: 'POST', token: Q.token, body: { full_name: 'Ali', phone_number: '+905551112235', priority: 0 } }), 'priority');
      hasField(await api('/me/contacts', { method: 'POST', token: Q.token, body: { full_name: 'Ali', linked_user_id: Q.id } }), 'linked_user_id');

      // Push token, olay ve erişim doğrulamaları details taşır
      hasField(await api('/me/push-tokens', { method: 'POST', token: Q.token, body: { provider: 'fcm', platform: 'web', installation_id: 'i1', token: 't1' } }), 'platform');
      hasField(await api('/me/push-tokens', { method: 'POST', token: Q.token, body: { platform: 'android', installation_id: 'i1', token: 't1' } }), 'provider');
      const ev = await api(`/me/devices/${did}/events`, { method: 'POST', token: Q.token, body: { event_key: 'qa-fix-sos', event_type: 'manual_sos', detected_at: new Date().toISOString(), activity_code: 'rest' } });
      assert.equal(ev.status, 201, JSON.stringify(ev.json));
      hasField(await api(`/me/events/${ev.json.data.event.id}`, { method: 'PUT', token: Q.token, body: { action: 'close' } }), 'action');
      hasField(await api(`/me/devices/${did}/events`, { method: 'POST', token: Q.token, body: { event_key: 'qa-fix-fall', event_type: 'fall', detected_at: new Date().toISOString(), activity_code: 'rest', measurement_sample_id: 'yok' } }), 'measurement_sample_id');
      hasField(await api('/me/access', { method: 'POST', token: Q.token, body: { viewer_id: Q.id } }), 'viewer_id');
      hasField(await api('/me/access', { method: 'POST', token: Q.token, body: { viewer_id: Q2.id, profile_ids: [] } }), 'profile_ids');
    });

    await check('v1.16 firmware v4: level opsiyonel + sunucu kalıcılığı, fall_candidate, ayrık E,FALL, 7 yuvalı ayar paketi', async () => {
      const U = await register('Firmware Dört', 'fw4-owner@example.com');
      const p = (await api('/profiles', { method: 'POST', token: U.token, body: { first_name: 'FW', last_name: 'Dört' } })).json.data.profile.id;
      const d = (await api(`/profiles/${p}/devices`, { method: 'POST', token: U.token, body: { device_code: 'GB-FW4000000001', name: 'FW4' } })).json.data.device.id;
      const cfgBody = { hr_critical_low_bpm: 50, hr_warning_low_bpm: 60, hr_warning_high_bpm: 100, hr_critical_high_bpm: 120, spo2_critical_low_percent: 91, spo2_warning_low_percent: 95, gsr_warning_delta_pct: 10, gsr_high_delta_pct: 20, is_enabled: true, activity_id: 255, fall_thresholds: { freefall_threshold_mps2: 8, impact_threshold_mps2: 13.5, still_std_threshold_mps2: 1.4, still_duration_ms: 10000 } };

      // Eşik aralıkları firmware v4 validFall() ile aynı; activity_id 255 = genel yuva
      const putCfg = await api(`/profiles/${p}/thresholds`, { method: 'PUT', token: U.token, body: cfgBody });
      assert.equal(putCfg.status, 200, JSON.stringify(putCfg.json));
      assert.equal(putCfg.json.data.activity_id, 255);
      assert.equal(putCfg.json.data.activity_code, 'general');
      assert.equal(putCfg.json.data.fall_thresholds.freefall_threshold_mps2, 8);
      for (const bad of [{ freefall_threshold_mps2: 8.1 }, { impact_threshold_mps2: 9.9, freefall_threshold_mps2: 0.5 }, { impact_threshold_mps2: 13 }, { still_duration_ms: 299 }, { still_duration_ms: 10001 }]) {
        const r = await api(`/profiles/${p}/thresholds`, { method: 'PUT', token: U.token, body: { ...cfgBody, fall_thresholds: { ...cfgBody.fall_thresholds, ...bad } } });
        assert.equal(r.status, 422, JSON.stringify(bad));
      }
      assert.equal((await api(`/profiles/${p}/thresholds`, { method: 'PUT', token: U.token, body: { ...cfgBody, activity_id: 254 } })).status, 422);
      assert.equal((await api(`/me/fall-thresholds/general?profile_id=${p}`, { token: U.token })).json.data.impact_threshold_mps2, 13.5);

      const pkt = await api(`/profiles/${p}/device-config`, { token: U.token });
      assert.equal(pkt.status, 200, JSON.stringify(pkt.json));
      const version = pkt.json.data.config_version;
      const cmds = pkt.json.data.ble_commands;
      assert.equal(cmds[0], `BEGIN,${version}`);
      assert.equal(cmds.at(-1), 'COMMIT');
      assert.equal(cmds.filter((c) => c.startsWith('F1,')).length, 7);
      assert.equal(cmds.filter((c) => c.startsWith('F2,')).length, 7);
      assert.ok(cmds.includes('F1,255,8.0,13.5'));
      assert.ok(cmds.includes('F2,255,1.4,10000'));
      assert.ok(!cmds.some((c) => c.startsWith('ACT')), 'firmware v4 ACT komutunu kaldırdı');
      // Aralık dışı eski kayıt: cihaza yazılamaz, alan adı ayrıntıda
      await pool.execute("UPDATE profile_fall_thresholds SET impact_threshold_mps2 = 7 WHERE profile_id = ? AND activity_code = 'stairs'", [p]);
      const stale = await api(`/profiles/${p}/device-config`, { token: U.token });
      assert.equal(stale.status, 409);
      assert.ok(stale.json.error.details.some((x) => x.field === 'fall_thresholds.stairs.impact_threshold_mps2'), JSON.stringify(stale.json));
      await pool.execute("UPDATE profile_fall_thresholds SET impact_threshold_mps2 = 24 WHERE profile_id = ? AND activity_code = 'stairs'", [p]);
      // 6-8 numaralı kodların cihazda yuvası yok: aralık dışı olsalar da paket üretilir
      await pool.execute("UPDATE profile_fall_thresholds SET impact_threshold_mps2 = 7 WHERE profile_id = ? AND activity_code = 'safe_fall_test'", [p]);
      assert.equal((await api(`/profiles/${p}/device-config`, { token: U.token })).status, 200);

      // Ölçüm: level gönderilmez → severity_level null; önemi sunucu hesaplar
      const base = Date.now() - 60000;
      let n = 0;
      const send = async (offsetMs, extra = {}) => {
        const sid = `FW4-${++n}`;
        const item = { sample_id: sid, measured_at: new Date(base + offsetMs).toISOString(), heart_rate: 78, spo2: 98, gsr_change: 5, fall_candidate: 0, ...extra };
        const r = await api('/measurements/batch', { method: 'POST', token: U.token, body: { profile_id: p, device_id: d, measurements: [item] } });
        assert.equal(r.json.data.saved_count, 1, JSON.stringify(r.json));
        return sid;
      };
      const hrEvent = async () => (await api(`/profiles/${p}/events?event_type=high_heart_rate`, { token: U.token })).json.data.events[0];
      const firstSid = await send(0, { heart_rate: 145 });
      const [[row]] = await pool.execute('SELECT severity_level FROM measurements WHERE device_id = ? AND sample_id = ?', [d, firstSid]);
      assert.equal(row.severity_level, null, 'gönderilmeyen level uydurulmaz');
      await send(1000, { heart_rate: 146, level: null });
      await send(2000, { heart_rate: 147 });
      await send(4000, { heart_rate: 148 });
      assert.equal((await hrEvent()).severity, 'warning', '4 sn kritik aralık henüz kritik değil');
      await send(5000, { heart_rate: 149 });
      const crit = await hrEvent();
      assert.equal(crit.severity, 'critical', '5 sn kesintisiz kritik aralık → kritik');
      assert.ok(crit.deadline_at);
      assert.equal((await api(`/me/events/${crit.id}`, { method: 'PUT', token: U.token, body: { action: 'cancel' } })).status, 200);
      await send(6000);
      // Boşluk (>2,5 sn) ve geçersiz örnek diziyi böler
      await send(10000, { heart_rate: 150 });
      await send(13000, { heart_rate: 150 });
      await send(15000, { heart_rate: null });
      await send(16000, { heart_rate: 150 });
      await send(18500, { heart_rate: 150 });
      const afterGap = await hrEvent();
      assert.notEqual(afterGap.id, crit.id);
      assert.equal(afterGap.severity, 'warning', 'boşluk/geçersiz örnek kalıcılığı sıfırlar');
      // Firmware level açıkça gönderirse onun kararı geçerlidir
      await send(21000, { heart_rate: 150, level: 0 });
      assert.equal((await hrEvent()).severity, 'warning', 'level 0 gönderildiyse sunucu kritikleştirmez');
      assert.equal((await api('/measurements/batch', { method: 'POST', token: U.token, body: { profile_id: p, device_id: d, measurements: [{ sample_id: 'FW4-BAD', measured_at: new Date(base + 22000).toISOString(), heart_rate: 78, spo2: 98, gsr_change: 5, fall_candidate: 0, level: 3 }] } })).json.data.failed_count, 1);

      // fall_candidate olay açmaz; E,FALL (telefon) daha yeni ölçümden sonra gelse de kabul edilir
      const fallCount = async () => (await api(`/profiles/${p}/events?event_type=fall`, { token: U.token })).json.data.pagination.total;
      await send(30000, { fall_candidate: 1 });
      await send(31000, { fall_candidate: 1 });
      assert.equal(await fallCount(), 0);
      const phone = (body) => api(`/me/devices/${d}/events`, { method: 'POST', token: U.token, body: { event_type: 'fall', activity_code: 'rest', ...body } });
      const delayed = await phone({ event_key: 'fw4-fall-1', detected_at: new Date(base + 29500).toISOString() });
      assert.equal(delayed.status, 201, JSON.stringify(delayed.json));
      assert.equal(delayed.json.data.event.severity, 'critical');
      assert.equal((await phone({ event_key: 'fw4-fall-1-alias', detected_at: new Date(base + 29600).toISOString() })).json.data.event.id, delayed.json.data.event.id, 'açık düşme olayı birleşir');
      // E,OK → pending düşme cancel; sonraki yeni düşme yeni alarm açar (aday penceresi sürerken bile)
      assert.equal((await api(`/me/events/${delayed.json.data.event.id}`, { method: 'PUT', token: U.token, body: { action: 'cancel', resolution_reason: 'Bileklikten İYİYİM' } })).status, 200);
      const second = await phone({ event_key: 'fw4-fall-2', detected_at: new Date(base + 32000).toISOString() });
      assert.equal(second.status, 201);
      assert.notEqual(second.json.data.event.id, delayed.json.data.event.id);
      // SOS escalated: E,OK → resolve
      const sos = await api(`/me/devices/${d}/events`, { method: 'POST', token: U.token, body: { event_key: 'fw4-sos', event_type: 'manual_sos', detected_at: new Date().toISOString(), activity_code: null } });
      assert.equal(sos.status, 201, JSON.stringify(sos.json));
      assert.equal((await api(`/me/events/${sos.json.data.event.id}`, { method: 'PUT', token: U.token, body: { action: 'cancel' } })).status, 409);
      assert.equal((await api(`/me/events/${sos.json.data.event.id}`, { method: 'PUT', token: U.token, body: { action: 'resolve' } })).status, 200);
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
