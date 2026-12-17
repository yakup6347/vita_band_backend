// §6, §16.1, §16.2, §2.4: eşik doğrulama, tam değiştirme, config_version, BLE paketi.
import { runSuite } from '../harness.mjs';
import { assert, api, register, ownerWithDevice, q1, q, cfg, putProfile, getProfile, devConfig, newProfile, newDevice, pairDevice, addFollower, MAXV, ACTS } from './helpers.mjs';

// v1.16 (firmware v4): 10 düşme yuvası (9 aktivite + 'general'=255); device-config ACT'siz, 7 yuvalı F1/F2 paketi
const FALL_CODES = [...ACTS, 'general'];
const SLOTS = [[0, 'rest'], [1, 'slow_walk'], [2, 'fast_walk'], [3, 'sit_stand'], [4, 'carry_swing'], [5, 'stairs'], [255, 'general']];
const FW_IMPACT = { rest: 18, slow_walk: 20, fast_walk: 24, sit_stand: 20, carry_swing: 20, stairs: 24 };
const defFall = (code) => ({ freefall_threshold_mps2: 5.5, impact_threshold_mps2: FW_IMPACT[code] ?? 20, still_std_threshold_mps2: 1.4, still_duration_ms: 5000 });
const mps = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
const pkt = (v, over = {}, o = {}) => {
  const f = (c) => ({ ...defFall(c), ...(over[c] || {}) });
  return [`BEGIN,${v}`, o.hr ?? 'HR,50,60,100,120', o.o2 ?? 'O2,91,95', o.gs ?? 'GS,10,20',
    ...SLOTS.map(([id, c]) => `F1,${id},${mps(f(c).freefall_threshold_mps2)},${mps(f(c).impact_threshold_mps2)}`),
    ...SLOTS.map(([id, c]) => `F2,${id},${mps(f(c).still_std_threshold_mps2)},${f(c).still_duration_ms}`),
    'COMMIT'];
};

const cases = [];
const T = (t, f) => cases.push([t, f]);

// ---- Fizyolojik aralıklar (profil PUT) ----
const physTable = [
  // [açıklama, override, geçerli?]
  ['hr_critical_low=30 alt sınır', { hr_critical_low_bpm: 30, hr_warning_low_bpm: 35 }, true],
  ['hr_critical_low=29.99', { hr_critical_low_bpm: 29.99, hr_warning_low_bpm: 35 }, false],
  ['hr_critical_low=29 (alt sınır altı)', { hr_critical_low_bpm: 29 }, false],
  ['hr_warning_low=35 alt sınır', { hr_critical_low_bpm: 30, hr_warning_low_bpm: 35 }, true],
  ['hr_warning_low=34.99', { hr_critical_low_bpm: 30, hr_warning_low_bpm: 34.99 }, false],
  ['hr_warning_high=180 üst sınır', { hr_warning_high_bpm: 180, hr_critical_high_bpm: 200 }, true],
  ['hr_warning_high=180.01', { hr_warning_high_bpm: 180.01, hr_critical_high_bpm: 200 }, false],
  ['hr_warning_high=181', { hr_warning_high_bpm: 181, hr_critical_high_bpm: 200 }, false],
  ['hr_critical_high=220 üst sınır', { hr_critical_high_bpm: 220 }, true],
  ['hr_critical_high=220.01', { hr_critical_high_bpm: 220.01 }, false],
  ['hr_critical_high=221', { hr_critical_high_bpm: 221 }, false],
  ['hr_critical_low >= hr_warning_low (eşit)', { hr_critical_low_bpm: 60, hr_warning_low_bpm: 60 }, false],
  ['hr_critical_low > hr_warning_low', { hr_critical_low_bpm: 70, hr_warning_low_bpm: 60 }, false],
  ['hr_warning_low >= hr_warning_high (eşit)', { hr_warning_low_bpm: 100, hr_warning_high_bpm: 100 }, false],
  ['hr_warning_high >= hr_critical_high (eşit)', { hr_warning_high_bpm: 120, hr_critical_high_bpm: 120 }, false],
  ['hr_warning_high > hr_critical_high', { hr_warning_high_bpm: 130, hr_critical_high_bpm: 120 }, false],
  ['hr ondalıklı geçerli', { hr_critical_low_bpm: 50.5, hr_warning_low_bpm: 60.25 }, true],
  ['hr yuvarlama sonrası eşitlenen alt/üst (59.996 -> 60.00) 422', { hr_critical_low_bpm: 59.996, hr_warning_low_bpm: 60 }, false],
  ['hr yuvarlama sonrası eşitlenen (60.004 vs 60)', { hr_critical_low_bpm: 60.004, hr_warning_low_bpm: 60 }, false],
  ['spo2_critical_low=70 alt sınır', { spo2_critical_low_percent: 70 }, true],
  ['spo2_critical_low=69.99', { spo2_critical_low_percent: 69.99 }, false],
  ['spo2_warning_low=100 üst sınır', { spo2_warning_low_percent: 100 }, true],
  ['spo2_warning_low=100.01', { spo2_warning_low_percent: 100.01 }, false],
  ['spo2_critical_low=100 (warning 100 ile eşit)', { spo2_critical_low_percent: 100, spo2_warning_low_percent: 100 }, false],
  ['spo2 critical == warning', { spo2_critical_low_percent: 95, spo2_warning_low_percent: 95 }, false],
  ['spo2 critical > warning', { spo2_critical_low_percent: 96, spo2_warning_low_percent: 95 }, false],
  ['spo2_critical_low=99.99, warning=100', { spo2_critical_low_percent: 99.99, spo2_warning_low_percent: 100 }, true],
  ['spo2 critical 99.996 -> 100.00 (warning 100) eşitlenir', { spo2_critical_low_percent: 99.996, spo2_warning_low_percent: 100 }, false],
  ['gsr_warning=1 alt sınır', { gsr_warning_delta_pct: 1, gsr_high_delta_pct: 2 }, true],
  ['gsr_warning=0.99', { gsr_warning_delta_pct: 0.99, gsr_high_delta_pct: 2 }, false],
  ['gsr_warning=0', { gsr_warning_delta_pct: 0 }, false],
  ['gsr_high=999 üst sınır', { gsr_high_delta_pct: 999 }, true],
  ['gsr_high=999.01', { gsr_high_delta_pct: 999.01 }, false],
  ['gsr_high=1000', { gsr_high_delta_pct: 1000 }, false],
  ['gsr warning == high', { gsr_warning_delta_pct: 20, gsr_high_delta_pct: 20 }, false],
  ['gsr warning > high', { gsr_warning_delta_pct: 30, gsr_high_delta_pct: 20 }, false],
  ['negatif hr', { hr_critical_low_bpm: -1 }, false],
];
for (const [name, ov, ok] of physTable) {
  T(`Profil PUT fizyolojik: ${name} -> ${ok ? '200' : '422'}`, async () => {
    const u = await ownerWithDevice();
    const r = await putProfile(u, u.profileId, cfg(ov));
    assert.equal(r.status, ok ? 200 : 422, r.text);
    if (!ok) assert.equal(r.json.success, false);
  });
}

