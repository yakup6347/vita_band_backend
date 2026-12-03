import { env } from '../config/env.js';

// E-posta gönderimi. Projede henüz SMTP/sağlayıcı yok:
//  - development: e-posta sunucu günlüğüne yazılır (kodlar dahil)
//  - test: yalnızca bellekteki outbox'a eklenir (testler kodu buradan okur)
//  - production: kod içeren içerik ASLA günlüğe yazılmaz; sağlayıcı bağlanana kadar uyarı verilir
const outbox = [];
const OUTBOX_LIMIT = 50;

export const sendMail = async ({ to, subject, text }) => {
  outbox.push({ to, subject, text, queued_at: new Date().toISOString() });
  if (outbox.length > OUTBOX_LIMIT) outbox.shift();

  if (env.NODE_ENV === 'test') return;
  if (env.IS_PROD) {
    console.warn(`⚠️ E-posta sağlayıcısı yapılandırılmadı; "${subject}" e-postası gönderilemedi.`);
    return;
  }
  console.log(`📧 [Geliştirme e-postası] Kime: ${to} | Konu: ${subject}\n${text}\n`);
};

// Yalnızca testler için
export const getOutbox = () => [...outbox];
export const clearOutbox = () => {
  outbox.length = 0;
};

const link = (path, token) =>
  env.APP_PUBLIC_URL ? `\nBağlantı: ${env.APP_PUBLIC_URL.replace(/\/$/, '')}/${path}?token=${encodeURIComponent(token)}` : '';

export const sendVerificationMail = (to, fullName, token) =>
  sendMail({
    to,
    subject: 'ÜLGEN: E-posta adresinizi doğrulayın',
    text:
      `Merhaba ${fullName},\n\nE-posta adresinizi doğrulamak için uygulamada aşağıdaki kodu kullanın ` +
      `(${env.EMAIL_VERIFICATION_TTL_HOURS} saat geçerlidir).\n\nKod: ${token}${link('verify-email', token)}\n\n` +
      'Bu işlemi siz başlatmadıysanız bu e-postayı yok sayabilirsiniz.',
  });

export const sendPasswordResetMail = (to, fullName, token) =>
  sendMail({
    to,
    subject: 'ÜLGEN: Şifre sıfırlama',
    text:
      `Merhaba ${fullName},\n\nŞifrenizi sıfırlamak için aşağıdaki kodu kullanın ` +
      `(${env.PASSWORD_RESET_TTL_MINUTES} dakika geçerlidir, tek kullanımlıktır).\n\nKod: ${token}${link('reset-password', token)}\n\n` +
      'Bu isteği siz yapmadıysanız şifreniz değişmez; bu e-postayı yok sayabilirsiniz.',
  });
