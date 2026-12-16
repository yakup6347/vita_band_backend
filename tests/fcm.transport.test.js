import assert from 'node:assert/strict';
import { classifyFcmError, createFcmTransport, toFcmMessage } from '../src/push/fcm.transport.js';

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

console.log('FCM transport contract checks passed');
