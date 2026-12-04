// Yarış durumu testleri: her senaryo N kez (varsayılan 20) Promise.all ile paralel tekrarlanır, ardından SQL ile tutarlılık denetlenir.
// Çalıştırma: bash tests/qa/reset-db.sh qa_load_test && QA_DB=qa_load_test node tests/qa/load/race.test.mjs
import {
  api, registerRetry, register, ownerWithDevice, sample, uniq, iso, PASSWORD, runSuite,
  q, qOne, tally, count, assert, assertNo5xx, repeat, prng, addDevice, addProfile, flutterItem, postBatch, thresholdBody,
} from './lib.mjs';

const N = Number(process.env.QA_RACE_N || 20);
const isSettled = (s) => s < 500;

const cases = [];
const add = (title, fn) => cases.push([title, fn]);

// ---------------------------------------------------------------- 1. aynı sample_id
add('R1 aynı sample_id, iki uç (legacy + /measurements/batch) eşzamanlı: tek kayıt, biri created biri duplicate', async () => {
  const u = await ownerWithDevice();
  await repeat(N, async () => {
    const sid = uniq('S');
    const at = iso(-3000);
    const legacy = { sample_id: sid, measured_at: at, heart_rate_bpm: 78, heart_rate_valid: true, spo2_percent: 98, spo2_valid: true, gsr_change_pct: 12, gsr_baseline_valid: true, fall_candidate: false, severity_level: 0, activity_code: 'slow_walk', config_version: 1 };
    const rs = await Promise.all([
      api(`/me/devices/${u.deviceId}/measurements`, { method: 'POST', token: u.token, body: { measurements: [legacy] } }),
      postBatch(u, [{ sample_id: sid, measured_at: at, heart_rate: 78, spo2: 98, gsr_change: 12, fall_candidate: 0, level: 0, activity_code: 'slow_walk', config_version: 1 }]),
    ]);
    assertNo5xx(rs, 'R1');
    assert.deepEqual(rs.map((r) => r.status), [200, 200], `R1 ${tally(rs)} ${rs.map((r) => r.text).join('|')}`);
    const st = [rs[0].json.data.results[0].status, rs[1].json.data.results[0].status].sort();
    const created = (rs[0].json.data.results[0].status === 'created') + (rs[1].json.data.results[0].status === 'saved');
    const dups = (rs[0].json.data.results[0].status === 'duplicate') + (rs[1].json.data.results[0].status === 'duplicate');
    assert.equal(created, 1, `tam bir created/saved beklenir: ${st}`);
    assert.equal(dups, 1, `tam bir duplicate beklenir: ${st}`);
    const [{ n }] = await q('SELECT COUNT(*) n FROM measurements WHERE device_id=? AND sample_id=?', [u.deviceId, sid]);
    assert.equal(Number(n), 1);
  });
});

add('R1b aynı sample_id aynı uç ×6 paralel: tek kayıt, 5 duplicate', async () => {
  const u = await ownerWithDevice();
  await repeat(N, async () => {
    const it = flutterItem();
    const rs = await Promise.all(Array.from({ length: 6 }, () => postBatch(u, [it])));
    assertNo5xx(rs, 'R1b');
    const sts = rs.map((r) => r.json.data.results[0].status);
    assert.equal(sts.filter((s) => s === 'saved').length, 1, sts.join(','));
    assert.equal(sts.filter((s) => s === 'duplicate').length, 5, sts.join(','));
    const [{ n }] = await q('SELECT COUNT(*) n FROM measurements WHERE device_id=? AND sample_id=?', [u.deviceId, it.sample_id]);
    assert.equal(Number(n), 1);
  });
});

add('R1c aynı sample_id farklı veri eşzamanlı: tek kayıt, biri saved diğeri failed(conflict)', async () => {
  const u = await ownerWithDevice();
  await repeat(N, async () => {
    const sid = uniq('S');
    const rs = await Promise.all([
      postBatch(u, [flutterItem({ sample_id: sid, heart_rate: 70 })]),
      postBatch(u, [flutterItem({ sample_id: sid, heart_rate: 71 })]),
    ]);
    assertNo5xx(rs, 'R1c');
    const sts = rs.map((r) => r.json.data.results[0].status).sort();
    assert.deepEqual(sts, ['failed', 'saved'], sts.join(','));
    const [{ n }] = await q('SELECT COUNT(*) n FROM measurements WHERE device_id=? AND sample_id=?', [u.deviceId, sid]);
    assert.equal(Number(n), 1);
  });
});

// ---------------------------------------------------------------- 2. profil sınırı
add('R2 5 profil sınırı: 8 eşzamanlı POST /profiles → tam 5×201, 3×409', async () => {
  await repeat(N, async () => {
    const u = await register();
    const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => api('/profiles', { method: 'POST', token: u.token, body: { first_name: `P${i}`, last_name: 'X' } })));
    assertNo5xx(rs, 'R2');
    assert.equal(count(rs, 201), 5, tally(rs));
    assert.equal(count(rs, 409), 3, tally(rs));
    const [{ n }] = await q('SELECT COUNT(*) n FROM profiles WHERE user_id=? AND deleted_at IS NULL', [u.id]);
    assert.equal(Number(n), 5);
    const [{ t }] = await q('SELECT COUNT(*) t FROM profile_thresholds WHERE user_id=?', [u.id]);
    assert.equal(Number(t), 5, 'her profilin eşik satırı olmalı');
  });
});

