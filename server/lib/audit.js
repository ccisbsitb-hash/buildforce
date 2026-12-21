'use strict';
const db = require('./db');
/**
 * Write an activity log row.  log(req, 'employee.update', 'employee', id, 'Updated Juan', {old, new})
 * `conn` may be a transaction client so the log commits/rolls back with the change.
 */
async function log(req, action, entityType, entityId, description, { oldValues = null, newValues = null, conn = db } = {}) {
  const u = req.user || {};
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || null;
  await conn.query(
    `INSERT INTO activity_logs (user_id, user_name, action, entity_type, entity_id, description, old_values, new_values, ip_address)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [u.id || null, u.full_name || u.username || 'system', action, entityType, entityId == null ? null : String(entityId),
      description, oldValues ? JSON.stringify(oldValues) : null, newValues ? JSON.stringify(newValues) : null, ip]);
}
/** Only keep keys that actually changed (for compact old/new values) */
function diff(oldRow, newRow) {
  const o = {}, n = {};
  for (const k of Object.keys(newRow)) {
    const a = oldRow ? oldRow[k] : undefined, b = newRow[k];
    if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) { o[k] = a ?? null; n[k] = b ?? null; }
  }
  return { oldValues: o, newValues: n, changed: Object.keys(n) };
}
module.exports = { log, diff };