const typeTable = [
  ['hr_critical_low string', { hr_critical_low_bpm: '50' }],
  ['hr null', { hr_warning_low_bpm: null }],
  ['spo2 boolean', { spo2_warning_low_percent: true }],
  ['gsr dizi', { gsr_high_delta_pct: [20] }],
  ['is_enabled string "true"', { is_enabled: 'true' }],
  ['is_enabled 1', { is_enabled: 1 }],
  ['is_enabled null', { is_enabled: null }],
  ['activity_id 9', { activity_id: 9 }],
  ['activity_id -1', { activity_id: -1 }],
  ['activity_id 1.5', { activity_id: 1.5 }],
  ['activity_id "1"', { activity_id: '1' }],
  ['activity_id null', { activity_id: null }],
];
for (const [name, ov] of typeTable) {
  T(`Profil PUT tür hatası: ${name} -> 422`, async () => {
    const u = await ownerWithDevice();
    const r = await putProfile(u, u.profileId, cfg(ov));
    assert.equal(r.status, 422, r.text);
  });
}

T('Profil PUT: her zorunlu alanın eksikliği 422 ve sürümü artırmaz', async () => {
  const u = await ownerWithDevice();
  const base = cfg();
  const before = (await getProfile(u, u.profileId)).json.data.config_version;
  const keys = Object.keys(base);
  for (const k of keys) {
    const b = { ...base }; delete b[k];
    const r = await putProfile(u, u.profileId, b);
    assert.equal(r.status, 422, `${k} eksik: ${r.text}`);
  }
  for (const k of Object.keys(base.fall_thresholds)) {
    const b = cfg(); delete b.fall_thresholds[k];
    const r = await putProfile(u, u.profileId, b);
    assert.equal(r.status, 422, `fall.${k} eksik: ${r.text}`);
  }
  const noFall = cfg(); delete noFall.fall_thresholds;
  assert.equal((await putProfile(u, u.profileId, noFall)).status, 422);
  assert.equal((await putProfile(u, u.profileId, {})).status, 422);
  assert.equal((await getProfile(u, u.profileId)).json.data.config_version, before, '422 sürümü artırmamalı');
});

T('Profil PUT: fall_thresholds dizi/null/string 422', async () => {
  const u = await ownerWithDevice();
  for (const v of [null, [], 'x', 5]) {
    const r = await putProfile(u, u.profileId, cfg({ fall_thresholds: v }));
    assert.equal(r.status, 422, `fall_thresholds=${JSON.stringify(v)} -> ${r.status} ${r.text}`);
  }
});