// ---------------------------------------------------------------- 3. devir kodu
const transferSetup = async () => {
  const sender = await ownerWithDevice();
  const recipient = await register();
  const init = await api(`/devices/${sender.deviceId}/transfer`, { method: 'PUT', token: sender.token, body: { action: 'initiate', to_email: recipient.email, password: PASSWORD } });
  assert.equal(init.status, 201, init.text);
  return { sender, recipient, code: init.json.data.transfer_code };
};

add('R3 aynı devir kodunun 3 eşzamanlı kabulü: tek 200, kalanı 404/409; tek aktif kayıt', async () => {
  await repeat(N, async () => {
    const { sender, recipient, code } = await transferSetup();
    const rs = await Promise.all(Array.from({ length: 3 }, () => api(`/devices/${sender.deviceId}/transfer`, { method: 'PUT', token: recipient.token, body: { action: 'accept', transfer_code: code } })));
    assertNo5xx(rs, 'R3');
    assert.equal(count(rs, 200), 1, tally(rs));
    assert.ok(rs.every((r) => [200, 404, 409].includes(r.status)), tally(rs));
    const dc = (await qOne('SELECT device_code FROM devices WHERE id=?', [sender.deviceId])).device_code;
    const rows = await q('SELECT id,user_id,retired_at,is_active FROM devices WHERE device_code=?', [dc]);
    assert.equal(rows.length, 2, `kod için 2 satır beklenir (eski emekli + yeni): ${JSON.stringify(rows)}`);
    assert.equal(rows.filter((r) => r.retired_at === null).length, 1);
    assert.equal(String(rows.find((r) => r.retired_at === null).user_id), String(recipient.id));
    const [{ n }] = await q("SELECT COUNT(*) n FROM device_transfers WHERE device_id=? AND status='accepted'", [sender.deviceId]);
    assert.equal(Number(n), 1);
  });
});

add('R3b devir kabulü ile gönderenin iptali yarışı: sonuç tutarlı (ya devir ya iptal, ikisi birden değil)', async () => {
  await repeat(N, async () => {
    const { sender, recipient, code } = await transferSetup();
    const [acc, can] = await Promise.all([
      api(`/devices/${sender.deviceId}/transfer`, { method: 'PUT', token: recipient.token, body: { action: 'accept', transfer_code: code } }),
      api(`/devices/${sender.deviceId}/transfer`, { method: 'PUT', token: sender.token, body: { action: 'cancel' } }),
    ]);
    assertNo5xx([acc, can], 'R3b');
    assert.ok(!(acc.status === 200 && can.status === 200), `ikisi de başarılı: ${acc.status}/${can.status}`);
    const t = await qOne('SELECT status FROM device_transfers WHERE device_id=? ORDER BY id DESC LIMIT 1', [sender.deviceId]);
    if (acc.status === 200) assert.equal(t.status, 'accepted');
    else assert.ok(['cancelled'].includes(t.status), `kabul başarısız, durum=${t.status}`);
    const dc = (await qOne('SELECT device_code FROM devices WHERE id=?', [sender.deviceId])).device_code;
    const [{ n }] = await q('SELECT COUNT(*) n FROM devices WHERE device_code=? AND retired_at IS NULL', [dc]);
    assert.equal(Number(n), 1);
  });
});

add('R3c çapraz devir kilitlenmesi: A→B ve B→A devirleri aynı anda kabul (iki kullanıcı kilit sırası)', async () => {
  const A = await ownerWithDevice();
  const B = await ownerWithDevice();
  await repeat(N, async () => {
    const d1 = await addDevice(A.token);
    const d2 = await addDevice(B.token);
    const i1 = await api(`/devices/${d1}/transfer`, { method: 'PUT', token: A.token, body: { action: 'initiate', to_email: B.email, password: PASSWORD } });
    const i2 = await api(`/devices/${d2}/transfer`, { method: 'PUT', token: B.token, body: { action: 'initiate', to_email: A.email, password: PASSWORD } });
    assert.equal(i1.status, 201); assert.equal(i2.status, 201);
    const rs = await Promise.all([
      api(`/devices/${d1}/transfer`, { method: 'PUT', token: B.token, body: { action: 'accept', transfer_code: i1.json.data.transfer_code } }),
      api(`/devices/${d2}/transfer`, { method: 'PUT', token: A.token, body: { action: 'accept', transfer_code: i2.json.data.transfer_code } }),
    ]);
    assertNo5xx(rs, 'R3c');
    assert.deepEqual(rs.map((r) => r.status), [200, 200], tally(rs) + ' ' + rs.map((r) => r.text.slice(0, 120)).join('|'));
  });
});

