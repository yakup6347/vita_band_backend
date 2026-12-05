// QA: ESP32 bileklik BLE telemetri simülatörü (endpoint.md §2.2).
// Saf, seed'li (tekrarlanabilir) ve harness'e bağımlı olmayan yardımcılar:
//  - 1 Hz "hr,spo2,gsrDelta,fall,level" CSV paketleri (geçersiz = -1, fall=1 ~8 paket, level 0/1/2)
//  - aktivite senaryoları: rest, walk, tachy, hypoxia, brady, fall, gcal
//  - telefonun CSV → JSON dönüşümü (iki uç biçimi için)
//  - bağımsız "beklenen değer" hesaplayıcıları (latest, last_valid, olay dönemleri)

export const mulberry32 = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// Sunucuya PUT edilecek eşikler ile simülatörün level kuralı aynı değerleri kullanır.
export const TH = { hrCritLow: 50, hrWarnLow: 60, hrWarnHigh: 100, hrCritHigh: 120, spo2CritLow: 91, spo2Warn: 95, gsrWarn: 10, gsrHigh: 20 };
export const thresholdBody = (enabled = true) => ({
  hr_critical_low_bpm: TH.hrCritLow, hr_warning_low_bpm: TH.hrWarnLow,
  hr_warning_high_bpm: TH.hrWarnHigh, hr_critical_high_bpm: TH.hrCritHigh,
  spo2_critical_low_percent: TH.spo2CritLow, spo2_warning_low_percent: TH.spo2Warn,
  gsr_warning_delta_pct: TH.gsrWarn, gsr_high_delta_pct: TH.gsrHigh,
  is_enabled: enabled, activity_id: 0,
  fall_thresholds: { freefall_threshold_mps2: 3, impact_threshold_mps2: 18, still_std_threshold_mps2: 1.4, still_duration_ms: 1000 },
});

export const ACT_BY_KIND = { rest: 'rest', walk: 'slow_walk', run: 'fast_walk', tachy: 'rest', hypoxia: 'rest', brady: 'rest', fall: 'slow_walk', safefall: 'safe_fall_test', gcal: 'rest' };