const fallTable = [
  ['freefall 0.5', { freefall_threshold_mps2: 0.5 }, true],
  ['freefall 0.49', { freefall_threshold_mps2: 0.49 }, false],
  ['freefall 5.0 (impact 18)', { freefall_threshold_mps2: 5.0 }, true],
  ['freefall 5.01 (eski üst sınır aşımı artık geçerli)', { freefall_threshold_mps2: 5.01 }, true],
  ['freefall 8.0 (impact 18)', { freefall_threshold_mps2: 8.0 }, true],
  ['freefall 8.01', { freefall_threshold_mps2: 8.01, impact_threshold_mps2: 60 }, false],
  ['impact 10.0 (freefall 3)', { impact_threshold_mps2: 10.0 }, true],
  ['impact 9.99', { impact_threshold_mps2: 9.99 }, false],
  ['impact 5.0 (eski alt sınır artık geçersiz)', { impact_threshold_mps2: 5.0 }, false],
  ['impact 60.0', { impact_threshold_mps2: 60.0 }, true],
  ['impact 60.01', { impact_threshold_mps2: 60.01 }, false],
  ['impact == freefall (5.0/5.0)', { freefall_threshold_mps2: 5.0, impact_threshold_mps2: 5.0 }, false],
  ['impact == freefall+5 (5.0/10.0, kesin büyük olmalı)', { freefall_threshold_mps2: 5.0, impact_threshold_mps2: 10.0 }, false],
  ['impact < freefall+5 (5.0/9.99)', { freefall_threshold_mps2: 5.0, impact_threshold_mps2: 9.99 }, false],
  ['impact > freefall+5 (8.0/13.01)', { freefall_threshold_mps2: 8.0, impact_threshold_mps2: 13.01 }, true],
  ['freefall 4.9999 impact 10.0 -> geçerli', { freefall_threshold_mps2: 4.9999, impact_threshold_mps2: 10.0 }, true],
  ['freefall 4.99996 -> 5.0 yuvarlanır, impact 10.0 = freefall+5 => 422', { freefall_threshold_mps2: 4.99996, impact_threshold_mps2: 10.0 }, false],
  ['still_std 0.1', { still_std_threshold_mps2: 0.1 }, true],
  ['still_std 0.09', { still_std_threshold_mps2: 0.09 }, false],
  ['still_std 5.0', { still_std_threshold_mps2: 5.0 }, true],
  ['still_std 5.01', { still_std_threshold_mps2: 5.01 }, false],
  ['still_ms 300', { still_duration_ms: 300 }, true],
  ['still_ms 299', { still_duration_ms: 299 }, false],
  ['still_ms 5000', { still_duration_ms: 5000 }, true],
  ['still_ms 5001 (eski üst sınır aşımı artık geçerli)', { still_duration_ms: 5001 }, true],
  ['still_ms 10000', { still_duration_ms: 10000 }, true],
  ['still_ms 10001', { still_duration_ms: 10001 }, false],
  ['still_ms 1000.5 tamsayı değil', { still_duration_ms: 1000.5 }, false],
  ['still_ms "1000"', { still_duration_ms: '1000' }, false],
  ['freefall string', { freefall_threshold_mps2: '3' }, false],
];
for (const [name, ov, ok] of fallTable) {
  T(`Profil PUT düşme: ${name} -> ${ok ? '200' : '422'}`, async () => {
    const u = await ownerWithDevice();
    const r = await putProfile(u, u.profileId, cfg({ fall: ov }));
    assert.equal(r.status, ok ? 200 : 422, r.text);
  });
  T(`Legacy PUT /me/fall-thresholds düşme: ${name} -> ${ok ? '200' : '422'}`, async () => {
    const u = await ownerWithDevice();
    const body = { freefall_threshold_mps2: 3, impact_threshold_mps2: 18, still_std_threshold_mps2: 1.4, still_duration_ms: 1000, ...ov };
    const r = await api('/me/fall-thresholds/rest', { method: 'PUT', token: u.token, body });
    assert.equal(r.status, ok ? 200 : 422, r.text);
  });
}

T('Legacy PUT /me/thresholds: fizyolojik aralıklar firmware ile aynı (tüm tablo)', async () => {
  const u = await ownerWithDevice();
  const bad = [];
  for (const [name, ov, ok] of physTable) {
    const { fall_thresholds, activity_id, ...body } = cfg(ov);
    const r = await api('/me/thresholds', { method: 'PUT', token: u.token, body });
    if ((r.status === 200) !== ok) bad.push(`${name}: ${r.status}`);
  }
  assert.deepEqual(bad, []);
});

// ---- Sürüm ve değiştirme semantiği ----
T('config_version: her başarılı profil PUT bir artırır; yanıt ve GET tutarlı', async () => {
  const u = await ownerWithDevice();
  const v0 = (await getProfile(u, u.profileId)).json.data.config_version;
  for (let i = 1; i <= 3; i++) {
    const r = await putProfile(u, u.profileId, cfg({ hr_warning_high_bpm: 100 + i }));
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.data.config_version, v0 + i);
    assert.equal(r.json.data.sync, null);
    assert.equal(r.json.data.config_up_to_date, false);
  }
  assert.equal((await getProfile(u, u.profileId)).json.data.config_version, v0 + 3);
});

