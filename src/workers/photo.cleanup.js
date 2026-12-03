import fs from 'fs/promises';
import path from 'path';
import pool from '../config/db.js';
import { env } from '../config/env.js';
import { PHOTO_DIR } from '../services/profile.service.js';

const PHOTO_FILE_REGEX = /^[0-9a-f]{32}\.(jpg|png|webp)$/;

/**
 * Hiçbir profilin göstermediği (sahipsiz) fotoğraf dosyalarını siler. Bunlar yarıda kalan yüklemelerden,
 * sunucu çökmesinden veya silinemeyen eski dosyalardan kalabilir; kişisel veri oldukları için tutulmaz.
 * minAgeMs: yeni yazılmış (henüz kaydı commit edilmemiş olabilecek) dosyalara dokunmamak için.
 */
export const cleanupOrphanPhotos = async ({ minAgeMs = 60 * 60 * 1000 } = {}) => {
  let names;
  try {
    names = await fs.readdir(PHOTO_DIR);
  } catch (err) {
    if (err.code === 'ENOENT') return { scanned: 0, removed: 0 };
    throw err;
  }

  const candidates = [];
  for (const name of names.filter((n) => PHOTO_FILE_REGEX.test(n))) {
    try {
      const st = await fs.stat(path.join(PHOTO_DIR, name));
      if (st.isFile() && Date.now() - st.mtimeMs >= minAgeMs) candidates.push(name);
    } catch {
      // arada silinmiş olabilir
    }
  }
  if (candidates.length === 0) return { scanned: names.length, removed: 0 };

  const [rows] = await pool.query('SELECT photo_key FROM profiles WHERE photo_key IN (?)', [candidates]);
  const referenced = new Set(rows.map((r) => r.photo_key));
  let removed = 0;
  for (const name of candidates.filter((n) => !referenced.has(n))) {
    try {
      await fs.unlink(path.join(PHOTO_DIR, name));
      removed += 1;
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('❌ [PhotoCleanup] Silinemedi:', name, err.message);
    }
  }
  return { scanned: names.length, removed };
};

let timer = null;

export const startPhotoCleanup = () => {
  if (!env.ENABLE_PHOTO_CLEANUP || timer) return;
  timer = setInterval(() => {
    cleanupOrphanPhotos().catch((err) => console.error('❌ [PhotoCleanup] Hata:', err.message));
  }, env.PHOTO_CLEANUP_INTERVAL_MS);
  timer.unref();
};

export const stopPhotoCleanup = () => {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
};