const ri = (rnd, lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

// Bileklik durum makinesi: her çağrıda 1 saniyelik paket üretir.
export class Band {
  constructor(seed) {
    this.rnd = mulberry32(seed);
    this.critRun = 0; // kritik aralıkta ardışık paket sayısı (level 2 için en az 5)
    this.fallLeft = 0;
    this.hrInvalidLeft = 0;
    this.spo2InvalidLeft = 0;
    this.gsrWarm = 30; // ilk 30 paket GSR baz seviyesi hazır değil
    this.hr = 66;
    this.spo2 = 98;
  }

  // kind: segment türü, i: segment içindeki saniye
  step(kind, i, { fallAt = [0] } = {}) {
    const r = this.rnd;
    let hrTarget; let spo2Target; let gsrMax = 8;
    switch (kind) {
      case 'walk': hrTarget = ri(r, 82, 96); spo2Target = ri(r, 96, 99); gsrMax = 9; break;
      case 'run': hrTarget = ri(r, 92, 99); spo2Target = ri(r, 96, 98); gsrMax = 9; break;
      case 'tachy': hrTarget = ri(r, 128, 150); spo2Target = ri(r, 96, 99); gsrMax = 19; break;
      case 'brady': hrTarget = ri(r, 38, 47); spo2Target = ri(r, 96, 99); break;
      case 'hypoxia': hrTarget = ri(r, 70, 90); spo2Target = ri(r, 82, 89); gsrMax = 15; break;
      case 'fall': case 'safefall': hrTarget = ri(r, 80, 96); spo2Target = ri(r, 96, 99); gsrMax = 12; break;
      default: hrTarget = ri(r, 62, 72); spo2Target = ri(r, 97, 99); // rest, gcal
    }
    // Hızlı geçiş (gerçek cihazda yumuşatma var; burada 1-2 saniyede hedefe yaklaşır)
    this.hr = Math.round(this.hr + (hrTarget - this.hr) * 0.7);
    this.spo2 = Math.round(this.spo2 + (spo2Target - this.spo2) * 0.7);

    // Geçersiz ölçüm kısa süreli kesintiler (sensör temassızlığı)
    if (this.hrInvalidLeft === 0 && r() < 0.02) this.hrInvalidLeft = ri(r, 1, 4);
    if (this.spo2InvalidLeft === 0 && r() < 0.03) this.spo2InvalidLeft = ri(r, 1, 6);
    let hr = this.hr; let spo2 = this.spo2;
    if (this.hrInvalidLeft > 0) { hr = -1; this.hrInvalidLeft -= 1; }
    if (this.spo2InvalidLeft > 0) { spo2 = -1; this.spo2InvalidLeft -= 1; }

    let gsr;
    if (kind === 'gcal') gsr = -1;
    else if (this.gsrWarm > 0) { gsr = -1; this.gsrWarm -= 1; }
    else gsr = kind === 'tachy' || kind === 'hypoxia' ? ri(r, 5, gsrMax) : ri(r, 0, gsrMax);

    // Kritik kalıcılık: kritik aralıkta >= 5 ardışık paket → level 2
    const crit = (hr !== -1 && (hr >= TH.hrCritHigh || hr < TH.hrCritLow)) || (spo2 !== -1 && spo2 <= TH.spo2CritLow);
    const anyCrit = crit && true;
    this.critRun = anyCrit ? this.critRun + 1 : (hr === -1 && spo2 === -1 ? this.critRun : 0);
    const warn = (hr !== -1 && (hr >= TH.hrWarnHigh || hr < TH.hrWarnLow)) || (spo2 !== -1 && spo2 <= TH.spo2Warn) || (gsr !== -1 && gsr >= TH.gsrWarn);
    let level = 0;
    if (this.critRun >= 5) level = 2; else if (warn || anyCrit) level = 1;

    // fall=1 ~8 paket
    if (this.fallLeft === 0 && fallAt.includes(i) && (kind === 'fall' || kind === 'safefall')) this.fallLeft = 8;
    const fall = this.fallLeft > 0 ? 1 : 0;
    if (this.fallLeft > 0) this.fallLeft -= 1;
    return { hr, spo2, gsr, fall, level };
  }
}

export const toCsv = (p) => `${p.hr},${p.spo2},${p.gsr},${p.fall},${p.level}`;
export const parseCsv = (line) => {
  const [hr, spo2, gsr, fall, level] = line.split(',').map(Number);
  return { hr, spo2, gsr, fall, level };
};

const hex = (rnd, n) => Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join('');
export const uuidv4 = (rnd) => `${hex(rnd, 8)}-${hex(rnd, 4)}-4${hex(rnd, 3)}-${'89ab'[Math.floor(rnd() * 4)]}${hex(rnd, 3)}-${hex(rnd, 12)}`;

// §2.2: telefonun BLE paketi → /me/devices/:id/measurements öğesi
export const toLegacy = (csv, meta) => {
  const p = typeof csv === 'string' ? parseCsv(csv) : csv;
  return {
    sample_id: meta.sample_id,
    measured_at: meta.measured_at,
    activity_code: meta.activity_code,
    config_version: meta.config_version ?? 1,
    heart_rate_bpm: p.hr === -1 ? null : p.hr,
    heart_rate_valid: p.hr !== -1,
    spo2_percent: p.spo2 === -1 ? null : p.spo2,
    spo2_valid: p.spo2 !== -1,
    gsr_change_pct: p.gsr === -1 ? null : p.gsr,
    gsr_baseline_valid: p.gsr !== -1,
    fall_candidate: p.fall === 1,
    severity_level: p.level,
  };
};

// §2.2 / §4.4: telefonun BLE paketi → /measurements/batch öğesi
export const toBatch = (csv, meta) => {
  const p = typeof csv === 'string' ? parseCsv(csv) : csv;
  return {
    sample_id: meta.sample_id,
    measured_at: meta.measured_at,
    activity_code: meta.activity_code,
    config_version: meta.config_version ?? 1,
    heart_rate: p.hr === -1 ? null : p.hr,
    spo2: p.spo2 === -1 ? null : p.spo2,
    gsr_change: p.gsr === -1 ? null : p.gsr,
    fall_candidate: p.fall,
    level: p.level,
  };
};

// Zaman çizelgesi: segments = [{ kind, secs, fallAt? }]. Paketler endMs'de biten ardışık 1 Hz damgalar taşır.
export const timeline = ({ seed, endMs, segments, subMs = 0, prefix = 'sim' }) => {
  const band = new Band(seed);
  const idRnd = mulberry32(seed ^ 0x9e3779b9);
  const total = segments.reduce((s, g) => s + g.secs, 0);
  const startMs = endMs - (total - 1) * 1000;
  const records = [];
  let n = 0;
  for (const seg of segments) {
    for (let i = 0; i < seg.secs; i += 1) {
      const pkt = band.step(seg.kind, i, { fallAt: seg.fallAt });
      const t = startMs + n * 1000 + subMs;
      records.push({
        n, t, kind: seg.kind, pkt, csv: toCsv(pkt),
        sample_id: `${prefix}-${uuidv4(idRnd)}`,
        measured_at: new Date(t).toISOString(),
        activity_code: ACT_BY_KIND[seg.kind],
        config_version: 1,
      });
      n += 1;
    }
  }
  return records;
};

// Karma senaryo üretici: yaklaşık `secs` saniyelik dinlenme/yürüyüş/anomali karışımı (olay içermeyen "sakin" sürüm de var).
export const randomSegments = (seed, secs, { anomalies = true } = {}) => {
  const r = mulberry32(seed ^ 0x51ed270b);
  const segs = [];
  let left = secs;
  const kinds = anomalies ? ['rest', 'rest', 'walk', 'run', 'tachy', 'hypoxia', 'brady', 'fall', 'gcal'] : ['rest', 'rest', 'walk', 'run', 'gcal'];
  while (left > 0) {
    const kind = kinds[Math.floor(r() * kinds.length)];
    const len = Math.min(left, kind === 'rest' || kind === 'walk' || kind === 'run' ? ri(r, 60, 600) : kind === 'gcal' ? 30 : ri(r, 20, 90));
    segs.push({ kind, secs: len, fallAt: kind === 'fall' ? [0, 30].filter((x) => x < len) : undefined });
    left -= len;
  }
  return segs;
};

// ---------------- Bağımsız beklenen değer hesaplayıcıları ----------------

// measured_at'e göre en yeni kayıt (eşitlikte sonra gönderilen/büyük id'li; burada n büyük olan)
export const expectedLatest = (records) => records.reduce((best, r) => (!best || r.t >= best.t ? r : best), null);

// Her sensörün son geçerli değeri ve zamanı
export const expectedLastValid = (records) => {
  const pick = (key) => {
    let best = null;
    for (const r of records) if (r.pkt[key] !== -1 && (!best || r.t >= best.t)) best = r;
    return best ? { value: best.pkt[key], measured_at: best.measured_at } : null;
  };
  return { heart_rate_bpm: pick('hr'), spo2_percent: pick('spo2'), gsr_change_pct: pick('gsr') };
};

// §7.2 koşul sınıflandırması (tek paket): { high_heart_rate, low_heart_rate, low_spo2, fall } → 'warning'|'critical'|null|undefined(gözlem yok)
export const classify = (p, th = TH, enabled = true) => {
  const out = { fall: p.fall === 1 ? 'warning' : null };
  if (!enabled) return out;
  const cls = (warn, crit) => (crit && p.level === 2 ? 'critical' : warn ? 'warning' : null);
  if (p.hr !== -1) {
    out.high_heart_rate = cls(p.hr >= th.hrWarnHigh, p.hr >= th.hrCritHigh);
    out.low_heart_rate = cls(p.hr < th.hrWarnLow, p.hr < th.hrCritLow);
  }
  if (p.spo2 !== -1) out.low_spo2 = cls(p.spo2 <= th.spo2Warn, p.spo2 <= th.spo2CritLow);
  return out;
};

// Zaman sıralı taze paketlerden olay dönemleri: geçersiz sensör koşulu temizlemez; geçerli normal değer temizler.
// Dönüş: { type: [{ startT, endT|null, maxSeverity, lastT }] }
export const expectedEpisodes = (records, { th = TH, enabled = true } = {}) => {
  const eps = {};
  const open = {};
  for (const r of [...records].sort((a, b) => a.t - b.t || a.n - b.n)) {
    const c = classify(r.pkt, th, enabled);
    for (const [type, sev] of Object.entries(c)) {
      if (sev === undefined) continue;
      eps[type] ||= [];
      if (sev === null) {
        if (open[type]) { open[type].endT = r.t; open[type] = null; }
      } else if (!open[type]) {
        open[type] = { startT: r.t, endT: null, maxSeverity: sev, lastT: r.t };
        eps[type].push(open[type]);
      } else {
        if (sev === 'critical') open[type].maxSeverity = 'critical';
        open[type].lastT = r.t;
      }
    }
  }
  return eps;
};

// ---------------- Gönderim yardımcıları ----------------
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
export { chunk };

export const sendLegacy = async (api, token, deviceId, recs, size = 60) => {
  const out = [];
  for (const c of chunk(recs, size)) {
    const res = await api(`/me/devices/${deviceId}/measurements`, { method: 'POST', token, body: { measurements: c.map((r) => toLegacy(r.pkt, r)) } });
    out.push({ res, recs: c });
  }
  return out;
};

export const sendBatch = async (api, token, profileId, deviceId, recs, size = 100) => {
  const out = [];
  for (const c of chunk(recs, size)) {
    const res = await api('/measurements/batch', { method: 'POST', token, body: { profile_id: profileId, device_id: deviceId, measurements: c.map((r) => toBatch(r.pkt, r)) } });
    out.push({ res, recs: c });
  }
  return out;
};

export const shuffle = (arr, rnd) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i -= 1) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
