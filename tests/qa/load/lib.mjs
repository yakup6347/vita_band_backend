// Eşzamanlılık/yük QA yardımcıları. harness.mjs'i yeniden dışa aktarır (src modülleri harness'ten sonra yüklenir).
import assert from 'node:assert/strict';
import * as H from '../harness.mjs';

export * from '../harness.mjs';
export { assert };

// Havuz üzerinden SQL (yalnızca sonuç doğrulama için)
export const q = async (sql, params = []) => (await H.pool.query(sql, params))[0];
export const qOne = async (sql, params = []) => (await q(sql, params))[0];

export const statuses = (rs) => rs.map((r) => r.status).sort((a, b) => a - b);
export const tally = (rs) => {
  const m = {};
  for (const r of rs) m[r.status] = (m[r.status] || 0) + 1;
  return JSON.stringify(m);
};
export const count = (rs, code) => rs.filter((r) => r.status === code).length;

// 5xx asla görülmemeli (deadlock dahil → 409 beklenir)
export const assertNo5xx = (rs, label = '') => {
  const bad = rs.filter((r) => r.status >= 500);
  assert.equal(bad.length, 0, `${label} 5xx döndü: ${bad.map((b) => `${b.status} ${b.text?.slice(0, 160)}`).join(' | ')}`);
};

// Senaryoyu n kez çalıştırır; ilk hatada durmaz, tüm iterasyonların sonucunu özetleyip başarısızsa hata fırlatır.
export const repeat = async (n, fn) => {
  const fails = [];
  for (let i = 0; i < n; i++) {
    try {
      await fn(i);
    } catch (e) {
      fails.push(`#${i}: ${String(e.message).split('\n').slice(0, 6).join(' / ')}`);
    }
  }
  if (fails.length) {
    throw new Error(`${fails.length}/${n} iterasyon başarısız. İlk hatalar:\n${fails.slice(0, 3).join('\n')}`);
  }
};

// Tohumlu sahte rastgele sayı üreteci (tekrar üretilebilirlik)
export const prng = (seed = 1) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 409 "eşzamanlı işlem" (deadlock/kilit bekleme) yanıtını yeniden dener; etiket başına yeniden deneme sayısını tutar.
export const retries = { count: 0, by: {} };
export const apiRetry = async (label, p, opts) => {
  for (let i = 0; i < 15; i++) {
    const r = await H.api(p, opts);
    if (r.status === 409 && /eşzamanlı/.test(r.text)) {
      retries.count++; retries.by[label] = (retries.by[label] || 0) + 1;
      await sleep(10 + Math.random() * 60);
      continue;
    }
    return r;
  }
  throw new Error(`${label}: 15 denemede de çakışma`);
};

// Yeni (atanmamış) bileklik ekler
export const addDevice = async (token, name = 'QA Bileklik') => {
  const d = await apiRetry('POST /me/devices', '/me/devices', { method: 'POST', token, body: { device_code: H.uniq('GB'), name } });
  assert.equal(d.status, 201, d.text);
  return d.json.data.device.id;
};
export const addProfile = async (token, first = 'Ayşe') => {
  const p = await apiRetry('POST /profiles', '/profiles', { method: 'POST', token, body: { first_name: first, last_name: 'Test' } });
  assert.equal(p.status, 201, p.text);
  return p.json.data.profile.id;
};

// POST /measurements/batch gövdesi (Flutter biçimi)
export const flutterItem = (over = {}) => ({
  sample_id: H.uniq('b'),
  measured_at: H.iso(-2000),
  heart_rate: 78,
  spo2: 98,
  gsr_change: 12,
  fall_candidate: 0,
  level: 0,
  ...over,
});
export const batchBody = (u, items) => ({ profile_id: u.profileId, device_id: u.deviceId, measurements: items });
export const postBatch = (u, items) => H.api('/measurements/batch', { method: 'POST', token: u.token, body: batchBody(u, items) });

// Geçerli profil eşik gövdesi (i ile ayrışır)
export const thresholdBody = (i = 0, activityId = 0) => ({
  hr_critical_low_bpm: 40 + (i % 5),
  hr_warning_low_bpm: 55 + (i % 5),
  hr_warning_high_bpm: 100 + i,
  hr_critical_high_bpm: 120 + i,
  spo2_critical_low_percent: 88 + (i % 3),
  spo2_warning_low_percent: 94,
  gsr_warning_delta_pct: 10 + (i % 5),
  gsr_high_delta_pct: 30 + i,
  is_enabled: true,
  activity_id: activityId,
  fall_thresholds: {
    freefall_threshold_mps2: 3 + (i % 3) * 0.5,
    impact_threshold_mps2: 18 + i,
    still_std_threshold_mps2: 1.4,
    still_duration_ms: 1000 + i * 10,
  },
});

export const pctl = (arr, p) => {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};

// Kayıt eşzamanlılık hatasında (409 deadlock) yeniden dener; yük hazırlığında kullanılır. Kaç yeniden deneme olduğu retries.count'ta tutulur.
export const registerRetry = async (opts = {}) => {
  for (let i = 0; i < 12; i++) {
    try {
      return await H.register(opts);
    } catch (e) {
      if (!/eşzamanlı/.test(String(e.message))) throw e;
      retries.count++; retries.by['POST /auth/register'] = (retries.by['POST /auth/register'] || 0) + 1;
      opts = { ...opts, email: undefined };
      await sleep(20 + Math.random() * 60);
    }
  }
  throw new Error('register: 12 denemede de çakışma');
};
