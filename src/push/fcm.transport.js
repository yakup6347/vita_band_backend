import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';

const INVALID_TOKEN = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

const RETRYABLE = new Set([
  'messaging/server-unavailable',
  'messaging/internal-error',
  'messaging/message-rate-exceeded',
  'messaging/device-message-rate-exceeded',
  'messaging/quota-exceeded',
]);

const AMBIGUOUS = new Set([
  'app/network-error',
  'app/network-timeout',
]);

const toCode = (firebaseCode) =>
  (`FCM_${String(firebaseCode || 'UNKNOWN')}`
    .replace(/^FCM_messaging\//, 'FCM_')
    .replace(/^FCM_app\//, 'FCM_')
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '_')
    .slice(0, 64));

export const classifyFcmError = (error) => {
  const firebaseCode = error?.code;
  const code = toCode(firebaseCode);

  if (INVALID_TOKEN.has(firebaseCode)) return { ok: false, code, invalidToken: true };
  if (RETRYABLE.has(firebaseCode)) return { ok: false, code, retryable: true };
  if (AMBIGUOUS.has(firebaseCode) || !firebaseCode) return { ok: false, code, ambiguous: true };

  // Yapılandırma ve kimlik bilgisi hatalarında token silinmez.
  return { ok: false, code };
};

export const toFcmMessage = ({ token, payload }) => ({
  token,
  notification: { title: payload.title, body: payload.body },
  data: payload.data,
  android: {
    priority: payload.android.priority,
    ttl: 10 * 60 * 1000,
    notification: {
      channelId: payload.android.channel_id,
      tag: payload.android.tag,
      visibility: payload.android.visibility,
    },
  },
});

export const createFcmTransport = ({ messaging } = {}) => {
  let client = messaging;

  const getClient = () => {
    if (!client) {
      if (!getApps().length) initializeApp({ credential: applicationDefault() });
      client = getMessaging();
    }
    return client;
  };

  return {
    async send({ platform, token, payload, signal }) {
      if (platform !== 'android') return { ok: false, code: 'UNSUPPORTED_PLATFORM' };
      if (signal?.aborted) return { ok: false, code: 'SEND_ABORTED', ambiguous: true };

      try {
        const messageId = await getClient().send(toFcmMessage({ token, payload }));
        return { ok: true, messageId };
      } catch (error) {
        // Firebase hata mesajları token içerebilir; ham hatayı loglamıyoruz.
        return classifyFcmError(error);
      }
    },
  };
};
