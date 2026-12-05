// Belge–kod uyum kontrolü: endpoint.md içindeki GET yanıt örneklerinin anahtarlarını canlı yanıtlarla karşılaştırır.
// Önce testleri çalıştırın (örnek veriyi oluşturur), sonra: DB_NAME=ulgen_test NODE_ENV=test ENABLE_EVENT_WORKER=false node tests/contract.check.mjs
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path';
const root = process.cwd();
const { default: app } = await import(path.join(root, 'src/app.js'));
const { default: pool } = await import(path.join(root, 'src/config/db.js'));
const { generateToken } = await import(path.join(root, 'src/utils/jwt.js'));
const doc = fs.readFileSync('endpoint.md', 'utf8').split('\n');
// "**GET** `/me/...`" başlığından sonraki ilk ```json bloğu = cevap örneği
const examples = {};
for (let i = 0; i < doc.length; i++) {
  const m = doc[i].match(/^\*\*GET\*\* `([^`?]+)/);
  if (!m || m[1].startsWith('/users') || m[1].endsWith('/photo')) continue;
  let j = i; while (j < doc.length && doc[j] !== '```json') j++;
  if (j >= doc.length) continue;
  let k = j + 1; const buf = []; while (doc[k] !== '```') buf.push(doc[k++]);
  const parsed = JSON.parse(buf.join('\n'));
  if (parsed.success !== undefined) examples[m[1]] = parsed;
}
const shape = (v) => Array.isArray(v) ? (v.length ? [shape(v[0])] : []) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, shape(v[k])])) : null;
const diff = (a, b, p = '') => {
  const out = [];
  if (Array.isArray(a) || Array.isArray(b)) { if (Array.isArray(a) && Array.isArray(b) && a.length && b.length) out.push(...diff(a[0], b[0], p + '[0]')); return out; }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of Object.keys(a)) if (!(k in b)) out.push(`belgede var, kodda yok: ${p}.${k}`); else out.push(...diff(a[k], b[k], `${p}.${k}`));
    for (const k of Object.keys(b)) if (!(k in a)) out.push(`kodda var, belgede yok: ${p}.${k}`);
  }
  return out;
};
const [[u]] = await pool.query("SELECT id FROM users WHERE email='meryem@example.com'");
const [[v]] = await pool.query("SELECT id FROM users WHERE email='ahmet@example.com'");
const [[pu]] = await pool.query("SELECT u.id, MIN(p.id) pid FROM users u JOIN profiles p ON p.user_id = u.id AND p.deleted_at IS NULL WHERE u.email='profil@example.com' GROUP BY u.id");
const [[ev]] = await pool.query('SELECT MIN(id) id FROM events WHERE user_id = ?', [u.id]);
const [[dc]] = await pool.query('SELECT user_id, device_id FROM device_connection_events ORDER BY id LIMIT 1');
const [[st]] = await pool.query('SELECT user_id, id FROM support_tickets WHERE content_deleted_at IS NULL ORDER BY id LIMIT 1');
// Erişim token'ı yalnızca açık bir oturum ailesiyle (fid) ve güncel token_version (tv) ile geçerlidir.
const toks = {};
for (const id of new Set([u.id, v.id, pu.id, dc.user_id, st.user_id].map(String))) {
  const [[row]] = await pool.query('SELECT token_version FROM users WHERE id = ?', [id]);
  const [[fam]] = await pool.query('SELECT family_id FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY id DESC LIMIT 1', [id]);
  if (!fam) throw new Error(`Kullanıcı ${id} için açık oturum yok; önce npm test çalıştırın.`);
  toks[id] = generateToken({ userId: id, tv: Number(row.token_version), fid: fam.family_id });
}
const tok = (id) => toks[String(id)];
const s = http.createServer(app); await new Promise(r => s.listen(0, '127.0.0.1', r));
const b = `http://127.0.0.1:${s.address().port}/api/v1`;
let bad = 0;
for (const [p, ex] of Object.entries(examples)) {
  const url = p.replace(':activity_code', 'slow_walk').replace('{profile_id}', pu.pid).replace('{event_id}', ev.id).replace(':deviceId', dc.device_id).replace('{ticket_id}', st.id) + (p === '/app/version' ? '?platform=android&version=1.0.0' : '');
  const token = p.includes(':deviceId') ? tok(dc.user_id) : p.startsWith('/support') ? tok(st.user_id) : p.startsWith('/profiles') ? tok(pu.id) : p === '/me/notifications' || p === '/me/access' ? tok(v.id) : tok(u.id);
  const r = await fetch(b + url, { headers: { Authorization: 'Bearer ' + token } }); const j = await r.json();
  const d = diff(shape(ex.data), shape(j.data));
  if (r.status !== 200) d.unshift('HTTP ' + r.status);
  if (d.length) bad++;
  console.log(`${d.length ? '✗' : '✓'} GET ${p}${d.length ? '\n    ' + d.join('\n    ') : ''}`);
}
console.log(`\n${Object.keys(examples).length} uç karşılaştırıldı, uyumsuz: ${bad}`);
s.close(); await pool.end();
if (bad) process.exitCode = 1;