// ---------------------------------------------------------------- 4. refresh token
add('R4 aynı refresh token ×4 eşzamanlı: en çok bir 200, kalanı 401, asla 5xx; aileye ait en çok 1 aktif token', async () => {
  await repeat(N, async () => {
    const u = await register();
    const rs = await Promise.all(Array.from({ length: 4 }, () => api('/auth/refresh', { method: 'POST', body: { refresh_token: u.refresh } })));
    assertNo5xx(rs, 'R4');
    assert.ok(count(rs, 200) <= 1, `birden fazla başarılı yenileme: ${tally(rs)}`);
    assert.ok(rs.every((r) => r.status === 200 || r.status === 401), tally(rs));
    assert.ok(count(rs, 401) >= 3, tally(rs));
    const [{ active }] = await q('SELECT COUNT(*) active FROM refresh_tokens WHERE user_id=? AND revoked_at IS NULL', [u.id]);
    assert.ok(Number(active) <= 1, `aktif refresh sayısı ${active}`);
  });
});

// ---------------------------------------------------------------- 5. bağlantı olayı event_id
add('R5 aynı bağlantı event_id ×5 eşzamanlı: tek saved, 4 duplicate, tek satır', async () => {
  const u = await ownerWithDevice();
  await repeat(N, async () => {
    const ev = { event_id: uniq('ce'), event_type: 'disconnected', occurred_at: iso(-5000), reason: 'link_lost' };
    const rs = await Promise.all(Array.from({ length: 5 }, () => api(`/me/devices/${u.deviceId}/status`, { method: 'POST', token: u.token, body: { connection_events: [ev] } })));
    assertNo5xx(rs, 'R5');
    assert.ok(rs.every((r) => r.status === 200), tally(rs));
    const sts = rs.map((r) => r.json.data.connection_events.results[0].status);
    assert.equal(sts.filter((s) => s === 'saved').length, 1, sts.join(','));
    assert.equal(sts.filter((s) => s === 'duplicate').length, 4, sts.join(','));
    const [{ n }] = await q('SELECT COUNT(*) n FROM device_connection_events WHERE device_id=? AND client_event_id=?', [u.deviceId, ev.event_id]);
    assert.equal(Number(n), 1);
  });
});

add('R5b farklı bağlantı olayları sırasız paralel: devices.ble_state occurred_at en yeni olayla uyumlu', async () => {
  const u = await ownerWithDevice();
  const rnd = prng(7);
  await repeat(N, async () => {
    const base = Date.now() - 600000;
    const evs = Array.from({ length: 6 }, (_, i) => ({
      event_id: uniq('ce'),
      event_type: i % 2 === 0 ? 'connected' : 'disconnected',
      occurred_at: new Date(base + i * 1000 + Math.floor(rnd() * 100) + (N * 0)).toISOString(),
      ...(i % 2 === 0 ? {} : { reason: 'link_lost' }),
    }));
    const rs = await Promise.all(evs.map((e) => api(`/me/devices/${u.deviceId}/status`, { method: 'POST', token: u.token, body: { connection_events: [e] } })));
    assertNo5xx(rs, 'R5b');
    assert.ok(rs.every((r) => r.status === 200), tally(rs));
    const latest = await qOne('SELECT event_type, occurred_at FROM device_connection_events WHERE device_id=? ORDER BY occurred_at DESC, id DESC LIMIT 1', [u.deviceId]);
    const d = await qOne('SELECT ble_state, ble_state_changed_at FROM devices WHERE id=?', [u.deviceId]);
    assert.equal(d.ble_state, latest.event_type, `ble_state=${d.ble_state} en yeni olay=${latest.event_type}`);
    assert.equal(+new Date(d.ble_state_changed_at), +new Date(latest.occurred_at));
  });
});

