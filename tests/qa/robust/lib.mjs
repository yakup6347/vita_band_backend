// Ortak yardımcılar: hata zarfı denetimi, ham JSON değer üretimi, bağlam (kullanıcı/profil/cihaz) kurulumu.
import { api, register, uniq, PASSWORD, pool } from '../harness.mjs';

export const STATUS_CODE = {
  400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE', 415: 'BAD_REQUEST', 422: 'VALIDATION_ERROR', 426: 'APP_UPDATE_REQUIRED', 429: 'TOO_MANY_REQUESTS',
  500: 'INTERNAL_SERVER_ERROR',
};

// Yanıtın §1/§12 zarfına uyup uymadığını döner (sorun listesi; boşsa uyumlu).
export const envelopeProblems = (r) => {
  const p = [];
  if (r.json === null || typeof r.json !== 'object' || Array.isArray(r.json)) { p.push(`yanıt JSON nesnesi değil (status ${r.status}, gövde ${String(r.text).slice(0, 80)})`); return p; }
  const j = r.json;
  if (r.status >= 400) {
    if (j.success !== false) p.push('success:false değil');
    if (typeof j.message !== 'string' || !j.message) p.push('message string değil');
    if (!j.error || typeof j.error !== 'object') { p.push('error nesnesi yok'); return p; }
    if (typeof j.error.code !== 'string') p.push('error.code string değil');
    if (!('details' in j.error)) p.push('error.details yok');
    const want = STATUS_CODE[r.status];
    if (!want) p.push(`§12'de olmayan HTTP durumu ${r.status} (code=${j.error.code})`);
    else if (j.error.code !== want) p.push(`HTTP ${r.status} için error.code=${j.error.code}, beklenen ${want}`);
    if (r.status === 422 && !Array.isArray(j.error.details)) p.push('422 details dizi değil');
  } else if (r.status >= 200 && r.status < 300) {
    if (r.status !== 204) {
      if (j.success !== true) p.push('success:true değil');
      if (typeof j.message !== 'string') p.push('message yok');
      if (!('data' in j)) p.push('data yok');
    }
  }
  return p;
};

// Değer havuzu. {raw:'...'} ham JSON metni olarak yazılır (JSON.stringify'ın üretemediği değerler için).
const raw = (s) => ({ __raw: s });
const deep = (n) => { let o = 1; for (let i = 0; i < n; i += 1) o = { a: o }; return o; };
const deepArr = (n) => { let o = 1; for (let i = 0; i < n; i += 1) o = [o]; return o; };
export const VALUES = [
  null, true, false, 0, raw('-0'), 1, -1, 2, 0.5, 1.5, 9007199254740993, raw('9007199254740993'), raw('1e309'), raw('-1e309'),
  raw('1e-400'), raw('1e21'), raw('123456789012345678901234567890'), -2147483649, 2147483648, 4294967296,
  '', ' ', 'abc', '0', '1', '-1', '1.5', '1e3', '9'.repeat(30), '9223372036854775808', 'null', 'true', 'NaN', 'Infinity',
  'x'.repeat(151), 'x'.repeat(5001), 'x'.repeat(70000), 'é'.repeat(300), '😀', '😀'.repeat(200), 'à'.repeat(100),
  raw('"\\ud800"'), raw('"a\\udc00b"'), raw('"\\u0000"'), raw('"\\ud83d"'), '‮abc', "' OR 1=1 --", '"; DROP TABLE users; --', '%00', '${7*7}',
  '2026-02-30T00:00:00.000Z', '0000-00-00T00:00:00Z', '9999-12-31T23:59:59.999Z', '2026-12-03', '1e400',
  [], [1], [null], ['a'], [[]], [{}], {}, { a: 1 }, deep(100), deepArr(100), raw('{"__proto__":{"x":1}}'), raw('{"constructor":{"prototype":{"x":1}}}'),
];

export const stringify = (v) => {
  const rawStore = [];
  const s = JSON.stringify(v, (_k, val) => {
    if (val && typeof val === 'object' && !Array.isArray(val) && '__raw' in val && Object.keys(val).length === 1) {
      rawStore.push(val.__raw); return `@@RAW${rawStore.length - 1}@@`;
    }
    return val;
  });
  if (s === undefined) return 'undefined';
  return s.replace(/"@@RAW(\d+)@@"/g, (_m, i) => rawStore[Number(i)]);
};