T('PUT tam değiştirme: is_enabled false yazılır, değerler aynen saklanır, activity seçimi kalıcı', async () => {
  const u = await ownerWithDevice();
  const body = cfg({ is_enabled: false, activity_id: 5, hr_warning_high_bpm: 111.11, gsr_high_delta_pct: 55.55, fall: { impact_threshold_mps2: 22.2222, still_duration_ms: 1234 } });
  const r = await putProfile(u, u.profileId, body);
  assert.equal(r.status, 200, r.text);
  const g = (await getProfile(u, u.profileId)).json.data;
  assert.equal(g.is_enabled, false);
  assert.equal(g.activity_id, 5);
  assert.equal(g.activity_code, 'stairs');
  assert.equal(g.hr_warning_high_bpm, 111.11);
  assert.equal(g.gsr_high_delta_pct, 55.55);
  assert.equal(g.fall_thresholds.activity_code, 'stairs');
  assert.equal(g.fall_thresholds.impact_threshold_mps2, 22.2222);
  assert.equal(g.fall_thresholds.still_duration_ms, 1234);
});

T('PUT yuvarlama: fizyolojik 2, ivme 4 ondalık', async () => {
  const u = await ownerWithDevice();
  const r = await putProfile(u, u.profileId, cfg({ hr_warning_high_bpm: 100.126, fall: { impact_threshold_mps2: 18.123456, freefall_threshold_mps2: 3.33333 } }));
  assert.equal(r.status, 200, r.text);
  const d = r.json.data;
  assert.equal(d.hr_warning_high_bpm, 100.13);
  assert.equal(d.fall_thresholds.impact_threshold_mps2, 18.1235);
  assert.equal(d.fall_thresholds.freefall_threshold_mps2, 3.3333);
});

T('PUT yalnız seçilen aktivitenin düşme satırını günceller; diğer dokuz satır (general dahil) korunur', async () => {
  const u = await ownerWithDevice();
  const before = await q('SELECT activity_code, impact_threshold_mps2 FROM profile_fall_thresholds WHERE profile_id=? ORDER BY activity_code', [u.profileId]);
  assert.equal(before.length, 10);
  const r = await putProfile(u, u.profileId, cfg({ activity_id: 2, fall: { impact_threshold_mps2: 25 } }));
  assert.equal(r.status, 200, r.text);
  const after = await q('SELECT activity_code, impact_threshold_mps2 FROM profile_fall_thresholds WHERE profile_id=? ORDER BY activity_code', [u.profileId]);
  for (let i = 0; i < 10; i++) {
    if (after[i].activity_code === 'fast_walk') assert.equal(Number(after[i].impact_threshold_mps2), 25);
    else assert.equal(Number(after[i].impact_threshold_mps2), Number(before[i].impact_threshold_mps2), after[i].activity_code);
  }
});

T('Profiller arası bağımsızlık: profil A PUT, B sürüm ve değerleri değişmez', async () => {
  const u = await ownerWithDevice();
  const b = await newProfile(u, 'B');
  const vb = (await getProfile(u, b)).json.data;
  const va = (await getProfile(u, u.profileId)).json.data.config_version;
  const r = await putProfile(u, u.profileId, cfg({ hr_warning_high_bpm: 150, hr_critical_high_bpm: 170, activity_id: 3 }));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.config_version, va + 1);
  const vb2 = (await getProfile(u, b)).json.data;
  assert.equal(vb2.config_version, vb.config_version);
  assert.equal(vb2.hr_warning_high_bpm, vb.hr_warning_high_bpm);
  assert.equal(vb2.activity_code, vb.activity_code);
  // B PUT, A etkilenmez
  const rb = await putProfile(u, b, cfg({ hr_warning_high_bpm: 140, hr_critical_high_bpm: 160 }));
  assert.equal(rb.status, 200);
  const a2 = (await getProfile(u, u.profileId)).json.data;
  assert.equal(a2.hr_warning_high_bpm, 150);
  assert.equal(a2.config_version, va + 1);
});

T('Yeni profil, hesap başlangıç ayarının kopyasıyla açılır; sonraki hesap PUT yeni profile sızmaz', async () => {
  const u = await ownerWithDevice();
  const p2 = await newProfile(u, 'Z');
  const g = (await getProfile(u, p2)).json.data;
  assert.equal(g.hr_critical_low_bpm, 50);
  assert.equal(g.is_enabled, false);
  assert.equal(g.config_version, 1);
  assert.equal(g.activity_code, 'rest');
  assert.equal(g.sync, null);
  assert.equal(g.config_up_to_date, false);
  assert.equal(g.fall_thresholds.freefall_threshold_mps2, 5.5);
  assert.equal(g.fall_thresholds.still_duration_ms, 5000);
});

T('Yetki: takipçi PUT thresholds 403; başka sahip 404; takipçi GET okur', async () => {
  const u = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  assert.equal((await putProfile(f, u.profileId, cfg())).status, 403);
  assert.equal((await getProfile(f, u.profileId)).status, 200);
  const other = await ownerWithDevice();
  assert.equal((await putProfile(other, u.profileId, cfg())).status, 404);
  assert.equal((await getProfile(other, u.profileId)).status, 404);
  assert.equal((await api(`/profiles/${u.profileId}/thresholds`)).status, 401);
  assert.equal((await getProfile(u, 'abc')).status, 400);
  assert.equal((await getProfile(u, '999999999')).status, 404);
});