// ---------------------------------------------------------------- 6. hesap silme ile eşzamanlı yazım
add('R6 hesap silme ile eşzamanlı ölçüm/olay/heartbeat yazımı: 5xx yok, silme sonrası yazım yok, açık olay/kuyruk kalmaz', async () => {
  await repeat(N, async () => {
    const u = await ownerWithDevice();
    const writers = [];
    for (let i = 0; i < 5; i++) writers.push(postBatch(u, Array.from({ length: 10 }, () => flutterItem({ level: 0 }))));
    for (let i = 0; i < 3; i++) writers.push(api(`/me/devices/${u.deviceId}/events`, { method: 'POST', token: u.token, body: { event_key: uniq('ek'), event_type: 'manual_sos', detected_at: iso(-500), activity_code: 'slow_walk' } }));
    writers.push(api(`/me/devices/${u.deviceId}/measurements`, { method: 'POST', token: u.token, body: { measurements: [sample()] } }));
    writers.push(api(`/me/devices/${u.deviceId}/heartbeat`, { method: 'POST', token: u.token, body: { battery_level: 50 } }));
    const del = api('/users/me', { method: 'DELETE', token: u.token, body: { password: PASSWORD } });
    // silmeyi araya sıkıştır
    const rs = await Promise.all([...writers.slice(0, 3), del, ...writers.slice(3)]);
    assertNo5xx(rs, 'R6');
    const delRes = rs[3];
    assert.equal(delRes.status, 200, delRes.text);
    for (const r of rs) assert.ok([200, 201, 401, 404, 409].includes(r.status), `beklenmeyen ${r.status}: ${r.text.slice(0, 150)}`);
    const user = await qOne('SELECT is_active, deleted_at FROM users WHERE id=?', [u.id]);
    assert.equal(Number(user.is_active), 0); assert.ok(user.deleted_at);
    const [{ late }] = await q('SELECT COUNT(*) late FROM measurements m JOIN devices d ON d.id=m.device_id WHERE d.user_id=? AND m.received_at > ?', [u.id, user.deleted_at]);
    assert.equal(Number(late), 0, 'silmeden sonra ölçüm yazıldı');
    const [{ lateEv }] = await q('SELECT COUNT(*) lateEv FROM events WHERE user_id=? AND created_at > ?', [u.id, user.deleted_at]);
    assert.equal(Number(lateEv), 0, 'silmeden sonra olay yazıldı');
    const [{ open }] = await q("SELECT COUNT(*) open FROM events WHERE user_id=? AND status IN ('pending','escalated')", [u.id]);
    assert.equal(Number(open), 0, 'açık olay kaldı');
    const [{ qn }] = await q("SELECT COUNT(*) qn FROM notifications n JOIN events e ON e.id=n.event_id WHERE e.user_id=? AND n.status IN ('queued','sending')", [u.id]);
    assert.equal(Number(qn), 0, 'kuyrukta bildirim kaldı');
    const [{ dv }] = await q('SELECT COUNT(*) dv FROM devices WHERE user_id=? AND (retired_at IS NULL OR profile_id IS NOT NULL OR is_active=1)', [u.id]);
    assert.equal(Number(dv), 0, 'bileklik emekli/ayrılmış olmalı');
    const [{ oa }] = await q('SELECT COUNT(*) oa FROM device_assignments WHERE user_id=? AND unassigned_at IS NULL', [u.id]);
    assert.equal(Number(oa), 0, 'açık atama kaldı');
  });
});

// ---------------------------------------------------------------- 7. eşik PUT'ları ve config_version
add('R7 eşzamanlı profil eşiği PUT ×8: sürüm tam +8, son durum tek isteğin bütünü, düşme satırı sürümü senkron', async () => {
  await repeat(N, async () => {
    const u = await ownerWithDevice();
    const first = await api(`/profiles/${u.profileId}/thresholds`, { method: 'PUT', token: u.token, body: thresholdBody(0, 0) });
    assert.equal(first.status, 200, first.text);
    const v0 = Number(first.json.data.config_version);
    const K = 8;
    const bodies = Array.from({ length: K }, (_, i) => thresholdBody(i + 1, (i + 1) % 9));
    const rs = await Promise.all(bodies.map((b) => api(`/profiles/${u.profileId}/thresholds`, { method: 'PUT', token: u.token, body: b })));
    assertNo5xx(rs, 'R7');
    assert.ok(rs.every((r) => r.status === 200), tally(rs) + rs.find((r) => r.status !== 200)?.text);
    const t = await qOne('SELECT * FROM profile_thresholds WHERE profile_id=?', [u.profileId]);
    assert.equal(Number(t.config_version), v0 + K, `config_version ${t.config_version} beklenen ${v0 + K}`);
    const versions = rs.map((r) => Number(r.json.data.config_version)).sort((a, b) => a - b);
    assert.deepEqual(versions, Array.from({ length: K }, (_, i) => v0 + 1 + i), `yanıt sürümleri benzersiz ve ardışık olmalı: ${versions}`);
    const winner = bodies.findIndex((b) => b.hr_critical_high_bpm === Number(t.hr_critical_high_bpm) && b.gsr_high_delta_pct === Number(t.gsr_high_delta_pct));
    assert.ok(winner >= 0, 'son eşik hiçbir isteğin bütünüyle eşleşmiyor (alan karışması)');
    const b = bodies[winner];
    assert.equal(Number(t.hr_warning_high_bpm), b.hr_warning_high_bpm);
    assert.equal(Number(t.spo2_critical_low_percent), b.spo2_critical_low_percent);
    assert.equal(Number(t.gsr_warning_delta_pct), b.gsr_warning_delta_pct);
    const act = ['rest', 'slow_walk', 'fast_walk', 'sit_stand', 'carry_swing', 'stairs', 'soft_surface_drop', 'sudden_direction_change', 'safe_fall_test'][b.activity_id];
    assert.equal(t.activity_code, act, 'activity_code kazanan istekle uyumsuz');
    const f = await qOne('SELECT * FROM profile_fall_thresholds WHERE profile_id=? AND activity_code=?', [u.profileId, act]);
    assert.equal(Number(f.impact_threshold_mps2), b.fall_thresholds.impact_threshold_mps2);
    assert.equal(Number(f.still_duration_ms), b.fall_thresholds.still_duration_ms);
    // her aktivite satırının sürümü profil sürümünü aşmamalı
    const [{ overv }] = await q('SELECT COUNT(*) overv FROM profile_fall_thresholds f JOIN profile_thresholds p ON p.profile_id=f.profile_id WHERE f.profile_id=? AND f.config_version > p.config_version', [u.profileId]);
    assert.equal(Number(overv), 0);
  });
});

