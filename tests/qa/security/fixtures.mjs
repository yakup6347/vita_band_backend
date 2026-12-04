// Güvenlik QA ortak kurulumu: aktörler ve veri. Harness'ten SONRA import edilmelidir.
import assert from 'node:assert/strict';
import { api, register, sample, uniq, iso, pool } from '../harness.mjs';
import * as H from '../harness.mjs';

export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

export const ACTORS = ['anon', 'A', 'B', 'F1', 'F2', 'F3', 'F4', 'M1'];

// Çok parçalı fotoğraf yükleme (harness api() yalnız JSON gönderir)
export const upload = async (profileId, buf, { token, field = 'photo', filename = 'a.png', type = 'image/png', extra = false } = {}) => {
  const fd = new FormData();
  fd.append(field, new Blob([buf], { type }), filename);
  if (extra) fd.append('photo', new Blob([buf], { type }), 'b.png');
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${H.baseUrl}/profiles/${profileId}/photo`, { method: 'PUT', headers, body: fd });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, text, headers: res.headers };
};

const mkProfile = async (u, name) => {
  const r = await api('/profiles', { method: 'POST', token: u.token, body: { first_name: name, last_name: 'Soyad' } });
  assert.equal(r.status, 201, r.text);
  return r.json.data.profile.id;
};
const mkDevice = async (u, profileId) => {
  const d = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: uniq('GBSEC'), name: 'Bileklik' } });
  assert.equal(d.status, 201, d.text);
  const p = await api(`/profiles/${profileId}/devices`, { method: 'POST', token: u.token, body: { device_id: d.json.data.device.id } });
  assert.equal(p.status, 201, p.text);
  return { id: d.json.data.device.id, code: d.json.data.device.device_code };
};
const sos = async (u, deviceId, key) => {
  const r = await api(`/me/devices/${deviceId}/events`, { method: 'POST', token: u.token, body: { event_key: key, event_type: 'manual_sos', detected_at: iso(-500), activity_code: 'rest' } });
  assert.equal(r.status, 201, r.text);
  return r.json.data.event.id;
};
export const invite = async (owner, viewer, profileId) => {
  const r = await api('/me/access', { method: 'POST', token: owner.token, body: { viewer_id: viewer.id, profile_id: profileId } });
  assert.ok([200, 201].includes(r.status), r.text);
  return r.json.data.id;
};
export const accept = async (viewer, accessId) => {
  const r = await api(`/me/access/${accessId}`, { method: 'PUT', token: viewer.token, body: { action: 'accept' } });
  assert.equal(r.status, 200, r.text);
};
export const revoke = async (u, accessId) => {
  const r = await api(`/me/access/${accessId}`, { method: 'DELETE', token: u.token });
  assert.equal(r.status, 200, r.text);
};

// Dünya: sahip A (2 profil, 2 bileklik, ölçüm, olay, kişi, bildirim, destek, push), sahip B,
// F1 (p1 kabul), F2 (p1 bekleyen), F3 (p1 kabul sonra iptal), F4 (yalnız p2), M1 (monitored rolde p1 izinli).
export const buildWorld = async () => {
  const W = { tag: uniq('W') };
  const mk = async (role, nm) => ({ ...(await register({ role, name: `NAME-${nm}-${W.tag}`, email: `${nm.toLowerCase()}-${W.tag}@example.com`.toLowerCase() })), nm });
  W.A = await mk(undefined, 'OWNERA');
  W.B = await mk(undefined, 'OWNERB');
  for (const n of ['F1', 'F2', 'F3', 'F4']) W[n] = await mk('follower', n);
  W.M1 = await mk('monitored', 'M1');
  W.actors = { anon: { token: undefined }, A: W.A, B: W.B, F1: W.F1, F2: W.F2, F3: W.F3, F4: W.F4, M1: W.M1 };

  W.p1Name = `PROF1-${W.tag}`; W.p2Name = `PROF2-${W.tag}`; W.pBName = `PROFB-${W.tag}`;
  W.p1 = await mkProfile(W.A, W.p1Name);
  W.p2 = await mkProfile(W.A, W.p2Name);
  W.pB = await mkProfile(W.B, W.pBName);
  const d1 = await mkDevice(W.A, W.p1), d2 = await mkDevice(W.A, W.p2), dB = await mkDevice(W.B, W.pB);
  W.d1 = d1.id; W.d2 = d2.id; W.dB = dB.id; W.code1 = d1.code; W.code2 = d2.code; W.codeB = dB.code;

  for (const [pid, who] of [[W.p1, W.A], [W.p2, W.A], [W.pB, W.B]]) {
    const r = await upload(pid, PNG, { token: who.token });
    assert.equal(r.status, 200, r.text);
  }

  // Erişim: kabul/bekleyen/iptal
  W.acc = {};
  W.acc.F1 = await invite(W.A, W.F1, W.p1); await accept(W.F1, W.acc.F1);
  W.acc.M1 = await invite(W.A, W.M1, W.p1); await accept(W.M1, W.acc.M1);
  W.acc.F2 = await invite(W.A, W.F2, W.p1); // bekleyen
  W.acc.F3 = await invite(W.A, W.F3, W.p1); await accept(W.F3, W.acc.F3); await revoke(W.A, W.acc.F3);
  W.acc.F4 = await invite(W.A, W.F4, W.p2); await accept(W.F4, W.acc.F4);

  // Ölçümler (p2 daha yeni → F1 p2'nin ölçümünü "son ölçüm" olarak görmemeli)
  W.hr1 = 71; W.hr2 = 92;
  const m1 = await api(`/me/devices/${W.d1}/measurements`, { method: 'POST', token: W.A.token, body: { measurements: [sample({ sample_id: `SM1-${W.tag}`, measured_at: iso(-8000), heart_rate_bpm: W.hr1 })] } });
  assert.equal(m1.status, 200, m1.text);
  const m2 = await api(`/me/devices/${W.d2}/measurements`, { method: 'POST', token: W.A.token, body: { measurements: [sample({ sample_id: `SM2-${W.tag}`, measured_at: iso(-2000), heart_rate_bpm: W.hr2 })] } });
  assert.equal(m2.status, 200, m2.text);
  const mB = await api(`/me/devices/${W.dB}/measurements`, { method: 'POST', token: W.B.token, body: { measurements: [sample({ sample_id: `SMB-${W.tag}`, heart_rate_bpm: 111 })] } });
  assert.equal(mB.status, 200, mB.text);

  // Olaylar (SOS: hemen yükseltilir, kabullü izleyicilere bildirim üretir) + bekleyen düşme
  W.key1 = `EVK1-${W.tag}`; W.key2 = `EVK2-${W.tag}`; W.keyB = `EVKB-${W.tag}`; W.key3 = `EVK3-${W.tag}`;
  W.e1 = await sos(W.A, W.d1, W.key1);
  W.e2 = await sos(W.A, W.d2, W.key2);
  W.eB = await sos(W.B, W.dB, W.keyB);
  const f = await api(`/me/devices/${W.d1}/events`, { method: 'POST', token: W.A.token, body: { event_key: W.key3, event_type: 'fall', detected_at: iso(-300), activity_code: 'rest' } });
  assert.equal(f.status, 201, f.text);
  W.e3 = f.json.data.event.id;

  // Kişi / destek / push
  W.contactName = `CONTACT-${W.tag}`; W.phone = '+90555' + String(Date.now()).slice(-7);
  const c = await api('/me/contacts', { method: 'POST', token: W.A.token, body: { full_name: W.contactName, phone_number: W.phone } });
  assert.equal(c.status, 201, c.text); W.c1 = c.json.data.contact?.id ?? c.json.data.id;
  const cB = await api('/me/contacts', { method: 'POST', token: W.B.token, body: { full_name: `CONTACTB-${W.tag}`, phone_number: '+90556' + String(Date.now()).slice(-7) } });
  assert.equal(cB.status, 201, cB.text);
  W.subject = `SUBJ-${W.tag}`;
  const t = await api('/support/tickets', { method: 'POST', token: W.A.token, body: { category: 'bug', subject: W.subject, message: `MSG-${W.tag}` } });
  assert.equal(t.status, 201, t.text); W.t1 = t.json.data.ticket?.id ?? t.json.data.id;
  W.pushToken = `PUSHSECRET${W.tag.replace(/[^A-Za-z0-9]/g, '')}`;
  const pt = await api('/me/push-tokens', { method: 'POST', token: W.A.token, body: { provider: 'fcm', platform: 'android', installation_id: `INST-${W.tag}`, token: W.pushToken } });
  assert.equal(pt.status, 201, pt.text); W.pt1 = pt.json.data.id;

  // Bildirim kimlikleri
  const ns = async (u) => (await api('/me/notifications', { token: u.token })).json.data.notifications;
  W.nA = (await ns(W.A))[0]?.id; W.nF1 = (await ns(W.F1))[0]?.id; W.nF4 = (await ns(W.F4))[0]?.id;
  assert.ok(W.nA && W.nF1 && W.nF4, 'bildirim kimlikleri üretilemedi');

  // Eşik gövdesi (A'nın profilinden alınan geçerli gövde)
  const th = await api(`/profiles/${W.p1}/thresholds`, { token: W.A.token });
  assert.equal(th.status, 200, th.text);
  const { sync, config_up_to_date, profile_id, config_version, ...rest } = th.json.data;
  W.thBody = rest;
  const probe = await api(`/profiles/${W.p1}/thresholds`, { method: 'PUT', token: W.A.token, body: W.thBody });
  W.thBodyOk = probe.status === 200;

  // Gizli değerler (yanıtlarda asla görünmemeli)
  const [[u]] = await pool.query('SELECT password_hash FROM users WHERE id = ?', [W.A.id]);
  W.secrets = [u.password_hash];
  const [rt] = await pool.query('SELECT token_hash FROM refresh_tokens WHERE user_id IN (?,?,?)', [W.A.id, W.B.id, W.F1.id]);
  for (const r of rt) if (r.token_hash) W.secrets.push(String(r.token_hash));
  const [pt2] = await pool.query('SELECT token_hash FROM push_tokens WHERE user_id = ?', [W.A.id]);
  for (const r of pt2) if (r.token_hash) W.secrets.push(String(r.token_hash));
  return W;
};

// Aktör başına, kimin hangi gizli işaretçiyi görmesine izin verildiği
export const markerRules = (W) => {
  const p1Only = [W.p1Name, W.key1, W.key3];
  const p2Only = [W.p2Name, W.key2];
  const ownerOnly = [W.contactName, W.phone, W.subject, `MSG-${W.tag}`, W.pushToken, W.A.email, `NAME-OWNERA-${W.tag}`];
  const bOnly = [W.pBName, W.keyB, `CONTACTB-${W.tag}`, W.B.email, `NAME-OWNERB-${W.tag}`, W.codeB];
  const all = { p1Only, p2Only, ownerOnly, bOnly };
  // izin verilen işaretçiler
  const allowed = {
    anon: [], B: [...bOnly], A: [...p1Only, ...p2Only, ...ownerOnly],
    F1: [...p1Only], M1: [...p1Only], F2: [], F3: [], F4: [...p2Only],
  };
  return { all, allowed, every: [...p1Only, ...p2Only, ...ownerOnly, ...bOnly] };
};