T('Takipçi izni iptal edilince GET thresholds 404', async () => {
  const u = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  await api(`/access/${f.accessId}`, { method: 'DELETE', token: u.token });
  assert.equal((await getProfile(f, u.profileId)).status, 404);
});

T('Silinmiş profil: thresholds GET/PUT 404', async () => {
  const u = await ownerWithDevice();
  const p = await newProfile(u, 'Sil');
  assert.equal((await api(`/profiles/${p}`, { method: 'DELETE', token: u.token })).status, 200);
  assert.equal((await getProfile(u, p)).status, 404);
  assert.equal((await putProfile(u, p, cfg())).status, 404);
});

// ---- Sürüm üst sınırı ----
T('config_version üst sınırı: 4294967294 -> 4294967295 olur; sonraki PUT 409 ve değişmez', async () => {
  const u = await ownerWithDevice();
  await q('UPDATE profile_thresholds SET config_version=? WHERE profile_id=?', [MAXV - 1, u.profileId]);
  const r = await putProfile(u, u.profileId, cfg({ hr_warning_high_bpm: 101 }));
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.config_version, MAXV);
  const r2 = await putProfile(u, u.profileId, cfg({ hr_warning_high_bpm: 105 }));
  assert.equal(r2.status, 409, r2.text);
  const g = (await getProfile(u, u.profileId)).json.data;
  assert.equal(g.config_version, MAXV);
  assert.equal(g.hr_warning_high_bpm, 101, 'başarısız PUT değer değiştirmemeli');
  const row = await q1('SELECT config_version FROM profile_fall_thresholds WHERE profile_id=? AND activity_code=?', [u.profileId, 'rest']);
  assert.ok(Number(row.config_version) <= MAXV);
});

T('config_version üst sınırında legacy eşik ve düşme PUT 409 (tek profil)', async () => {
  const u = await ownerWithDevice();
  await q('UPDATE profile_thresholds SET config_version=? WHERE profile_id=?', [MAXV, u.profileId]);
  const { fall_thresholds, activity_id, ...phys } = cfg();
  assert.equal((await api('/me/thresholds', { method: 'PUT', token: u.token, body: phys })).status, 409);
  assert.equal((await api('/me/fall-thresholds/rest', { method: 'PUT', token: u.token, body: fall_thresholds })).status, 409);
});

T('Profilsiz hesapta (eski istemci) hesap eşikleri: PUT sürümü artırır, üst sınırda 409', async () => {
  const u = await register();
  const g0 = await api('/me/thresholds', { token: u.token });
  assert.equal(g0.status, 200, g0.text);
  assert.equal(g0.json.data.config_version, 1);
  const { fall_thresholds, activity_id, ...phys } = cfg();
  const p = await api('/me/thresholds', { method: 'PUT', token: u.token, body: phys });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.json.data.config_version, 2);
  const f = await api('/me/fall-thresholds/stairs', { method: 'PUT', token: u.token, body: { ...fall_thresholds, impact_threshold_mps2: 20 } });
  assert.equal(f.status, 200, f.text);
  assert.equal(f.json.data.config_version, 3);
  assert.equal(f.json.data.activity_code, 'stairs');
  const lst = await api('/me/fall-thresholds', { token: u.token });
  assert.equal(lst.json.data.config_version, 3);
  assert.equal(lst.json.data.fall_thresholds.length, 10);
  await q('UPDATE thresholds SET config_version=? WHERE user_id=?', [MAXV, u.id]);
  assert.equal((await api('/me/thresholds', { method: 'PUT', token: u.token, body: phys })).status, 409);
  assert.equal((await api('/me/fall-thresholds/rest', { method: 'PUT', token: u.token, body: fall_thresholds })).status, 409);
  assert.equal((await api('/me/thresholds', { token: u.token })).json.data.config_version, MAXV);
});

// ---- Legacy uçlar ----
T('Legacy GET /me/thresholds: çok profilde 409, profile_id ile 200, başka profil 404', async () => {
  const u = await ownerWithDevice();
  const p2 = await newProfile(u, 'İkinci');
  assert.equal((await api('/me/thresholds', { token: u.token })).status, 409);
  assert.equal((await api('/me/fall-thresholds', { token: u.token })).status, 409);
  assert.equal((await api('/me/device-config/rest', { token: u.token })).status, 409);
  assert.equal((await api(`/me/thresholds?profile_id=${p2}`, { token: u.token })).status, 200);
  const other = await ownerWithDevice();
  assert.equal((await api(`/me/thresholds?profile_id=${other.profileId}`, { token: u.token })).status, 404);
  assert.equal((await api('/me/thresholds?profile_id=abc', { token: u.token })).status, 400);
});