let r7bConflicts = 0, r7bTotal = 0;
add('R7b profilsiz hesapta eşzamanlı PUT /me/thresholds ×6: 5xx yok; sürüm = ilk + başarılı PUT sayısı (409 = kilitlenme, bilgi amaçlı sayılır)', async () => {
  await repeat(N, async () => {
    const u = await register();
    const body = (i) => { const b = thresholdBody(i); delete b.activity_id; delete b.fall_thresholds; return b; };
    const g = await api('/me/thresholds', { token: u.token });
    assert.equal(g.status, 200, g.text);
    const v0 = Number(g.json.data.config_version);
    const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => api('/me/thresholds', { method: 'PUT', token: u.token, body: body(i) })));
    assertNo5xx(rs, 'R7b');
    assert.ok(rs.every((r) => r.status === 200 || r.status === 409), tally(rs));
    r7bConflicts += count(rs, 409); r7bTotal += rs.length;
    const t = await qOne('SELECT config_version FROM thresholds WHERE user_id=?', [u.id]);
    assert.equal(Number(t.config_version), v0 + count(rs, 200), `sürüm ${t.config_version}, ilk ${v0}, başarılı ${count(rs, 200)}`);
    const [{ n }] = await q('SELECT COUNT(*) n FROM thresholds WHERE user_id=?', [u.id]);
    assert.equal(Number(n), 1);
  });
});
add('R7c profilsiz hesapta eşzamanlı PUT /me/thresholds: 409 (kilitlenme) oranı %10 altında olmalı (kullanıcı kilidi sırası)', async () => {
  assert.ok(r7bTotal > 0, 'R7b çalışmadı');
  console.log(`      (bilgi) R7b: ${r7bConflicts}/${r7bTotal} istek 409 (kilitlenme/bekleme) döndü`);
  assert.ok(r7bConflicts / r7bTotal < 0.1, `409 oranı ${(100 * r7bConflicts / r7bTotal).toFixed(1)}%`);
});

// ---------------------------------------------------------------- 8. CFG sync
add('R8 eşzamanlı CFG_READY ×4 + CFG_OK yarışı: tek sync satırı, yalnız güncel token OK alır, uygulanan sürüm tutarlı', async () => {
  await repeat(N, async () => {
    const u = await ownerWithDevice();
    const put = await api(`/profiles/${u.profileId}/thresholds`, { method: 'PUT', token: u.token, body: thresholdBody(1, 0) });
    assert.equal(put.status, 200, put.text);
    const version = Number(put.json.data.config_version);
    const sync = (status, sync_id) => api(`/profiles/${u.profileId}/thresholds/sync`, { method: 'POST', token: u.token, body: { device_id: u.deviceId, config_version: version, status, ...(sync_id ? { sync_id } : {}) } });
    const ready = await Promise.all(Array.from({ length: 4 }, () => sync('CFG_READY')));
    assertNo5xx(ready, 'R8 READY');
    assert.ok(ready.every((r) => r.status === 200), tally(ready) + ready[0].text);
    const [{ n }] = await q('SELECT COUNT(*) n FROM device_config_sync WHERE device_id=?', [u.deviceId]);
    assert.equal(Number(n), 1);
    const live = await qOne('SELECT sync_id, status FROM device_config_sync WHERE device_id=?', [u.deviceId]);
    const ids = ready.map((r) => r.json.data.sync.sync_id);
    assert.ok(ids.includes(live.sync_id));
    const oks = await Promise.all(ids.map((id) => sync('CFG_OK', id)));
    assertNo5xx(oks, 'R8 OK');
    const good = oks.filter((r) => r.status === 200).length;
    const expected = ids.filter((id) => id === live.sync_id).length;
    assert.equal(good, expected, `yalnız güncel sync_id (${expected}x) OK alabilir; alınan ${tally(oks)}`);
    assert.ok(oks.every((r) => r.status === 200 || r.status === 409), tally(oks));
    const dev = await qOne('SELECT applied_config_version FROM devices WHERE id=?', [u.deviceId]);
    assert.equal(Number(dev.applied_config_version), version);
    const row = await qOne('SELECT status FROM device_config_sync WHERE device_id=?', [u.deviceId]);
    assert.equal(row.status, 'CFG_OK');
  });
});