// Gövdedeki tüm "yaprak/yol" konumlarını verir (nesne alanları, dizilerin ilk öğesi; derinlik ≤ 3).
export const paths = (o, prefix = [], depth = 0) => {
  const out = [];
  if (depth > 3 || o === null || typeof o !== 'object') return out;
  const keys = Array.isArray(o) ? [0] : Object.keys(o);
  for (const k of keys) {
    if (Array.isArray(o) && o.length === 0) break;
    const p = [...prefix, k];
    out.push(p);
    out.push(...paths(o[k], p, depth + 1));
  }
  return out;
};
const clone = (o) => JSON.parse(JSON.stringify(o));
export const setAt = (o, p, v, del = false) => {
  const c = clone(o);
  let t = c;
  for (let i = 0; i < p.length - 1; i += 1) t = t[p[i]];
  const k = p[p.length - 1];
  if (del) { if (Array.isArray(t)) t.splice(k, 1); else delete t[k]; } else t[k] = v;
  return c;
};

// Seed'li rastgele sayı üreteci (mulberry32)
export const rng = (seed) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export const phone = () => `+90555${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
// Tam bağlam: veri sahibi (profil + bağlı cihaz), ikinci profil, boş cihaz, takip eden, davet, olay vb.
export const makeCtx = async () => {
  const owner = await register({ name: 'Fuzz Sahip' });
  const follower = await register({ role: 'follower', name: 'Fuzz Yakın' });
  const p1 = (await api('/profiles', { method: 'POST', token: owner.token, body: { first_name: 'Ayşe', last_name: 'Fuzz' } })).json.data.profile.id;
  const p2 = (await api('/profiles', { method: 'POST', token: owner.token, body: { first_name: 'Ali', last_name: 'Fuzz' } })).json.data.profile.id;
  const d1 = (await api('/me/devices', { method: 'POST', token: owner.token, body: { device_code: uniq('GB'), name: 'Fuzz D1' } })).json.data.device.id;
  const d2 = (await api('/me/devices', { method: 'POST', token: owner.token, body: { device_code: uniq('GB'), name: 'Fuzz D2' } })).json.data.device.id;
  await api(`/profiles/${p1}/devices`, { method: 'POST', token: owner.token, body: { device_id: d1 } });
  const inv = await api('/me/access', { method: 'POST', token: owner.token, body: { viewer_id: follower.id, profile_id: p1 } });
  const accessId = inv.json?.data?.id ?? '1';
  const ev = await api(`/me/devices/${d1}/events`, { method: 'POST', token: owner.token, body: { event_key: uniq('ek'), event_type: 'manual_sos', detected_at: new Date(Date.now() - 5000).toISOString(), activity_code: 'slow_walk' } });
  const eventId = ev.json?.data?.event?.id ?? '1';
  await api(`/me/access/${accessId}`, { method: 'PUT', token: follower.token, body: { action: 'accept' } });
  await api(`/me/devices/${d1}/events`, { method: 'POST', token: owner.token, body: { event_key: uniq('ek'), event_type: 'fall', detected_at: new Date(Date.now() - 3000).toISOString(), activity_code: 'slow_walk' } });
  const [[nrow]] = await pool.query('SELECT id, recipient_user_id FROM notifications WHERE recipient_user_id IN (?, ?) ORDER BY id LIMIT 1', [owner.id, follower.id]);
  const notif = nrow ? { id: String(nrow.id), token: String(nrow.recipient_user_id) === String(owner.id) ? owner.token : follower.token } : { id: '1', token: owner.token };
  const ct = await api('/me/contacts', { method: 'POST', token: owner.token, body: { full_name: 'Kişi', phone_number: phone(), priority: 1 } });
  const contactId = ct.json?.data?.contact?.id ?? ct.json?.data?.id ?? '1';
  const pt = await api('/me/push-tokens', { method: 'POST', token: owner.token, body: { provider: 'fcm', platform: 'android', installation_id: uniq('inst'), token: uniq('tok') } });
  const pushId = pt.json?.data?.id ?? '1';
  return { notif, owner, follower, p1, p2, d1, d2, accessId, eventId, contactId, pushId, inviteRaw: inv.text, eventRaw: ev.text };
};
export { api, register, uniq, PASSWORD, pool };