T('Legacy fall-thresholds: 10 yuva (9 aktivite + general), geçersiz kod 404, GET tek aktivite config_version içerir', async () => {
  const u = await ownerWithDevice();
  const l = await api('/me/fall-thresholds', { token: u.token });
  assert.equal(l.status, 200, l.text);
  assert.deepEqual(l.json.data.fall_thresholds.map((x) => x.activity_code), FALL_CODES);
  const gen = await api('/me/fall-thresholds/general', { token: u.token });
  assert.equal(gen.status, 200, gen.text);
  assert.equal(gen.json.data.activity_code, 'general');
  assert.equal(typeof l.json.data.config_version, 'number');
  const one = await api('/me/fall-thresholds/stairs', { token: u.token });
  assert.equal(one.status, 200);
  assert.equal(one.json.data.activity_code, 'stairs');
  assert.equal(typeof one.json.data.config_version, 'number');
  assert.equal((await api('/me/fall-thresholds/flying', { token: u.token })).status, 404);
  assert.equal((await api('/me/fall-thresholds/flying', { method: 'PUT', token: u.token, body: { freefall_threshold_mps2: 3, impact_threshold_mps2: 18, still_std_threshold_mps2: 1.4, still_duration_ms: 1000 } })).status, 404);
  assert.equal((await api('/me/device-config/flying', { token: u.token })).status, 404);
  assert.equal((await api('/me/fall-thresholds/REST', { token: u.token })).status, 404, 'aktivite kodu büyük/küçük harfe duyarlı');
});

T('Legacy PUT düşme: yanıt config_version = profil sürümü ve diğer uçlarda tutarlı', async () => {
  const u = await ownerWithDevice();
  const v = (await getProfile(u, u.profileId)).json.data.config_version;
  const r = await api('/me/fall-thresholds/slow_walk', { method: 'PUT', token: u.token, body: { freefall_threshold_mps2: 3, impact_threshold_mps2: 20, still_std_threshold_mps2: 1.4, still_duration_ms: 1000 } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.config_version, v + 1);
  assert.equal((await getProfile(u, u.profileId)).json.data.config_version, v + 1);
  const list = await api('/me/fall-thresholds', { token: u.token });
  assert.equal(list.json.data.config_version, v + 1);
  assert.equal(list.json.data.fall_thresholds.find((x) => x.activity_code === 'slow_walk').impact_threshold_mps2, 20);
});

T('Legacy PUT /me/fall-thresholds ve /me/thresholds: eksik alan 422, takipçi rolü 403', async () => {
  const u = await ownerWithDevice();
  const { fall_thresholds, activity_id, ...phys } = cfg();
  const miss = { ...phys }; delete miss.is_enabled;
  assert.equal((await api('/me/thresholds', { method: 'PUT', token: u.token, body: miss })).status, 422);
  const f = await addFollower(u, u.profileId);
  assert.equal((await api('/me/thresholds', { method: 'PUT', token: f.token, body: phys })).status, 403);
  assert.equal((await api('/me/thresholds', { token: f.token })).status, 403, 'follower /me/thresholds kendisi için monitored-only');
});

T('GET /users/:id/thresholds: izinli takipçi tek profilde okur, çok profilde profile_id ister; izinsiz 403/404', async () => {
  const u = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  const r = await api(`/users/${u.id}/thresholds`, { token: f.token });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.data.user_id, u.id);
  const stranger = await register({ role: 'follower' });
  const s = await api(`/users/${u.id}/thresholds`, { token: stranger.token });
  assert.ok([403, 404].includes(s.status), `izinsiz: ${s.status}`);
  const p2 = await newProfile(u, 'Gizli');
  const r2 = await api(`/users/${u.id}/thresholds`, { token: f.token });
  assert.equal(r2.status, 200, 'takipçi yalnız izinli bir profil görür; ikinci profil görünmez => tek profil');
  assert.equal((await api(`/users/${u.id}/thresholds?profile_id=${p2}`, { token: f.token })).status, 404);
});

// ---- BLE ayar paketi ----
T('device-config: varsayılan paket biçimi (endpoint.md §16.2 örneği)', async () => {
  const u = await ownerWithDevice();
  const r = await devConfig(u, u.profileId);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(Object.keys(r.json.data).sort(), ['ble_commands', 'config_version', 'profile_id']);
  assert.deepEqual(r.json.data.ble_commands, pkt(1));
  assert.equal(r.json.data.profile_id, u.profileId);
  assert.equal(r.json.data.config_version, 1);
});

T('device-config: PUT sonrası değerler ve seçili aktivitenin F1/F2 yuvası, ondalıklar (impact 20.0, ff 2.5)', async () => {
  const u = await ownerWithDevice();
  await putProfile(u, u.profileId, cfg({ activity_id: 1, hr_critical_low_bpm: 45, hr_warning_low_bpm: 55, hr_warning_high_bpm: 110, hr_critical_high_bpm: 130, spo2_critical_low_percent: 88, spo2_warning_low_percent: 93, gsr_warning_delta_pct: 12, gsr_high_delta_pct: 24, fall: { freefall_threshold_mps2: 2.5, impact_threshold_mps2: 20, still_std_threshold_mps2: 1.25, still_duration_ms: 1500 } }));
  const r = await devConfig(u, u.profileId);
  assert.deepEqual(r.json.data.ble_commands, pkt(2, { slow_walk: { freefall_threshold_mps2: 2.5, impact_threshold_mps2: 20, still_std_threshold_mps2: 1.25, still_duration_ms: 1500 } }, { hr: 'HR,45,55,110,130', o2: 'O2,88,93', gs: 'GS,12,24' }));
  assert.ok(r.json.data.ble_commands.includes('F1,1,2.5,20.0') && r.json.data.ble_commands.includes('F2,1,1.25,1500'));
  assert.equal(r.json.data.config_version, 2);
  assert.ok(!('activity_code' in r.json.data) && !('activity_id' in r.json.data));
});

