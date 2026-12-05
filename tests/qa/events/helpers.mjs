// Ortak QA yardımcıları (events alanı). harness.mjs import edildikten sonra kullanılır.
import assert from 'node:assert/strict';
import { api, register, ownerWithDevice, uniq, iso, sample, pool } from '../harness.mjs';

export { assert, api, register, ownerWithDevice, uniq, iso, sample, pool };

export const MAXV = 4294967295;
export const ACTS = ['rest', 'slow_walk', 'fast_walk', 'sit_stand', 'carry_swing', 'stairs', 'soft_surface_drop', 'sudden_direction_change', 'safe_fall_test'];

// Geçerli profil PUT gövdesi; overrides düz alanları ve fall_thresholds alt alanlarını (f_ önekiyle) değiştirir.
export const cfg = (o = {}) => {
  const { fall, ...rest } = o;
  return {
    hr_critical_low_bpm: 50, hr_warning_low_bpm: 60, hr_warning_high_bpm: 100, hr_critical_high_bpm: 120,
    spo2_critical_low_percent: 91, spo2_warning_low_percent: 95,
    gsr_warning_delta_pct: 10, gsr_high_delta_pct: 20,
    is_enabled: true, activity_id: 0,
    fall_thresholds: { freefall_threshold_mps2: 3, impact_threshold_mps2: 18, still_std_threshold_mps2: 1.4, still_duration_ms: 1000, ...(fall || {}) },
    ...rest,
  };
};

export const putProfile = (u, pid, body) => api(`/profiles/${pid}/thresholds`, { method: 'PUT', token: u.token, body });
export const getProfile = (u, pid) => api(`/profiles/${pid}/thresholds`, { token: u.token });
export const devConfig = (u, pid) => api(`/profiles/${pid}/device-config`, { token: u.token });
export const syncReq = (u, pid, body) => api(`/profiles/${pid}/thresholds/sync`, { method: 'POST', token: u.token, body });
export const heartbeat = (u, did, body) => api(`/me/devices/${did}/heartbeat`, { method: 'POST', token: u.token, body });

export const newProfile = async (u, name = 'Ek') => {
  const r = await api('/profiles', { method: 'POST', token: u.token, body: { first_name: name, last_name: 'Test' } });
  assert.equal(r.status, 201, r.text);
  return r.json.data.profile.id;
};
export const newDevice = async (u) => {
  const r = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: uniq('GB'), name: 'QA' } });
  assert.equal(r.status, 201, r.text);
  return r.json.data.device.id;
};
export const pairDevice = (u, pid, did) => api(`/profiles/${pid}/devices`, { method: 'POST', token: u.token, body: { device_id: did } });

// Takipçi hesabı + kabul edilmiş profil izni
export const addFollower = async (owner, profileId) => {
  const f = await register({ role: 'follower' });
  const inv = await api(`/profiles/${profileId}/access`, { method: 'POST', token: owner.token, body: { viewer_id: f.id } });
  assert.equal(inv.status, 201, inv.text);
  const acc = await api(`/access/${inv.json.data.id}`, { method: 'PUT', token: f.token, body: { action: 'accept' } });
  assert.equal(acc.status, 200, acc.text);
  return { ...f, accessId: inv.json.data.id };
};

// Telefon olayı gönderir
export const phoneEvent = (u, deviceId, o = {}) => api(`/me/devices/${deviceId}/events`, {
  method: 'POST', token: u.token,
  body: { event_key: uniq('EK'), event_type: 'fall', detected_at: iso(-1000), activity_code: 'slow_walk', ...o },
});

export const q = async (sql, params = []) => (await pool.query(sql, params))[0];
export const q1 = async (sql, params = []) => (await q(sql, params))[0];

// Veri sahibi için olay kimlikleri/bildirim satırları
export const notesOf = (eventId) => q('SELECT * FROM notifications WHERE event_id=? ORDER BY id', [eventId]);

// Basit sahte push taşıyıcısı
export const okTransport = (calls = []) => new Map([['test', { send: async (a) => { calls.push(a); return { ok: true, messageId: `m-${calls.length}` }; } }]]);
export const regToken = async (u, installation, token, platform = 'android', provider = 'test') => {
  const r = await api('/me/push-tokens', { method: 'POST', token: u.token, body: { provider, platform, installation_id: installation, token } });
  return r;
};
