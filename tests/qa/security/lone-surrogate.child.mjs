// Alt süreç: tek bir parola uç noktasına tek başına gönderilmiş lone surrogate. Çökerse RESULT satırı yazılmaz.
import { api, runSuite, register } from '../harness.mjs';
const which = process.env.WHICH;
await runSuite('probe', [['p', async () => {
  const u = await register(); const rcv = await register();
  const pw = 'StrongPassword123\ud800';
  const d = await api('/me/devices', { method: 'POST', token: u.token, body: { device_code: 'GBX' + Date.now(), name: 'x' } });
  const calls = {
    login: () => api('/auth/login', { method: 'POST', body: { email: 'nobody@example.com', password: pw } }),
    register: () => api('/auth/register', { method: 'POST', body: { full_name: 'x', email: `p${Date.now()}@example.com`, password: pw } }),
    reset: () => api('/auth/reset-password', { method: 'POST', body: { token: 'AAAAAAAAAAAA', new_password: pw } }),
    delete: () => api('/users/me', { method: 'DELETE', token: u.token, body: { password: pw } }),
    transfer: () => api(`/devices/${d.json.data.device.id}/transfer`, { method: 'PUT', token: u.token, body: { action: 'initiate', to_email: rcv.email, password: pw } }),
  };
  const r = await calls[which](); console.log(`RESULT ${which} ${r.status}`);
}]]);