T('device-config: her aktivite kimliği (0-8 ve 255) için paket 19 komut, ACT yok, aktivite alanı yok', async () => {
  const u = await ownerWithDevice();
  for (const id of [0, 1, 2, 3, 4, 5, 6, 7, 8, 255]) {
    const pr = await putProfile(u, u.profileId, cfg({ activity_id: id }));
    assert.equal(pr.status, 200, pr.text);
    const r = await devConfig(u, u.profileId);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(Object.keys(r.json.data).sort(), ['ble_commands', 'config_version', 'profile_id']);
    assert.equal(r.json.data.ble_commands.length, 19);
    assert.ok(!r.json.data.ble_commands.some((c) => c.startsWith('ACT')));
    assert.equal(r.json.data.ble_commands[0], `BEGIN,${r.json.data.config_version}`);
    assert.equal(r.json.data.ble_commands.filter((c) => c.startsWith('F1,')).length, 7);
    assert.equal(r.json.data.ble_commands.filter((c) => c.startsWith('F2,')).length, 7);
  }
  for (const id of [9, 254, 256]) assert.equal((await putProfile(u, u.profileId, cfg({ activity_id: id }))).status, 422);
});

T('device-config: sınır değerleri (30/35/180/220/70/100/1/999; alt 0.5/10/0.1/300, üst 8/60/5/10000) aynen yazılır', async () => {
  const u = await ownerWithDevice();
  const phys = { hr_critical_low_bpm: 30, hr_warning_low_bpm: 35, hr_warning_high_bpm: 180, hr_critical_high_bpm: 220, spo2_critical_low_percent: 70, spo2_warning_low_percent: 100, gsr_warning_delta_pct: 1, gsr_high_delta_pct: 999 };
  const o = { hr: 'HR,30,35,180,220', o2: 'O2,70,100', gs: 'GS,1,999' };
  const lo = { freefall_threshold_mps2: 0.5, impact_threshold_mps2: 10, still_std_threshold_mps2: 0.1, still_duration_ms: 300 };
  const hi = { freefall_threshold_mps2: 8, impact_threshold_mps2: 60, still_std_threshold_mps2: 5, still_duration_ms: 10000 };
  let r = await putProfile(u, u.profileId, cfg({ ...phys, fall: lo }));
  assert.equal(r.status, 200, r.text);
  assert.deepEqual((await devConfig(u, u.profileId)).json.data.ble_commands, pkt(2, { rest: lo }, o));
  r = await putProfile(u, u.profileId, cfg({ ...phys, fall: hi }));
  assert.equal(r.status, 200, r.text);
  const c = (await devConfig(u, u.profileId)).json.data.ble_commands;
  assert.deepEqual(c, pkt(3, { rest: hi }, o));
  assert.ok(c.includes('F1,0,8.0,60.0') && c.includes('F2,0,5.0,10000'));
});

T('device-config: ivme 4 ondalık biçimi (18.1235) ve hr ondalığı (60.25) sayı olarak yazılır', async () => {
  const u = await ownerWithDevice();
  await putProfile(u, u.profileId, cfg({ hr_warning_low_bpm: 60.25, fall: { impact_threshold_mps2: 18.1235, freefall_threshold_mps2: 3.0001 } }));
  const c = (await devConfig(u, u.profileId)).json.data.ble_commands;
  assert.equal(c[1], 'HR,50,60.25,100,120');
  assert.equal(c[4], 'F1,0,3.0001,18.1235');
});

T('device-config: yalnız profil sahibi; takipçi 403, yabancı 404, kimliksiz 401', async () => {
  const u = await ownerWithDevice();
  const f = await addFollower(u, u.profileId);
  assert.equal((await devConfig(f, u.profileId)).status, 403);
  const o = await ownerWithDevice();
  assert.equal((await devConfig(o, u.profileId)).status, 404);
  assert.equal((await api(`/profiles/${u.profileId}/device-config`)).status, 401);
  assert.equal((await devConfig(u, 'x')).status, 400);
});

T('device-config: salt GET onay/sync üretmez ve sürümü değiştirmez', async () => {
  const u = await ownerWithDevice();
  const v = (await getProfile(u, u.profileId)).json.data.config_version;
  await devConfig(u, u.profileId); await devConfig(u, u.profileId);
  assert.equal((await q('SELECT * FROM device_config_sync WHERE profile_id=?', [u.profileId])).length, 0);
  const g = (await getProfile(u, u.profileId)).json.data;
  assert.equal(g.config_version, v);
  assert.equal(g.sync, null);
  assert.equal(g.config_up_to_date, false);
});

