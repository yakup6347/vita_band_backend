// devices uçları QA yardımcıları: şekil karşılaştırma (endpoint.md örnekleriyle anahtar kümesi + tür).
import assert from 'node:assert/strict';

export const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const ID = /^[1-9]\d*$/;

// Tür belirteçleri: 'id' | 'idn' (id veya null) | 'iso' | 'ison' | 'str' | 'strn' | 'int' | 'intn' | 'bool' | 'booln' | 'null' | nesne | dizi
const checkers = {
  id: (v) => typeof v === 'string' && ID.test(v),
  idn: (v) => v === null || (typeof v === 'string' && ID.test(v)),
  iso: (v) => typeof v === 'string' && ISO.test(v),
  ison: (v) => v === null || (typeof v === 'string' && ISO.test(v)),
  str: (v) => typeof v === 'string',
  strn: (v) => v === null || typeof v === 'string',
  int: (v) => Number.isInteger(v),
  intn: (v) => v === null || Number.isInteger(v),
  bool: (v) => typeof v === 'boolean',
  booln: (v) => v === null || typeof v === 'boolean',
  null: (v) => v === null,
};

export const shape = (actual, spec, path = '$') => {
  if (typeof spec === 'string') {
    assert.ok(checkers[spec](actual), `${path}: '${spec}' bekleniyordu, gelen ${JSON.stringify(actual)}`);
    return;
  }
  if (Array.isArray(spec)) {
    assert.ok(Array.isArray(actual), `${path}: dizi bekleniyordu`);
    for (let i = 0; i < actual.length; i++) shape(actual[i], spec[0], `${path}[${i}]`);
    return;
  }
  assert.ok(actual && typeof actual === 'object' && !Array.isArray(actual), `${path}: nesne bekleniyordu, gelen ${JSON.stringify(actual)}`);
  const a = Object.keys(actual).sort();
  const e = Object.keys(spec).sort();
  assert.deepEqual(a, e, `${path}: anahtar kümesi farklı (eksik: ${e.filter((k) => !a.includes(k))}; fazla: ${a.filter((k) => !e.includes(k))})`);
  for (const k of e) shape(actual[k], spec[k], `${path}.${k}`);
};

export const CONNECTION = {
  ble_status: 'str', ble_state_changed_at: 'ison', last_ble_connected_at: 'ison',
  last_ble_disconnected_at: 'ison', last_disconnect_reason: 'strn', last_disconnect_unexpected: 'booln',
  transfer_status: 'str', last_data_received_at: 'ison', last_status_at: 'ison',
};
export const DEVICE = {
  id: 'id', user_id: 'id', device_code: 'str', name: 'str', profile_id: 'idn', paired_at: 'ison',
  battery_level: 'intn', firmware_version: 'strn', active_activity_code: 'strn', applied_config_version: 'intn',
  last_seen_at: 'ison', is_connected: 'bool', connection: CONNECTION, is_active: 'bool', created_at: 'iso', updated_at: 'iso',
};
export const ENVELOPE_KEYS = ['data', 'message', 'success'];
export const ERR_KEYS = ['error', 'message', 'success'];

export const okEnv = (r, status = 200, message) => {
  assert.equal(r.status, status, `HTTP ${r.status}: ${r.text}`);
  assert.deepEqual(Object.keys(r.json).sort(), ENVELOPE_KEYS, 'zarf anahtarları');
  assert.equal(r.json.success, true);
  assert.equal(typeof r.json.message, 'string');
  if (message) assert.equal(r.json.message, message);
  assert.match(r.headers.get('content-type') || '', /application\/json/);
};
export const errEnv = (r, status, code) => {
  assert.equal(r.status, status, `HTTP ${r.status}: ${r.text}`);
  assert.deepEqual(Object.keys(r.json).sort(), ERR_KEYS, 'hata zarfı anahtarları');
  assert.equal(r.json.success, false);
  assert.equal(r.json.error.code, code);
  assert.deepEqual(Object.keys(r.json.error).sort(), ['code', 'details']);
};
export const fieldErr = (r, field) => {
  errEnv(r, 422, 'VALIDATION_ERROR');
  assert.ok(Array.isArray(r.json.error.details), 'details dizi olmalı');
  assert.ok(r.json.error.details.some((d) => d.field === field), `details içinde field=${field} yok: ${JSON.stringify(r.json.error.details)}`);
};
