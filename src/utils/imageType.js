// Dosya türünü istemcinin bildirdiği MIME'a değil, içeriğin ilk baytlarına (magic bytes) göre belirler.
// Yalnızca JPEG, PNG ve WebP kabul edilir; diğer her şey null döner.
// Türün en küçük geçerli başlığından kısa dosya (ör. 20 baytlık kesik PNG) reddedilir. Dosya sonu denetlenmez:
// bazı telefonlar JPEG EOI işaretinden sonra ek veri yazar; tam görüntü çözümlemesi yapılmaz.
const startsWith = (buf, bytes, offset = 0) =>
  buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);

const MIN_BYTES = { png: 8 + 25, jpg: 12, webp: 20 }; // PNG: imza + IHDR öbeği; WebP: RIFF başlığı + öbek başlığı

export const detectImageType = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) {
    return buffer.length >= MIN_BYTES.jpg ? { contentType: 'image/jpeg', ext: 'jpg' } : null;
  }
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return buffer.length >= MIN_BYTES.png ? { contentType: 'image/png', ext: 'png' } : null;
  }
  // RIFF....WEBP
  if (startsWith(buffer, [0x52, 0x49, 0x46, 0x46]) && startsWith(buffer, [0x57, 0x45, 0x42, 0x50], 8)) {
    return buffer.length >= MIN_BYTES.webp ? { contentType: 'image/webp', ext: 'webp' } : null;
  }
  return null;
};
