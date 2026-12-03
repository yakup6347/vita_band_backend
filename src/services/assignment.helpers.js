// Bileklik–profil ataması için ortak, servis bağımsız yardımcılar (endpoint.md §15).
// Çağıran transaction açmış ve users satırını kilitlemiş olmalıdır (kilit sırası: users → devices → profiles).

// Bileklik şu an bir profile atanmışsa atamayı kapatır ve geçmişe nedenini yazar.
export const unassignDevice = async (conn, deviceId, reason) => {
  await conn.execute(
    `UPDATE device_assignments SET unassigned_at = UTC_TIMESTAMP(3), unassign_reason = ?
     WHERE device_id = ? AND unassigned_at IS NULL`,
    [reason, deviceId]
  );
  await conn.execute('DELETE FROM device_config_sync WHERE device_id = ?', [deviceId]);
  await conn.execute('UPDATE devices SET profile_id = NULL, paired_at = NULL, applied_config_version = NULL, active_activity_code = NULL WHERE id = ?', [deviceId]);
};

// Bilekliği profile atar ve geçmişte yeni bir açık atama başlatır.
export const assignDevice = async (conn, { deviceId, userId, profileId }) => {
  await conn.execute('DELETE FROM device_config_sync WHERE device_id = ?', [deviceId]);
  await conn.execute('UPDATE devices SET profile_id = ?, paired_at = UTC_TIMESTAMP(3), applied_config_version = NULL, active_activity_code = NULL WHERE id = ?', [profileId, deviceId]);
  await conn.execute('INSERT INTO device_assignments (device_id, user_id, profile_id) VALUES (?, ?, ?)', [
    deviceId,
    userId,
    profileId,
  ]);
};

// Bileklik için bekleyen hesaplar arası devir varsa kapatır (süresi dolmuşsa expired, değilse cancelled).
export const cancelPendingTransfers = (conn, deviceId) =>
  conn.execute(
    `UPDATE device_transfers
     SET status = IF(expires_at <= UTC_TIMESTAMP(3), 'expired', 'cancelled'),
         completed_at = UTC_TIMESTAMP(3)
     WHERE pending_device_id = ?`,
    [deviceId]
  );

export const lockUserRow = async (conn, userId) => {
  const [rows] = await conn.execute(
    'SELECT id, email, is_active, password_hash, token_version FROM users WHERE id = ? FOR UPDATE',
    [userId]
  );
  return rows[0] ?? null;
};
