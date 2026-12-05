// Eşlenmemiş (lone) surrogate içeren parola: bcryptjs 2.4.3 süreci V8 fatal hatasıyla çökertir (uzaktan DoS).
// Her uç ayrı alt süreçte denenir; çökme sürecin sinyalle ölmesi / RESULT satırının olmaması ile görülür.
// Çalıştırma: QA_DB=qa_security_test node tests/qa/security/lone-surrogate.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import '../harness.mjs'; // QA_DB doğrulaması
import { runSuite } from '../harness.mjs';

const child = fileURLToPath(new URL('./lone-surrogate.child.mjs', import.meta.url));
const run = (which) => spawnSync(process.execPath, [child], { env: { ...process.env, WHICH: which }, encoding: 'utf8', timeout: 60000 });
const cases = ['login', 'register', 'reset', 'delete', 'transfer'].map((which) => [`lone surrogate parola: ${which} çökmez, 4xx döner`, async () => {
  const r = run(which);
  const m = /RESULT \S+ (\d+)/.exec(r.stdout || '');
  assert.ok(m, `süreç çöktü (status=${r.status}, signal=${r.signal}): ${(r.stderr || '').split('\n').find((l) => /Fatal/.test(l)) ?? ''}`);
  assert.ok(Number(m[1]) >= 400 && Number(m[1]) < 500, `beklenen 4xx, gerçek ${m[1]}`);
}]);
await runSuite('lone surrogate DoS', cases);
