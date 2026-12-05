// Cihaz/profil QA ortak yardımcıları. harness.mjs import edildikten sonra kullanılmalıdır.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { api, baseUrl, iso, pool, register, sample, uniq, PASSWORD } from '../harness.mjs';

export { PASSWORD };

// Deterministik sentetik görseller (sihirli baytlar gerçek; gövde sahte dolgu).
const fill = (n, seed = 7) => {
  const b = Buffer.alloc(n);
  let x = seed;
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; b[i] = x & 0xff; }
  return b;
};
export const makePng = (total = 64, seed = 1) =>
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), fill(Math.max(total - 8, 4), seed)]);
export const makeJpeg = (total = 64, seed = 2) =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), fill(Math.max(total - 4, 12), seed)]);
export const makeWebp = (total = 64, seed = 3) => {
  const body = fill(Math.max(total - 12, 4), seed);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'ascii'); head.writeUInt32LE(body.length + 4, 4); head.write('WEBP', 8, 'ascii');
  return Buffer.concat([head, body]);
};
export const makeWav = () => { const b = Buffer.alloc(64, 1); b.write('RIFF', 0); b.write('WAVE', 8); return b; };

// multipart PUT /profiles/:id/photo
export const putPhoto = async (token, profileId, buf, { field = 'photo', filename = 'a.png', type = 'image/png', extra = [], raw } = {}) => {
  const fd = new FormData();
  if (buf !== null) fd.append(field, new Blob([buf], { type }), filename);
  for (const [k, v] of extra) fd.append(k, v);
  const res = await fetch(`${baseUrl}/profiles/${profileId}/photo`, {
    method: 'PUT',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: raw ?? fd,
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, text, headers: res.headers };
};
export const getPhoto = async (token, profileId, headers = {}) => {
  const res = await fetch(`${baseUrl}/profiles/${profileId}/photo`, { headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers } });
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, buf, headers: res.headers };
};

export const uploadDir = () => path.join(process.env.UPLOAD_DIR, 'profile-photos');
export const photoFiles = () => (fs.existsSync(uploadDir()) ? fs.readdirSync(uploadDir()) : []);
export const photoKey = async (profileId) => (await pool.query('SELECT photo_key FROM profiles WHERE id = ?', [profileId]))[0][0]?.photo_key;

export const mkProfile = async (u, first = 'Ayşe', last = 'Test', extra = {}) => {
  const r = await api('/profiles', { method: 'POST', token: u.token, body: { first_name: first, last_name: last, ...extra } });
  assert.equal(r.status, 201, r.text);
  return r.json.data.profile;
};
export const mkDevice = async (u, code = uniq('GB'), name = 'QA Bileklik') => {
  const r = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: code, name } });
  assert.equal(r.status, 201, r.text);
  return r.json.data.device;
};
export const pair = (u, profileId, body) => api(`/profiles/${profileId}/devices`, { method: 'POST', token: u.token, body });
export const listDevices = async (u, q = '') => (await api(`/me/devices${q}`, { token: u.token })).json.data.devices;
export const status = (u, id) => api(`/me/devices/${id}/status`, { token: u.token });
export const post = (u, id, body) => api(`/me/devices/${id}/status`, { method: 'POST', token: u.token, body });
export const events = (u, id, q = '') => api(`/me/devices/${id}/connection-events${q}`, { token: u.token });
export const transfer = (u, deviceId, body) => api(`/devices/${deviceId}/transfer`, { method: 'PUT', token: u.token, body });

export const evt = (type, offsetMs, over = {}) => ({
  event_id: uniq('ev'),
  event_type: type,
  occurred_at: iso(offsetMs),
  ...(type === 'disconnected' ? { reason: 'link_lost' } : {}),
  ...over,
});

export const sql = async (q, p = []) => (await pool.query(q, p))[0];

export const erroCode = (r) => r.json?.error?.code;
export { api, iso, pool, register, sample, uniq, baseUrl };
