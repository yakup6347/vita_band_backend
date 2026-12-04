// Tek bir eşleşmemiş UTF-16 surrogate içeren şifre, bcryptjs 2.4.3'te V8 "Fatal JavaScript invalid size error" ile tüm Node
// sürecini öldürür. Test her uç için sunucuyu ayrı süreçte çalıştırır ve sürecin ayakta kalıp 4xx döndürmesini bekler.
// Çalıştır: QA_DB=qa_robust_test node tests/qa/robust/crash.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const run = (which, pw) => {
  const r = spawnSync(process.execPath, [path.join(here, '_crash_child.mjs'), which, ...(pw ? [pw] : [])], { env: process.env, encoding: 'utf8', timeout: 60000 });
  const m = /RESULT (\d+)/.exec(r.stdout || '');
  return { code: r.status, signal: r.signal, status: m ? Number(m[1]) : null, out: (r.stdout + r.stderr).slice(-300) };
};
const cases = [
  ['POST /auth/login (tanınan e-posta, şifre "\\ud800")', 'login'],
  ['POST /auth/login (bilinmeyen e-posta, kimlik doğrulamasız)', 'login-unknown-email'],
  ['POST /auth/register (şifre "abcd\\ud800\\ud800")', 'register'],
  ['POST /auth/reset-password (new_password eşleşmemiş surrogate)', 'reset'],
  ['DELETE /users/me (password "\\ud800")', 'delete-me'],
  ['PUT /devices/:id/transfer initiate (password "\\ud800")', 'transfer-initiate'],
];
let failed = 0;
for (const [title, which] of cases) {
  const r = run(which);
  try {
    assert.equal(r.signal, null, `süreç sinyalle öldü: ${r.signal}\n${r.out}`);
    assert.equal(r.code, 0, `süreç çökti (çıkış kodu ${r.code}); istek yanıtı alınamadı.\n${r.out}`);
    assert.ok(r.status >= 400 && r.status < 500, `4xx beklenir, gelen ${r.status}`);
    console.log(`  ✓ ${title}`);
  } catch (e) { failed += 1; console.log(`  ✗ ${title}\n      ${String(e.message).split('\n').join('\n      ')}`); }
}
console.log(`\ncrash: ${cases.length - failed}/${cases.length} geçti`);
if (failed) process.exitCode = 1;
