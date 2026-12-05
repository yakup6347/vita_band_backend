// profiles uç QA yardımcıları. Harness'ten SONRA import edilmelidir.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as H from '../harness.mjs';
const { api, register, uniq } = H;

export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
export const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0'), Buffer.from([0xff, 0xd9])]);
export const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([30, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(24)]);
export const photoDir = () => path.join(process.env.UPLOAD_DIR, 'profile-photos');
export const photoFiles = () => (fs.existsSync(photoDir()) ? fs.readdirSync(photoDir()) : []);

export const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const isIso = (v) => typeof v === 'string' && ISO.test(v) && !Number.isNaN(Date.parse(v));
export const isId = (v) => typeof v === 'string' && /^[1-9]\d*$/.test(v);

export const keysOf = (o, expected, label = 'nesne') =>
  assert.deepEqual(Object.keys(o).sort(), [...expected].sort(), `${label} anahtar kümesi`);

export const PROFILE_KEYS = ['id', 'user_id', 'first_name', 'last_name', 'description', 'photo_url', 'created_at', 'updated_at'];
export const ACCESS_KEYS = ['id', 'owner_id', 'profile_id', 'viewer_id', 'status', 'created_at', 'updated_at', 'accepted_at', 'revoked_at'];
export const ENVELOPE_OK = ['success', 'message', 'data'];
export const ENVELOPE_ERR = ['success', 'message', 'error'];

export const okEnv = (r, status, message) => {
  assert.equal(r.status, status, r.text);
  assert.ok(r.json, 'JSON yanıt bekleniyordu: ' + r.text.slice(0, 100));
  keysOf(r.json, ENVELOPE_OK, 'zarf');
  assert.equal(r.json.success, true);
  if (message) assert.equal(r.json.message, message);
};
export const errEnv = (r, status, code, field) => {
  assert.equal(r.status, status, r.text);
  assert.ok(r.json, 'JSON hata yanıtı bekleniyordu: ' + r.text.slice(0, 100));
  keysOf(r.json, ENVELOPE_ERR, 'hata zarfı');
  assert.equal(r.json.success, false);
  assert.equal(typeof r.json.message, 'string');
  assert.equal(r.json.error.code, code, r.text);
  if (field) {
    assert.ok(Array.isArray(r.json.error.details), 'details[] bekleniyordu: ' + r.text);
    assert.ok(r.json.error.details.some((d) => d.field === field), `details alanı ${field} yok: ${JSON.stringify(r.json.error.details)}`);
  }
};
export const checkProfile = (p, { photo = false } = {}) => {
  keysOf(p, PROFILE_KEYS, 'profil');
  assert.ok(isId(p.id) && isId(p.user_id), 'id string');
  assert.equal(typeof p.first_name, 'string');
  assert.equal(typeof p.last_name, 'string');
  assert.ok(p.description === null || typeof p.description === 'string');
  if (photo) assert.match(p.photo_url, new RegExp(`^/api/v1/profiles/${p.id}/photo\\?v=\\d+$`));
  else assert.equal(p.photo_url, null);
  assert.ok(isIso(p.created_at) && isIso(p.updated_at), 'ISO UTC');
};
export const checkAccess = (a, status) => {
  keysOf(a, ACCESS_KEYS, 'erişim kaydı');
  for (const k of ['id', 'owner_id', 'profile_id', 'viewer_id']) assert.ok(isId(a[k]), `${k} string id: ${a[k]}`);
  assert.ok(isIso(a.created_at) && isIso(a.updated_at));
  assert.ok(a.accepted_at === null || isIso(a.accepted_at));
  assert.ok(a.revoked_at === null || isIso(a.revoked_at));
  if (status) assert.equal(a.status, status);
};

export const mk = (role) => register({ role });
export const mkProfile = async (u, body = {}) => {
  const r = await api('/profiles', { method: 'POST', token: u.token, body: { first_name: 'Ad', last_name: 'Soyad', ...body } });
  assert.equal(r.status, 201, r.text);
  return r.json.data.profile;
};

// multipart yükleme
export const upload = async (profileId, buf, { token, field = 'photo', filename = 'a.png', type = 'image/png', extra, second = false, headers = {} } = {}) => {
  const fd = new FormData();
  if (buf !== null) fd.append(field, new Blob([buf], { type }), filename);
  if (second) fd.append('photo', new Blob([buf], { type }), 'b.png');
  if (extra) fd.append(extra, 'x');
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  const res = await fetch(`${H.baseUrl}/profiles/${profileId}/photo`, { method: 'PUT', headers: h, body: fd });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, text, headers: res.headers };
};
export const getPhoto = async (profileId, token) => {
  const res = await fetch(`${H.baseUrl}/profiles/${profileId}/photo`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null; try { json = JSON.parse(buf.toString()); } catch { /* */ }
  return { status: res.status, buf, headers: res.headers, json };
};

export const invite = async (owner, viewer, profileId, via = '/me/access') => {
  const r = await api(via, { method: 'POST', token: owner.token, body: { viewer_id: viewer.id, profile_id: profileId } });
  assert.ok([200, 201].includes(r.status), r.text);
  return r.json.data.id;
};
export const respond = (viewer, id, action, base = '/me/access') => api(`${base}/${id}`, { method: 'PUT', token: viewer.token, body: { action } });
export const accept = async (viewer, id) => { const r = await respond(viewer, id, 'accept'); assert.equal(r.status, 200, r.text); };
export const revoke = (u, id, base = '/me/access') => api(`${base}/${id}`, { method: 'DELETE', token: u.token });
export const dbRow = async (sql, params) => (await H.pool.query(sql, params))[0];
export const uniqName = (p = 'n') => uniq(p);
