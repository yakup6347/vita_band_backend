// Kimlik/oturum/hesap silme QA testleri için ortak yardımcılar ve deterministik sentetik veri üreticisi.
// harness.mjs import edildikten SONRA kullanılmalıdır (src modülleri dinamik import edilir).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { api, pool, register, ownerWithDevice, sample, uniq, PASSWORD, generateToken } from '../harness.mjs';

export { api, pool, register, ownerWithDevice, sample, uniq, PASSWORD, generateToken };
export const mail = await import('../../../src/services/mail.service.js');
export const { env } = await import('../../../src/config/env.js');
export const { purgeDeletedAccounts } = await import('../../../src/workers/account.purge.js');
export const { purgeUserData } = await import('../../../src/services/account.service.js');
export const jwt = (await import('jsonwebtoken')).default;

export const sha256 = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
export const sql = async (q, p = []) => (await pool.query(q, p))[0];
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// E-posta arka planda gönderilir; outbox'ta belirli alıcıya giden n. postayı bekler ve kodu çıkarır.
export const mailsTo = (email, subjectPart) =>
  mail.getOutbox().filter((m) => m.to === email && (!subjectPart || m.subject.includes(subjectPart)));
export const waitForMails = async (email, subjectPart, count, timeout = 3000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const m = mailsTo(email, subjectPart);
    if (m.length >= count) return m;
    await sleep(25);
  }
  return mailsTo(email, subjectPart);
};
export const codeOf = (m) => /Kod: (\S+)/.exec(m.text)?.[1];
export const lastCode = async (email, subjectPart, count = 1) => {
  const m = await waitForMails(email, subjectPart, count);
  assert.ok(m.length >= count, `${email} için '${subjectPart}' e-postası yok (bulunan: ${m.length})`);
  return codeOf(m[m.length - 1]);
};
export const VERIFY = 'doğrulayın';
export const RESET = 'Şifre sıfırlama';

// Bekleme süresini (cooldown) atlamak için kodun created_at değerini geriye al.
export const backdateAuthTokens = (userId, seconds = 120) =>
  sql('UPDATE auth_tokens SET created_at = created_at - INTERVAL ? SECOND WHERE user_id = ?', [seconds, userId]);

export const login = (email, password = PASSWORD, headers) =>
  api('/auth/login', { method: 'POST', body: { email, password }, headers });
export const refresh = (refresh_token) => api('/auth/refresh', { method: 'POST', body: { refresh_token } });
export const logout = (refresh_token, all_sessions) =>
  api('/auth/logout', { method: 'POST', body: all_sessions === undefined ? { refresh_token } : { refresh_token, all_sessions } });
export const reg = (body) => api('/auth/register', { method: 'POST', body });
export const userRow = async (id) => (await sql('SELECT * FROM users WHERE id = ?', [id]))[0];

// Sahte (imzalı) JWT üretici. Süre geçmişi/eksik alan denemeleri için jsonwebtoken doğrudan kullanılır.
export const signRaw = (payload, opts = {}, secret = env.JWT_SECRET) => jwt.sign(payload, secret, opts);
export const b64u = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');