add('R8b eşik PUT ile CFG_OK yarışı: PUT sonrası sync geçersiz, applied_config_version eski sürümle "güncel" sayılmaz', async () => {
  await repeat(N, async () => {
    const u = await ownerWithDevice();
    const p1 = await api(`/profiles/${u.profileId}/thresholds`, { method: 'PUT', token: u.token, body: thresholdBody(1, 0) });
    const version = Number(p1.json.data.config_version);
    const syncCall = (status, sync_id) => api(`/profiles/${u.profileId}/thresholds/sync`, { method: 'POST', token: u.token, body: { device_id: u.deviceId, config_version: version, status, ...(sync_id ? { sync_id } : {}) } });
    const rd = await syncCall('CFG_READY');
    assert.equal(rd.status, 200, rd.text);
    const [ok, put] = await Promise.all([
      syncCall('CFG_OK', rd.json.data.sync.sync_id),
      api(`/profiles/${u.profileId}/thresholds`, { method: 'PUT', token: u.token, body: thresholdBody(2, 0) }),
    ]);
    assertNo5xx([ok, put], 'R8b');
    assert.equal(put.status, 200);
    const t = await qOne('SELECT config_version FROM profile_thresholds WHERE profile_id=?', [u.profileId]);
    const d = await qOne('SELECT applied_config_version FROM devices WHERE id=?', [u.deviceId]);
    const s = await qOne('SELECT COUNT(*) n FROM device_config_sync WHERE device_id=?', [u.deviceId]);
    // PUT sonrası eski deneme silinmiş olmalı: CFG_OK PUT'tan önce çalıştıysa applied eski sürümde kalır ama senkron kaydı silinir.
    assert.equal(Number(s.n), 0, 'PUT sonrası eski sync kaydı kalmamalı');
    const g = await api(`/profiles/${u.profileId}/thresholds`, { token: u.token });
    assert.equal(g.json.data.config_up_to_date, false, `config_up_to_date=true ama profil sürümü ${t.config_version}, uygulanan ${d.applied_config_version}`);
  });
});

// ---------------------------------------------------------------- 9. erişim daveti
const inviteSetup = async () => {
  const owner = await ownerWithDevice();
  const viewer = await register({ role: 'follower' });
  const inv = await api('/me/access', { method: 'POST', token: owner.token, body: { viewer_id: viewer.id, profile_id: owner.profileId } });
  assert.equal(inv.status, 201, inv.text);
  return { owner, viewer, id: inv.json.data.id };
};

add('R9 erişim: aynı daveti 4 eşzamanlı gönderme → tek 201, kalanı 409, tek kayıt', async () => {
  await repeat(N, async () => {
    const owner = await ownerWithDevice();
    const viewer = await register({ role: 'follower' });
    const rs = await Promise.all(Array.from({ length: 4 }, () => api('/me/access', { method: 'POST', token: owner.token, body: { viewer_id: viewer.id, profile_id: owner.profileId } })));
    assertNo5xx(rs, 'R9');
    assert.equal(count(rs, 201), 1, tally(rs));
    assert.equal(count(rs, 409), 3, tally(rs));
    const [{ n }] = await q('SELECT COUNT(*) n FROM access_permissions WHERE profile_id=? AND viewer_id=?', [owner.profileId, viewer.id]);
    assert.equal(Number(n), 1);
  });
});

add('R9b erişim: kabul ×3 eşzamanlı → tek 200, kalanı 409; accepted_at dolu', async () => {
  await repeat(N, async () => {
    const { viewer, id } = await inviteSetup();
    const rs = await Promise.all(Array.from({ length: 3 }, () => api(`/me/access/${id}`, { method: 'PUT', token: viewer.token, body: { action: 'accept' } })));
    assertNo5xx(rs, 'R9b');
    assert.equal(count(rs, 200), 1, tally(rs));
    assert.equal(count(rs, 409), 2, tally(rs));
    const r = await qOne('SELECT status, accepted_at, revoked_at FROM access_permissions WHERE id=?', [id]);
    assert.equal(r.status, 'accepted'); assert.ok(r.accepted_at); assert.equal(r.revoked_at, null);
  });
});

add('R9c erişim: kabul ile iptal yarışı → durum satırı tutarsız olmaz; iptal 200 döndüyse son durum revoked', async () => {
  await repeat(N, async () => {
    const { owner, viewer, id } = await inviteSetup();
    const [acc, rev] = await Promise.all([
      api(`/me/access/${id}`, { method: 'PUT', token: viewer.token, body: { action: 'accept' } }),
      api(`/me/access/${id}`, { method: 'DELETE', token: owner.token }),
    ]);
    assertNo5xx([acc, rev], 'R9c');
    const r = await qOne('SELECT status, accepted_at, revoked_at FROM access_permissions WHERE id=?', [id]);
    if (rev.status === 200) assert.equal(r.status, 'revoked', `iptal 200 ama durum ${r.status} (kabul iptali ezdi)`);
    if (r.status === 'accepted') assert.equal(r.revoked_at, null);
    if (r.status === 'revoked') assert.ok(r.revoked_at);
    // iptal sonrası viewer okuyamamalı
    if (r.status === 'revoked') {
      const rd = await api(`/profiles/${owner.profileId}/measurements/latest`, { token: viewer.token });
      assert.equal(rd.status, 404, `iptal sonrası okuma ${rd.status}`);
    }
  });
});

