import assert from 'node:assert/strict';
import { classifyFcmError, createFcmTransport, toFcmMessage } from '../src/push/fcm.transport.js';
import { buildPushPayload } from '../src/services/push.payload.js';

const payload = {
  title: 'Test bildirimi',
  body: 'Test mesajı',
  data: { event_id: '1' },
  android: {
    priority: 'high',
    channel_id: 'ulgen_alerts_sound_vibrate',
    tag: 'event_1',
    visibility: 'private',
  },
};

assert.deepEqual(
  classifyFcmError({ code: 'messaging/registration-token-not-registered' }),
  { ok: false, code: 'FCM_REGISTRATION_TOKEN_NOT_REGISTERED', invalidToken: true },
);
assert.deepEqual(
  classifyFcmError({ code: 'messaging/server-unavailable' }),
  { ok: false, code: 'FCM_SERVER_UNAVAILABLE', retryable: true },
);
assert.deepEqual(
  classifyFcmError({ code: 'app/network-timeout' }),
  { ok: false, code: 'FCM_NETWORK_TIMEOUT', ambiguous: true },
);

const message = toFcmMessage({ token: 'test-token', payload });
assert.equal(message.android.notification.channelId, 'ulgen_alerts_sound_vibrate');
assert.equal(message.android.notification.tag, 'event_1');
assert.equal(message.data.event_id, '1');

const transport = createFcmTransport({
  messaging: { send: async () => 'projects/vita-band/messages/test-1' },
});
assert.deepEqual(
  await transport.send({ platform: 'android', token: 'test-token', payload }),
  { ok: true, messageId: 'projects/vita-band/messages/test-1' },
);
assert.deepEqual(
  await transport.send({ platform: 'ios', token: 'test-token', payload }),
  { ok: false, code: 'UNSUPPORTED_PLATFORM' },
);

// Android kanal eşleşmesi (endpoint.md §11): manual_sos → sos, diğer kritik → alerts, uyarı → warnings.
// Saf fonksiyon testi: veritabanı ve Firebase kullanılmaz.
const note = (event_type, severity, extra = {}) => ({
  id: 7, event_id: 42, profile_id: 12, event_type, severity,
  type: event_type === 'manual_sos' ? 'sos' : event_type === 'fall' ? 'fall' : severity === 'warning' ? 'warning' : 'critical',
  delivery_stage: severity === 'warning' ? 'warning' : 'emergency',
  title: 'Başlık', message: 'Mesaj', ...extra,
});
const combos = [
  [{ sound_enabled: true, vibration_enabled: true }, 'sound_vibrate'],
  [{ sound_enabled: true, vibration_enabled: false }, 'sound_still'],
  [{ sound_enabled: false, vibration_enabled: true }, 'silent_vibrate'],
  [{ sound_enabled: false, vibration_enabled: false }, 'silent_still'],
];
const reference = buildPushPayload(note('fall', 'critical'), combos[0][0]);
for (const [prefs, suffix] of combos) {
  const sos = buildPushPayload(note('manual_sos', 'critical'), prefs);
  assert.equal(sos.android.channel_id, `ulgen_sos_${suffix}`, `SOS ${suffix}`);
  assert.equal(toFcmMessage({ token: 't', payload: sos }).android.notification.channelId, `ulgen_sos_${suffix}`);
  // Kanal dışındaki alanlar değişmez.
  assert.equal(sos.android.priority, 'high');
  assert.equal(sos.android.sound_enabled, prefs.sound_enabled);
  assert.equal(sos.android.vibration_enabled, prefs.vibration_enabled);
  assert.equal(sos.ios.priority, 10);
  assert.equal(sos.ios.sound, prefs.sound_enabled ? 'default' : null);
  for (const type of ['fall', 'high_heart_rate', 'low_heart_rate', 'low_spo2']) {
    assert.equal(buildPushPayload(note(type, 'critical'), prefs).android.channel_id, `ulgen_alerts_${suffix}`, `${type} critical ${suffix}`);
    assert.equal(buildPushPayload(note(type, 'warning'), prefs).android.channel_id, `ulgen_warnings_${suffix}`, `${type} warning ${suffix}`);
  }
}
// Geri sayım aşamasındaki kritik düşme de alerts kanalındadır.
assert.equal(buildPushPayload(note('fall', 'critical', { delivery_stage: 'countdown' }), combos[0][0]).android.channel_id, 'ulgen_alerts_sound_vibrate');
// Test olayı (is_test) kanalı değiştirmez; alıcı kısıtı notification.policy'de uygulanır.
assert.equal(buildPushPayload(note('manual_sos', 'critical', { is_test: 1 }), combos[0][0]).android.channel_id, 'ulgen_sos_sound_vibrate');
// SOS payload'ı, kanal dışında, aynı kimlikli kritik düşmeyle aynı alan kümesini taşır.
const sosRef = buildPushPayload(note('manual_sos', 'critical'), combos[0][0]);
assert.deepEqual(Object.keys(sosRef.data), Object.keys(reference.data));
assert.deepEqual({ ...sosRef.android, channel_id: null }, { ...reference.android, channel_id: null });
assert.deepEqual(sosRef.ios, reference.ios);

console.log('FCM transport contract checks passed');
