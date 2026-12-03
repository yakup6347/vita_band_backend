import crypto from 'crypto';

// Tahmin edilemez, URL güvenli ham token (256 bit). Yalnızca kullanıcıya gönderilir, saklanmaz.
export const generateOpaqueToken = () => crypto.randomBytes(32).toString('base64url');

// Veritabanında saklanan biçim: SHA-256 küçük harf hex (64 karakter)
export const hashToken = (token) => crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');

// Oturum (refresh token ailesi) kimliği: 32 karakter hex
export const generateFamilyId = () => crypto.randomBytes(16).toString('hex');
