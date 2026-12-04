// thresholds alanı QA yardımcıları. harness.mjs import edildikten sonra kullanılır.
import assert from 'node:assert/strict';
import { api, register, ownerWithDevice, uniq, pool } from '../harness.mjs';
export { assert, api, register, ownerWithDevice, uniq, pool };

export const ACTS = ['rest', 'slow_walk', 'fast_walk', 'sit_stand', 'carry_swing', 'stairs', 'soft_surface_drop', 'sudden_direction_change', 'safe_fall_test'];
export const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const IDS = /^[1-9]\d*$/;

export const THR_KEYS = ['user_id', 'hr_critical_low_bpm', 'hr_warning_low_bpm', 'hr_warning_high_bpm', 'hr_critical_high_bpm',
  'spo2_critical_low_percent', 'spo2_warning_low_percent', 'gsr_warning_delta_pct', 'gsr_high_delta_pct', 'is_enabled', 'config_version', 'created_at', 'updated_at'];
export const FALL_KEYS = ['activity_code', 'freefall_threshold_mps2', 'impact_threshold_mps2', 'still_std_threshold_mps2', 'still_duration_ms', 'created_at', 'updated_at'];
export const PROFILE_KEYS = [...THR_KEYS, 'profile_id', 'activity_id', 'activity_code', 'fall_thresholds', 'sync', 'config_up_to_date'];
export const SYNC_KEYS = ['device_id', 'profile_id', 'sync_id', 'config_version', 'activity_id', 'status', 'expires_at', 'confirmed_at', 'updated_at'];
export const DEV_CFG_KEYS = ['activity_code', 'activity_id', 'config_version', 'ble_commands'];
export const DEFAULT_PHYS = { hr_critical_low_bpm: 50, hr_warning_low_bpm: 60, hr_warning_high_bpm: 100, hr_critical_high_bpm: 120,
  spo2_critical_low_percent: 91, spo2_warning_low_percent: 95, gsr_warning_delta_pct: 10, gsr_high_delta_pct: 20 };
export const DEFAULT_FALL = { freefall_threshold_mps2: 3, impact_threshold_mps2: 18, still_std_threshold_mps2: 1.4, still_duration_ms: 1000 };

export const sameKeys = (obj, keys, what = 'nesne') => {
  assert.ok(obj && typeof obj === 'object', `${what} nesne değil: ${JSON.stringify(obj)}`);
  assert.deepEqual(Object.keys(obj).sort(), [...keys].sort(), `${what} anahtar kümesi`);
};
export const ok = (r, status = 200) => { assert.equal(r.status, status, r.text); assert.equal(r.json.success, true); return r.json.data; };
export const err = (r, status, code) => {
  assert.equal(r.status, status, r.text);
  assert.equal(r.json.success, false);
  assert.equal(r.json.error.code, code, r.text);
  assert.equal(typeof r.json.message, 'string');
  return r.json.error;
};
export const fieldsOf = (r) => (r.json?.error?.details || []).map((d) => d.field);

export const phys = (o = {}) => ({ ...DEFAULT_PHYS, is_enabled: true, ...o });
export const profileBody = (o = {}) => {
  const { fall, ...rest } = o;
  return { ...phys(), activity_id: 0, fall_thresholds: { ...DEFAULT_FALL, ...(fall || {}) }, ...rest };
};

export const tk = (u) => ({ token: u.token });
export const newProfile = async (u, name = 'Ek') => {
  const r = await api('/profiles', { method: 'POST', token: u.token, body: { first_name: name, last_name: 'Test' } });
  return ok(r, 201).profile.id;
};
export const newDevice = async (u) => ok(await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: uniq('GB'), name: 'QA' } }), 201).device.id;
export const pair = (u, pid, did) => api(`/profiles/${pid}/devices`, { method: 'POST', token: u.token, body: { device_id: did } });

// Davet + (isteğe bağlı) kabul/ret/iptal. state: pending | accepted | rejected | revoked
export const viewerWith = async (owner, profileId, state = 'accepted') => {
  const f = await register({ role: 'follower' });
  const inv = ok(await api(`/profiles/${profileId}/access`, { method: 'POST', token: owner.token, body: { viewer_id: f.id } }), 201);
  if (state === 'accepted' || state === 'revoked') ok(await api(`/me/access/${inv.id}`, { method: 'PUT', token: f.token, body: { action: 'accept' } }));
  if (state === 'rejected') ok(await api(`/me/access/${inv.id}`, { method: 'PUT', token: f.token, body: { action: 'reject' } }));
  if (state === 'revoked') ok(await api(`/me/access/${inv.id}`, { method: 'DELETE', token: owner.token }));
  return { ...f, accessId: inv.id };
};

export const getProfile = (u, pid) => api(`/profiles/${pid}/thresholds`, { token: u.token });
export const putProfile = (u, pid, body) => api(`/profiles/${pid}/thresholds`, { method: 'PUT', token: u.token, body });
export const devCfg = (u, pid) => api(`/profiles/${pid}/device-config`, { token: u.token });
export const syncReq = (u, pid, body) => api(`/profiles/${pid}/thresholds/sync`, { method: 'POST', token: u.token, body });
export const ready = (u, version, deviceId = u.deviceId, pid = u.profileId) => syncReq(u, pid, { device_id: deviceId, config_version: version, status: 'CFG_READY' });
export const finish = (u, status, sync_id, version, deviceId = u.deviceId, pid = u.profileId) => syncReq(u, pid, { device_id: deviceId, config_version: version, status, sync_id });
export const q = async (sql, params = []) => (await pool.query(sql, params))[0];