add('R9d erişim: aynı izni owner+viewer eşzamanlı iptal → tam bir 200, diğeri 409 (zaten iptal)', async () => {
  await repeat(N, async () => {
    const { owner, viewer, id } = await inviteSetup();
    const a = await api(`/me/access/${id}`, { method: 'PUT', token: viewer.token, body: { action: 'accept' } });
    assert.equal(a.status, 200);
    const rs = await Promise.all([
      api(`/me/access/${id}`, { method: 'DELETE', token: owner.token }),
      api(`/me/access/${id}`, { method: 'DELETE', token: viewer.token }),
      api(`/me/access/${id}`, { method: 'DELETE', token: owner.token }),
    ]);
    assertNo5xx(rs, 'R9d');
    assert.equal(count(rs, 200), 1, `iptal tek sefer başarılı olmalı: ${tally(rs)}`);
    const r = await qOne('SELECT status, revoked_at FROM access_permissions WHERE id=?', [id]);
    assert.equal(r.status, 'revoked');
  });
});

// ---------------------------------------------------------------- 10. event_key
add('R10 aynı event_key ×5 eşzamanlı: tek 201 (yeni), kalanı 200 deduplicated, tek olay + tek alias', async () => {
  const u = await ownerWithDevice();
  await repeat(N, async () => {
    const key = uniq('ek');
    const body = { event_key: key, event_type: 'manual_sos', detected_at: iso(-500), activity_code: 'slow_walk' };
    const rs = await Promise.all(Array.from({ length: 5 }, () => api(`/me/devices/${u.deviceId}/events`, { method: 'POST', token: u.token, body })));
    assertNo5xx(rs, 'R10');
    assert.equal(count(rs, 201), 1, tally(rs));
    assert.equal(count(rs, 200), 4, tally(rs));
    const ids = new Set(rs.map((r) => r.json.data.event.id));
    assert.equal(ids.size, 1);
    const [{ n }] = await q('SELECT COUNT(*) n FROM events WHERE device_id=? AND event_key=?', [u.deviceId, key]);
    assert.equal(Number(n), 1);
    const [{ a }] = await q('SELECT COUNT(*) a FROM event_ingestions WHERE device_id=? AND event_key=?', [u.deviceId, key]);
    assert.equal(Number(a), 1);
    // kapat ki sonraki SOS yeni olay açabilsin
    const close = await api(`/me/events/${[...ids][0]}`, { method: 'PUT', token: u.token, body: { action: 'resolve' } });
    assert.ok([200, 409].includes(close.status), close.text);
  });
});

add('R10b aynı koşul (fall) için farklı event_key ×6 eşzamanlı: 5xx yok, açık dönemde tek olay', async () => {
  await repeat(N, async () => {
    const u = await ownerWithDevice();
    const at = iso(-1000);
    const rs = await Promise.all(Array.from({ length: 6 }, () => api(`/me/devices/${u.deviceId}/events`, { method: 'POST', token: u.token, body: { event_key: uniq('ek'), event_type: 'fall', detected_at: at, activity_code: 'slow_walk' } })));
    assertNo5xx(rs, 'R10b');
    assert.ok(rs.every((r) => [200, 201, 409].includes(r.status)), tally(rs));
    const [{ n }] = await q("SELECT COUNT(*) n FROM events WHERE device_id=? AND event_type='fall'", [u.deviceId]);
    assert.equal(Number(n), 1, `aynı dönemde ${n} olay açıldı`);
    const [{ a, d }] = await q('SELECT COUNT(*) a, COUNT(DISTINCT event_id) d FROM event_ingestions WHERE device_id=?', [u.deviceId]);
    assert.equal(Number(d), 1); assert.ok(Number(a) >= 1);
  });
});

// ---------------------------------------------------------------- 11. eşleştirme fırtınası
add('R11 pair/unpair/move fırtınası (3 profil, 3 bileklik, 12 paralel işlem): kilitlenme yok, devices.profile_id ↔ açık atama tutarlı', async () => {
  const u = await register();
  const profiles = [await addProfile(u.token, 'A'), await addProfile(u.token, 'B'), await addProfile(u.token, 'C')];
  const devices = [await addDevice(u.token), await addDevice(u.token), await addDevice(u.token)];
  const rnd = prng(42);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  await repeat(N, async () => {
    const ops = Array.from({ length: 12 }, () => {
      const t = rnd();
      const d = pick(devices), p = pick(profiles);
      if (t < 0.4) return api(`/profiles/${p}/devices`, { method: 'POST', token: u.token, body: { device_id: d } });
      if (t < 0.7) return api(`/profiles/${p}/devices/${d}`, { method: 'DELETE', token: u.token });
      return api(`/devices/${d}/transfer`, { method: 'PUT', token: u.token, body: { action: 'move', target_profile_id: p } });
    });
    const rs = await Promise.all(ops);
    assertNo5xx(rs, 'R11');
    assert.ok(rs.every((r) => [200, 201, 404, 409].includes(r.status)), tally(rs));
    const bad = await q(`SELECT d.id FROM devices d LEFT JOIN device_assignments a ON a.device_id=d.id AND a.unassigned_at IS NULL
      WHERE d.user_id=? AND NOT ((d.profile_id IS NULL AND a.id IS NULL) OR (d.profile_id IS NOT NULL AND a.profile_id=d.profile_id))`, [u.id]);
    assert.equal(bad.length, 0, `tutarsız bileklik: ${JSON.stringify(bad)}`);
    const dup = await q('SELECT profile_id, COUNT(*) n FROM devices WHERE user_id=? AND profile_id IS NOT NULL GROUP BY profile_id HAVING n>1', [u.id]);
    assert.equal(dup.length, 0);
    const opn = await q('SELECT device_id, COUNT(*) n FROM device_assignments WHERE user_id=? AND unassigned_at IS NULL GROUP BY device_id HAVING n>1', [u.id]);
    assert.equal(opn.length, 0);
  });
});