// Deterministik sentetik veri: tek kullanıcıya tüm tabloları dolduran "dolu hesap".
// Bir veri sahibi + (opsiyonel) onu takip eden follower + ikinci profil + olay + kişi + push + destek talebi.
let popSeq = 0;
export const populateOwner = async ({ withFollower = true, measurements = 7 } = {}) => {
  const o = await ownerWithDevice();
  const tag = `${process.pid}x${++popSeq}x${Date.now().toString(36)}`;
  const pii = {
    email: o.email, fullName: `Gizli Ad ${tag}`, firstName: `Isim${tag}`, lastName: `Soyad${tag}`, description: `ozel saglik notu ${tag}`,
    phone: `+905${String(Date.now()).slice(-7)}${popSeq % 10}`, contactName: `Yakin ${tag}`,
    ticketSubject: `gizli konu ${tag}`, ticketMessage: `gizli mesaj ${tag}`, deviceName: `Bileklik ${tag}`,
  };
  const out = { owner: o, profileId: o.profileId, deviceId: o.deviceId, pii };
  await sql('UPDATE users SET full_name = ? WHERE id = ?', [pii.fullName, o.id]);
  await sql('UPDATE devices SET name = ? WHERE id = ?', [pii.deviceName, o.deviceId]);
  const pu = await api(`/profiles/${o.profileId}`, { method: 'PUT', token: o.token, body: { first_name: pii.firstName, last_name: pii.lastName, description: pii.description } });
  assert.equal(pu.status, 200, pu.text);

  const ms = Array.from({ length: measurements }, (_, i) => sample({ sample_id: `${uniq('AM')}-${i}`, measured_at: new Date(Date.now() - 60000 - i * 1000).toISOString() }));
  const mr = await api(`/me/devices/${o.deviceId}/measurements`, { method: 'POST', token: o.token, body: { measurements: ms } });
  assert.ok([200, 201].includes(mr.status), `measurements: ${mr.text}`);

  const ev = await api(`/me/devices/${o.deviceId}/events`, {
    method: 'POST', token: o.token,
    body: { event_key: uniq('ek'), event_type: 'fall', detected_at: new Date(Date.now() - 2000).toISOString(), activity_code: 'slow_walk' },
  });
  assert.equal(ev.status, 201, ev.text);
  out.eventId = ev.json.data.event.id;

  const ct = await api('/me/contacts', { method: 'POST', token: o.token, body: { full_name: pii.contactName, phone_number: pii.phone, priority: 1 } });
  assert.equal(ct.status, 201, ct.text);
  out.contactId = ct.json.data.id ?? ct.json.data.contact?.id;

  const pt = await api('/me/push-tokens', { method: 'POST', token: o.token, body: { provider: 'fcm', platform: 'android', installation_id: uniq('inst'), token: `TOK${uniq('t')}` } });
  assert.equal(pt.status, 201, pt.text);
  pii.pushToken = (await sql('SELECT installation_id FROM push_tokens WHERE user_id = ?', [o.id]))[0].installation_id;
  out.pushId = pt.json.data.id ?? pt.json.data.push_token?.id;

  const np = await api('/me/notification-preferences', {
    method: 'PUT', token: o.token,
    body: { push_enabled: true, sos_enabled: true, fall_enabled: true, critical_enabled: true, warning_enabled: true, sound_enabled: true, vibration_enabled: true },
  });
  assert.equal(np.status, 200, np.text);

  const tk = await api('/support/tickets', { method: 'POST', token: o.token, body: { category: 'bug', subject: pii.ticketSubject, message: pii.ticketMessage, os_version: 'Android 14', device_model: 'Pixel 7' } });
  assert.equal(tk.status, 201, tk.text);
  out.ticketId = tk.json.data.id ?? tk.json.data.ticket?.id;

  // Bağlantı günlüğü + ayar senkronu (device_connection_events, device_config_sync)
  const st = await api(`/me/devices/${o.deviceId}/status`, {
    method: 'POST', token: o.token,
    body: { battery_level: null, connection_events: [{ event_id: uniq('ce'), event_type: 'connected', occurred_at: new Date(Date.now() - 5000).toISOString() }] },
  });
  assert.equal(st.status, 200, st.text);
  const cfg = await api(`/profiles/${o.profileId}/thresholds/sync`, { method: 'POST', token: o.token, body: { device_id: o.deviceId, config_version: 1, status: 'CFG_READY' } });
  out.cfgStatus = cfg.status;

  // Profil fotoğrafı (gerçek dosya; hesap silinince diskten kalkmalı)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const fd = new FormData();
  fd.append('photo', new Blob([png], { type: 'image/png' }), 'a.png');
  const { baseUrl } = await import('../harness.mjs');
  const up = await fetch(`${baseUrl}/profiles/${o.profileId}/photo`, { method: 'PUT', headers: { Authorization: `Bearer ${o.token}` }, body: fd });
  assert.equal(up.status, 200, await up.text());
  out.photoKey = (await sql('SELECT photo_key FROM profiles WHERE id = ?', [o.profileId]))[0].photo_key;

  if (withFollower) {
    const f = await register({ role: 'follower' });
    const inv = await api('/me/access', { method: 'POST', token: o.token, body: { viewer_id: f.id, profile_id: o.profileId } });
    assert.equal(inv.status, 201, inv.text);
    const acc = await api(`/me/access/${inv.json.data.id}`, { method: 'PUT', token: f.token, body: { action: 'accept' } });
    assert.equal(acc.status, 200, acc.text);
    out.follower = f; out.accessId = inv.json.data.id;
    const fp = await api('/me/push-tokens', { method: 'POST', token: f.token, body: { provider: 'fcm', platform: 'android', installation_id: uniq('instf'), token: `TOK${uniq('f')}` } });
    assert.equal(fp.status, 201, fp.text);
  }
  return out;
};