T('device-config: eksik (NULL) eşik 409 ve alan detayları', async () => {
  const u = await ownerWithDevice();
  await q('UPDATE profile_thresholds SET is_enabled=0, hr_warning_low_bpm=NULL, gsr_high_delta_pct=NULL WHERE profile_id=?', [u.profileId]);
  // GET eşikler null döner (veri uydurulmaz)
  const g = await getProfile(u, u.profileId);
  assert.equal(g.status, 200);
  assert.equal(g.json.data.hr_warning_low_bpm, null);
  const r = await devConfig(u, u.profileId);
  assert.equal(r.status, 409, r.text);
  // PUT ile tamamlanınca düzelir
  assert.equal((await putProfile(u, u.profileId, cfg())).status, 200);
  assert.equal((await devConfig(u, u.profileId)).status, 200);
});

T('device-config: DB\'de firmware aralığı dışı eşik (hr_warning_high=200) 409', async () => {
  const u = await ownerWithDevice();
  await q('UPDATE profile_thresholds SET hr_warning_high_bpm=200, hr_critical_high_bpm=210 WHERE profile_id=?', [u.profileId]);
  const r = await devConfig(u, u.profileId);
  assert.equal(r.status, 409, r.text);
  const leg = await api('/me/device-config/rest', { token: u.token });
  assert.equal(leg.status, 409, 'legacy device-config de aralık dışını reddetmeli');
});

T('Legacy /me/device-config/:kod: güncellenen aktivitenin yuvası (F1,5/F2,5) pakette, profil aktivitesi değişmez', async () => {
  const u = await ownerWithDevice();
  await api('/me/fall-thresholds/stairs', { method: 'PUT', token: u.token, body: { freefall_threshold_mps2: 2, impact_threshold_mps2: 30, still_std_threshold_mps2: 2, still_duration_ms: 2000 } });
  const r = await api('/me/device-config/stairs', { token: u.token });
  assert.equal(r.status, 200, r.text);
  const exp = pkt(2, { stairs: { freefall_threshold_mps2: 2, impact_threshold_mps2: 30, still_std_threshold_mps2: 2, still_duration_ms: 2000 } });
  assert.deepEqual(r.json.data.ble_commands, exp);
  assert.ok(r.json.data.ble_commands.includes('F1,5,2.0,30.0') && r.json.data.ble_commands.includes('F2,5,2.0,2000'));
  assert.equal((await getProfile(u, u.profileId)).json.data.activity_code, 'rest');
  const prof = await devConfig(u, u.profileId);
  assert.deepEqual(prof.json.data.ble_commands, exp, 'paket aktiviteden bağımsız; profil aktivitesi değişmez');
});

T('Profilsiz hesap (eski istemci) device-config: hesap başlangıç eşikleri, varsayılan paket', async () => {
  const u = await register();
  const r = await api('/me/device-config/rest', { token: u.token });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.data.ble_commands, pkt(1));
});

T('Profil GET: veri şekli (alan kümesi) §16.1 ile uyumlu', async () => {
  const u = await ownerWithDevice();
  const d = (await getProfile(u, u.profileId)).json.data;
  const expected = ['user_id', 'hr_critical_low_bpm', 'hr_warning_low_bpm', 'hr_warning_high_bpm', 'hr_critical_high_bpm', 'spo2_critical_low_percent', 'spo2_warning_low_percent', 'gsr_warning_delta_pct', 'gsr_high_delta_pct', 'is_enabled', 'config_version', 'created_at', 'updated_at', 'profile_id', 'activity_id', 'activity_code', 'fall_thresholds', 'sync', 'config_up_to_date'].sort();
  assert.deepEqual(Object.keys(d).sort(), expected);
  assert.deepEqual(Object.keys(d.fall_thresholds).sort(), ['activity_code', 'created_at', 'freefall_threshold_mps2', 'impact_threshold_mps2', 'still_duration_ms', 'still_std_threshold_mps2', 'updated_at']);
  assert.equal(typeof d.profile_id, 'string');
  assert.equal(typeof d.user_id, 'string');
});

T('Eşzamanlı 10 PUT: sürüm tam 10 artar (sıraya alınır)', async () => {
  const u = await ownerWithDevice();
  const v = (await getProfile(u, u.profileId)).json.data.config_version;
  const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => putProfile(u, u.profileId, cfg({ hr_warning_high_bpm: 100 + i }))));
  assert.ok(rs.every((r) => r.status === 200), rs.map((r) => r.status).join());
  assert.equal((await getProfile(u, u.profileId)).json.data.config_version, v + 10);
  assert.equal(new Set(rs.map((r) => r.json.data.config_version)).size, 10);
});

T('Gövde bozuk/JSON olmayan PUT 400 ve sürüm değişmez', async () => {
  const u = await ownerWithDevice();
  const v = (await getProfile(u, u.profileId)).json.data.config_version;
  const r = await api(`/profiles/${u.profileId}/thresholds`, { method: 'PUT', token: u.token, body: '{bozuk' , headers: { 'Content-Type': 'application/json' } });
  assert.equal(r.status, 400, r.text);
  assert.equal((await getProfile(u, u.profileId)).json.data.config_version, v);
});

await runSuite('thresholds', cases);