add('R11b devir kabulü sırasında gönderenin ölçüm gönderimi: 5xx yok, yeni kayıtta gönderen profiline ölçüm yazılmaz', async () => {
  await repeat(N, async () => {
    const { sender, recipient, code } = await transferSetup();
    const writers = Array.from({ length: 4 }, () => postBatch(sender, Array.from({ length: 5 }, () => flutterItem())));
    const acc = api(`/devices/${sender.deviceId}/transfer`, { method: 'PUT', token: recipient.token, body: { action: 'accept', transfer_code: code } });
    const rs = await Promise.all([...writers.slice(0, 2), acc, ...writers.slice(2)]);
    assertNo5xx(rs, 'R11b');
    assert.equal(rs[2].status, 200, rs[2].text);
    const bad = await q(`SELECT COUNT(*) n FROM measurements m JOIN devices d ON d.id=m.device_id WHERE d.user_id=? AND d.retired_at IS NOT NULL AND m.profile_id IS NULL`, [sender.id]);
    assert.equal(Number(bad[0].n), 0);
    const newDev = await qOne('SELECT id FROM devices WHERE user_id=? AND retired_at IS NULL', [recipient.id]);
    const [{ n }] = await q('SELECT COUNT(*) n FROM measurements WHERE device_id=?', [newDev.id]);
    assert.equal(Number(n), 0, 'alıcının yeni kaydına gönderenin ölçümü sızdı');
  });
});

// ---------------------------------------------------------------- 12. eşzamanlı kayıt / giriş (farklı kullanıcılar)
for (const role of ['monitored', 'follower']) {
  add(`R12 ${role} rolüyle 8 FARKLI kullanıcının eşzamanlı kaydı: hepsi 201 olmalı (deadlock → 409 de olsa meşru kayıt reddedilmemeli)`, async () => {
    let c409 = 0, total = 0;
    try {
      await repeat(N, async () => {
        const rs = await Promise.all(Array.from({ length: 8 }, () => api('/auth/register', { method: 'POST', body: { full_name: 'Eşzamanlı', email: `${uniq('rg')}@example.com`, password: PASSWORD, role } })));
        assertNo5xx(rs, 'R12');
        total += rs.length; c409 += count(rs, 409);
        assert.equal(count(rs, 201), 8, tally(rs));
      });
    } finally {
      console.log(`      (bilgi) ${role}: ${c409}/${total} kayıt isteği 409 (kilitlenme) ile reddedildi`);
    }
  });
}

add('R13 8 FARKLI kullanıcının eşzamanlı girişi: hepsi 200', async () => {
  const us = await Promise.all(Array.from({ length: 8 }, () => registerRetry()));
  await repeat(N, async () => {
    const rs = await Promise.all(us.map((u) => api('/auth/login', { method: 'POST', body: { email: u.email, password: PASSWORD } })));
    assertNo5xx(rs, 'R13');
    assert.equal(count(rs, 200), 8, tally(rs));
  });
});

// ---------------------------------------------------------------- 14. FARKLI kullanıcıların eşzamanlı yazımı (gap-lock kilitlenmeleri)
const crossUser = (title, setup, op) => add(title, async () => {
  const us = await Promise.all(Array.from({ length: 8 }, () => registerRetry()));
  let c409 = 0, total = 0;
  try {
    await repeat(N, async () => {
      const rs = await Promise.all(us.map((u) => op(u)));
      assertNo5xx(rs, title);
      total += rs.length; c409 += rs.filter((r) => r.status === 409 && /eşzamanlı/.test(r.text)).length;
      assert.ok(rs.every((r) => r.status === 201 || (r.status === 409 && !/eşzamanlı/.test(r.text))), tally(rs));
    });
  } finally {
    console.log(`      (bilgi) ${c409}/${total} istek kilitlenme 409 döndürdü`);
  }
  assert.equal(c409, 0, `${c409}/${total} meşru istek farklı kullanıcıların eşzamanlılığı yüzünden reddedildi`);
});
crossUser('R14 8 FARKLI kullanıcının eşzamanlı POST /profiles: kullanıcılar arası kilitlenme olmamalı', null,
  (u) => api('/profiles', { method: 'POST', token: u.token, body: { first_name: 'A', last_name: 'B' } }));
crossUser('R15 8 FARKLI kullanıcının eşzamanlı POST /me/devices (rastgele device_code): kilitlenme olmamalı', null,
  (u) => api('/me/devices', { method: 'POST', token: u.token, body: { device_code: `GB-${Math.random().toString(16).slice(2, 14).toUpperCase()}`, name: 'x' } }));

await runSuite('race', cases);
