import bcrypt from 'bcryptjs';

// Eşleşmemiş UTF-16 surrogate içeren metin bcryptjs içinde V8'i çökertir (SIGTRAP, tüm süreç düşer).
// Bu yüzden bcrypt'e giden her metin önce bu kontrolden geçer.
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;
const wellFormed = (s) => s.replace(/[\uD800-\uDFFF]/gu, '�');

export const isSafePasswordText = (s) => typeof s === 'string' && !LONE_SURROGATE.test(s);

export const hashPassword = async (plainPassword) => {
  if (!isSafePasswordText(plainPassword)) throw new TypeError('Geçersiz şifre metni.');
  const salt = await bcrypt.genSalt(10);
  return bcrypt.hash(plainPassword, salt);
};

// bcrypt yalnızca ilk 72 baytı kullanır: daha uzun bir metin, ilk 72 baytı doğru olan her şifreyle eşleşirdi.
export const MAX_PASSWORD_BYTES = 72;

// Güvensiz veya 72 bayttan uzun metinde de bcrypt çalışır (yanıt süresi aynı kalsın), ama sonuç her zaman false olur.
export const comparePassword = async (plainPassword, hashedPassword) => {
  if (typeof plainPassword !== 'string') return false;
  const safe = isSafePasswordText(plainPassword);
  const text = safe ? plainPassword : wellFormed(plainPassword);
  const matched = await bcrypt.compare(text, hashedPassword);
  return matched && safe && Buffer.byteLength(plainPassword, 'utf8') <= MAX_PASSWORD_BYTES;
};
