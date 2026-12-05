// QA test altyapısı (tests/qa/*). Uygulamayı bu süreç içinde rastgele portta başlatır.
// Ortam değişkenleri, src/config/env.js import edilmeden ÖNCE ayarlanmalıdır; bu yüzden uygulama dinamik import edilir.
//
// Çalıştırma (her QA dosyası kendi veritabanıyla):
//   bash tests/qa/reset-db.sh qa_<alan>_test
//   QA_DB=qa_<alan>_test node tests/qa/<alan>/<dosya>.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export const QA_DB = process.env.QA_DB;
if (!QA_DB || !/^qa_[a-z0-9_]+_test$/.test(QA_DB)) {
  throw new Error('QA_DB=qa_<alan>_test zorunlu (gerçek veritabanlarına bağlanılmaz).');
}
Object.assign(process.env, {
  DB_HOST: process.env.QA_DB_HOST || '127.0.0.1',
  DB_PORT: process.env.QA_DB_PORT || '3307',
  DB_USER: process.env.QA_DB_USER || 'ulgen_app',
  DB_PASSWORD: process.env.QA_DB_PASSWORD || 'testpass',
  DB_NAME: QA_DB,
  NODE_ENV: 'test',
  ENABLE_EVENT_WORKER: 'false',
  ENABLE_PHOTO_CLEANUP: 'false',
  ENABLE_PUSH_WORKER: 'false',
  ENABLE_ACCOUNT_PURGE: 'false',
  UPLOAD_DIR: process.env.QA_UPLOAD_DIR || fs.mkdtempSync(path.join(os.tmpdir(), `${QA_DB}-uploads-`)),
});
if (process.env.DB_PORT === '3306') throw new Error('QA testleri 3306 (gerçek sunucu) üzerinde çalışmaz.');

const { default: app } = await import('../../src/app.js');
export const { default: pool } = await import('../../src/config/db.js');
export const { generateToken } = await import('../../src/utils/jwt.js');

let server;
export let baseUrl;

export const start = async () => {
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
  return baseUrl;
};

export const stop = async () => {
  if (server) await new Promise((r) => server.close(r));
  await pool.end();
};

// Ham HTTP isteği. body string ise olduğu gibi gönderilir (bozuk JSON denemeleri için).
export const api = async (p, { method = 'GET', token, body, headers = {} } = {}) => {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined && h['Content-Type'] === undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${p}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* JSON olmayan yanıt */ }
  return { status: res.status, json, text, headers: res.headers };
};

let seq = 0;
export const uniq = (p = 'qa') => `${p}-${process.pid}-${Date.now().toString(36)}-${++seq}`;
export const PASSWORD = 'StrongPassword123';

// Kullanıcı oluşturur ve giriş yapar → { id, email, token, refresh }
export const register = async ({ role, name = 'QA Kullanıcı', email = `${uniq('u')}@example.com` } = {}) => {
  const r = await api('/auth/register', { method: 'POST', body: { full_name: name, email, password: PASSWORD, ...(role ? { role } : {}) } });
  assert.equal(r.status, 201, `register: ${r.text}`);
  const l = await api('/auth/login', { method: 'POST', body: { email, password: PASSWORD } });
  assert.equal(l.status, 200, `login: ${l.text}`);
  return { id: l.json.data.user.id, email, token: l.json.data.access_token, refresh: l.json.data.refresh_token };
};

export const iso = (msFromNow = 0) => new Date(Date.now() + msFromNow).toISOString();

// Sentetik BLE ölçümü (POST /me/devices/:id/measurements öğesi). Geçerli varsayılanlar; overrides ile değiştirilir.
export const sample = (overrides = {}) => ({
  sample_id: uniq('S'),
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

// Veri sahibi + profil + bileklik (profile atanmış) hazırlar.
export const ownerWithDevice = async () => {
  const u = await register();
  const p = await api('/profiles', { method: 'POST', token: u.token, body: { first_name: 'Ayşe', last_name: 'Test' } });
  assert.equal(p.status, 201, p.text);
  const d = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: uniq('GB'), name: 'QA Bileklik' } });
  assert.equal(d.status, 201, d.text);
  const pr = await api(`/profiles/${p.json.data.profile.id}/devices`, { method: 'POST', token: u.token, body: { device_id: d.json.data.device.id } });
  assert.equal(pr.status, 201, pr.text);
  return { ...u, profileId: p.json.data.profile.id, deviceId: d.json.data.device.id };
};

// Küçük test koşucusu: her vaka ayrı raporlanır, biri başarısız olsa da diğerleri çalışır.
export const runSuite = async (name, cases) => {
  await start();
  const results = [];
  for (const [title, fn] of cases) {
    try {
      await fn();
      results.push({ title, ok: true });
      console.log(`  ✓ ${title}`);
    } catch (err) {
      results.push({ title, ok: false, error: err.message });
      console.log(`  ✗ ${title}\n      ${String(err.message).split('\n').join('\n      ')}`);
    }
  }
  await stop();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${name}: ${results.length - failed}/${results.length} geçti`);
  if (failed) process.exitCode = 1;
  return results;
};
