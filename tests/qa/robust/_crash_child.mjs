// crash.test.mjs tarafından ayrı süreçte çalıştırılır: tek bir isteği gönderir ve sonucu yazdırır.
// Süreç istek sırasında ölürse (V8 fatal) üst süreç bunu çıkış koduyla görür.
import { start, stop, api, register, uniq } from '../harness.mjs';
const which = process.argv[2];
await start();
const pw = process.argv[3] ? JSON.parse(`"${process.argv[3]}"`) : '\ud800';
const raw = (o) => JSON.stringify(o).replace('"@@"', `"${process.argv[3] || '\\ud800'}"`);
let r;
if (which === 'login') {
  const u = await register();
  r = await api('/auth/login', { method: 'POST', body: `{"email":"${u.email}","password":"${process.argv[3] || '\\ud800'}"}` });
} else if (which === 'login-unknown-email') {
  r = await api('/auth/login', { method: 'POST', body: `{"email":"nobody@example.com","password":"${process.argv[3] || '\\ud800'}"}` });
} else if (which === 'register') {
  r = await api('/auth/register', { method: 'POST', body: `{"full_name":"X","email":"${uniq('c')}@example.com","password":"abcd${process.argv[3] || '\\ud800'}${process.argv[3] || '\\ud800'}"}` });
} else if (which === 'reset') {
  r = await api('/auth/reset-password', { method: 'POST', body: `{"token":"ABCDEF","new_password":"abcdef\\ud800"}` });
} else if (which === 'delete-me') {
  const u = await register();
  r = await api('/users/me', { method: 'DELETE', token: u.token, body: `{"password":"${process.argv[3] || '\\ud800'}"}` });
} else if (which === 'transfer-initiate') {
  const u = await register();
  const d = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: uniq('GB'), name: 'C' } });
  r = await api(`/devices/${d.json.data.device.id}/transfer`, { method: 'PUT', token: u.token, body: `{"action":"initiate","to_email":"a@example.com","password":"${process.argv[3] || '\\ud800'}"}` });
}
console.log(`RESULT ${r.status} ${JSON.stringify(r.json?.error?.code ?? null)}`);
await stop();
