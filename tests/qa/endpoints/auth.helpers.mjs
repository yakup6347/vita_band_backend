// auth.test.mjs için ortak yardımcılar: zarf/şekil denetleyicileri.
import assert from 'node:assert/strict';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ID = /^[1-9]\d*$/;

const checkType = (v, t, where) => {
  const alts = t.split('|');
  const ok = alts.some((a) => {
    switch (a) {
      case 'id': return typeof v === 'string' && ID.test(v);
      case 'iso': return typeof v === 'string' && ISO.test(v) && !Number.isNaN(Date.parse(v));
      case 'bool': return typeof v === 'boolean';
      case 'str': return typeof v === 'string';
      case 'int': return Number.isInteger(v);
      case 'null': return v === null;
      case 'obj': return v !== null && typeof v === 'object' && !Array.isArray(v);
      case 'arr': return Array.isArray(v);
      default: throw new Error(`bilinmeyen tür ${a}`);
    }
  });
  assert.ok(ok, `${where}: beklenen ${t}, gelen ${JSON.stringify(v)}`);
};

// Anahtar kümesi birebir aynı (eksik VE fazla anahtar hata) + tür denetimi.
export const shape = (obj, spec, where = 'obj') => {
  assert.ok(obj !== null && typeof obj === 'object' && !Array.isArray(obj), `${where}: nesne değil (${JSON.stringify(obj)})`);
  const got = Object.keys(obj).sort();
  const want = Object.keys(spec).sort();
  assert.deepEqual(got, want, `${where}: anahtar kümesi farklı\n  gelen: ${got}\n  beklenen: ${want}`);
  for (const k of want) checkType(obj[k], spec[k], `${where}.${k}`);
};

export const USER_SPEC = {
  id: 'id', full_name: 'str', email: 'str', role: 'str', is_active: 'bool',
  email_verified: 'bool', email_verified_at: 'iso|null', created_at: 'iso', updated_at: 'iso',
};
export const LOGIN_SPEC = {
  access_token: 'str', token_type: 'str', expires_in: 'int', refresh_token: 'str', refresh_expires_in: 'int', user: 'obj',
};
export const TICKET_SPEC = {
  id: 'id', category: 'str', subject: 'str', message: 'str', error_code: 'str|null', app_version: 'str|null',
  platform: 'str|null', os_version: 'str|null', device_model: 'str|null', status: 'str', created_at: 'iso', updated_at: 'iso',
};

// Başarı zarfı: {success:true, message, data}; mesaj verilirse birebir karşılaştırılır.
export const okEnv = (r, status, message) => {
  assert.equal(r.status, status, `HTTP ${r.status}: ${r.text?.slice(0, 300)}`);
  assert.ok(r.json, `JSON değil: ${r.text?.slice(0, 200)}`);
  assert.deepEqual(Object.keys(r.json).sort(), ['data', 'message', 'success'], 'başarı zarfı anahtarları');
  assert.equal(r.json.success, true);
  assert.equal(typeof r.json.message, 'string');
  if (message !== undefined) assert.equal(r.json.message, message);
  return r.json.data;
};

// Hata zarfı: {success:false, message, error:{code, details}}
export const errEnv = (r, status, code, field) => {
  assert.equal(r.status, status, `HTTP ${r.status} (beklenen ${status}): ${r.text?.slice(0, 300)}`);
  assert.ok(r.json, `JSON değil: ${r.text?.slice(0, 200)}`);
  assert.deepEqual(Object.keys(r.json).sort(), ['error', 'message', 'success'], 'hata zarfı anahtarları');
  assert.equal(r.json.success, false);
  assert.equal(typeof r.json.message, 'string');
  assert.deepEqual(Object.keys(r.json.error).sort(), ['code', 'details'], 'error anahtarları');
  assert.equal(r.json.error.code, code);
  if (field !== undefined) {
    const d = r.json.error.details;
    assert.ok(Array.isArray(d), `details dizi değil: ${JSON.stringify(d)}`);
    assert.ok(d.some((x) => x.field === field && typeof x.reason === 'string'), `details'te '${field}' yok: ${JSON.stringify(d)}`);
  }
  return r.json.error;
};