// Bir kullanıcıya ait satır sayıları (silme / purge sonrası karşılaştırma için).
const COUNT_QUERIES = {
  users: ['SELECT COUNT(*) c FROM users WHERE id = ?'],
  refresh_tokens: ['SELECT COUNT(*) c FROM refresh_tokens WHERE user_id = ?'],
  auth_tokens: ['SELECT COUNT(*) c FROM auth_tokens WHERE user_id = ?'],
  push_tokens: ['SELECT COUNT(*) c FROM push_tokens WHERE user_id = ?'],
  contacts: ['SELECT COUNT(*) c FROM contacts WHERE user_id = ?'],
  thresholds: ['SELECT COUNT(*) c FROM thresholds WHERE user_id = ?'],
  fall_thresholds: ['SELECT COUNT(*) c FROM fall_thresholds WHERE user_id = ?'],
  profile_thresholds: ['SELECT COUNT(*) c FROM profile_thresholds WHERE user_id = ?'],
  profile_fall_thresholds: ['SELECT COUNT(*) c FROM profile_fall_thresholds WHERE profile_id IN (SELECT id FROM profiles WHERE user_id = ?)'],
  events: ['SELECT COUNT(*) c FROM events WHERE user_id = ?'],
  event_conditions: ['SELECT COUNT(*) c FROM event_conditions WHERE user_id = ?'],
  event_ingestions: ['SELECT COUNT(*) c FROM event_ingestions WHERE user_id = ?'],
  measurements: ['SELECT COUNT(*) c FROM measurements WHERE device_id IN (SELECT id FROM devices WHERE user_id = ?)'],
  device_connection_events: ['SELECT COUNT(*) c FROM device_connection_events WHERE user_id = ?'],
  device_config_sync: ['SELECT COUNT(*) c FROM device_config_sync WHERE user_id = ?'],
  push_deliveries: ['SELECT COUNT(*) c FROM push_deliveries WHERE recipient_user_id = ? OR notification_id IN (SELECT id FROM notifications WHERE event_id IN (SELECT id FROM events WHERE user_id = ?))', 2],
  notifications: ['SELECT COUNT(*) c FROM notifications WHERE recipient_user_id = ? OR event_id IN (SELECT id FROM events WHERE user_id = ?)', 2],
  notification_preferences: ['SELECT COUNT(*) c FROM notification_preferences WHERE user_id = ?'],
  access_permissions: ['SELECT COUNT(*) c FROM access_permissions WHERE owner_id = ? OR viewer_id = ?', 2],
  profiles: ['SELECT COUNT(*) c FROM profiles WHERE user_id = ?'],
  devices: ['SELECT COUNT(*) c FROM devices WHERE user_id = ?'],
  device_assignments: ['SELECT COUNT(*) c FROM device_assignments WHERE user_id = ?'],
  device_transfers: ['SELECT COUNT(*) c FROM device_transfers WHERE from_user_id = ? OR to_user_id = ?', 2],
  support_tickets: ['SELECT COUNT(*) c FROM support_tickets WHERE user_id = ?'],
};
export const counts = async (userId) => {
  const out = {};
  for (const [k, [q, n = 1]] of Object.entries(COUNT_QUERIES)) out[k] = Number((await sql(q, Array(n).fill(userId)))[0].c);
  return out;
};
// Tüm kullanıcıların satır sayısı (başkalarının verisine dokunulmadığını doğrulamak için)
export const countsMany = async (ids) => {
  const out = {};
  for (const id of ids) out[id] = await counts(id);
  return out;
};

// Tüm metin sütunlarında verilen ipuçlarını arar: [{ table, column, needle }]
export const leakScan = async (needles) => {
  const cols = await sql(`SELECT TABLE_NAME t, COLUMN_NAME c FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND DATA_TYPE IN ('char','varchar','text','tinytext','mediumtext','longtext','json')`);
  const hits = [];
  for (const { t: tb, c } of cols) {
    for (const n of needles.filter(Boolean)) {
      const like = `%${String(n).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      const [r] = await pool.query(`SELECT COUNT(*) k FROM \`${tb}\` WHERE CAST(\`${c}\` AS CHAR) LIKE ?`, [like]);
      if (Number(r[0].k) > 0) hits.push({ table: tb, column: c, needle: n });
    }
  }
  return hits;
};
